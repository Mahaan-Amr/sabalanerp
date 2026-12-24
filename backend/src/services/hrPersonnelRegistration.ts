import { Prisma } from '@prisma/client';
import { normalizeApplicantDigits } from './hrCandidateAccess';
import { capacityAt, reconcilePositionCapacity, resolveFoundationStatus, type CapacityAssignment } from './hrOrganizationCapacity';

export class PersonnelRegistrationError extends Error {}

const EXCEPTIONAL_PERSONNEL_SOURCES = new Set(['DATA_MIGRATION', 'HISTORICAL_CORRECTION', 'ORGANIZATIONAL_TRANSFER']);
export const textValue = (value: unknown) => String(value ?? '').trim();
export const nullableText = (value: unknown) => textValue(value) || null;
export const parseDate = (value: unknown, label: string) => {
  const parsed = new Date(String(value || ''));
  if (Number.isNaN(parsed.getTime())) throw new PersonnelRegistrationError(`${label} معتبر نیست.`);
  return parsed;
};
const isValidIranianNationalCode = (value: string) => {
  if (!/^\d{10}$/.test(value) || /^(\d)\1{9}$/.test(value)) return false;
  const check = Number(value[9]);
  const remainder = value.slice(0, 9).split('').reduce((sum, digit, index) => sum + Number(digit) * (10 - index), 0) % 11;
  return check === (remainder < 2 ? remainder : 11 - remainder);
};

export const overlaps = (from: Date, to: Date | null) => ({
  effectiveFrom: { lte: to || new Date('9999-12-31T23:59:59.999Z') },
  OR: [{ effectiveTo: null }, { effectiveTo: { gte: from } }]
});

export const positionInclude = {
  job: true,
  organizationalUnit: true,
  workplace: true,
  costCenter: true,
  supervisorPosition: { select: { id: true, code: true, title: true } },
  capacityChanges: { orderBy: { effectiveAt: 'asc' as const } },
  recruitmentRequests: { orderBy: { effectiveFrom: 'asc' as const } },
  _count: { select: { subordinatePositions: true } }
} as const;

export const performanceAllocation = (value: unknown) => {
  const normalized = normalizeApplicantDigits(String(value ?? '')).trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) throw new PersonnelRegistrationError('درصد تخصیص عملکرد باید با حداکثر دو رقم اعشار وارد شود.');
  const allocation = new Prisma.Decimal(normalized);
  if (allocation.lte(0) || allocation.gt(100)) throw new PersonnelRegistrationError('درصد تخصیص عملکرد باید بیشتر از صفر و حداکثر صد باشد.');
  return allocation;
};

export const createInitialPerformanceResponsibility = async (client: Prisma.TransactionClient, input: {
  assignmentId: string;
  supervisorAssignmentId: string | null;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  allocationPercent: Prisma.Decimal;
  reason: string;
  actorUserId: string;
}) => {
  if (!input.supervisorAssignmentId) return null;
  return client.hrAssignmentPerformanceResponsibility.create({ data: {
    employmentAssignmentId: input.assignmentId,
    supervisorAssignmentId: input.supervisorAssignmentId,
    effectiveFrom: input.effectiveFrom,
    effectiveTo: input.effectiveTo,
    allocationPercent: input.allocationPercent,
    reason: input.reason,
    createdBy: input.actorUserId,
  } });
};

export const validateAssignment = async (client: any, input: {
  relationshipId: string;
  positionId: string;
  type: 'PRIMARY' | 'SECONDARY' | 'ACTING';
  effectiveFrom: Date;
  effectiveTo: Date | null;
  responsibleSupervisorAssignmentId?: string | null;
  excludeAssignmentId?: string;
}) => {
  if (input.effectiveTo && input.effectiveTo < input.effectiveFrom) throw new PersonnelRegistrationError('پایان تخصیص نمی‌تواند پیش از شروع آن باشد.');
  const relationship = await client.hrEmploymentRelationship.findUnique({ where: { id: input.relationshipId }, include: { hiringApplication: { select: { convertedAt: true } } } });
  if (!relationship) throw new PersonnelRegistrationError('رابطه استخدامی پیدا نشد.');
  if (input.effectiveFrom < relationship.effectiveFrom || (relationship.effectiveTo && (!input.effectiveTo || input.effectiveTo > relationship.effectiveTo))) {
    throw new PersonnelRegistrationError('بازه تخصیص باید کاملاً داخل بازه رابطه استخدامی باشد.');
  }
  const position = await client.hrPosition.findUnique({ where: { id: input.positionId }, include: positionInclude });
  const positionLifecycle = position ? await client.hrFoundationLifecycleVersion.findMany({
    where: { entityType: 'POSITION', entityId: input.positionId },
    select: { status: true, effectiveFrom: true, version: true, afterJson: true },
  }) : [];
  if (!position || !resolveFoundationStatus({ baseActive: position.isActive, at: input.effectiveFrom, versions: positionLifecycle })) throw new PersonnelRegistrationError('جایگاه پیدا نشد یا غیرفعال است.');
  const lifecycleCheckpoints = [input.effectiveFrom, ...positionLifecycle
    .map((version: { effectiveFrom: Date }) => version.effectiveFrom)
    .filter((effectiveFrom: Date) => effectiveFrom >= input.effectiveFrom && (!input.effectiveTo || effectiveFrom <= input.effectiveTo))];
  if (lifecycleCheckpoints.some((checkpoint) => !resolveFoundationStatus({ baseActive: position.isActive, at: checkpoint, versions: positionLifecycle }))) {
    throw new PersonnelRegistrationError('بازه تخصیص با دوره غیرفعال جایگاه هم‌پوشانی دارد.');
  }

  if (input.type === 'PRIMARY') {
    const primaryOverlap = await client.hrEmploymentAssignment.findFirst({
      where: {
        employmentRelationshipId: input.relationshipId,
        type: 'PRIMARY',
        ...(input.excludeAssignmentId ? { id: { not: input.excludeAssignmentId } } : {}),
        ...overlaps(input.effectiveFrom, input.effectiveTo)
      }
    });
    if (primaryOverlap) throw new PersonnelRegistrationError('در هر لحظه فقط یک تخصیص اصلی برای فرد مجاز است.');
  }

  if (input.type !== 'ACTING') {
    const occupiedAssignments = await client.hrEmploymentAssignment.findMany({
      where: {
        positionId: input.positionId,
        type: { in: ['PRIMARY', 'SECONDARY'] },
        ...(input.excludeAssignmentId ? { id: { not: input.excludeAssignmentId } } : {}),
        employmentRelationship: { status: { in: ['PLANNED', 'ACTIVE', 'SUSPENDED'] } },
        ...overlaps(input.effectiveFrom, input.effectiveTo)
      },
      select: {
        id: true, type: true, effectiveFrom: true, effectiveTo: true,
        employmentRelationship: { select: { status: true, hiringApplication: { select: { convertedAt: true } } } },
      },
    });
    const commitments: CapacityAssignment[] = occupiedAssignments
      .filter((assignment: any) => !input.effectiveTo || assignment.effectiveFrom <= input.effectiveTo)
      .map((assignment: any) => ({
        id: assignment.id,
        type: assignment.type,
        relationshipStatus: assignment.employmentRelationship.status,
        effectiveFrom: assignment.effectiveFrom,
        effectiveTo: assignment.effectiveTo,
        hireConvertedAt: assignment.employmentRelationship.hiringApplication?.convertedAt ?? null,
      }));
    const candidate: CapacityAssignment = {
      id: input.excludeAssignmentId || 'candidate',
      type: input.type,
      relationshipStatus: relationship.status,
      effectiveFrom: input.effectiveFrom,
      effectiveTo: input.effectiveTo,
      hireConvertedAt: relationship.hiringApplication?.convertedAt ?? null,
    };
    const withinRequestedRange = (value: Date) => value >= input.effectiveFrom && (!input.effectiveTo || value <= input.effectiveTo);
    const checkpoints = [
      input.effectiveFrom,
      ...commitments.map((assignment) => assignment.effectiveFrom).filter(withinRequestedRange),
      ...position.capacityChanges.map((change: { effectiveAt: Date }) => change.effectiveAt).filter(withinRequestedRange),
    ];
    const violatesCapacity = checkpoints.some((checkpoint) => {
      const breakdown = reconcilePositionCapacity({ capacity: capacityAt(position.capacity, position.capacityChanges, checkpoint), active: true, at: checkpoint, assignments: [...commitments, candidate] });
      return breakdown.inUse + breakdown.reservedForStart > breakdown.capacity;
    });
    if (violatesCapacity) throw new PersonnelRegistrationError('ظرفیت این جایگاه در بازه انتخاب‌شده تکمیل است.');
  }

  let supervisorAssignmentId = input.responsibleSupervisorAssignmentId || null;
  if (position.supervisorPositionId) {
    const candidates = await client.hrEmploymentAssignment.findMany({
      where: {
        positionId: position.supervisorPositionId,
        effectiveFrom: { lte: input.effectiveFrom },
        OR: input.effectiveTo
          ? [{ effectiveTo: null }, { effectiveTo: { gte: input.effectiveTo } }]
          : [{ effectiveTo: null }],
        employmentRelationship: {
          status: { in: ['PLANNED', 'ACTIVE', 'SUSPENDED', 'ENDED'] },
          effectiveFrom: { lte: input.effectiveFrom },
          OR: input.effectiveTo ? [{ effectiveTo: null }, { effectiveTo: { gte: input.effectiveTo } }] : [{ effectiveTo: null }],
        }
      },
      select: { id: true }
    });
    if (candidates.length === 1 && !supervisorAssignmentId) supervisorAssignmentId = candidates[0].id;
    if (candidates.length > 1 && !supervisorAssignmentId) supervisorAssignmentId = null;
    if (supervisorAssignmentId && !candidates.some((candidate: { id: string }) => candidate.id === supervisorAssignmentId)) {
      throw new PersonnelRegistrationError('سرپرست انتخاب‌شده در جایگاه سرپرستی و کل بازه مسئولیت فعال نیست.');
    }
  } else if (supervisorAssignmentId) {
    throw new PersonnelRegistrationError('برای جایگاه بدون خط گزارش‌دهی نمی‌توان سرپرست مسئول انتخاب کرد.');
  }
  return { position, supervisorAssignmentId };
};


export class DuplicatePersonnelError extends Error {
  constructor(readonly duplicate: { id: string; firstName: string; lastName: string; employeeNumber: string | null }) {
    super('فردی با نام مشابه وجود دارد؛ پرونده موجود را بررسی کنید و فقط در صورت تفاوت واقعی ثبت را تأیید کنید.');
  }
}

export async function registerPersonnel(
  tx: Prisma.TransactionClient,
  input: Record<string, unknown>,
  actorUserId: string,
  newAccount?: { departmentId: string | null; kind: 'DIRECT_HIRE' | 'EXCEPTIONAL' },
) {
  const firstName = textValue(input.firstName); const lastName = textValue(input.lastName);
  if (!firstName || !lastName) throw new PersonnelRegistrationError('نام و نام خانوادگی الزامی است.');
  // Only the authorized account-creation route can request direct hire.
  const direct = newAccount?.kind === 'DIRECT_HIRE';
  const sourceCategory = direct ? 'DIRECT_HIRE' : textValue(input.sourceCategory);
  const reason = direct ? 'استخدام مستقیم همزمان با ایجاد حساب کاربری' : textValue(input.reason);
  if (!direct && !EXCEPTIONAL_PERSONNEL_SOURCES.has(sourceCategory)) throw new PersonnelRegistrationError('دسته منبع ثبت استثنایی معتبر نیست.');
  if (!direct && reason.length < 10) throw new PersonnelRegistrationError('دلیل ثبت استثنایی باید روشن و حداقل ۱۰ نویسه باشد.');
  const nationalCode = nullableText(normalizeApplicantDigits(input.nationalCode));
  if (nationalCode && !isValidIranianNationalCode(nationalCode)) throw new PersonnelRegistrationError('کد ملی معتبر نیست.');
  const duplicate = await tx.personnel.findFirst({ where: { firstName: { equals: firstName, mode: 'insensitive' }, lastName: { equals: lastName, mode: 'insensitive' } }, select: { id: true, firstName: true, lastName: true, employeeNumber: true } });
  if (duplicate && input.confirmDuplicate !== true) throw new DuplicatePersonnelError(duplicate);
  const effectiveFrom = parseDate(input.effectiveFrom, 'تاریخ شروع');
  const status = input.status === 'PLANNED' ? 'PLANNED' : 'ACTIVE';
  if (status === 'ACTIVE' && effectiveFrom > new Date()) throw new PersonnelRegistrationError('استخدام با تاریخ شروع آینده باید برنامه‌ریزی‌شده باشد.');
  const positionId = textValue(input.positionId); if (!positionId) throw new PersonnelRegistrationError('تخصیص اصلی اولیه الزامی است.');
  const allocation = performanceAllocation(input.performanceAllocationPercent ?? '100');
  const performanceContextReason = textValue(input.performanceContextReason) || 'ثبت خودکار همراه تخصیص سازمانی';
  const personnel = await tx.personnel.create({ data: { firstName, lastName, nationalCode, departmentId: newAccount?.departmentId, employeeNumber: nullableText(normalizeApplicantDigits(input.employeeNumber)), isActive: status === 'ACTIVE' } });
  if (input.userId) {
    const user = await tx.user.findUnique({ where: { id: textValue(input.userId) }, select: { personnelId: true } });
    if (!user || user.personnelId) throw new PersonnelRegistrationError('کاربر انتخاب‌شده پیدا نشد یا قبلاً به پرسنل متصل است.');
    await tx.user.update({ where: { id: textValue(input.userId) }, data: { personnelId: personnel.id } });
  }
  const relationship = await tx.hrEmploymentRelationship.create({ data: { personnelId: personnel.id, status, effectiveFrom, originalStartDate: effectiveFrom, startDateVerified: true, createdBy: actorUserId } });
  const validated = await validateAssignment(tx, { relationshipId: relationship.id, positionId, type: 'PRIMARY', effectiveFrom, effectiveTo: null, responsibleSupervisorAssignmentId: nullableText(input.responsibleSupervisorAssignmentId) });
  const assignment = await tx.hrEmploymentAssignment.create({ data: { employmentRelationshipId: relationship.id, positionId, type: 'PRIMARY', effectiveFrom, organizationalUnitId: validated.position.organizationalUnitId, workplaceId: validated.position.workplaceId, costCenterId: validated.position.costCenterId, responsibleSupervisorAssignmentId: validated.supervisorAssignmentId, performanceAllocationPercent: allocation, createdBy: actorUserId } });
  await createInitialPerformanceResponsibility(tx, { assignmentId: assignment.id, supervisorAssignmentId: validated.supervisorAssignmentId, effectiveFrom, effectiveTo: null, allocationPercent: allocation, reason: performanceContextReason, actorUserId });
  await tx.hrPersonnelAudit.create({ data: {
    personnelId: personnel.id,
    actorUserId,
    eventType: direct ? 'DIRECT_HIRE_REGISTERED' : 'EXCEPTIONAL_PERSONNEL_REGISTERED',
    sourceCategory,
    reason,
    payloadJson: {
      relationshipId: relationship.id,
      positionId,
      status,
      effectiveFrom: effectiveFrom.toISOString(),
      linkedUser: Boolean(newAccount || input.userId)
    }
  } });
  return personnel;
}
