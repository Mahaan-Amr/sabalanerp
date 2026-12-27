import { mayDeclareNoDuty } from './attendanceAbsenceDecision';
import { Prisma } from '@prisma/client';
import { parseSecurityBusinessDate, securityDateKey, securityDateKeyFromInstant } from '../utils/securityBusinessDate';
import { restReason } from './attendanceRestPolicy';
import { loadPersonnelAttendanceAccounting } from './personnelAttendanceAccounting';
import { parsePersonnelAttendanceReportOptions } from './personnelAttendanceReport';

const clock = (value: unknown) => {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Error('زمان شروع و پایان معتبر الزامی است.');
  return value;
};

// One immutable supplement per person/day. Never backdate a recurring rule or edit a punch.
export async function completeAttendanceDay(db: Prisma.TransactionClient, input: Record<string, unknown>, actorUserId: string, now = new Date()) {
  const { personnelId, date: key, evidenceHash, workingDay, hasRest } = input;
  const reason = restReason(input.reason);
  if (typeof personnelId !== 'string' || !personnelId || typeof key !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(key) ||
      key > securityDateKeyFromInstant(now) || typeof evidenceHash !== 'string') throw new Error('پرسنل، تاریخ و نسخه شواهد معتبر الزامی است.');
  const date = parseSecurityBusinessDate(key);
  if (!Number.isFinite(date.getTime()) || securityDateKey(date) !== key) throw new Error('تاریخ معتبر نیست.');
  const options = parsePersonnelAttendanceReportOptions({ startDate: key, endDate: key, personnelIds: [personnelId], mergeMatchingNames: false });
  const report = await loadPersonnelAttendanceAccounting(db, options, now);
  const a = report.people.find(p => p.personnelIds.includes(personnelId))?.days.find(d => d.date === key)?.accounting;
  if (!a || a.evidenceHash !== evidenceHash) throw new Error('شواهد تغییر کرده است. فهرست را به‌روز کنید.');
  const needsSchedule = a.issues.includes('SCHEDULE_UNCONFIGURED');
  const needsRest = a.issues.includes('REST_UNASSIGNED');
  if (a.final || (!needsSchedule && !needsRest) || await db.attendanceAbsenceDecision.findFirst({ where: { personnelId, date } })) {
    throw new Error('این روز تکمیل شده یا تصمیم قطعی دارد.');
  }
  const noDuty = workingDay === false && mayDeclareNoDuty(a, key, securityDateKeyFromInstant(now));
  if ((needsSchedule || noDuty ? typeof workingDay !== 'boolean' : workingDay !== undefined) ||
      (needsRest && workingDay !== false ? typeof hasRest !== 'boolean' : hasRest !== undefined) ||
      (!workingDay && (input.startTime !== undefined || input.endTime !== undefined))) {
    throw new Error('فقط اطلاعات ناقص همین روز را به‌طور کامل تعیین کنید.');
  }
  const startTime = workingDay ? clock(input.startTime) : null;
  const endTime = workingDay ? clock(input.endTime) : null;
  if (workingDay && startTime === endTime) throw new Error('شروع و پایان کار باید متفاوت باشند.');
  const data = { personnelId, date, evidenceHash, reason, createdBy: actorUserId,
    workingDay: typeof workingDay === 'boolean' ? workingDay : null, startTime, endTime,
    hasRest: typeof hasRest === 'boolean' ? hasRest : null };
  const saved = await db.attendanceDayCompletion.create({ data });
  await db.hrPersonnelAudit.create({ data: {
    personnelId, actorUserId, eventType: 'ATTENDANCE_DAY_COMPLETED', sourceCategory: 'WORK_SCHEDULE', reason,
    payloadJson: { ...data, date: key, completionId: saved.id, policyId: a.policyId, previousIssues: a.issues, previousSchedule: a.scheduleWindow ?? null, previousScheduleId: a.scheduleId },
  } });
  return saved.id;
}
