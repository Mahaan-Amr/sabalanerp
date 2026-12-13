import { CrmRelationshipStage, type Prisma } from '@prisma/client';
import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { protect, type AuthRequest } from '../middleware/auth';
import { FEATURE_PERMISSIONS, FEATURES, requireFeatureAccess } from '../middleware/feature';
import { WORKSPACES, WORKSPACE_PERMISSIONS, requireWorkspaceAccess } from '../middleware/workspace';
import { crmRelationshipNeedsReviewAfterCancellationWhere } from '../services/crmFirstSale';

const reviewableStages = Object.values(CrmRelationshipStage).filter(stage => stage !== CrmRelationshipStage.ACTUAL_CUSTOMER);

export function createCrmCancelledSaleRelationshipReviews({
  canReadQueue,
  lockReviewActor,
}: {
  canReadQueue: (req: AuthRequest) => Promise<boolean>;
  lockReviewActor: (tx: Prisma.TransactionClient, actorId: string) => Promise<{ canManage: boolean } | null>;
}) {
  const router = Router();
  router.use(protect,
    requireWorkspaceAccess(WORKSPACES.CRM, WORKSPACE_PERMISSIONS.VIEW),
    requireFeatureAccess(FEATURES.CRM_FOLLOW_UPS_VIEW, FEATURE_PERMISSIONS.VIEW));

  router.get('/', async (req: AuthRequest, res) => {
    try {
      if (!await canReadQueue(req)) {
        res.status(403).json({ success: false, error: 'دسترسی به صف بررسی مجاز نیست.' });
        return;
      }
      const page = Math.min(1_000_000, Math.max(1, Number.parseInt(String(req.query.page), 10) || 1));
      const limit = Math.max(1, Math.min(30, Number.parseInt(String(req.query.limit), 10) || 10));
      const customerId = typeof req.query.customerId === 'string' ? req.query.customerId : undefined;
      const where: Prisma.CrmCustomerWhereInput = {
        AND: [crmRelationshipNeedsReviewAfterCancellationWhere(prisma), { id: customerId }],
      };
      const [data, total] = await Promise.all([
        prisma.crmCustomer.findMany({
          where, skip: (page - 1) * limit, take: limit,
          orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
          select: { id: true, firstName: true, lastName: true, companyName: true, relationshipStageVersion: true },
        }),
        prisma.crmCustomer.count({ where }),
      ]);
      res.json({ success: true, data, pagination: { page, limit, total } });
    } catch (error) {
      console.error('List CRM cancelled sale reviews failed:', error);
      res.status(500).json({ success: false, error: 'دریافت بازبینی‌های لغو فروش انجام نشد.' });
    }
  });

  router.post('/:customerId', async (req: AuthRequest, res) => {
    const actorId = req.user?.id;
    const customerId = String(req.params.customerId);
    const { assessedStage, relationshipStageVersion } = req.body ?? {};
    const stage = reviewableStages.find(value => value === assessedStage);
    if (!actorId || !stage || !Number.isInteger(relationshipStageVersion)
      || relationshipStageVersion < 0 || relationshipStageVersion >= 2_147_483_647) {
      res.status(400).json({ success: false, error: 'سطح رابطه و نسخهٔ معتبر مخاطب لازم است.' });
      return;
    }
    try {
      const outcome = await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM crm_customers WHERE id = ${customerId} FOR UPDATE`;
        const authority = await lockReviewActor(tx, actorId);
        if (!authority?.canManage) return 'forbidden';
        const update = await tx.crmCustomer.updateMany({
          where: {
            AND: [crmRelationshipNeedsReviewAfterCancellationWhere(tx), { id: customerId, relationshipStageVersion }],
          },
          data: { relationshipStage: stage, relationshipStageVersion: { increment: 1 }, updatedBy: actorId },
        });
        if (!update.count) return 'stale';
        await tx.crmTimelineEvent.create({
          data: {
            customerId, actorId, eventType: 'cancelled_sale_relationship_review',
            title: 'تعیین سطح مخاطب پس از لغو فروش',
            metadata: { before: null, after: stage, relationshipStageVersion: relationshipStageVersion + 1 },
          },
        });
        return 'saved';
      });
      if (outcome === 'forbidden') {
        res.status(403).json({ success: false, error: 'دسترسی به صف بررسی مجاز نیست.' });
        return;
      }
      if (outcome === 'stale') {
        res.status(409).json({ success: false, error: 'وضعیت مخاطب تغییر کرده است. فهرست را دوباره باز کنید.' });
        return;
      }
      res.json({ success: true });
    } catch (error) {
      console.error('Save CRM cancelled sale review failed:', error);
      res.status(500).json({ success: false, error: 'ثبت ارزیابی انجام نشد.' });
    }
  });

  return router;
}
