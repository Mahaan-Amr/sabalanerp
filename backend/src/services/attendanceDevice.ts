import { DAY_ROLLOVER_REASON, DAY_ROLLOVER_SOURCE, isDeferredDayExit, isUnknownExitConfirmed } from './attendanceDayBoundary';
import { unresolvedAbsenceDays } from './attendanceAbsenceDecision';
import { createHash, randomBytes } from 'node:crypto';
import { AttendanceIntervalStatus, AttendanceWorkScheduleStatus, Prisma, type AttendancePunch, type AttendanceTerminal, type AttendanceTerminalMapping } from '@prisma/client';
import { calculateDelayMinutes, calculateScheduledOvertime, loadApplicableWorkSchedules, resolveWorkScheduleDay } from '../utils/personnelWorkSchedule';
import { parseSecurityBusinessDate, securityDateKeyFromInstant, securityNowTime } from '../utils/securityBusinessDate';

type DB = Prisma.TransactionClient;
const CLOCK_WINDOW_MS = 120000;
export class AttendanceDeviceError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export const newTerminalToken = () => randomBytes(32).toString('hex');
export const lockAttendance = (db: DB) => db.$executeRaw`SELECT pg_advisory_xact_lock(164000145)`;
export const deviceAudit = (db: DB, terminalId: string, actorId: string, action: string, reason: string, evidence: object) =>
  db.attendanceDeviceAudit.create({ data: { terminalId, actorId, action, reason, evidence: JSON.parse(JSON.stringify(evidence)) } });
export const requireReason = (value: unknown) => {
  if (typeof value !== 'string' || !value.trim() || value.length > 1000) throw new AttendanceDeviceError('دلیل معتبر الزامی است.');
  return value.trim();
};

export async function todayMappingScans(db: DB, now = new Date()) {
  const dateKey = securityDateKeyFromInstant(now);
  const rows = await db.$queryRaw<{ mappingId: string; latestScanAt: Date | null; latestCorrectedScanAt: Date | null; scanCount: number }[]>`
    SELECT m.id AS "mappingId", max(p."occurredAt") AS "latestScanAt", (array_agg(p."correctedOccurredAt" ORDER BY p."occurredAt" DESC) FILTER (WHERE p.id IS NOT NULL))[1] AS "latestCorrectedScanAt", count(p.id)::int AS "scanCount"
    FROM attendance_terminal_mappings m
    LEFT JOIN attendance_punches p ON p."terminalId" = m."terminalId"
      AND p."deviceCode" = m."deviceCode" AND p."personnelId" = m."personnelId"
      AND p."occurredAt" >= ((${dateKey}::date::timestamp AT TIME ZONE 'Asia/Tehran') AT TIME ZONE 'UTC')
      AND p."occurredAt" < (((${dateKey}::date + 1)::timestamp AT TIME ZONE 'Asia/Tehran') AT TIME ZONE 'UTC')
    WHERE m."effectiveTo" IS NULL AND NOT m.ignored AND m."personnelId" IS NOT NULL
    GROUP BY m.id`;
  return { dateKey, rows };
}

export async function setMappingInitialState(db: DB, mappingId: string, input: { initialState: string; expectedInitialState: string; reason: string }, actorId: string) {
  const reason = requireReason(input.reason);
  if (!['UNKNOWN', 'INSIDE', 'OUTSIDE'].includes(input.initialState)) throw new AttendanceDeviceError('وضعیت اولیه معتبر نیست.');
  const before = await db.attendanceTerminalMapping.findUniqueOrThrow({ where: { id: mappingId }, include: { terminal: true } });
  if (before.effectiveTo || before.ignored || !before.personnelId) throw new AttendanceDeviceError('اتصال فعال پرسنل را انتخاب کنید.');
  if (before.terminal.mode !== 'SHADOW' || before.terminal.activatedAt) throw new AttendanceDeviceError('بررسی وضعیت اولیه فقط پیش از اولین فعال‌سازی و در حالت مقایسه‌ای مجاز است.');
  if (before.initialState !== input.expectedInitialState) throw new AttendanceDeviceError('وضعیت هم‌زمان تغییر کرده است؛ دوباره بررسی کنید.', 409);
  const updated = await db.attendanceTerminalMapping.update({ where: { id: mappingId }, data: { initialState: input.initialState } });
  // This is a reviewed setup baseline, not a movement or an identity reassignment.
  await deviceAudit(db, before.terminalId, actorId, 'INITIAL_STATE_REVIEWED', reason, { mappingId, personnelId: before.personnelId, before: before.initialState, after: updated.initialState, reviewedAt: new Date().toISOString() });
  return updated;
}

export async function recordDeviceClockSample(db: DB, terminalId: string, actorId: string, value: unknown, now = new Date()) {
  if (value == null) return;
  const sample = value as { offsetMs: number; uncertaintyMs: number; measuredAt: string };
  const measuredAt = new Date(sample.measuredAt);
  if (!Number.isFinite(sample.offsetMs) || Math.abs(sample.offsetMs) > 300000 || !Number.isFinite(sample.uncertaintyMs) || sample.uncertaintyMs < 0 || sample.uncertaintyMs > 15000 || !Number.isFinite(measuredAt.getTime()) || Math.abs(now.getTime() - measuredAt.getTime()) > CLOCK_WINDOW_MS) {
    throw new AttendanceDeviceError('نمونه اختلاف ساعت معتبر یا تازه نیست.');
  }
  const latest = await db.attendanceDeviceAudit.findFirst({ where: { terminalId, action: 'CLOCK_MEASURED' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
  if ((latest?.evidence as { measuredAt?: string } | null)?.measuredAt === measuredAt.toISOString()) return;
  await deviceAudit(db, terminalId, actorId, 'CLOCK_MEASURED', 'اندازه‌گیری فقط‌خواندنی اختلاف ساعت؛ حفظ زمان خام دستگاه', { offsetMs: sample.offsetMs, uncertaintyMs: sample.uncertaintyMs, measuredAt: measuredAt.toISOString() });
}
const time = (d: Date) => securityNowTime(d);
export async function refreshDeviceAttendance(db: DB, recordId: string) {
  const record = await db.attendanceRecord.findUniqueOrThrow({ where: { id: recordId }, include: { intervals: { where: { status: 'ACTIVE' }, orderBy: { enteredAt: 'asc' } } } });
  const rows = record.intervals.sort((a, b) => (a.enteredAt || a.observedInsideAt!).getTime() - (b.enteredAt || b.observedInsideAt!).getTime());
  const pending = rows.some(i => !i.enteredAt || !i.exitedAt || i.exitUnknown);
  const first = rows[0];
  const last = rows.at(-1);
  const delay = first?.enteredAt && record.scheduledStartTime && record.workScheduleStatus === 'WORKDAY' ? calculateDelayMinutes(time(first.enteredAt), record.scheduledStartTime) : record.workScheduleStatus === 'NON_WORKING_DAY' ? 0 : null;
  const duration = rows.reduce((n, i) => n + (i.enteredAt && i.exitedAt ? Math.floor((i.exitedAt.getTime() - i.enteredAt.getTime()) / 60000) : 0), 0);
  const overtime = pending ? null : record.workScheduleStatus === 'NON_WORKING_DAY' ? duration : last?.exitedAt && record.scheduledStartTime && record.scheduledEndTime ? calculateScheduledOvertime(time(last.exitedAt), record.scheduledStartTime, record.scheduledEndTime) : null;
  const marker = pending ? 'زمان حضور در انتظار تکمیل' : 'تردد معتبر دستگاه؛ ثبت سیستمی';
  await db.attendanceRecord.update({ where: { id: recordId }, data: {
    entryTime: first?.enteredAt ? time(first.enteredAt) : null, exitTime: last?.exitedAt ? time(last.exitedAt) : null,
    delayMinutes: delay, overtimeMinutes: overtime, overtimePending: pending,
    status: first ? delay && delay > 0 ? 'LATE' : 'PRESENT' : 'ABSENT',
    notes: [record.notes?.split('\n').filter(s => !s.startsWith('[دستگاه]')).join('\n'), rows.some(i => i.entrySource === 'DEVICE' || i.exitSource === 'DEVICE' || i.exitUnknown) ? `[دستگاه] ${marker}` : null].filter(Boolean).join('\n') || null,
  } });
}

export type PunchInput = { deviceCode: string; occurredAt: string; verifyMode: number; inOutRaw: number };
export function validatePunch(input: PunchInput, now = new Date(), maxFutureMs = 5000) {
  if (!input || typeof input.deviceCode !== 'string' || !/^[\w-]{1,64}$/.test(input.deviceCode) || typeof input.occurredAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(input.occurredAt) || !Number.isInteger(input.verifyMode) || !Number.isInteger(input.inOutRaw)) throw new AttendanceDeviceError('رویداد دستگاه معتبر نیست؛ زمان باید منطقه زمانی داشته باشد.');
  const at = new Date(input.occurredAt);
  if (!Number.isFinite(at.getTime()) || at.getTime() > now.getTime() + maxFutureMs) throw new AttendanceDeviceError('ساعت دستگاه در آینده یا نامعتبر است.');
  return { at, key: tokenHash(JSON.stringify([input.deviceCode, at.toISOString(), input.verifyMode, input.inOutRaw])) };
}

async function rostered(db: DB, personnelId: string, at: Date) {
  return db.securityAttendanceRosterMembership.findFirst({ where: { personnelId, effectiveFrom: { lte: parseSecurityBusinessDate(at.toISOString()) }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: parseSecurityBusinessDate(at.toISOString()) } }] } });
}
async function recordForEntry(db: DB, personnelId: string, at: Date) {
  const person = await db.personnel.findUniqueOrThrow({ where: { id: personnelId }, include: { department: true, user: { select: { id: true } } } });
  const date = parseSecurityBusinessDate(at.toISOString());
  const record = await db.attendanceRecord.findFirst({ where: { personnelId, date } });
  if (record) return record;
  const schedules = await loadApplicableWorkSchedules(db, [personnelId], date);
  const schedule = resolveWorkScheduleDay(schedules.get(personnelId), date);
  return db.attendanceRecord.create({ data: {
    personnelId, employeeId: person.user?.id, date, status: 'PRESENT',
    personnelFirstName: person.firstName, personnelLastName: person.lastName,
    departmentId: person.department?.id, departmentName: person.department?.name, departmentNamePersian: person.department?.namePersian,
    workScheduleStatus: schedule.status, scheduledStartTime: schedule.day?.startTime, scheduledEndTime: schedule.day?.endTime,
  } });
}
async function applyMovement(db: DB, punchId: string, personnelId: string, direction: 'ENTRY' | 'EXIT', at: Date, actorId?: string) {
  const rows = await db.attendanceInterval.findMany({ where: { attendanceRecord: { personnelId }, status: 'ACTIVE' }, orderBy: { enteredAt: 'desc' } });
  const open = rows.find(i => !i.exitedAt && !i.exitUnknown);
  let interval;
  if (direction === 'ENTRY') {
    if (open || rows.some(i => (i.exitedAt && i.exitedAt > at) || (i.enteredAt || i.observedInsideAt!) >= at)) throw new AttendanceDeviceError('ترتیب ترددها یا حضور باز نیازمند بررسی است.', 409);
    const record = await recordForEntry(db, personnelId, at);
    interval = await db.attendanceInterval.create({ data: { attendanceRecordId: record.id, enteredAt: at, entryRecordedBy: actorId || null, entrySource: 'DEVICE', revision: 1, confirmedRevision: actorId ? 1 : 0, confirmedBy: actorId, confirmedAt: actorId ? new Date() : null } });
  } else {
    if (!open || at <= (open.enteredAt || open.observedInsideAt!) || rows.some(i => (i.enteredAt || i.observedInsideAt!) > at)) throw new AttendanceDeviceError('ورود باز معتبر برای این خروج پیدا نشد.', 409);
    interval = await db.attendanceInterval.update({ where: { id: open.id }, data: { exitedAt: at, exitSource: 'DEVICE', exitRecordedBy: actorId || null, revision: { increment: 1 }, confirmedRevision: actorId ? open.revision + 1 : 0, confirmedBy: actorId || null, confirmedAt: actorId ? new Date() : null } });
  }
  await db.attendancePunch.update({ where: { id: punchId }, data: { status: actorId ? 'CONFIRMED' : 'APPLIED', direction, intervalId: interval.id, reviewedBy: actorId, reviewedAt: actorId ? new Date() : null, reason: null } });
  await refreshDeviceAttendance(db, interval.attendanceRecordId);
  return interval;
}

type ClockEvidence = { offsetMs: number; uncertaintyMs: number; measuredAt: string };
const BACKLOG_TIME_BASIS = 'DEVICE_TIME_AFTER_DELAY';
type PunchAcknowledgement = Pick<AttendancePunch, 'eventKey' | 'status'>;

// Always called inside a serializable transaction holding lockAttendance.
export async function ingestPunches(db: DB, terminal: AttendanceTerminal, inputs: PunchInput[], now = new Date(), clockAllowed = true) {
  if (!inputs.length) return [];
  const ordered = inputs.map(input => ({ input, ...validatePunch(input, now, 300000) }))
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  const saved = await db.attendancePunch.findMany({
    where: { terminalId: terminal.id, eventKey: { in: ordered.map(punch => punch.key) } },
    select: { eventKey: true, status: true },
  });
  const accepted = new Map(saved.map(punch => [punch.eventKey, punch]));
  const newPunches = ordered.filter(punch => !accepted.has(punch.key));
  if (!newPunches.length) return ordered.map(punch => accepted.get(punch.key)!);

  const clock = clockAllowed && await db.attendanceDeviceAudit.findFirst({
    where: { terminalId: terminal.id, action: 'CLOCK_MEASURED' },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const evidence = (clock ? clock.evidence : null) as ClockEvidence | null;
  const measuredAt = evidence ? Date.parse(evidence.measuredAt) : NaN;
  const receiptTime = now.getTime();
  const currentClock = evidence
    && Number.isFinite(evidence.offsetMs) && Math.abs(evidence.offsetMs) <= 300000
    && Number.isFinite(evidence.uncertaintyMs) && evidence.uncertaintyMs >= 0 && evidence.uncertaintyMs <= 15000
    && Math.abs(receiptTime - measuredAt) <= CLOCK_WINDOW_MS
    ? evidence : null;
  const backlogCutoff = Math.min(measuredAt, receiptTime) - CLOCK_WINDOW_MS;
  const timed = newPunches.map(({ input, at: rawAt, key }) => {
    const estimate = currentClock ? rawAt.getTime() + currentClock.offsetMs : NaN;
    const correctedAt = Math.abs(estimate - measuredAt) <= CLOCK_WINDOW_MS && estimate <= receiptTime + 15000
      ? new Date(estimate) : null;
    // The receipt sample establishes a delay, but cannot calibrate the clock at the old scan.
    // Keep raw backlog times before the range of corrected live times.
    const delayed = currentClock && Math.max(rawAt.getTime(), estimate) < backlogCutoff;
    const clockEvidence = correctedAt ? currentClock! : delayed ? { ...currentClock, timeBasis: BACKLOG_TIME_BASIS } : undefined;
    return { input, rawAt, key, at: correctedAt ?? rawAt, correctedAt, clockEvidence };
  });
  const earliest = new Date(Math.min(...timed.map(punch => punch.at.getTime())));
  const latest = new Date(Math.max(...timed.map(punch => punch.at.getTime())));
  const mappings = await db.attendanceTerminalMapping.findMany({
    where: {
      terminalId: terminal.id, deviceCode: { in: [...new Set(timed.map(punch => punch.input.deviceCode))] },
      effectiveFrom: { lte: latest }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: earliest } }],
    },
    orderBy: { effectiveFrom: 'desc' },
  });
  const mappingByCode = new Map<string, AttendanceTerminalMapping[]>();
  for (const mapping of mappings) {
    const candidates = mappingByCode.get(mapping.deviceCode);
    if (candidates) candidates.push(mapping);
    else mappingByCode.set(mapping.deviceCode, [mapping]);
  }
  const periods = terminal.activatedAt && terminal.mode === 'ACTIVE' ? await db.attendanceTerminalPeriod.findMany({
    where: { terminalId: terminal.id, startsAt: { lte: latest }, OR: [{ endsAt: null }, { endsAt: { gt: earliest } }] },
    orderBy: { startsAt: 'desc' },
  }) : [];

  let pending: Prisma.AttendancePunchCreateManyInput[] = [];
  const flush = async () => {
    if (!pending.length) return;
    await db.attendancePunch.createMany({ data: pending });
    pending = [];
  };

  for (const { input, rawAt, at, key, correctedAt, clockEvidence } of timed) {
    if (accepted.has(key)) continue;
    const mapping = mappingByCode.get(input.deviceCode)?.find(row =>
      row.effectiveFrom <= at && (!row.effectiveTo || row.effectiveTo > at));
    const period = periods.find(row => row.startsAt <= at && (!row.endsAt || row.endsAt > at));
    const data = {
      terminalId: terminal.id, eventKey: key, deviceCode: input.deviceCode, occurredAt: rawAt,
      correctedOccurredAt: correctedAt, clockEvidence,
      receivedAt: now, verifyMode: input.verifyMode, inOutRaw: input.inOutRaw,
      personnelId: mapping?.personnelId, nameSnapshot: mapping?.nameSnapshot, mappingId: mapping?.id,
    };
    const decision = mapping?.ignored ? ['IGNORED', 'عمداً کنارگذاشته‌شده']
      : !mapping?.personnelId ? ['UNMATCHED', 'نیازمند تطبیق هویت در زمان وقوع']
      : !terminal.activatedAt ? ['SHADOW', 'دریافت مقایسه‌ای؛ حضور عملیاتی تغییر نکرد']
      : at < terminal.activatedAt ? ['BEFORE_START', 'پیش از شروع ثبت خودکار']
      : terminal.mode !== 'ACTIVE' || period?.mode !== 'ACTIVE' ? ['REVIEW', 'دریافت مقایسه‌ای یا توقف عمدی؛ نیازمند بررسی']
      : !clockEvidence ? ['REVIEW', 'اندازه‌گیری معتبر ساعت نزدیک اسکن موجود نیست؛ ساعت واقعی را بررسی کنید']
      : null;
    if (decision) {
      const [status, reason] = decision;
      pending.push({ ...data, status, reason });
      accepted.set(key, { eventKey: key, status });
      continue;
    }
    // Movement decisions must see earlier reviews and movements in the batch.
    await flush();
    const punch = await db.attendancePunch.create({ data: { ...data, status: 'REVIEW' } });
    accepted.set(key, await applyActivePunch(db, terminal, mapping!, punch, at));
  }
  await flush();
  return ordered.map(punch => accepted.get(punch.key)!);
}

export async function ingestPunch(db: DB, terminalId: string, input: PunchInput, now = new Date(), clockAllowed = true) {
  const terminal = await db.attendanceTerminal.findUniqueOrThrow({ where: { id: terminalId } });
  const [{ eventKey }] = await ingestPunches(db, terminal, [input], now, clockAllowed);
  return db.attendancePunch.findUniqueOrThrow({ where: { terminalId_eventKey: { terminalId, eventKey } } });
}

async function applyActivePunch(
  db: DB, terminal: AttendanceTerminal, mapping: AttendanceTerminalMapping,
  punch: AttendancePunch, at: Date,
): Promise<PunchAcknowledgement> {
  const terminalId = terminal.id;
  const set = (status: string, reason: string, extra: object = {}) =>
    db.attendancePunch.update({ where: { id: punch.id }, data: { status, reason, ...extra } });

  const person = await db.personnel.findUnique({ where: { id: mapping.personnelId! } });
  if (await db.user.findFirst({ where: { personnelId: mapping.personnelId, securityPersonnel: { isActive: true } } })) return set('IGNORED', 'حضور خود نگهبان طبق روال دستی موجود است');
  if (!person?.isActive || !await rostered(db, person.id, at)) return set('REVIEW', 'پرسنل فعال عضو فهرست گارد نیست');
  const rows = await db.attendanceInterval.findMany({ where: { attendanceRecord: { personnelId: person.id }, status: 'ACTIVE' }, orderBy: { enteredAt: 'asc' } });
  const boundaries = rows.flatMap(i => [...(i.enteredAt ? [{ at: i.enteredAt, direction: 'ENTRY', interval: i, source: i.entrySource }] : []), ...(i.exitedAt ? [{ at: i.exitedAt, direction: 'EXIT', interval: i, source: i.exitSource }] : [])]).sort((a, b) => a.at.getTime() - b.at.getTime());
  const dayKey = securityDateKeyFromInstant(at);
  const dayStart = new Date(`${dayKey}T00:00:00+03:30`);
  const near = boundaries.filter(b => securityDateKeyFromInstant(b.at) === dayKey && Math.abs(b.at.getTime() - at.getTime()) <= 120000);
  // Linking to a manual boundary must be unambiguous and have no intervening movement.
  const manual = near.filter(b => b.source === 'MANUAL' || (b.direction === 'EXIT' && !b.source));
  const candidate = manual.length === 1 ? manual[0] : null;
  if (candidate && !boundaries.some(b => b !== candidate && b.at.getTime() >= Math.min(at.getTime(), candidate.at.getTime()) && b.at.getTime() <= Math.max(at.getTime(), candidate.at.getTime()))) {
    return set('LINKED', 'شاهد دستگاه برای ثبت دستی؛ زمان دستی حفظ شد', { intervalId: candidate.interval.id, direction: candidate.direction });
  }
  const [previous] = await db.$queryRaw<{ occurredAt: Date; correctedOccurredAt: Date | null; terminalId: string; timeBasis: string | null }[]>`
    SELECT "occurredAt", "correctedOccurredAt", "terminalId", "clockEvidence"->>'timeBasis' AS "timeBasis"
    FROM attendance_punches
    WHERE "personnelId" = ${person.id} AND id <> ${punch.id}
      AND status IN ('APPLIED', 'CONFIRMED', 'LINKED')
      AND COALESCE("correctedOccurredAt", "occurredAt") <= ${at}
    ORDER BY COALESCE("correctedOccurredAt", "occurredAt") DESC
    LIMIT 1`;
  if (previous) {
    const previousAt = previous.correctedOccurredAt ?? previous.occurredAt;
    const useSourceTimes = previous.terminalId === terminalId
      && (previous.timeBasis === BACKLOG_TIME_BASIS || (punch.clockEvidence as { timeBasis?: string } | null)?.timeBasis === BACKLOG_TIME_BASIS);
    const elapsed = useSourceTimes ? punch.occurredAt.getTime() - previous.occurredAt.getTime() : at.getTime() - previousAt.getTime();
    if (securityDateKeyFromInstant(previousAt) === dayKey && elapsed >= 0 && elapsed <= 10000) return set('IGNORED', 'اسکن تکراری تا ۱۰ ثانیه؛ خودکار کنار گذاشته شد');
  }
  if (await db.attendancePunch.findFirst({ where: { personnelId: person.id, id: { not: punch.id }, status: 'REVIEW', OR: [{ correctedOccurredAt: { gte: dayStart, lte: at } }, { correctedOccurredAt: null, occurredAt: { gte: dayStart, lte: at } }] } })) return set('REVIEW', 'تردد وابسته به ابهام قبلی');
  if (boundaries.some(b => b.at > at)) return set('REVIEW', 'رویداد دیررس؛ ترتیب یا ثبت دستی نیازمند بررسی');
  const priorOpen = rows.filter(i => !i.exitedAt && !i.exitUnknown && securityDateKeyFromInstant(i.enteredAt || i.observedInsideAt!) < dayKey);
  if (priorOpen.length > 1 || priorOpen.some(i => (i.enteredAt || i.observedInsideAt!) < terminal.activatedAt!)) return set('REVIEW', 'حضور باز قدیمی یا متعارض پیش از راه‌اندازی؛ ابتدا واقعیت سابقه را بررسی کنید.');
  const open = rows.find(i => !i.exitedAt && !i.exitUnknown && !priorOpen.includes(i));
  if (open && !open.enteredAt) return set('REVIEW', 'ساعت ورود نامعلوم است؛ بررسی نگهبان لازم است');
  const evidenceSinceMapping = boundaries.some(b => b.at >= mapping.effectiveFrom);
  if (!evidenceSinceMapping && securityDateKeyFromInstant(mapping.effectiveFrom) === dayKey && (mapping.initialState === 'UNKNOWN' || (mapping.initialState === 'INSIDE') !== Boolean(open))) return set('REVIEW', 'وضعیت یا ساعت ورود اولیه نامعلوم یا ناسازگار است');
  const direction = open ? 'EXIT' : 'ENTRY';
  await db.$executeRawUnsafe('SAVEPOINT attendance_apply');
  try {
    for (const before of priorOpen) {
      const after = await db.attendanceInterval.update({ where: { id: before.id }, data: { exitUnknown: true, exitSource: DAY_ROLLOVER_SOURCE, exitReason: DAY_ROLLOVER_REASON, exitRecordedBy: null, revision: { increment: 1 }, confirmedRevision: 0, confirmedBy: null, confirmedAt: null } });
      const evidence = { actorType: 'SYSTEM', triggerPunchId: punch.id, dayKey, before, after };
      await deviceAudit(db, terminalId, terminal.createdBy, 'DAY_ROLLOVER_UNKNOWN_EXIT', DAY_ROLLOVER_REASON, evidence);
      await db.attendanceIntervalAudit.create({ data: { intervalId: before.id, actorId: terminal.createdBy, action: 'SYSTEM_DAY_ROLLOVER', reason: DAY_ROLLOVER_REASON, beforeData: JSON.parse(JSON.stringify(before)), afterData: JSON.parse(JSON.stringify({ ...after, automation: { actorType: 'SYSTEM', triggerPunchId: punch.id, dayKey } })) } });
      await refreshDeviceAttendance(db, before.attendanceRecordId);
    }
    await applyMovement(db, punch.id, person.id, direction, at);
    await db.$executeRawUnsafe('RELEASE SAVEPOINT attendance_apply');
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') throw error;
    await db.$executeRawUnsafe('ROLLBACK TO SAVEPOINT attendance_apply');
    if (!(error instanceof AttendanceDeviceError) && !(error instanceof Prisma.PrismaClientKnownRequestError)) throw error;
    return set('REVIEW', 'تعارض بازه یا ترتیب حضور؛ بررسی نگهبان لازم است');
  }
  return db.attendancePunch.findUniqueOrThrow({ where: { id: punch.id } });
}

export async function resolvePunch(db: DB, id: string, input: { action: string; reason: string; intervalId?: string; occurredAt?: string }, actorId: string) {
  const reason = requireReason(input.reason);
  const punch = await db.attendancePunch.findUniqueOrThrow({ where: { id } });
  if (!['REVIEW', 'DUPLICATE', 'LINKED'].includes(punch.status)) throw new AttendanceDeviceError('این رویداد قابل رسیدگی نیست.', 409);
  if (input.action === 'DISMISS') {
    await db.attendancePunch.update({ where: { id }, data: { status: 'DISMISSED', reviewedAt: new Date(), reviewedBy: actorId, reason } });
  } else if (input.action === 'ENTRY' || input.action === 'EXIT') {
    const at = input.occurredAt ? new Date(input.occurredAt) : punch.correctedOccurredAt;
    if (!at || !Number.isFinite(at.getTime()) || at.getTime() > Date.now() + 15000) throw new AttendanceDeviceError('زمان واقعی تردد را تعیین کنید.');
    if (!punch.personnelId || !await rostered(db, punch.personnelId, at)) throw new AttendanceDeviceError('هویت و عضویت معتبر در زمان وقوع لازم است.');
    const person = await db.personnel.findUnique({ where: { id: punch.personnelId } });
    if (!person?.isActive) throw new AttendanceDeviceError('پرسنل فعال نیست.');
    await applyMovement(db, id, punch.personnelId, input.action, at, actorId);
  } else throw new AttendanceDeviceError('تصمیم معتبر انتخاب کنید.');
  await deviceAudit(db, punch.terminalId, actorId, 'PUNCH_REVIEWED', reason, { before: punch, action: input.action, requestedTime: input.occurredAt || null });
}

export async function confirmIntervals(db: DB, input: { id: string; revision: number }[], actorId: string) {
  if (!Array.isArray(input) || !input.length || input.length > 100) throw new AttendanceDeviceError('بازه‌های انتخاب‌شده معتبر نیستند.');
  for (const selection of input) {
    const interval = await db.attendanceInterval.findUniqueOrThrow({ where: { id: selection.id }, include: { attendanceRecord: true } });
    if (interval.revision !== selection.revision || interval.status !== 'ACTIVE' || !interval.enteredAt || interval.exitUnknown) throw new AttendanceDeviceError('اطلاعات تغییر کرده یا زمان خروج نامعلوم است؛ دوباره بررسی کنید.', 409);
    const unresolved = await db.attendancePunch.count({ where: { personnelId: interval.attendanceRecord.personnelId, status: { in: ['REVIEW', 'DUPLICATE'] }, OR: [{ correctedOccurredAt: { gte: interval.enteredAt!, ...(interval.exitedAt ? { lte: interval.exitedAt } : {}) } }, { correctedOccurredAt: null, occurredAt: { gte: interval.enteredAt!, ...(interval.exitedAt ? { lte: interval.exitedAt } : {}) } }] } });
    if (unresolved) throw new AttendanceDeviceError('ابتدا تردد مبهم را تعیین تکلیف کنید.', 409);
    const updated = await db.attendanceInterval.update({ where: { id: interval.id }, data: { confirmedRevision: interval.revision, confirmedBy: actorId, confirmedAt: new Date() } });
    await db.attendanceIntervalAudit.create({ data: { intervalId: interval.id, action: 'CONFIRMED', reason: 'تأیید پس از بازبینی نگهبان', beforeData: JSON.parse(JSON.stringify(interval)), afterData: JSON.parse(JSON.stringify(updated)), actorId } });
    await db.attendancePunch.updateMany({ where: { intervalId: interval.id, status: 'APPLIED' }, data: { status: 'CONFIRMED', reviewedBy: actorId, reviewedAt: new Date() } });
    await refreshDeviceAttendance(db, interval.attendanceRecordId);
  }
}

export async function markUnknownExit(db: DB, intervalId: string, reasonValue: unknown, actorId: string) {
  const reason = requireReason(reasonValue);
  const before = await db.attendanceInterval.findUniqueOrThrow({ where: { id: intervalId } });
  if (before.status !== 'ACTIVE' || before.exitedAt || before.exitUnknown) throw new AttendanceDeviceError('بازه باز معتبر نیست.', 409);
  const after = await db.attendanceInterval.update({ where: { id: intervalId }, data: { exitUnknown: true, exitReason: reason, exitRecordedBy: actorId, revision: { increment: 1 }, confirmedRevision: 0 } });
  await db.attendanceIntervalAudit.create({ data: { intervalId, actorId, action: 'UNKNOWN_EXIT', reason, beforeData: JSON.parse(JSON.stringify(before)), afterData: JSON.parse(JSON.stringify(after)) } });
  await refreshDeviceAttendance(db, before.attendanceRecordId);
}

export async function reviewFingerprint(db: DB, absenceDays?: Awaited<ReturnType<typeof unresolvedAbsenceDays>>) {
  const [punches, intervals] = await Promise.all([
    db.attendancePunch.findMany({ where: { status: { in: ['REVIEW', 'DUPLICATE'] } }, select: { id: true }, orderBy: { id: 'asc' } }),
    db.attendanceInterval.findMany({ where: { status: 'ACTIVE' }, select: { id: true, revision: true, confirmedRevision: true, enteredAt: true, exitUnknown: true, exitSource: true, confirmedAt: true }, orderBy: { id: 'asc' } }),
  ]);
  const pending = intervals
    .filter(i => (!i.enteredAt || (i.exitUnknown && !isUnknownExitConfirmed(i))) && !isDeferredDayExit(i))
    .map(({ confirmedAt: _confirmedAt, ...interval }) => interval);
  const missing = (absenceDays ?? await unresolvedAbsenceDays(db)).filter(c => c.handoverRequired);
  return { hash: tokenHash(JSON.stringify([punches, pending, missing])), count: punches.length + pending.length + missing.length };
}
export async function isReviewHandoverRequired(db: DB, actorId: string, absenceDays?: Awaited<ReturnType<typeof unresolvedAbsenceDays>>) {
  const pending = await reviewFingerprint(db, absenceDays);
  return pending.count > 0 && !await db.attendanceReviewHandover.findFirst({ where: { actorId, evidenceHash: pending.hash }, select: { id: true } });
}

export async function requireReviewHandover(db: DB, actorId: string) {
  if (await isReviewHandoverRequired(db, actorId)) {
    throw new AttendanceDeviceError('پیش از تحویل شیفت، حضور و غیاب را بررسی کنید یا موارد را با دلیل و مسئول پیگیری تحویل دهید.', 409);
  }
}
