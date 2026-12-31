import type { PartnerLoadingActor } from './partnerSales/fulfillment/loadingAuthority';
import { readPartnerSnapshot } from './partnerSales/authorization/readSnapshot';
import { DriverDeliveryAdmissionError, fenceDeliveryAdmission, readDriverDeliveryBlocks, visibleDriverDeliveryBlocks } from './dispatchDeliveryAdmission';
import { externalDriverBlockers, externalVehicleBlockers, externalOperationalReadiness } from './externalVehicleOperations';
import { HrVehicleError, externalAssignmentScope, lockHrDriverFacts } from './hrVehicleOperations';
import { normalizePlateDigits, requireCompanyPlate } from './companyVehicleEntry';
import { createHash, randomUUID } from 'node:crypto';
import { GuardDriverQueueTurnStatus, GuardDriverSource, Prisma, PrismaClient } from '@prisma/client';
import { normalizeIranianPlate, projectExternalDriverReadiness, projectExternalVehicleReadiness, projectInternalDriverReadiness } from './dispatchMasterDataPolicy';
import { assertCanonicalDispatchCommandAllowed, recordFirstCanonicalAdmission } from './dispatchCutover';
import { preparePartnerLoadingQueueChange, preparePartnerGuardQueueRelease } from './partnerSales/fulfillment/loadingQueue';
import { PartnerLoadingCommandError } from './partnerSales/fulfillment/loadingAuthority';
import type { RevisionRef } from '@sabalanerp/partner-sales-contracts';

const stableValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, stableValue(entry)]));
  }
  return value instanceof Date ? value.toISOString() : value;
};

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(stableValue(value))).digest('hex');
const activeAt = (at: Date) => ({ effectiveFrom: { lte: at }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }] });
type GuardQueueEventType = 'VISIT_LOADINGS_CHANGED' | 'LOADING_DRAFT_SPLIT' | 'PERSONAL_PICKUP_SELECTED' | 'ADMITTED' | 'MADE_AVAILABLE_FOR_LOADING' | 'RESERVED_FOR_LOADING' | 'RESERVATION_RELEASED'
  | 'LOADING_FINALIZED' | 'PHYSICAL_EXIT_RECORDED' | 'MANUAL_OUTAGE_EXIT_REGISTERED' | 'MANAGER_RECORDED_PAST_EXIT'
  | 'RETURNED_TO_GATE_WAITING' | 'RESERVATION_RELEASED_FOR_DEPARTURE' | 'CLOSED_WITHOUT_LOADING'
  | 'RESERVATION_RELEASED_FOR_VOID' | 'VOIDED' | 'FINALIZED_LOADING_CANCELLED'
  | 'PROJECT_RETURN_CANCELLED_WITHOUT_DELIVERY' | 'PROJECT_RETURN_RECEIVED'
  | 'PROJECT_RETURN_TRANSFERRED_TO_LOADING' | 'PROJECT_RETURN_PERSONAL_COMPLETED'
  | 'DELIVERY_PAPER_CONFIRMED' | 'DELIVERY_PAPER_CANCELLED'
  | 'DELIVERY_RECEIPT_RETURNED' | 'DELIVERY_RECEIPT_REOPENED' | 'DELIVERY_RECEIPT_ADMISSION_OVERRIDDEN' | 'DELIVERY_RECEIPT_CODE_VIEWED';

export class GuardQueueConflictError extends Error {}
export class GuardQueueValidationError extends Error {}

type QueueTurnIdentity = {
  driverSource: GuardDriverSource;
  internalDriverId: string | null;
  externalDriverId: string | null;
  companyVehicleId: string | null;
  externalVehicleId: string | null;
  assignmentId: string | null;
  admissionSnapshot?: Prisma.JsonValue;
  loadingId?: string | null;
};

export function customerPickupPhone(snapshot: Prisma.JsonValue | undefined) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  const driver = snapshot.driver;
  if (!driver || typeof driver !== 'object' || Array.isArray(driver)) return null;
  return driver.source === 'CUSTOMER_PICKUP' && typeof driver.phone === 'string' && /^09\d{9}$/.test(driver.phone)
    ? driver.phone : null;
}

export const queueTurnDriverIdentity = (turn: QueueTurnIdentity & { id: string }) =>
  ['CUSTOMER_PICKUP', 'PERSONAL_PICKUP'].includes(turn.driverSource) ? turn.id :
    turn.driverSource === 'INTERNAL' ? turn.internalDriverId : turn.externalDriverId;

export const isGuardQueueTurnCurrentlyReady = async (
  db: Prisma.TransactionClient | PrismaClient,
  turn: QueueTurnIdentity,
  at = new Date(),
) => {
  if (turn.driverSource === 'PERSONAL_PICKUP') {
    const snapshot = turn.admissionSnapshot as Record<string, unknown> | undefined;
    return Boolean(turn.loadingId && snapshot?.kind === 'PERSONAL_PICKUP_SELECTION' && snapshot.loadingId === turn.loadingId);
  }
  if (turn.driverSource === GuardDriverSource.CUSTOMER_PICKUP) return Boolean(customerPickupPhone(turn.admissionSnapshot));
  if (turn.driverSource === GuardDriverSource.INTERNAL) {
    if (!turn.internalDriverId || !turn.companyVehicleId || !turn.assignmentId) return false;
    if (!('$transaction' in db)) await lockHrDriverFacts(db, turn.internalDriverId, at, turn.companyVehicleId);
    const driver = await db.internalDriverProfile.findUnique({ where: { id: turn.internalDriverId }, include: {
      personnel: { include: { hrEmploymentRelationships: { where: { status: 'ACTIVE', ...activeAt(at) }, take: 1 } } },
      eligibilityPeriods: { where: activeAt(at), orderBy: { effectiveFrom: 'desc' }, take: 1 },
      vehicleAssignments: { where: { id: turn.assignmentId, vehicleId: turn.companyVehicleId, ...activeAt(at) }, take: 1, include: { vehicle: { include: { plates: { where: activeAt(at), take: 1 } } } } },
    } });
    const assignment = driver?.vehicleAssignments[0];
    const readiness = driver && projectInternalDriverReadiness({
      personnelActive: driver.personnel.isActive && !driver.personnel.archivedAt,
      activeEmployment: Boolean(driver.personnel.hrEmploymentRelationships[0]), eligible: driver.eligibilityPeriods[0]?.status === 'ELIGIBLE',
      drivingProfileActive: driver.status === 'ACTIVE', licenceNumber: driver.licenceNumber, licenceClass: driver.licenceClass,
      licenceExpiresAt: driver.licenceExpiresAt, assignmentActive: Boolean(assignment),
      assignedVehicleActive: assignment ? assignment.vehicle.status === 'ACTIVE' : null,
      assignedVehicleHasCurrentPlate: assignment ? Boolean(assignment.vehicle.plates[0]) : null,
    }, at);
    return readiness?.status === 'READY';
  }
  if (!turn.externalDriverId || !turn.externalVehicleId) return false;
  try {
    if (!('$transaction' in db)) await lockHrDriverFacts(externalAssignmentScope(db), turn.externalDriverId, at, turn.externalVehicleId);
    await externalOperationalReadiness(db, turn.externalDriverId, turn.externalVehicleId, at);
    return true;
  } catch (error) { if (error instanceof HrVehicleError) return false; throw error; }

};

export const appendQueueEvent = async (tx: Prisma.TransactionClient, input: {
  turnId: string;
  eventType: GuardQueueEventType;
  fromStatus: GuardDriverQueueTurnStatus | null;
  toStatus: GuardDriverQueueTurnStatus;
  actorId: string;
  reason?: string | null;
  payload?: unknown;
}) => {
  await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `GUARD_QUEUE:${input.turnId}`);
  const previous = await tx.guardDriverQueueEvent.findFirst({
    where: { turnId: input.turnId }, orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }], select: { eventHash: true },
  });
  const recordedAt = new Date();
  const payload = stableValue(input.payload || {});
  const reason = input.reason?.trim() || null;
  const previousHash = previous?.eventHash || null;
  const eventHash = digest({
    turnId: input.turnId, eventType: input.eventType, fromStatus: input.fromStatus, toStatus: input.toStatus,
    reason, payload, actorId: input.actorId, recordedAt, previousHash,
  });
  return tx.guardDriverQueueEvent.create({ data: {
    ...input, reason, payload: payload as Prisma.InputJsonValue, recordedAt, previousHash, eventHash,
  } });
};

const buildInternalAdmission = async (tx: Prisma.TransactionClient, driverId: string, actorId: string, admittedAt: Date) => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('HR_VEHICLE_OPERATIONS'))`;
  await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `GUARD_QUEUE:INTERNAL:${driverId}`);
  await lockHrDriverFacts(tx, driverId, admittedAt);
  const driver = await tx.internalDriverProfile.findUnique({ where: { id: driverId }, include: {
    personnel: { include: { hrEmploymentRelationships: { where: { status: 'ACTIVE', ...activeAt(admittedAt) }, orderBy: { effectiveFrom: 'desc' }, take: 1 } } },
    eligibilityPeriods: { where: activeAt(admittedAt), orderBy: { effectiveFrom: 'desc' }, take: 1 },
    vehicleAssignments: { where: activeAt(admittedAt), orderBy: { effectiveFrom: 'desc' }, take: 1, include: { vehicle: { include: { plates: { where: activeAt(admittedAt), orderBy: { effectiveFrom: 'desc' }, take: 1 } } } } },
  } });
  if (!driver) throw new GuardQueueValidationError('Internal driver was not found.');
  const eligibility = driver.eligibilityPeriods[0];
  const employment = driver.personnel.hrEmploymentRelationships[0];
  const assignment = driver.vehicleAssignments[0];
  const plate = assignment?.vehicle.plates[0];
  if (assignment) await lockHrDriverFacts(tx, driverId, admittedAt, assignment.vehicleId);
  const readiness = projectInternalDriverReadiness({
    personnelActive: driver.personnel.isActive && !driver.personnel.archivedAt,
    activeEmployment: Boolean(employment), eligible: eligibility?.status === 'ELIGIBLE', drivingProfileActive: driver.status === 'ACTIVE',
    licenceNumber: driver.licenceNumber, licenceClass: driver.licenceClass, licenceExpiresAt: driver.licenceExpiresAt,
    assignmentActive: Boolean(assignment), assignedVehicleActive: assignment ? assignment.vehicle.status === 'ACTIVE' : null,
    assignedVehicleHasCurrentPlate: assignment ? Boolean(plate) : null,
  }, admittedAt);
  if (readiness.status !== 'READY' || !eligibility || !employment || !assignment || !plate) {
    throw new GuardQueueValidationError(`Internal driver is not currently ready for admission: ${readiness.blockers.join(', ')}`);
  }
  const snapshot = stableValue({
    schemaVersion: 1, admittedAt, actorId,
    driver: {
      source: 'HR_PERSONNEL', id: driver.id, personnelId: driver.personnelId, firstName: driver.personnel.firstName,
      lastName: driver.personnel.lastName, employeeNumber: driver.personnel.employeeNumber,
    },
    vehicle: {
      source: 'COMPANY_FLEET', id: assignment.vehicle.id, fleetCode: assignment.vehicle.fleetCode,
      vehicleType: assignment.vehicle.vehicleType, make: assignment.vehicle.make, model: assignment.vehicle.model, vin: assignment.vehicle.vin,
    },
    plate,
    assignment: { id: assignment.id, effectiveFrom: assignment.effectiveFrom, effectiveTo: assignment.effectiveTo },
    readiness: { status: 'READY', checkedAt: admittedAt, eligibilityPeriodId: eligibility.id, employmentRelationshipId: employment.id },
    documents: [{ type: 'DRIVING_LICENCE', reference: driver.licenceNumber, licenceClass: driver.licenceClass, expiresAt: driver.licenceExpiresAt }],
  });
  return { driver, assignment, snapshot };
};

const buildExternalAdmission = async (tx: Prisma.TransactionClient, driverId: string, vehicleId: string, actorId: string, admittedAt: Date) => {
  const lockKeys = [`GUARD_QUEUE:EXTERNAL_DRIVER:${driverId}`, `GUARD_QUEUE:EXTERNAL_VEHICLE:${vehicleId}`].sort();
  for (const key of lockKeys) await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', key);
  await lockHrDriverFacts(externalAssignmentScope(tx), driverId, admittedAt, vehicleId || undefined);
  const { driver, vehicle, assignment } = await externalOperationalReadiness(tx, driverId, vehicleId || undefined, admittedAt);
  const plate = vehicle.plates.find(p => p.effectiveFrom <= admittedAt && (!p.effectiveTo || p.effectiveTo > admittedAt))!;
  const driverDocument = driver.documents.find((document) => document.documentType === 'DRIVING_LICENCE' && (!document.expiresAt || document.expiresAt > admittedAt))!;
  const vehicleDocument = vehicle.documents.find((document) => document.documentType === 'VEHICLE_REGISTRATION' && (!document.expiresAt || document.expiresAt > admittedAt))!;
  const documents = [
    { id: driverDocument.id, type: driverDocument.documentType, reference: driverDocument.reference, expiresAt: driverDocument.expiresAt, recordedAt: driverDocument.recordedAt },
    { id: vehicleDocument.id, type: vehicleDocument.documentType, reference: vehicleDocument.reference, expiresAt: vehicleDocument.expiresAt, recordedAt: vehicleDocument.recordedAt },
  ];
  const snapshot = stableValue({
    schemaVersion: 1, admittedAt, actorId,
    driver: { source: 'GUARD_EXTERNAL', id: driver.id, firstName: driver.firstName, lastName: driver.lastName, nationalCode: driver.nationalCode, phone: driver.phone },
    vehicle: { source: 'GUARD_EXTERNAL', id: vehicle.id, vehicleType: vehicle.vehicleType },
    plate,
    readiness: { status: 'READY', checkedAt: admittedAt, assignmentId: assignment.id, biometricRequired: true },
    documents,
  });
  return { driver, vehicle, snapshot };
};

const openQueueStatuses: GuardDriverQueueTurnStatus[] = ['WAITING_AT_GATE', 'AVAILABLE_FOR_LOADING', 'RESERVED_FOR_LOADING', 'LOADING_FINALIZED'];

type AdmissionInput = { actorId: string; purpose?: 'PROJECT_RETURN' } & (
  | { source: 'INTERNAL' | 'EXTERNAL'; driverId: string; vehicleId?: string }
  | { source: 'CUSTOMER_PICKUP'; vehicleType: unknown; plate: unknown; phone: unknown }
  | { source: 'PERSONAL_PICKUP'; purpose: 'PROJECT_RETURN'; plate: unknown }
);

const buildAdmission = async (tx: Prisma.TransactionClient, input: AdmissionInput, admittedAt: Date) => {
  if (input.source === 'INTERNAL') {
    const { driver, assignment, snapshot } = await buildInternalAdmission(tx, input.driverId, input.actorId, admittedAt);
    return { snapshot, identity: { internalDriverId: driver.id, companyVehicleId: assignment.vehicleId, assignmentId: assignment.id } };
  }
  if (input.source === 'EXTERNAL') {
    const { driver, vehicle, snapshot } = await buildExternalAdmission(tx, input.driverId, input.vehicleId || '', input.actorId, admittedAt);
    return { snapshot, identity: { externalDriverId: driver.id, externalVehicleId: vehicle.id } };
  }
  if (input.source !== 'CUSTOMER_PICKUP' && input.source !== 'PERSONAL_PICKUP') throw new GuardQueueValidationError('نوع راننده معتبر نیست.');
  const personal = input.source === 'PERSONAL_PICKUP';
  const vehicleType = personal ? 'سواری' : input.vehicleType;
  if (!personal && vehicleType !== 'کامیون' && vehicleType !== 'وانت') throw new GuardQueueValidationError('نوع خودرو را انتخاب کنید.');
  const phone = !personal && typeof input.phone === 'string' ? normalizePlateDigits(input.phone.trim()).replace(/[\s-]/g, '').replace(/^(?:\+98|0098|98)/, '0') : '';
  if (!personal && !/^09\d{9}$/.test(phone)) throw new GuardQueueValidationError('شماره همراه معتبر وارد کنید.');
  let plate: string;
  try { plate = requireCompanyPlate(input.plate); }
  catch (error) { throw new GuardQueueValidationError((error as Error).message); }
  const id = randomUUID();
  const snapshot = {
    schemaVersion: 1, admittedAt, actorId: input.actorId,
    driver: { source: input.source, id, firstName: personal ? 'راننده شخصی' : 'راننده متفرقه', ...(phone ? { phone } : {}) },
    vehicle: { source: input.source, id, vehicleType },
    plate: { plate, normalizedPlate: normalizeIranianPlate(plate) },
    readiness: { status: 'READY', checkedAt: admittedAt },
  };
  return { snapshot, identity: { id } };
};

const admitGuardDriverQueueTurnOnce = async (prisma: PrismaClient, input: AdmissionInput) => prisma.$transaction(async (tx) => {
  await assertCanonicalDispatchCommandAllowed(tx);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('HR_VEHICLE_OPERATIONS'))`;
  const admittedAt = new Date();
  const resolved = await buildAdmission(tx, input, admittedAt);
  if (input.source === 'INTERNAL' || input.source === 'EXTERNAL') {
    const driverKey = `${input.source}:${input.driverId}`;
    await fenceDeliveryAdmission(tx, driverKey);
    const blocks = await readDriverDeliveryBlocks(tx, {
      internal: input.source === 'INTERNAL' ? [input.driverId] : [],
      external: input.source === 'EXTERNAL' ? [input.driverId] : [],
    });
    const blockingExits = blocks.get(driverKey);
    if (input.purpose !== 'PROJECT_RETURN' && blockingExits?.length) throw new DriverDeliveryAdmissionError(blockingExits);
  }
  const projectReturn = input.purpose === 'PROJECT_RETURN';
  const snapshot = stableValue(projectReturn ? { ...(resolved.snapshot as object), purpose: 'PROJECT_RETURN' } : resolved.snapshot) as Prisma.InputJsonObject;
  const plate = snapshot.plate as { plate: string; normalizedPlate?: string };
  const duplicate = await tx.guardDriverQueueTurn.findFirst({ where: {
    status: { in: openQueueStatuses },
    ...(projectReturn || input.source === 'CUSTOMER_PICKUP' ? {} : {
      OR: [{ driverSource: 'CUSTOMER_PICKUP' }, { projectReturnStatus: { not: null } }],
    }),
    AND: [{ OR: [
      { admissionSnapshot: { path: ['plate', 'normalizedPlate'], equals: normalizeIranianPlate(plate.plate) } },
      { admissionSnapshot: { path: ['plate', 'plate'], equals: plate.plate } },
    ] }],
  }, select: { id: true } });
  if (duplicate) throw new GuardQueueConflictError('برای این پلاک پذیرش باز وجود دارد.');
  const integrityHash = digest(snapshot);
  try {
    const turn = await tx.guardDriverQueueTurn.create({ data: {
      driverSource: input.source, ...resolved.identity,
      projectReturnStatus: projectReturn ? 'AWAITING_RECEIPT' : null,
      admittedAt, admittedBy: input.actorId, admissionSnapshot: snapshot, integrityHash,
    } });
    await appendQueueEvent(tx, {
      turnId: turn.id, eventType: 'ADMITTED', fromStatus: null, toStatus: turn.status, actorId: input.actorId,
      payload: { integrityHash, snapshotSchemaVersion: turn.snapshotSchemaVersion, ...(projectReturn ? { purpose: input.purpose } : {}) },
    });
    await recordFirstCanonicalAdmission(tx, input.actorId, turn.id, admittedAt);
    return turn;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new GuardQueueConflictError('This driver or vehicle already has an open canonical queue turn.');
    }
    throw error;
  }
}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

export async function admitGuardDriverQueueTurn(prisma: PrismaClient, input: AdmissionInput) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await admitGuardDriverQueueTurnOnce(prisma, input);
    } catch (error) {
      if (attempt === 3 || !(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2034') throw error;
    }
  }
}

export const makeGuardQueueTurnAvailable = async (prisma: PrismaClient, turnId: string, actorId: string) => prisma.$transaction(async (tx) => {
  await assertCanonicalDispatchCommandAllowed(tx);
  await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `GUARD_QUEUE:${turnId}`);
  const current = await tx.guardDriverQueueTurn.findUnique({ where: { id: turnId } });
  if (!current) throw new GuardQueueValidationError('Canonical queue turn was not found.');
  if (current.projectReturnStatus && (!current.projectReturnReleasedAt || current.driverSource === 'PERSONAL_PICKUP')) {
    throw new GuardQueueConflictError('تردد مرجوعی از گردش مرجوعی پیگیری می‌شود.');
  }
  if (current.status !== GuardDriverQueueTurnStatus.WAITING_AT_GATE) throw new GuardQueueConflictError('Only a turn waiting at the gate can become available for loading.');
  if (current.projectReturnStatus && !await isGuardQueueTurnCurrentlyReady(tx, current)) {
    throw new GuardQueueConflictError('راننده یا خودرو در حال حاضر شرایط بارگیری را ندارد.');
  }
  const changed = await tx.guardDriverQueueTurn.updateMany({
    where: { id: turnId, status: GuardDriverQueueTurnStatus.WAITING_AT_GATE },
    data: { status: GuardDriverQueueTurnStatus.AVAILABLE_FOR_LOADING, availableAt: new Date(), availableBy: actorId },
  });
  if (changed.count !== 1) throw new GuardQueueConflictError('The queue turn changed before availability was recorded.');
  const updated = await tx.guardDriverQueueTurn.findUniqueOrThrow({ where: { id: turnId } });
  await appendQueueEvent(tx, {
    turnId, eventType: 'MADE_AVAILABLE_FOR_LOADING', fromStatus: current.status, toStatus: updated.status, actorId,
    payload: { availableAt: updated.availableAt },
  });
  return updated;
}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

export const reserveGuardQueueTurn = async (prisma: PrismaClient, input: { turnId: string; loadingId: string; actorId: string;
  expected?: RevisionRef; correlationId?: string; reason?: string;
}) => prisma.$transaction(async (tx) => {
  const source = await preparePartnerLoadingQueueChange(tx, input, 'RESERVE');
  if (!source.ok) return { partnerFailure: source.error };
  await assertCanonicalDispatchCommandAllowed(tx);
  for (const key of [`GUARD_QUEUE:${input.turnId}`, `LOGISTICS_LOADING:${input.loadingId}`].sort()) {
    await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', key);
  }
  const [turn, loading] = await Promise.all([
    tx.guardDriverQueueTurn.findUnique({ where: { id: input.turnId } }),
    tx.logisticsLoading.findUnique({ where: { id: input.loadingId } }),
  ]);
  if (!turn) throw new GuardQueueValidationError('Canonical queue turn was not found.');
  if (!loading) throw new GuardQueueValidationError('Loading was not found.');
  if (loading.visitTurnId) throw new GuardQueueConflictError('رانندهٔ این مراجعه قبلاً تعیین شده است.');
  if (loading.status !== 'DRAFT') throw new GuardQueueConflictError('Only a draft loading can reserve a queue turn.');
  if (turn.projectReturnStatus && (!turn.projectReturnReleasedAt || turn.driverSource === 'PERSONAL_PICKUP')) throw new GuardQueueConflictError('راننده در مراجعهٔ مرجوعی است و برای بارگیری در دسترس نیست.');
  if (turn.status !== GuardDriverQueueTurnStatus.AVAILABLE_FOR_LOADING) throw new GuardQueueConflictError('Only an available queue turn can be reserved.');
  if (!await isGuardQueueTurnCurrentlyReady(tx, turn)) throw new GuardQueueConflictError('The admitted driver or vehicle is no longer currently ready for loading.');
  if (turn.driverSource === 'PERSONAL_PICKUP' || await tx.guardDriverQueueTurn.count({ where: { loadingId: loading.id, status: 'RESERVED_FOR_LOADING' } }))
    throw new GuardQueueConflictError('برای هر بارگیری فقط یک راننده قابل انتخاب است.');
  const changed = await tx.guardDriverQueueTurn.updateMany({
    where: { id: turn.id, status: GuardDriverQueueTurnStatus.AVAILABLE_FOR_LOADING, loadingId: null },
    data: { status: GuardDriverQueueTurnStatus.RESERVED_FOR_LOADING, loadingId: loading.id, reservedAt: new Date(), reservedBy: input.actorId },
  });
  if (changed.count !== 1) throw new GuardQueueConflictError('The queue turn was reserved by another command.');
  const updated = await tx.guardDriverQueueTurn.findUniqueOrThrow({ where: { id: turn.id } });
  await appendQueueEvent(tx, {
    turnId: turn.id, eventType: 'RESERVED_FOR_LOADING', fromStatus: turn.status, toStatus: updated.status, actorId: input.actorId,
    payload: { loadingId: loading.id, reservedAt: updated.reservedAt,
      ...(source.value.sourceKind === 'PARTNER_CASE' ? { source: source.value } : {}) },
  });
  return updated;
}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }).then(outcome => {
  if ('partnerFailure' in outcome) throw new PartnerLoadingCommandError(outcome.partnerFailure);
  return outcome;
});

export const releaseGuardQueueReservation = async (prisma: PrismaClient, input: { turnId: string; loadingId: string; actorId: string;
  reason: string; correlationId?: string;
}) => prisma.$transaction(async (tx) => {
  const source = await preparePartnerLoadingQueueChange(tx, input, 'RELEASE');
  if (!source.ok) return { partnerFailure: source.error };
  for (const key of [`GUARD_QUEUE:${input.turnId}`, `LOGISTICS_LOADING:${input.loadingId}`].sort()) {
    await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', key);
  }
  const turn = await tx.guardDriverQueueTurn.findUnique({ where: { id: input.turnId } });
  if (!turn) throw new GuardQueueValidationError('Canonical queue turn was not found.');
  if (turn.status !== GuardDriverQueueTurnStatus.RESERVED_FOR_LOADING || turn.loadingId !== input.loadingId) {
    throw new GuardQueueConflictError('Only the loading that holds this reservation can release it.');
  }
  if (await tx.logisticsLoading.count({ where: { visitTurnId: turn.id, status: { in: ['DRAFT','FINALIZED'] } } }))
    throw new GuardQueueConflictError('ابتدا بارگیری‌های مرتبط این مراجعه را تعیین تکلیف کنید.');
  const reason = input.reason.trim();
  if (!reason) throw new GuardQueueValidationError('A reservation release reason is required.');
  const removedDrafts = await tx.logisticsAllocationDraft.deleteMany({
    where: { queueTurnId: turn.id, loadingId: input.loadingId },
  });
  const changed = await tx.guardDriverQueueTurn.updateMany({
    where: { id: turn.id, status: GuardDriverQueueTurnStatus.RESERVED_FOR_LOADING, loadingId: input.loadingId },
    data: turn.driverSource === 'PERSONAL_PICKUP'
      ? { status: GuardDriverQueueTurnStatus.CLOSED_WITHOUT_LOADING, closedAt: new Date(), closedBy: input.actorId, closureReason: reason }
      : { status: GuardDriverQueueTurnStatus.AVAILABLE_FOR_LOADING, loadingId: null, reservedAt: null, reservedBy: null },
  });
  if (changed.count !== 1) throw new GuardQueueConflictError('The reservation changed before it could be released.');
  const updated = await tx.guardDriverQueueTurn.findUniqueOrThrow({ where: { id: turn.id } });
  await appendQueueEvent(tx, {
    turnId: turn.id, eventType: 'RESERVATION_RELEASED', fromStatus: turn.status, toStatus: updated.status,
    actorId: input.actorId, reason, payload: { loadingId: input.loadingId,
      removedAllocationDraftCount: removedDrafts.count,
      ...(source.value.sourceKind === 'PARTNER_CASE' ? { source: source.value } : {}) },
  });
  return updated;
}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }).then(outcome => {
  if ('partnerFailure' in outcome) throw new PartnerLoadingCommandError(outcome.partnerFailure);
  return outcome;
});

export const returnGuardQueueTurnToWaiting = async (prisma: PrismaClient, input: { turnId: string; actorId: string; reason: string }) => prisma.$transaction(async (tx) => {
  await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `GUARD_QUEUE:${input.turnId}`);
  const turn = await tx.guardDriverQueueTurn.findUnique({ where: { id: input.turnId } });
  if (!turn) throw new GuardQueueValidationError('Canonical queue turn was not found.');
  if (turn.status !== GuardDriverQueueTurnStatus.AVAILABLE_FOR_LOADING) throw new GuardQueueConflictError('Only an available queue turn can return to gate waiting.');
  const reason = input.reason.trim();
  if (!reason) throw new GuardQueueValidationError('A return-to-waiting reason is required.');
  const changed = await tx.guardDriverQueueTurn.updateMany({
    where: { id: turn.id, status: GuardDriverQueueTurnStatus.AVAILABLE_FOR_LOADING },
    data: { status: GuardDriverQueueTurnStatus.WAITING_AT_GATE, availableAt: null, availableBy: null },
  });
  if (changed.count !== 1) throw new GuardQueueConflictError('The queue turn changed before it could return to waiting.');
  const updated = await tx.guardDriverQueueTurn.findUniqueOrThrow({ where: { id: turn.id } });
  await appendQueueEvent(tx, {
    turnId: turn.id, eventType: 'RETURNED_TO_GATE_WAITING', fromStatus: turn.status, toStatus: updated.status,
    actorId: input.actorId, reason, payload: {},
  });
  return updated;
}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

export const closeGuardQueueTurnWithoutLoading = async (prisma: PrismaClient, input: { turnId: string; actorId: string; reason: string }) => prisma.$transaction(async (tx) => {
  const owner = await preparePartnerGuardQueueRelease(tx, input);
  if (!owner.ok) return { partnerFailure: owner.error };
  await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `GUARD_QUEUE:${input.turnId}`);
  let turn = await tx.guardDriverQueueTurn.findUnique({ where: { id: input.turnId } });
  if (!turn) throw new GuardQueueValidationError('Canonical queue turn was not found.');
  if (turn.loadingId !== owner.value.loadingId) throw new GuardQueueConflictError('The queue reservation changed before departure.');
  if (turn.projectReturnStatus && !turn.projectReturnReleasedAt) throw new GuardQueueConflictError('تردد مرجوعی از گردش مرجوعی پیگیری می‌شود.');
  if (turn.driverSource === 'PERSONAL_PICKUP') throw new GuardQueueConflictError('بارگیری شخصی از لجستیک مدیریت می‌شود.');
  const reason = input.reason.trim();
  if (!reason) throw new GuardQueueValidationError('A close-without-loading reason is required.');
  const closableStatuses = new Set<GuardDriverQueueTurnStatus>([
    GuardDriverQueueTurnStatus.WAITING_AT_GATE, GuardDriverQueueTurnStatus.AVAILABLE_FOR_LOADING, GuardDriverQueueTurnStatus.RESERVED_FOR_LOADING,
  ]);
  if (!closableStatuses.has(turn.status)) {
    throw new GuardQueueConflictError('Only a non-finalized physical visit can close without loading.');
  }
  if (turn.status === GuardDriverQueueTurnStatus.RESERVED_FOR_LOADING) {
    if (turn.addingLoading || await tx.logisticsLoading.count({ where: { visitTurnId: turn.id, status: { in: ['DRAFT','FINALIZED'] } } }))
      throw new GuardQueueConflictError('ابتدا بارگیری‌های مرتبط را در لجستیک تعیین تکلیف کنید.');
    if (turn.addingLoading || await tx.logisticsLoading.count({ where: { visitTurnId: turn.id, status: { in: ['DRAFT','FINALIZED'] } } }))
      throw new GuardQueueConflictError('ابتدا بارگیری‌های مرتبط را در لجستیک تعیین تکلیف کنید.');
    const loadingId = turn.loadingId;
    turn = await tx.guardDriverQueueTurn.update({ where: { id: turn.id }, data: {
      status: GuardDriverQueueTurnStatus.AVAILABLE_FOR_LOADING, loadingId: null, reservedAt: null, reservedBy: null,
    } });
    await appendQueueEvent(tx, {
      turnId: turn.id, eventType: 'RESERVATION_RELEASED_FOR_DEPARTURE', fromStatus: GuardDriverQueueTurnStatus.RESERVED_FOR_LOADING,
      toStatus: GuardDriverQueueTurnStatus.AVAILABLE_FOR_LOADING, actorId: input.actorId, reason,
      payload: { loadingId, ...(owner.value.source?.sourceKind === 'PARTNER_CASE' ? { source: owner.value.source } : {}) },
    });
  }
  const fromStatus = turn.status;
  const changed = await tx.guardDriverQueueTurn.updateMany({
    where: { id: turn.id, status: fromStatus },
    data: {
      status: GuardDriverQueueTurnStatus.CLOSED_WITHOUT_LOADING, loadingId: null, availableAt: null, availableBy: null,
      reservedAt: null, reservedBy: null, closedAt: new Date(), closedBy: input.actorId, closureReason: reason,
    },
  });
  if (changed.count !== 1) throw new GuardQueueConflictError('The queue turn changed before departure could be recorded.');
  const updated = await tx.guardDriverQueueTurn.findUniqueOrThrow({ where: { id: turn.id } });
  await appendQueueEvent(tx, {
    turnId: turn.id, eventType: 'CLOSED_WITHOUT_LOADING', fromStatus, toStatus: updated.status,
    actorId: input.actorId, reason, payload: { closedAt: updated.closedAt },
  });
  return updated;
}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }).then(outcome => {
  if ('partnerFailure' in outcome) throw new PartnerLoadingCommandError(outcome.partnerFailure);
  return outcome;
});

export const voidGuardQueueTurn = async (prisma: PrismaClient, input: { turnId: string; actorId: string; reason: string; replacementTurnId?: string }) => prisma.$transaction(async (tx) => {
  const owner = await preparePartnerGuardQueueRelease(tx, input);
  if (!owner.ok) return { partnerFailure: owner.error };
  await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `GUARD_QUEUE:${input.turnId}`);
  let turn = await tx.guardDriverQueueTurn.findUnique({ where: { id: input.turnId } });
  if (!turn) throw new GuardQueueValidationError('Canonical queue turn was not found.');
  if (turn.loadingId !== owner.value.loadingId) throw new GuardQueueConflictError('The queue reservation changed before voiding.');
  if (turn.projectReturnStatus && !turn.projectReturnReleasedAt) throw new GuardQueueConflictError('تردد مرجوعی از گردش مرجوعی پیگیری می‌شود.');
  if (turn.driverSource === 'PERSONAL_PICKUP') throw new GuardQueueConflictError('بارگیری شخصی از لجستیک مدیریت می‌شود.');
  const reason = input.reason.trim();
  if (!reason) throw new GuardQueueValidationError('A void reason is required.');
  const voidableStatuses = new Set<GuardDriverQueueTurnStatus>([
    GuardDriverQueueTurnStatus.WAITING_AT_GATE, GuardDriverQueueTurnStatus.AVAILABLE_FOR_LOADING, GuardDriverQueueTurnStatus.RESERVED_FOR_LOADING,
  ]);
  if (!voidableStatuses.has(turn.status)) throw new GuardQueueConflictError('A finalized, exited, closed, or already voided queue turn cannot be voided.');
  if (input.replacementTurnId) {
    if (input.replacementTurnId === turn.id || !await tx.guardDriverQueueTurn.findUnique({ where: { id: input.replacementTurnId }, select: { id: true } })) {
      throw new GuardQueueValidationError('A valid different replacement queue turn is required.');
    }
  }
  if (turn.status === GuardDriverQueueTurnStatus.RESERVED_FOR_LOADING) {
    const loadingId = turn.loadingId;
    turn = await tx.guardDriverQueueTurn.update({ where: { id: turn.id }, data: {
      status: GuardDriverQueueTurnStatus.AVAILABLE_FOR_LOADING, loadingId: null, reservedAt: null, reservedBy: null,
    } });
    await appendQueueEvent(tx, {
      turnId: turn.id, eventType: 'RESERVATION_RELEASED_FOR_VOID', fromStatus: GuardDriverQueueTurnStatus.RESERVED_FOR_LOADING,
      toStatus: GuardDriverQueueTurnStatus.AVAILABLE_FOR_LOADING, actorId: input.actorId, reason,
      payload: { loadingId, ...(owner.value.source?.sourceKind === 'PARTNER_CASE' ? { source: owner.value.source } : {}) },
    });
  }
  const fromStatus = turn.status;
  const updated = await tx.guardDriverQueueTurn.update({ where: { id: turn.id }, data: {
    status: GuardDriverQueueTurnStatus.VOIDED, loadingId: null, availableAt: null, availableBy: null, reservedAt: null, reservedBy: null,
    voidedAt: new Date(), voidedBy: input.actorId, voidReason: reason, replacementTurnId: input.replacementTurnId || null,
  } });
  await appendQueueEvent(tx, {
    turnId: turn.id, eventType: 'VOIDED', fromStatus, toStatus: updated.status, actorId: input.actorId, reason,
    payload: { voidedAt: updated.voidedAt, replacementTurnId: updated.replacementTurnId },
  });
  return updated;
}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }).then(outcome => {
  if ('partnerFailure' in outcome) throw new PartnerLoadingCommandError(outcome.partnerFailure);
  return outcome;
});

export const listGuardQueueAdmissionOptions = async (prisma: PrismaClient, actor?: PartnerLoadingActor, at = new Date()) => {
  const openTurns = await prisma.guardDriverQueueTurn.findMany({ where: { status: { in: openQueueStatuses } }, select: {
    internalDriverId: true, externalDriverId: true, companyVehicleId: true, externalVehicleId: true,
  } });
  const usedInternalDrivers = new Set(openTurns.map(turn => turn.internalDriverId));
  const usedExternalDrivers = openTurns.flatMap((turn) => turn.externalDriverId ? [turn.externalDriverId] : []);
  const usedCompanyVehicles = openTurns.flatMap((turn) => turn.companyVehicleId ? [turn.companyVehicleId] : []);
  const usedExternalVehicles = openTurns.flatMap((turn) => turn.externalVehicleId ? [turn.externalVehicleId] : []);
  const [internalDrivers, externalDrivers, externalVehicles] = await Promise.all([
    prisma.internalDriverProfile.findMany({ where: { status: { not: 'ARCHIVED' }, personnel: { archivedAt: null } }, include: {
      personnel: { include: { hrEmploymentRelationships: { orderBy: { effectiveFrom: 'desc' } } } },
      eligibilityPeriods: { orderBy: { effectiveFrom: 'desc' } },
      vehicleAssignments: { orderBy: { effectiveFrom: 'desc' }, include: { vehicle: { include: { plates: { orderBy: { effectiveFrom: 'desc' } } } } } },
    }, orderBy: { createdAt: 'asc' } }),
    prisma.externalDriver.findMany({ where: { id: { notIn: usedExternalDrivers } }, include: {
      assignments: { where: activeAt(at) }, biometricEnrollments: { where: { status: "ACTIVE" }, select: { id: true } },
      documents: { orderBy: { recordedAt: 'desc' } },
      externalLinks: { include: { personnel: { include: { hrEmploymentRelationships: true, internalDriverProfile: { include: { eligibilityPeriods: true } } } } } },
    }, orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }] }),
    prisma.externalVehicle.findMany({ where: { id: { notIn: usedExternalVehicles } }, include: {
      documents: { orderBy: { recordedAt: 'desc' } }, plates: { orderBy: { effectiveFrom: 'desc' } },
    }, orderBy: { createdAt: 'asc' } }),
  ]);
  const unavailableInternalDrivers: Array<{
    driverId: string; driverName: string; fleetCode?: string; blockers: string[]; licenceExpiresAt?: Date;
  }> = [];
  const internalAssignments = internalDrivers.flatMap((driver) => {
    const eligibility = driver.eligibilityPeriods.find((period) => period.effectiveFrom <= at && (!period.effectiveTo || period.effectiveTo > at));
    const employment = driver.personnel.hrEmploymentRelationships.find((item) => item.status === 'ACTIVE' && item.effectiveFrom <= at && (!item.effectiveTo || item.effectiveTo > at));
    const assignment = driver.vehicleAssignments.find((item) => item.effectiveFrom <= at && (!item.effectiveTo || item.effectiveTo > at));
    const plate = assignment?.vehicle.plates.find((item) => item.effectiveFrom <= at && (!item.effectiveTo || item.effectiveTo > at));
    const readiness = projectInternalDriverReadiness({
      personnelActive: driver.personnel.isActive && !driver.personnel.archivedAt, activeEmployment: Boolean(employment),
      eligible: eligibility?.status === 'ELIGIBLE', drivingProfileActive: driver.status === 'ACTIVE', licenceNumber: driver.licenceNumber,
      licenceClass: driver.licenceClass, licenceExpiresAt: driver.licenceExpiresAt, assignmentActive: Boolean(assignment),
      assignedVehicleActive: assignment ? assignment.vehicle.status === 'ACTIVE' : null, assignedVehicleHasCurrentPlate: assignment ? Boolean(plate) : null,
    }, at);
    const driverName = `${driver.personnel.firstName} ${driver.personnel.lastName}`.trim();
    // Guard needs an operational referral, without personnel or employment details.
    const blockers = new Set<string>(readiness.blockers.map(reason =>
      reason === 'PERSONNEL_INACTIVE' || reason === 'EMPLOYMENT_INACTIVE' ? 'HR_REVIEW' : reason));
    if (usedInternalDrivers.has(driver.id)) blockers.add('DRIVER_IN_QUEUE');
    else if (assignment && usedCompanyVehicles.includes(assignment.vehicleId)) blockers.add('VEHICLE_IN_QUEUE');
    if (readiness.status !== 'READY' || !assignment || !plate || blockers.size) {
      unavailableInternalDrivers.push({
        driverId: driver.id, driverName, fleetCode: assignment?.vehicle.fleetCode, blockers: [...blockers],
        ...(blockers.has('LICENCE_EXPIRED') && driver.licenceExpiresAt && { licenceExpiresAt: driver.licenceExpiresAt }),
      });
      return [];
    }
    return [{
      driverId: driver.id, vehicleId: assignment.vehicleId, assignmentId: assignment.id,
      driverName, vehicleType: assignment.vehicle.vehicleType,
      fleetCode: assignment.vehicle.fleetCode, plate: plate.plate,
    }];
  });
  const readyExternalVehicles = externalVehicles.flatMap(vehicle => {
    const plate = vehicle.plates.find(p => p.effectiveFrom <= at && (!p.effectiveTo || p.effectiveTo > at));
    return !externalVehicleBlockers(vehicle, at).length && plate ? [{ id: vehicle.id, vehicleType: vehicle.vehicleType, plate: plate.plate }] : [];
  });
  const readyExternalDrivers = externalDrivers.flatMap(driver => {
    const assignment = driver.assignments[0];
    if (externalDriverBlockers(driver, at).length || !driver.biometricEnrollments.length || !assignment || !readyExternalVehicles.some(v => v.id === assignment.vehicleId)) return [];
    return [{ id: driver.id, firstName: driver.firstName, lastName: driver.lastName, vehicleId: assignment.vehicleId, assignmentId: assignment.id }];
  });
  return readPartnerSnapshot(prisma, async tx => {
    const blocks = await readDriverDeliveryBlocks(tx, {
      internal: internalAssignments.map(driver => driver.driverId),
      external: readyExternalDrivers.map(driver => driver.id),
    });
    const caseAccess = new Map<string, boolean>();
    const blockOptions = async (key: string) => {
      const exits = blocks.get(key) ?? [];
      const blockingExits = await visibleDriverDeliveryBlocks(tx, actor, exits, caseAccess);
      return { blockingExits, ...(exits.length > 0 && !blockingExits.length && { deliveryBlocked: true }) };
    };
    const internal: Array<(typeof internalAssignments)[number] & Awaited<ReturnType<typeof blockOptions>>> = [];
    for (const driver of internalAssignments) internal.push({ ...driver, ...await blockOptions(`INTERNAL:${driver.driverId}`) });
    const external: Array<(typeof readyExternalDrivers)[number] & Awaited<ReturnType<typeof blockOptions>>> = [];
    for (const driver of readyExternalDrivers) external.push({ ...driver, ...await blockOptions(`EXTERNAL:${driver.id}`) });
    return { internalAssignments: internal, unavailableInternalDrivers, externalDrivers: external, externalVehicles: readyExternalVehicles };
  });
};
