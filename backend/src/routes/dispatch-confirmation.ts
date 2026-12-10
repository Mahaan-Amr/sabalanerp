import { managerialLoadingReason } from '../services/managerialLoadingAuthority';
import { reportAccountingRequestFailure } from '../middleware/accountingRequestObserver';
import { prisma } from '../lib/prisma';
import { runtimeHttpRequests } from '../services/httpRequestLifecycle';
import express, { Response } from 'express';
import { PrismaClient } from '@prisma/client';
import { protect, AuthRequest } from '../middleware/auth';
import { FEATURE_PERMISSIONS, FEATURES, requireNarrowFeatureAccess } from '../middleware/feature';
import { DeterministicBiometricSimulator } from '../services/biometricSimulator';
import { ProtectedTemplateVault } from '../services/biometricTemplateVault';
import { DispatchConfirmationConflictError, DispatchConfirmationService, DispatchConfirmationValidationError } from '../services/dispatchConfirmation';
import { SalesInvoiceError } from '../services/salesDispatchInvoice/source';
import smsService from '../services/smsService';
import { listLocalDispatchSms, localDispatchSmsInboxEnabled } from '../services/localDispatchSmsInbox';
import { BiometricConnector } from '../services/biometricProtocol';
import { createHmac, randomUUID } from 'node:crypto';
import { PilotSafetyPauseError } from '../services/dispatchCutover';
import { resolveNarrowFeatureAccess } from '../services/narrowFeatureAccess';
import { requireHrFeature } from '../middleware/hrAuthorization';
import { authorizeHrUser } from '../services/hrAuthorizationService';
import { BiometricWorkstationGateway, BiometricWorkstationNotRegisteredError, readBiometricWorkstationConfig } from '../services/biometricWorkstationGateway';

const router = express.Router();

router.get('/sandbox/sms-inbox', (req: AuthRequest, res, next) =>
  localDispatchSmsInboxEnabled() ? next() : res.sendStatus(404), protect, (req: AuthRequest, res) => {
  res.set('Cache-Control', 'private, no-store');
  if (req.user?.role !== 'ADMIN') return res.sendStatus(403);
  return res.json({ data: listLocalDispatchSms() });
});

const subjectKey = (req: AuthRequest) => req.path.startsWith('/external-drivers/') ? `external:${req.params.personnelId}` : req.params.personnelId;
const simulatorEnabled = () => process.env.NODE_ENV !== 'production' && process.env.BIOMETRIC_CONNECTOR_MODE === 'simulator';
const workstationGateway = () => {
  try { return new BiometricWorkstationGateway(prisma, readBiometricWorkstationConfig()); }
  catch { throw new DispatchConfirmationConflictError('Biometric workstations are not configured.'); }
};
const unavailableConnector: BiometricConnector = { execute: async (command) => ({ commandId: command.commandId, operation: command.operation,
  availability: 'UNAVAILABLE', device: { model: 'UNCONFIGURED', serial: 'UNCONFIGURED', connectorVersion: 'none', sdkVersion: 'none' },
  captureQuality: { state: 'NOT_EVALUATED' }, liveness: { state: 'NOT_EVALUATED' }, match: { state: 'NOT_EVALUATED' },
  fallback: { goodQualityLiveNonMatchCount: 0, eligible: false }, errorCategory: 'INVALID_COMMAND', retryable: false }) };

const templateVault = () => {
  const encodedKey = process.env.BIOMETRIC_TEMPLATE_KEY_BASE64 || '';
  const key = Buffer.from(encodedKey, 'base64');
  if (key.length !== 32) throw new DispatchConfirmationConflictError('Biometric template protection is not configured.');
  return new ProtectedTemplateVault({ activeKeyId: 'dispatch-v1', keys: { 'dispatch-v1': key } });
};
const service = () => {
  const simulatorAllowed = simulatorEnabled();
  return new DispatchConfirmationService(prisma, { connector: simulatorAllowed ? new DeterministicBiometricSimulator() : unavailableConnector,
    vault: templateVault(),
    otpSecret: process.env.DISPATCH_CONFIRMATION_OTP_SECRET || '',
    sendOtp: async ({ phone, code, dispatchNumber, expiresAt }) => {
      const result = await smsService.sendDispatchConfirmationOtp({ phoneNumber: phone, code, dispatchNumber, expiresAt });
      if (!result.success) throw new Error(result.error || 'OTP delivery failed');
    } });
};
const biometricErrorText = (message: string) => ({
  'At least two distinct fingers are required.': 'برای ثبت بیومتریک، اثر دو انگشت متفاوت لازم است.',
  'The driver already has an active biometric enrollment.': 'این راننده قبلاً ثبت بیومتریک فعال دارد.',
  'Only an active enrollment can be deactivated.': 'ثبت بیومتریک فعال پیدا نشد؛ وضعیت پرونده را به‌روزرسانی کنید.',
  'Fingerprint capture image was not found.': 'تصویر اثر انگشت برای این ثبت موجود نیست.',
  'The protected enrollment is unavailable.': 'اثر انگشت فعال در دسترس نیست؛ ثبت بیومتریک راننده را بررسی کنید.',
  'This session does not accept biometric verification.': 'این نوبت برای بررسی اثر انگشت فعال نیست؛ تأیید هویت را دوباره آغاز کنید.',
  'A qualifying biometric failure is required.': 'روش جایگزین فقط پس از خطای معتبر حسگر یا دو عدم تطبیق معتبر پیاپی در همین نوبت مجاز است.',
  'The confirmation session is not active.': 'این نوبت تأیید هویت فعال نیست؛ وضعیت بارنامه را بررسی و نوبت جدید آغاز کنید.',
  'The confirmation session expired.': 'مهلت تأیید هویت تمام شده است؛ نوبت جدید آغاز کنید.',
  'Physical enrollment commands are disabled in simulator mode.': 'محیط محلی در حالت شبیه‌سازی است و فرمان حسگر واقعی صادر نمی‌کند.',
  'Biometric workstations are not configured.': 'ایستگاه ثبت اثر انگشت تنظیم نشده است؛ تنظیم اتصال حسگر را بررسی کنید.',
  'Biometric template protection is not configured.': 'تنظیم حفاظت اطلاعات بیومتریک آماده نیست؛ پیکربندی سامانه باید بررسی شود.',
  'The internal driver is not currently eligible for biometric confirmation.': 'راننده داخلی در حال حاضر مجوز فعال برای ثبت یا تأیید بیومتریک ندارد.',
} as Record<string, string>)[message] || message;
const handle = (res: Response, error: unknown) => {
  if (error instanceof SalesInvoiceError) return res.status(error.status).json({ success: false, error: error.message });
  if (error instanceof BiometricWorkstationNotRegisteredError) return res.status(409).json({ success: false, code: error.code, error: error.message });
  if (error instanceof DispatchConfirmationValidationError) return res.status(400).json({ success: false, error: biometricErrorText(error.message) });
  if (error instanceof DispatchConfirmationConflictError || error instanceof PilotSafetyPauseError) return res.status(409).json({ success: false, error: biometricErrorText(error.message) });
  reportAccountingRequestFailure(res, error);
  return res.status(500).json({ success: false, error: 'نتیجه تأیید هویت مشخص نشد. وضعیت فعلی را بررسی کنید و اگر ثبت نشده بود دوباره اقدام کنید.' });
};
const hrManage = [protect, requireHrFeature(FEATURES.HR_DRIVER_BIOMETRIC_ENROLLMENT_MANAGE, 'EDIT')];
const accountingManage = [protect, requireNarrowFeatureAccess(FEATURES.ACCOUNTING_DISPATCH_CONFIRMATION_MANAGE, FEATURE_PERMISSIONS.EDIT)];
const guardApprove = [protect, requireNarrowFeatureAccess(FEATURES.SECURITY_DISPATCH_CONFIRMATION_APPROVE, FEATURE_PERMISSIONS.EDIT)];
const evidenceView = [protect, requireNarrowFeatureAccess(FEATURES.SECURITY_DISPATCH_EVIDENCE_VIEW, FEATURE_PERMISSIONS.VIEW)];

router.get('/capabilities', protect, async (req: AuthRequest, res) => {
  try {
    const resolve = (workspace: string, feature: string) => resolveNarrowFeatureAccess(prisma,
      { userId: req.user!.id, role: req.user!.role, workspace, feature, requiredPermission: 'edit' });
    const [accountingCandidates, accountingConfirmation, guardConfirmation, hrBiometric] = await Promise.all([
      resolve('accounting', FEATURES.ACCOUNTING_DISPATCH_CANDIDATES_MANAGE),
      resolve('accounting', FEATURES.ACCOUNTING_DISPATCH_CONFIRMATION_MANAGE),
      resolve('security', FEATURES.SECURITY_DISPATCH_CONFIRMATION_APPROVE),
      authorizeHrUser(prisma, req.user!.id, { workspaceLevel: 'EDIT', feature: { code: FEATURES.HR_DRIVER_BIOMETRIC_ENROLLMENT_MANAGE, level: 'EDIT' } }),
    ]);
    return res.json({ success: true, data: { canManageAccountingCandidates: accountingCandidates.allowed,
      canManageAccountingConfirmation: accountingConfirmation.allowed, canApproveGuardConfirmation: guardConfirmation.allowed,
      canManageHrBiometric: hrBiometric.allowed } });
  } catch (error) { return handle(res, error); }
});

router.post(['/internal-drivers/:personnelId/enrollment-commands', '/external-drivers/:personnelId/enrollment-commands'], hrManage, async (req: AuthRequest, res) => {
  try {
    if (simulatorEnabled()) throw new DispatchConfirmationConflictError('Physical enrollment commands are disabled in simulator mode.');
    await service().assertEnrollmentCaptureAllowed(subjectKey(req));
    const data = await workstationGateway().issueEnrollment({ workstationId: String(req.body.workstationId || ''), actorId: req.user!.id,
      personnelId: subjectKey(req), finger: String(req.body.finger || ''), enrollmentSessionId: req.body.enrollmentSessionId });
    return res.status(201).json({ success: true, data });
  } catch (error) { return handle(res, error); }
});
router.post(['/internal-drivers/:personnelId/enrollment-captures', '/external-drivers/:personnelId/enrollment-captures'], hrManage, async (req: AuthRequest, res) => {
  try {
    if (simulatorEnabled()) throw new DispatchConfirmationConflictError('این مسیر فقط برای حسگر واقعی است.');
    await service().assertEnrollmentCaptureAllowed(subjectKey(req));
    const data = await workstationGateway().stageEnrollmentCapture({ enrollmentSessionId: String(req.body.enrollmentSessionId || ''),
      personnelId: subjectKey(req), actorId: req.user!.id, challengeId: String(req.body.challengeId || ''),
      signedResponse: req.body.signedResponse, transportEnvelope: req.body.transportEnvelope }, templateVault());
    return res.status(201).json({ success: true, data });
  } catch (error) { return handle(res, error); }
});
router.post(['/internal-drivers/:personnelId/enrollment-session/cancel', '/external-drivers/:personnelId/enrollment-session/cancel'], hrManage, async (req: AuthRequest, res) => {
  try {
    await workstationGateway().cancelEnrollmentSession({ enrollmentSessionId: String(req.body.enrollmentSessionId || ''),
      personnelId: subjectKey(req), actorId: req.user!.id });
    return res.json({ success: true });
  } catch (error) { return handle(res, error); }
});
router.post(['/internal-drivers/:personnelId/enrollment', '/external-drivers/:personnelId/enrollment'], hrManage, async (req: AuthRequest, res) => {
  try {
    if (req.body.rawImage || req.body.fingerprintImage || req.body.templates || req.body.protectedTemplateMaterial) throw new DispatchConfirmationValidationError('Raw or caller-supplied biometric material is not accepted.');
    if (!simulatorEnabled()) {
      if (req.body.enrollmentSessionId) {
        const data = await service().enrollStagedInternalDriver({ personnelId: subjectKey(req), actorId: req.user!.id,
          enrollmentSessionId: req.body.enrollmentSessionId, confirmationPhone: req.body.confirmationPhone, captures: req.body.captures });
        return res.status(201).json({ success: true, data });
      }
      if (!Array.isArray(req.body.captures) || req.body.captures.length < 2) throw new DispatchConfirmationValidationError('At least two approved connector captures are required.');
      const gateway = workstationGateway();
      const claimed: Awaited<ReturnType<typeof gateway.claimEnrollmentCapture>>[] = [];
      let success = false;
      try {
        for (const capture of req.body.captures) claimed.push(await gateway.claimEnrollmentCapture({ challengeId: String(capture.challengeId || ''), actorId: req.user!.id,
          signedResponse: capture.signedResponse, transportEnvelope: capture.transportEnvelope }));
        if (claimed.some((item) => item.challenge.subjectId !== subjectKey(req)) || new Set(claimed.map((item) => item.challenge.finger)).size < 2) throw new DispatchConfirmationValidationError('Enrollment captures do not belong to two distinct fingers for this driver.');
        const templates = claimed.map((item) => ({ finger: item.challenge.finger!, format: 'ISO-19794-2', material: item.templateMaterial,
          image: { material: item.imageMaterial, mimeType: 'image/png' as const, width: item.response.result.captureImage!.width, height: item.response.result.captureImage!.height },
          deviceEvidence: { commandId: item.challenge.id, deviceModel: item.response.result.device.model, deviceSerial: item.response.result.device.serial,
            captureQuality: item.response.result.captureQuality, liveness: item.response.result.liveness }, provenance: 'APPROVED_CONNECTOR' as const }));
        const data = await service().enrollInternalDriver({ personnelId: subjectKey(req),
          confirmationPhone: req.body.confirmationPhone, templates, actorId: req.user!.id });
        success = true;
        return res.status(201).json({ success: true, data });
      } finally {
        claimed.forEach((item) => { item.templateMaterial.fill(0); item.imageMaterial.fill(0); });
        if (claimed.length) await gateway.complete(claimed.map((item) => item.challenge.id), success);
      }
    }
    const fingers = Array.isArray(req.body.fingers) ? req.body.fingers.map(String) : [];
    const capture = new DeterministicBiometricSimulator();
    const templates = await Promise.all(fingers.map(async (finger: string) => {
      if (!/^[A-Z_]{3,32}$/.test(finger)) throw new DispatchConfirmationValidationError('Finger identifiers must use the approved catalog.');
      const commandId = randomUUID();
      const result = await capture.execute({ commandId, nonce: randomUUID(), workstationId: String(req.body.workstationId || 'HR-ENROLLMENT'),
        issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(), operation: 'CAPTURE',
        payload: { challengeId: `enroll:${subjectKey(req)}:${finger}` } });
      if (result.captureQuality.state !== 'ACCEPTED' || result.liveness.state !== 'LIVE') throw new DispatchConfirmationConflictError('Enrollment capture did not pass quality and liveness checks.');
      return { finger, format: 'ISO-19794-2', material: createHmac('sha256', process.env.DISPATCH_CONFIRMATION_OTP_SECRET!).update(`${commandId}:${subjectKey(req)}:${finger}`).digest(),
        deviceEvidence: { commandId, deviceModel: result.device.model, deviceSerial: result.device.serial, captureQuality: result.captureQuality, liveness: result.liveness }, provenance: 'APPROVED_CONNECTOR' as const };
    }));
    return res.status(201).json({ success: true, data: await service().enrollInternalDriver({ personnelId: subjectKey(req),
      confirmationPhone: req.body.confirmationPhone, templates, actorId: req.user!.id }) });
  } catch (error) { return handle(res, error); }
});
router.patch('/enrollments/:enrollmentId/confirmation-phone', hrManage, async (req: AuthRequest, res) => {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    const data = await service().updateEnrollmentConfirmationPhone({ enrollmentId: req.params.enrollmentId,
      actorId: req.user!.id, confirmationPhone: req.body?.confirmationPhone });
    return res.json({ success: true, data });
  } catch (error) { return handle(res, error); }
});
router.post('/enrollments/:enrollmentId/deactivate', hrManage, async (req: AuthRequest, res) => {
  try { return res.json({ success: true, data: await service().deactivateEnrollment({ enrollmentId: req.params.enrollmentId, actorId: req.user!.id, reason: 'غیرفعال‌سازی ثبت بیومتریک توسط منابع انسانی' }) }); }
  catch (error) { return handle(res, error); }
});
router.get('/enrollments/:enrollmentId/images/:finger', hrManage, async (req: AuthRequest, res) => {
  try {
    const result = await service().readEnrollmentImage({ enrollmentId: req.params.enrollmentId, finger: req.params.finger, actorId: req.user!.id });
    const responseImage = Buffer.from(result.image);
    result.image.fill(0);
    res.setHeader('Content-Type', result.mimeType);
    res.setHeader('Content-Length', responseImage.length);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `inline; filename="fingerprint-${req.params.finger}.png"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.end(responseImage, () => responseImage.fill(0));
  } catch (error) { return handle(res, error); }
});
router.post('/waybills/:waybillId/sessions', accountingManage, async (req: AuthRequest, res) => {
  try { return res.status(201).json({ success: true, data: await service().startSession({ waybillId: req.params.waybillId, actorId: req.user!.id, workstationId: req.body.workstationId }) }); }
  catch (error) { return handle(res, error); }
});
router.post('/seller/waybills/:waybillId/sessions', protect, async (req: AuthRequest, res) => {
  try {
    const result = await service().startSession({ waybillId: req.params.waybillId, actorId: req.user!.id,
      workstationId: 'SELLER-DISPATCH-WEB', sellerDelegation: true });
    return res.json({ data: { id: result.id, status: result.status, method: result.method,
      authorization: 'authorization' in result ? result.authorization : undefined } });
  } catch (error) { return handle(res, error); }
});
router.post('/seller/sessions/:sessionId/otp/resend', protect, async (req: AuthRequest, res) => {
  try { return res.json({ data: await service().resendOtp(req.params.sessionId, req.user!.id) }); }
  catch (error) { return handle(res, error); }
});
router.post('/seller/sessions/:sessionId/otp/verify', protect, async (req: AuthRequest, res) => {
  try {
    return res.json({ data: await service().verifyOtp({ sessionId: req.params.sessionId, code: req.body?.code,
      actorId: req.user!.id, sellerDelegation: true }) });
  } catch (error) { return handle(res, error); }
});
router.post('/sessions/:sessionId/biometric-attempts', accountingManage, async (req: AuthRequest, res) => {
  try {
    if (simulatorEnabled()) return res.json({ success: true, data: await service().verifyInternalBiometric({ sessionId: req.params.sessionId, actorId: req.user!.id, scenario: req.body.scenario }) });
    const gateway = workstationGateway();
    const claimed = await gateway.claimVerification({ challengeId: String(req.body.challengeId || ''), actorId: req.user!.id, signedResponse: req.body.signedResponse });
    let success = false;
    try {
      if (claimed.challenge.contextId !== req.params.sessionId) throw new DispatchConfirmationValidationError('Biometric result belongs to another confirmation session.');
      const data = await service().recordInternalBiometricResult({ sessionId: req.params.sessionId, actorId: req.user!.id, result: claimed.response.result });
      success = true;
      return res.json({ success: true, data });
    } finally { await gateway.complete([claimed.challenge.id], success); }
  }
  catch (error) { return handle(res, error); }
});
router.post('/sessions/:sessionId/biometric-command', accountingManage, async (req: AuthRequest, res) => {
  try {
    if (simulatorEnabled()) throw new DispatchConfirmationConflictError('Physical verification commands are disabled in simulator mode.');
    const prepared = await service().prepareInternalBiometric(req.params.sessionId, req.user!.id, req.body.finger ? String(req.body.finger) : undefined);
    try {
      const data = await workstationGateway().issueVerification({ workstationId: prepared.workstationId, actorId: req.user!.id,
        sessionId: prepared.sessionId, driverId: prepared.driverId, waybillIntegrityHash: prepared.waybillIntegrityHash, expectedTemplate: prepared.expectedTemplate });
      return res.status(201).json({ success: true, data });
    } finally { prepared.expectedTemplate.fill(0); }
  } catch (error) { return handle(res, error); }
});
router.post('/sessions/:sessionId/fallback', accountingManage, async (req: AuthRequest, res) => {
  try { return res.json({ success: true, data: await service().beginInternalFallback({ sessionId: req.params.sessionId, actorId: req.user!.id }) }); }
  catch (error) { return handle(res, error); }
});
router.post('/sessions/:sessionId/otp/resend', accountingManage, async (req: AuthRequest, res) => {
  try { return res.json({ success: true, data: await service().resendOtp(req.params.sessionId) }); }
  catch (error) { return handle(res, error); }
});
router.post('/sessions/:sessionId/otp/verify', accountingManage, async (req: AuthRequest, res) => {
  try { return res.json({ success: true, data: await service().verifyOtp({ sessionId: req.params.sessionId, code: req.body.code, actorId: req.user!.id }) }); }
  catch (error) { return handle(res, error); }
});
router.post('/authorizations/:authorizationId/revoke', accountingManage, async (req: AuthRequest, res) => {
  try { return res.json({ success: true, data: await service().revokeAuthorization({ authorizationId: req.params.authorizationId, actorId: req.user!.id,
    reason: managerialLoadingReason(req.user!.role, req.body.reason, 'لغو مجوز خروج') || '' }) }); }
  catch (error) { return handle(res, error); }
});
router.post('/guard/authorizations/:authorizationId/revoke', guardApprove, async (req: AuthRequest, res) => {
  try { return res.json({ success: true, data: await service().revokeAuthorization({ authorizationId: req.params.authorizationId, actorId: req.user!.id,
    reason: managerialLoadingReason(req.user!.role, req.body.reason, 'لغو مجوز خروج') || '' }) }); }
  catch (error) { return handle(res, error); }
});
router.get('/sessions/:sessionId/evidence', (req: AuthRequest, res, next) => {
  const auditWrite = runtimeHttpRequests.reserveWrite(req);
  let settled = false;
  res.on('finish', () => {
    if (settled) return;
    settled = true;
    if ([401, 403].includes(res.statusCode)) {
      try { void auditWrite.run(() => service().auditControlDenied(req.params.sessionId, req.user?.id || 'ANONYMOUS', `EVIDENCE_HTTP_${res.statusCode}`)).catch(() => undefined); }
      catch { /* Denial response must not depend on audit configuration availability. */ }
    } else auditWrite.cancel();
  });
  res.once('close', () => { if (!settled) { settled = true; auditWrite.cancel(); } });
  next();
}, evidenceView, async (req: AuthRequest, res) => {
  try { return res.json({ success: true, data: await service().readProtectedEvidence(req.params.sessionId, req.user!.id) }); }
  catch (error) { return handle(res, error); }
});

export default router;
