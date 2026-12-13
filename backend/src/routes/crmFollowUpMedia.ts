import path from 'node:path';
import type { RequestHandler, Router } from 'express';
import { MulterError } from 'multer';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { protect, type AuthRequest } from '../middleware/auth';
import { FEATURES, FEATURE_PERMISSIONS, requireFeatureAccess } from '../middleware/feature';
import { WORKSPACES, WORKSPACE_PERMISSIONS, requireWorkspaceAccess } from '../middleware/workspace';
import { createFollowUpMediaUpload, discardFollowUpMedia, FollowUpMediaInputError, isCrmStagedStorageName, stageFollowUpMedia } from '../services/crm/followUpMedia';
import { supportTicketStorageDirectory } from '../services/supportFileRuntime';

export function registerFollowUpMediaRoutes(router: Router, access: {
  canManage: (req: AuthRequest) => Promise<boolean>;
  readScope: (actorId: string, canManage: boolean) => Prisma.CrmFollowUpReportWhereInput;
  lockReviewer: (tx: Prisma.TransactionClient, actorId: string) => Promise<boolean>;
}) {
  const ordinaryActor: RequestHandler = async (req: AuthRequest, res, next) => {
    try {
      if (await prisma.partnerProfile.findUnique({ where: { userId: req.user!.id }, select: { id: true } })) {
        res.status(403).json({ success: false, error: 'گزارش پیگیری داخلی برای این حساب در دسترس نیست.' });
        return;
      }
      next();
    } catch (error) { next(error); }
  };
  const requireCreate = [protect, requireWorkspaceAccess(WORKSPACES.CRM, WORKSPACE_PERMISSIONS.EDIT),
    requireFeatureAccess(FEATURES.CRM_FOLLOW_UPS_CREATE, FEATURE_PERMISSIONS.EDIT), ordinaryActor];
  const requireView = [protect, requireWorkspaceAccess(WORKSPACES.CRM, WORKSPACE_PERMISSIONS.VIEW),
    requireFeatureAccess(FEATURES.CRM_FOLLOW_UPS_VIEW, FEATURE_PERMISSIONS.VIEW), ordinaryActor];

  const upload = createFollowUpMediaUpload();
  const multipart = upload.single('file');
  router.post('/follow-ups/attachments/stage', ...requireCreate, (req: AuthRequest, res, next) => {
    void multipart(req, res, async error => {
      if (error instanceof MulterError) {
        res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400)
          .json({ success: false, error: 'فقط یک فایل تا ۵۰ مگابایت در هر بار بارگذاری مجاز است.' });
        return;
      }
      if (error) { next(error); return; }
      try {
        if (!req.file) throw new FollowUpMediaInputError('فایل انتخاب نشده است.');
        const token = await stageFollowUpMedia(req.file, req.user!.id);
        upload.retain(req, req.file);
        res.setHeader('Cache-Control', 'private, no-store');
        res.status(201).json({ success: true, data: { token } });
      } catch (failure) {
        await upload.discardUnreferenced(req, req.file);
        if (failure instanceof FollowUpMediaInputError) res.status(400).json({ success: false, error: failure.message });
        else next(failure);
      }
    });
  });
  router.post('/follow-ups/attachments/discard', ...requireCreate, async (req: AuthRequest, res, next) => {
    try {
      await prisma.$transaction(tx => discardFollowUpMedia(tx, req.body?.token, req.user!.id));
      res.status(204).end();
    } catch (error) {
      if (error instanceof FollowUpMediaInputError) res.status(400).json({ success: false, error: error.message });
      else next(error);
    }
  });

  const resource = '/follow-ups/:id/attachments/:attachmentId';
  router.get(resource, ...requireView, async (req: AuthRequest, res, next) => {
    try {
      const scope = access.readScope(req.user!.id, await access.canManage(req));
      const attachment = await prisma.crmFollowUpAttachment.findFirst({
        where: { id: req.params.attachmentId, reportId: req.params.id, withdrawnAt: null, report: scope },
        select: { storageName: true, mimeType: true },
      });
      res.setHeader('Cache-Control', 'private, no-store');
      if (!attachment || !isCrmStagedStorageName(attachment.storageName)) {
        res.status(404).json({ success: false, error: 'پیوست پیدا نشد.' });
        return;
      }
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.type(attachment.mimeType);
      res.sendFile(path.join(supportTicketStorageDirectory(), attachment.storageName), {
        cacheControl: false, lastModified: false, acceptRanges: true,
      }, error => { if (error && !req.aborted && !res.destroyed) next(error); });
    } catch (error) { next(error); }
  });

  router.post(resource + '/withdraw', ...requireView, async (req: AuthRequest, res, next) => {
    try {
      if (!await access.canManage(req)) {
        res.status(403).json({ success: false, error: 'قطع دسترسی به پیوست فقط برای مدیر CRM یا مدیر سیستم مجاز است.' });
        return;
      }
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      if (reason.length < 3 || reason.length > 1000) {
        res.status(400).json({ success: false, error: 'دلیل قطع دسترسی را در ۳ تا ۱۰۰۰ نویسه وارد کنید.' });
        return;
      }
      const withdrawnAt = await prisma.$transaction(async tx => {
        const scope = access.readScope(req.user!.id, true);
        const context = await tx.crmFollowUpReport.findFirst({
          where: { id: req.params.id, ...scope },
          select: { customerId: true, potentialProjectId: true },
        });
        if (!context) return null;
        await tx.$queryRaw`SELECT id FROM crm_customers WHERE id = ${context.customerId} FOR UPDATE`;
        if (context.potentialProjectId) {
          await tx.$queryRaw`SELECT id FROM crm_potential_projects WHERE id = ${context.potentialProjectId} FOR UPDATE`;
        }
        await tx.$queryRaw`SELECT id FROM crm_follow_up_reports WHERE id = ${req.params.id} FOR UPDATE`;
        if (!await access.lockReviewer(tx, req.user!.id)) return 'forbidden' as const;
        const attachment = await tx.crmFollowUpAttachment.findFirst({
          where: { id: req.params.attachmentId, reportId: req.params.id, report: scope },
          select: { id: true, withdrawnAt: true, report: { select: { customerId: true, potentialProjectId: true } } },
        });
        if (!attachment) return null;
        if (attachment.withdrawnAt) return attachment.withdrawnAt;
        const now = new Date();
        const result = await tx.crmFollowUpAttachment.updateMany({
          where: { id: attachment.id, withdrawnAt: null, report: scope },
          data: { withdrawnAt: now, withdrawnById: req.user!.id, withdrawalReason: reason },
        });
        if (!result.count) return (await tx.crmFollowUpAttachment.findFirst({
          where: { id: attachment.id, report: scope }, select: { withdrawnAt: true },
        }))?.withdrawnAt ?? null;
        await tx.crmTimelineEvent.create({ data: {
          customerId: attachment.report.customerId,
          potentialProjectId: attachment.report.potentialProjectId,
          actorId: req.user!.id,
          eventType: 'follow_up_attachment_withdrawn',
          title: 'قطع دسترسی به پیوست پیگیری',
          description: reason,
          metadata: { reportId: req.params.id, attachmentId: attachment.id },
        } });
        return now;
      });
      if (withdrawnAt === 'forbidden') {
        res.status(403).json({ success: false, error: 'مجوز جاری قطع دسترسی به پیوست وجود ندارد.' });
        return;
      }
      if (!withdrawnAt) {
        res.status(404).json({ success: false, error: 'پیوست پیدا نشد.' });
        return;
      }
      res.json({ success: true, data: { withdrawnAt } });
    } catch (error) { next(error); }
  });

  return ordinaryActor;
}
