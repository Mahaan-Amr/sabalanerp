import { authorizeHrUser } from '../services/hrAuthorizationService';
import { connectionFailure, readerHealth, readerObservations } from '../services/attendanceReaderHealth';
import { actionableAttendanceIntervals, overlappingAttendanceIds } from '../services/attendanceReviewScope';
import { DAY_ROLLOVER_SOURCE, isUnknownExitConfirmed, onlyDeferredUnknownTimes } from '../services/attendanceDayBoundary';
import { confirmFactualAbsence, unresolvedAbsenceDays } from '../services/attendanceAbsenceDecision';
import express, { Response } from 'express';
import { Prisma } from '@prisma/client';
import { timingSafeEqual } from 'node:crypto';
import { parseSecurityBusinessDate, securityDateKeyFromInstant } from '../utils/securityBusinessDate';
import { prisma } from '../lib/prisma';
import { AuthRequest, protect } from '../middleware/auth';
import { databaseWriteFailure, measureWriteLock, observeInteractiveWrite, reportWriteRequestFailure } from '../middleware/writeRequestObserver';
import { attendanceCapabilities, attendanceDeviceManage, attendanceDeviceReview, attendanceDeviceView } from '../middleware/attendanceDeviceAccess';
import { AttendanceDeviceError, confirmIntervals, deviceAudit, ingestPunches, lockAttendance, newTerminalToken, requireReason, resolvePunch, tokenHash, validatePunch, reviewFingerprint, isReviewHandoverRequired, todayMappingScans, setMappingInitialState, recordDeviceClockSample } from '../services/attendanceDevice';

import { tehranDayBoundary } from '../services/tehranBusinessCalendar';
import { previewAttendanceCorrection, applyAttendanceCorrection, confirmUnknownExit } from '../services/attendanceCorrection';

const router = express.Router();
const attendanceTransaction = <T>(handler: (db: Prisma.TransactionClient) => Promise<T>, deadline?: number) => {
  const remaining = deadline === undefined ? 30_000 : Math.floor(deadline - performance.now());
  if (remaining < 250) throw new AttendanceDeviceError('دریافت موقتاً در انتظار است؛ دوباره تلاش کنید.', 503);
  return observeInteractiveWrite<T>(work => prisma.$transaction(work, {
    isolationLevel: 'Serializable', timeout: remaining, ...(deadline === undefined ? {} : { maxWait: Math.min(1_000, remaining) }),
  }), async db => {
    if (deadline !== undefined) {
      const lockBudget = Math.max(1, Math.min(2_000, Math.floor(deadline - performance.now())));
      await db.$executeRaw`SELECT set_config('lock_timeout', ${lockBudget + 'ms'}, true)`;
    }
    await measureWriteLock(() => lockAttendance(db));
    return handler(db);
  });
};

const respond = (handler: (req: AuthRequest, res: Response) => Promise<unknown>) => async (req: AuthRequest, res: Response) => {
  try {
    const data = await handler(req, res);
    if (!res.destroyed) res.json({ success: true, data });
  } catch (e) {
    if (res.destroyed) return;
    reportWriteRequestFailure(res, e);
    const failure = databaseWriteFailure(e);
    if (failure === 'P2028' || failure === 'P2024' || failure === '55P03' || failure === '57014') {
      res.status(503).json({ success: false, error: 'دریافت موقتاً در انتظار است؛ دوباره تلاش کنید.' });
      return;
    }
    const status = e instanceof AttendanceDeviceError ? e.status : e instanceof Prisma.PrismaClientKnownRequestError && ['P2034', 'P2002'].includes(e.code) ? 409 : 400;
    res.status(status).json({ success: false, error: e instanceof AttendanceDeviceError ? e.message : status === 409 ? 'اطلاعات هم‌زمان تغییر کرد؛ دوباره تلاش کنید.' : 'عملیات حضور و غیاب انجام نشد.' });
  }
};
const run = (handler: (req: AuthRequest, db: Prisma.TransactionClient) => Promise<unknown>) =>
  respond(req => attendanceTransaction(db => handler(req, db)));
const safeTerminal = <T extends { tokenHash: string }>(terminal: T) => { const { tokenHash: _secret, ...safe } = terminal; return safe; };

// No browser session is accepted as a machine credential. Scope is one terminal.
router.post('/connector/:terminalId/punches', respond(async (req, res) => {
  const deadline = performance.now() + 8_000;
  const token = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || '')?.[1];
  if (!token) throw new AttendanceDeviceError('اعتبار دریافت‌کننده معتبر نیست.', 401);
  const credential = Buffer.from(tokenHash(token));
  const punches = req.body.punches;
  const now = new Date();
  let clockAllowed = req.body.clockCheck == null;
  let sorted: Parameters<typeof ingestPunches>[2] = [];
  const accepted: Awaited<ReturnType<typeof ingestPunches>> = [];
  let mode: string | undefined;

  // Legacy connectors remove their local queue only after a complete acknowledgement.
  // Durable chunks allow a replay of the original request to finish remaining work.
  const chunkSize = 20;
  for (let offset = 0; offset === 0 || offset < sorted.length; offset += chunkSize) {
    if (req.aborted || res.destroyed) return;
    const result = await attendanceTransaction(async db => {
      const terminal = await db.attendanceTerminal.findUnique({ where: { id: req.params.terminalId } });
      if (!terminal || !timingSafeEqual(credential, Buffer.from(terminal.tokenHash))) {
        throw new AttendanceDeviceError('اعتبار دریافت‌کننده معتبر نیست.', 401);
      }
      if (offset === 0) {
        if (!Array.isArray(punches) || punches.length > 100) throw new AttendanceDeviceError('حداکثر ۱۰۰ رویداد در هر درخواست مجاز است.');
        punches.forEach(punch => validatePunch(punch, now, 300000));
        sorted = [...punches].sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
        try { if (clockAllowed) await recordDeviceClockSample(db, terminal.id, terminal.createdBy, req.body.clockSample, now); }
        catch (error) { if (!(error instanceof AttendanceDeviceError)) throw error; clockAllowed = false; }
      }
      const batch = await ingestPunches(db, terminal, sorted.slice(offset, offset + chunkSize), now, clockAllowed);
      if (offset === 0) await db.attendanceTerminal.update({
        where: { id: terminal.id },
        data: { ...readerObservations(req.body, punches.length, now), lastSeenAt: now, ...(req.body.readOk === true ? { lastReadAt: now } : {}),
          ...(batch.length ? { lastReceivedAt: now } : {}),
          lastError: req.body.readOk === true ? null
            : req.body.connectFailed === true ? connectionFailure : 'خواندن دستگاه تأیید نشده است' },
      });
      return { batch, mode: terminal.mode };
    }, deadline);
    accepted.push(...result.batch.map(({ eventKey, status }) => ({ eventKey, status })));
    mode = result.mode;
  }
  return { accepted, mode };
}));
router.get('/summary', protect, attendanceDeviceView, async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const overlaps = await overlappingAttendanceIds(prisma);
    const [terminals, review, pending] = await Promise.all([
      prisma.attendanceTerminal.findMany({ select: { lastSeenAt: true, lastReadAt: true, lastError: true, readerPendingCount: true, readerClockOffsetMs: true, readerClockMeasuredAt: true } }),
      prisma.attendancePunch.count({ where: { status: { in: ['REVIEW', 'DUPLICATE'] } } }),
      prisma.attendanceInterval.count({ where: actionableAttendanceIntervals(prisma.attendanceInterval.fields.revision, overlaps, parseSecurityBusinessDate()) }),
    ]);
    const health = terminals.map(t => readerHealth(t));
    res.json({ success: true, data: {
      pending: review + pending, disconnected: health.some(t => !t.reading),
      readerOffline: health.some(t => !t.online), readFailed: health.some(t => t.online && !t.reading),
      clockWarning: health.some(t => t.clockWarning),
    } });
  } catch { res.status(500).json({ success: false, error: 'دریافت خلاصه ناموفق بود.' }); }
});
router.get('/state', protect, attendanceDeviceView, async (req: AuthRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const capabilities = await attendanceCapabilities(req.user!.id);
    const personFilter = req.query.personnelId ? { personnelId: String(req.query.personnelId) } : {};
    const pendingOnly = req.query.status === 'pending';
    const overlaps = await overlappingAttendanceIds(prisma, req.query.personnelId ? String(req.query.personnelId) : undefined);
    const today = parseSecurityBusinessDate();
    const actionable = actionableAttendanceIntervals(prisma.attendanceInterval.fields.revision, overlaps, today);
    const [terminals, punches, pending, reviewCount, personnel, assignees, handovers, initialReview, clockSamples] = await Promise.all([
      prisma.attendanceTerminal.findMany({ include: { mappings: { where: { effectiveTo: null } } }, orderBy: { createdAt: 'asc' } }),
      prisma.attendancePunch.findMany({ where: { ...personFilter, ...(req.query.status === 'all' ? {} : pendingOnly ? { status: { in: ['REVIEW', 'DUPLICATE', 'UNMATCHED'] } } : { status: { in: ['REVIEW', 'UNMATCHED', 'DUPLICATE', 'APPLIED', 'LINKED', 'SHADOW'] } }) }, orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], take: 100, ...(req.query.cursor ? { skip: 1, cursor: { id: String(req.query.cursor) } } : {}) }),
      prisma.attendanceInterval.findMany({ where: { attendanceRecord: personFilter, ...(req.query.personnelId && req.query.status === 'all' ? { status: 'ACTIVE' as const } : actionable) }, include: { attendanceRecord: { select: { personnelFirstName: true, personnelLastName: true, personnelId: true } } }, orderBy: [{ enteredAt: 'desc' }, { id: 'desc' }], take: 100, ...(req.query.intervalCursor ? { skip: 1, cursor: { id: String(req.query.intervalCursor) } } : {}) }),
      prisma.attendancePunch.count({ where: { status: { in: ['REVIEW', 'DUPLICATE'] } } }),
      capabilities.manage ? prisma.personnel.findMany({ where: { isActive: true }, select: { id: true, firstName: true, lastName: true }, orderBy: { lastName: 'asc' } }) : [],
      prisma.securityPersonnel.findMany({ where: { isActive: true, user: { isActive: true } }, select: { userId: true, user: { select: { firstName: true, lastName: true } } } }),
      prisma.attendanceReviewHandover.findMany({ orderBy: { createdAt: 'desc' }, take: 10 }),
      todayMappingScans(prisma),
      prisma.attendanceDeviceAudit.findMany({ where: { action: 'CLOCK_MEASURED', createdAt: { gte: new Date(Date.now() - 120000) } }, distinct: ['terminalId'], orderBy: { createdAt: 'desc' }, select: { terminalId: true, evidence: true } }),
    ]);
    const includeCases = req.query.includePendingCases === 'true' && !req.query.personnelId;
    const personPending = await prisma.$queryRaw<{
      personnelId: string;
      count: number;
      name?: string | null;
      cases?: Prisma.JsonArray;
    }[]>(Prisma.sql`
      WITH pending AS (
        SELECT p."personnelId", p.id, COALESCE(p."correctedOccurredAt", p."occurredAt") AS sort_at,
          ${includeCases ? Prisma.sql`jsonb_build_object(
            'id', p.id, 'kind', 'punch', 'status', p.status, 'reason', p.reason,
            'deviceCode', p."deviceCode",
            'occurredAt', COALESCE(p."correctedOccurredAt", p."occurredAt") AT TIME ZONE 'UTC'
          )` : Prisma.sql`NULL::jsonb`} AS detail,
          p."nameSnapshot" AS recorded_name
        FROM attendance_punches p
        WHERE p.status IN ('REVIEW', 'DUPLICATE') AND p."personnelId" IS NOT NULL
        UNION ALL
        SELECT r."personnelId", i.id, COALESCE(i."enteredAt", i."exitedAt", i."createdAt"),
          ${includeCases ? Prisma.sql`jsonb_build_object(
            'id', i.id, 'kind', 'interval', 'enteredAt', i."enteredAt" AT TIME ZONE 'UTC',
            'exitedAt', i."exitedAt" AT TIME ZONE 'UTC', 'exitUnknown', i."exitUnknown",
            'hasConflict', ${overlaps.length ? Prisma.sql`i.id IN (${Prisma.join(overlaps)})` : Prisma.sql`FALSE`}
          )` : Prisma.sql`NULL::jsonb`},
          NULLIF(concat_ws(' ', r."personnelFirstName", r."personnelLastName"), '')
        FROM attendance_intervals i JOIN attendance_records r ON r.id = i."attendanceRecordId"
        WHERE r."personnelId" IS NOT NULL AND i.status = 'ACTIVE'
          AND ((i."exitUnknown" AND i."exitSource" IS DISTINCT FROM ${DAY_ROLLOVER_SOURCE}
                AND (i."confirmedAt" IS NULL OR i."confirmedRevision" <> i.revision))
            OR i."enteredAt" IS NULL
            OR (NOT i."exitUnknown" AND i."exitedAt" IS NULL AND r.date < ${today} AND i."enteredAt" >= ${tehranDayBoundary(today)})
            OR ${overlaps.length ? Prisma.sql`i.id IN (${Prisma.join(overlaps)})` : Prisma.sql`FALSE`})
      )
      SELECT pending."personnelId", count(*)::int AS count
        ${includeCases ? Prisma.sql`,
          COALESCE(NULLIF(concat_ws(' ', person."firstName", person."lastName"), ''),
            max(NULLIF(pending.recorded_name, ''))) AS name,
          jsonb_agg(pending.detail ORDER BY pending.sort_at DESC, pending.id DESC) AS cases
        ` : Prisma.empty}
      FROM pending
      ${includeCases ? Prisma.sql`LEFT JOIN personnel person ON person.id = pending."personnelId"` : Prisma.empty}
      GROUP BY pending."personnelId"
        ${includeCases ? Prisma.sql`, person."firstName", person."lastName" ORDER BY name, pending."personnelId"` : Prisma.empty}
    `);
    const pendingIntervalsCount = await prisma.attendanceInterval.count({ where: actionable });
    const rosterDate = parseSecurityBusinessDate();
    const roster = capabilities.manage ? await prisma.securityAttendanceRosterMembership.findMany({ where: { effectiveFrom: { lte: rosterDate }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: rosterDate } }] }, select: { personnelId: true } }) : [];
    res.json({ success: true, data: { personPending, clockSamples, initialReview, pendingIntervalsCount, rosterIds: roster.map(r => r.personnelId), capabilities, terminals: terminals.map(t => ({ ...safeTerminal(t), health: readerHealth(t) })), punches, intervals: pending.map(i => ({ ...i, unknownExitConfirmed: isUnknownExitConfirmed(i), hasConflict: overlaps.includes(i.id), handoverRequired: overlaps.includes(i.id) || !onlyDeferredUnknownTimes([i], securityDateKeyFromInstant(new Date())) })), reviewCount, personnel, assignees, handovers } });
  } catch { res.status(500).json({ success: false, error: 'دریافت وضعیت دستگاه ناموفق بود.' }); }
});
router.get('/absence-cases', protect, attendanceDeviceReview, async (req: AuthRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const snapshot = await prisma.$transaction(async db => {
      const data = await unresolvedAbsenceDays(db);
      const handoverRequired = await isReviewHandoverRequired(db, req.user!.id, data);
      const canManageDays = data.some(row => row.issues.some(issue => ['SCHEDULE_UNCONFIGURED', 'REST_UNASSIGNED'].includes(issue))) &&
        (await authorizeHrUser(db, req.user!.id, { workspaceLevel: 'EDIT', feature: { code: 'PERSONNEL', level: 'EDIT' }, actionPermissionCodes: ['MANAGE_PERSONNEL_SCHEDULE'] })).allowed;
      return { data, handoverRequired, canManageDays };
    }, { isolationLevel: 'RepeatableRead', timeout: 30000 });
    res.json({ success: true, ...snapshot });
  }
  catch { res.status(400).json({ success: false, error: 'دریافت موارد عدم حضور ناموفق بود.' }); }
});
router.post('/absence-decisions', protect, attendanceDeviceReview, run((req, db) => confirmFactualAbsence(db, req.body, req.user!.id)));
router.post('/terminals', protect, attendanceDeviceManage, run(async (req, db) => {
  const name = String(req.body.name || '').trim();
  if (!name || name.length > 100) throw new AttendanceDeviceError('نام دستگاه الزامی است.');
  const token = newTerminalToken();
  const terminal = await db.attendanceTerminal.create({ data: { name, tokenHash: tokenHash(token), createdBy: req.user!.id } });
  await db.attendanceTerminalPeriod.create({ data: { terminalId: terminal.id, mode: 'SHADOW', startsAt: new Date() } });
  await deviceAudit(db, terminal.id, req.user!.id, 'CREATED', 'ایجاد دریافت‌کننده در حالت مقایسه‌ای', { name });
  return { ...safeTerminal(terminal), token };
}));
router.post('/terminals/:id/mode', protect, attendanceDeviceManage, run(async (req, db) => {
  const reason = requireReason(req.body.reason);
  const mode = req.body.mode;
  if (!['SHADOW', 'ACTIVE', 'PAUSED'].includes(mode)) throw new AttendanceDeviceError('وضعیت معتبر نیست.');
  const terminal = await db.attendanceTerminal.findUniqueOrThrow({ where: { id: req.params.id } });
  const at = new Date();
  if (mode === 'ACTIVE' && !terminal.activatedAt) {
    const mappings = await db.attendanceTerminalMapping.findMany({ where: { terminalId: terminal.id, effectiveTo: null, ignored: false } });
    if (!mappings.length || mappings.some(m => m.initialState === 'UNKNOWN')) throw new AttendanceDeviceError('وضعیت اولیه همه اتصال‌ها را تعیین تکلیف کنید.');
  }
  await db.attendanceTerminalPeriod.updateMany({ where: { terminalId: terminal.id, endsAt: null }, data: { endsAt: at } });
  await db.attendanceTerminalPeriod.create({ data: { terminalId: terminal.id, mode, startsAt: at } });
  const updated = await db.attendanceTerminal.update({ where: { id: terminal.id }, data: { mode, ...(mode === 'ACTIVE' && !terminal.activatedAt ? { activatedAt: at } : {}) } });
  await deviceAudit(db, terminal.id, req.user!.id, 'MODE_CHANGED', reason, { before: terminal.mode, after: mode });
  return safeTerminal(updated);
}));
router.post('/terminals/:id/mappings', protect, attendanceDeviceManage, run(async (req, db) => {
  const reason = requireReason(req.body.reason);
  const code = String(req.body.deviceCode || '');
  if (!/^[\w-]{1,64}$/.test(code) || !['UNKNOWN', 'INSIDE', 'OUTSIDE'].includes(req.body.initialState)) throw new AttendanceDeviceError('کد یا وضعیت اولیه معتبر نیست.');
  const terminalId = req.params.id;
  const at = new Date();
  const person = req.body.personnelId ? await db.personnel.findUnique({ where: { id: String(req.body.personnelId) } }) : null;
  if (!req.body.ignored && !person?.isActive) throw new AttendanceDeviceError('پرسنل فعال انتخاب کنید.');
  const before = await db.attendanceTerminalMapping.findMany({ where: { terminalId, deviceCode: code, effectiveTo: null } });
  await db.attendanceTerminalMapping.updateMany({ where: { terminalId, deviceCode: code, effectiveTo: null }, data: { effectiveTo: at } });
  const mapping = await db.attendanceTerminalMapping.create({ data: { terminalId, deviceCode: code, personnelId: req.body.ignored ? null : person!.id, nameSnapshot: req.body.ignored ? null : `${person!.firstName} ${person!.lastName}`, ignored: Boolean(req.body.ignored), initialState: req.body.initialState, effectiveFrom: at, createdBy: req.user!.id } });
  await deviceAudit(db, terminalId, req.user!.id, 'MAPPING_CHANGED', reason, { before, after: mapping });
  return mapping;
}));
router.post('/mappings/:id/initial-state', protect, attendanceDeviceManage, run((req, db) => setMappingInitialState(db, req.params.id, req.body, req.user!.id)));
router.post('/mappings/:id/end', protect, attendanceDeviceManage, run(async (req, db) => {
  const reason = requireReason(req.body.reason);
  const before = await db.attendanceTerminalMapping.findUniqueOrThrow({ where: { id: req.params.id } });
  if (before.effectiveTo) throw new AttendanceDeviceError('اتصال قبلاً متوقف شده است.', 409);
  const after = await db.attendanceTerminalMapping.update({ where: { id: before.id }, data: { effectiveTo: new Date() } });
  await deviceAudit(db, before.terminalId, req.user!.id, 'MAPPING_ENDED', reason, { before, after });
  return after;
}));
router.post('/punches/:id/resolve', protect, attendanceDeviceReview, run((req, db) => resolvePunch(db, req.params.id, req.body, req.user!.id)));
router.post('/confirm', protect, attendanceDeviceReview, run((req, db) => confirmIntervals(db, req.body.intervals, req.user!.id)));
router.post('/intervals/:id/correction-preview', protect, attendanceDeviceReview, run((req, db) => previewAttendanceCorrection(db, req.params.id, req.body, req.user!.id)));
router.post('/intervals/:id/correction', protect, attendanceDeviceReview, run((req, db) => applyAttendanceCorrection(db, req.params.id, req.body, req.user!.id)));
router.post('/intervals/:id/unknown-exit', protect, attendanceDeviceReview, run((req, db) => applyAttendanceCorrection(db, req.params.id, { ...req.body, action: 'UNKNOWN_EXIT' }, req.user!.id)));
router.post('/intervals/:id/confirm-unknown-exit', protect, attendanceDeviceReview, run((req, db) => confirmUnknownExit(db, req.params.id, req.body, req.user!.id)));
router.post('/handover', protect, attendanceDeviceReview, run(async (req, db) => {
  const reason = requireReason(req.body.reason);
  const assigneeId = String(req.body.assigneeId || '');
  if (assigneeId === req.user!.id || !(await attendanceCapabilities(assigneeId)).review) throw new AttendanceDeviceError('مسئول پیگیری دیگری با اختیار رسیدگی انتخاب کنید.');
  const pending = await reviewFingerprint(db);
  return db.attendanceReviewHandover.create({ data: { actorId: req.user!.id, assigneeId, reason, pendingCount: pending.count, evidenceHash: pending.hash } });
}));
export default router;
