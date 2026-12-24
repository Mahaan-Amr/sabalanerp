import { longitudinalMetres } from '@sabalanerp/contract-product-graph';
import { usesCentimetrePolicy } from './contractMetres';
import { parseCanonicalProductGraph, projectCanonicalProductGraph } from '@sabalanerp/contract-product-graph';
import {
  canonicalOptimizerDerivedLengthWitness, optimizerQuantityPolicyProvenanceFromAudit,
  reconcileOptimizerDerivedLongitudinalQuantity,
} from './optimizerDerivedQuantityEvidence';
import { exactQuantityText, ExactQuantityDecimal } from './exactQuantity';
import { createHash } from 'node:crypto';
import { Prisma, PrismaClient, type ShipmentQuantityEvidence as PersistedShipmentQuantityEvidence } from '@prisma/client';
import {
  projectShipmentQuantities,
  excessShipmentReturnEvidenceFailure,
  isPhysicalDispatchEvidence,
  MANAGER_RECORDED_PAST_EXIT_SOURCE,
  parseShipmentQuantityToScaledInteger,
  formatShipmentQuantity,
  type ShipmentQuantities,
  type ShipmentQuantityEvidence,
  type ShipmentQuantityProjection,
} from './shipmentQuantityProjection';
import { approvedPricingOperationalContractItemId } from './approvedPricing';

type Scope = { contractId?: string; customerId?: string };

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export const lockShipmentTruth = async (tx: Prisma.TransactionClient, contractItemIds: readonly string[]) => {
  const ids = [...new Set(contractItemIds)].sort();
  if (ids.length === 0) return;
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "contract_items"
    WHERE "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR UPDATE`);
  await tx.$queryRaw(Prisma.sql`SELECT "contractItemId" FROM "shipment_quantity_projections"
    WHERE "contractItemId" IN (${Prisma.join(ids)}) ORDER BY "contractItemId" FOR UPDATE`);
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "shipment_quantity_evidence"
    WHERE "contractItemId" IN (${Prisma.join(ids)}) ORDER BY "contractItemId", "recordedAt", "id" FOR UPDATE`);
};

const asRecord = (value: unknown): Record<string, any> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {};

const exactShipmentQuantity = exactQuantityText;

const inferUnit = (item: { productType: string | null }, snapshot: Record<string, any>) => {
  const explicit = String(snapshot.unit || snapshot.preparedUnit || snapshot.meta?.unit || '');
  if (explicit.includes('متر طول') || explicit === 'meter') return 'meter';
  if (explicit.includes('متر مربع') || explicit === 'squareMeter') return 'squareMeter';
  if (explicit.includes('عدد') || explicit === 'count') return 'count';
  if (explicit) return explicit;
  const type = String(item.productType || snapshot.productType || '').toLowerCase();
  if (type.includes('longitudinal') || type.includes('طولی')) return 'meter';
  if (type.includes('slab') || type.includes('اسلب')) return 'squareMeter';
  return 'count';
};

export const deriveContractedQuantity = (item: { quantity: Prisma.Decimal; productType: string | null }, snapshot: Record<string, any>, unit: string, centimetres = false) => {
  if (unit === 'meter') {
    const rawLength = new ExactQuantityDecimal(String(snapshot.length ?? snapshot.actualLength ?? snapshot.actualLengthMeters ?? 0));
    const length = snapshot.lengthUnit === 'cm' ? rawLength.div(100) : rawLength;
    const count = new ExactQuantityDecimal(String(snapshot.quantity ?? 1));
    if (length.gt(0) && count.gt(0)) {
      const total = length.mul(count);
      return exactShipmentQuantity(centimetres ? longitudinalMetres(total.toFixed()) : total);
    }
  }
  if (unit === 'squareMeter' && new ExactQuantityDecimal(String(snapshot.squareMeters ?? 0)).gt(0)) return exactShipmentQuantity(snapshot.squareMeters);
  if (['squareMeter', 'ton'].includes(unit) && new ExactQuantityDecimal(String(snapshot.preparedQuantity ?? 0)).gt(0)) return exactShipmentQuantity(snapshot.preparedQuantity);
  return exactShipmentQuantity(snapshot.preparedQuantity ?? snapshot.quantity ?? item.quantity);
};

export const resolveContractProductSnapshot = (contractData: unknown, identity: { productRowId: string | null; productId: string; legacyProductIndex?: number | null }) => {
  const data = asRecord(contractData);
  const products = Array.isArray(data.products) ? data.products : Array.isArray(data.items) ? data.items : [];
  if (identity.productRowId) {
    const exact = products.find((product: any) => product?.rowId === identity.productRowId);
    return exact ? { snapshot: asRecord(exact), conflict: null } : { snapshot: null, conflict: 'Stable productRowId has no matching contract row' };
  }
  if (Number.isInteger(identity.legacyProductIndex) && (identity.legacyProductIndex as number) >= 0) {
    const candidate = products[identity.legacyProductIndex as number];
    if (candidate?.productId === identity.productId) return { snapshot: asRecord(candidate), conflict: null };
    return { snapshot: null, conflict: 'Legacy product index and product ID do not agree' };
  }
  return { snapshot: null, conflict: 'Stable productRowId is missing and no validated legacy index exists' };
};

export const mapPersistedEvidence = (item: PersistedShipmentQuantityEvidence, guardReturnValidated = false): ShipmentQuantityEvidence => {
  if (!item.contractId || !item.contractItemId) throw new Error('Shipment evidence has no ordinary contract identity');
  return {
    id: item.id,
    contractId: item.contractId,
    contractItemId: item.contractItemId,
    productRowId: item.productRowId,
    unit: item.unit,
    kind: item.kind,
    quantity: exactQuantityText(item.quantity),
    effectiveAt: item.effectiveAt.toISOString(),
    recordedAt: item.recordedAt.toISOString(),
    sourceType: item.sourceType,
    sourceId: item.sourceId,
    sourceVersion: item.sourceVersion,
    integrityHash: item.integrityHash,
    metadata: asRecord(item.metadata),
    guardReturnMovementId: item.guardReturnMovementId || undefined,
    returnEvidenceId: item.returnEvidenceId || undefined,
    dispatchEvidenceId: item.dispatchEvidenceId || undefined,
    guardReturnValidated: item.kind === 'GUARD_RETURN_VERIFIED' ? guardReturnValidated : undefined,
  };
};

export const isPersistedContractQuantitySupersededByApprovedPricing = (
  item: { kind: string; contractItemId: string | null },
  approvedPricingContractItems: ReadonlySet<string>,
) => item.kind === 'CONTRACTED_SET' && item.contractItemId !== null && approvedPricingContractItems.has(item.contractItemId);

export type PartnerPersistedShipmentEvidence = Omit<ShipmentQuantityEvidence, 'contractId' | 'contractItemId'> & {
  sourceKind: 'PARTNER_CASE'; contractId: null; contractItemId: null; partnerLineageId: string;
  partnerCaseId: string; partnerCaseRevision: number; partnerIntegrityHash: string;
};

export function shipmentQuantitySourceFields(row: {
  sourceKind: string; contractId: string | null; contractItemId: string | null;
  partnerLineageId: string | null; partnerCaseId: string | null; partnerCaseRevision: number | null; partnerIntegrityHash: string | null;
}) {
  if (row.sourceKind === 'SALES_CONTRACT' && row.contractId && row.contractItemId &&
      row.partnerLineageId === null && row.partnerCaseId === null && row.partnerCaseRevision === null && row.partnerIntegrityHash === null) {
    return { contractId: row.contractId, contractItemId: row.contractItemId };
  }
  if (row.sourceKind === 'PARTNER_CASE' && row.contractId === null && row.contractItemId === null &&
      row.partnerLineageId && row.partnerCaseId && row.partnerCaseRevision && row.partnerIntegrityHash) {
    return { sourceKind: 'PARTNER_CASE' as const, contractId: null, contractItemId: null,
      partnerLineageId: row.partnerLineageId, partnerCaseId: row.partnerCaseId,
      partnerCaseRevision: row.partnerCaseRevision, partnerIntegrityHash: row.partnerIntegrityHash };
  }
  throw new Error('Shipment quantity source identity conflicts');
}

const persistedEvidencePayload = (item: ShipmentQuantityEvidence | PartnerPersistedShipmentEvidence) => ({
  ...('sourceKind' in item && item.sourceKind === 'PARTNER_CASE'
    ? { sourceKind: item.sourceKind, partnerLineageId: item.partnerLineageId, partnerCaseId: item.partnerCaseId,
      partnerCaseRevision: item.partnerCaseRevision, partnerIntegrityHash: item.partnerIntegrityHash }
    : { contractId: item.contractId, contractItemId: item.contractItemId }), productRowId: item.productRowId,
  unit: item.unit, kind: item.kind, quantity: item.quantity, effectiveAt: item.effectiveAt,
  recordedAt: item.recordedAt, sourceType: item.sourceType, sourceId: item.sourceId,
  sourceVersion: item.sourceVersion,
  metadata: item.kind === 'EXCESS_RETURN_FINALIZED' || item.sourceType === MANAGER_RECORDED_PAST_EXIT_SOURCE
    ? Object.fromEntries(Object.entries(item.metadata || {}).sort(([left], [right]) => left.localeCompare(right)))
    : item.metadata || {},
  guardReturnMovementId: item.guardReturnMovementId || null, returnEvidenceId: item.returnEvidenceId || null,
  ...(item.dispatchEvidenceId ? { dispatchEvidenceId: item.dispatchEvidenceId } : {}),
});

export const shipmentQuantityEvidenceIntegrityHash = (item: ShipmentQuantityEvidence | PartnerPersistedShipmentEvidence) =>
  hash(persistedEvidencePayload(item));

// These immutable v1 writers hashed the literal metadata key order before
// PostgreSQL stored it as JSONB. Reconstruct that order without dropping any fields.
const evidenceMetadataWriteOrder: Record<string, readonly string[]> = {
  GUARD_PHYSICAL_EXIT: ['loadingId', 'waybillId', 'physicalExitId', 'authorizationId', 'allocationLineId', 'allocationRevisionId'],
  MANUAL_OUTAGE_EXIT: ['loadingId', 'waybillId', 'paperNumber', 'manualOutageExitId', 'allocationRevisionId'],
  GUARD_RETURN_MOVEMENT: ['loadingId', 'movementNumber', 'dispatchLoadingId'],
  DISPATCH_CORRECTION: ['waybillId', 'correctionId', 'reversalOfId'],
  LOGISTICS_ALLOCATION_REVISION: ['loadingId', 'revisionId', 'loadingLineId'],
  STALE_ALLOCATION_SUCCESSOR: ['predecessorRevisionId', 'successorRevisionId'],
  FINALIZED_LOADING_CANCELLATION: ['loadingId', 'revisionId', 'revisionLineId'],
  ACCOUNTING_CANDIDATE_DISPOSITION: ['revisionId', 'candidateId', 'revisionLineId'],
  FINANCIALLY_APPROVED_CONTRACT_QUANTITY_VERSION: [
    'financialRecordId', 'financiallyApprovedAt', 'capturedAtCutover', 'resolvedCaptureId', 'quantityEvidenceOrigin', 'approvedPricingRowId',
  ],
  CONTRACT_QUANTITY_VERSION_CAPTURE_CONFLICT: ['financialRecordId', 'financiallyApprovedAt', 'reason'],
};

export const shipmentQuantityEvidenceHashMatches = (item: ShipmentQuantityEvidence | PartnerPersistedShipmentEvidence) => {
  if (item.integrityHash === shipmentQuantityEvidenceIntegrityHash(item)) return true;
  const order = evidenceMetadataWriteOrder[item.sourceType];
  const stored = item.metadata || {};
  if (!order || Object.keys(stored).some(key => !order.includes(key))) return false;
  const metadata = Object.fromEntries(order.filter(key => Object.prototype.hasOwnProperty.call(stored, key)).map(key => [key, stored[key]]));
  return item.integrityHash === shipmentQuantityEvidenceIntegrityHash({ ...item, metadata });
};

export const hasValidPersistedSalesShipmentEvidenceHash = (item: PersistedShipmentQuantityEvidence) =>
  item.sourceKind === 'SALES_CONTRACT' && !!item.contractId && !!item.contractItemId
  && shipmentQuantityEvidenceHashMatches(mapPersistedEvidence(item));

const projectionIntegrityPayload = (row: {
  contractId: string; contractItemId: string; productRowId: string; unit: string;
  quantities: ShipmentQuantities | null;
  health: string; healthReasons: readonly string[]; sourceEvidenceIds: readonly string[]; cutoff: string; lastVerifiedAt: string | null;
}) => ({
  contractId: row.contractId, contractItemId: row.contractItemId, productRowId: row.productRowId, unit: row.unit,
  quantities: row.quantities, health: row.health, healthReasons: row.healthReasons,
  sourceEvidenceIds: row.sourceEvidenceIds, cutoff: row.cutoff, lastVerifiedAt: row.lastVerifiedAt,
});

export const shipmentQuantityProjectionIntegrityHash = (row: Parameters<typeof projectionIntegrityPayload>[0]) =>
  hash(projectionIntegrityPayload(row));

export const shipmentProjectionPersistenceData = (row: ShipmentQuantityProjection['rows'][number]) => ({
  productRowId: row.productRowId,
  unit: row.unit,
  contracted: row.quantities?.contracted,
  finalizedReserved: row.quantities?.finalizedReserved,
  physicallyDispatched: row.quantities?.physicallyDispatched,
  availableToLoad: row.quantities?.availableToLoad,
  approvedGrossContracted: row.quantities?.approvedGrossContracted ?? null,
  excessRetired: row.quantities?.excessRetired ?? null,
  health: row.health,
  healthReasons: row.healthReasons as string[],
  sourceEvidenceIds: row.sourceEvidenceIds as string[],
  cutoff: new Date(row.cutoff),
  lastVerifiedAt: row.lastVerifiedAt ? new Date(row.lastVerifiedAt) : null,
  integrityHash: shipmentQuantityProjectionIntegrityHash(row),
});

export const persistShipmentQuantityProjection = async (tx: Prisma.TransactionClient, projection: ShipmentQuantityProjection) => {
  for (const row of projection.rows) {
    const data = shipmentProjectionPersistenceData(row);
    await tx.shipmentQuantityProjection.upsert({
      where: { contractItemId: row.contractItemId },
      create: { contractItemId: row.contractItemId, contractId: row.contractId, ...data },
      update: data,
    });
  }
};

export const guardReturnValidationFailure = (item: any, allReturns: readonly any[]): string | null => {
  if (item.kind !== 'GUARD_RETURN_VERIFIED') return null;
  if (!item.guardReturnMovementId || !item.guardReturnMovement) return 'Verified Guard return movement is missing';
  if (item.guardReturnMovement.id !== item.guardReturnMovementId) return 'Verified Guard return movement attribution does not match';
  if (item.guardReturnMovement.direction !== 'INBOUND' || item.guardReturnMovement.purpose !== 'SALES_RETURN') {
    return 'Verified Guard return must reference an inbound sales-return movement';
  }
  if (item.guardReturnMovement.status !== 'INFO_COMPLETED') return 'Verified Guard return movement is not completed';
  if (!item.dispatchEvidenceId || !item.dispatchEvidence) return 'Verified Guard return dispatch evidence is missing';
  if (!['PHYSICAL_EXIT', 'MANUAL_OUTAGE_EXIT'].includes(item.dispatchEvidence.kind)) return 'Verified Guard return must reference physical dispatch evidence';
  for (const field of ['contractId', 'contractItemId', 'productRowId', 'unit'] as const) {
    if (item[field] !== item.dispatchEvidence[field]) return `Verified Guard return ${field} attribution does not match its dispatch`;
  }
  if ((item.sourceKind ?? 'SALES_CONTRACT') !== (item.dispatchEvidence.sourceKind ?? 'SALES_CONTRACT')) {
    return 'Verified Guard return source kind does not match its dispatch';
  }
  if (item.sourceKind === 'PARTNER_CASE' && (!item.partnerLineageId || !item.partnerCaseId ||
      item.partnerLineageId !== item.dispatchEvidence.partnerLineageId || item.partnerCaseId !== item.dispatchEvidence.partnerCaseId)) {
    return 'Verified Guard return Partner lineage does not match its dispatch';
  }
  const dispatchLoadingId = asRecord(item.dispatchEvidence.metadata).loadingId
    || asRecord(item.metadata).dispatchLoadingId;
  if (!dispatchLoadingId || item.guardReturnMovement.loadingId !== dispatchLoadingId) return 'Verified Guard return loading attribution does not match its dispatch';
  const movementOccurredAt = new Date(item.guardReturnMovement.occurredAt).getTime();
  const movementCompletedAt = new Date(item.guardReturnMovement.completedAt).getTime();
  const evidenceRecordedAt = new Date(item.recordedAt).getTime();
  if (!Number.isFinite(movementOccurredAt) || !Number.isFinite(movementCompletedAt)
    || movementCompletedAt < movementOccurredAt || movementOccurredAt > evidenceRecordedAt || movementCompletedAt > evidenceRecordedAt) {
    return 'Verified Guard return chronology is invalid or future-dated';
  }
  if (movementOccurredAt < new Date(item.dispatchEvidence.effectiveAt).getTime()) {
    return 'Verified Guard return cannot occur before its physical dispatch';
  }
  const incompatibleReuse = allReturns.some((candidate) => candidate.id !== item.id
    && candidate.kind === 'GUARD_RETURN_VERIFIED'
    && candidate.guardReturnMovementId === item.guardReturnMovementId
    && candidate.dispatchEvidenceId !== item.dispatchEvidenceId);
  if (incompatibleReuse) return 'Verified Guard return movement is reused for an incompatible dispatch';
  const quantity = new ExactQuantityDecimal(item.quantity);
  if (!quantity.gt(0) || quantity.gt(new ExactQuantityDecimal(item.dispatchEvidence.quantity))) return 'Verified Guard return quantity exceeds its dispatch attribution';
  return null;
};

export class ShipmentReturnConflictError extends Error {}

export const readPhysicalDispatchReturnHolding = async (tx: Prisma.TransactionClient, dispatchEvidenceId: string) => {
  const row = await tx.shipmentQuantityEvidence.findUnique({
    where: { id: dispatchEvidenceId },
    include: {
      contractItem: { select: { contractId: true, productRowId: true } },
      linkedReturns: {
        where: { kind: { in: ['GUARD_RETURN_VERIFIED', 'EXCESS_RETURN_FINALIZED'] } },
        include: { guardReturnMovement: true },
      },
    },
  });
  if (!row || row.sourceKind !== 'SALES_CONTRACT' || !row.contractId || !row.contractItemId
    || !row.productRowId.trim() || row.productRowId.startsWith('missing:') || !row.unit.trim()
    || row.contractItem?.contractId !== row.contractId || row.contractItem.productRowId !== row.productRowId
    || !isPhysicalDispatchEvidence(row)
    || !(row.kind === 'PHYSICAL_EXIT'
      ? ['GUARD_PHYSICAL_EXIT', MANAGER_RECORDED_PAST_EXIT_SOURCE].includes(row.sourceType)
      : row.sourceType === 'MANUAL_OUTAGE_EXIT')
    || row.sourceVersion !== 1) {
    throw new ShipmentReturnConflictError('سند ارسال فیزیکی معتبر برای ردیف مرجوعی یافت نشد.');
  }
  const dispatch = mapPersistedEvidence(row);
  const physical = parseShipmentQuantityToScaledInteger(dispatch.quantity);
  if (physical <= 0n || row.recordedAt < row.effectiveAt || row.recordedAt.getTime() > Date.now()
    || !shipmentQuantityEvidenceHashMatches(dispatch)) {
    throw new ShipmentReturnConflictError('مقدار، زمان یا اصالت سند ارسال فیزیکی قابل تأیید نیست.');
  }
  const returns = row.linkedReturns.map(item => ({ ...item, dispatchEvidence: row }));
  let remaining = physical;
  for (const persisted of returns) {
    const item = mapPersistedEvidence(persisted);
    const failure = item.kind === 'GUARD_RETURN_VERIFIED'
      ? guardReturnValidationFailure(persisted, returns)
      : excessShipmentReturnEvidenceFailure(item, dispatch);
    const returned = parseShipmentQuantityToScaledInteger(item.quantity);
    if (persisted.sourceKind !== 'SALES_CONTRACT' || item.contractId !== dispatch.contractId
      || item.contractItemId !== dispatch.contractItemId || item.productRowId !== dispatch.productRowId
      || item.unit !== dispatch.unit || failure || returned <= 0n || !shipmentQuantityEvidenceHashMatches(item)) {
      throw new ShipmentReturnConflictError('سابقهٔ مرجوعی پیوندخورده به سند ارسال قابل تأیید نیست.');
    }
    // A verified Guard inbound movement reserves physical capacity. Posting its
    // associated correction does not consume that physical quantity a second time.
    remaining -= item.metadata?.reversesReturnId ? -returned : returned;
  }
  if (remaining < 0n) throw new ShipmentReturnConflictError('مرجوعی‌های ثبت‌شده از مقدار سند ارسال بیشتر هستند.');
  return { dispatch, remainingQuantity: formatShipmentQuantity(remaining) };
};

type ContractQuantityEvidencePolicy = {
  effectiveAt: string;
  recordedAt: string;
  sourceId: string;
  sourceVersion: number;
  successMetadata: Record<string, unknown>;
  conflictMetadata: Record<string, unknown>;
};

const buildContractRowQuantityEvidence = (
  contract: { id: string; contractData: unknown },
  item: { id: string; productRowId: string | null; productId: string; productType: string | null; quantity: Prisma.Decimal },
  policy: ContractQuantityEvidencePolicy,
  approvedPricingRow?: { id: string; contractedQuantity: Prisma.Decimal; unit: string } | null,
  resolveCommercialMeters?: (snapshot: Record<string, unknown>) => string,
): Omit<ShipmentQuantityEvidence, 'id'> => {
  const resolution = resolveContractProductSnapshot(contract.contractData, { productRowId: item.productRowId, productId: item.productId });
  const snapshot = resolution.snapshot || {};
  const unit = approvedPricingRow?.unit || (resolveCommercialMeters ? 'meter' : inferUnit(item, snapshot));
  const common = {
    contractId: contract.id, contractItemId: item.id, productRowId: item.productRowId || `missing:${item.id}`, unit,
    effectiveAt: policy.effectiveAt, recordedAt: policy.recordedAt, sourceId: policy.sourceId, sourceVersion: policy.sourceVersion,
  };
  try {
    if (resolution.conflict) throw new Error(resolution.conflict);
    const version = {
      ...common, kind: 'CONTRACTED_SET' as const,
      quantity: approvedPricingRow
        ? exactShipmentQuantity(approvedPricingRow.contractedQuantity)
        : resolveCommercialMeters?.(snapshot) ?? deriveContractedQuantity(item, snapshot, unit, usesCentimetrePolicy(contract.contractData)),
      sourceType: 'FINANCIALLY_APPROVED_CONTRACT_QUANTITY_VERSION',
      metadata: {
        ...policy.successMetadata,
        ...(approvedPricingRow ? {
          quantityEvidenceOrigin: 'APPROVED_PRICING_ROW',
          approvedPricingRowId: approvedPricingRow.id,
        } : {}),
      },
      integrityHash: '',
    };
    return { ...version, integrityHash: shipmentQuantityEvidenceIntegrityHash({ id: '', ...version }) };
  } catch (error) {
    const version = {
      ...common, kind: 'EVIDENCE_CONFLICT' as const, quantity: '0.000', sourceType: 'CONTRACT_QUANTITY_VERSION_CAPTURE_CONFLICT',
      metadata: { ...policy.conflictMetadata, reason: error instanceof Error ? error.message : 'Contract quantity version could not be captured' }, integrityHash: '',
    };
    return { ...version, integrityHash: shipmentQuantityEvidenceIntegrityHash({ id: '', ...version }) };
  }
};

const persistedContractQuantityEvidence = (item: Omit<ShipmentQuantityEvidence, 'id'>) => ({
  ...item,
  effectiveAt: new Date(item.effectiveAt),
  recordedAt: new Date(item.recordedAt),
  quantity: item.quantity,
  metadata: item.metadata as Prisma.InputJsonValue,
});

export const captureContractQuantityVersionAtFinancialApproval = async (
  tx: Prisma.TransactionClient,
  approval: { contractId: string; financialRecordId: string; approvedAt: Date;
    repair?: { recordedAt: Date; conflicts: ReadonlyMap<string, string> } },
) => {
  const contract = await tx.salesContract.findUnique({ where: { id: approval.contractId }, include: { items: { where: { retiredAt: null } } } });
  if (!contract) throw new Error('Financially approved contract not found for shipment quantity capture');
  const pricingVersion = await tx.contractApprovedPricingVersion.findUnique({
    where: { sourceFinancialRecordId_contractId: { sourceFinancialRecordId: approval.financialRecordId, contractId: approval.contractId } },
    include: { rows: true },
  });
  if (!pricingVersion) throw new Error('Approved pricing quantity evidence is missing for shipment capture');
  const pricingRows = new Map(pricingVersion.rows.map((row) => [approvedPricingOperationalContractItemId(row), row]));
  const approvedAt = approval.approvedAt.toISOString();
  const metadata = { financialRecordId: approval.financialRecordId, financiallyApprovedAt: approvedAt };
  const versions = contract.items.map((item) => buildContractRowQuantityEvidence(contract, item, {
    effectiveAt: approvedAt, recordedAt: approval.repair?.recordedAt.toISOString() ?? approvedAt, sourceId: `${approval.financialRecordId}:${item.id}`, sourceVersion: 1,
    successMetadata: approval.repair?.conflicts.has(item.id)
      ? { ...metadata, resolvedCaptureId: approval.repair.conflicts.get(item.id) } : metadata,
    conflictMetadata: metadata,
  }, pricingRows.get(item.id)));
  if (approval.repair && versions.some(row => row.kind !== 'CONTRACTED_SET' || !pricingRows.has(row.contractItemId))) {
    throw new Error('Shipment repair requires verified pricing for every row');
  }
  await assertExcessRetirementAllowsApproval(tx, approval, pricingVersion.id, versions);
  if (versions.length > 0) await tx.shipmentQuantityEvidence.createMany({
    data: versions.map(persistedContractQuantityEvidence),
    skipDuplicates: true,
  });
  return versions.length;
};

const assertExcessRetirementAllowsApproval = async (tx: Prisma.TransactionClient,
  approval: { contractId: string; approvedAt: Date }, pricingVersionId: string,
  proposed: readonly Omit<ShipmentQuantityEvidence, 'id'>[]) => {
  const retirements = await tx.shipmentQuantityEvidence.findMany({
    where: { contractId: approval.contractId, kind: 'EXCESS_RETURN_FINALIZED' },
    select: { contractItemId: true, productRowId: true, unit: true },
    distinct: ['contractItemId', 'productRowId', 'unit'],
  });
  if (!retirements.length) return;
  // A financial approval selects a new gross obligation. Retirements on that
  // identity carry forward independently from commercial pricing.
  await lockShipmentTruth(tx, retirements.flatMap(row => row.contractItemId ? [row.contractItemId] : []));
  const previous = await readShipmentQuantityProjection(tx, { contractId: approval.contractId }, {
    cutoff: approval.approvedAt.toISOString(),
    excludedApprovedPricingVersionId: pricingVersionId,
  });
  for (const retired of retirements) {
    const candidate = proposed.find(row => row.contractItemId === retired.contractItemId
      && row.productRowId === retired.productRowId && row.unit === retired.unit);
    const existing = previous.rows.find(row => row.contractItemId === retired.contractItemId
      && row.productRowId === retired.productRowId && row.unit === retired.unit);
    if (!candidate || candidate.kind !== 'CONTRACTED_SET' || existing?.health !== 'CURRENT' || !existing.quantities?.excessRetired) {
      throw new ShipmentReturnConflictError('ردیف یا واحد دارای مرجوعی قطعی باید با سابقهٔ تعهد ارسال تطبیق داشته باشد.');
    }
    const proposedGross = parseShipmentQuantityToScaledInteger(candidate.quantity);
    const { approvedGrossContracted, excessRetired, finalizedReserved, physicallyDispatched } = existing.quantities;
    const proposedEffective = proposedGross - parseShipmentQuantityToScaledInteger(excessRetired);
    const committed = parseShipmentQuantityToScaledInteger(finalizedReserved)
      + parseShipmentQuantityToScaledInteger(physicallyDispatched);
    if (approvedGrossContracted && proposedGross < parseShipmentQuantityToScaledInteger(approvedGrossContracted) && proposedEffective < committed) {
      throw new ShipmentReturnConflictError('تعهد ارسال پس از کسر مرجوعی قطعی از مجموع مقدار رزروشده و ارسال فیزیکی کمتر می‌شود.');
    }
  }
};

export const captureFinanciallyApprovedContractQuantityVersions = async (prisma: PrismaClient, scope: Scope, cutoverAt = new Date()) => {
  const contracts = await prisma.salesContract.findMany({
    where: { ...(scope.contractId ? { id: scope.contractId } : {}), ...(scope.customerId ? { customerId: scope.customerId } : {}) },
    include: { items: { where: { retiredAt: null } } },
  });
  const approvals = await prisma.accountingFinancialRecord.findMany({
    where: { contractId: { in: contracts.map((contract) => contract.id) }, financiallyApprovedAt: { not: null } },
    select: { contractId: true, financiallyApprovedAt: true }, orderBy: { financiallyApprovedAt: 'desc' },
  });
  const approvalByContract = new Map<string, Date>();
  approvals.forEach((approval) => { if (approval.contractId && !approvalByContract.has(approval.contractId)) approvalByContract.set(approval.contractId, approval.financiallyApprovedAt!); });
  const existingVersions = await prisma.shipmentQuantityEvidence.findMany({
    where: { contractId: { in: contracts.map((contract) => contract.id) }, kind: 'CONTRACTED_SET' },
  });
  const capturedRows = new Set(existingVersions.map((version) => version.contractItemId));
  const versions: Array<Omit<ShipmentQuantityEvidence, 'id'>> = [];
  for (const contract of contracts) {
    const approval = approvalByContract.get(contract.id);
    if (!approval) continue;
    for (const item of contract.items) {
      if (capturedRows.has(item.id)) continue;
      const approvedAt = approval.toISOString();
      const cutover = cutoverAt.toISOString();
      versions.push(buildContractRowQuantityEvidence(contract, item, {
        effectiveAt: cutover, recordedAt: cutover, sourceId: `cutover:${item.id}`, sourceVersion: 1,
        successMetadata: { financiallyApprovedAt: approvedAt, capturedAtCutover: true },
        conflictMetadata: { financiallyApprovedAt: approvedAt },
      }));
    }
  }
  if (versions.length > 0) await prisma.shipmentQuantityEvidence.createMany({
    data: versions.map(persistedContractQuantityEvidence),
    skipDuplicates: true,
  });
  return versions.length;
};

/** Only needed for unapproved optimizer rows. The financial path already has sealed quantity evidence. */
async function readCommercialOptimizerMeters(tx: Prisma.TransactionClient, contractId: string, contractData: unknown) {
  const [state, deliveries] = await Promise.all([
    tx.salesContractProductGraphState.findUnique({ where: { contractId } }),
    tx.delivery.findMany({ where: { contractId, status: { not: 'CANCELLED' } }, select: {
      id: true, status: true, products: { select: { id: true, productId: true, productRowId: true, quantity: true } },
    } }),
  ]);
  const audit = state && await tx.salesContractProductGraphAudit.findFirst({
    where: { contractId, resultRevision: state.revision, inputHash: state.inputHash, resultHash: state.resultHash },
    orderBy: { createdAt: 'desc' }, select: { commandId: true, command: true },
  });
  return (item: { productRowId: string | null; productId: string; productType: string | null; quantity: Prisma.Decimal },
    snapshot: Record<string, unknown>) => {
    if (!state || !audit) throw new Error('Optimizer quantity is missing audited product graph evidence');
    const graph = parseCanonicalProductGraph(state.graph);
    if (graph.revision !== state.revision || graph.schemaVersion !== state.schemaVersion) {
      throw new Error('Optimizer quantity product graph version conflicts with the saved state');
    }
    const row = graph.rows.find(row => row.productRowId === item.productRowId && row.catalogProductId === item.productId);
    if (!row || row.productType !== 'longitudinal') throw new Error('Optimizer quantity product row identity conflicts');
    const projected = projectCanonicalProductGraph(graph, 'accounting').products.find(product => product.productRowId === row.productRowId);
    const provenance = optimizerQuantityPolicyProvenanceFromAudit({
      graphSchemaVersion: graph.schemaVersion, roundingPolicy: graph.calculationPolicy.rounding,
      graphAuditCommandId: audit.commandId, graphAuditCommand: audit.command,
    });
    const evidence = reconcileOptimizerDerivedLongitudinalQuantity({
      centimetres: usesCentimetrePolicy(contractData),
      graphSchemaVersion: graph.schemaVersion, roundingPolicy: graph.calculationPolicy.rounding,
      producer: provenance?.producer ?? null, producerVersion: provenance?.producerVersion ?? null,
      graphAuditCommandId: provenance?.graphAuditCommandId ?? null, productRowId: row.productRowId,
      productId: item.productId, productType: row.productType, rawContractItemQuantity: item.quantity,
      productSnapshot: snapshot, graphRequestedLengthMeters: canonicalOptimizerDerivedLengthWitness(row, projected?.lengthMeters),
      persistedDeliveries: deliveries, wizardDeliveries: asRecord(contractData).deliveries,
    });
    if (!evidence) throw new Error('Optimizer quantity could not be reconciled');
    return evidence.sealedQuantity;
  };
}

type ShipmentReadOptions = {
  cutoff?: string;
  mode?: 'OPERATIONAL_AS_OF' | 'AUDIT_KNOWN_AT';
  excludedApprovedPricingVersionId?: string;
};

const readShipmentQuantityFacts = async (
  prisma: Prisma.TransactionClient,
  scope: Scope & { reportContractIds?: string[] },
  options: ShipmentReadOptions,
) => {
  const report = scope.reportContractIds !== undefined;
  if (!scope.contractId && !scope.customerId && !report) throw new Error('A contract or customer scope is required');
  const contracts = await prisma.salesContract.findMany({
    where: {
      ...(scope.contractId ? { id: scope.contractId } : {}),
      ...(report ? { id: { in: scope.reportContractIds } } : {}),
      ...(scope.customerId ? { customerId: scope.customerId } : {}),
    },
    select: {
      id: true, contractNumber: true, contractData: true, partnerKind: true, partnerCaseId: true,
      commercialFlowVersion: true, commercialRevision: true, salesApprovalRevision: true,
      customerAcceptanceRevision: true, status: true, isInactive: true, firstFinancialRecordAt: true,
      commercialExpiresAt: true, dispatchExpiryExempt: true, signedAt: true, createdAt: true, updatedAt: true,
      items: { orderBy: { createdAt: 'asc' }, select: {
        id: true, productId: true, productRowId: true, productType: true, quantity: true, retiredAt: true, retirementEvidence: true,
      } },
      logisticsLoadingLines: {
        where: { loading: { status: 'FINALIZED' } },
        select: {
          id: true, sourceContractItemId: true, quantity: true, unit: true,
          loading: { select: { finalizedAt: true, updatedAt: true, securityVehicleMovements: {
            select: { direction: true, status: true, occurredAt: true },
          } } },
          corrections: { select: { id: true, deltaQuantity: true, createdAt: true } },
        },
      },
    },
  });
  if (contracts.length === 0) return { projection: projectShipmentQuantities([], options),
    evidence: [] as ShipmentQuantityEvidence[], approvedContracts: new Set<string>() };

  const contractIds = contracts.map((contract) => contract.id);
  const [approvals, persisted, previous, approvedPricingVersions] = await Promise.all([
    prisma.accountingFinancialRecord.findMany({
      where: { contractId: { in: contractIds }, financiallyApprovedAt: { not: null } },
      select: { contractId: true, financiallyApprovedAt: true },
      orderBy: { financiallyApprovedAt: 'asc' },
    }),
    prisma.shipmentQuantityEvidence.findMany({
      where: { contractId: { in: contractIds } },
      include: { guardReturnMovement: true, dispatchEvidence: true },
    }),
    prisma.shipmentQuantityProjection.findMany({ where: { contractId: { in: contractIds }, lastVerifiedAt: { not: null } } }),
    prisma.contractApprovedPricingVersion.findMany({
      where: { contractId: { in: contractIds } },
      include: { rows: true },
      orderBy: [{ approvedAt: 'asc' }, { versionNumber: 'asc' }],
    }),
  ]);
  const approvedAt = new Map(approvals.map((item) => [item.contractId, item.financiallyApprovedAt!]));
  const evidence: ShipmentQuantityEvidence[] = [];
  const approvedPricingContractItems = new Set<string>();
  for (const version of approvedPricingVersions) {
    for (const row of version.rows) {
      const operationalContractItemId = approvedPricingOperationalContractItemId(row);
      approvedPricingContractItems.add(operationalContractItemId);
      if (version.id === options.excludedApprovedPricingVersionId) continue;
      const event: ShipmentQuantityEvidence = {
        id: `approved-pricing:${row.id}`,
        contractId: version.contractId,
        contractItemId: operationalContractItemId,
        productRowId: row.productRowId,
        unit: row.unit,
        kind: 'CONTRACTED_SET',
        quantity: exactQuantityText(row.contractedQuantity),
        effectiveAt: version.approvedAt.toISOString(),
        recordedAt: version.createdAt.toISOString(),
        sourceType: 'APPROVED_PRICING_QUANTITY',
        sourceId: row.id,
        sourceVersion: version.versionNumber,
        integrityHash: '',
        metadata: { pricingVersionId: version.id, sourceFinancialRecordId: version.sourceFinancialRecordId },
      };
      evidence.push({ ...event, integrityHash: shipmentQuantityEvidenceIntegrityHash(event) });
    }
  }
  // An immutable failed capture remains visible until an explicit, verified replacement
  // for the same invoice and item exists. Never suppress other conflicts or bad hashes.
  const resolvedCaptures = new Set<string>();
  for (const capture of persisted) {
    const metadata = asRecord(capture.metadata);
    if (capture.kind !== 'CONTRACTED_SET' || capture.sourceType !== 'FINANCIALLY_APPROVED_CONTRACT_QUANTITY_VERSION'
      || !metadata.resolvedCaptureId || (options.cutoff && capture.recordedAt.toISOString() > options.cutoff)) continue;
    const failed = persisted.find(entry => entry.id === metadata.resolvedCaptureId);
    const version = approvedPricingVersions.find(entry => entry.contractId === capture.contractId
      && entry.sourceFinancialRecordId === metadata.financialRecordId && entry.id !== options.excludedApprovedPricingVersionId);
    const price = version?.rows.find(row => row.id === metadata.approvedPricingRowId);
    if (failed?.kind === 'EVIDENCE_CONFLICT' && failed.sourceType === 'CONTRACT_QUANTITY_VERSION_CAPTURE_CONFLICT'
      && failed.contractId === capture.contractId && failed.contractItemId === capture.contractItemId
      && failed.sourceId === capture.sourceId && failed.recordedAt <= capture.recordedAt
      && capture.sourceId === `${metadata.financialRecordId}:${capture.contractItemId}`
      && price && approvedPricingOperationalContractItemId(price) === capture.contractItemId
      && price.productRowId === capture.productRowId && price.unit === capture.unit
      && price.contractedQuantity.eq(capture.quantity) && shipmentQuantityEvidenceHashMatches(mapPersistedEvidence(capture))
      && shipmentQuantityEvidenceHashMatches(mapPersistedEvidence(failed))) resolvedCaptures.add(failed.id);
  }
  for (const persistedItem of persisted) {
    if (resolvedCaptures.has(persistedItem.id)) continue;
    // Approved-pricing rows are the canonical immutable quantity authority. Older capture rows may
    // contain the legacy zero sentinel and must not supersede that authority at a later cutover time.
    if (isPersistedContractQuantitySupersededByApprovedPricing(persistedItem, approvedPricingContractItems)) continue;
    const validationFailure = guardReturnValidationFailure(persistedItem, persisted);
    const item = mapPersistedEvidence(persistedItem, !validationFailure);
    if (shipmentQuantityEvidenceHashMatches(item)) {
      if (!validationFailure) evidence.push(item);
      else evidence.push({
        ...item, id: `guard-return-conflict:${item.id}`, kind: 'EVIDENCE_CONFLICT', quantity: '0.000',
        sourceType: 'GUARD_RETURN_VALIDATION_CONFLICT', sourceId: item.id, sourceVersion: 1,
        integrityHash: hash({ evidenceId: item.id, reason: validationFailure }), metadata: { reason: validationFailure },
      });
      continue;
    }
    evidence.push({
      ...item,
      id: `integrity-conflict:${item.id}`,
      kind: 'EVIDENCE_CONFLICT',
      quantity: '0.000',
      sourceType: 'SHIPMENT_EVIDENCE_INTEGRITY_CONFLICT',
      sourceId: item.id,
      sourceVersion: 1,
      integrityHash: hash({ evidenceId: item.id, observedHash: item.integrityHash }),
      metadata: { reason: `Integrity check failed for evidence ${item.id}` },
    });
  }
  const explicitContractRows = new Set(persisted.filter((item) => item.kind === 'CONTRACTED_SET').map((item) => item.contractItemId));
  if ((report || (!options.cutoff && !options.mode)) && contracts.some(contract => !approvedAt.has(contract.id) && isCommerciallyFinal(contract))) {
    const activatedAt = report ? null : (await readAccountingDispatchContinuity(prisma)).activatedAt;
    if (report || activatedAt) {
      for (const contract of contracts) {
        if (approvedAt.has(contract.id) || contract.partnerKind || contract.partnerCaseId || !isCommerciallyFinal(contract) ||
            (!report && commercialDeadlinePassed(contract))) continue;
        const at = new Date(Math.max(activatedAt?.getTime() ?? 0, contract.signedAt?.getTime() ?? contract.createdAt.getTime())).toISOString();
        const unsealedItems = contract.items.filter(item =>
          !item.retiredAt && !explicitContractRows.has(item.id) && !approvedPricingContractItems.has(item.id));
        const optimizerItems = new Set(unsealedItems.filter(item => item.productType === 'longitudinal' && item.quantity.isZero() &&
          resolveContractProductSnapshot(contract.contractData, item).snapshot?.smartCutDerivedQuantity === true).map(item => item.id));
        const optimizerMeters = optimizerItems.size
          ? await readCommercialOptimizerMeters(prisma, contract.id, contract.contractData)
          : undefined;
        for (const item of unsealedItems) {
          const source = buildContractRowQuantityEvidence(contract, item, {
            effectiveAt: at, recordedAt: at, sourceId: `${contract.id}:${contract.commercialRevision}:${item.id}`,
            sourceVersion: Math.max(1, contract.commercialRevision), successMetadata: { commercialRevision: contract.commercialRevision },
            conflictMetadata: { commercialRevision: contract.commercialRevision },
          }, undefined, optimizerMeters && optimizerItems.has(item.id)
            ? snapshot => optimizerMeters(item, snapshot)
            : undefined);
          const seed = { ...source, sourceType: 'COMMERCIAL_QUANTITY_FOR_DISPATCH', id: `commercial-quantity:${source.sourceId}` };
          evidence.push({ ...seed, integrityHash: shipmentQuantityEvidenceIntegrityHash(seed) });
        }
      }
    }
  }
  const explicitLegacySources = new Set(persisted.filter((item) => item.sourceType.startsWith('LEGACY_')).map((item) => item.sourceId));
  const canonicalLoadingLineIds = new Set(persisted.flatMap((item) => {
    if (item.sourceType !== 'LOGISTICS_ALLOCATION_REVISION') return [];
    const loadingLineId = asRecord(item.metadata).loadingLineId;
    return typeof loadingLineId === 'string' && loadingLineId ? [loadingLineId] : [];
  }));

  for (const contract of contracts) {
    const approval = approvedAt.get(contract.id);
    if (!approval) continue;
    contract.items.forEach((item) => {
      const stableRowId = item.productRowId || `missing:${item.id}`;
      const resolution = item.retiredAt
        ? { snapshot: asRecord(item.retirementEvidence).productSnapshot, conflict: null }
        : resolveContractProductSnapshot(contract.contractData, { productRowId: item.productRowId, productId: item.productId });
      const snapshot = resolution.snapshot || {};
      const unit = inferUnit(item, snapshot);
      if (!explicitContractRows.has(item.id)) {
        evidence.push({
          id: `missing-version:${item.id}`, contractId: contract.id, contractItemId: item.id, productRowId: stableRowId, unit,
          kind: 'EVIDENCE_CONFLICT', quantity: '0.000', effectiveAt: options.cutoff || new Date().toISOString(), recordedAt: new Date().toISOString(),
          sourceType: 'CONTRACT_QUANTITY_VERSION_MISSING', sourceId: item.id, sourceVersion: 1,
          integrityHash: hash({ itemId: item.id, reason: 'approved version missing' }),
          metadata: { reason: 'Financially approved contract quantity version is missing; rebuild the cutover baseline' },
        });
      }
      if (resolution.conflict) {
        evidence.push({
          id: `missing-row:${item.id}`, contractId: contract.id, contractItemId: item.id, productRowId: stableRowId, unit,
          kind: 'EVIDENCE_CONFLICT', quantity: '0.000', effectiveAt: approval.toISOString(), recordedAt: contract.updatedAt.toISOString(),
          sourceType: 'CONTRACT_ROW_IDENTITY_CONFLICT', sourceId: item.id, sourceVersion: 1,
          integrityHash: hash({ itemId: item.id, reason: resolution.conflict }), metadata: { reason: resolution.conflict },
        });
      }
    });

    for (const line of contract.logisticsLoadingLines) {
      if (canonicalLoadingLineIds.has(line.id)) continue;
      if (explicitLegacySources.has(line.id)) continue;
      const item = contract.items.find((candidate) => candidate.id === line.sourceContractItemId);
      if (!item) continue;
      const verifiedExit = line.loading.securityVehicleMovements.some((movement) => movement.direction === 'OUTBOUND' && movement.status === 'EXITED');
      const kind = verifiedExit ? 'LEGACY_DISPATCHED' as const : 'LEGACY_UNRECONCILED_RESERVED' as const;
      const effectiveAt = verifiedExit
        ? line.loading.securityVehicleMovements.find((movement) => movement.direction === 'OUTBOUND' && movement.status === 'EXITED')!.occurredAt
        : line.loading.finalizedAt || line.loading.updatedAt;
      const base = {
        contractId: contract.id, contractItemId: item.id, productRowId: item.productRowId || `missing:${item.id}`,
        unit: line.unit, effectiveAt: effectiveAt.toISOString(), recordedAt: line.loading.updatedAt.toISOString(), kind,
      };
      evidence.push({
        id: `legacy-loading:${line.id}`, ...base, quantity: exactQuantityText(line.quantity), sourceType: 'LEGACY_LOADING_LINE',
        sourceId: line.id, sourceVersion: 1, integrityHash: hash({ ...base, quantity: exactQuantityText(line.quantity) }),
      });
      line.corrections.forEach((correction) => evidence.push({
        id: `legacy-correction:${correction.id}`, ...base, quantity: exactQuantityText(correction.deltaQuantity),
        effectiveAt: correction.createdAt.toISOString(), recordedAt: correction.createdAt.toISOString(),
        sourceType: 'LEGACY_LOADING_CORRECTION', sourceId: correction.id, sourceVersion: 1,
        integrityHash: hash({ correctionId: correction.id, quantity: exactQuantityText(correction.deltaQuantity) }),
      }));
    }
  }

  const lastVerifiedRows = previous.flatMap((row) => {
    if (row.contracted === null || row.finalizedReserved === null || row.physicallyDispatched === null || row.availableToLoad === null || !row.lastVerifiedAt
      || (options.cutoff && row.lastVerifiedAt.toISOString() > options.cutoff)) return [];
    const normalized = {
      contractId: row.contractId, contractItemId: row.contractItemId, productRowId: row.productRowId, unit: row.unit,
      quantities: {
        contracted: exactQuantityText(row.contracted),
        finalizedReserved: exactQuantityText(row.finalizedReserved),
        physicallyDispatched: exactQuantityText(row.physicallyDispatched),
        availableToLoad: exactQuantityText(row.availableToLoad),
        ...(row.approvedGrossContracted != null && row.excessRetired != null ? {
          approvedGrossContracted: exactQuantityText(row.approvedGrossContracted),
          excessRetired: exactQuantityText(row.excessRetired),
        } : {}),
      },
      health: row.health, healthReasons: asRecord(row.healthReasons) as any, sourceEvidenceIds: row.sourceEvidenceIds as any,
      cutoff: row.cutoff.toISOString(), lastVerifiedAt: row.lastVerifiedAt.toISOString(),
    };
    if (row.integrityHash !== shipmentQuantityProjectionIntegrityHash({ ...normalized, healthReasons: Array.isArray(row.healthReasons) ? row.healthReasons as string[] : [], sourceEvidenceIds: Array.isArray(row.sourceEvidenceIds) ? row.sourceEvidenceIds as string[] : [] })) {
      evidence.push({
        id: `projection-integrity:${row.contractItemId}`, contractId: row.contractId, contractItemId: row.contractItemId,
        productRowId: row.productRowId, unit: row.unit, kind: 'EVIDENCE_CONFLICT', quantity: '0.000',
        effectiveAt: options.cutoff || new Date().toISOString(), recordedAt: new Date().toISOString(),
        sourceType: 'PREVIOUS_PROJECTION_INTEGRITY_CONFLICT', sourceId: row.contractItemId, sourceVersion: 1,
        integrityHash: hash({ row: row.contractItemId, observedHash: row.integrityHash }), metadata: { reason: 'Previous projection integrity check failed' },
      });
      return [];
    }
    return [{ contractId: row.contractId, contractItemId: row.contractItemId, productRowId: row.productRowId, unit: row.unit, quantities: normalized.quantities, verifiedAt: row.lastVerifiedAt.toISOString() }];
  });
  const cutoff = options.cutoff || new Date().toISOString();
  const retiredIds = new Set(contracts.flatMap(contract => contract.items
    .filter(item => item.retiredAt && item.retiredAt.toISOString() <= cutoff)
    .map(item => item.id)));
  const result = projectShipmentQuantities(evidence.filter(item => !retiredIds.has(item.contractItemId)), {
    ...options,
    cutoff,
    lastVerifiedRows,
  });
  if (report) return { evidence, approvedContracts: new Set(approvedAt.keys()), projection: result };
  const presentation = new Map<string, { contractNumber: string; productName: string | null }>();
  for (const contract of contracts) contract.items.forEach((item) => {
    const snapshot = item.retiredAt
      ? asRecord(item.retirementEvidence).productSnapshot || {}
      : resolveContractProductSnapshot(contract.contractData, { productRowId: item.productRowId, productId: item.productId }).snapshot || {};
    presentation.set(item.id, {
      contractNumber: contract.contractNumber,
      productName: String(snapshot.name || snapshot.stoneName || snapshot.productName || '').trim() || null,
    });
  });
  return { evidence, approvedContracts: new Set(approvedAt.keys()), projection: {
    ...result,
    rows: result.rows.map((row) => ({ ...row, ...presentation.get(row.contractItemId) })),
  } };
};

export const readShipmentQuantityProjection = async (prisma: Prisma.TransactionClient, scope: Scope,
  options: ShipmentReadOptions = {}): Promise<ShipmentQuantityProjection> =>
  (await readShipmentQuantityFacts(prisma, scope, options)).projection;

export const readLogisticsReportContractQuantities = (prisma: Prisma.TransactionClient, contractIds: string[], cutoff: string) =>
  readShipmentQuantityFacts(prisma, { reportContractIds: contractIds }, { cutoff });

export const rebuildShipmentQuantityProjection = async (prisma: PrismaClient, scope: Scope) => {
  await captureFinanciallyApprovedContractQuantityVersions(prisma, scope);
  const result = await readShipmentQuantityProjection(prisma, scope);
  await prisma.$transaction(result.rows.map((row) => {
    const data = shipmentProjectionPersistenceData(row);
    return prisma.shipmentQuantityProjection.upsert({
      where: { contractItemId: row.contractItemId },
      create: { contractItemId: row.contractItemId, contractId: row.contractId, ...data },
      update: { ...data, refreshedAt: new Date() },
    });
  }));
  return result;
};
import { readAccountingDispatchContinuity } from './accountingDispatchContinuity';
import { commercialDeadlinePassed, isCommerciallyFinal } from './ordinaryContractLifecycle';
