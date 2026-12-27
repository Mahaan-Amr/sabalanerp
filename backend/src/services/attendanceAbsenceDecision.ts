import { onlyDeferredUnknownTimes } from './attendanceDayBoundary';
import { Prisma } from '@prisma/client';
import { parsePersonnelAttendanceReportOptions } from './personnelAttendanceReport';
import { loadPersonnelAttendanceAccounting } from './personnelAttendanceAccounting';
import { restReason } from './attendanceRestPolicy';
import { parseSecurityBusinessDate, securityDateKey, securityDateKeyFromInstant } from '../utils/securityBusinessDate';

// A past unresolved absence can be a day with no duty. Never override an approved
// authorization, an actual movement, or a decision on the basis of missing scans.
export function mayDeclareNoDuty(a: { issues: string[]; applicableAuthorization: boolean }, date: string, today: string) {
  return date < today && !a.applicableAuthorization && a.issues.includes('MISSING_PRESENCE') &&
    a.issues.includes('REST_UNASSIGNED') && a.issues.every(i => ['MISSING_PRESENCE', 'REST_UNASSIGNED'].includes(i));
}

export async function unresolvedAbsenceDays(db: Prisma.TransactionClient, now = new Date(), scope: 'guard' | 'hr' = 'guard') {
  const first = await db.attendanceRestPolicy.findFirst({ orderBy: { effectiveFrom: 'asc' } });
  const today = parseSecurityBusinessDate(undefined, now);
  if (!first || first.effectiveFrom > today) return [];
  const cases: Array<{ personnelId: string; name: string; date: string; evidenceHash: string; issues: string[]; issueLabels: string[]; requiredMinutes: number | null; canConfirm: boolean; canDeclareNoDuty?: boolean; handoverRequired: boolean }> = [];
  for (let from = first.effectiveFrom; from <= today; from = new Date(from.getTime() + 93 * 86400000)) {
    const end = new Date(Math.min(today.getTime(), from.getTime() + 92 * 86400000));
    const options = parsePersonnelAttendanceReportOptions({ startDate: securityDateKey(from), endDate: securityDateKey(end), mergeMatchingNames: false });
    const report = await loadPersonnelAttendanceAccounting(db, options, now);
    for (const person of report.people) for (const day of person.days) {
      const a = day.accounting;
      if (!a) continue;
      const gaps = a.issues.filter(issue => ['SCHEDULE_UNCONFIGURED', 'REST_UNASSIGNED'].includes(issue));
      const unknown = day.intervals.filter(i => !i.enteredAt || !i.exitedAt || i.exitUnknown || i.exitedAt <= i.enteredAt);
      const stillInside = (a.issues.includes('OPEN_DAY') || (day.date === securityDateKey(today) && !a.scheduleWindow)) &&
        unknown.length === 1 && unknown[0].enteredAt && !unknown[0].exitedAt && !unknown[0].exitUnknown;
      const exitReviewComplete = unknown.length > 0 && unknown.every(i => i.enteredAt && i.unknownExitConfirmed);
      const issues = scope === 'hr' ? gaps : a.issues.filter(issue =>
        issue !== 'OPEN_DAY' && (issue !== 'UNKNOWN_TIME' || !(stillInside || exitReviewComplete)));
      const authorityReview = issues.some(issue => ['OVERLAPPING_LEAVE', 'PENDING_AUTHORITY'].includes(issue));
      const guardAction = issues.some(issue => ['UNKNOWN_TIME', 'OVERLAPPING_ATTENDANCE', 'LEAVE_PRESENCE_CONFLICT', 'AMBIGUOUS_DEVICE'].includes(issue));
      const missing = issues.includes('MISSING_PRESENCE');
      const canConfirm = missing && a.issues.every(issue => issue === 'MISSING_PRESENCE');
      if (scope === 'hr' ? !gaps.length : !guardAction && !missing && !authorityReview && !(day.intervals.length && gaps.length)) continue;
      const deferred = onlyDeferredUnknownTimes(day.intervals, securityDateKeyFromInstant(now)) &&
        !issues.some(issue => ['OVERLAPPING_ATTENDANCE', 'LEAVE_PRESENCE_CONFLICT', 'AMBIGUOUS_DEVICE'].includes(issue));
      const issueLabels = a.issueLabels.filter((_, index) => issues.includes(a.issues[index]));
      cases.push({
        personnelId: person.personnelIds[0], name: person.name, date: day.date, evidenceHash: a.evidenceHash,
        issues, issueLabels, requiredMinutes: a.requiredMinutes, canConfirm,
        ...(scope === 'hr' && { canDeclareNoDuty: mayDeclareNoDuty(a, day.date, securityDateKey(today)) }),
        handoverRequired: scope === 'guard' && (canConfirm || (guardAction && !deferred)),
      });
    }
  }
  return cases;
}

export async function confirmFactualAbsence(db: Prisma.TransactionClient, input: { personnelId?: unknown; date?: unknown; evidenceHash?: unknown; reason?: unknown; confirmedAbsent?: unknown; confirmedNoAuthorization?: unknown }, actorId: string, now = new Date()) {
  const reason = restReason(input.reason);
  if (input.confirmedAbsent !== true || input.confirmedNoAuthorization !== true) throw new Error('عدم حضور واقعی و نبود مجوز باید صریحاً تأیید شوند.');
  if (typeof input.personnelId !== 'string' || typeof input.date !== 'string' || typeof input.evidenceHash !== 'string') throw new Error('پرونده، تاریخ و نسخه شواهد الزامی‌اند.');
  const options = parsePersonnelAttendanceReportOptions({ startDate: input.date, endDate: input.date, personnelIds: [input.personnelId], mergeMatchingNames: false });
  const report = await loadPersonnelAttendanceAccounting(db, options, now);
  const day = report.people.find(p => p.personnelIds.includes(input.personnelId as string))?.days.find(d => d.date === input.date);
  const accounting = day?.accounting;
  if (!accounting || accounting.evidenceHash !== input.evidenceHash) throw new Error('شواهد تغییر کرده است؛ پرونده را دوباره دریافت کنید.');
  if (!accounting.issues.length || accounting.issues.some(issue => issue !== 'MISSING_PRESENCE')) throw new Error('پیش از تصمیم، برنامه، تخصیص، مجوزها یا ابهام‌های حضور را تعیین تکلیف کنید.');
  return db.attendanceAbsenceDecision.create({ data: { personnelId: input.personnelId, date: parseSecurityBusinessDate(input.date), evidenceHash: accounting.evidenceHash, createdBy: actorId, reason, evidence: { requiredMinutes: accounting.requiredMinutes, policyId: accounting.policyId, assignmentId: accounting.assignmentId, scheduleId: accounting.scheduleId, confirmedAbsent: true, confirmedNoAuthorization: true, authorizationScope: 'UNCOVERED_REQUIRED_TIME' } } });
}
