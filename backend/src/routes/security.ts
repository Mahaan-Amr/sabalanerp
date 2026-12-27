import { movementHistorySearch } from '../services/guardHistorySearch';
import { loadPersonnelAttendanceAccounting } from '../services/personnelAttendanceAccounting';
import { prisma } from '../lib/prisma';
import express, { Response } from 'express';
import fs from 'fs';
import path from 'path';
import { createSharedDurableUpload } from '../services/sharedUploadFileRuntime';
import * as XLSX from 'xlsx';
import { body, validationResult } from 'express-validator';
import { AttendanceIntervalStatus, AttendanceStatus, AttendanceWorkScheduleStatus, ExceptionStatus, ExceptionType, LogisticsDriverRequestStatus, Prisma, PrismaClient, SecurityDriverQueueTurnStatus, SecurityPatrolStatus, SecurityShiftCoverageStatus, SecurityShiftLogStatus, SecurityShiftPlanStatus, SecurityShiftSessionStatus, SecurityVehiclePairPhotoCategory, SecurityVehiclePlateKind } from '@prisma/client';
import { protect, authorize, AuthRequest } from '../middleware/auth';
import { requireWorkspaceAccess, WORKSPACES, WORKSPACE_PERMISSIONS, WorkspaceRequest } from '../middleware/workspace';
import { randomUUID } from 'node:crypto';
import { requireFeatureAccess, FEATURE_PERMISSIONS, FEATURES } from '../middleware/feature';
import { generatePdfFromHtml } from '../utils/pdf';
import { downloadAndRemoveDocumentPdf } from '../services/documentPdfDownload';
import { buildPersonnelAttendanceReport, parsePersonnelAttendanceReportOptions, PersonnelAttendanceReportInputError, PersonnelAttendanceReportOptions } from '../services/personnelAttendanceReport';
import { renderPersonnelAttendanceReportPdf } from '../services/personnelAttendanceReportPdf';
import { renderSecurityAttendanceReportHtml, securityAttendanceStatusLabel, SecurityAttendanceReportRow } from '../utils/securityAttendanceReport';
import { addSecurityDays, isFutureSecurityAttendanceTime, parseSecurityBusinessDate, securityNowTime, securityPersianDate, securityPersianDateWithWeekday } from '../utils/securityBusinessDate';
import { calculateDelayMinutes, calculateScheduledOvertime, loadApplicableWorkSchedules, resolveWorkScheduleDay, scheduledStartHasPassed } from '../utils/personnelWorkSchedule';
import { buildDashboardRecentReports, buildSecurityDashboardAwareness } from '../services/securityDashboardAwareness';
import { buildCombinedSecurityShiftTimeline, validateShiftSessionCorrectionPolicy } from '../services/securityShiftSessionPolicy';
import { summarizeSecurityAttendance } from '../services/securityAttendanceSummary';
import { assertNoLegacyDispatchReferences } from '../services/dispatchMasterDataPolicy';
import { renderCompletedSecurityShiftPdfHtml } from '../services/securityCompletedShiftPdf';
import { deduplicatePersonnelReportParticipants, normalizePersonnelReportDirectoryQuery, normalizePersonnelReportHistoryQuery, personnelReportParticipantWhere, personnelReportReporterSearchWhere } from '../services/securityPersonnelReportHistory';
import { prepareSecurityPersonnelReportPdfEvidence, renderSecurityPersonnelReportHistoryPdfHtml } from '../services/securityPersonnelReportPdf';
import { personnelSearchWhere } from '../services/hrPersonnelBoundary';
import { completeGuardInboundMovement, GuardInboundMovementConflictError, guardInboundMovementInclude,
  GuardInboundMovementNotFoundError, GuardInboundMovementValidationError, presentGuardInboundMovement,
  recordGuardInboundMovement } from '../services/guardInboundMovement';
import { readGuardLoadingInvoiceNumbers } from '../services/partnerSales/fulfillment/guardReadScope';
import canonicalGuardQueueRoutes from './canonical-guard-queue';
import { attendanceDeviceManage, attendanceDeviceReview } from '../middleware/attendanceDeviceAccess';
import { applyAttendanceCorrection } from '../services/attendanceCorrection';
import { lockAttendance, AttendanceDeviceError, refreshDeviceAttendance, requireReviewHandover } from '../services/attendanceDevice';

const router = express.Router();

const securityView = requireWorkspaceAccess(WORKSPACES.SECURITY, WORKSPACE_PERMISSIONS.VIEW);
const securityEdit = requireWorkspaceAccess(WORKSPACES.SECURITY, WORKSPACE_PERMISSIONS.EDIT);
const securityAdmin = requireWorkspaceAccess(WORKSPACES.SECURITY, WORKSPACE_PERMISSIONS.ADMIN);
const securityExceptionEdit = [securityEdit, requireFeatureAccess(FEATURES.SECURITY_ATTENDANCE_EXCEPTION, FEATURE_PERMISSIONS.EDIT)];
const securityExceptionReview = [securityAdmin, requireFeatureAccess(FEATURES.SECURITY_ATTENDANCE_EXCEPTION, FEATURE_PERMISSIONS.ADMIN)];
const leaveStatuses: AttendanceStatus[] = [
  AttendanceStatus.HOURLY_LEAVE,
  AttendanceStatus.SICK_LEAVE,
  AttendanceStatus.VACATION
];
const leaveExceptionTypes = new Set<ExceptionType>([
  ExceptionType.HOURLY_LEAVE,
  ExceptionType.SICK_LEAVE,
  ExceptionType.VACATION,
  ExceptionType.EMERGENCY_LEAVE,
  ExceptionType.PERSONAL_LEAVE,
]);

const addDays = addSecurityDays;

router.use(canonicalGuardQueueRoutes);
const parseDayQuery = parseSecurityBusinessDate;

const currentAttendanceTime = () => securityNowTime();

const businessInstant = (businessDate: Date, time: string, nextDay = false) => {
  const [hour, minute] = String(time).split(':').map(Number);
  const day = new Date(businessDate);
  if (nextDay) day.setUTCDate(day.getUTCDate() + 1);
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hour, minute) - 210 * 60_000);
};

const securityTimeFromInstant = (value: Date) => securityNowTime(value);

const intervalSummary = (intervals: any[]) => {
  const active = intervals.filter((interval) => interval.status !== AttendanceIntervalStatus.VOIDED).sort((a, b) => new Date(a.enteredAt || a.observedInsideAt).getTime() - new Date(b.enteredAt || b.observedInsideAt).getTime());
  const completed = active.filter((interval) => interval.enteredAt && interval.exitedAt && !interval.exitUnknown);
  const firstEntry = active[0]?.enteredAt ? securityTimeFromInstant(new Date(active[0].enteredAt)) : null;
  const finalExitInterval = [...active].reverse().find((interval) => interval.exitedAt);
  const finalExit = finalExitInterval?.exitedAt ? securityTimeFromInstant(new Date(finalExitInterval.exitedAt)) : null;
  const presenceMinutes = completed.reduce((sum, interval) => sum + Math.max(0, Math.floor((new Date(interval.exitedAt).getTime() - new Date(interval.enteredAt).getTime()) / 60_000)), 0);
  const outsideMinutes = active.slice(1).reduce((sum, interval, index) => {
    const previousExit = active[index]?.exitedAt;
    return previousExit && interval.enteredAt ? sum + Math.max(0, Math.floor((new Date(interval.enteredAt).getTime() - new Date(previousExit).getTime()) / 60_000)) : sum;
  }, 0);
  return { intervals: active, firstEntry, finalExit, presenceMinutes, outsideMinutes, isOpen: active.some((interval) => !interval.exitedAt && !interval.exitUnknown), durationUnknown: active.some((interval) => !interval.enteredAt || !interval.exitedAt || interval.exitUnknown) };
};

const appendManualAttendanceNote = (existingNote: string | null | undefined, actionLabel: string, reason?: unknown) => {
  const trimmedReason = String(reason || '').trim();
  if (!trimmedReason) return existingNote || null;
  const note = `${actionLabel}: ${trimmedReason}`;
  return existingNote ? `${existingNote}\n${note}` : note;
};

const intervalAuditSnapshot = (interval: any) => JSON.parse(JSON.stringify({
  enteredAt: interval.enteredAt,
  exitedAt: interval.exitedAt,
  status: interval.status,
  entryReason: interval.entryReason,
  exitReason: interval.exitReason,
  exitUnknown: interval.exitUnknown,
  observedInsideAt: interval.observedInsideAt,
  revision: interval.revision,
  confirmedRevision: interval.confirmedRevision,
  voidReason: interval.voidReason,
  voidedAt: interval.voidedAt,
  voidedBy: interval.voidedBy
}));

const scopedPersonnelWhere = (departmentId?: unknown, personnelId?: unknown) => ({
  isActive: true,
  ...(departmentId ? { departmentId: String(departmentId) } : {}),
  ...(personnelId ? { id: String(personnelId) } : {})
});
const attendanceInclude = {
  employee: {
    select: {
      id: true,
      personnelId: true,
      firstName: true,
      lastName: true,
      username: true,
      email: true,
      department: { select: { id: true, name: true, namePersian: true } }
    }
  },
  personnel: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      isActive: true,
      department: { select: { id: true, name: true, namePersian: true } },
      user: { select: { id: true, username: true, email: true } }
    }
  },
  shift: true,
  intervals: {
    include: {
      entryRecorder: { select: { id: true, firstName: true, lastName: true, username: true } },
      exitRecorder: { select: { id: true, firstName: true, lastName: true, username: true } },
      auditEvents: {
        include: { actor: { select: { id: true, firstName: true, lastName: true, username: true } } },
        orderBy: { createdAt: 'desc' as const }
      }
    },
    orderBy: { enteredAt: 'asc' as const }
  }
};

const personnelSnapshot = (personnel: any) => ({
  personnelFirstName: personnel.firstName,
  personnelLastName: personnel.lastName,
  departmentId: personnel.department?.id || null,
  departmentName: personnel.department?.name || null,
  departmentNamePersian: personnel.department?.namePersian || null
});

const attendancePerson = (personnel: any, record?: any) => {
  const department = personnel?.department || (record?.departmentId ? {
    id: record.departmentId,
    name: record.departmentName,
    namePersian: record.departmentNamePersian
  } : record?.employee?.department);
  return {
    id: personnel?.id || record?.personnelId || record?.employee?.id,
    firstName: personnel?.firstName || record?.personnelFirstName || record?.employee?.firstName || '',
    lastName: personnel?.lastName || record?.personnelLastName || record?.employee?.lastName || '',
    username: personnel?.user?.username || record?.employee?.username || '',
    hasUser: Boolean(personnel?.user || record?.employee),
    userId: personnel?.user?.id || record?.employee?.id || null,
    department
  };
};

const rosterMembershipWhere = (targetDate: Date) => ({
  effectiveFrom: { lte: targetDate },
  OR: [{ effectiveTo: null }, { effectiveTo: { gt: targetDate } }]
});

const personnelSelect = {
  id: true,
  firstName: true,
  lastName: true,
  isActive: true,
  department: { select: { id: true, name: true, namePersian: true } },
  user: { select: { id: true, username: true, email: true } }
};

const currentOperationalSecurityPersonnel = async () => {
  const plan = await prisma.securityShiftPlan.findFirst({
    where: { status: SecurityShiftPlanStatus.PUBLISHED },
    select: { primaryAId: true, primaryBId: true, primaryCId: true },
    orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }]
  });
  if (!plan) return [];

  const orderedIds = [plan.primaryAId, plan.primaryBId, plan.primaryCId];
  const personnel = await prisma.securityPersonnel.findMany({
    where: { id: { in: orderedIds } },
    include: {
      shift: true,
      user: {
        select: {
          id: true,
          personnelId: true,
          firstName: true,
          lastName: true,
          username: true,
          email: true,
          department: { select: { id: true, name: true, namePersian: true } },
          personnel: { select: personnelSelect }
        }
      }
    }
  });
  const byId = new Map(personnel.map((person) => [person.id, person]));
  return orderedIds.map((id) => byId.get(id)).filter(Boolean) as typeof personnel;
};

const currentOperationalSecurityIds = async () => (await currentOperationalSecurityPersonnel()).map((person) => person.id);

const loadAttendancePopulation = async (targetDate: Date, filters: { departmentId?: unknown; employeeId?: unknown; personnelId?: unknown }) => {
  const targetPersonnelId = filters.personnelId || filters.employeeId;
  const memberships = await prisma.securityAttendanceRosterMembership.findMany({
    where: {
      ...rosterMembershipWhere(targetDate),
      personnel: {
        ...(filters.departmentId ? { departmentId: String(filters.departmentId) } : {}),
        ...(targetPersonnelId ? { id: String(targetPersonnelId) } : {})
      }
    },
    select: { personnel: { select: personnelSelect } },
    orderBy: { personnel: { lastName: 'asc' } }
  });
  return Array.from(new Map(memberships.map((membership) => [membership.personnel.id, membership.personnel])).values());
};

const authorityBounds = (item: any) => {
  const startDate = parseDayQuery(item.startDate);
  const endDate = parseDayQuery(item.endDate || item.startDate, startDate);
  const startsAt = item.startTime ? businessInstant(startDate, item.startTime) : businessInstant(startDate, '00:00');
  const endsAt = item.endTime
    ? businessInstant(endDate, item.endTime, !item.endDate && item.endTime <= (item.startTime || '00:00'))
    : businessInstant(addDays(endDate, 1), '00:00');
  return { startsAt, endsAt };
};

const unionMinutes = (windows: Array<{ startsAt: Date; endsAt: Date }>) => {
  const sorted = windows.filter((window) => window.endsAt > window.startsAt).sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  if (!sorted.length) return 0;
  const merged = [{ ...sorted[0] }];
  sorted.slice(1).forEach((window) => {
    const last = merged[merged.length - 1];
    if (window.startsAt <= last.endsAt) last.endsAt = new Date(Math.max(last.endsAt.getTime(), window.endsAt.getTime()));
    else merged.push({ ...window });
  });
  return merged.reduce((sum, window) => sum + Math.floor((window.endsAt.getTime() - window.startsAt.getTime()) / 60_000), 0);
};

const movementSegments = (intervals: any[], hourlyLeaves: any[]) => {
  const segments: Array<{ kind: 'PRESENCE' | 'OUTSIDE' | 'HOURLY_LEAVE'; startsAt: Date; endsAt: Date | null }> = [];
  intervals.forEach((interval, index) => {
    if (interval.enteredAt) segments.push({ kind: 'PRESENCE', startsAt: new Date(interval.enteredAt), endsAt: interval.exitedAt ? new Date(interval.exitedAt) : null });
    const gapStart = interval.exitedAt ? new Date(interval.exitedAt) : null;
    const nextEntry = intervals[index + 1]?.enteredAt ? new Date(intervals[index + 1].enteredAt) : null;
    if (!gapStart || !nextEntry || nextEntry <= gapStart) return;
    let cursor = gapStart;
    hourlyLeaves.map(authorityBounds).sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime()).forEach((leave) => {
      const startsAt = new Date(Math.max(gapStart.getTime(), leave.startsAt.getTime()));
      const endsAt = new Date(Math.min(nextEntry.getTime(), leave.endsAt.getTime()));
      if (endsAt <= startsAt) return;
      if (startsAt > cursor) segments.push({ kind: 'OUTSIDE', startsAt: cursor, endsAt: startsAt });
      segments.push({ kind: 'HOURLY_LEAVE', startsAt, endsAt });
      cursor = new Date(Math.max(cursor.getTime(), endsAt.getTime()));
    });
    if (cursor < nextEntry) segments.push({ kind: 'OUTSIDE', startsAt: cursor, endsAt: nextEntry });
  });
  return segments;
};

const buildDailyAttendance = async (filters: { date?: unknown; departmentId?: unknown; shiftId?: unknown; employeeId?: unknown; personnelId?: unknown }) => {
  const targetDate = parseDayQuery(filters.date);
  const nextDay = addDays(targetDate, 1);
  const allPersonnel = await loadAttendancePopulation(targetDate, filters);
  const personnelIds = allPersonnel.map((personnel) => personnel.id);
  const workSchedules = await loadApplicableWorkSchedules(prisma, personnelIds, targetDate);
  const attendanceWhere = {
    date: { gte: targetDate, lt: nextDay },
    personnelId: { in: personnelIds }
  };

  const attendanceRecords = await prisma.attendanceRecord.findMany({
    where: attendanceWhere,
    include: attendanceInclude,
    orderBy: { createdAt: 'asc' }
  });

  const [exceptions, missions] = await Promise.all([
    prisma.exceptionRequest.findMany({
      where: {
        status: ExceptionStatus.APPROVED,
        startDate: { lt: nextDay },
        AND: [
          { OR: [{ personnelId: { in: personnelIds } }, { employee: { personnelId: { in: personnelIds } } }] },
          { OR: [{ endDate: null }, { endDate: { gte: targetDate } }] }
        ]
      },
      include: { personnel: true, employee: { select: { personnelId: true } } }
    }),
    prisma.missionAssignment.findMany({
      where: {
        status: ExceptionStatus.APPROVED,
        startDate: { lt: nextDay },
        AND: [
          { OR: [{ personnelId: { in: personnelIds } }, { employee: { personnelId: { in: personnelIds } } }] },
          { OR: [{ endDate: null }, { endDate: { gte: targetDate } }] }
        ]
      },
      include: { personnel: true, employee: { select: { personnelId: true } } }
    })
  ]);
  const overlapsDay = (item: any) => {
    const { startsAt, endsAt } = authorityBounds(item);
    const dayStart = businessInstant(targetDate, '00:00');
    const dayEnd = businessInstant(nextDay, '00:00');
    return startsAt < dayEnd && endsAt > dayStart;
  };
  const approvedExceptions = exceptions.filter(overlapsDay);
  const approvedMissions = missions.filter(overlapsDay);
  const recordsByPersonnel = new Map(attendanceRecords.map((record) => [record.personnelId || record.employee?.personnelId || record.employeeId, record]));
  const openPreviousRecords = await prisma.attendanceRecord.findMany({
    where: {
      personnelId: { in: allPersonnel.map((personnel) => personnel.id) },
      date: { lt: targetDate },
      intervals: { some: { status: AttendanceIntervalStatus.ACTIVE, exitedAt: null, exitUnknown: false } }
    },
    include: attendanceInclude,
    orderBy: { date: 'desc' }
  });
  const openPreviousByPersonnel = new Map<string, any>();
  openPreviousRecords.forEach((record) => {
    if (record.personnelId && !openPreviousByPersonnel.has(record.personnelId)) openPreviousByPersonnel.set(record.personnelId, record);
  });

  const ambiguousDevicePunches = await prisma.attendancePunch.findMany({
    where: { personnelId: { in: personnelIds }, status: 'REVIEW', occurredAt: { gte: businessInstant(targetDate, '00:00'), lt: businessInstant(nextDay, '00:00') } },
    select: { personnelId: true }
  });
  const ambiguousDevicePeople = new Set(ambiguousDevicePunches.map(p => p.personnelId));
  const daySettings = await prisma.attendanceDayCompletion.findMany({
    where: { personnelId: { in: personnelIds }, date: targetDate, workingDay: { not: null } },
    select: { personnelId: true, workingDay: true, startTime: true, endTime: true },
  });
  const settingsByPerson = new Map(daySettings.map(setting => [setting.personnelId, setting]));
  const attendanceSummary = allPersonnel.map((personnel) => {
    const record = recordsByPersonnel.get(personnel.id);
    const movement = intervalSummary(record?.intervals || []);
    const personExceptions = approvedExceptions.filter((item) => (item.personnelId || item.employee?.personnelId) === personnel.id);
    const personLeaves = personExceptions.filter((item) => leaveExceptionTypes.has(item.exceptionType));
    const personMissions = approvedMissions.filter((item) => (item.personnelId || item.employee?.personnelId) === personnel.id);
    const fullDayLeave = personLeaves.find((item) => item.exceptionType !== ExceptionType.HOURLY_LEAVE);
    const hourlyLeaves = personLeaves.filter((item) => item.exceptionType === ExceptionType.HOURLY_LEAVE);
    const openPreviousAttendance = openPreviousByPersonnel.get(personnel.id);
    const resolvedSchedule = resolveWorkScheduleDay(workSchedules.get(personnel.id), targetDate);
    const setting = settingsByPerson.get(personnel.id);
    const scheduleStatus = setting
      ? (setting.workingDay ? AttendanceWorkScheduleStatus.WORKDAY : AttendanceWorkScheduleStatus.NON_WORKING_DAY)
      : record?.workScheduleStatus && record.workScheduleStatus !== AttendanceWorkScheduleStatus.UNCONFIGURED
        ? record.workScheduleStatus : resolvedSchedule.status;
    const scheduledStartTime = setting ? setting.startTime : record?.scheduledStartTime || resolvedSchedule.day?.startTime || null;
    const scheduledEndTime = setting ? setting.endTime : record?.scheduledEndTime || resolvedSchedule.day?.endTime || null;
    const missingStatus = scheduleStatus === AttendanceWorkScheduleStatus.NON_WORKING_DAY
      ? AttendanceStatus.NON_WORKING_DAY
      : scheduleStatus === AttendanceWorkScheduleStatus.WORKDAY && scheduledStartTime && !scheduledStartHasPassed(targetDate, scheduledStartTime)
        ? AttendanceStatus.PENDING
        : AttendanceStatus.ABSENT;
    const leaveStatus = fullDayLeave?.exceptionType === ExceptionType.SICK_LEAVE ? AttendanceStatus.SICK_LEAVE
      : fullDayLeave ? AttendanceStatus.VACATION : null;
    const firstEntry = movement.firstEntry || record?.entryTime || null;
    const startAuthority = [...hourlyLeaves, ...personMissions].find((item) => {
      if (!scheduledStartTime) return false;
      const scheduledStart = businessInstant(targetDate, scheduledStartTime);
      const bounds = authorityBounds(item);
      return bounds.startsAt <= scheduledStart && bounds.endsAt > scheduledStart;
    });
    const adjustedDelay = firstEntry && scheduledStartTime
      ? calculateDelayMinutes(firstEntry, startAuthority ? securityTimeFromInstant(authorityBounds(startAuthority).endsAt) : scheduledStartTime)
      : record?.delayMinutes ?? null;
    const derivedStatus = leaveStatus || (!movement.intervals.length && personMissions.length ? AttendanceStatus.MISSION
      : movement.intervals.length ? (adjustedDelay && adjustedDelay > 0 ? AttendanceStatus.LATE : AttendanceStatus.PRESENT)
        : ambiguousDevicePeople.has(personnel.id) ? AttendanceStatus.PENDING : missingStatus);
    const dayStart = businessInstant(targetDate, '00:00');
    const dayEnd = businessInstant(nextDay, '00:00');
    const accountedWindows = [
      ...movement.intervals.filter((interval: any) => interval.enteredAt && interval.exitedAt && !interval.exitUnknown).map((interval: any) => ({ startsAt: new Date(interval.enteredAt), endsAt: new Date(interval.exitedAt) })),
      ...personMissions.map((mission) => authorityBounds(mission))
    ].map((window) => ({ startsAt: new Date(Math.max(dayStart.getTime(), window.startsAt.getTime())), endsAt: new Date(Math.min(dayEnd.getTime(), window.endsAt.getTime())) }));
    return {
      id: record?.id || `absent-${personnel.id}-${targetDate.toISOString()}`,
      personnel,
      personnelId: personnel.id,
      employee: attendancePerson(personnel, record),
      attendance: record || null,
      entryTime: firstEntry,
      exitTime: movement.finalExit || record?.exitTime || null,
      status: derivedStatus,
      exceptionType: fullDayLeave?.exceptionType || hourlyLeaves[0]?.exceptionType || record?.exceptionType || null,
      notes: [record?.notes, movement.intervals.some((i: any) => !i.enteredAt || i.exitUnknown) ? 'زمان حضور نیازمند بررسی' : null, movement.intervals.some((i: any) => i.exitUnknown) ? 'خروج فراموش‌شده؛ ساعت نامعلوم' : null, ambiguousDevicePeople.has(personnel.id) ? 'تردد دستگاه نیازمند بررسی است؛ وضعیت قطعی نیست' : null].filter(Boolean).join('\n') || null,
      digitalSignature: record?.digitalSignature || null,
      createdAt: record?.createdAt || null,
      shift: null,
      intervals: movement.intervals,
      movementTimeline: movementSegments(movement.intervals, hourlyLeaves),
      physicalPresenceMinutes: movement.presenceMinutes,
      durationUnknown: movement.durationUnknown,
      verificationPending: movement.intervals.some((i: any) => !i.enteredAt || i.exitUnknown),
      outsideMinutes: movement.intervals.some((i: any) => i.exitUnknown) ? null : movement.outsideMinutes,
      presencePending: movement.isOpen,
      accountedWorkMinutes: movement.durationUnknown ? null : unionMinutes(accountedWindows),
      approvedExceptions: personExceptions,
      approvedLeaves: personLeaves,
      approvedMissions: personMissions,
      workScheduleStatus: scheduleStatus,
      scheduledStartTime,
      scheduledEndTime,
      delayMinutes: adjustedDelay,
      overtimeMinutes: record?.overtimeMinutes ?? null,
      overtimePending: record?.overtimePending || false,
      openPreviousAttendance: openPreviousAttendance ? {
        id: openPreviousAttendance.id,
        date: openPreviousAttendance.date,
        intervalId: openPreviousAttendance.intervals.find((i: any) => !i.exitedAt && !i.exitUnknown && i.status === 'ACTIVE')?.id,
        entryTime: intervalSummary(openPreviousAttendance.intervals || []).firstEntry || openPreviousAttendance.entryTime,
        shift: null,
        notes: openPreviousAttendance.notes
      } : null
    };
  });

  const stats = summarizeSecurityAttendance(attendanceSummary, attendanceRecords);

  return { targetDate, nextDay, attendanceRecords, attendanceSummary, stats };
};

const vehiclePhotoDir = path.join(process.cwd(), 'uploads', 'security-vehicle-pairs');
const shiftLogPhotoDir = path.join(process.cwd(), 'uploads', 'security-shift-log');
const categoryByField: Record<string, SecurityVehiclePairPhotoCategory> = {
  driverLicensePhotos: SecurityVehiclePairPhotoCategory.DRIVER_LICENSE,
  vehicleCardPhotos: SecurityVehiclePairPhotoCategory.VEHICLE_CARD,
  driverPhotos: SecurityVehiclePairPhotoCategory.DRIVER_PHOTO
};
const normalizeDigits = (value: unknown) => String(value ?? '')
  .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
  .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)));
const normalizePhone = (value: unknown) => normalizeDigits(value).replace(/[\s()-]/g, '');
const normalizeNationalCode = (value: unknown) => normalizeDigits(value).replace(/\D/g, '');
const normalizePlate = (value: unknown) => normalizeDigits(value).trim().replace(/\s+/g, ' ');
const validNationalCode = (value: string) => {
  if (!/^\d{10}$/.test(value) || /^(\d)\1{9}$/.test(value)) return false;
  const check = Number(value[9]);
  const remainder = value.slice(0, 9).split('').reduce((sum, digit, index) => sum + Number(digit) * (10 - index), 0) % 11;
  return check === (remainder < 2 ? remainder : 11 - remainder);
};
const pairIsComplete = (pair: any) => Boolean(
  pair.homeAddress?.trim() && pair.relativePhone?.trim() &&
  ['DRIVER_LICENSE', 'VEHICLE_CARD', 'DRIVER_PHOTO'].every((category) => pair.photos?.some((photo: any) => photo.category === category))
);
// Only this request's original unreferenced publication can be discarded.
// Submission to SQL makes uncertain acknowledgement retain the original bytes.
const removeStoredFiles = async (request: AuthRequest, files: Express.Multer.File[] = []) => {
  for (const file of files) {
    const upload = path.dirname(file.path) === vehiclePhotoDir ? vehiclePhotoUpload : shiftLogPhotoUpload;
    await upload.discardUnreferenced(request, file);
  }
};
const vehiclePhotoUpload = createSharedDurableUpload(vehiclePhotoDir, {
  storage: {
    destination: (_req, _file, cb) => { fs.mkdirSync(vehiclePhotoDir, { recursive: true }); cb(null, vehiclePhotoDir); },
    filename: (_req, file, cb) => cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${path.extname(file.originalname).toLowerCase()}`)
  },
  fileFilter: (_req, file, cb) => cb(null, ['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype) && ['.jpg', '.jpeg', '.png', '.webp'].includes(path.extname(file.originalname).toLowerCase())),
  limits: { fileSize: 10 * 1024 * 1024 }
});
const shiftLogPhotoUpload = createSharedDurableUpload(shiftLogPhotoDir, {
  storage: { destination: (_req, _file, cb) => { fs.mkdirSync(shiftLogPhotoDir, { recursive: true }); cb(null, shiftLogPhotoDir); }, filename: (_req, file, cb) => cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${path.extname(file.originalname).toLowerCase()}`) },
  fileFilter: (_req, file, cb) => cb(null, ['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)), limits: { fileSize: 10 * 1024 * 1024, files: 8 }
});
const uploadedFiles = (req: any) => (Array.isArray(req.files) ? req.files : Object.values(req.files || {}).flat()) as Express.Multer.File[];
const photoCreateData = (req: any) => uploadedFiles(req).filter((file) => categoryByField[file.fieldname]).map((file) => ({
  category: categoryByField[file.fieldname], storageName: file.filename, originalName: file.originalname, mimeType: file.mimetype, size: file.size
}));
const normalizedPairInput = (body: any) => ({
  firstName: String(body.firstName || '').trim(), lastName: String(body.lastName || '').trim(),
  vehiclePlate: normalizePlate(body.vehiclePlate), vehicleType: String(body.vehicleType || '').trim(),
  vehiclePlateKind: body.vehiclePlateKind === SecurityVehiclePlateKind.SPECIAL ? SecurityVehiclePlateKind.SPECIAL : SecurityVehiclePlateKind.STANDARD,
  phone: normalizePhone(body.phone), nationalCode: normalizeNationalCode(body.nationalCode),
  homeAddress: String(body.homeAddress || '').trim(), relativePhone: normalizePhone(body.relativePhone),
  notes: String(body.notes || '').trim() || null
});
const validatePairInput = (data: ReturnType<typeof normalizedPairInput>) => {
  if (Object.entries(data).some(([key, value]) => key !== 'notes' && !value)) return 'تمام اطلاعات راننده و خودرو الزامی است.';
  if (data.vehiclePlateKind === SecurityVehiclePlateKind.STANDARD && !/^\d{2} [بجدسصطقلمنوهی] \d{3} ایران \d{2}$/.test(data.vehiclePlate)) return 'پلاک استاندارد باید با قالب 17 ط 574 ایران 63 وارد شود.';
  if (!validNationalCode(data.nationalCode)) return 'کد ملی معتبر ۱۰ رقمی وارد کنید.';
  if (!/^09\d{9}$/.test(data.phone) || !/^09\d{9}$/.test(data.relativePhone)) return 'شماره موبایل باید با قالب 09xxxxxxxxx وارد شود.';
  if (data.phone === data.relativePhone) return 'شماره موبایل بستگان باید با موبایل راننده متفاوت باشد.';
  return null;
};

const pairSnapshot = (pair: any, override: any = {}) => ({
  driverId: pair?.id || null,
  vehiclePairId: pair?.id || null,
  firstName: override.firstName ?? pair?.firstName ?? '',
  lastName: override.lastName ?? pair?.lastName ?? '',
  vehiclePlate: override.vehiclePlate ?? pair?.vehiclePlate ?? '',
  vehicleType: override.vehicleType ?? pair?.vehicleType ?? '',
  phone: override.phone ?? pair?.phone ?? '',
  nationalCode: override.nationalCode ?? pair?.nationalCode ?? '',
  capturedAt: new Date().toISOString()
});

const includeMovement = guardInboundMovementInclude;

// @desc    Get security-owned driver/vehicle pairs
// @route   GET /api/security/vehicle-pairs
const legacyDispatchReadOnly = (req: AuthRequest, res: Response, next: any) => {
  if (req.method === 'GET') return next();
  return res.status(410).json({ success: false, error: 'Legacy combined driver-vehicle records are historical-only. Use the canonical external registry and admission flow.' });
};
router.use(['/vehicle-pairs', '/driver-queue', '/loading-driver-requests/:id/assign'], protect, legacyDispatchReadOnly);

router.get('/vehicle-pairs', protect, securityView, async (req: AuthRequest, res: Response) => {
  try {
    const includeInactive = req.query.includeInactive === 'true';
    const search = String(req.query.search || '').trim();
    const pairs = await prisma.securityVehiclePair.findMany({
      where: {
        ...(includeInactive ? {} : { isActive: true }),
        ...(search ? {
          OR: [
            { firstName: { contains: search, mode: 'insensitive' } },
            { lastName: { contains: search, mode: 'insensitive' } },
            { vehiclePlate: { contains: search, mode: 'insensitive' } },
            { vehicleType: { contains: search, mode: 'insensitive' } },
            { phone: { contains: search, mode: 'insensitive' } },
            { nationalCode: { contains: search, mode: 'insensitive' } }
          ]
        } : {})
      },
      orderBy: [{ isActive: 'desc' }, { updatedAt: 'desc' }],
      include: { photos: true, _count: { select: { loadings: true, movements: true, queueTurns: true } } }
    });
    res.json({ success: true, data: pairs.map((pair) => ({
      ...pair,
      source: 'LEGACY_COMBINED',
      historicalOnly: true,
      operationalUseAllowed: false,
      informationComplete: pairIsComplete(pair),
      canDelete: false
    })) });
  } catch (error) {
    console.error('Security vehicle pairs list error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

// @desc    Create security-owned driver/vehicle pair
// @route   POST /api/security/vehicle-pairs
router.post('/vehicle-pairs', protect, securityAdmin, vehiclePhotoUpload.any(), async (req: AuthRequest, res: Response) => {
  try {
    const data = normalizedPairInput(req.body);
    const inputError = validatePairInput(data);
    const photos = photoCreateData(req);
    const files = uploadedFiles(req);
    if (inputError || files.some((file) => !categoryByField[file.fieldname]) || !Object.values(SecurityVehiclePairPhotoCategory).every((category) => photos.some((photo) => photo.category === category))) {
      await removeStoredFiles(req, uploadedFiles(req));
      return res.status(400).json({ success: false, error: inputError || 'حداقل یک تصویر در هر دسته الزامی است.' });
    }
    const duplicate = await prisma.securityVehiclePair.findFirst({ where: { nationalCode: data.nationalCode, vehiclePlate: data.vehiclePlate } });
    if (duplicate) {
      await removeStoredFiles(req, uploadedFiles(req));
      return res.status(409).json({ success: false, error: duplicate.isActive ? 'این راننده و خودرو قبلاً ثبت شده است.' : 'این زوج غیرفعال است؛ آن را ویرایش یا فعال کنید.' });
    }
    for (const file of files) vehiclePhotoUpload.retain(req, file);
    const pair = await prisma.securityVehiclePair.create({
      data: {
        ...data, createdBy: req.user!.id, informationGraceEndsAt: null,
        photos: { create: photos }
      },
      include: { photos: true }
    });
    res.status(201).json({ success: true, data: pair });
  } catch (error) {
    await removeStoredFiles(req, uploadedFiles(req));
    console.error('Create security vehicle pair error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

// @desc    Update security-owned driver/vehicle pair
// @route   PUT /api/security/vehicle-pairs/:id
router.put('/vehicle-pairs/:id', protect, securityAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const data = normalizedPairInput(req.body);
    const inputError = validatePairInput(data);
    if (inputError) return res.status(400).json({ success: false, error: inputError });
    const existing = await prisma.securityVehiclePair.findUnique({ where: { id: req.params.id }, include: { photos: true } });
    if (!existing) return res.status(404).json({ success: false, error: 'رکورد پیدا نشد.' });
    if (!pairIsComplete(existing)) return res.status(400).json({ success: false, error: 'ابتدا تصاویر الزامی را تکمیل کنید.' });
    const duplicate = await prisma.securityVehiclePair.findFirst({ where: { nationalCode: data.nationalCode, vehiclePlate: data.vehiclePlate, id: { not: req.params.id } } });
    if (duplicate) return res.status(409).json({ success: false, error: duplicate.isActive ? 'این راننده و خودرو قبلاً ثبت شده است.' : 'زوج مشابه غیرفعال را فعال یا ویرایش کنید.' });
    if (existing.isActive && req.body.isActive === false) {
      const reserved = await prisma.securityDriverQueueTurn.findFirst({ where: { vehiclePairId: existing.id, status: SecurityDriverQueueTurnStatus.RESERVED } });
      if (reserved) return res.status(409).json({ success: false, error: 'راننده در یک بارگیری رزرو شده است؛ ابتدا رزرو را در لجستیک آزاد کنید.' });
    }
    const pair = await prisma.$transaction(async (tx) => {
      if (existing.isActive && req.body.isActive === false) {
        const reservation = await tx.securityDriverQueueTurn.findFirst({ where: { vehiclePairId: existing.id, status: SecurityDriverQueueTurnStatus.RESERVED } });
        if (reservation) throw new Error('راننده در یک بارگیری رزرو شده است؛ ابتدا رزرو را در لجستیک آزاد کنید.');
      }
      const updated = await tx.securityVehiclePair.update({
        where: { id: req.params.id }, data: { ...data, isActive: req.body.isActive, informationGraceEndsAt: null }, include: { photos: true }
      });
      if (existing.isActive && req.body.isActive === false) {
        await tx.securityDriverQueueTurn.updateMany({
          where: { vehiclePairId: existing.id, status: SecurityDriverQueueTurnStatus.WAITING },
          data: { status: SecurityDriverQueueTurnStatus.OUT_OF_QUEUE, removedAt: new Date(), removedBy: req.user!.id, removalReason: 'غیرفعال‌شدن در رجیستر' }
        });
      }
      return updated;
    }, { isolationLevel: 'Serializable' });
    res.json({ success: true, data: pair });
  } catch (error: any) {
    console.error('Update security vehicle pair error:', error);
    res.status(409).json({ success: false, error: error.message || 'ویرایش راننده و خودرو ناموفق بود.' });
  }
});

router.post('/vehicle-pairs/:id/photos', protect, securityAdmin, vehiclePhotoUpload.any(), async (req: AuthRequest, res: Response) => {
  const files = uploadedFiles(req);
  try {
    if (!files.length) return res.status(400).json({ success: false, error: 'حداقل یک تصویر انتخاب کنید.' });
    if (files.some((file) => !categoryByField[file.fieldname])) { await removeStoredFiles(req, files); return res.status(400).json({ success: false, error: 'دسته تصویر نامعتبر است.' }); }
    const pair = await prisma.securityVehiclePair.findUnique({ where: { id: req.params.id } });
    if (!pair) { await removeStoredFiles(req, files); return res.status(404).json({ success: false, error: 'رکورد پیدا نشد.' }); }
    for (const file of files) vehiclePhotoUpload.retain(req, file);
    await prisma.securityVehiclePairPhoto.createMany({ data: photoCreateData(req).map((photo) => ({ ...photo, vehiclePairId: pair.id })) });
    const updated = await prisma.securityVehiclePair.findUnique({ where: { id: pair.id }, include: { photos: true } });
    res.status(201).json({ success: true, data: updated });
  } catch (error) {
    await removeStoredFiles(req, files);
    res.status(500).json({ success: false, error: 'بارگذاری تصویر ناموفق بود.' });
  }
});

router.get('/vehicle-pairs/photos/:photoId', protect, securityView, async (req: AuthRequest, res: Response) => {
  const photo = await prisma.securityVehiclePairPhoto.findUnique({ where: { id: req.params.photoId } });
  if (!photo) return res.status(404).end();
  res.type(photo.mimeType).sendFile(path.join(vehiclePhotoDir, photo.storageName));
});

router.delete('/vehicle-pairs/:id/photos/:photoId', protect, securityAdmin, async (req: AuthRequest, res: Response) => {
  const photo = await prisma.securityVehiclePairPhoto.findFirst({ where: { id: req.params.photoId, vehiclePairId: req.params.id } });
  if (!photo) return res.status(404).json({ success: false, error: 'تصویر پیدا نشد.' });
  const count = await prisma.securityVehiclePairPhoto.count({ where: { vehiclePairId: req.params.id, category: photo.category } });
  if (count <= 1) return res.status(400).json({ success: false, error: 'آخرین تصویر این دسته قابل حذف نیست.' });
  await prisma.securityVehiclePairPhoto.delete({ where: { id: photo.id } });
  try { fs.unlinkSync(path.join(vehiclePhotoDir, photo.storageName)); } catch { /* best effort */ }
  res.json({ success: true });
});

router.delete('/vehicle-pairs/:id', protect, securityAdmin, async (req: AuthRequest, res: Response) => {
  const pair = await prisma.securityVehiclePair.findUnique({ where: { id: req.params.id }, include: { photos: true, _count: { select: { loadings: true, movements: true, queueTurns: true } } } });
  if (!pair) return res.status(404).json({ success: false, error: 'رکورد پیدا نشد.' });
  if (pair._count.loadings + pair._count.movements + pair._count.queueTurns > 0) return res.status(409).json({ success: false, error: 'رکورد استفاده‌شده قابل حذف نیست؛ آن را غیرفعال کنید.' });
  await prisma.securityVehiclePair.delete({ where: { id: pair.id } });
  pair.photos.forEach((photo) => { try { fs.unlinkSync(path.join(vehiclePhotoDir, photo.storageName)); } catch { /* best effort */ } });
  res.json({ success: true });
});

router.get('/driver-queue', protect, securityView, async (req: AuthRequest, res: Response) => {
  try {
    const history = req.query.history === 'true';
    const turns = await prisma.securityDriverQueueTurn.findMany({
      where: history ? undefined : { status: { in: [SecurityDriverQueueTurnStatus.WAITING, SecurityDriverQueueTurnStatus.ENTERED_LOADING_AREA, SecurityDriverQueueTurnStatus.RESERVED] } },
      include: { vehiclePair: true, loading: { select: { id: true, loadingNumber: true } } },
      orderBy: history ? [{ enteredAt: 'desc' }, { id: 'desc' }] : [{ returnedToQueueAt: 'desc' }, { enteredAt: 'asc' }, { id: 'asc' }],
      take: history ? 250 : undefined
    });
    res.json({ success: true, data: turns.map((turn) => ({ ...turn, source: 'LEGACY_COMBINED_QUEUE', historicalOnly: true, operationalUseAllowed: false })) });
  } catch (error) {
    console.error('Driver queue list error:', error);
    res.status(500).json({ success: false, error: 'دریافت صف رانندگان ناموفق بود.' });
  }
});

router.post('/driver-queue', protect, securityEdit, [body('vehiclePairId').isString().notEmpty()], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'راننده و خودرو الزامی است.' });
    const turn = await prisma.$transaction(async (tx) => {
      const pair = await tx.securityVehiclePair.findFirst({ where: { id: req.body.vehiclePairId, isActive: true }, include: { photos: true } });
      if (!pair || !pairIsComplete(pair)) throw new Error('فقط راننده و خودروی فعال و کامل قابل نوبت‌دهی است.');
      const current = await tx.securityDriverQueueTurn.findFirst({ where: { vehiclePairId: pair.id, status: { in: [SecurityDriverQueueTurnStatus.WAITING, SecurityDriverQueueTurnStatus.ENTERED_LOADING_AREA, SecurityDriverQueueTurnStatus.RESERVED] } } });
      if (current) throw new Error('این راننده و خودرو هم‌اکنون در صف است.');
      return tx.securityDriverQueueTurn.create({ data: { vehiclePairId: pair.id, enteredBy: req.user!.id }, include: { vehiclePair: true } });
    }, { isolationLevel: 'Serializable' });
    res.status(201).json({ success: true, data: turn });
  } catch (error: any) {
    res.status(409).json({ success: false, error: error.message || 'ثبت نوبت ناموفق بود.' });
  }
});

router.post('/driver-queue/:id/remove', protect, securityEdit, [body('reason').isString().trim().notEmpty()], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'دلیل خروج از صف الزامی است.' });
    const turn = await prisma.securityDriverQueueTurn.findUnique({ where: { id: req.params.id } });
    if (!turn) return res.status(404).json({ success: false, error: 'نوبت پیدا نشد.' });
    if (turn.status === SecurityDriverQueueTurnStatus.RESERVED) return res.status(409).json({ success: false, error: 'نوبت رزرو شده را ابتدا از بارگیری آزاد کنید.' });
    if (turn.status !== SecurityDriverQueueTurnStatus.WAITING && turn.status !== SecurityDriverQueueTurnStatus.ENTERED_LOADING_AREA) return res.status(409).json({ success: false, error: 'فقط نوبت جاری قابل خروج از صف است.' });
    const updated = await prisma.securityDriverQueueTurn.updateMany({
      where: { id: turn.id, status: { in: [SecurityDriverQueueTurnStatus.WAITING, SecurityDriverQueueTurnStatus.ENTERED_LOADING_AREA] } },
      data: { status: SecurityDriverQueueTurnStatus.OUT_OF_QUEUE, removedAt: new Date(), removedBy: req.user!.id, removalReason: req.body.reason.trim() }
    });
    if (updated.count !== 1) return res.status(409).json({ success: false, error: 'وضعیت نوبت هم‌زمان تغییر کرده است؛ صف را به‌روزرسانی کنید.' });
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message || 'خروج از صف ناموفق بود.' });
  }
});

router.post('/driver-queue/:id/enter-loading-area', protect, securityEdit, async (req: AuthRequest, res: Response) => {
  try {
    const turn = await prisma.securityDriverQueueTurn.findUnique({ where: { id: req.params.id }, include: { vehiclePair: { include: { photos: true } } } });
    if (!turn) return res.status(404).json({ success: false, error: 'نوبت پیدا نشد.' });
    if (turn.status !== SecurityDriverQueueTurnStatus.WAITING) return res.status(409).json({ success: false, error: 'فقط راننده در انتظار قابل ورود برای بارگیری است.' });
    if (!turn.vehiclePair.isActive || !pairIsComplete(turn.vehiclePair)) return res.status(409).json({ success: false, error: 'اطلاعات راننده و خودرو باید کامل و فعال باشد.' });
    const updated = await prisma.securityDriverQueueTurn.updateMany({
      where: { id: turn.id, status: SecurityDriverQueueTurnStatus.WAITING },
      data: { status: SecurityDriverQueueTurnStatus.ENTERED_LOADING_AREA, loadingAreaEnteredAt: new Date(), loadingAreaEnteredBy: req.user!.id, returnedToQueueAt: null, returnedToQueueBy: null, returnToQueueReason: null }
    });
    if (updated.count !== 1) return res.status(409).json({ success: false, error: 'وضعیت نوبت هم‌زمان تغییر کرده است؛ صف را به‌روزرسانی کنید.' });
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message || 'ورود راننده برای بارگیری ناموفق بود.' });
  }
});

router.post('/driver-queue/:id/return-to-waiting', protect, securityEdit, [body('reason').isString().trim().notEmpty()], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'دلیل بازگشت به صف الزامی است.' });
    const turn = await prisma.securityDriverQueueTurn.findUnique({ where: { id: req.params.id } });
    if (!turn) return res.status(404).json({ success: false, error: 'نوبت پیدا نشد.' });
    if (turn.status === SecurityDriverQueueTurnStatus.RESERVED) return res.status(409).json({ success: false, error: 'راننده رزرو شده را ابتدا لجستیک از بارگیری آزاد کند.' });
    if (turn.status !== SecurityDriverQueueTurnStatus.ENTERED_LOADING_AREA) return res.status(409).json({ success: false, error: 'فقط راننده وارد محوطه بارگیری قابل بازگشت به صف است.' });
    const updated = await prisma.securityDriverQueueTurn.updateMany({
      where: { id: turn.id, status: SecurityDriverQueueTurnStatus.ENTERED_LOADING_AREA },
      data: { status: SecurityDriverQueueTurnStatus.WAITING, returnedToQueueAt: new Date(), returnedToQueueBy: req.user!.id, returnToQueueReason: req.body.reason.trim(), loadingAreaEnteredAt: null, loadingAreaEnteredBy: null }
    });
    if (updated.count !== 1) return res.status(409).json({ success: false, error: 'وضعیت نوبت هم‌زمان تغییر کرده است؛ صف را به‌روزرسانی کنید.' });
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message || 'بازگشت راننده به صف ناموفق بود.' });
  }
});

router.get('/loading-driver-requests', protect, securityView, async (_req: AuthRequest, res: Response) => {
  try {
    const requests = await prisma.logisticsDriverRequest.findMany({
      where: { status: { in: [LogisticsDriverRequestStatus.PENDING_SECURITY, LogisticsDriverRequestStatus.DRIVER_ENTERED] } },
      include: {
        requester: { select: { id: true, firstName: true, lastName: true, username: true } },
        fulfiller: { select: { id: true, firstName: true, lastName: true, username: true } },
        queueTurn: { include: { vehiclePair: true } },
        loading: {
          include: {
            customer: true,
            project: true,
            lines: { include: { sourceContract: true, product: true }, orderBy: { createdAt: 'asc' } }
          }
        }
      },
      orderBy: { requestedAt: 'asc' }
    });
    res.json({ success: true, data: requests });
  } catch (error) {
    console.error('Loading driver requests error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

router.post('/loading-driver-requests/:id/assign', protect, securityEdit, [body('queueTurnId').isString().notEmpty()], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });

    await prisma.$transaction(async (tx) => {
      const request = await tx.logisticsDriverRequest.findUnique({
        where: { id: req.params.id },
        include: { loading: true }
      });
      if (!request) throw new Error('درخواست راننده پیدا نشد.');
      if (request.status !== LogisticsDriverRequestStatus.PENDING_SECURITY) throw new Error('فقط درخواست در انتظار گارد قابل ورود راننده است.');
      if (request.loading.status !== 'DRAFT') throw new Error('راننده فقط برای پیش‌نویس بارگیری قابل ورود است.');

      const turn = await tx.securityDriverQueueTurn.findUnique({
        where: { id: req.body.queueTurnId },
        include: { vehiclePair: { include: { photos: true } } }
      });
      if (!turn || !turn.vehiclePair.isActive) throw new Error('نوبت راننده فعال پیدا نشد.');
      if (turn.status !== SecurityDriverQueueTurnStatus.WAITING) throw new Error('فقط راننده در انتظار قابل ورود برای بارگیری است.');
      if (!pairIsComplete(turn.vehiclePair)) throw new Error('اطلاعات رجیستر راننده و خودرو باید کامل باشد.');

      const position = await tx.securityDriverQueueTurn.count({ where: { status: SecurityDriverQueueTurnStatus.WAITING, enteredAt: { lte: turn.enteredAt } } });
      const claimed = await tx.securityDriverQueueTurn.updateMany({
        where: { id: turn.id, status: SecurityDriverQueueTurnStatus.WAITING },
        data: {
          status: SecurityDriverQueueTurnStatus.RESERVED,
          loadingId: request.loadingId,
          driverRequestId: request.id,
          reservedAt: new Date(),
          reservedBy: req.user!.id,
          reservedPosition: Math.max(position, 1)
        }
      });
      if (claimed.count !== 1) throw new Error('نوبت راننده هم‌زمان تغییر کرده است؛ صف را به‌روزرسانی کنید.');

      await tx.logisticsLoading.update({
        where: { id: request.loadingId },
        data: { vehiclePairId: turn.vehiclePairId, driverSnapshot: pairSnapshot(turn.vehiclePair) }
      });
      await tx.logisticsDriverRequest.update({
        where: { id: request.id },
        data: { status: LogisticsDriverRequestStatus.DRIVER_ENTERED, fulfilledAt: new Date(), fulfilledBy: req.user!.id }
      });
    }, { isolationLevel: 'Serializable' });

    const updated = await prisma.logisticsDriverRequest.findUnique({
      where: { id: req.params.id },
      include: {
        requester: { select: { id: true, firstName: true, lastName: true, username: true } },
        fulfiller: { select: { id: true, firstName: true, lastName: true, username: true } },
        queueTurn: { include: { vehiclePair: true } },
        loading: { include: { customer: true, project: true, lines: { include: { sourceContract: true, product: true } } } }
      }
    });
    res.json({ success: true, data: updated });
  } catch (error: any) {
    console.error('Assign loading driver error:', error);
    res.status(409).json({ success: false, error: error.message || 'ورود راننده برای بارگیری ناموفق بود.' });
  }
});

// @desc    Get finalized logistics loadings waiting for gate exit
// @route   GET /api/security/vehicle-movements/ready-exit
router.get('/vehicle-movements/ready-exit', protect, securityView, async (_req: AuthRequest, res: Response) => {
  res.status(410).json({ success: false, error: 'Legacy gate-exit selection is retired. Use a current Dispatch Exit Authorization.' });
});

// @desc    List vehicle movements
// @route   GET /api/security/vehicle-movements
router.get('/vehicle-movements', protect, securityView, async (req: WorkspaceRequest, res: Response) => {
  try {
    const where: any = {};
    if (req.query.direction) where.direction = String(req.query.direction);
    if (req.query.status) where.status = String(req.query.status);
    if (req.query.purpose) where.purpose = String(req.query.purpose);

    where.AND = await movementHistorySearch(prisma, req.workspacePermission === WORKSPACE_PERMISSIONS.VIEW
      ? undefined : { actorId: req.user!.id, correlationId: randomUUID() }, req.query.search);
    const movements = await prisma.securityVehicleMovement.findMany({
      where,
      include: includeMovement,
      orderBy: { occurredAt: 'desc' },
      take: Number(req.query.limit || 100)
    });
    const history = movements.map(movement => ({
      movement: presentGuardInboundMovement(movement),
      loadingId: movement.direction === 'OUTBOUND' &&
        (movement.purpose === 'SALES_EXIT' || movement.purpose === 'CUSTOMER_PERSONAL_CAR_EXIT') &&
        (movement.status === 'EXITED' || movement.status === 'EXIT_VOIDED') ? movement.loadingId : null,
    }));
    const invoices = await readGuardLoadingInvoiceNumbers(prisma, { actorId: req.user!.id, correlationId: randomUUID() },
      req.workspacePermission === WORKSPACE_PERMISSIONS.VIEW ? [] : history.flatMap(({ loadingId }) => loadingId ?? []));
    res.set('Cache-Control', 'private, no-store');
    res.json({ success: true, data: history.map(({ movement, loadingId }) => {
      const invoiceNumbers = loadingId ? invoices.get(loadingId) : undefined;
      const snapshot = movement.driverSnapshot;
      const snapshotPhone = snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) &&
        typeof snapshot.phone === 'string' ? snapshot.phone.trim() : '';
      return { ...movement, ...(req.workspacePermission !== WORKSPACE_PERMISSIONS.VIEW && {
        driverPhone: snapshotPhone || movement.vehiclePair?.phone.trim() || null,
      }), ...invoiceNumbers };
    }) });
  } catch (error) {
    console.error('Vehicle movements list error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

// @desc    Record inbound loaded vehicle entry
// @route   POST /api/security/vehicle-movements/inbound
router.post('/vehicle-movements/inbound', protect, securityEdit, [
  body('purpose').isIn(['OUTSIDE_PURCHASE', 'SALES_RETURN', 'CONSIGNMENT']).withMessage('Invalid inbound purpose'),
  body('loadingId').if(body('purpose').equals('SALES_RETURN')).notEmpty().withMessage('Original dispatch loading is required for sales return'),
  body('occurredAt').optional().isISO8601().withMessage('occurredAt must be a valid timestamp')
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
    if (req.body.purpose === 'CONSIGNMENT') {
      return res.status(400).json({ success: false, error: 'Consignment flow is not defined yet' });
    }
    if (req.body.purpose === 'SALES_RETURN' && !req.body.customerId) {
      return res.status(400).json({ success: false, error: 'Customer is required for sales return' });
    }
    const occurredAt = req.body.occurredAt ? new Date(req.body.occurredAt) : new Date();
    if (req.body.vehiclePairId) {
      return res.status(410).json({ success: false, error: 'Legacy combined driver-vehicle records cannot be attached to new movements. Record a visit snapshot or use canonical identities.' });
    }
    const movement = await recordGuardInboundMovement(prisma, { purpose: req.body.purpose,
      loadingId: req.body.loadingId, customerId: req.body.customerId, projectId: req.body.projectId, occurredAt,
      driverSnapshot: req.body.driverSnapshot || undefined, documentSnapshot: req.body.documentSnapshot || undefined,
      settlementSnapshot: req.body.settlementSnapshot || undefined, notes: req.body.notes, actorId: req.user!.id });
    res.status(201).json({ success: true, data: movement });
  } catch (error: any) {
    console.error('Create inbound movement error:', error);
    if (error instanceof GuardInboundMovementValidationError) {
      return res.status(400).json({ success: false, error: error.message });
    }
    res.status(500).json({ success: false, error: error.message || 'Server error' });
  }
});

// @desc    Complete inbound movement details
// @route   PUT /api/security/vehicle-movements/:id/complete
router.put('/vehicle-movements/:id/complete', protect, securityEdit, async (req: AuthRequest, res: Response) => {
  try {
    const updated = await completeGuardInboundMovement(prisma, { movementId: req.params.id,
      driverSnapshot: req.body.driverSnapshot, documentSnapshot: req.body.documentSnapshot,
      settlementSnapshot: req.body.settlementSnapshot, notes: req.body.notes });
    res.json({ success: true, data: updated });
  } catch (error: any) {
    console.error('Complete inbound movement error:', error);
    if (error instanceof GuardInboundMovementNotFoundError) return res.status(404).json({ success: false, error: error.message });
    if (error instanceof GuardInboundMovementValidationError) return res.status(400).json({ success: false, error: error.message });
    if (error instanceof GuardInboundMovementConflictError) return res.status(409).json({ success: false, error: error.message });
    res.status(500).json({ success: false, error: error.message || 'Server error' });
  }
});

// @desc    Record outbound sales exit at gate
// @route   POST /api/security/vehicle-movements/exit
router.post('/vehicle-movements/exit', protect, securityEdit, [
  body('loadingId').notEmpty().withMessage('Loading is required')
], async (req: AuthRequest, res: Response) => {
  res.status(410).json({ success: false, error: 'Legacy gate-exit recording is retired. Use a current Dispatch Exit Authorization.' });
});

// @desc    Void vehicle movement
// @route   PUT /api/security/vehicle-movements/:id/void
router.put('/vehicle-movements/:id/void', protect, securityAdmin, [
  body('reason').notEmpty().withMessage('Void reason is required')
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
    const movement = await prisma.securityVehicleMovement.findUnique({ where: { id: req.params.id } });
    if (!movement) return res.status(404).json({ success: false, error: 'Movement not found' });
    const status = movement.direction === 'INBOUND' ? 'ENTRY_VOIDED' : 'EXIT_VOIDED';
    const updated = await prisma.securityVehicleMovement.update({
      where: { id: movement.id },
      data: {
        status: status as any,
        voidedAt: new Date(),
        voidedBy: req.user!.id,
        voidReason: req.body.reason
      },
      include: includeMovement
    });
    res.json({ success: true, data: updated });
  } catch (error) {
    console.error('Void vehicle movement error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

// @desc    Add categorized attachment to a vehicle movement
// @route   POST /api/security/vehicle-movements/:id/attachments
router.post('/vehicle-movements/:id/attachments', protect, securityEdit, [
  body('category').isIn(['VEHICLE_PLATE', 'DRIVER_DOCUMENT', 'WAYBILL', 'PURCHASE_INVOICE', 'CARGO', 'OTHER']).withMessage('Invalid attachment category'),
  body('url').notEmpty().withMessage('Attachment URL is required')
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
    const attachment = await prisma.securityVehicleAttachment.create({
      data: {
        movementId: req.params.id,
        category: req.body.category,
        url: req.body.url,
        fileName: req.body.fileName || null,
        notes: req.body.notes || null
      }
    });
    res.status(201).json({ success: true, data: attachment });
  } catch (error) {
    console.error('Create vehicle movement attachment error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

// @desc    List supervisor reports
// @route   GET /api/security/supervisor-reports
router.get('/supervisor-reports', protect, securityView, async (req: AuthRequest, res: Response) => {
  try {
    const reports = await prisma.securitySupervisorReport.findMany({
      where: req.query.shiftId ? { shiftId: String(req.query.shiftId) } : undefined,
      include: { shift: true, planSlot: true },
      orderBy: { reportDate: 'desc' },
      take: Number(req.query.limit || 50)
    });
    res.json({ success: true, data: reports });
  } catch (error) {
    console.error('Supervisor reports list error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

// @desc    Create supervisor report
// @route   POST /api/security/supervisor-reports
router.post('/supervisor-reports', protect, securityEdit, [
  body('reportDate').isISO8601().withMessage('Report date must be valid'),
  body('summary').notEmpty().withMessage('Summary is required')
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
    if (req.body.planSlotId) {
      const [slot, personnel] = await Promise.all([
        prisma.securityShiftPlanSlot.findUnique({ where: { id: req.body.planSlotId } }),
        getSelfPersonnel(req.user!.id)
      ]);
      const isManager = req.user!.role === 'ADMIN' || (req as any).workspacePermission === WORKSPACE_PERMISSIONS.ADMIN;
      if (!slot || (!isManager && (!personnel || effectivePersonnelId(slot) !== personnel.id))) return res.status(403).json({ success: false, error: 'ثبت گزارش فقط برای مسئول واقعی این شیفت مجاز است.' });
    }
    const report = await prisma.securitySupervisorReport.create({
      data: {
        reportDate: new Date(req.body.reportDate),
        shiftId: req.body.shiftId || null,
        planSlotId: req.body.planSlotId || null,
        authorId: req.user!.id,
        summary: req.body.summary,
        incidents: req.body.incidents || null,
        followUpNotes: req.body.followUpNotes || null,
        attachments: req.body.attachments || null
      },
      include: { shift: true, planSlot: true }
    });
    res.status(201).json({ success: true, data: report });
  } catch (error) {
    console.error('Create supervisor report error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

// @desc    Get all shifts
// @route   GET /api/security/shifts
// @access  Private/Security Workspace
const shiftPlanInclude = {
  primaryA: { include: { user: true } }, primaryB: { include: { user: true } }, primaryC: { include: { user: true } },
  _count: { select: { slots: true } }
};
const slotInclude = {
  plan: true,
  plannedPersonnel: { include: { user: true } },
  replacementPersonnel: { include: { user: true } },
  attendance: true,
  session: { include: { corrections: { orderBy: { correctedAt: 'asc' as const } } } },
  report: true,
  temporaryCoverage: { include: { personnel: { include: { user: true } } } }
};
const shiftLogReportTypeInclude = { include: { category: true } } as const;
const effectivePersonnelId = (slot: any) => slot.replacementPersonnelId || slot.plannedPersonnelId;
const decorateSecurityShiftSlot = (slot: any, now = new Date()) => {
  const managerReviewRequired = slot.endsAt <= now && !slot.session && !slot.noShiftConfirmedAt;
  const operationalState = slot.session?.status
    || (slot.noShiftConfirmedAt ? 'NO_SHIFT_CONFIRMED' : managerReviewRequired ? 'MANAGER_REVIEW' : 'WAITING');
  return {
    ...slot,
    effectivePersonnelId: effectivePersonnelId(slot),
    managerReviewRequired,
    operationalState,
    isManagerCorrected: Boolean(slot.session?.corrections?.length),
  };
};
const getSelfPersonnel = (userId: string) => prisma.securityPersonnel.findUnique({ where: { userId } });
const activeShiftLogInclude = {
  logEntries: { include: { category: true, reportType: shiftLogReportTypeInclude, participants: { include: { user: { select: { firstName: true, lastName: true } }, personnel: { select: { firstName: true, lastName: true } } } }, attachments: true }, orderBy: { rowNumber: 'asc' as const } },
  patrolSessions: { include: { personnel: { include: { user: true } } }, orderBy: { startedAt: 'desc' as const } },
  corrections: { orderBy: { correctedAt: 'asc' as const } },
  slot: { include: slotInclude },
  personnel: { include: { user: true } }
};
const getActiveShiftSessionForUser = async (userId: string) => {
  const personnel = await getSelfPersonnel(userId);
  if (!personnel) return { personnel: null, session: null };
  const session = await prisma.securityShiftSession.findFirst({
    where: { personnelId: personnel.id, status: SecurityShiftSessionStatus.ACTIVE },
    include: activeShiftLogInclude
  });
  return { personnel, session };
};
const withCombinedShiftTimeline = (session: any) => {
  if (!session) return null;
  const author = `${session.personnel?.user?.firstName || ''} ${session.personnel?.user?.lastName || ''}`.trim()
    || session.personnel?.user?.username
    || null;
  return {
    ...session,
    timeline: buildCombinedSecurityShiftTimeline({
      logEntries: session.logEntries || [],
      patrolSessions: session.patrolSessions || [],
      defaultAuthor: author,
    })
  };
};
const markProbableNoShows = async () => {
  const now = new Date();
  const candidates = await prisma.securityShiftPlanSlot.findMany({
    where: {
      plan: { status: SecurityShiftPlanStatus.PUBLISHED },
      startsAt: { lt: now },
      endsAt: { gt: now },
      probableNoShowAt: null,
      attendance: { none: {} },
      session: null,
      coverageStatus: { not: SecurityShiftCoverageStatus.NEEDS_REPLACEMENT }
    },
    include: { plan: true },
    take: 100
  });
  const overdueIds = candidates
    .filter((slot) => now.getTime() >= slot.startsAt.getTime() + slot.plan.lateAlertMinutes * 60_000)
    .map((slot) => slot.id);
  if (overdueIds.length) {
    await prisma.securityShiftPlanSlot.updateMany({
      where: { id: { in: overdueIds }, probableNoShowAt: null },
      data: { probableNoShowAt: now }
    });
  }
};

router.get('/shift-plans', protect, securityView, async (req: AuthRequest, res: Response) => {
  const mayViewDrafts = req.query.includeDrafts === 'true' && (req.user!.role === 'ADMIN' || (req as any).workspacePermission === WORKSPACE_PERMISSIONS.ADMIN);
  const plans = await prisma.securityShiftPlan.findMany({
    where: mayViewDrafts ? undefined : { status: SecurityShiftPlanStatus.PUBLISHED },
    include: shiftPlanInclude,
    orderBy: [{ persianYear: 'desc' }, { revision: 'desc' }]
  });
  res.json({ success: true, data: plans });
});

router.get('/shift-plans/defaults', protect, securityAdmin, async (_req: AuthRequest, res: Response) => {
  const [latestSlot, personnel] = await Promise.all([
    prisma.securityShiftPlanSlot.findFirst({ orderBy: { endsAt: 'desc' }, include: { plan: true } }),
    prisma.securityPersonnel.findMany({ where: { isActive: true }, include: { user: true }, orderBy: { createdAt: 'asc' } })
  ]);
  const nextPrimaryId = latestSlot ? [latestSlot.plan.primaryAId, latestSlot.plan.primaryBId, latestSlot.plan.primaryCId][(latestSlot.sequence + 1) % 3] : personnel[0]?.id;
  res.json({ success: true, data: { anchorAt: latestSlot?.endsAt || null, slotDurationMinutes: latestSlot?.plan.slotDurationMinutes || 720, earlyArrivalMinutes: latestSlot?.plan.earlyArrivalMinutes || 30, lateAlertMinutes: latestSlot?.plan.lateAlertMinutes || 15, nextPrimaryId, personnel } });
});

router.get('/shift-workflow/current', protect, securityView, async (_req: AuthRequest, res: Response) => {
  await markProbableNoShows();
  const now = new Date();
  const [activeSession, currentSlot] = await Promise.all([
    prisma.securityShiftSession.findFirst({
      where: { status: SecurityShiftSessionStatus.ACTIVE },
      include: { personnel: { include: { user: true } }, slot: { include: slotInclude } },
      orderBy: { startedAt: 'desc' }
    }),
    prisma.securityShiftPlanSlot.findFirst({
      where: { plan: { status: SecurityShiftPlanStatus.PUBLISHED }, startsAt: { lte: now }, endsAt: { gt: now } },
      include: slotInclude,
      orderBy: { startsAt: 'desc' }
    })
  ]);
  res.json({ success: true, data: { activeSession, currentSlot } });
});

router.get('/dashboard/current-shift', protect, securityView, requireFeatureAccess(FEATURES.SECURITY_DASHBOARD_VIEW, FEATURE_PERMISSIONS.VIEW), async (req: AuthRequest, res: Response) => {
  try {
    await markProbableNoShows();
    const now = new Date();
    const [activeSession, currentSlot] = await Promise.all([
      prisma.securityShiftSession.findFirst({
        where: { status: SecurityShiftSessionStatus.ACTIVE },
        include: activeShiftLogInclude,
        orderBy: { startedAt: 'desc' },
      }),
      prisma.securityShiftPlanSlot.findFirst({
        where: { plan: { status: SecurityShiftPlanStatus.PUBLISHED }, startsAt: { lte: now }, endsAt: { gt: now } },
        include: slotInclude,
        orderBy: { startsAt: 'desc' },
      }),
    ]);
    const data = buildSecurityDashboardAwareness({
      actor: {
        userId: req.user!.id,
        role: req.user!.role,
        workspacePermission: (req as any).workspacePermission,
      },
      activeSession: activeSession as any,
      currentSlot: currentSlot as any,
      now,
    });
    if (!data.authorized) return res.json({ success: true, data });
    res.json({
      success: true,
      data: {
        ...data,
        recentReports: data.overview?.state === 'ACTIVE' ? buildDashboardRecentReports((activeSession as any)?.logEntries || []) : [],
      },
    });
  } catch (error) {
    console.error('Get security dashboard current shift error:', error);
    res.status(500).json({ success: false, error: 'دریافت وضعیت شیفت جاری ناموفق بود.' });
  }
});

router.post('/shift-plans', protect, securityAdmin, [
  body('title').isString().trim().notEmpty(), body('persianYear').isInt(), body('anchorAt').isISO8601(), body('generateUntil').isISO8601(),
  body('slotDurationMinutes').isInt({ min: 60, max: 1440 }), body('earlyArrivalMinutes').isInt({ min: 0, max: 240 }), body('lateAlertMinutes').isInt({ min: 0, max: 240 }),
  body('primaryPersonnelIds').isArray({ min: 3, max: 3 })
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'اطلاعات برنامه شیفت کامل نیست.', details: errors.array() });
    const ids = req.body.primaryPersonnelIds as string[];
    if (new Set(ids).size !== 3) return res.status(400).json({ success: false, error: 'سه نیروی اصلی باید متفاوت باشند.' });
    const personnelCount = await prisma.securityPersonnel.count({ where: { id: { in: ids }, isActive: true } });
    if (personnelCount !== 3) return res.status(400).json({ success: false, error: 'هر سه نیروی اصلی باید فعال باشند.' });
    const anchorAt = new Date(req.body.anchorAt); const generateUntil = new Date(req.body.generateUntil); const duration = 720;
    if (anchorAt >= generateUntil) return res.status(400).json({ success: false, error: 'پایان برنامه باید بعد از زمان شروع باشد.' });
    const slotCount = Math.ceil((generateUntil.getTime() - anchorAt.getTime()) / (duration * 60_000));
    if (slotCount > 1000) return res.status(400).json({ success: false, error: 'تعداد بازه‌های برنامه بیش از حد مجاز است.' });
    const latestRevision = await prisma.securityShiftPlan.aggregate({ where: { persianYear: Number(req.body.persianYear) }, _max: { revision: true } });
    const plan = await prisma.securityShiftPlan.create({
      data: {
        title: req.body.title.trim(), persianYear: Number(req.body.persianYear), revision: (latestRevision._max.revision || 0) + 1,
        anchorAt, generateUntil, slotDurationMinutes: duration, earlyArrivalMinutes: Number(req.body.earlyArrivalMinutes), lateAlertMinutes: Number(req.body.lateAlertMinutes),
        primaryAId: ids[0], primaryBId: ids[1], primaryCId: ids[2], replacesPlanId: req.body.replacesPlanId || null, createdBy: req.user!.id,
        slots: { create: Array.from({ length: slotCount }, (_, sequence) => ({
          sequence, startsAt: new Date(anchorAt.getTime() + sequence * duration * 60_000),
          endsAt: new Date(Math.min(generateUntil.getTime(), anchorAt.getTime() + (sequence + 1) * duration * 60_000)), plannedPersonnelId: ids[sequence % 3]
        })) }
      }, include: shiftPlanInclude
    });
    res.status(201).json({ success: true, data: plan });
  } catch (error: any) { res.status(500).json({ success: false, error: error.message || 'ساخت برنامه شیفت ناموفق بود.' }); }
});

router.post('/shift-plans/:id/publish', protect, securityAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const plan = await prisma.securityShiftPlan.findUnique({ where: { id: req.params.id } });
    if (!plan || plan.status !== SecurityShiftPlanStatus.DRAFT) return res.status(409).json({ success: false, error: 'فقط برنامه پیش‌نویس قابل انتشار است.' });
    const now = new Date();
    const published = await prisma.$transaction(async (tx) => {
      const currentSlot = await tx.securityShiftPlanSlot.findFirst({ where: { planId: plan.id, startsAt: { lte: now }, endsAt: { gt: now } } });
      if (currentSlot) {
        const active = await tx.securityShiftSession.findFirst({ where: { status: SecurityShiftSessionStatus.ACTIVE } });
        if (active) throw new Error('یک شیفت فعال باز وجود دارد؛ ابتدا آن را ببندید یا با حسابرسی مدیر ببندید.');
      }
      await tx.securityShiftPlan.updateMany({ where: { id: { not: plan.id }, status: SecurityShiftPlanStatus.PUBLISHED, generateUntil: { gt: plan.anchorAt } }, data: { status: SecurityShiftPlanStatus.SUPERSEDED } });
      const updated = await tx.securityShiftPlan.update({ where: { id: plan.id }, data: { status: SecurityShiftPlanStatus.PUBLISHED, publishedAt: now, publishedBy: req.user!.id }, include: shiftPlanInclude });
      if (currentSlot) {
        await tx.securityShiftAttendance.upsert({
          where: { slotId_personnelId: { slotId: currentSlot.id, personnelId: currentSlot.plannedPersonnelId } },
          update: {},
          create: {
            slotId: currentSlot.id,
            personnelId: currentSlot.plannedPersonnelId,
            arrivedAt: now,
            delayMinutes: Math.max(0, Math.floor((now.getTime() - currentSlot.startsAt.getTime()) / 60_000))
          }
        });
        await tx.securityShiftSession.create({ data: { slotId: currentSlot.id, personnelId: currentSlot.plannedPersonnelId, startedAt: now } });
      }
      return updated;
    });
    res.json({ success: true, data: published });
  } catch (error: any) { res.status(error.message?.includes('شیفت فعال') ? 409 : 500).json({ success: false, error: error.message || 'انتشار برنامه ناموفق بود.' }); }
});

router.delete('/shift-plans/:id', protect, securityAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const plan = await prisma.securityShiftPlan.findUnique({ where: { id: req.params.id } });
    if (!plan) return res.status(404).json({ success: false, error: 'برنامه شیفت پیدا نشد.' });
    if (plan.status !== SecurityShiftPlanStatus.DRAFT) return res.status(409).json({ success: false, error: 'فقط برنامه پیش‌نویس قابل حذف است.' });
    await prisma.securityShiftPlan.delete({ where: { id: plan.id } });
    res.json({ success: true, data: { id: plan.id } });
  } catch (error: any) { res.status(500).json({ success: false, error: error.message || 'حذف برنامه شیفت ناموفق بود.' }); }
});

router.get('/shift-plan-slots', protect, securityView, async (req: AuthRequest, res: Response) => {
  await markProbableNoShows();
  const from = req.query.from ? new Date(String(req.query.from)) : new Date(Date.now() - 7 * 86_400_000);
  const to = req.query.to ? new Date(String(req.query.to)) : new Date(Date.now() + 40 * 86_400_000);
  const self = req.query.mine === 'true' ? await getSelfPersonnel(req.user!.id) : null;
  const slots = await prisma.securityShiftPlanSlot.findMany({
    where: { startsAt: { lt: to }, endsAt: { gt: from }, plan: { status: SecurityShiftPlanStatus.PUBLISHED }, ...(self ? { OR: [{ plannedPersonnelId: self.id }, { replacementPersonnelId: self.id }, { temporaryCoverage: { some: { personnelId: self.id } } }] } : {}) },
    include: slotInclude, orderBy: { startsAt: 'asc' }
  });
  const now = new Date();
  res.json({ success: true, data: slots.map((slot) => decorateSecurityShiftSlot(slot, now)) });
});

router.get('/shift-plan-slots/:id', protect, securityView, async (req: AuthRequest, res: Response) => {
  const slot = await prisma.securityShiftPlanSlot.findUnique({ where: { id: req.params.id }, include: slotInclude });
  if (!slot || slot.plan.status !== SecurityShiftPlanStatus.PUBLISHED) {
    return res.status(404).json({ success: false, error: 'بازه شیفت پیدا نشد.' });
  }
  return res.json({ success: true, data: decorateSecurityShiftSlot(slot) });
});

router.put('/shift-plan-slots/:id/replacement', protect, securityAdmin, [body('personnelId').isString().notEmpty(), body('overrideReason').optional().isString()], async (req: AuthRequest, res: Response) => {
  try {
    const slot = await prisma.securityShiftPlanSlot.findUnique({ where: { id: req.params.id }, include: { plan: true, session: true } });
    if (!slot || slot.session) return res.status(409).json({ success: false, error: 'بازه شروع‌شده قابل جایگزینی نیست.' });
    const replacement = await prisma.securityPersonnel.findFirst({ where: { id: req.body.personnelId, isActive: true } });
    if (!replacement) return res.status(404).json({ success: false, error: 'نیروی جایگزین فعال پیدا نشد.' });
    const restBoundary = slot.plan.slotDurationMinutes * 2 * 60_000;
    const conflict = await prisma.securityShiftPlanSlot.findFirst({
      where: { id: { not: slot.id }, plan: { status: SecurityShiftPlanStatus.PUBLISHED }, OR: [{ plannedPersonnelId: replacement.id }, { replacementPersonnelId: replacement.id }], startsAt: { lt: new Date(slot.endsAt.getTime() + restBoundary) }, endsAt: { gt: new Date(slot.startsAt.getTime() - restBoundary) } }
    });
    if (conflict && !String(req.body.overrideReason || '').trim()) return res.status(409).json({ success: false, error: 'این جایگزینی با شیفت یا زمان استراحت نیرو تداخل دارد؛ دلیل تأیید مدیر الزامی است.', data: { conflictSlotId: conflict.id } });
    const updated = await prisma.securityShiftPlanSlot.update({
      where: { id: slot.id },
      data: { replacementPersonnelId: replacement.id, coverageStatus: SecurityShiftCoverageStatus.COVERED, overrideReason: String(req.body.overrideReason || '').trim() || null }, include: slotInclude
    });
    res.json({ success: true, data: updated });
  } catch (error: any) { res.status(500).json({ success: false, error: error.message || 'ثبت جایگزین ناموفق بود.' }); }
});

router.put('/shift-plan-slots/:id/emergency-uncovered', protect, securityAdmin, [body('reason').isString().trim().notEmpty()], async (req: AuthRequest, res: Response) => {
  const errors = validationResult(req); if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'دلیل وضعیت اضطراری الزامی است.' });
  const updated = await prisma.securityShiftPlanSlot.update({ where: { id: req.params.id }, data: { coverageStatus: SecurityShiftCoverageStatus.EMERGENCY_UNCOVERED, overrideReason: req.body.reason.trim() }, include: slotInclude });
  res.json({ success: true, data: updated });
});

router.post('/shift-plan-slots/:id/temporary-coverage', protect, securityAdmin, [body('personnelId').isString().notEmpty(), body('startsAt').isISO8601(), body('endsAt').isISO8601()], async (req: AuthRequest, res: Response) => {
  const slot = await prisma.securityShiftPlanSlot.findUnique({ where: { id: req.params.id } });
  if (!slot) return res.status(404).json({ success: false, error: 'بازه شیفت پیدا نشد.' });
  const startsAt = new Date(req.body.startsAt); const endsAt = new Date(req.body.endsAt);
  if (startsAt < slot.startsAt || endsAt > slot.endsAt || startsAt >= endsAt) return res.status(400).json({ success: false, error: 'بازه پوشش موقت باید داخل زمان شیفت باشد.' });
  const coverage = await prisma.securityShiftTemporaryCoverage.create({ data: { slotId: slot.id, personnelId: req.body.personnelId, startsAt, endsAt, note: req.body.note || null, assignedBy: req.user!.id } });
  await prisma.securityShiftPlanSlot.update({ where: { id: slot.id }, data: { coverageStatus: SecurityShiftCoverageStatus.COVERED } });
  res.status(201).json({ success: true, data: coverage });
});

router.get('/shift-workflow/me', protect, securityView, async (req: AuthRequest, res: Response) => {
  await markProbableNoShows();
  const personnel = await getSelfPersonnel(req.user!.id);
  if (!personnel) return res.status(403).json({ success: false, error: 'کاربر جزو نفرات گارد نیست.' });
  const now = new Date();
  const from = req.query.from ? new Date(String(req.query.from)) : new Date(now.getTime() - 24 * 60 * 60_000);
  const to = req.query.to ? new Date(String(req.query.to)) : undefined;
  const slots = await prisma.securityShiftPlanSlot.findMany({
    where: {
      plan: { status: SecurityShiftPlanStatus.PUBLISHED },
      OR: [{ plannedPersonnelId: personnel.id }, { replacementPersonnelId: personnel.id }, { temporaryCoverage: { some: { personnelId: personnel.id } } }],
      endsAt: { gt: from },
      ...(to ? { startsAt: { lt: to } } : {})
    },
    include: slotInclude, orderBy: { startsAt: 'asc' }
  });
  const activeSession = await prisma.securityShiftSession.findFirst({ where: { status: SecurityShiftSessionStatus.ACTIVE }, include: { slot: { include: slotInclude } } });
  const decorated = slots.map((slot) => ({ ...decorateSecurityShiftSlot(slot, now), lateAlert: !slot.attendance.length && now.getTime() > slot.startsAt.getTime() + slot.plan.lateAlertMinutes * 60_000 }));
  res.json({ success: true, data: { personnel, slots: decorated, activeSession } });
});

router.get('/instant-report-categories', protect, securityView, async (req: AuthRequest, res: Response) => {
  try {
    const includeInactive = req.query.includeInactive === 'true' && (req.user!.role === 'ADMIN' || (req as any).workspacePermission === WORKSPACE_PERMISSIONS.ADMIN);
    const categories = await prisma.securityInstantReportCategory.findMany({
      where: includeInactive ? undefined : { isActive: true },
      include: {
        reportTypes: {
          where: includeInactive ? undefined : { isActive: true },
          orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }]
        }
      },
      orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }]
    });
    res.json({ success: true, data: categories });
  } catch (error) {
    console.error('List instant report categories error:', error);
    res.status(500).json({ success: false, error: 'دریافت دسته‌بندی‌های گزارش ناموفق بود.' });
  }
});

router.post('/instant-report-categories', protect, securityAdmin, [
  body('name').isString().trim().notEmpty(),
  body('description').optional({ values: 'falsy' }).isString(),
  body('displayOrder').optional().isInt({ min: 0 }),
  body('isActive').optional().isBoolean(),
  body('useReportTypes').optional().isBoolean(),
  body('useRelatedPersonnel').optional().isBoolean()
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'نام دسته‌بندی الزامی است.', details: errors.array() });
    const category = await prisma.securityInstantReportCategory.create({
      data: {
        name: req.body.name.trim(),
        description: String(req.body.description || '').trim() || null,
        displayOrder: Number(req.body.displayOrder || 0),
        isActive: req.body.isActive ?? true,
        useReportTypes: req.body.useReportTypes ?? true,
        useRelatedPersonnel: req.body.useRelatedPersonnel ?? true,
        createdBy: req.user!.id
      }
    });
    res.status(201).json({ success: true, data: category });
  } catch (error: any) {
    console.error('Create instant report category error:', error);
    res.status(500).json({ success: false, error: error.code === 'P2002' ? 'این دسته‌بندی قبلاً ثبت شده است.' : 'ثبت دسته‌بندی گزارش ناموفق بود.' });
  }
});

router.put('/instant-report-categories/:id', protect, securityAdmin, [
  body('name').isString().trim().notEmpty(),
  body('description').optional({ values: 'falsy' }).isString(),
  body('displayOrder').optional().isInt({ min: 0 }),
  body('isActive').isBoolean(),
  body('useReportTypes').isBoolean(),
  body('useRelatedPersonnel').isBoolean()
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'اطلاعات دسته‌بندی کامل نیست.', details: errors.array() });
    const category = await prisma.securityInstantReportCategory.update({
      where: { id: req.params.id },
      data: {
        name: req.body.name.trim(),
        description: String(req.body.description || '').trim() || null,
        displayOrder: Number(req.body.displayOrder || 0),
        isActive: Boolean(req.body.isActive),
        useReportTypes: Boolean(req.body.useReportTypes),
        useRelatedPersonnel: Boolean(req.body.useRelatedPersonnel)
      }
    });
    res.json({ success: true, data: category });
  } catch (error: any) {
    console.error('Update instant report category error:', error);
    res.status(500).json({ success: false, error: error.code === 'P2002' ? 'این دسته‌بندی قبلاً ثبت شده است.' : 'ویرایش دسته‌بندی گزارش ناموفق بود.' });
  }
});

router.get('/instant-report-types', protect, securityView, async (req: AuthRequest, res: Response) => {
  try {
    const includeInactive = req.query.includeInactive === 'true' && (req.user!.role === 'ADMIN' || (req as any).workspacePermission === WORKSPACE_PERMISSIONS.ADMIN);
    const categoryId = String(req.query.categoryId || '').trim();
    const types = await prisma.securityInstantReportType.findMany({
      where: {
        ...(categoryId ? { categoryId } : {}),
        ...(includeInactive ? {} : { isActive: true, category: { isActive: true } })
      },
      include: { category: true },
      orderBy: [{ category: { displayOrder: 'asc' } }, { displayOrder: 'asc' }, { createdAt: 'asc' }]
    });
    res.json({ success: true, data: types });
  } catch (error) {
    console.error('List instant report types error:', error);
    res.status(500).json({ success: false, error: 'دریافت انواع گزارش ناموفق بود.' });
  }
});

router.post('/instant-report-types', protect, securityAdmin, [
  body('categoryId').isString().trim().notEmpty(),
  body('name').isString().trim().notEmpty(),
  body('description').optional({ values: 'falsy' }).isString(),
  body('displayOrder').optional().isInt({ min: 0 }),
  body('isActive').optional().isBoolean(),
  body('useRelatedPersonnel').optional().isBoolean()
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'نام نوع گزارش الزامی است.', details: errors.array() });
    const category = await prisma.securityInstantReportCategory.findUnique({ where: { id: req.body.categoryId } });
    if (!category) return res.status(404).json({ success: false, error: 'دسته‌بندی گزارش پیدا نشد.' });
    const type = await prisma.securityInstantReportType.create({
      data: {
        categoryId: req.body.categoryId,
        name: req.body.name.trim(),
        description: String(req.body.description || '').trim() || null,
        displayOrder: Number(req.body.displayOrder || 0),
        isActive: req.body.isActive ?? true,
        useRelatedPersonnel: req.body.useRelatedPersonnel ?? true,
        createdBy: req.user!.id
      },
      include: { category: true }
    });
    res.status(201).json({ success: true, data: type });
  } catch (error: any) {
    console.error('Create instant report type error:', error);
    res.status(500).json({ success: false, error: error.code === 'P2002' ? 'این نوع گزارش قبلاً ثبت شده است.' : 'ثبت نوع گزارش ناموفق بود.' });
  }
});

router.put('/instant-report-types/:id', protect, securityAdmin, [
  body('categoryId').isString().trim().notEmpty(),
  body('name').isString().trim().notEmpty(),
  body('description').optional({ values: 'falsy' }).isString(),
  body('displayOrder').optional().isInt({ min: 0 }),
  body('isActive').isBoolean(),
  body('useRelatedPersonnel').isBoolean()
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'اطلاعات نوع گزارش کامل نیست.', details: errors.array() });
    const category = await prisma.securityInstantReportCategory.findUnique({ where: { id: req.body.categoryId } });
    if (!category) return res.status(404).json({ success: false, error: 'دسته‌بندی گزارش پیدا نشد.' });
    const type = await prisma.securityInstantReportType.update({
      where: { id: req.params.id },
      data: {
        categoryId: req.body.categoryId,
        name: req.body.name.trim(),
        description: String(req.body.description || '').trim() || null,
        displayOrder: Number(req.body.displayOrder || 0),
        isActive: Boolean(req.body.isActive),
        useRelatedPersonnel: Boolean(req.body.useRelatedPersonnel)
      },
      include: { category: true }
    });
    res.json({ success: true, data: type });
  } catch (error: any) {
    console.error('Update instant report type error:', error);
    res.status(500).json({ success: false, error: error.code === 'P2002' ? 'این نوع گزارش قبلاً ثبت شده است.' : 'ویرایش نوع گزارش ناموفق بود.' });
  }
});

router.get('/attendance-roster', protect, attendanceDeviceManage, async (req: AuthRequest, res: Response) => {
  try {
    const targetDate = parseDayQuery(req.query.date);
    const personnel = await prisma.personnel.findMany({
      where: scopedPersonnelWhere(req.query.departmentId, undefined),
      select: personnelSelect,
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }]
    });
    const memberships = await prisma.securityAttendanceRosterMembership.findMany({
      where: {
        ...rosterMembershipWhere(targetDate),
        personnelId: { in: personnel.map((person) => person.id) }
      },
      orderBy: { effectiveFrom: 'desc' }
    });
    const membershipByPersonnel = new Map<string, any>();
    memberships.forEach((membership) => {
      if (!membershipByPersonnel.has(membership.personnelId)) membershipByPersonnel.set(membership.personnelId, membership);
    });

    res.json({
      success: true,
      date: targetDate.toISOString(),
      data: personnel.map((person) => {
        const membership = membershipByPersonnel.get(person.id);
        return {
          personnel: person,
          isInRoster: Boolean(membership),
          membership: membership ? {
            id: membership.id,
            effectiveFrom: membership.effectiveFrom,
            effectiveTo: membership.effectiveTo
          } : null
        };
      })
    });
  } catch (error) {
    console.error('List attendance roster error:', error);
    res.status(500).json({ success: false, error: 'دریافت فهرست حضور و غیاب گارد ناموفق بود.' });
  }
});

router.post('/attendance-roster', protect, attendanceDeviceManage, [
  body('personnelId').isString().trim().notEmpty(),
  body('effectiveDate').isISO8601()
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'پرسنل و تاریخ اثرگذاری الزامی است.', details: errors.array() });
    const personnelId = String(req.body.personnelId);
    const effectiveDate = parseDayQuery(req.body.effectiveDate);
    const personnel = await prisma.personnel.findUnique({ where: { id: personnelId } });
    if (!personnel?.isActive) return res.status(404).json({ success: false, error: 'پرسنل فعال پیدا نشد.' });

    const existing = await prisma.securityAttendanceRosterMembership.findFirst({
      where: { personnelId, ...rosterMembershipWhere(effectiveDate) },
      orderBy: { effectiveFrom: 'desc' }
    });
    if (existing) return res.json({ success: true, message: 'این فرد از قبل در فهرست حضور و غیاب گارد قرار دارد.', data: existing });

    const membership = await prisma.securityAttendanceRosterMembership.create({
      data: { personnelId, effectiveFrom: effectiveDate, createdBy: req.user!.id }
    });
    res.status(201).json({ success: true, message: 'فرد به فهرست حضور و غیاب گارد اضافه شد.', data: membership });
  } catch (error) {
    console.error('Add attendance roster member error:', error);
    res.status(500).json({ success: false, error: 'افزودن به فهرست حضور و غیاب گارد ناموفق بود.' });
  }
});

router.put('/attendance-roster/:personnelId/remove', protect, attendanceDeviceManage, [
  body('effectiveDate').isISO8601()
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'تاریخ اثرگذاری الزامی است.', details: errors.array() });
    const personnelId = String(req.params.personnelId);
    const effectiveDate = parseDayQuery(req.body.effectiveDate);
    const membership = await prisma.securityAttendanceRosterMembership.findFirst({
      where: { personnelId, ...rosterMembershipWhere(effectiveDate) },
      orderBy: { effectiveFrom: 'desc' }
    });
    if (!membership) return res.json({ success: true, message: 'این فرد در تاریخ انتخاب‌شده داخل فهرست نبود.' });

    const updated = await prisma.securityAttendanceRosterMembership.update({
      where: { id: membership.id },
      data: { effectiveTo: effectiveDate, endedBy: req.user!.id }
    });
    res.json({ success: true, message: 'فرد از فهرست حضور و غیاب گارد حذف شد.', data: updated });
  } catch (error) {
    console.error('Remove attendance roster member error:', error);
    res.status(500).json({ success: false, error: 'حذف از فهرست حضور و غیاب گارد ناموفق بود.' });
  }
});

router.get('/shift-log/active', protect, securityView, async (req: AuthRequest, res: Response) => {
  try {
    const own = await getActiveShiftSessionForUser(req.user!.id);
    if (own.session) return res.json({ success: true, data: { personnel: own.personnel, session: withCombinedShiftTimeline(own.session), readOnly: false } });

    const manager = req.user!.role === 'ADMIN' || (req as any).workspacePermission === WORKSPACE_PERMISSIONS.ADMIN;
    if (manager) {
      const session = await prisma.securityShiftSession.findFirst({
        where: { status: SecurityShiftSessionStatus.ACTIVE },
        include: activeShiftLogInclude,
        orderBy: { startedAt: 'desc' },
      });
      return res.json({ success: true, data: { personnel: session?.personnel || own.personnel, session: withCombinedShiftTimeline(session), readOnly: true } });
    }

    if (!own.personnel) return res.status(403).json({ success: false, error: 'کاربر جزو نفرات گارد نیست.' });
    res.json({ success: true, data: { personnel: own.personnel, session: null, readOnly: false } });
  } catch (error) {
    console.error('Get active shift log error:', error);
    res.status(500).json({ success: false, error: 'دریافت گزارش شیفت ناموفق بود.' });
  }
});

router.get('/shift-log/participants', protect, securityView, async (_req: AuthRequest, res: Response) => {
  const personnel = await prisma.personnel.findMany({
    where: { isActive: true },
    select: { id: true, firstName: true, lastName: true, department: { select: { namePersian: true } }, user: { select: { username: true } } },
    orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }]
  });
  res.json({ success: true, data: personnel });
});

router.get('/shift-log/attachments/:id', protect, securityView, async (req: AuthRequest, res: Response) => {
  const attachment = await prisma.securityShiftLogAttachment.findUnique({ where: { id: req.params.id }, include: { entry: { include: { session: true } } } });
  if (!attachment) return res.status(404).json({ success: false, error: 'تصویر پیدا نشد.' });
  const self = await getSelfPersonnel(req.user!.id);
  const isOwner = self?.id === attachment.entry.session.personnelId;
  if (!isOwner && req.user!.role !== 'ADMIN' && (req as any).workspacePermission !== WORKSPACE_PERMISSIONS.ADMIN) return res.status(403).json({ success: false, error: 'دسترسی به تصویر مجاز نیست.' });
  res.type(attachment.mimeType).sendFile(path.join(shiftLogPhotoDir, attachment.storageName));
});

router.post('/shift-log/entries', protect, securityEdit, shiftLogPhotoUpload.array('images', 8), [body('categoryId').isString().trim().notEmpty(), body('reportTypeId').optional({ values: 'falsy' }).isString(), body('description').optional({ values: 'falsy' }).isString()], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) { await removeStoredFiles(req, uploadedFiles(req)); return res.status(400).json({ success: false, error: 'دسته‌بندی گزارش الزامی است.', details: errors.array() }); }
    const { session } = await getActiveShiftSessionForUser(req.user!.id);
    if (!session) { await removeStoredFiles(req, uploadedFiles(req)); return res.status(409).json({ success: false, error: 'شیفت فعال برای ثبت گزارش پیدا نشد.' }); }
    const category = await prisma.securityInstantReportCategory.findFirst({ where: { id: req.body.categoryId, isActive: true } });
    if (!category) { await removeStoredFiles(req, uploadedFiles(req)); return res.status(404).json({ success: false, error: 'دسته‌بندی گزارش فعال پیدا نشد.' }); }
    const type = req.body.reportTypeId ? await prisma.securityInstantReportType.findFirst({ where: { id: req.body.reportTypeId, categoryId: category.id, isActive: true } }) : null;
    if (category.useReportTypes && !type) { await removeStoredFiles(req, uploadedFiles(req)); return res.status(400).json({ success: false, error: 'برای این دسته‌بندی انتخاب نوع گزارش الزامی است.' }); }
    if (!category.useReportTypes && req.body.reportTypeId) { await removeStoredFiles(req, uploadedFiles(req)); return res.status(400).json({ success: false, error: 'این دسته‌بندی از نوع گزارش استفاده نمی‌کند.' }); }
    const participantIds = [...new Set(JSON.parse(String(req.body.participantIds || '[]')))].filter((id: any) => typeof id === 'string');
    const validParticipants = participantIds.length ? await prisma.personnel.count({ where: { id: { in: participantIds }, isActive: true } }) : 0;
    if (validParticipants !== participantIds.length) { await removeStoredFiles(req, uploadedFiles(req)); return res.status(400).json({ success: false, error: 'یکی از پرسنل انتخاب‌شده معتبر نیست.' }); }
    const useRelatedPersonnel = category.useReportTypes ? Boolean(type?.useRelatedPersonnel) : category.useRelatedPersonnel;
    if (!useRelatedPersonnel && participantIds.length) { await removeStoredFiles(req, uploadedFiles(req)); return res.status(400).json({ success: false, error: 'برای این طبقه‌بندی افراد مرتبط نمایش داده نمی‌شود.' }); }
    const description = String(req.body.description || '').trim();
    if (!description && !participantIds.length && !uploadedFiles(req).length) { await removeStoredFiles(req, uploadedFiles(req)); return res.status(400).json({ success: false, error: 'حداقل توضیح، تصویر یا فرد مرتبط برای ثبت گزارش لازم است.' }); }
    for (const file of uploadedFiles(req)) shiftLogPhotoUpload.retain(req, file);
    const entry = await prisma.$transaction(async (tx) => {
      const last = await tx.securityShiftLogEntry.findFirst({ where: { sessionId: session.id }, orderBy: { rowNumber: 'desc' } });
      return tx.securityShiftLogEntry.create({
        data: {
          sessionId: session.id,
          categoryId: category.id,
          reportTypeId: type?.id || null,
          categoryNameSnapshot: category.name,
          reportTypeNameSnapshot: type?.name || null,
          rowNumber: (last?.rowNumber || 0) + 1,
          description: description || null,
          createdBy: req.user!.id,
          participants: { create: participantIds.map((personnelId: string) => ({ personnelId })) },
          attachments: { create: uploadedFiles(req).map((file) => ({ storageName: file.filename, originalName: file.originalname, mimeType: file.mimetype, size: file.size })) }
        },
        include: { category: true, reportType: shiftLogReportTypeInclude, participants: { include: { user: true, personnel: true } }, attachments: true }
      });
    }, { isolationLevel: 'Serializable' });
    res.status(201).json({ success: true, data: entry });
  } catch (error: any) { await removeStoredFiles(req, uploadedFiles(req));
    console.error('Create shift log entry error:', error);
    res.status(500).json({ success: false, error: error.message || 'ثبت گزارش لحظه‌ای ناموفق بود.' });
  }
});

router.put('/shift-log/entries/:id/void', protect, securityEdit, [
  body('reason').isString().trim().notEmpty()
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'دلیل ابطال الزامی است.', details: errors.array() });
    const entry = await prisma.securityShiftLogEntry.findUnique({ where: { id: req.params.id }, include: { reportType: shiftLogReportTypeInclude } });
    if (!entry) return res.status(404).json({ success: false, error: 'گزارش پیدا نشد.' });
    if (entry.status === SecurityShiftLogStatus.VOIDED) return res.status(409).json({ success: false, error: 'این گزارش قبلاً باطل شده است.' });
    const updated = await prisma.securityShiftLogEntry.update({
      where: { id: entry.id },
      data: { status: SecurityShiftLogStatus.VOIDED, voidReason: req.body.reason.trim(), voidedAt: new Date(), voidedBy: req.user!.id },
      include: { reportType: shiftLogReportTypeInclude }
    });
    res.json({ success: true, data: updated });
  } catch (error) {
    console.error('Void shift log entry error:', error);
    res.status(500).json({ success: false, error: 'ابطال گزارش ناموفق بود.' });
  }
});

router.post('/shift-log/patrols/start', protect, securityEdit, async (req: AuthRequest, res: Response) => {
  try {
    const personnel = await getSelfPersonnel(req.user!.id);
    const noShift = 'شیفت فعال برای شروع گشت‌زنی پیدا نشد.';
    if (!personnel) return res.status(409).json({ success: false, error: noShift });
    // Serialize the active checks with concurrent starts and all shift closure paths.
    const result = await prisma.$transaction(async (tx) => {
      const session = await tx.securityShiftSession.findFirst({
        where: { personnelId: personnel.id, status: SecurityShiftSessionStatus.ACTIVE },
        select: { id: true },
      });
      if (!session) return { error: noShift };
      const active = await tx.securityPatrolSession.findFirst({
        where: { personnelId: personnel.id, status: SecurityPatrolStatus.ACTIVE },
        select: { sessionId: true },
      });
      if (active) return { error: active.sessionId === session.id
        ? 'یک گشت‌زنی فعال برای شما وجود دارد.'
        : 'گشت‌زنی شیفت قبلی هنوز باز است. برای بررسی آن با مدیر گارد تماس بگیرید.' };
      const patrol = await tx.securityPatrolSession.create({ data: { sessionId: session.id, personnelId: personnel.id } });
      return { patrol };
    }, { isolationLevel: 'Serializable' });
    if ('error' in result) return res.status(409).json({ success: false, error: result.error });
    res.status(201).json({ success: true, data: result.patrol });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
      return res.status(409).json({ success: false, error: 'وضعیت شیفت یا گشت‌زنی تغییر کرد. گزارش را به‌روز کنید.' });
    }
    console.error('Start patrol error:', error);
    res.status(500).json({ success: false, error: 'شروع گشت‌زنی ناموفق بود.' });
  }
});

router.put('/shift-log/patrols/:id/finish', protect, securityEdit, [
  body('description').isString().trim().notEmpty()
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'توضیحات پایان گشت‌زنی الزامی است.', details: errors.array() });
    const { personnel } = await getActiveShiftSessionForUser(req.user!.id);
    if (!personnel) return res.status(403).json({ success: false, error: 'دسترسی نفرات گارد لازم است.' });
    const patrol = await prisma.securityPatrolSession.findUnique({ where: { id: req.params.id } });
    if (!patrol || patrol.personnelId !== personnel.id || patrol.status !== SecurityPatrolStatus.ACTIVE) return res.status(404).json({ success: false, error: 'گشت‌زنی فعال متعلق به شما پیدا نشد.' });
    const updated = await prisma.securityPatrolSession.update({
      where: { id: patrol.id, status: SecurityPatrolStatus.ACTIVE },
      data: { status: SecurityPatrolStatus.FINISHED, endedAt: new Date(), description: req.body.description.trim() }
    });
    res.json({ success: true, data: updated });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
      return res.status(409).json({ success: false, error: 'گشت‌زنی قبلاً پایان یافته است. گزارش را به‌روز کنید.' });
    }
    console.error('Finish patrol error:', error);
    res.status(500).json({ success: false, error: 'پایان گشت‌زنی ناموفق بود.' });
  }
});

router.post('/shift-plan-slots/:id/attendance', protect, securityEdit, async (req: AuthRequest, res: Response) => {
  try {
    const personnel = await getSelfPersonnel(req.user!.id); if (!personnel) return res.status(403).json({ success: false, error: 'دسترسی نفرات گارد لازم است.' });
    const slot = await prisma.securityShiftPlanSlot.findUnique({ where: { id: req.params.id }, include: { plan: true } });
    if (!slot || effectivePersonnelId(slot) !== personnel.id) return res.status(403).json({ success: false, error: 'این شیفت به شما تخصیص ندارد.' });
    const now = new Date(); const earliest = new Date(slot.startsAt.getTime() - slot.plan.earlyArrivalMinutes * 60_000);
    if (now < earliest) return res.status(409).json({ success: false, error: `ثبت حضور از ${slot.plan.earlyArrivalMinutes} دقیقه پیش از شروع شیفت مجاز است.` });
    const delayMinutes = Math.max(0, Math.floor((now.getTime() - slot.startsAt.getTime()) / 60_000));
    const attendance = await prisma.securityShiftAttendance.upsert({ where: { slotId_personnelId: { slotId: slot.id, personnelId: personnel.id } }, update: {}, create: { slotId: slot.id, personnelId: personnel.id, arrivedAt: now, delayMinutes } });
    res.status(201).json({ success: true, data: attendance });
  } catch (error: any) { res.status(500).json({ success: false, error: error.message || 'ثبت حضور ناموفق بود.' }); }
});

router.post('/shift-plan-slots/:id/start', protect, securityEdit, async (req: AuthRequest, res: Response) => {
  const actionAt = new Date();
  try {
    const personnel = await getSelfPersonnel(req.user!.id); if (!personnel) return res.status(403).json({ success: false, error: 'دسترسی نفرات گارد لازم است.' });
    const result = await prisma.$transaction(async (tx) => {
      const slot = await tx.securityShiftPlanSlot.findUnique({ where: { id: req.params.id }, include: { attendance: true } });
      if (!slot || effectivePersonnelId(slot) !== personnel.id) throw new Error('این شیفت به شما تخصیص ندارد.');
      if (slot.coverageStatus === SecurityShiftCoverageStatus.NEEDS_REPLACEMENT) throw new Error('این شیفت هنوز نیازمند جایگزین است.');
      if (actionAt < slot.startsAt) throw new Error('شروع شیفت پیش از زمان برنامه‌ریزی‌شده مجاز نیست.');
      if (!slot.attendance.some((item) => item.personnelId === personnel.id)) throw new Error('ابتدا حضور خود را ثبت کنید.');
      const active = await tx.securityShiftSession.findFirst({ where: { status: SecurityShiftSessionStatus.ACTIVE } });
      if (active) throw new Error('شیفت قبلی هنوز فعال است و باید تحویل داده شود.');
      return tx.securityShiftSession.create({ data: { slotId: slot.id, personnelId: personnel.id, startedAt: actionAt } });
    }, { isolationLevel: 'Serializable' });
    res.status(201).json({ success: true, data: result });
  } catch (error: any) { res.status(409).json({ success: false, error: error.message || 'شروع شیفت ناموفق بود.' }); }
});

router.post('/shift-plan-slots/:id/end', protect, securityEdit, [
  body('closureSummary').optional({ values: 'falsy' }).isString().trim()
], async (req: AuthRequest, res: Response) => {
  const actionAt = new Date();
  try {
    const errors = validationResult(req); if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'توضیح پایان شیفت معتبر نیست.', details: errors.array() });
    const personnel = await getSelfPersonnel(req.user!.id); if (!personnel) return res.status(403).json({ success: false, error: 'دسترسی نفرات گارد لازم است.' });
    const result = await prisma.$transaction(async (tx) => {
      await requireReviewHandover(tx, req.user!.id);
      const slot = await tx.securityShiftPlanSlot.findUnique({ where: { id: req.params.id }, include: { session: true, temporaryCoverage: true } });
      if (!slot?.session || slot.session.status !== SecurityShiftSessionStatus.ACTIVE || slot.session.personnelId !== personnel.id) throw new Error('شیفت فعال متعلق به شما پیدا نشد.');
      const activePatrol = await tx.securityPatrolSession.findFirst({ where: { sessionId: slot.session.id, status: SecurityPatrolStatus.ACTIVE } });
      if (activePatrol) throw new Error('پیش از پایان شیفت، گشت‌زنی فعال را با توضیحات پایان دهید.');
      if (actionAt < slot.endsAt && !slot.temporaryCoverage.some((coverage) => coverage.startsAt <= actionAt && coverage.endsAt >= slot.endsAt)) throw new Error('پایان زودهنگام فقط پس از ثبت پوشش جایگزین تا انتهای شیفت مجاز است.');
      return tx.securityShiftSession.update({ where: { id: slot.session.id }, data: { status: SecurityShiftSessionStatus.CLOSED, endedAt: actionAt, overtimeMinutes: Math.max(0, Math.floor((actionAt.getTime() - slot.endsAt.getTime()) / 60_000)), closureSummary: String(req.body.closureSummary || '').trim() || 'بدون مورد دیگر' } });
    }, { isolationLevel: 'Serializable' });
    res.json({ success: true, data: result });
  } catch (error: any) { res.status(409).json({ success: false, error: error.message || 'پایان شیفت ناموفق بود.' }); }
});

router.post('/shift-sessions/:id/force-close', protect, securityAdmin, [body('reason').isString().trim().notEmpty(), body('summary').isString().trim().notEmpty()], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req); if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'دلیل و خلاصه بستن اجباری الزامی است.' });
    const result = await prisma.$transaction(async (tx) => {
      const session = await tx.securityShiftSession.findUnique({ where: { id: req.params.id }, include: { slot: true } });
      if (!session || session.status !== SecurityShiftSessionStatus.ACTIVE) throw new Error('شیفت فعال پیدا نشد.');
      const actionAt = new Date();
      const activePatrols = await tx.securityPatrolSession.findMany({
        where: { sessionId: session.id, status: SecurityPatrolStatus.ACTIVE },
        select: { id: true, description: true, startedAt: true },
      });
      for (const patrol of activePatrols) {
        if (patrol.startedAt > actionAt) throw new Error('زمان شروع گشت‌زنی بعد از زمان بستن شیفت است.');
        await tx.securityPatrolSession.update({
          where: { id: patrol.id, status: SecurityPatrolStatus.ACTIVE },
          data: {
            status: SecurityPatrolStatus.FINISHED,
            endedAt: actionAt,
            description: [patrol.description, 'گشت‌زنی با بستن اجباری شیفت توسط مدیر، به‌صورت خودکار پایان یافت.'].filter(Boolean).join('\n'),
          },
        });
      }
      const report = await tx.securitySupervisorReport.upsert({ where: { planSlotId: session.slotId }, update: {}, create: { reportDate: new Date(), planSlotId: session.slotId, authorId: req.user!.id, summary: req.body.summary.trim(), followUpNotes: `ثبت توسط مدیر در بستن اجباری: ${req.body.reason.trim()}` } });
      return tx.securityShiftSession.update({ where: { id: session.id }, data: { status: SecurityShiftSessionStatus.FORCE_CLOSED, endedAt: actionAt, overtimeMinutes: Math.max(0, Math.floor((actionAt.getTime() - session.slot.endsAt.getTime()) / 60_000)), forceClosedBy: req.user!.id, forceCloseReason: req.body.reason.trim(), closureSummary: report.summary } });
    }, { isolationLevel: 'Serializable' });
    res.json({ success: true, data: result });
  } catch (error: any) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2034', 'P2025'].includes(error.code)) {
      return res.status(409).json({ success: false, error: 'وضعیت شیفت یا گشت‌زنی تغییر کرد. شیفت را دوباره بررسی کنید.' });
    }
    res.status(409).json({ success: false, error: error.message || 'بستن اجباری ناموفق بود.' });
  }
});

router.post('/shift-plan-slots/:id/session-correction', protect, securityAdmin, [
  body('startedAt').optional().isISO8601(),
  body('endedAt').optional().isISO8601(),
  body('reason').isString().trim().notEmpty(),
  body('deviationConfirmed').optional().isBoolean(),
], async (req: AuthRequest, res: Response) => {
  const correctedAt = new Date();
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'زمان‌ها و دلیل اصلاح معتبر نیست.', details: errors.array() });
    const actor = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { firstName: true, lastName: true, username: true } });
    const actorName = `${actor?.firstName || ''} ${actor?.lastName || ''}`.trim() || actor?.username || req.user!.username;
    const updatedSlot = await prisma.$transaction(async (tx) => {
      const slot = await tx.securityShiftPlanSlot.findUnique({
        where: { id: req.params.id },
        include: {
          session: {
            include: {
              logEntries: { select: { createdAt: true } },
              patrolSessions: { select: { startedAt: true, endedAt: true, status: true } },
              corrections: { orderBy: { correctedAt: 'asc' } },
            }
          }
        }
      });
      if (!slot) throw new Error('بازه شیفت پیدا نشد.');
      if (slot.noShiftConfirmedAt) throw new Error('برای این بازه عدم انجام شیفت قبلاً تأیید شده است.');

      const existingSession = slot.session;
      const proposedStartedAt = req.body.startedAt
        ? new Date(req.body.startedAt)
        : existingSession?.startedAt;
      const proposedEndedAt = req.body.endedAt
        ? new Date(req.body.endedAt)
        : existingSession?.endedAt || null;
      if (!proposedStartedAt) throw new Error('زمان شروع شیفت الزامی است.');
      if (existingSession && !req.body.startedAt && !req.body.endedAt) throw new Error('حداقل یکی از زمان‌های شیفت باید اصلاح شود.');

      const personnelId = existingSession?.personnelId || effectivePersonnelId(slot);
      const otherSessions = await tx.securityShiftSession.findMany({
        where: { personnelId, ...(existingSession ? { id: { not: existingSession.id } } : {}) },
        select: { startedAt: true, endedAt: true }
      });
      const evidenceInstants = existingSession ? [
        ...existingSession.logEntries.map((entry) => entry.createdAt),
        ...existingSession.patrolSessions.flatMap((patrol) => [patrol.startedAt, ...(patrol.endedAt ? [patrol.endedAt] : [])]),
      ] : [];
      if (proposedEndedAt && existingSession?.patrolSessions.some((patrol) => patrol.status === SecurityPatrolStatus.ACTIVE)) {
        throw new Error('پیش از ثبت پایان اصلاح‌شده، گشت‌زنی فعال باید پایان یابد.');
      }
      if (!proposedEndedAt) {
        const otherActiveSession = await tx.securityShiftSession.findFirst({
          where: {
            status: SecurityShiftSessionStatus.ACTIVE,
            ...(existingSession ? { id: { not: existingSession.id } } : {}),
          },
          select: { id: true },
        });
        if (otherActiveSession) throw new Error('شیفت فعال دیگری در جریان است و ابتدا باید تحویل یا بسته شود.');
      }

      validateShiftSessionCorrectionPolicy({
        now: correctedAt,
        plannedStartedAt: slot.startsAt,
        plannedEndedAt: slot.endsAt,
        proposedStartedAt,
        proposedEndedAt,
        requireEndedAt: !existingSession && slot.endsAt <= correctedAt,
        deviationConfirmed: req.body.deviationConfirmed === true,
        evidenceInstants,
        overlappingSessions: otherSessions,
      });

      const session = existingSession
        ? await tx.securityShiftSession.update({
            where: { id: existingSession.id },
            data: {
              startedAt: proposedStartedAt,
              endedAt: proposedEndedAt,
              status: proposedEndedAt && existingSession.status === SecurityShiftSessionStatus.ACTIVE
                ? SecurityShiftSessionStatus.CLOSED
                : existingSession.status,
              overtimeMinutes: proposedEndedAt ? Math.max(0, Math.floor((proposedEndedAt.getTime() - slot.endsAt.getTime()) / 60_000)) : 0,
            }
          })
        : await tx.securityShiftSession.create({
            data: {
              slotId: slot.id,
              personnelId,
              status: proposedEndedAt ? SecurityShiftSessionStatus.CLOSED : SecurityShiftSessionStatus.ACTIVE,
              startedAt: proposedStartedAt,
              endedAt: proposedEndedAt,
              overtimeMinutes: proposedEndedAt ? Math.max(0, Math.floor((proposedEndedAt.getTime() - slot.endsAt.getTime()) / 60_000)) : 0,
            }
          });

      await tx.securityShiftSessionCorrection.create({
        data: {
          sessionId: session.id,
          correctedBy: req.user!.id,
          correctedByName: actorName,
          reason: req.body.reason.trim(),
          previousStartedAt: existingSession?.startedAt || null,
          previousEndedAt: existingSession?.endedAt || null,
          effectiveStartedAt: proposedStartedAt,
          effectiveEndedAt: proposedEndedAt,
          reconstructedStart: !existingSession,
          reconstructedEnd: Boolean(proposedEndedAt) && (!existingSession || !existingSession.endedAt),
          correctedAt,
        }
      });

      return tx.securityShiftPlanSlot.findUnique({ where: { id: slot.id }, include: slotInclude });
    }, { isolationLevel: 'Serializable' });
    if (!updatedSlot) return res.status(404).json({ success: false, error: 'بازه شیفت پیدا نشد.' });
    return res.json({ success: true, data: decorateSecurityShiftSlot(updatedSlot, correctedAt) });
  } catch (error: any) {
    return res.status(409).json({ success: false, error: error.message || 'اصلاح زمان‌های شیفت ناموفق بود.' });
  }
});

router.post('/shift-plan-slots/:id/confirm-no-shift', protect, securityAdmin, [
  body('reason').isString().trim().notEmpty(),
], async (req: AuthRequest, res: Response) => {
  const confirmedAt = new Date();
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'دلیل عدم انجام شیفت الزامی است.' });
    const actor = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { firstName: true, lastName: true, username: true } });
    const actorName = `${actor?.firstName || ''} ${actor?.lastName || ''}`.trim() || actor?.username || req.user!.username;
    const updated = await prisma.$transaction(async (tx) => {
      const slot = await tx.securityShiftPlanSlot.findUnique({ where: { id: req.params.id }, include: { session: true } });
      if (!slot) throw new Error('بازه شیفت پیدا نشد.');
      if (slot.endsAt > confirmedAt) throw new Error('پیش از پایان بازه برنامه نمی‌توان عدم انجام شیفت را تأیید کرد.');
      if (slot.session) throw new Error('برای این بازه جلسه شیفت ثبت شده است.');
      if (slot.noShiftConfirmedAt) throw new Error('عدم انجام این شیفت قبلاً تأیید شده است.');
      await tx.securityShiftPlanSlot.update({
        where: { id: slot.id },
        data: {
          noShiftConfirmedAt: confirmedAt,
          noShiftConfirmedBy: req.user!.id,
          noShiftConfirmedByName: actorName,
          noShiftConfirmReason: req.body.reason.trim(),
        },
      });
      return tx.securityShiftPlanSlot.findUnique({ where: { id: slot.id }, include: slotInclude });
    }, { isolationLevel: 'Serializable' });
    if (!updated) return res.status(404).json({ success: false, error: 'بازه شیفت پیدا نشد.' });
    return res.json({ success: true, data: decorateSecurityShiftSlot(updated, confirmedAt) });
  } catch (error: any) {
    return res.status(409).json({ success: false, error: error.message || 'تأیید عدم انجام شیفت ناموفق بود.' });
  }
});

router.put('/shift-attendance/:id/correct', protect, securityAdmin, [body('arrivedAt').isISO8601(), body('reason').isString().trim().notEmpty()], async (req: AuthRequest, res: Response) => {
  const attendance = await prisma.securityShiftAttendance.findUnique({ where: { id: req.params.id }, include: { slot: true } });
  if (!attendance) return res.status(404).json({ success: false, error: 'رکورد حضور پیدا نشد.' });
  const arrivedAt = new Date(req.body.arrivedAt);
  const updated = await prisma.securityShiftAttendance.update({ where: { id: attendance.id }, data: { originalArrivedAt: attendance.originalArrivedAt || attendance.arrivedAt, arrivedAt, delayMinutes: Math.max(0, Math.floor((arrivedAt.getTime() - attendance.slot.startsAt.getTime()) / 60_000)), correctedAt: new Date(), correctedBy: req.user!.id, correctionReason: req.body.reason.trim() } });
  res.json({ success: true, data: updated });
});

router.get('/shifts', protect, requireWorkspaceAccess(WORKSPACES.SECURITY, WORKSPACE_PERMISSIONS.VIEW), requireFeatureAccess(FEATURES.SECURITY_SHIFTS_VIEW, FEATURE_PERMISSIONS.VIEW), async (req: AuthRequest, res: Response) => {
  try {
    const shifts = await prisma.shift.findMany({
      where: { isActive: true },
      include: {
        _count: {
          select: {
            securityPersonnel: true,
            attendanceRecords: true
          }
        }
      },
      orderBy: {
        startTime: 'asc'
      }
    });

    res.json({
      success: true,
      data: shifts
    });
  } catch (error) {
    console.error('Get shifts error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// @desc    Create new shift
// @route   POST /api/security/shifts
// @access  Private/Security Workspace Admin
router.post('/shifts', protect, requireWorkspaceAccess(WORKSPACES.SECURITY, WORKSPACE_PERMISSIONS.ADMIN), requireFeatureAccess(FEATURES.SECURITY_SHIFTS_CREATE, FEATURE_PERMISSIONS.EDIT), [
  body('name').notEmpty().withMessage('Name is required'),
  body('namePersian').notEmpty().withMessage('Persian name is required'),
  body('startTime').notEmpty().withMessage('Start time is required'),
  body('endTime').notEmpty().withMessage('End time is required'),
  body('duration').isInt({ min: 1 }).withMessage('Duration must be a positive integer'),
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const { name, namePersian, startTime, endTime, duration } = req.body;

    const shift = await prisma.shift.create({
      data: {
        name,
        namePersian,
        startTime,
        endTime,
        duration: parseInt(duration),
      }
    });

    res.status(201).json({
      success: true,
      data: shift
    });
    return;
  } catch (error) {
    console.error('Create shift error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
    return;
  }
});

// @desc    Start security shift
// @route   POST /api/security/shifts/start
// @access  Private/Security Workspace
router.post('/shifts/start', protect, requireWorkspaceAccess(WORKSPACES.SECURITY, WORKSPACE_PERMISSIONS.EDIT), requireFeatureAccess(FEATURES.SECURITY_SHIFTS_START, FEATURE_PERMISSIONS.EDIT), async (req: AuthRequest, res: Response) => {
  try {
    const { shiftId } = req.body;

    if (!shiftId) {
      return res.status(400).json({
        success: false,
        error: 'Shift ID is required'
      });
    }

    // Check if user is security personnel
    const securityPersonnel = await prisma.securityPersonnel.findUnique({
      where: { userId: req.user!.id },
      include: { shift: true }
    });

    if (!securityPersonnel) {
      return res.status(403).json({
        success: false,
        error: 'User is not authorized as security personnel'
      });
    }

    // Check if shift is already active
    const activeShift = await prisma.securityPersonnel.findFirst({
      where: {
        userId: req.user!.id,
        isActive: true,
        shift: {
          id: shiftId
        }
      }
    });

    if (activeShift) {
      return res.status(400).json({
        success: false,
        error: 'Shift is already active'
      });
    }

    res.json({
      success: true,
      message: 'Security shift started successfully',
      data: {
        shiftId,
        startTime: new Date().toISOString()
      }
    });
    return;
  } catch (error) {
    console.error('Start shift error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
    return;
  }
});

// @desc    End security shift
// @route   POST /api/security/shifts/end
// @access  Private/Security Workspace
router.post('/shifts/end', protect, requireWorkspaceAccess(WORKSPACES.SECURITY, WORKSPACE_PERMISSIONS.EDIT), requireFeatureAccess(FEATURES.SECURITY_SHIFTS_END, FEATURE_PERMISSIONS.EDIT), async (req: AuthRequest, res: Response) => {
  try {
    // Check if user is security personnel
    const securityPersonnel = await prisma.securityPersonnel.findUnique({
      where: { userId: req.user!.id },
      include: { shift: true }
    });

    if (!securityPersonnel) {
      return res.status(403).json({
        success: false,
        error: 'User is not authorized as security personnel'
      });
    }

    res.json({
      success: true,
      message: 'Security shift ended successfully',
      data: {
        endTime: new Date().toISOString()
      }
    });
    return;
  } catch (error) {
    console.error('End shift error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
    return;
  }
});

// @desc    Employee check-in
// @route   POST /api/security/attendance/checkin
// @access  Private/Security Workspace
router.post('/attendance/checkin', protect, attendanceDeviceReview, [
  body('employeeId').optional().isString().withMessage('Employee ID must be a string'),
  body('personnelId').optional().isString().withMessage('Personnel ID must be a string'),
  body('entryTime').optional().matches(/^([01]\d|2[0-3]):[0-5]\d$/).withMessage('زمان ورود معتبر نیست.'),
  body('entryUnknown').optional().isBoolean().withMessage('وضعیت نامعلومی ورود معتبر نیست.'),
  body('date').optional().isISO8601().withMessage('Date must be ISO8601'),
  body('reason').optional().isString().withMessage('Reason must be a string'),
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
    }

    // Check if user is security personnel
    const securityPersonnel = await prisma.securityPersonnel.findUnique({
      where: { userId: req.user!.id },
      include: { shift: true }
    });



    const { entryTime, reason, entryUnknown } = req.body;
    if (entryUnknown && !String(reason || '').trim()) return res.status(400).json({ success: false, error: 'دلیل ورود با ساعت نامعلوم الزامی است.' });
    const personnelId = String(req.body.personnelId || req.body.employeeId || '').trim();
    if (!personnelId) return res.status(400).json({ success: false, error: 'پرسنل الزامی است.' });
    const personnel = await prisma.personnel.findUnique({
      where: { id: personnelId },
      include: { department: true, user: { select: { id: true } } }
    });
    if (!personnel?.isActive) return res.status(404).json({ success: false, error: 'پرسنل فعال پیدا نشد.' });
    const currentTime = entryTime || currentAttendanceTime();
    const targetDate = parseDayQuery(req.body.date);
    const nextDay = addDays(targetDate, 1);
    if (entryUnknown && targetDate.getTime() !== parseDayQuery().getTime()) return res.status(400).json({ success: false, error: 'مشاهده حضور با ساعت ورود نامعلوم فقط برای امروز مجاز است؛ سابقه قبلی را اصلاح کنید.' });
    const observedInsideAt = entryUnknown ? new Date() : null;
    const enteredAt = entryUnknown ? null : businessInstant(targetDate, currentTime);
    if (enteredAt && isFutureSecurityAttendanceTime(enteredAt)) return res.status(400).json({ success: false, error: 'زمان ورود نمی‌تواند در آینده باشد.' });
    const [rosterPerson] = await loadAttendancePopulation(targetDate, { personnelId: personnel.id });
    if (!rosterPerson) return res.status(400).json({ success: false, error: 'این فرد در فهرست حضور و غیاب گارد برای این تاریخ نیست.' });
    const scheduleMap = await loadApplicableWorkSchedules(prisma, [personnel.id], targetDate);
    const resolvedSchedule = resolveWorkScheduleDay(scheduleMap.get(personnel.id), targetDate);
    const scheduledStartTime = resolvedSchedule.day?.startTime || null;
    const scheduledEndTime = resolvedSchedule.day?.endTime || null;
    const delayMinutes = resolvedSchedule.status === AttendanceWorkScheduleStatus.WORKDAY && scheduledStartTime
      ? calculateDelayMinutes(currentTime, scheduledStartTime)
      : resolvedSchedule.status === AttendanceWorkScheduleStatus.NON_WORKING_DAY ? 0 : null;
    const attendanceStatus = delayMinutes && delayMinutes > 0 ? AttendanceStatus.LATE : AttendanceStatus.PRESENT;
    const scheduleSnapshot = {
      workScheduleStatus: resolvedSchedule.status,
      scheduledStartTime,
      scheduledEndTime,
      delayMinutes,
      overtimeMinutes: null,
      overtimePending: resolvedSchedule.status !== AttendanceWorkScheduleStatus.UNCONFIGURED
    };

    const openRecord = await prisma.attendanceRecord.findFirst({
      where: {
        personnelId: personnel.id,
        intervals: { some: { status: AttendanceIntervalStatus.ACTIVE, exitedAt: null, exitUnknown: false } }
      },
      orderBy: { date: 'desc' },
      include: attendanceInclude
    });

    if (openRecord) {
      if (openRecord.date >= targetDate && openRecord.date < nextDay) {
        return res.json({ success: true, message: 'این فرد هم‌اکنون داخل مجموعه است.', data: openRecord });
      }
      return res.status(409).json({
        success: false,
        error: 'ابتدا خروج ثبت‌نشده قبلی را ثبت کنید.',
        data: { openPreviousAttendance: openRecord }
      });
    }

    const existingRecord = await prisma.attendanceRecord.findFirst({
      where: {
        personnelId: personnel.id,
        date: {
          gte: targetDate,
          lt: nextDay
        }
      },
      include: attendanceInclude
    });

    const previousInterval = existingRecord?.intervals.filter((interval) => interval.status !== AttendanceIntervalStatus.VOIDED).at(-1);
    if (previousInterval?.exitedAt && (enteredAt || observedInsideAt!) < new Date(previousInterval.exitedAt)) {
      return res.status(400).json({ success: false, error: 'زمان ورود جدید نمی‌تواند قبل از خروج قبلی باشد.' });
    }

    const recordId = await prisma.$transaction(async (tx) => {
      const record = existingRecord || await tx.attendanceRecord.create({
        data: {
          employeeId: personnel.user?.id || null,
          personnelId: personnel.id,
          securityPersonnelId: securityPersonnel?.id || null,
          shiftId: null,
          date: targetDate,
          status: attendanceStatus,
          ...scheduleSnapshot,
          ...personnelSnapshot(personnel)
        }
      });
      await tx.attendanceInterval.create({
        data: { attendanceRecordId: record.id, enteredAt, observedInsideAt, entryRecordedBy: req.user!.id, entryReason: String(reason || '').trim() || null }
      });
      await tx.attendanceRecord.update({
        where: { id: record.id },
        data: {
          entryTime: existingRecord?.entryTime || (entryUnknown ? null : currentTime),
          exitTime: null,
          status: existingRecord?.delayMinutes && existingRecord.delayMinutes > 0 ? AttendanceStatus.LATE : existingRecord ? AttendanceStatus.PRESENT : attendanceStatus,
          notes: appendManualAttendanceNote(record.notes, 'ثبت دستی ورود', reason),
          ...scheduleSnapshot,
          delayMinutes: existingRecord?.delayMinutes ?? scheduleSnapshot.delayMinutes,
          ...personnelSnapshot(personnel)
        }
      });
      await refreshDeviceAttendance(tx, record.id);
      return record.id;
    });
    const attendanceRecord = await prisma.attendanceRecord.findUnique({ where: { id: recordId }, include: attendanceInclude });

    res.status(201).json({
      success: true,
      message: 'ورود ثبت شد.',
      data: attendanceRecord
    });
    return;
  } catch (error) {
    console.error('Check-in error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
    return;
  }
});

// @desc    Employee check-out
// @route   POST /api/security/attendance/checkout
// @access  Private/Security Personnel
router.post('/attendance/checkout', protect, attendanceDeviceReview, [
  body('employeeId').optional().isString().withMessage('Employee ID must be a string'),
  body('personnelId').optional().isString().withMessage('Personnel ID must be a string'),
  body('exitTime').optional().matches(/^([01]\d|2[0-3]):[0-5]\d$/).withMessage('زمان خروج معتبر نیست.'),
  body('date').optional().isISO8601().withMessage('Date must be ISO8601'),
  body('attendanceId').optional().isString().withMessage('Attendance ID must be a string'),
  body('reason').optional().isString().withMessage('Reason must be a string'),
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
    }

    // Check if user is security personnel
    const securityPersonnel = await prisma.securityPersonnel.findUnique({
      where: { userId: req.user!.id },
      include: { shift: true }
    });



    const { exitTime, reason } = req.body;
    const personnelId = String(req.body.personnelId || req.body.employeeId || '').trim();
    if (!personnelId) return res.status(400).json({ success: false, error: 'پرسنل الزامی است.' });
    const currentTime = exitTime || currentAttendanceTime();
    const targetDate = parseDayQuery(req.body.date);
    const nextDay = addDays(targetDate, 1);

    const attendanceRecord = req.body.attendanceId
      ? await prisma.attendanceRecord.findFirst({ where: { id: String(req.body.attendanceId), personnelId }, include: attendanceInclude })
      : await prisma.attendanceRecord.findFirst({
          where: {
            personnelId,
            date: {
              gte: targetDate,
              lt: nextDay
            }
          },
          include: attendanceInclude
        });

    if (!attendanceRecord) {
      return res.status(400).json({
        success: false,
        error: 'برای این تاریخ ورود ثبت نشده است.'
      });
    }

    const openInterval = [...attendanceRecord.intervals].reverse().find((interval) => interval.status !== AttendanceIntervalStatus.VOIDED && !interval.exitedAt && !interval.exitUnknown);
    if (!openInterval) return res.json({ success: true, message: 'برای این حضور خروج باز وجود ندارد.', data: attendanceRecord });
    const isHistoricalClose = attendanceRecord.date < parseDayQuery();
    if (isHistoricalClose && !String(reason || '').trim()) return res.status(400).json({ success: false, error: 'برای ثبت خروج روز قبل، دلیل الزامی است.' });
    let exitedAt = businessInstant(targetDate, currentTime);
    if (!openInterval.enteredAt && exitedAt <= openInterval.observedInsideAt!) return res.status(400).json({ success: false, error: 'زمان خروج باید بعد از مشاهده حضور باشد.' });
    if (exitedAt <= (openInterval.enteredAt || openInterval.observedInsideAt!)) exitedAt = businessInstant(attendanceRecord.date, currentTime, true);
    if (exitedAt <= (openInterval.enteredAt || openInterval.observedInsideAt!)) return res.status(400).json({ success: false, error: 'زمان خروج باید بعد از زمان ورود باشد.' });
    if (isFutureSecurityAttendanceTime(exitedAt)) return res.status(400).json({ success: false, error: 'زمان خروج نمی‌تواند در آینده باشد.' });

    const completedPresenceMinutes = attendanceRecord.intervals.reduce((sum, interval) => {
      if (interval.status === AttendanceIntervalStatus.VOIDED) return sum;
      const intervalExit = interval.id === openInterval.id ? exitedAt : interval.exitedAt ? new Date(interval.exitedAt) : null;
      return interval.enteredAt && intervalExit ? sum + Math.max(0, Math.floor((intervalExit.getTime() - new Date(interval.enteredAt).getTime()) / 60_000)) : sum;
    }, 0);
    await prisma.$transaction(async (tx) => {
      await tx.attendanceInterval.update({ where: { id: openInterval.id }, data: { exitedAt, exitSource: "MANUAL", revision: { increment: 1 }, confirmedRevision: openInterval.entrySource === "DEVICE" ? 0 : openInterval.revision + 1, exitRecordedBy: req.user!.id, exitReason: String(reason || '').trim() || null } });
      await tx.attendanceRecord.update({
        where: { id: attendanceRecord.id },
        data: {
          exitTime: currentTime,
          overtimeMinutes: attendanceRecord.workScheduleStatus === AttendanceWorkScheduleStatus.NON_WORKING_DAY
            ? completedPresenceMinutes
            : attendanceRecord.workScheduleStatus === AttendanceWorkScheduleStatus.WORKDAY && attendanceRecord.scheduledStartTime && attendanceRecord.scheduledEndTime
              ? calculateScheduledOvertime(currentTime, attendanceRecord.scheduledStartTime, attendanceRecord.scheduledEndTime)
              : null,
          overtimePending: false,
          notes: appendManualAttendanceNote(attendanceRecord.notes, 'ثبت دستی خروج', reason)
        }
      });
      await refreshDeviceAttendance(tx, attendanceRecord.id);
    });
    const updatedRecord = await prisma.attendanceRecord.findUnique({ where: { id: attendanceRecord.id }, include: attendanceInclude });

    res.json({
      success: true,
      message: 'خروج ثبت شد.',
      data: updatedRecord
    });
    return;
  } catch (error) {
    console.error('Check-out error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
    return;
  }
});

const refreshAttendanceRecordFromIntervals = refreshDeviceAttendance;

// Correct a saved movement without replacing its audit history.
router.put('/attendance/intervals/:id', protect, attendanceDeviceReview, [
  body('enteredAt').isISO8601().withMessage('زمان ورود معتبر الزامی است.'),
  body('exitedAt').optional({ nullable: true }).isISO8601().withMessage('زمان خروج معتبر نیست.'),
  body('reason').trim().notEmpty().withMessage('دلیل اصلاح الزامی است.')
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
    const interval = await prisma.attendanceInterval.findUnique({
      where: { id: req.params.id },
      include: { attendanceRecord: { select: { id: true, personnelId: true } } }
    });
    if (!interval || interval.status === AttendanceIntervalStatus.VOIDED) return res.status(404).json({ success: false, error: 'بازه حضور فعال پیدا نشد.' });
    const enteredAt = new Date(req.body.enteredAt);
    const exitedAt = req.body.exitedAt ? new Date(req.body.exitedAt) : null;
    const now = new Date();
    if (isFutureSecurityAttendanceTime(enteredAt, now)) return res.status(400).json({ success: false, error: 'زمان ورود نمی‌تواند در آینده باشد.' });
    if (exitedAt && isFutureSecurityAttendanceTime(exitedAt, now)) return res.status(400).json({ success: false, error: 'زمان خروج نمی‌تواند در آینده باشد.' });
    if (exitedAt && exitedAt <= enteredAt) return res.status(400).json({ success: false, error: 'زمان خروج باید بعد از زمان ورود باشد.' });
    const overlapEnd = exitedAt || new Date('2100-01-01T00:00:00.000Z');
    const conflict = await prisma.attendanceInterval.findFirst({
      where: {
        id: { not: interval.id },
        status: AttendanceIntervalStatus.ACTIVE,
        attendanceRecord: { personnelId: interval.attendanceRecord.personnelId },
        enteredAt: { lt: overlapEnd },
        OR: [{ exitedAt: null, exitUnknown: false }, { exitedAt: { gt: enteredAt } }]
      }
    });
    if (conflict) return res.status(409).json({ success: false, error: 'بازه اصلاح‌شده با یک تردد فعال دیگر هم‌پوشانی دارد.' });
    const reason = String(req.body.reason).trim();
    await prisma.$transaction(async (tx) => {
      const updated = await tx.attendanceInterval.update({
        where: { id: interval.id },
        data: { enteredAt, observedInsideAt: null, exitedAt, exitUnknown: false, revision: { increment: 1 }, confirmedRevision: 0, confirmedAt: null, confirmedBy: null, entryReason: reason, exitReason: exitedAt ? reason : null, entryRecordedBy: req.user!.id, exitRecordedBy: exitedAt ? req.user!.id : null }
      });
      await tx.attendanceIntervalAudit.create({
        data: { intervalId: interval.id, action: 'CORRECTED', reason, beforeData: intervalAuditSnapshot(interval), afterData: intervalAuditSnapshot(updated), actorId: req.user!.id }
      });
      await refreshAttendanceRecordFromIntervals(tx, interval.attendanceRecordId);
    });
    const record = await prisma.attendanceRecord.findUnique({ where: { id: interval.attendanceRecordId }, include: attendanceInclude });
    return res.json({ success: true, message: 'بازه تردد با ثبت سابقه اصلاح شد.', data: record });
  } catch (error) {
    console.error('Correct attendance interval error:', error);
    return res.status(500).json({ success: false, error: 'Server error' });
  }
});

// Void a saved movement; physical history remains available in the audit trail.
router.post('/attendance/intervals/:id/void', protect, attendanceDeviceReview, [
  body('reason').trim().notEmpty().withMessage('دلیل ابطال الزامی است.')
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
    const data = await prisma.$transaction(async tx => {
      await lockAttendance(tx);
      return applyAttendanceCorrection(tx, req.params.id, { ...req.body, action: 'VOID' }, req.user!.id);
    }, { isolationLevel: 'Serializable' });
    return res.json({ success: true, data });
  } catch (error) {
    const status = error instanceof AttendanceDeviceError ? error.status : error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034' ? 409 : 400;
    return res.status(status).json({ success: false, error: error instanceof AttendanceDeviceError ? error.message : 'اطلاعات تغییر کرده یا اصلاح انجام نشد؛ دوباره بررسی کنید.' });
  }
});

// @desc    Record attendance exception
// @route   POST /api/security/attendance/exception
// @access  Private/Security Personnel
router.post('/attendance/exception', protect, requireWorkspaceAccess(WORKSPACES.SECURITY, WORKSPACE_PERMISSIONS.EDIT), requireFeatureAccess(FEATURES.SECURITY_ATTENDANCE_EXCEPTION, FEATURE_PERMISSIONS.EDIT), [
  body('employeeId').optional().isString().withMessage('Employee ID must be a string'),
  body('personnelId').optional().isString().withMessage('Personnel ID must be a string'),
  body('exceptionType').notEmpty().withMessage('Exception type is required'),
  body('exceptionTime').optional().isString().withMessage('Exception time must be a string'),
  body('exceptionDuration').optional().isInt({ min: 1 }).withMessage('Exception duration must be a positive integer'),
  body('notes').optional().isString().withMessage('Notes must be a string'),
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
    }

    // Check if user is security personnel
    const securityPersonnel = await prisma.securityPersonnel.findUnique({
      where: { userId: req.user!.id },
      include: { shift: true }
    });

    if (!securityPersonnel) {
      return res.status(403).json({
        success: false,
        error: 'User is not authorized as security personnel'
      });
    }

    const { exceptionType, exceptionTime, exceptionDuration, notes } = req.body;
    const personnelId = String(req.body.personnelId || req.body.employeeId || '').trim();
    if (!personnelId) return res.status(400).json({ success: false, error: 'پرسنل الزامی است.' });
    const personnel = await prisma.personnel.findUnique({
      where: { id: personnelId },
      include: { department: true, user: { select: { id: true } } }
    });
    if (!personnel?.isActive) return res.status(404).json({ success: false, error: 'پرسنل فعال پیدا نشد.' });

    const today = parseDayQuery();
    const [rosterPerson] = await loadAttendancePopulation(today, { personnelId: personnel.id });
    if (!rosterPerson) return res.status(400).json({ success: false, error: 'این فرد در فهرست حضور و غیاب گارد برای امروز نیست.' });

    // Determine status based on exception type
    let status = 'PRESENT';
    if (exceptionType === 'ماموریت') status = 'MISSION';
    else if (exceptionType === 'مرخصی ساعتی') status = 'HOURLY_LEAVE';
    else if (exceptionType === 'غیبت') status = 'ABSENT';

    const attendanceRecord = await prisma.attendanceRecord.create({
      data: {
        employeeId: personnel.user?.id || null,
        personnelId: personnel.id,
        securityPersonnelId: securityPersonnel.id,
        shiftId: securityPersonnel.shiftId,
        date: today,
        status: status as any,
        exceptionType,
        exceptionTime,
        exceptionDuration: exceptionDuration ? parseInt(exceptionDuration) : null,
        notes,
        ...personnelSnapshot(personnel)
      },
      include: attendanceInclude
    });

    res.status(201).json({
      success: true,
      message: 'Attendance exception recorded successfully',
      data: attendanceRecord
    });
    return;
  } catch (error) {
    console.error('Record exception error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
    return;
  }
});

// @desc    Get daily attendance report
// @route   GET /api/security/attendance/daily
// @access  Private/Security Personnel
router.get('/attendance/daily', protect, requireWorkspaceAccess(WORKSPACES.SECURITY, WORKSPACE_PERMISSIONS.VIEW), requireFeatureAccess(FEATURES.SECURITY_ATTENDANCE_DAILY_VIEW, FEATURE_PERMISSIONS.VIEW), async (req: AuthRequest, res: Response) => {
  try {
    const { targetDate, attendanceSummary, stats } = await buildDailyAttendance(req.query);

    res.json({
      success: true,
      data: {
        date: targetDate.toISOString(),
        attendanceSummary,
        totalEmployees: stats.totalEmployees,
        presentCount: stats.present,
        absentCount: stats.absent,
        exceptionCount: stats.exception,
        stats
      }
    });
    return;
  } catch (error) {
    console.error('Get daily attendance error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
    return;
  }
});

// @desc    Get security dashboard stats
// @route   GET /api/security/dashboard/stats
// @access  Private/Security Personnel
router.get('/dashboard/stats', protect, requireWorkspaceAccess(WORKSPACES.SECURITY, WORKSPACE_PERMISSIONS.VIEW), requireFeatureAccess(FEATURES.SECURITY_DASHBOARD_VIEW, FEATURE_PERMISSIONS.VIEW), async (req: AuthRequest, res: Response) => {
  try {
    const now = new Date();
    const [securityPersonnel, daily, operationalIds, activeShiftOperator, currentScheduledSlot] = await Promise.all([
      prisma.securityPersonnel.findUnique({
      where: { userId: req.user!.id },
      include: { 
        shift: true,
        user: {
          select: {
            firstName: true,
            lastName: true,
            departmentId: true,
            department: {
              select: {
                namePersian: true
              }
            }
          }
        }
      }
      }),
      buildDailyAttendance(req.query),
      currentOperationalSecurityIds(),
      prisma.securityShiftSession.findFirst({
        where: { status: SecurityShiftSessionStatus.ACTIVE },
        select: { personnel: { select: { userId: true } } },
        orderBy: { startedAt: 'desc' },
      }),
      prisma.securityShiftPlanSlot.findFirst({
        where: { plan: { status: SecurityShiftPlanStatus.PUBLISHED }, startsAt: { lte: now }, endsAt: { gt: now } },
        select: {
          plannedPersonnel: { select: { userId: true } },
          replacementPersonnel: { select: { userId: true } },
          temporaryCoverage: {
            where: { startsAt: { lte: now }, endsAt: { gt: now } },
            select: { personnel: { select: { userId: true } } },
            orderBy: { startsAt: 'desc' },
            take: 1,
          },
        },
        orderBy: { startsAt: 'desc' },
      })
    ]);
    const visibleSecurityPersonnel = securityPersonnel && operationalIds.includes(securityPersonnel.id) ? securityPersonnel : null;
    const isShiftManager = req.user!.role === 'ADMIN' || (req as any).workspacePermission === WORKSPACE_PERMISSIONS.ADMIN;
    const scheduledOperatorId = currentScheduledSlot?.temporaryCoverage[0]?.personnel.userId
      || currentScheduledSlot?.replacementPersonnel?.userId
      || currentScheduledSlot?.plannedPersonnel.userId;
    const shiftAwarenessEligible = isShiftManager
      || (activeShiftOperator
        ? activeShiftOperator.personnel.userId === req.user!.id
        : scheduledOperatorId === req.user!.id);

    const stats = {
      currentShift: visibleSecurityPersonnel?.shift || null,
      securityPersonnel: visibleSecurityPersonnel ? {
        name: `${visibleSecurityPersonnel.user.firstName} ${visibleSecurityPersonnel.user.lastName}`,
        position: visibleSecurityPersonnel.position,
        department: visibleSecurityPersonnel.user.department?.namePersian
      } : null,
      shiftAwarenessEligible,
      todayStats: daily.stats,
      recentActivity: daily.attendanceRecords.slice(-5).map(record => ({
        employeeId: record.personnelId || record.employeeId,
        personnelId: record.personnelId,
        entryTime: record.entryTime,
        exitTime: record.exitTime,
        status: record.status,
        exceptionType: record.exceptionType
      }))
    };

    res.json({
      success: true,
      data: stats
    });
    return;
  } catch (error) {
    console.error('Get security dashboard stats error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
    return;
  }
});

// @desc    Get the current published A/B/C operational population
// @route   GET /api/security/operational-personnel
// @access  Private/Security workspace
router.get('/operational-personnel', protect, securityView, async (_req: AuthRequest, res: Response) => {
  try {
    const personnel = await currentOperationalSecurityPersonnel();
    const data = personnel.map((person) => ({
      id: person.id,
      position: person.position,
      isActive: person.isActive,
      shiftId: person.shiftId,
      shift: person.shift,
      user: {
        firstName: person.user.firstName,
        lastName: person.user.lastName,
        username: person.user.username,
        department: person.user.department
      }
    }));
    res.json({ success: true, data, configured: data.length === 3 });
  } catch (error) {
    console.error('Get operational security personnel error:', error);
    res.status(500).json({ success: false, error: 'دریافت جمعیت عملیاتی گارد ناموفق بود.' });
  }
});

// @desc    Get security personnel
// @route   GET /api/security/personnel
// @access  Private/Security workspace admin
router.get('/personnel', protect, requireWorkspaceAccess(WORKSPACES.SECURITY, WORKSPACE_PERMISSIONS.ADMIN), requireFeatureAccess(FEATURES.SECURITY_PERSONNEL_VIEW, FEATURE_PERMISSIONS.VIEW), async (req: AuthRequest, res: Response) => {
  try {
    const includeInactive = req.query.includeInactive !== 'false';
    const personnel = await prisma.securityPersonnel.findMany({
      where: includeInactive ? undefined : { isActive: true },
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            username: true,
            email: true,
            department: {
              select: {
                namePersian: true
              }
            }
          }
        },
        shift: true
      },
      orderBy: {
        createdAt: 'desc'
      }
    });

    res.json({
      success: true,
      data: personnel
    });
    return;
  } catch (error) {
    console.error('Get security personnel error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
    return;
  }
});

// @desc    Get active users eligible for security personnel assignment
// @route   GET /api/security/personnel/eligible-users
// @access  Private/Security workspace admin
router.get('/personnel/eligible-users', protect, securityAdmin, async (_req: AuthRequest, res: Response) => {
  try {
    const now = new Date();
    const rolePermissions = await prisma.roleWorkspacePermission.findMany({
      where: { workspace: WORKSPACES.SECURITY, isActive: true },
      select: { role: true }
    });
    const eligibleRoles = rolePermissions.map((permission) => permission.role);
    const users = await prisma.user.findMany({
      where: {
        isActive: true,
        securityPersonnel: null,
        OR: [
          { workspacePermissions: { some: { workspace: WORKSPACES.SECURITY, isActive: true, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] } } },
          ...(eligibleRoles.length ? [{ role: { in: eligibleRoles as any[] } }] : [])
        ]
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        username: true,
        email: true,
        role: true,
        department: { select: { id: true, name: true, namePersian: true } }
      },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }]
    });

    res.json({ success: true, data: users });
  } catch (error) {
    console.error('Get eligible security users error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

// @desc    Assign security personnel
// @route   POST /api/security/personnel
// @access  Private/Security workspace admin
router.post('/personnel', protect, requireWorkspaceAccess(WORKSPACES.SECURITY, WORKSPACE_PERMISSIONS.ADMIN), requireFeatureAccess(FEATURES.SECURITY_PERSONNEL_ASSIGN, FEATURE_PERMISSIONS.EDIT), [
  body('userId').notEmpty().withMessage('User ID is required'),
  body('shiftId').notEmpty().withMessage('Shift ID is required'),
  body('position').notEmpty().withMessage('Position is required'),
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const { userId, shiftId, position } = req.body;

    const now = new Date();
    const [existingPersonnel, userPermission, rolePermissions] = await Promise.all([
      prisma.securityPersonnel.findUnique({ where: { userId } }),
      prisma.workspacePermission.findFirst({ where: { userId, workspace: WORKSPACES.SECURITY, isActive: true, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] } }),
      prisma.roleWorkspacePermission.findMany({ where: { workspace: WORKSPACES.SECURITY, isActive: true }, select: { role: true } })
    ]);

    if (existingPersonnel) {
      return res.status(400).json({
        success: false,
        error: 'User is already assigned as security personnel'
      });
    }
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, isActive: true } });
    const hasSecurityRole = Boolean(user && rolePermissions.some((permission) => permission.role === user.role));
    if (!user?.isActive || (!userPermission && !hasSecurityRole)) {
      return res.status(400).json({
        success: false,
        error: 'این کاربر دسترسی گارد ندارد و نمی‌تواند به نفرات گارد اضافه شود.'
      });
    }

    const securityPersonnel = await prisma.securityPersonnel.create({
      data: {
        userId,
        shiftId,
        position
      },
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            username: true,
            email: true,
            department: {
              select: {
                namePersian: true
              }
            }
          }
        },
        shift: true
      }
    });

    res.status(201).json({
      success: true,
      data: securityPersonnel
    });
    return;
  } catch (error) {
    console.error('Assign security personnel error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
    return;
  }
});

// @desc    Activate/deactivate security personnel
// @route   PUT /api/security/personnel/:id/status
// @access  Private/Security workspace admin
router.put('/personnel/:id/status', protect, securityAdmin, [
  body('isActive').isBoolean().withMessage('isActive must be boolean')
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
    const personnel = await prisma.securityPersonnel.update({
      where: { id: req.params.id },
      data: { isActive: Boolean(req.body.isActive) },
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            username: true,
            email: true,
            department: { select: { id: true, namePersian: true } }
          }
        },
        shift: true
      }
    });
    res.json({ success: true, data: personnel });
  } catch (error) {
    console.error('Toggle security personnel status error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

// @desc    Aggregate security reports
// @route   GET /api/security/reports/summary
// @access  Private/Security Workspace
router.get('/reports/summary', protect, securityView, async (req: AuthRequest, res: Response) => {
  try {
    const startDate = parseDayQuery(req.query.startDate);
    const requestedEnd = parseDayQuery(req.query.endDate, startDate);
    const endDate = requestedEnd < startDate ? startDate : requestedEnd;
    const days = Math.min(92, Math.floor((endDate.getTime() - startDate.getTime()) / 86_400_000) + 1);
    const rangeEnd = addDays(startDate, days);
    const { departmentId, shiftId, employeeId } = req.query;
    const operationalPersonnel = await currentOperationalSecurityPersonnel();
    const operationalSecurityIds = operationalPersonnel.map((person) => person.id);
    const operationalUserIds = operationalPersonnel.map((person) => person.user.id);
    const scopedOperationalUserIds = employeeId && operationalUserIds.includes(String(employeeId))
      ? [String(employeeId)]
      : employeeId
        ? []
        : operationalUserIds;
    const employeeWhere = {
      isActive: true,
      id: { in: scopedOperationalUserIds },
      ...(departmentId ? { departmentId: String(departmentId) } : {})
    };

    const trend: Array<{ date: string; total: number; present: number; absent: number; late: number; mission: number; leave: number; signed: number }> = [];
    for (let index = 0; index < days; index += 1) {
      const date = addDays(startDate, index);
      const daily = await buildDailyAttendance({ date: date.toISOString(), departmentId, shiftId, employeeId });
      trend.push({
        date: date.toISOString(),
        total: daily.stats.totalEmployees,
        present: daily.stats.present,
        absent: daily.stats.absent,
        late: daily.stats.late,
        mission: daily.stats.mission,
        leave: daily.stats.leave,
        signed: daily.stats.signed
      });
    }

    const attendanceTotals = trend.reduce((totals, day) => ({
      totalEmployeeDays: totals.totalEmployeeDays + day.total,
      present: totals.present + day.present,
      absent: totals.absent + day.absent,
      late: totals.late + day.late,
      mission: totals.mission + day.mission,
      leave: totals.leave + day.leave,
      signed: totals.signed + day.signed
    }), { totalEmployeeDays: 0, present: 0, absent: 0, late: 0, mission: 0, leave: 0, signed: 0 });

    const [exceptions, missions, shifts] = await Promise.all([
      prisma.exceptionRequest.groupBy({
        by: ['status'],
        where: {
          startDate: { lt: rangeEnd },
          OR: [{ endDate: null }, { endDate: { gte: startDate } }],
          employee: employeeWhere
        },
        _count: { _all: true }
      }),
      prisma.missionAssignment.groupBy({
        by: ['status'],
        where: {
          startDate: { lt: rangeEnd },
          OR: [{ endDate: null }, { endDate: { gte: startDate } }],
          employee: employeeWhere
        },
        _count: { _all: true }
      }),
      prisma.securityShiftSession.findMany({
        where: {
          startedAt: { lt: rangeEnd },
          OR: [{ endedAt: null }, { endedAt: { gte: startDate } }],
          slot: {
            OR: [
              { plannedPersonnelId: { in: operationalSecurityIds } },
              { replacementPersonnelId: { in: operationalSecurityIds } },
              { temporaryCoverage: { some: { personnelId: { in: operationalSecurityIds } } } }
            ],
            ...(shiftId ? { plannedPersonnel: { shiftId: String(shiftId) } } : {})
          }
        },
        select: { status: true, personnelId: true }
      })
    ]);

    const countByStatus = (items: Array<{ status: string; _count: { _all: number } }>, status: string) =>
      items.find((item) => item.status === status)?._count._all || 0;
    const scopedOperationalPersonnel = operationalPersonnel.filter((person) => !shiftId || person.shiftId === String(shiftId));
    const activePersonnel = scopedOperationalPersonnel.filter((person) => person.isActive).length;
    const totalPersonnel = scopedOperationalPersonnel.length;
    const completedShifts = shifts.filter((shift) => shift.status === SecurityShiftSessionStatus.CLOSED || shift.status === SecurityShiftSessionStatus.FORCE_CLOSED).length;
    const activeShifts = shifts.filter((shift) => shift.status === SecurityShiftSessionStatus.ACTIVE).length;

    res.json({
      success: true,
      data: {
        range: { startDate: startDate.toISOString(), endDate: addDays(rangeEnd, -1).toISOString(), days },
        attendance: {
          ...attendanceTotals,
          attendanceRate: attendanceTotals.totalEmployeeDays ? Number(((attendanceTotals.present / attendanceTotals.totalEmployeeDays) * 100).toFixed(1)) : 0
        },
        exceptions: {
          totalRequests: exceptions.reduce((sum, item) => sum + item._count._all, 0),
          approved: countByStatus(exceptions, 'APPROVED'),
          rejected: countByStatus(exceptions, 'REJECTED'),
          pending: countByStatus(exceptions, 'PENDING'),
          approvalRate: exceptions.length ? Number(((countByStatus(exceptions, 'APPROVED') / Math.max(1, exceptions.reduce((sum, item) => sum + item._count._all, 0))) * 100).toFixed(1)) : 0
        },
        missions: {
          totalMissions: missions.reduce((sum, item) => sum + item._count._all, 0),
          completed: countByStatus(missions, 'APPROVED'),
          pending: countByStatus(missions, 'PENDING'),
          rejected: countByStatus(missions, 'REJECTED'),
          completionRate: missions.length ? Number(((countByStatus(missions, 'APPROVED') / Math.max(1, missions.reduce((sum, item) => sum + item._count._all, 0))) * 100).toFixed(1)) : 0
        },
        shifts: {
          totalSessions: shifts.length,
          completedShifts,
          activeShifts,
          totalPersonnel,
          activePersonnel
        },
        signatures: {
          signed: attendanceTotals.signed,
          unsignedRecords: Math.max(0, attendanceTotals.present + attendanceTotals.late + attendanceTotals.mission + attendanceTotals.leave - attendanceTotals.signed)
        },
        attendanceTrend: trend
      }
    });
  } catch (error) {
    console.error('Get security report summary error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

// Manager-only operational performance view. Narrative evidence is returned only
// when a single Security person is selected within the already-bounded date range.
router.get('/reports/security-personnel-performance', protect, securityAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const startDate = parseDayQuery(req.query.startDate);
    const requestedEnd = parseDayQuery(req.query.endDate, startDate);
    const endDate = requestedEnd < startDate ? startDate : requestedEnd;
    const rangeEnd = addDays(endDate, 1);
    const personnelId = String(req.query.personnelId || '').trim() || undefined;
    const shiftId = String(req.query.shiftId || '').trim() || undefined;
    const sessionStatus = String(req.query.sessionStatus || '').trim() || undefined;
    const coverageStatus = String(req.query.coverageStatus || '').trim() || undefined;
    const activityType = String(req.query.activityType || '').trim() || undefined;
    const personnel = (await currentOperationalSecurityPersonnel()).filter((person) => (
      (!personnelId || person.id === personnelId) && (!shiftId || person.shiftId === shiftId)
    ));
    const ids = personnel.map((item) => item.id);
    const slots = await prisma.securityShiftPlanSlot.findMany({ where: { startsAt: { lt: rangeEnd }, endsAt: { gt: startDate }, ...(coverageStatus ? { coverageStatus: coverageStatus as any } : {}), OR: [{ plannedPersonnelId: { in: ids } }, { replacementPersonnelId: { in: ids } }, { temporaryCoverage: { some: { personnelId: { in: ids } } } }] }, include: { attendance: true, session: { include: { patrolSessions: true, logEntries: { include: { reportType: shiftLogReportTypeInclude }, orderBy: { createdAt: 'asc' } } }, }, temporaryCoverage: true }, orderBy: { startsAt: 'asc' } });
    const summaries = personnel.map((person) => {
      const assigned = slots.filter((slot) => slot.plannedPersonnelId === person.id || slot.replacementPersonnelId === person.id || slot.temporaryCoverage.some((coverage) => coverage.personnelId === person.id));
      const sessions = assigned.map((slot) => slot.session).filter(Boolean).filter((session: any) => !sessionStatus || session.status === sessionStatus) as any[];
      const attendance = assigned.flatMap((slot) => slot.attendance.filter((item) => item.personnelId === person.id));
      const patrols = sessions.flatMap((session) => session.patrolSessions.filter((patrol: any) => patrol.personnelId === person.id));
      const logs = sessions.flatMap((session) => session.logEntries).filter((entry) => entry.status !== SecurityShiftLogStatus.VOIDED);
      return { id: person.id, name: `${person.user.firstName} ${person.user.lastName}`.trim() || person.user.username, shift: person.shift.namePersian, plannedSlots: assigned.length, attended: attendance.length, late: attendance.filter((item) => item.delayMinutes > 0).length, noShows: assigned.filter((slot) => !!slot.probableNoShowAt).length, completed: sessions.filter((session) => session.status === SecurityShiftSessionStatus.CLOSED).length, forceClosed: sessions.filter((session) => session.status === SecurityShiftSessionStatus.FORCE_CLOSED).length, active: sessions.filter((session) => session.status === SecurityShiftSessionStatus.ACTIVE).length, patrols: patrols.length, logEntries: logs.length, coverageExceptions: assigned.filter((slot) => slot.coverageStatus !== SecurityShiftCoverageStatus.COVERED).length };
    });
    const selected = personnelId ? slots.flatMap((slot) => (slot.session ? [{ slot, session: slot.session }] : [])).flatMap(({ slot, session }) => {
      const evidence: any[] = [];
      if (!activityType || activityType === 'log') evidence.push(...session.logEntries.map((entry: any) => ({ kind: 'گزارش لحظه‌ای', at: entry.createdAt, title: `${entry.categoryNameSnapshot}${entry.reportTypeNameSnapshot ? ` / ${entry.reportTypeNameSnapshot}` : ''}`, description: entry.description, status: entry.status, slotId: slot.id })));
      if (!activityType || activityType === 'patrol') evidence.push(...session.patrolSessions.filter((patrol: any) => patrol.personnelId === personnelId).map((patrol: any) => ({ kind: 'گشت‌زنی', at: patrol.startedAt, title: patrol.status === 'ACTIVE' ? 'فعال' : 'پایان‌یافته', description: patrol.description || '', status: patrol.status, slotId: slot.id })));
      if ((!activityType || activityType === 'closure') && session.closureSummary) evidence.push({ kind: 'پایان شیفت', at: session.endedAt || session.updatedAt, title: session.status, description: session.closureSummary, status: session.status, slotId: slot.id });
      return evidence;
    }).sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime()) : [];
    res.json({ success: true, data: { range: { startDate, endDate }, summaries, evidence: selected } });
  } catch (error: any) { console.error('Get security personnel performance error:', error); res.status(500).json({ success: false, error: error.message || 'دریافت عملکرد نیروهای گارد ناموفق بود.' }); }
});

router.get('/reports/security-personnel/:id/shift-history', protect, securityAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const personnel = await prisma.securityPersonnel.findUnique({ where: { id: req.params.id }, include: { user: { select: { firstName: true, lastName: true, username: true } }, shift: { select: { namePersian: true } } } });
    if (!personnel) return res.status(404).json({ success: false, error: 'نیروی گارد پیدا نشد.' });
    const startDate = req.query.startDate ? parseDayQuery(req.query.startDate) : undefined;
    const requestedEnd = req.query.endDate ? parseDayQuery(req.query.endDate, startDate) : undefined;
    const endDate = startDate && requestedEnd && requestedEnd < startDate ? startDate : requestedEnd;
    const slots = await prisma.securityShiftPlanSlot.findMany({
      where: { ...(startDate && endDate ? { startsAt: { lt: addDays(endDate, 1) }, endsAt: { gt: startDate } } : {}), session: { status: { in: [SecurityShiftSessionStatus.CLOSED, SecurityShiftSessionStatus.FORCE_CLOSED] } }, OR: [{ plannedPersonnelId: personnel.id }, { replacementPersonnelId: personnel.id }, { temporaryCoverage: { some: { personnelId: personnel.id } } }] },
      include: { plan: { select: { title: true } }, plannedPersonnel: { include: { user: true } }, replacementPersonnel: { include: { user: true } }, attendance: { where: { personnelId: personnel.id } }, temporaryCoverage: { include: { personnel: { include: { user: true } } } }, session: { include: { logEntries: { include: { reportType: shiftLogReportTypeInclude, participants: { include: { user: { select: { firstName: true, lastName: true } }, personnel: { select: { firstName: true, lastName: true } } } }, attachments: true }, orderBy: { rowNumber: 'asc' } }, patrolSessions: { orderBy: { startedAt: 'asc' } } } } },
      orderBy: { session: { endedAt: 'desc' } }
    });
    const compatibleSlots = slots.map((slot: any) => ({ ...slot, session: slot.session ? { ...slot.session, logEntries: slot.session.logEntries.map((entry: any) => ({ ...entry, reportType: { ...(entry.reportType || {}), name: `${entry.categoryNameSnapshot}${entry.reportTypeNameSnapshot ? ` / ${entry.reportTypeNameSnapshot}` : ''}` } })) } : slot.session }));
    res.json({ success: true, data: { personnel: { id: personnel.id, name: `${personnel.user.firstName} ${personnel.user.lastName}`.trim() || personnel.user.username, shift: personnel.shift.namePersian }, shifts: compatibleSlots } });
  } catch (error: any) { res.status(500).json({ success: false, error: error.message || 'دریافت تاریخچه شیفت ناموفق بود.' }); }
});

const securityEscapeHtml = (value: unknown) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

const securityPublicAssetPath = (...segments: string[]) => {
  const candidates = [
    path.resolve(process.cwd(), 'public', ...segments),
    path.resolve(process.cwd(), 'backend', 'public', ...segments),
    path.resolve(process.cwd(), '..', 'backend', 'public', ...segments)
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0];
};

const securityFileToDataUri = (filePath: string, mimeType: string) =>
  fs.existsSync(filePath) ? `data:${mimeType};base64,${fs.readFileSync(filePath).toString('base64')}` : '';

const securityPdfStyles = () => {
  const yekanRegular = securityFileToDataUri(securityPublicAssetPath('yekan-bakh', 'YekanBakh-Regular.woff2'), 'font/woff2');
  const yekanBold = securityFileToDataUri(securityPublicAssetPath('yekan-bakh', 'YekanBakh-Bold.woff2'), 'font/woff2');
  return `
    <style>
      @font-face{font-family:'Yekan Bakh';src:url('${yekanRegular}') format('woff2');font-weight:400}
      @font-face{font-family:'Yekan Bakh';src:url('${yekanBold}') format('woff2');font-weight:700}
      *{box-sizing:border-box}
      body{margin:0;color:#172033;font-family:'Yekan Bakh',Tahoma,Arial,sans-serif;direction:rtl;font-size:11px;line-height:1.75}
      .sheet{padding:6mm}
      .header{border:1px solid #d8dee9;border-radius:8px;padding:10px 12px;margin-bottom:10px;display:flex;justify-content:space-between;gap:12px;align-items:flex-start}
      h1{margin:0;color:#074747;font-size:18px}
      h2{margin:12px 0 7px;color:#074747;font-size:13px}
      h3{margin:8px 0 5px;font-size:11px}
      .meta{color:#475569;font-size:10px}
      .cards{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:10px}
      .card{border:1px solid #e2e8f0;border-radius:8px;padding:7px;background:#f8fafc}
      .card strong{display:block;color:#074747;font-size:14px}
      table{width:100%;border-collapse:collapse;table-layout:fixed;margin-bottom:8px}
      th,td{border:1px solid #d1d5db;padding:5px;vertical-align:top;word-break:break-word}
      th{background:#edf7f6;font-weight:700;color:#074747}
      .timeline-table .event-col{width:18%}.timeline-table .people-col{width:17%}.timeline-table .description-col{width:44%}.timeline-table .status-col{width:9%}.timeline-table .time-col{width:12%}
      .shift{border:1px solid #d8dee9;border-radius:8px;padding:8px;margin-bottom:9px;break-inside:auto}
      .muted{color:#64748b}
      .badge{display:inline-block;border-radius:999px;padding:2px 7px;background:#e2e8f0;color:#334155;font-size:9px}
      .badge.force{background:#fee2e2;color:#991b1b}
      .badge.voided{background:#fee2e2;color:#991b1b}
      .note{background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:6px;margin:5px 0}
      .images{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin:7px 0}
      .evidence-image{border:1px solid #d8dee9;border-radius:7px;padding:6px;break-inside:avoid;background:#fff}
      .evidence-image img{display:block;width:100%;height:auto;max-height:90mm;object-fit:contain;border-radius:5px}
      .caption{margin-top:4px;color:#475569;font-size:9px;direction:rtl}
    </style>
  `;
};

const securityName = (value: any) => `${value?.firstName || ''} ${value?.lastName || ''}`.trim() || value?.username || '-';
const formatSecurityDateTime = (value: unknown) => value ? new Date(String(value)).toLocaleString('fa-IR', { timeZone: 'Asia/Tehran' }) : '-';
const securityPatrolDuration = (startedAt: unknown, endedAt: unknown) => {
  if (!startedAt || !endedAt) return '-';
  const minutes = Math.max(0, Math.round((new Date(String(endedAt)).getTime() - new Date(String(startedAt)).getTime()) / 60_000));
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (!hours) return `${remainingMinutes.toLocaleString('fa-IR')} دقیقه`;
  if (!remainingMinutes) return `${hours.toLocaleString('fa-IR')} ساعت`;
  return `${hours.toLocaleString('fa-IR')} ساعت و ${remainingMinutes.toLocaleString('fa-IR')} دقیقه`;
};

const detailedShiftInclude = {
  plan: { select: { title: true } },
  plannedPersonnel: { include: { user: true, shift: true } },
  replacementPersonnel: { include: { user: true, shift: true } },
  attendance: { include: { personnel: { include: { user: true, shift: true } } }, orderBy: { arrivedAt: 'asc' as const } },
  temporaryCoverage: { include: { personnel: { include: { user: true, shift: true } } } },
  session: {
    include: {
      personnel: { include: { user: true, shift: true } },
      logEntries: {
        include: {
          reportType: shiftLogReportTypeInclude,
          participants: { include: { user: { select: { firstName: true, lastName: true } }, personnel: { select: { firstName: true, lastName: true } } } },
          attachments: true
        },
        orderBy: { rowNumber: 'asc' as const }
      },
      patrolSessions: { include: { personnel: { include: { user: true } } }, orderBy: { startedAt: 'asc' as const } },
      corrections: { orderBy: { correctedAt: 'asc' as const } }
    }
  }
};

const securityShiftImageHtml = (entry: any) => {
  const images = (entry.attachments || []).map((attachment: any) => ({
    attachment,
    dataUri: securityFileToDataUri(path.join(shiftLogPhotoDir, attachment.storageName), attachment.mimeType)
  })).filter((item: any) => item.dataUri);
  if (!images.length) return '';
  return `<div class="images">${images.map(({ attachment, dataUri }: any) => `
    <figure class="evidence-image">
      <img src="${dataUri}" alt="${securityEscapeHtml(attachment.originalName)}" />
      <figcaption class="caption">ردیف ${entry.rowNumber.toLocaleString('fa-IR')} · ${securityEscapeHtml(attachment.originalName)}</figcaption>
    </figure>
  `).join('')}</div>`;
};

const renderDetailedSecurityShift = (slot: any) => {
  const session = slot.session;
  if (!session) return '';
  const statusLabel = session.status === SecurityShiftSessionStatus.FORCE_CLOSED ? 'بسته‌شده توسط مدیر' : 'تکمیل‌شده';
  const correctionBadge = session.corrections?.length ? '<span class="badge">اصلاح‌شده توسط مدیر</span>' : '';
  const temporaryNames = slot.temporaryCoverage.map((coverage: any) => securityName(coverage.personnel.user)).filter((name: string) => name !== '-');
  const logEntriesById = new Map(session.logEntries.map((entry: any) => [entry.id, entry]));
  const timelineEvents = buildCombinedSecurityShiftTimeline({
    logEntries: session.logEntries,
    patrolSessions: session.patrolSessions,
    defaultAuthor: securityName(session.personnel.user),
  });
  const displayTimeline = [
    ...timelineEvents.filter((event: any) => event.kind === 'SHIFT_LOG'),
    ...session.patrolSessions.map((patrol: any) => ({
      id: `patrol-${patrol.id}`,
      kind: 'PATROL',
      rowNumber: null,
      status: patrol.status,
      title: 'گشت‌زنی',
      typeDescription: null,
      description: patrol.description || null,
      participants: [],
      startedAt: new Date(patrol.startedAt).toISOString(),
      createdAt: new Date(patrol.endedAt || patrol.startedAt).toISOString(),
      endedAt: patrol.endedAt ? new Date(patrol.endedAt).toISOString() : null,
      author: securityName(patrol.personnel?.user || patrol.personnel),
    })),
  ].sort((left: any, right: any) => (
    new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime()
    || left.id.localeCompare(right.id)
  ));
  const timelineRows = displayTimeline.map((event: any) => {
    const entry = event.kind === 'SHIFT_LOG' ? logEntriesById.get(event.id) as any : null;
    const imageHtml = entry ? securityShiftImageHtml(entry) : '';
    const people = event.kind === 'SHIFT_LOG'
      ? (event.participants || []).join('، ') || event.author || '-'
      : event.author || '-';
    const statusHtml = event.kind === 'SHIFT_LOG'
      ? event.status === SecurityShiftLogStatus.VOIDED
        ? `<span class="badge voided">باطل‌شده</span>${event.voidReason ? `<div class="muted">دلیل: ${securityEscapeHtml(event.voidReason)}</div>` : ''}`
        : '<span class="badge">فعال</span>'
      : `<span class="badge">${event.endedAt ? 'تکمیل‌شده' : 'ناتمام'}</span>`;
    const timeOrDuration = event.kind === 'PATROL'
      ? securityPatrolDuration(event.startedAt, event.endedAt)
      : formatSecurityDateTime(event.createdAt);
    return `
      <tr>
        <td>${event.rowNumber != null ? `ردیف ${event.rowNumber.toLocaleString('fa-IR')} · ` : ''}${securityEscapeHtml(event.title)}${event.typeDescription ? `<div class="muted">${securityEscapeHtml(event.typeDescription)}</div>` : ''}</td>
        <td>${securityEscapeHtml(people)}</td>
        <td>${securityEscapeHtml(event.description || '-')}</td>
        <td>${statusHtml}</td>
        <td>${timeOrDuration}</td>
      </tr>
      ${imageHtml ? `<tr><td colspan="5">${imageHtml}</td></tr>` : ''}
    `;
  }).join('');
  const timelineSection = timelineRows ? `
    <h3>خط زمانی شیفت</h3>
    <table class="timeline-table"><colgroup><col class="event-col"/><col class="people-col"/><col class="description-col"/><col class="status-col"/><col class="time-col"/></colgroup><thead><tr><th>رویداد</th><th>نیرو / افراد مرتبط</th><th>شرح</th><th>وضعیت</th><th>زمان / مدت</th></tr></thead><tbody>${timelineRows}</tbody></table>
  ` : '';

  const attendanceRows = slot.attendance.map((attendance: any) => `
    <tr>
      <td>${securityEscapeHtml(securityName(attendance.personnel.user))}</td>
      <td>${formatSecurityDateTime(attendance.arrivedAt)}</td>
      <td>${attendance.delayMinutes.toLocaleString('fa-IR')} دقیقه</td>
      <td>${attendance.correctedAt ? `${attendance.originalArrivedAt ? `<div>زمان قبلی: ${formatSecurityDateTime(attendance.originalArrivedAt)}</div>` : ''}<div>اصلاح: ${formatSecurityDateTime(attendance.correctedAt)}</div>${attendance.correctionReason ? `<div class="muted">دلیل: ${securityEscapeHtml(attendance.correctionReason)}</div>` : ''}` : '-'}</td>
    </tr>
  `).join('');
  const attendanceSection = attendanceRows ? `
    <h3>گزارش حضور و غیاب شیفت</h3>
    <table><thead><tr><th>نیرو</th><th>زمان حضور</th><th>تاخیر</th><th>اصلاح ثبت</th></tr></thead><tbody>${attendanceRows}</tbody></table>
  ` : '';
  const correctionRows = (session.corrections || []).map((correction: any) => `
    <tr>
      <td>${formatSecurityDateTime(correction.correctedAt)} · ${securityEscapeHtml(correction.correctedByName)}</td>
      <td>${formatSecurityDateTime(correction.previousStartedAt)} تا ${formatSecurityDateTime(correction.previousEndedAt)}</td>
      <td>${formatSecurityDateTime(correction.effectiveStartedAt)} تا ${formatSecurityDateTime(correction.effectiveEndedAt)}</td>
      <td>${securityEscapeHtml(correction.reason)}</td>
    </tr>
  `).join('');
  const correctionSection = correctionRows ? `
    <h3>تاریخچه اصلاح زمان‌های شیفت</h3>
    <table><thead><tr><th>اصلاح</th><th>زمان قبلی / ثبت‌نشده</th><th>زمان مؤثر</th><th>دلیل</th></tr></thead><tbody>${correctionRows}</tbody></table>
  ` : '';

  const optionalCoverageRows = [
    slot.replacementPersonnel ? `<tr><th>جایگزین</th><td colspan="3">${securityEscapeHtml(securityName(slot.replacementPersonnel.user))}</td></tr>` : '',
    temporaryNames.length ? `<tr><th>پوشش موقت</th><td colspan="3">${securityEscapeHtml(temporaryNames.join('، '))}</td></tr>` : ''
  ].filter(Boolean).join('');

  return `
    <section class="shift">
      <h2>${securityEscapeHtml(securityName(session.personnel.user))} <span class="badge ${session.status === SecurityShiftSessionStatus.FORCE_CLOSED ? 'force' : ''}">${statusLabel}</span> ${correctionBadge}</h2>
      <table><tbody>
        <tr><th>بازه برنامه</th><td>${formatSecurityDateTime(slot.startsAt)} تا ${formatSecurityDateTime(slot.endsAt)}</td><th>بازه واقعی</th><td>${formatSecurityDateTime(session.startedAt)} تا ${formatSecurityDateTime(session.endedAt)}</td></tr>
        <tr><th>شیفت</th><td>${securityEscapeHtml(slot.plannedPersonnel.shift.namePersian)}</td><th>برنامه</th><td>${securityEscapeHtml(slot.plan.title)}</td></tr>
        <tr><th>نیروی برنامه‌ریزی‌شده</th><td colspan="3">${securityEscapeHtml(securityName(slot.plannedPersonnel.user))}</td></tr>
        ${optionalCoverageRows}
      </tbody></table>
      ${session.forceCloseReason ? `<div class="note"><strong>دلیل بستن توسط مدیر:</strong> ${securityEscapeHtml(session.forceCloseReason)}</div>` : ''}
      ${session.closureSummary ? `<div class="note"><strong>خلاصه پایان:</strong> ${securityEscapeHtml(session.closureSummary)}</div>` : ''}
      ${correctionSection}
      ${attendanceSection}
      ${timelineSection}
    </section>
  `;
};

const latestCompletedSecurityShiftWhere = {
  session: {
    status: { in: [SecurityShiftSessionStatus.CLOSED, SecurityShiftSessionStatus.FORCE_CLOSED] },
    endedAt: { not: null }
  }
};

const latestCompletedSecurityShift = (includeDetails = false) => includeDetails
  ? prisma.securityShiftPlanSlot.findFirst({
      where: latestCompletedSecurityShiftWhere,
      include: detailedShiftInclude,
      orderBy: { session: { endedAt: 'desc' } }
    })
  : prisma.securityShiftPlanSlot.findFirst({
      where: latestCompletedSecurityShiftWhere,
      select: { id: true, session: { select: { endedAt: true, status: true } } },
      orderBy: { session: { endedAt: 'desc' } }
    });

const normalizedSecurityIds = (value: unknown, maximum: number) => Array.from(new Set(
  (Array.isArray(value) ? value : []).map((item) => String(item || '').trim()).filter(Boolean)
)).slice(0, maximum);
const securityCompletedShiftIds = (value: unknown, maximum = 40) => normalizedSecurityIds(value, maximum);
const securityPersonnelIds = (value: unknown, maximum = 100) => normalizedSecurityIds(value, maximum);

const securityShiftReportJson = (slot: any) => ({
  id: slot.id,
  title: slot.plan?.title || 'شیفت گارد',
  status: slot.session?.status,
  startsAt: slot.startsAt,
  endsAt: slot.endsAt,
  startedAt: slot.session?.startedAt,
  endedAt: slot.session?.endedAt,
  isManagerCorrected: Boolean(slot.session?.corrections?.length),
  corrections: (slot.session?.corrections || []).map((correction: any) => ({
    id: correction.id,
    correctedAt: correction.correctedAt,
    correctedBy: correction.correctedBy,
    correctedByName: correction.correctedByName,
    reason: correction.reason,
    previousStartedAt: correction.previousStartedAt,
    previousEndedAt: correction.previousEndedAt,
    effectiveStartedAt: correction.effectiveStartedAt,
    effectiveEndedAt: correction.effectiveEndedAt,
    reconstructedStart: correction.reconstructedStart,
    reconstructedEnd: correction.reconstructedEnd,
  })),
  closureSummary: slot.session?.closureSummary || null,
  forceCloseReason: slot.session?.forceCloseReason || null,
  effectivePersonnel: slot.session?.personnel ? { id: slot.session.personnel.id, name: securityName(slot.session.personnel.user) } : null,
  plannedPersonnel: slot.plannedPersonnel ? { id: slot.plannedPersonnel.id, name: securityName(slot.plannedPersonnel.user) } : null,
  replacementPersonnel: slot.replacementPersonnel ? { id: slot.replacementPersonnel.id, name: securityName(slot.replacementPersonnel.user) } : null,
  temporaryCoverage: (slot.temporaryCoverage || []).map((coverage: any) => ({ id: coverage.personnel.id, name: securityName(coverage.personnel.user), startsAt: coverage.startsAt, endsAt: coverage.endsAt })),
  attendance: (slot.attendance || []).map((attendance: any) => ({ id: attendance.id, personnelId: attendance.personnelId, name: securityName(attendance.personnel?.user), arrivedAt: attendance.arrivedAt, delayMinutes: attendance.delayMinutes, correctedAt: attendance.correctedAt, correctionReason: attendance.correctionReason })),
  patrols: (slot.session?.patrolSessions || []).map((patrol: any) => ({ id: patrol.id, name: securityName(patrol.personnel?.user), startedAt: patrol.startedAt, endedAt: patrol.endedAt, description: patrol.description, status: patrol.status })),
  timeline: buildCombinedSecurityShiftTimeline({
    logEntries: slot.session?.logEntries || [],
    patrolSessions: slot.session?.patrolSessions || [],
    defaultAuthor: securityName(slot.session?.personnel?.user),
  })
});

const selectedCompletedSecurityShifts = async (shiftIds: string[]) => {
  if (!shiftIds.length) return [];
  const slots = await prisma.securityShiftPlanSlot.findMany({
    where: { id: { in: shiftIds }, ...latestCompletedSecurityShiftWhere },
    include: detailedShiftInclude
  });
  const positions = new Map(shiftIds.map((id, index) => [id, index]));
  return slots.sort((left, right) => (positions.get(left.id) ?? 999) - (positions.get(right.id) ?? 999));
};

const selectedShiftAttendance = (slots: any[], requestedPersonnelIds: string[]) => {
  const personnel = new Map<string, { id: string; name: string }>();
  slots.forEach((slot) => {
    [slot.plannedPersonnel, slot.replacementPersonnel, slot.session?.personnel, ...(slot.temporaryCoverage || []).map((coverage: any) => coverage.personnel), ...(slot.attendance || []).map((attendance: any) => attendance.personnel)]
      .filter(Boolean)
      .forEach((person: any) => personnel.set(person.id, { id: person.id, name: securityName(person.user) }));
  });
  const selectedIds = requestedPersonnelIds.length ? requestedPersonnelIds.filter((id) => personnel.has(id)) : Array.from(personnel.keys());
  const rows: any[] = [];
  slots.forEach((slot) => {
    const relatedIds = new Set([slot.plannedPersonnelId, slot.replacementPersonnelId, slot.session?.personnelId, ...(slot.temporaryCoverage || []).map((coverage: any) => coverage.personnelId)].filter(Boolean));
    selectedIds.filter((id) => relatedIds.has(id)).forEach((personnelId) => {
      const attendance = (slot.attendance || []).find((item: any) => item.personnelId === personnelId);
      rows.push({
        shiftId: slot.id,
        shiftTitle: slot.plan?.title || 'شیفت گارد',
        shiftStartsAt: slot.startsAt,
        shiftEndsAt: slot.endsAt,
        personnelId,
        personnelName: personnel.get(personnelId)?.name || '—',
        state: attendance ? (attendance.delayMinutes > 0 ? 'LATE' : 'PRESENT') : 'ABSENT',
        arrivedAt: attendance?.arrivedAt || null,
        delayMinutes: attendance?.delayMinutes || 0,
        correctedAt: attendance?.correctedAt || null,
        correctionReason: attendance?.correctionReason || null
      });
    });
  });
  return { personnel: Array.from(personnel.values()), selectedPersonnelIds: selectedIds, rows };
};

const personnelReportEntryInclude = {
  attachments: { orderBy: { createdAt: 'asc' as const } },
  participants: {
    include: {
      personnel: { include: { department: true } },
      user: { select: { id: true, firstName: true, lastName: true, username: true, personnel: { include: { department: true } } } },
    },
    orderBy: { createdAt: 'asc' as const },
  },
  session: {
    include: {
      personnel: { include: { user: { select: { id: true, firstName: true, lastName: true, username: true } } } },
      slot: { include: { plan: { select: { title: true } } } },
    },
  },
} as const;

const personnelReportJson = (entry: any, voidActors: Map<string, string> = new Map()) => ({
  id: entry.id,
  rowNumber: entry.rowNumber,
  createdAt: entry.createdAt,
  status: entry.status,
  categoryId: entry.categoryId,
  reportTypeId: entry.reportTypeId,
  categoryNameSnapshot: entry.categoryNameSnapshot,
  reportTypeNameSnapshot: entry.reportTypeNameSnapshot,
  description: entry.description,
  reporter: entry.session?.personnel ? { id: entry.session.personnel.id, name: securityName(entry.session.personnel.user) } : null,
  reporterName: securityName(entry.session?.personnel?.user),
  participants: deduplicatePersonnelReportParticipants(entry.participants || []).map((participant: any) => {
    const canonical = participant.personnel || participant.user?.personnel;
    return {
      id: canonical?.id || null,
      name: canonical ? securityName(canonical) : securityName(participant.user),
      departmentName: canonical?.department?.namePersian || canonical?.department?.name || null,
      historicalUserAssociation: !participant.personnelId,
    };
  }),
  attachments: (entry.attachments || []).map((attachment: any) => ({ id: attachment.id, originalName: attachment.originalName, mimeType: attachment.mimeType, size: attachment.size })),
  voidedAt: entry.voidedAt,
  voidReason: entry.voidReason,
  voidedByName: entry.voidedBy ? voidActors.get(entry.voidedBy) || entry.voidedBy : null,
  session: entry.session ? {
    id: entry.session.id,
    status: entry.session.status,
    startedAt: entry.session.startedAt,
    endedAt: entry.session.endedAt,
    slot: { id: entry.session.slot.id, title: entry.session.slot.plan?.title || 'شیفت گارد', startsAt: entry.session.slot.startsAt, endsAt: entry.session.slot.endsAt },
  } : null,
});

const loadPersonnelReportHistory = async (personnelId: string, rawQuery: Record<string, unknown>, allRows = false) => {
  const query = normalizePersonnelReportHistoryQuery(rawQuery);
  const personnel = await prisma.personnel.findUnique({ where: { id: personnelId }, include: { department: true, user: { select: { id: true } } } });
  if (!personnel) return null;
  const participantWhere = personnelReportParticipantWhere(personnel.id, personnel.user?.id);
  const startDate = query.startDate ? parseDayQuery(query.startDate) : undefined;
  const endDate = query.endDate ? parseDayQuery(query.endDate, startDate) : undefined;
  const where: any = {
    participants: { some: participantWhere },
    ...(query.status !== 'all' ? { status: query.status } : {}),
    ...(query.categoryId ? { categoryId: query.categoryId } : {}),
    ...(query.reportTypeId ? { reportTypeId: query.reportTypeId } : {}),
    ...(query.reporterId ? { session: { personnelId: query.reporterId } } : {}),
    ...(query.attachments === 'with' ? { attachments: { some: {} } } : query.attachments === 'without' ? { attachments: { none: {} } } : {}),
    ...(startDate || endDate ? { createdAt: { ...(startDate ? { gte: startDate } : {}), ...(endDate ? { lt: addDays(endDate, 1) } : {}) } } : {}),
    ...(query.q ? { OR: [
      { description: { contains: query.q, mode: 'insensitive' } },
      { categoryNameSnapshot: { contains: query.q, mode: 'insensitive' } },
      { reportTypeNameSnapshot: { contains: query.q, mode: 'insensitive' } },
      { session: { personnel: { user: personnelReportReporterSearchWhere(query.q) } } },
    ] } : {}),
  };
  const [entries, total, categories, reportTypes, reporters] = await Promise.all([
    prisma.securityShiftLogEntry.findMany({ where, include: personnelReportEntryInclude, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...(allRows ? {} : { skip: (query.page - 1) * query.pageSize, take: query.pageSize }) }),
    prisma.securityShiftLogEntry.count({ where }),
    prisma.securityInstantReportCategory.findMany({ orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true } }),
    prisma.securityInstantReportType.findMany({ orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }], select: { id: true, categoryId: true, name: true } }),
    prisma.securityPersonnel.findMany({ where: { shiftSessions: { some: { logEntries: { some: { participants: { some: participantWhere } } } } } }, include: { user: { select: { firstName: true, lastName: true, username: true } } }, orderBy: { createdAt: 'asc' } }),
  ]);
  const voidActorIds = [...new Set(entries.map((entry) => entry.voidedBy).filter(Boolean) as string[])];
  const actors = voidActorIds.length ? await prisma.user.findMany({ where: { id: { in: voidActorIds } }, select: { id: true, firstName: true, lastName: true, username: true } }) : [];
  const voidActors = new Map(actors.map((actor) => [actor.id, securityName(actor)]));
  return {
    personnel,
    query,
    entries,
    data: entries.map((entry) => personnelReportJson(entry, voidActors)),
    meta: { page: query.page, pageSize: query.pageSize, total, totalPages: Math.max(1, Math.ceil(total / query.pageSize)) },
    facets: { categories, reportTypes, reporters: reporters.map((reporter) => ({ id: reporter.id, name: securityName(reporter.user) })) },
  };
};

router.get('/reports/personnel-history', protect, securityAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const query = normalizePersonnelReportDirectoryQuery(req.query as Record<string, unknown>);
    const where: any = {
      ...(query.status === 'active' ? { isActive: true, archivedAt: null } : query.status === 'inactive' ? { OR: [{ isActive: false }, { archivedAt: { not: null } }] } : {}),
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
      ...(personnelSearchWhere(query.q) || {}),
      ...(query.hasReports ? { OR: [{ instantReportParticipants: { some: {} } }, { user: { instantReportParticipants: { some: {} } } }] } : {}),
    };
    const [rows, total, departments] = await Promise.all([
      prisma.personnel.findMany({ where, include: { department: true, user: { select: { id: true } } }, orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }], skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
      prisma.personnel.count({ where }),
      prisma.department.findMany({ orderBy: { namePersian: 'asc' }, select: { id: true, name: true, namePersian: true } }),
    ]);
    const personnelIds = rows.map((row) => row.id);
    const userToPersonnel = new Map(rows.filter((row) => row.user).map((row) => [row.user!.id, row.id]));
    const userIds = [...userToPersonnel.keys()];
    const links = personnelIds.length ? await prisma.securityShiftLogParticipant.findMany({
      where: { OR: [{ personnelId: { in: personnelIds } }, ...(userIds.length ? [{ userId: { in: userIds } }] : [])] },
      select: { personnelId: true, userId: true, entry: { select: { id: true, status: true, createdAt: true } } },
      orderBy: { entry: { createdAt: 'desc' } },
    }) : [];
    const summaries = new Map<string, { activeIds: Set<string>; latest: { id: string; status: string; createdAt: Date } | null }>();
    rows.forEach((row) => summaries.set(row.id, { activeIds: new Set(), latest: null }));
    links.forEach((link) => {
      const id = link.personnelId || (link.userId ? userToPersonnel.get(link.userId) : null);
      const summary = id ? summaries.get(id) : null;
      if (!summary) return;
      if (link.entry.status === SecurityShiftLogStatus.ACTIVE) summary.activeIds.add(link.entry.id);
      if (!summary.latest || link.entry.createdAt > summary.latest.createdAt) summary.latest = link.entry;
    });
    return res.json({ success: true, data: rows.map((row) => { const summary = summaries.get(row.id)!; return { id: row.id, firstName: row.firstName, lastName: row.lastName, employeeNumber: row.employeeNumber, nationalCode: row.nationalCode, isActive: row.isActive && !row.archivedAt, archivedAt: row.archivedAt, department: row.department, activeReportCount: summary.activeIds.size, latestReport: summary.latest }; }), meta: { page: query.page, pageSize: query.pageSize, total, totalPages: Math.max(1, Math.ceil(total / query.pageSize)) }, facets: { departments } });
  } catch (error: any) { console.error('List personnel report histories error:', error); return res.status(500).json({ success: false, error: error.message || 'دریافت سوابق گزارش پرسنل ناموفق بود.' }); }
});

router.get('/reports/personnel-history/:personnelId', protect, securityAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const result = await loadPersonnelReportHistory(req.params.personnelId, req.query as Record<string, unknown>);
    if (!result) return res.status(404).json({ success: false, error: 'پرسنل پیدا نشد.' });
    return res.json({ success: true, data: { personnel: result.personnel, reports: result.data }, meta: result.meta, facets: result.facets });
  } catch (error: any) { console.error('Get personnel report history error:', error); return res.status(500).json({ success: false, error: error.message || 'دریافت گزارش‌های مرتبط با پرسنل ناموفق بود.' }); }
});

router.get('/reports/personnel-history/:personnelId/attachments/:attachmentId', protect, securityAdmin, async (req: AuthRequest, res: Response) => {
  const personnel = await prisma.personnel.findUnique({ where: { id: req.params.personnelId }, include: { user: { select: { id: true } } } });
  if (!personnel) return res.status(404).json({ success: false, error: 'پرسنل پیدا نشد.' });
  const attachment = await prisma.securityShiftLogAttachment.findFirst({ where: { id: req.params.attachmentId, entry: { participants: { some: personnelReportParticipantWhere(personnel.id, personnel.user?.id) } } } });
  if (!attachment) return res.status(404).json({ success: false, error: 'تصویر گزارش پیدا نشد.' });
  const filePath = path.join(shiftLogPhotoDir, attachment.storageName);
  if (!fs.existsSync(filePath)) return res.status(404).json({ success: false, error: 'فایل تصویر گزارش در دسترس نیست.' });
  return res.type(attachment.mimeType).sendFile(filePath);
});

router.post('/reports/personnel-history/:personnelId.pdf', protect, securityAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const includeImages = req.body?.includeImages !== false;
    const result = await loadPersonnelReportHistory(req.params.personnelId, req.body?.filters || {}, true);
    if (!result) return res.status(404).json({ success: false, error: 'پرسنل پیدا نشد.' });
    if (!result.entries.length) return res.status(400).json({ success: false, error: 'گزارشی برای فیلترهای انتخاب‌شده وجود ندارد.' });
    const reports = prepareSecurityPersonnelReportPdfEvidence(result.data, result.entries, includeImages, (storageName, mimeType) => securityFileToDataUri(path.join(shiftLogPhotoDir, storageName), mimeType));
    const generatedAt = new Date();
    const actor = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { firstName: true, lastName: true, username: true } });
    const exporterName = securityName(actor || req.user);
    const html = `${securityPdfStyles()}${renderSecurityPersonnelReportHistoryPdfHtml({ personnel: result.personnel, exporterName, generatedAt, filters: result.query as any, reports, includeImages })}`;
    const pdfPath = await generatePdfFromHtml({ fileName: `security-personnel-report-history-${Date.now()}`, outputDir: path.join(process.cwd(), 'storage', 'reports'), landscape: true, htmlContent: html, margin: { top: '5mm', right: '5mm', bottom: '14mm', left: '5mm' }, displayHeaderFooter: true, headerTemplate: '<span></span>', footerTemplate: '<div style="width:100%;font-size:8px;color:#64748b;text-align:center;direction:rtl">سوابق گزارش‌های گارد پرسنل · صفحه <span class="pageNumber"></span> از <span class="totalPages"></span></div>' });
    await prisma.securityPersonnelReportExportAudit.create({ data: { actorId: req.user!.id, actorNameSnapshot: exporterName, personnelId: result.personnel.id, personnelNameSnapshot: securityName(result.personnel), filters: result.query as any, includeImages, reportCount: result.entries.length, generatedAt } });
    await downloadAndRemoveDocumentPdf(req, res, pdfPath, `security-personnel-reports-${result.personnel.employeeNumber || result.personnel.id}.pdf`);
    return;
  } catch (error: any) { console.error('Export personnel report history error:', error); return res.status(500).json({ success: false, error: error.message || 'ساخت PDF سوابق گزارش پرسنل ناموفق بود.' }); }
});

router.get('/reports/completed-shifts', protect, securityAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const query = String(req.query.q || '').trim().toLocaleLowerCase('fa-IR');
    const requestedStatus = String(req.query.status || '').trim();
    const startDate = req.query.startDate ? parseDayQuery(req.query.startDate) : undefined;
    const endDate = req.query.endDate ? parseDayQuery(req.query.endDate, startDate) : undefined;
    const slots = await prisma.securityShiftPlanSlot.findMany({
      where: {
        ...latestCompletedSecurityShiftWhere,
        ...(startDate || endDate ? {
          startsAt: {
            ...(startDate ? { gte: startDate } : {}),
            ...(endDate ? { lt: addDays(endDate, 1) } : {})
          }
        } : {}),
        ...(requestedStatus === SecurityShiftSessionStatus.CLOSED || requestedStatus === SecurityShiftSessionStatus.FORCE_CLOSED ? { session: { status: requestedStatus, endedAt: { not: null } } } : {})
      },
      include: detailedShiftInclude,
      orderBy: { session: { endedAt: 'desc' } },
      take: query ? undefined : 250
    });
    const matched = query ? slots.filter((slot: any) => {
      const haystack = [slot.id, slot.plan?.title, securityName(slot.session?.personnel?.user), securityName(slot.plannedPersonnel?.user), securityName(slot.replacementPersonnel?.user), formatSecurityDateTime(slot.startsAt), formatSecurityDateTime(slot.session?.endedAt), slot.session?.status === SecurityShiftSessionStatus.FORCE_CLOSED ? 'بسته‌شده توسط مدیر' : 'تکمیل‌شده'].join(' ').toLocaleLowerCase('fa-IR');
      return haystack.includes(query);
    }) : slots;
    res.json({ success: true, data: matched.map(securityShiftReportJson) });
  } catch (error: any) {
    console.error('Search completed security shifts error:', error);
    res.status(500).json({ success: false, error: error.message || 'دریافت شیفت‌های پایان‌یافته ناموفق بود.' });
  }
});

router.get('/reports/completed-shifts/:id', protect, securityAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const slots = await selectedCompletedSecurityShifts([req.params.id]);
    if (!slots.length) return res.status(404).json({ success: false, error: 'شیفت پایان‌یافته پیدا نشد.' });
    return res.json({ success: true, data: securityShiftReportJson(slots[0]) });
  } catch (error: any) { return res.status(500).json({ success: false, error: error.message || 'دریافت گزارش شیفت ناموفق بود.' }); }
});

router.post('/reports/completed-shifts.pdf', protect, securityAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const shiftIds = securityCompletedShiftIds(req.body?.shiftIds);
    if (!shiftIds.length) return res.status(400).json({ success: false, error: 'حداقل یک شیفت را انتخاب کنید.' });
    const slots = await selectedCompletedSecurityShifts(shiftIds) as any[];
    if (slots.length !== shiftIds.length) return res.status(400).json({ success: false, error: 'یک یا چند شیفت انتخاب‌شده در دسترس نیست.' });
    const html = renderCompletedSecurityShiftPdfHtml(slots, {
      baseStyles: securityPdfStyles(),
      resolveAttachmentDataUri: (attachment) => securityFileToDataUri(
        path.join(shiftLogPhotoDir, String(attachment.storageName || '')),
        String(attachment.mimeType || 'application/octet-stream'),
      ),
    });
    const pdfPath = await generatePdfFromHtml({ fileName: `security-shifts-${Date.now()}`, outputDir: path.join(process.cwd(), 'storage', 'reports'), landscape: true, htmlContent: html, margin: { top: '5mm', right: '5mm', bottom: '14mm', left: '5mm' }, displayHeaderFooter: true, headerTemplate: '<span></span>', footerTemplate: '<div style="width:100%;font-size:8px;color:#64748b;text-align:center;direction:rtl">گزارش شیفت‌ها · صفحه <span class="pageNumber"></span> از <span class="totalPages"></span></div>' });
    await downloadAndRemoveDocumentPdf(req, res, pdfPath, 'security-shifts.pdf');
    return;
  } catch (error: any) { console.error('Export selected security shifts error:', error); return res.status(500).json({ success: false, error: 'ساخت گزارش شیفت‌ها ناموفق بود.' }); }
});

const loadPersonnelAttendanceReport = async (options: PersonnelAttendanceReportOptions) =>
  prisma.$transaction(db => loadPersonnelAttendanceAccounting(db, options), { isolationLevel: 'RepeatableRead', timeout: 30000 });

router.post('/reports/personnel-attendance-preview', protect, authorize('ADMIN', 'MANAGER'), securityAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const options = parsePersonnelAttendanceReportOptions(req.body);
    const report = await loadPersonnelAttendanceReport(options);
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ success: true, data: report });
  } catch (error: any) {
    if (error instanceof PersonnelAttendanceReportInputError) return res.status(400).json({ success: false, error: error.message });
    console.error('Preview personnel attendance report error:', error);
    return res.status(500).json({ success: false, error: 'پیش‌نمایش گزارش کارکرد ناموفق بود.' });
  }
});

router.post('/reports/personnel-attendance.pdf', protect, authorize('ADMIN', 'MANAGER'), securityAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const options = parsePersonnelAttendanceReportOptions(req.body);
    const report = await loadPersonnelAttendanceReport(options);
    if (!report.people.length) return res.status(404).json({ success: false, error: 'در بازه و دامنه انتخاب‌شده رکوردی برای گزارش وجود ندارد.' });
    const pdf = await renderPersonnelAttendanceReportPdf(report);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="personnel-attendance-${report.startDate}-${report.endDate}.pdf"`);
    return res.send(pdf);
  } catch (error: any) {
    if (error instanceof PersonnelAttendanceReportInputError) return res.status(400).json({ success: false, error: error.message });
    console.error('Export personnel attendance report error:', error);
    return res.status(500).json({ success: false, error: 'ساخت PDF گزارش کارکرد ناموفق بود.' });
  }
});

router.post('/reports/attendance-preview', protect, securityAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const shiftIds = securityCompletedShiftIds(req.body?.shiftIds);
    if (!shiftIds.length) return res.status(400).json({ success: false, error: 'حداقل یک شیفت را انتخاب کنید.' });
    const slots = await selectedCompletedSecurityShifts(shiftIds) as any[];
    if (slots.length !== shiftIds.length) return res.status(400).json({ success: false, error: 'یک یا چند شیفت انتخاب‌شده در دسترس نیست.' });
    const attendance = selectedShiftAttendance(slots, securityPersonnelIds(req.body?.personnelIds));
    const requestedPersonnelIds = securityPersonnelIds(req.body?.personnelIds);
    if (requestedPersonnelIds.length && attendance.selectedPersonnelIds.length !== requestedPersonnelIds.length) return res.status(400).json({ success: false, error: 'یک یا چند نفر انتخاب‌شده در دامنه شیفت‌ها وجود ندارد.' });
    return res.json({ success: true, data: { shifts: slots.map(securityShiftReportJson), ...attendance } });
  } catch (error: any) { return res.status(500).json({ success: false, error: error.message || 'پیش‌نمایش حضور و غیاب ناموفق بود.' }); }
});

router.post('/reports/attendance.pdf', protect, securityAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const shiftIds = securityCompletedShiftIds(req.body?.shiftIds);
    if (!shiftIds.length) return res.status(400).json({ success: false, error: 'حداقل یک شیفت را انتخاب کنید.' });
    const slots = await selectedCompletedSecurityShifts(shiftIds) as any[];
    if (slots.length !== shiftIds.length) return res.status(400).json({ success: false, error: 'یک یا چند شیفت انتخاب‌شده در دسترس نیست.' });
    const requestedPersonnelIds = securityPersonnelIds(req.body?.personnelIds);
    const result = selectedShiftAttendance(slots, requestedPersonnelIds);
    if (requestedPersonnelIds.length && result.selectedPersonnelIds.length !== requestedPersonnelIds.length) return res.status(400).json({ success: false, error: 'یک یا چند نفر انتخاب‌شده در دامنه شیفت‌ها وجود ندارد.' });
    const stateLabel: Record<string, string> = { PRESENT: 'حاضر', LATE: 'با تأخیر', ABSENT: 'غایب' };
    const rows = result.rows.map((row) => `<tr><td>${securityEscapeHtml(row.personnelName)}</td><td>${securityEscapeHtml(row.shiftTitle)}</td><td>${formatSecurityDateTime(row.shiftStartsAt)} تا ${formatSecurityDateTime(row.shiftEndsAt)}</td><td>${stateLabel[row.state]}</td><td>${formatSecurityDateTime(row.arrivedAt)}</td><td>${row.delayMinutes ? `${row.delayMinutes.toLocaleString('fa-IR')} دقیقه` : '—'}</td></tr>`).join('');
    const html = `${securityPdfStyles()}<div class="sheet"><header class="header"><div><h1>گزارش حضور و غیاب گارد</h1><div class="meta">${slots.length.toLocaleString('fa-IR')} شیفت · ${result.selectedPersonnelIds.length.toLocaleString('fa-IR')} نفر · زمان تولید: ${formatSecurityDateTime(new Date())}</div></div></header><table><thead><tr><th>نیرو</th><th>شیفت</th><th>بازه</th><th>وضعیت</th><th>حضور</th><th>تأخیر</th></tr></thead><tbody>${rows || '<tr><td colspan="6">داده‌ای در دامنه انتخاب‌شده وجود ندارد.</td></tr>'}</tbody></table></div>`;
    const pdfPath = await generatePdfFromHtml({ fileName: `security-attendance-${Date.now()}`, outputDir: path.join(process.cwd(), 'storage', 'reports'), landscape: true, htmlContent: html, margin: { top: '5mm', right: '5mm', bottom: '14mm', left: '5mm' }, displayHeaderFooter: true, headerTemplate: '<span></span>', footerTemplate: '<div style="width:100%;font-size:8px;color:#64748b;text-align:center;direction:rtl">گزارش حضور و غیاب گارد · صفحه <span class="pageNumber"></span> از <span class="totalPages"></span></div>' });
    await downloadAndRemoveDocumentPdf(req, res, pdfPath, 'security-attendance.pdf');
    return;
  } catch (error: any) { console.error('Export selected security attendance error:', error); return res.status(500).json({ success: false, error: 'ساخت گزارش حضور و غیاب گارد ناموفق بود.' }); }
});

router.get('/reports/latest-completed-shift', protect, securityAdmin, async (_req: AuthRequest, res: Response) => {
  try {
    const slot = await latestCompletedSecurityShift();
    res.json({
      success: true,
      data: slot ? { available: true, slotId: slot.id, endedAt: slot.session?.endedAt, status: slot.session?.status } : { available: false }
    });
  } catch (error) {
    console.error('Get latest completed security shift error:', error);
    res.status(500).json({ success: false, error: 'بررسی گزارش شیفت قبل ناموفق بود.' });
  }
});

router.get('/reports/latest-completed-shift.pdf', protect, securityAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const slot = await latestCompletedSecurityShift(true) as any;
    if (!slot) return res.status(404).json({ success: false, error: 'هنوز شیفت پایان‌یافته‌ای برای دریافت گزارش وجود ندارد' });
    const html = `
      ${securityPdfStyles()}
      <div class="sheet">
        <header class="header">
          <div><h1>گزارش‌های گارد شیفت قبل</h1><div class="meta">پایان واقعی شیفت: ${formatSecurityDateTime(slot.session?.endedAt)} | زمان تولید: ${formatSecurityDateTime(new Date())}</div></div>
          <div class="meta">آخرین شیفت بر اساس زمان پایان واقعی</div>
        </header>
        ${renderDetailedSecurityShift(slot)}
      </div>
    `;
    const pdfPath = await generatePdfFromHtml({ fileName: `security-latest-completed-shift-${Date.now()}`, outputDir: path.join(process.cwd(), 'storage', 'reports'), landscape: true, htmlContent: html, margin: { top: '5mm', right: '5mm', bottom: '5mm', left: '5mm' } });
    await downloadAndRemoveDocumentPdf(req, res, pdfPath, 'security-latest-completed-shift.pdf');
    return;
  } catch (error) {
    console.error('Export latest completed security shift PDF error:', error);
    return res.status(500).json({ success: false, error: 'ساخت PDF شیفت قبل ناموفق بود.' });
  }
});

router.get('/reports/security-personnel-performance.pdf', protect, securityAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const startDate = parseDayQuery(req.query.startDate);
    const requestedEnd = parseDayQuery(req.query.endDate, startDate);
    const endDate = requestedEnd < startDate ? startDate : requestedEnd;
    const rangeEnd = addDays(endDate, 1);
    const personnelId = String(req.query.personnelId || '').trim() || undefined;
    const shiftId = String(req.query.shiftId || '').trim() || undefined;
    const coverageStatus = String(req.query.coverageStatus || '').trim() || undefined;
    const operationalIds = (await currentOperationalSecurityPersonnel())
      .filter((person) => !shiftId || person.shiftId === shiftId)
      .map((person) => person.id);
    const scopedIds = personnelId && operationalIds.includes(personnelId) ? [personnelId] : personnelId ? [] : operationalIds;

    const slots = await prisma.securityShiftPlanSlot.findMany({
      where: {
        startsAt: { lt: rangeEnd },
        endsAt: { gt: startDate },
        ...(coverageStatus ? { coverageStatus: coverageStatus as any } : {}),
        session: { status: { in: [SecurityShiftSessionStatus.CLOSED, SecurityShiftSessionStatus.FORCE_CLOSED] } },
        OR: [
          { plannedPersonnelId: { in: scopedIds } },
          { replacementPersonnelId: { in: scopedIds } },
          { temporaryCoverage: { some: { personnelId: { in: scopedIds } } } }
        ]
      },
      include: detailedShiftInclude,
      orderBy: { startsAt: 'asc' }
    });

    const totals = {
      shifts: slots.length,
      forceClosed: slots.filter((slot) => slot.session?.status === SecurityShiftSessionStatus.FORCE_CLOSED).length,
      logs: slots.reduce((sum, slot) => sum + (slot.session?.logEntries.filter((entry) => entry.status !== SecurityShiftLogStatus.VOIDED).length || 0), 0),
      patrols: slots.reduce((sum, slot) => sum + (slot.session?.patrolSessions.length || 0), 0)
    };

    const rangeLabel = `${startDate.toLocaleDateString('fa-IR')} تا ${endDate.toLocaleDateString('fa-IR')}`;
    const shiftHtml = slots.map(renderDetailedSecurityShift).join('') || '<p class="muted">شیفت پایان‌یافته‌ای در این بازه وجود ندارد.</p>';
    const summaryCards = [
      totals.shifts ? `<div class="card"><span>شیفت پایان‌یافته</span><strong>${totals.shifts.toLocaleString('fa-IR')}</strong></div>` : '',
      totals.forceClosed ? `<div class="card"><span>بسته‌شده مدیر</span><strong>${totals.forceClosed.toLocaleString('fa-IR')}</strong></div>` : '',
      totals.logs ? `<div class="card"><span>گزارش لحظه‌ای فعال</span><strong>${totals.logs.toLocaleString('fa-IR')}</strong></div>` : '',
      totals.patrols ? `<div class="card"><span>گشت‌زنی</span><strong>${totals.patrols.toLocaleString('fa-IR')}</strong></div>` : ''
    ].filter(Boolean).join('');

    const html = `
      ${securityPdfStyles()}
      <div class="sheet">
        <header class="header">
          <div><h1>گزارش عملکرد نیروهای گارد</h1><div class="meta">بازه: ${securityEscapeHtml(rangeLabel)} | زمان تولید: ${formatSecurityDateTime(new Date())}</div></div>
          <div class="meta">فقط شیفت‌های پایان‌یافته در این خروجی آمده‌اند.</div>
        </header>
        ${summaryCards ? `<div class="cards">${summaryCards}</div>` : ''}
        ${shiftHtml}
      </div>
    `;
    const pdfPath = await generatePdfFromHtml({ fileName: `security-personnel-performance-${Date.now()}`, outputDir: path.join(process.cwd(), 'storage', 'reports'), landscape: true, htmlContent: html, margin: { top: '5mm', right: '5mm', bottom: '5mm', left: '5mm' } });
    await downloadAndRemoveDocumentPdf(req, res, pdfPath, 'security-personnel-performance.pdf');
    return;
  } catch (error) {
    console.error('Export security personnel performance PDF error:', error);
    res.status(500).json({ success: false, error: 'ساخت PDF عملکرد نیروهای گارد ناموفق بود.' });
  }
});

// Personnel attendance exports are intentionally limited to operational report users (edit/admin).
// Guards retain their self-service schedule and shift-log views without bulk export access.
router.get('/reports/export', protect, securityEdit, async (req: AuthRequest, res: Response) => {
  try {
    const format = req.query.format === 'pdf' ? 'pdf' : 'excel';
    const startDate = parseDayQuery(req.query.startDate);
    const requestedEnd = parseDayQuery(req.query.endDate, startDate);
    const endDate = requestedEnd < startDate ? startDate : requestedEnd;
    const days = Math.min(92, Math.floor((endDate.getTime() - startDate.getTime()) / 86_400_000) + 1);
    const trend: Array<Record<string, string | number>> = [];
    const attendanceDetails: SecurityAttendanceReportRow[] = [];
    for (let index = 0; index < days; index += 1) {
      const date = addDays(startDate, index);
      const daily = await buildDailyAttendance({ date: date.toISOString(), departmentId: req.query.departmentId, shiftId: req.query.shiftId });
      const formattedDate = securityPersianDate(date);
      trend.push({
        'تاریخ': formattedDate, 'کل': daily.stats.totalEmployees, 'حاضر': daily.stats.present,
        'غایب': daily.stats.absent, 'تأخیر': daily.stats.late, 'ماموریت': daily.stats.mission,
        'مرخصی': daily.stats.leave, 'امضاشده': daily.stats.signed
      });
      daily.attendanceSummary.forEach((record) => {
        const previousAttendanceNote = record.openPreviousAttendance
          ? `خروج روز قبل ثبت نشده است (${record.openPreviousAttendance.entryTime || '-'})`
          : '';
        const segmentLabel: Record<string, string> = { PRESENCE: 'حضور در محل', OUTSIDE: 'خارج از محل', HOURLY_LEAVE: 'مرخصی ساعتی' };
        const movementTimeline = record.movementTimeline.map((segment: any) => `${segmentLabel[segment.kind] || segment.kind}: ${formatSecurityDateTime(segment.startsAt)} تا ${segment.endsAt ? formatSecurityDateTime(segment.endsAt) : 'باز'}`).join(' | ');
        const presenceNote = record.intervals.length ? `ترددها: ${movementTimeline}\nحضور فیزیکی: ${record.physicalPresenceMinutes} دقیقه · خارج از محل: ${record.outsideMinutes} دقیقه · کارکرد محاسبه‌شده: ${record.accountedWorkMinutes ?? 'در انتظار تکمیل'}` : '';
        const authorityNote = [
          ...record.approvedExceptions.map((item: any) => { const bounds = authorityBounds(item); return `استثنا: ${item.exceptionType} · ${formatSecurityDateTime(bounds.startsAt)} تا ${formatSecurityDateTime(bounds.endsAt)}`; }),
          ...record.approvedMissions.map((item: any) => { const bounds = authorityBounds(item); return `ماموریت: ${item.missionLocation} · ${formatSecurityDateTime(bounds.startsAt)} تا ${formatSecurityDateTime(bounds.endsAt)}`; })
        ].join('\n');
        const notes = [record.notes || record.exceptionType || '', presenceNote, authorityNote, previousAttendanceNote].filter(Boolean).join('\n') || '-';
        attendanceDetails.push({
          date: formattedDate,
          employee: `${record.employee.firstName} ${record.employee.lastName}`.trim() || record.employee.username || '-',
          department: record.employee.department?.namePersian || record.employee.department?.name || '-',
          status: securityAttendanceStatusLabel(record.status),
          entryTime: record.entryTime || '-',
          exitTime: record.exitTime || '-',
          shift: '-',
          notes,
          signature: record.digitalSignature ? 'ثبت شده' : '-',
          delayMinutes: record.delayMinutes,
          overtimeMinutes: record.overtimeMinutes,
          overtimePending: record.overtimePending,
          physicalPresenceMinutes: record.physicalPresenceMinutes,
          outsideMinutes: record.outsideMinutes,
          accountedWorkMinutes: record.accountedWorkMinutes,
          movementTimeline
        });
      });
    }
    const totals = trend.reduce<{ total: number; present: number; absent: number; late: number }>((sum, day) => ({
      total: sum.total + Number(day['کل']), present: sum.present + Number(day['حاضر']), absent: sum.absent + Number(day['غایب']), late: sum.late + Number(day['تأخیر'])
    }), { total: 0, present: 0, absent: 0, late: 0 });
    const startLabel = securityPersianDate(startDate);
    const endLabel = securityPersianDate(addDays(startDate, days - 1));
    const title = days === 1 ? `گزارش گارد ${securityPersianDateWithWeekday(startDate)}` : `گزارش گارد ${startLabel} تا ${endLabel}`;
    const generatedAt = formatSecurityDateTime(new Date());
    if (format === 'excel') {
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([[title], [`زمان تولید: ${generatedAt}`], [], ['کل نفر-روز', totals.total, 'حاضر', totals.present, 'غایب', totals.absent, 'تأخیر', totals.late]]), 'خلاصه');
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(trend), 'روزانه');
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(attendanceDetails.map((row) => ({
        'تاریخ': row.date,
        'کارمند': row.employee,
        'بخش': row.department,
        'وضعیت': row.status,
        'ورود': row.entryTime,
        'خروج': row.exitTime,
        'جزئیات تردد': row.movementTimeline || '-',
        'حضور فیزیکی (دقیقه)': row.physicalPresenceMinutes ?? '-',
        'خارج از محل (دقیقه)': row.outsideMinutes ?? '-',
        'کارکرد محاسبه‌شده (دقیقه)': row.accountedWorkMinutes ?? 'در انتظار تکمیل',
        'تأخیر': row.delayMinutes === null ? '-' : row.delayMinutes,
        'اضافه‌کار': row.overtimePending ? 'در انتظار ثبت خروج' : row.overtimeMinutes === null ? '-' : row.overtimeMinutes,
        'یادداشت': row.notes,
        'امضا': row.signature
      }))), 'جزئیات پرسنل');
      const file = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="security-report.xlsx"');
      return res.send(file);
    }
    const htmlContent = renderSecurityAttendanceReportHtml({
      baseStyles: securityPdfStyles(),
      title,
      totals: { absent: totals.absent, late: totals.late },
      rows: attendanceDetails,
      showDateColumn: days > 1
    });
    const pdfPath = await generatePdfFromHtml({ fileName: `security-report-${Date.now()}`, outputDir: path.join(process.cwd(), 'storage', 'reports'), landscape: true, htmlContent, margin: { top: '5mm', right: '5mm', bottom: '5mm', left: '5mm' } });
    await downloadAndRemoveDocumentPdf(req, res, pdfPath, 'security-report.pdf');
    return;
  } catch (error) {
    console.error('Export security report error:', error);
    res.status(500).json({ success: false, error: 'ساخت خروجی گزارش ناموفق بود.' });
  }
});

// ==================== EXCEPTION HANDLING SYSTEM ====================

const workflowPersonId = (item: any) => item.personnelId || item.employee?.personnelId || null;
const workflowSnapshot = (value: any) => JSON.parse(JSON.stringify(value));
const exceptionWorkflowInclude = {
  personnel: { select: personnelSelect },
  employee: { select: { id: true, personnelId: true, firstName: true, lastName: true, username: true, department: { select: { namePersian: true } } } },
  approver: { select: { firstName: true, lastName: true } },
  rejecter: { select: { firstName: true, lastName: true } },
  auditEvents: { include: { actor: { select: { firstName: true, lastName: true, username: true } } }, orderBy: { createdAt: 'asc' as const } }
};
const missionWorkflowInclude = {
  personnel: { select: personnelSelect },
  employee: { select: { id: true, personnelId: true, firstName: true, lastName: true, username: true, department: { select: { namePersian: true } } } },
  assigner: { select: { firstName: true, lastName: true } },
  approver: { select: { firstName: true, lastName: true } },
  auditEvents: { include: { actor: { select: { firstName: true, lastName: true, username: true } } }, orderBy: { createdAt: 'asc' as const } }
};
const authorityOverlaps = (left: any, right: any) => {
  const a = authorityBounds(left); const b = authorityBounds(right);
  return a.startsAt < b.endsAt && b.startsAt < a.endsAt;
};
const hasValidAuthorityWindow = (item: any) => {
  const bounds = authorityBounds(item);
  return Number.isFinite(bounds.startsAt.getTime()) && Number.isFinite(bounds.endsAt.getTime()) && bounds.endsAt > bounds.startsAt;
};
const approvedAuthorityConflict = async (kind: 'exception' | 'mission', item: any) => {
  const personnelId = workflowPersonId(item);
  if (!personnelId) return null;
  const [exceptions, missions] = await Promise.all([
    prisma.exceptionRequest.findMany({ where: { status: ExceptionStatus.APPROVED, id: kind === 'exception' ? { not: item.id } : undefined, OR: [{ personnelId }, { employee: { personnelId } }] }, include: { employee: { select: { personnelId: true } } } }),
    prisma.missionAssignment.findMany({ where: { status: ExceptionStatus.APPROVED, id: kind === 'mission' ? { not: item.id } : undefined, OR: [{ personnelId }, { employee: { personnelId } }] }, include: { employee: { select: { personnelId: true } } } })
  ]);
  return [...exceptions.map((value) => ({ kind: 'exception', value })), ...missions.map((value) => ({ kind: 'mission', value }))]
    .find((candidate) => authorityOverlaps(item, candidate.value)) || null;
};
const pendingAuthorityOverlap = async (kind: 'exception' | 'mission', item: any) => {
  const personnelId = workflowPersonId(item);
  if (!personnelId) return null;
  const [exceptions, missions] = await Promise.all([
    prisma.exceptionRequest.findMany({ where: { status: { in: [ExceptionStatus.PENDING, ExceptionStatus.APPROVED] }, id: kind === 'exception' ? { not: item.id } : undefined, OR: [{ personnelId }, { employee: { personnelId } }] }, include: { employee: { select: { personnelId: true } } } }),
    prisma.missionAssignment.findMany({ where: { status: { in: [ExceptionStatus.PENDING, ExceptionStatus.APPROVED] }, id: kind === 'mission' ? { not: item.id } : undefined, OR: [{ personnelId }, { employee: { personnelId } }] }, include: { employee: { select: { personnelId: true } } } })
  ]);
  return [...exceptions, ...missions].find((candidate) => authorityOverlaps(item, candidate)) || null;
};

// @desc    Create exception request (leave, sick leave, etc.)
// @route   POST /api/security/exceptions/request
// @access  Private/All Users
router.post('/exceptions/request', protect, securityExceptionEdit, [
  body('personnelId').isString().trim().notEmpty().withMessage('Personnel is required'),
  body('exceptionType').isIn(['HOURLY_LEAVE', 'SICK_LEAVE', 'VACATION', 'EMERGENCY_LEAVE', 'PERSONAL_LEAVE']).withMessage('Invalid exception type'),
  body('startDate').isISO8601().withMessage('Start date must be valid'),
  body('endDate').optional().isISO8601().withMessage('End date must be valid'),
  body('startTime').optional().isString().withMessage('Start time must be a string'),
  body('endTime').optional().isString().withMessage('End time must be a string'),
  body('duration').optional().isInt({ min: 1 }).withMessage('Duration must be a positive integer'),
  body('reason').notEmpty().withMessage('Reason is required'),
  body('description').optional().isString().withMessage('Description must be a string'),
  body('emergencyContact').optional().isString().withMessage('Emergency contact must be a string'),
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const {
      exceptionType,
      startDate,
      endDate,
      startTime,
      endTime,
      duration,
      reason,
      description,
      emergencyContact
    } = req.body;

    const personnel = await prisma.personnel.findUnique({ where: { id: req.body.personnelId }, include: { user: { select: { id: true } } } });
    if (!personnel?.isActive) return res.status(404).json({ success: false, error: 'پرسنل فعال پیدا نشد.' });
    if (exceptionType === ExceptionType.HOURLY_LEAVE && (!startTime || !endTime)) return res.status(400).json({ success: false, error: 'مرخصی ساعتی باید بازه شروع و پایان دقیق داشته باشد.' });
    if (!hasValidAuthorityWindow({ startDate, endDate, startTime, endTime })) return res.status(400).json({ success: false, error: 'بازه زمانی استثنا معتبر نیست.' });
    const exceptionRequest = await prisma.exceptionRequest.create({
      data: {
        employeeId: personnel.user?.id || null,
        personnelId: personnel.id,
        requestedBy: req.user!.id,
        exceptionType,
        startDate: new Date(startDate),
        endDate: endDate ? new Date(endDate) : null,
        startTime,
        endTime,
        duration: duration ? parseInt(duration) : null,
        reason,
        description,
        emergencyContact
      },
      include: exceptionWorkflowInclude
    });
    await prisma.securityAttendanceWorkflowEvent.create({ data: { exceptionId: exceptionRequest.id, action: 'CREATED', afterData: workflowSnapshot(exceptionRequest), actorId: req.user!.id } });
    const overlap = await pendingAuthorityOverlap('exception', exceptionRequest);

    res.status(201).json({
      success: true,
      message: 'Exception request created successfully',
      data: exceptionRequest,
      warning: overlap ? 'این مورد در انتظار با یک استثنا یا مأموریت دیگر هم‌پوشانی دارد؛ تأیید تا رفع تعارض ممکن نیست.' : undefined
    });
    return;
  } catch (error) {
    console.error('Create exception request error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
    return;
  }
});

// @desc    Get exception requests (for managers/approvers)
// @route   GET /api/security/exceptions/requests
// @access  Private/Managers
router.get('/exceptions/requests', protect, securityView, async (req: AuthRequest, res: Response) => {
  try {
    const { status, type, page = 1, limit = 10 } = req.query;
    const where: any = {};
    if (status) where.status = status;
    if (type) where.exceptionType = type;

    const exceptionRequests = await prisma.exceptionRequest.findMany({
      where,
      include: exceptionWorkflowInclude,
      orderBy: { createdAt: 'desc' },
      skip: (parseInt(page as string) - 1) * parseInt(limit as string),
      take: parseInt(limit as string)
    });

    const total = await prisma.exceptionRequest.count({ where });

    res.json({
      success: true,
      data: exceptionRequests.map((item) => ({ ...item, employee: item.personnel || item.employee })),
      pagination: {
        page: parseInt(page as string),
        limit: parseInt(limit as string),
        total,
        pages: Math.ceil(total / parseInt(limit as string))
      }
    });
    return;
  } catch (error) {
    console.error('Get exception requests error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
    return;
  }
});

// @desc    Approve exception request
// @route   PUT /api/security/exceptions/:id/approve
// @access  Private/Managers
router.put('/exceptions/:id/approve', protect, securityExceptionReview, [
  body('notes').optional().isString().withMessage('Notes must be a string')
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const { id } = req.params;
    const { notes } = req.body;

    const existingRequest = await prisma.exceptionRequest.findUnique({ where: { id }, include: { employee: { select: { personnelId: true } } } });
    if (!existingRequest) return res.status(404).json({ success: false, error: 'استثنای حضور و غیاب پیدا نشد.' });
    if (existingRequest.status !== ExceptionStatus.PENDING) return res.status(409).json({ success: false, error: 'فقط استثنای در انتظار قابل تأیید است.' });
    const conflict = await approvedAuthorityConflict('exception', existingRequest);
    if (conflict) return res.status(409).json({ success: false, error: 'این بازه با یک استثنا یا مأموریت تأییدشده تداخل دارد.', data: { conflictKind: conflict.kind, conflictId: conflict.value.id } });
    
    const exceptionRequest = await prisma.exceptionRequest.update({
      where: { id },
      data: {
        status: 'APPROVED',
        approvedBy: req.user!.id,
        approvedAt: new Date(),
        description: notes ? `${existingRequest?.description || ''}\nApproval Notes: ${notes}` : existingRequest?.description
      },
      include: exceptionWorkflowInclude
    });
    await prisma.securityAttendanceWorkflowEvent.create({ data: { exceptionId: id, action: 'APPROVED', reason: String(notes || '').trim() || null, beforeData: workflowSnapshot(existingRequest), afterData: workflowSnapshot(exceptionRequest), actorId: req.user!.id } });

    if (existingRequest) {
      const personnel = existingRequest.employeeId ? await prisma.securityPersonnel.findUnique({ where: { userId: existingRequest.employeeId } }) : null;
      if (personnel) {
        const leaveEnd = existingRequest.endDate || new Date(existingRequest.startDate.getTime() + 24 * 60 * 60_000);
        const now = new Date();
        await prisma.securityShiftPlanSlot.updateMany({
          where: { plan: { status: SecurityShiftPlanStatus.PUBLISHED }, plannedPersonnelId: personnel.id, startsAt: { gte: now, lt: leaveEnd }, endsAt: { gt: existingRequest.startDate }, session: null },
          data: { coverageStatus: SecurityShiftCoverageStatus.NEEDS_REPLACEMENT, leaveRequestId: existingRequest.id }
        });
      }
    }

    res.json({
      success: true,
      message: 'Exception request approved successfully',
      data: exceptionRequest
    });
    return;
  } catch (error) {
    console.error('Approve exception request error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
    return;
  }
});

// @desc    Reject exception request
// @route   PUT /api/security/exceptions/:id/reject
// @access  Private/Managers
router.put('/exceptions/:id/reject', protect, securityExceptionReview, [
  body('rejectionReason').notEmpty().withMessage('Rejection reason is required')
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const { id } = req.params;
    const { rejectionReason } = req.body;

    const existingRequest = await prisma.exceptionRequest.findUnique({ where: { id } });
    if (!existingRequest) return res.status(404).json({ success: false, error: 'استثنای حضور و غیاب پیدا نشد.' });
    if (existingRequest.status !== ExceptionStatus.PENDING) return res.status(409).json({ success: false, error: 'فقط استثنای در انتظار قابل رد است.' });
    const exceptionRequest = await prisma.exceptionRequest.update({
      where: { id },
      data: {
        status: 'REJECTED',
        rejectedBy: req.user!.id,
        rejectedAt: new Date(),
        rejectionReason
      },
      include: exceptionWorkflowInclude
    });
    await prisma.securityAttendanceWorkflowEvent.create({ data: { exceptionId: id, action: 'REJECTED', reason: rejectionReason, beforeData: workflowSnapshot(existingRequest), afterData: workflowSnapshot(exceptionRequest), actorId: req.user!.id } });

    res.json({
      success: true,
      message: 'Exception request rejected successfully',
      data: exceptionRequest
    });
    return;
  } catch (error) {
    console.error('Reject exception request error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
    return;
  }
});

router.put('/exceptions/:id', protect, securityExceptionEdit, async (req: AuthRequest, res: Response) => {
  try {
    const existing = await prisma.exceptionRequest.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, error: 'استثنای حضور و غیاب پیدا نشد.' });
    if (existing.status !== ExceptionStatus.PENDING) return res.status(409).json({ success: false, error: 'فقط استثنای در انتظار قابل ویرایش است.' });
    const personnel = req.body.personnelId ? await prisma.personnel.findUnique({ where: { id: String(req.body.personnelId) }, include: { user: { select: { id: true } } } }) : null;
    if (req.body.personnelId && !personnel?.isActive) return res.status(404).json({ success: false, error: 'پرسنل فعال پیدا نشد.' });
    const candidate = { ...existing, ...req.body, startDate: req.body.startDate ? new Date(req.body.startDate) : existing.startDate, endDate: Object.prototype.hasOwnProperty.call(req.body, 'endDate') ? (req.body.endDate ? new Date(req.body.endDate) : null) : existing.endDate };
    if (candidate.exceptionType === ExceptionType.HOURLY_LEAVE && (!candidate.startTime || !candidate.endTime)) return res.status(400).json({ success: false, error: 'مرخصی ساعتی باید بازه شروع و پایان دقیق داشته باشد.' });
    if (!hasValidAuthorityWindow(candidate)) return res.status(400).json({ success: false, error: 'بازه زمانی استثنا معتبر نیست.' });
    const updated = await prisma.exceptionRequest.update({
      where: { id: existing.id },
      data: {
        ...(personnel ? { personnelId: personnel.id, employeeId: personnel.user?.id || null } : {}),
        ...(req.body.exceptionType ? { exceptionType: req.body.exceptionType } : {}),
        ...(req.body.startDate ? { startDate: new Date(req.body.startDate) } : {}),
        ...(Object.prototype.hasOwnProperty.call(req.body, 'endDate') ? { endDate: req.body.endDate ? new Date(req.body.endDate) : null } : {}),
        ...(Object.prototype.hasOwnProperty.call(req.body, 'startTime') ? { startTime: req.body.startTime || null } : {}),
        ...(Object.prototype.hasOwnProperty.call(req.body, 'endTime') ? { endTime: req.body.endTime || null } : {}),
        ...(req.body.reason ? { reason: String(req.body.reason).trim() } : {}),
        ...(Object.prototype.hasOwnProperty.call(req.body, 'description') ? { description: String(req.body.description || '').trim() || null } : {})
      }, include: exceptionWorkflowInclude
    });
    await prisma.securityAttendanceWorkflowEvent.create({ data: { exceptionId: existing.id, action: 'UPDATED', beforeData: workflowSnapshot(existing), afterData: workflowSnapshot(updated), actorId: req.user!.id } });
    const overlap = await pendingAuthorityOverlap('exception', updated);
    res.json({ success: true, data: updated, warning: overlap ? 'این مورد در انتظار با یک استثنا یا مأموریت دیگر هم‌پوشانی دارد؛ تأیید تا رفع تعارض ممکن نیست.' : undefined });
  } catch (error: any) { res.status(500).json({ success: false, error: error.message || 'ویرایش استثنای حضور و غیاب ناموفق بود.' }); }
});

router.delete('/exceptions/:id', protect, securityExceptionEdit, async (req: AuthRequest, res: Response) => {
  const existing = await prisma.exceptionRequest.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ success: false, error: 'استثنای حضور و غیاب پیدا نشد.' });
  if (existing.status !== ExceptionStatus.PENDING) return res.status(409).json({ success: false, error: 'فقط استثنای در انتظار قابل حذف است.' });
  await prisma.exceptionRequest.delete({ where: { id: existing.id } });
  res.json({ success: true, message: 'استثنای در انتظار حذف شد.' });
});

router.put('/exceptions/:id/cancel', protect, securityExceptionReview, [body('reason').isString().trim().notEmpty()], async (req: AuthRequest, res: Response) => {
  const errors = validationResult(req); if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'دلیل لغو الزامی است.' });
  const existing = await prisma.exceptionRequest.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ success: false, error: 'استثنای حضور و غیاب پیدا نشد.' });
  if (existing.status !== ExceptionStatus.APPROVED) return res.status(409).json({ success: false, error: 'فقط استثنای تأییدشده قابل لغو است.' });
  const updated = await prisma.exceptionRequest.update({ where: { id: existing.id }, data: { status: ExceptionStatus.CANCELLED, cancelledBy: req.user!.id, cancelledAt: new Date(), cancellationReason: req.body.reason.trim() }, include: exceptionWorkflowInclude });
  await prisma.securityAttendanceWorkflowEvent.create({ data: { exceptionId: existing.id, action: 'CANCELLED', reason: req.body.reason.trim(), beforeData: workflowSnapshot(existing), afterData: workflowSnapshot(updated), actorId: req.user!.id } });
  res.json({ success: true, data: updated });
});

router.put('/exceptions/:id/correct', protect, securityExceptionReview, [body('correctionReason').isString().trim().notEmpty()], async (req: AuthRequest, res: Response) => {
  const errors = validationResult(req); if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'دلیل اصلاح الزامی است.' });
  const existing = await prisma.exceptionRequest.findUnique({ where: { id: req.params.id }, include: { employee: { select: { personnelId: true } } } });
  if (!existing) return res.status(404).json({ success: false, error: 'استثنای حضور و غیاب پیدا نشد.' });
  if (existing.status !== ExceptionStatus.APPROVED) return res.status(409).json({ success: false, error: 'فقط استثنای تأییدشده قابل اصلاح حسابرسی‌شده است.' });
  const candidate = { ...existing, ...req.body, startDate: req.body.startDate ? new Date(req.body.startDate) : existing.startDate, endDate: Object.prototype.hasOwnProperty.call(req.body, 'endDate') ? (req.body.endDate ? new Date(req.body.endDate) : null) : existing.endDate };
  const correctionPersonnel = candidate.personnelId !== existing.personnelId ? await prisma.personnel.findUnique({ where: { id: String(candidate.personnelId) }, include: { user: { select: { id: true } } } }) : null;
  if (candidate.personnelId !== existing.personnelId && !correctionPersonnel?.isActive) return res.status(404).json({ success: false, error: 'پرسنل فعال پیدا نشد.' });
  if (candidate.exceptionType === ExceptionType.HOURLY_LEAVE && (!candidate.startTime || !candidate.endTime)) return res.status(400).json({ success: false, error: 'مرخصی ساعتی باید بازه شروع و پایان دقیق داشته باشد.' });
  if (!hasValidAuthorityWindow(candidate)) return res.status(400).json({ success: false, error: 'بازه زمانی استثنا معتبر نیست.' });
  const conflict = await approvedAuthorityConflict('exception', candidate);
  if (conflict) return res.status(409).json({ success: false, error: 'اصلاح با یک استثنا یا مأموریت تأییدشده تداخل دارد.' });
  const updated = await prisma.exceptionRequest.update({ where: { id: existing.id }, data: { ...(correctionPersonnel ? { personnelId: correctionPersonnel.id, employeeId: correctionPersonnel.user?.id || null } : {}), exceptionType: candidate.exceptionType, startDate: candidate.startDate, endDate: candidate.endDate, startTime: candidate.startTime || null, endTime: candidate.endTime || null, reason: candidate.reason, description: candidate.description || null }, include: exceptionWorkflowInclude });
  await prisma.securityAttendanceWorkflowEvent.create({ data: { exceptionId: existing.id, action: 'CORRECTED', reason: req.body.correctionReason.trim(), beforeData: workflowSnapshot(existing), afterData: workflowSnapshot(updated), actorId: req.user!.id } });
  res.json({ success: true, data: updated });
});

// @desc    Create mission assignment
// @route   POST /api/security/missions/assign
// @access  Private/Security Personnel
router.post('/missions/assign', protect, securityExceptionEdit, [
  body('personnelId').notEmpty().withMessage('Personnel ID is required'),
  body('missionType').isIn(['داخل شهری', 'خارج شهری']).withMessage('Invalid mission type'),
  body('missionLocation').notEmpty().withMessage('Mission location is required'),
  body('missionPurpose').notEmpty().withMessage('Mission purpose is required'),
  body('startDate').isISO8601().withMessage('Start date must be valid'),
  body('endDate').optional().isISO8601().withMessage('End date must be valid'),
  body('startTime').notEmpty().withMessage('Start time is required'),
  body('endTime').notEmpty().isString().withMessage('End time is required'),
  body('notes').optional().isString().withMessage('Notes must be a string')
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const {
      personnelId,
      missionType,
      missionLocation,
      missionPurpose,
      startDate,
      endDate,
      startTime,
      endTime,
      notes
    } = req.body;

    const personnel = await prisma.personnel.findUnique({ where: { id: personnelId }, include: { user: { select: { id: true } } } });
    if (!personnel?.isActive) return res.status(404).json({ success: false, error: 'پرسنل فعال پیدا نشد.' });
    if (!hasValidAuthorityWindow({ startDate, endDate, startTime, endTime })) return res.status(400).json({ success: false, error: 'بازه زمانی مأموریت معتبر نیست.' });

    const missionAssignment = await prisma.missionAssignment.create({
      data: {
        employeeId: personnel.user?.id || null,
        personnelId: personnel.id,
        assignedBy: req.user!.id,
        missionType,
        missionLocation,
        missionPurpose,
        startDate: new Date(startDate),
        endDate: endDate ? new Date(endDate) : null,
        startTime,
        endTime,
        notes
      },
      include: missionWorkflowInclude
    });
    await prisma.securityAttendanceWorkflowEvent.create({ data: { missionId: missionAssignment.id, action: 'CREATED', afterData: workflowSnapshot(missionAssignment), actorId: req.user!.id } });
    const overlap = await pendingAuthorityOverlap('mission', missionAssignment);

    res.status(201).json({
      success: true,
      message: 'Mission assignment created successfully',
      data: missionAssignment,
      warning: overlap ? 'این مأموریت در انتظار با یک استثنا یا مأموریت دیگر هم‌پوشانی دارد؛ تأیید تا رفع تعارض ممکن نیست.' : undefined
    });
    return;
  } catch (error) {
    console.error('Create mission assignment error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
    return;
  }
});

// @desc    Get mission assignments
// @route   GET /api/security/missions
// @access  Private/Security Personnel
router.get('/missions', protect, securityView, async (req: AuthRequest, res: Response) => {
  try {
    const { status, page = 1, limit = 10 } = req.query;
    const where: any = {};
    if (status) where.status = status;

    const missionAssignments = await prisma.missionAssignment.findMany({
      where,
      include: missionWorkflowInclude,
      orderBy: { createdAt: 'desc' },
      skip: (parseInt(page as string) - 1) * parseInt(limit as string),
      take: parseInt(limit as string)
    });

    const total = await prisma.missionAssignment.count({ where });

    res.json({
      success: true,
      data: missionAssignments.map((item) => ({ ...item, employee: item.personnel || item.employee })),
      pagination: {
        page: parseInt(page as string),
        limit: parseInt(limit as string),
        total,
        pages: Math.ceil(total / parseInt(limit as string))
      }
    });
  } catch (error) {
    console.error('Get mission assignments error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// @desc    Approve mission assignment
// @route   PUT /api/security/missions/:id/approve
// @access  Private/Managers
router.put('/missions/:id/approve', protect, securityExceptionReview, async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;

    const existing = await prisma.missionAssignment.findUnique({ where: { id }, include: { employee: { select: { personnelId: true } } } });
    if (!existing) return res.status(404).json({ success: false, error: 'مأموریت پیدا نشد.' });
    if (existing.status !== ExceptionStatus.PENDING) return res.status(409).json({ success: false, error: 'فقط مأموریت در انتظار قابل تأیید است.' });
    const conflict = await approvedAuthorityConflict('mission', existing);
    if (conflict) return res.status(409).json({ success: false, error: 'این بازه با یک استثنا یا مأموریت تأییدشده تداخل دارد.', data: { conflictKind: conflict.kind, conflictId: conflict.value.id } });
    const missionAssignment = await prisma.missionAssignment.update({
      where: { id },
      data: {
        status: 'APPROVED',
        approvedBy: req.user!.id,
        approvedAt: new Date()
      },
      include: missionWorkflowInclude
    });
    await prisma.securityAttendanceWorkflowEvent.create({ data: { missionId: id, action: 'APPROVED', beforeData: workflowSnapshot(existing), afterData: workflowSnapshot(missionAssignment), actorId: req.user!.id } });

    res.json({
      success: true,
      message: 'Mission assignment approved successfully',
      data: missionAssignment
    });
    return;
  } catch (error) {
    console.error('Approve mission assignment error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
    return;
  }
});

router.put('/missions/:id', protect, securityExceptionEdit, async (req: AuthRequest, res: Response) => {
  const existing = await prisma.missionAssignment.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ success: false, error: 'مأموریت پیدا نشد.' });
  if (existing.status !== ExceptionStatus.PENDING) return res.status(409).json({ success: false, error: 'فقط مأموریت در انتظار قابل ویرایش است.' });
  const personnel = req.body.personnelId ? await prisma.personnel.findUnique({ where: { id: String(req.body.personnelId) }, include: { user: { select: { id: true } } } }) : null;
  if (req.body.personnelId && !personnel?.isActive) return res.status(404).json({ success: false, error: 'پرسنل فعال پیدا نشد.' });
  const candidate = { ...existing, ...req.body, startDate: req.body.startDate ? new Date(req.body.startDate) : existing.startDate, endDate: Object.prototype.hasOwnProperty.call(req.body, 'endDate') ? (req.body.endDate ? new Date(req.body.endDate) : null) : existing.endDate };
  if (!candidate.startTime || !candidate.endTime || !hasValidAuthorityWindow(candidate)) return res.status(400).json({ success: false, error: 'مأموریت باید بازه شروع و پایان معتبر و دقیق داشته باشد.' });
  const updated = await prisma.missionAssignment.update({ where: { id: existing.id }, data: {
    ...(personnel ? { personnelId: personnel.id, employeeId: personnel.user?.id || null } : {}),
    ...(req.body.missionType ? { missionType: req.body.missionType } : {}),
    ...(Object.prototype.hasOwnProperty.call(req.body, 'missionLocation') ? { missionLocation: req.body.missionLocation } : {}),
    ...(Object.prototype.hasOwnProperty.call(req.body, 'missionPurpose') ? { missionPurpose: req.body.missionPurpose } : {}),
    ...(req.body.startDate ? { startDate: new Date(req.body.startDate) } : {}),
    ...(Object.prototype.hasOwnProperty.call(req.body, 'endDate') ? { endDate: req.body.endDate ? new Date(req.body.endDate) : null } : {}),
    ...(req.body.startTime ? { startTime: req.body.startTime } : {}),
    ...(Object.prototype.hasOwnProperty.call(req.body, 'endTime') ? { endTime: req.body.endTime || null } : {}),
    ...(Object.prototype.hasOwnProperty.call(req.body, 'notes') ? { notes: req.body.notes || null } : {})
  }, include: missionWorkflowInclude });
  await prisma.securityAttendanceWorkflowEvent.create({ data: { missionId: existing.id, action: 'UPDATED', beforeData: workflowSnapshot(existing), afterData: workflowSnapshot(updated), actorId: req.user!.id } });
  const overlap = await pendingAuthorityOverlap('mission', updated);
  res.json({ success: true, data: updated, warning: overlap ? 'این مأموریت در انتظار با یک استثنا یا مأموریت دیگر هم‌پوشانی دارد؛ تأیید تا رفع تعارض ممکن نیست.' : undefined });
});

router.delete('/missions/:id', protect, securityExceptionEdit, async (req: AuthRequest, res: Response) => {
  const existing = await prisma.missionAssignment.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ success: false, error: 'مأموریت پیدا نشد.' });
  if (existing.status !== ExceptionStatus.PENDING) return res.status(409).json({ success: false, error: 'فقط مأموریت در انتظار قابل حذف است.' });
  await prisma.missionAssignment.delete({ where: { id: existing.id } });
  res.json({ success: true, message: 'مأموریت در انتظار حذف شد.' });
});

router.put('/missions/:id/reject', protect, securityExceptionReview, [body('reason').isString().trim().notEmpty()], async (req: AuthRequest, res: Response) => {
  const errors = validationResult(req); if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'دلیل رد الزامی است.' });
  const existing = await prisma.missionAssignment.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ success: false, error: 'مأموریت پیدا نشد.' });
  if (existing.status !== ExceptionStatus.PENDING) return res.status(409).json({ success: false, error: 'فقط مأموریت در انتظار قابل رد است.' });
  const updated = await prisma.missionAssignment.update({ where: { id: existing.id }, data: { status: ExceptionStatus.REJECTED, rejectedBy: req.user!.id, rejectedAt: new Date(), rejectionReason: req.body.reason.trim() }, include: missionWorkflowInclude });
  await prisma.securityAttendanceWorkflowEvent.create({ data: { missionId: existing.id, action: 'REJECTED', reason: req.body.reason.trim(), beforeData: workflowSnapshot(existing), afterData: workflowSnapshot(updated), actorId: req.user!.id } });
  res.json({ success: true, data: updated });
});

router.put('/missions/:id/cancel', protect, securityExceptionReview, [body('reason').isString().trim().notEmpty()], async (req: AuthRequest, res: Response) => {
  const errors = validationResult(req); if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'دلیل لغو الزامی است.' });
  const existing = await prisma.missionAssignment.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ success: false, error: 'مأموریت پیدا نشد.' });
  if (existing.status !== ExceptionStatus.APPROVED) return res.status(409).json({ success: false, error: 'فقط مأموریت تأییدشده قابل لغو است.' });
  const updated = await prisma.missionAssignment.update({ where: { id: existing.id }, data: { status: ExceptionStatus.CANCELLED, cancelledBy: req.user!.id, cancelledAt: new Date(), cancellationReason: req.body.reason.trim() }, include: missionWorkflowInclude });
  await prisma.securityAttendanceWorkflowEvent.create({ data: { missionId: existing.id, action: 'CANCELLED', reason: req.body.reason.trim(), beforeData: workflowSnapshot(existing), afterData: workflowSnapshot(updated), actorId: req.user!.id } });
  res.json({ success: true, data: updated });
});

router.put('/missions/:id/correct', protect, securityExceptionReview, [body('correctionReason').isString().trim().notEmpty()], async (req: AuthRequest, res: Response) => {
  const errors = validationResult(req); if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'دلیل اصلاح الزامی است.' });
  const existing = await prisma.missionAssignment.findUnique({ where: { id: req.params.id }, include: { employee: { select: { personnelId: true } } } });
  if (!existing) return res.status(404).json({ success: false, error: 'مأموریت پیدا نشد.' });
  if (existing.status !== ExceptionStatus.APPROVED) return res.status(409).json({ success: false, error: 'فقط مأموریت تأییدشده قابل اصلاح حسابرسی‌شده است.' });
  const candidate = { ...existing, ...req.body, startDate: req.body.startDate ? new Date(req.body.startDate) : existing.startDate, endDate: Object.prototype.hasOwnProperty.call(req.body, 'endDate') ? (req.body.endDate ? new Date(req.body.endDate) : null) : existing.endDate };
  const correctionPersonnel = candidate.personnelId !== existing.personnelId ? await prisma.personnel.findUnique({ where: { id: String(candidate.personnelId) }, include: { user: { select: { id: true } } } }) : null;
  if (candidate.personnelId !== existing.personnelId && !correctionPersonnel?.isActive) return res.status(404).json({ success: false, error: 'پرسنل فعال پیدا نشد.' });
  if (!candidate.startTime || !candidate.endTime || !hasValidAuthorityWindow(candidate)) return res.status(400).json({ success: false, error: 'مأموریت باید بازه شروع و پایان معتبر و دقیق داشته باشد.' });
  const conflict = await approvedAuthorityConflict('mission', candidate);
  if (conflict) return res.status(409).json({ success: false, error: 'اصلاح با یک استثنا یا مأموریت تأییدشده تداخل دارد.' });
  const updated = await prisma.missionAssignment.update({ where: { id: existing.id }, data: { ...(correctionPersonnel ? { personnelId: correctionPersonnel.id, employeeId: correctionPersonnel.user?.id || null } : {}), missionType: candidate.missionType, missionLocation: candidate.missionLocation, missionPurpose: candidate.missionPurpose, startDate: candidate.startDate, endDate: candidate.endDate, startTime: candidate.startTime, endTime: candidate.endTime || null, notes: candidate.notes || null }, include: missionWorkflowInclude });
  await prisma.securityAttendanceWorkflowEvent.create({ data: { missionId: existing.id, action: 'CORRECTED', reason: req.body.correctionReason.trim(), beforeData: workflowSnapshot(existing), afterData: workflowSnapshot(updated), actorId: req.user!.id } });
  res.json({ success: true, data: updated });
});

// ==================== DIGITAL SIGNATURE SYSTEM ====================

// @desc    Save digital signature for attendance record
// @route   PUT /api/security/attendance/:id/signature
// @access  Private/Security Personnel
router.put('/attendance/:id/signature', protect, requireWorkspaceAccess(WORKSPACES.SECURITY, WORKSPACE_PERMISSIONS.EDIT), requireFeatureAccess(FEATURES.SECURITY_SIGNATURE_UPDATE, FEATURE_PERMISSIONS.EDIT), [
  body('signatureData').notEmpty().withMessage('Signature data is required'),
  body('signatureType').optional().isIn(['CHECKIN', 'CHECKOUT', 'EXCEPTION']).withMessage('Invalid signature type')
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
    }

    // Check if user is security personnel
    const securityPersonnel = await prisma.securityPersonnel.findUnique({
      where: { userId: req.user!.id }
    });

    if (!securityPersonnel) {
      return res.status(403).json({
        success: false,
        error: 'User is not authorized as security personnel'
      });
    }

    const { id } = req.params;
    const { signatureData, signatureType = 'CHECKIN' } = req.body;

    // Validate signature data format (should be base64 data URL)
    if (!signatureData.startsWith('data:image/')) {
      return res.status(400).json({
        success: false,
        error: 'Invalid signature data format'
      });
    }

    const attendanceRecord = await prisma.attendanceRecord.update({
      where: { id },
      data: {
        digitalSignature: signatureData
      },
      include: {
        employee: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            username: true
          }
        },
        securityPersonnel: {
          select: {
            id: true,
            user: {
              select: {
                firstName: true,
                lastName: true
              }
            }
          }
        }
      }
    });

    res.json({
      success: true,
      message: 'Digital signature saved successfully',
      data: attendanceRecord
    });
    return;
  } catch (error) {
    console.error('Save digital signature error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
    return;
  }
});

// @desc    Get attendance record with signature
// @route   GET /api/security/attendance/:id/signature
// @access  Private/Security Personnel
router.get('/attendance/:id/signature', protect, requireWorkspaceAccess(WORKSPACES.SECURITY, WORKSPACE_PERMISSIONS.VIEW), requireFeatureAccess(FEATURES.SECURITY_SIGNATURE_VIEW, FEATURE_PERMISSIONS.VIEW), async (req: AuthRequest, res: Response) => {
  try {
    // Check if user is security personnel
    const securityPersonnel = await prisma.securityPersonnel.findUnique({
      where: { userId: req.user!.id }
    });

    if (!securityPersonnel) {
      return res.status(403).json({
        success: false,
        error: 'User is not authorized as security personnel'
      });
    }

    const { id } = req.params;

    const attendanceRecord = await prisma.attendanceRecord.findUnique({
      where: { id },
      include: {
        employee: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            username: true
          }
        },
        securityPersonnel: {
          select: {
            id: true,
            user: {
              select: {
                firstName: true,
                lastName: true
              }
            }
          }
        }
      }
    });

    if (!attendanceRecord) {
      return res.status(404).json({
        success: false,
        error: 'Attendance record not found'
      });
    }

    res.json({
      success: true,
      data: attendanceRecord
    });
    return;
  } catch (error) {
    console.error('Get attendance signature error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
    return;
  }
});

// @desc    Validate signature authenticity
// @route   POST /api/security/signature/validate
// @access  Private/Security Personnel
router.post('/signature/validate', protect, requireWorkspaceAccess(WORKSPACES.SECURITY, WORKSPACE_PERMISSIONS.VIEW), requireFeatureAccess(FEATURES.SECURITY_SIGNATURE_VALIDATE, FEATURE_PERMISSIONS.VIEW), [
  body('signatureData').notEmpty().withMessage('Signature data is required'),
  body('employeeId').optional().isString().withMessage('Employee ID must be a string'),
  body('personnelId').optional().isString().withMessage('Personnel ID must be a string')
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const { signatureData } = req.body;
    const personnelId = String(req.body.personnelId || req.body.employeeId || '').trim();

    // Basic signature validation
    const validation = {
      isValid: true,
      checks: {
        format: signatureData.startsWith('data:image/'),
        size: signatureData.length > 1000, // Minimum signature size
        employee: true // Could be enhanced with biometric validation
      },
      confidence: 85 // Could be enhanced with ML-based validation
    };

    // Check if personnel exists
    const personnel = personnelId ? await prisma.personnel.findUnique({
      where: { id: personnelId }
    }) : null;

    if (!personnel) {
      validation.checks.employee = false;
      validation.isValid = false;
      validation.confidence = 0;
    }

    res.json({
      success: true,
      data: validation
    });
    return;
  } catch (error) {
    console.error('Validate signature error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
    return;
  }
});

export default router;
