import closures from './shipmentRemainderClosures.json';
import { parseExactQuantityAtoms, formatExactQuantityAtoms } from './exactQuantity';

export type ShipmentProjectionHealth =
  | 'CURRENT'
  | 'STALE'
  | 'LEGACY_UNRECONCILED'
  | 'EVIDENCE_CONFLICT';

export type ShipmentQuantityEvidenceKind =
  | 'CONTRACTED_SET'
  | 'ALLOCATION_FINALIZED'
  | 'ALLOCATION_RELEASED'
  | 'PHYSICAL_EXIT'
  | 'MANUAL_OUTAGE_EXIT'
  | 'DISPATCH_CORRECTION_DRAFT'
  | 'DISPATCH_CORRECTION_POSTED'
  | 'GUARD_RETURN_VERIFIED'
  | 'EXCESS_RETURN_FINALIZED'
  | 'LEGACY_UNRECONCILED_RESERVED'
  | 'LEGACY_DISPATCHED'
  | 'LEGACY_RELEASED'
  | 'LEGACY_STILL_RESERVED'
  | 'PROJECTION_STALE'
  | 'EVIDENCE_CONFLICT';

export interface ShipmentQuantityEvidence {
  readonly id: string;
  readonly contractId: string;
  readonly contractItemId: string;
  readonly productRowId: string;
  readonly unit: string;
  readonly kind: ShipmentQuantityEvidenceKind;
  readonly quantity: string;
  readonly effectiveAt: string;
  readonly recordedAt: string;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly sourceVersion: number;
  readonly integrityHash: string;
  readonly metadata?: Record<string, unknown>;
  readonly guardReturnMovementId?: string;
  readonly returnEvidenceId?: string;
  readonly dispatchEvidenceId?: string;
  readonly guardReturnValidated?: boolean;
}

export interface ShipmentQuantities {
  readonly contracted: string;
  readonly finalizedReserved: string;
  readonly physicallyDispatched: string;
  readonly availableToLoad: string;
  readonly approvedGrossContracted?: string;
  readonly excessRetired?: string;
}

export interface LastVerifiedShipmentRow {
  readonly contractId: string;
  readonly contractItemId: string;
  readonly productRowId: string;
  readonly unit: string;
  readonly quantities: ShipmentQuantities;
  readonly verifiedAt: string;
}

export interface ShipmentProjectionRow {
  readonly contractId: string;
  readonly contractItemId: string;
  readonly productRowId: string;
  readonly unit: string;
  readonly quantities: ShipmentQuantities | null;
  readonly health: ShipmentProjectionHealth;
  readonly healthReasons: readonly string[];
  readonly hasNegativeAvailability: boolean;
  readonly canAuthorizeLoading: boolean;
  readonly cutoff: string;
  readonly lastVerifiedAt: string | null;
  readonly sourceEvidenceIds: readonly string[];
  readonly remainderClosure?: { readonly id: string; readonly metres: string; readonly reason: string };
}

export interface ShipmentQuantityProjection {
  readonly mode: 'OPERATIONAL_AS_OF' | 'AUDIT_KNOWN_AT';
  readonly cutoff: string;
  readonly rows: readonly ShipmentProjectionRow[];
  readonly totalsByUnit: ReadonlyArray<{
    readonly unit: string;
    readonly contracted: string | null;
    readonly finalizedReserved: string | null;
    readonly physicallyDispatched: string | null;
    readonly availableToLoad: string | null;
    readonly affectedRowCount: number;
    readonly isComplete: boolean;
  }>;
}

export const parseShipmentQuantityToScaledInteger = parseExactQuantityAtoms;
export const formatShipmentQuantity = formatExactQuantityAtoms;

type PhysicalRowIdentity = { readonly productRowId: string; readonly unit: string };
type QuantityEvidenceFor<T extends PhysicalRowIdentity> = Omit<ShipmentQuantityEvidence,
  'contractId' | 'contractItemId' | 'productRowId' | 'unit'> & T;
type VerifiedRowFor<T extends PhysicalRowIdentity> = T & Pick<LastVerifiedShipmentRow, 'quantities' | 'verifiedAt'>;
type ProjectionRowFor<T extends PhysicalRowIdentity> = Omit<ShipmentProjectionRow,
  'contractId' | 'contractItemId' | 'productRowId' | 'unit'> & T;
type ProjectionFor<T extends PhysicalRowIdentity> = Omit<ShipmentQuantityProjection, 'rows'> & {
  readonly rows: readonly ProjectionRowFor<T>[];
};
type ProjectionOptions<T extends PhysicalRowIdentity> = {
  readonly cutoff?: string;
  readonly mode?: 'OPERATIONAL_AS_OF' | 'AUDIT_KNOWN_AT';
  readonly lastVerifiedRows?: readonly VerifiedRowFor<T>[];
};
export type PartnerShipmentIdentity = PhysicalRowIdentity & {
  readonly sourceKind: 'PARTNER_CASE';
  readonly caseId: string;
  readonly internalRecordId: string;
  readonly lineageId: string;
};
export type PartnerShipmentQuantityEvidence = QuantityEvidenceFor<PartnerShipmentIdentity>;
export type PartnerShipmentQuantityProjection = ProjectionFor<PartnerShipmentIdentity>;

const eventOrder = (left: Pick<ShipmentQuantityEvidence, 'effectiveAt' | 'recordedAt' | 'id'>,
  right: Pick<ShipmentQuantityEvidence, 'effectiveAt' | 'recordedAt' | 'id'>) =>
  left.effectiveAt.localeCompare(right.effectiveAt)
  || left.recordedAt.localeCompare(right.recordedAt)
  || left.id.localeCompare(right.id);

export const EXCESS_SHIPMENT_RETURN_SOURCE = 'STONE_EXCESS_RETURN_ALLOCATION';
export const MANAGER_RECORDED_PAST_EXIT_SOURCE = 'MANAGER_RECORDED_PAST_EXIT';

export const isPhysicalDispatchEvidence = (item: Pick<ShipmentQuantityEvidence, 'kind'>) =>
  item.kind === 'PHYSICAL_EXIT' || item.kind === 'MANUAL_OUTAGE_EXIT';

export const excessShipmentReturnEvidenceFailure = (
  item: Omit<ShipmentQuantityEvidence, 'contractId' | 'contractItemId'>,
  dispatch: Pick<ShipmentQuantityEvidence, 'kind' | 'effectiveAt' | 'recordedAt'> | undefined,
): string | null => {
  if (!dispatch || !isPhysicalDispatchEvidence(dispatch)) return 'Excess return lacks matching physical dispatch evidence';
  if (item.effectiveAt < dispatch.effectiveAt || item.recordedAt < dispatch.recordedAt || item.recordedAt < item.effectiveAt) {
    return 'Excess return chronology conflicts with its physical dispatch';
  }
  if (item.sourceType !== EXCESS_SHIPMENT_RETURN_SOURCE || item.sourceVersion !== 1 || !item.sourceId.trim()
    || typeof item.metadata?.returnCaseId !== 'string' || !item.metadata.returnCaseId.trim()
    || typeof item.metadata?.actorId !== 'string' || !item.metadata.actorId.trim()
    || item.guardReturnMovementId || item.returnEvidenceId) {
    return 'Finalized excess return source evidence is invalid';
  }
  return null;
};

const healthPriority: Record<ShipmentProjectionHealth, number> = {
  CURRENT: 0,
  STALE: 1,
  LEGACY_UNRECONCILED: 2,
  EVIDENCE_CONFLICT: 3,
};

export const projectShipmentQuantities = (
  allEvidence: readonly ShipmentQuantityEvidence[],
  options: ProjectionOptions<Pick<ShipmentQuantityEvidence, 'contractId' | 'contractItemId' | 'productRowId' | 'unit'>> = {},
): ShipmentQuantityProjection => projectPhysicalQuantities(allEvidence,
  item => ({ contractId: item.contractId, contractItemId: item.contractItemId, productRowId: item.productRowId, unit: item.unit }),
  item => [item.contractId, item.contractItemId, item.productRowId, item.unit].join('\u001f'), options);

/** Same physical ledger rules, but no customer Contract or manufactured ContractItem identity. */
export const projectPartnerShipmentQuantities = (
  allEvidence: readonly PartnerShipmentQuantityEvidence[], options: ProjectionOptions<PartnerShipmentIdentity> = {},
): PartnerShipmentQuantityProjection => projectPhysicalQuantities<PartnerShipmentIdentity>(allEvidence,
  item => ({ sourceKind: item.sourceKind, caseId: item.caseId, internalRecordId: item.internalRecordId,
    lineageId: item.lineageId, productRowId: item.productRowId, unit: item.unit }),
  item => [item.sourceKind, item.caseId, item.internalRecordId, item.lineageId, item.productRowId, item.unit].join('\u001f'), options);

// A release can carry an explicit, evidence-bound decision to close a historical
// balance. Never infer a waiver from its size. Any release, return, correction,
// new price or allocation invalidates the match. The final gate exit is allowed.
function matchingRemainderClosure<T extends PhysicalRowIdentity>(
  events: readonly QuantityEvidenceFor<T>[], remaining: bigint, cutoff: string,
) {
  if (remaining <= 0n || remaining >= parseExactQuantityAtoms('0.01') || events[0].unit !== 'meter'
      || !('contractItemId' in events[0])) return;
  const price = events.filter(event => event.kind === 'CONTRACTED_SET');
  const allocations = events.filter(event => event.kind === 'ALLOCATION_FINALIZED');
  const exits = events.filter(event => event.kind === 'PHYSICAL_EXIT');
  if (price.length !== 1 || price[0].sourceType !== 'APPROVED_PRICING_QUANTITY'
      || events.length !== 1 + allocations.length + exits.length
      || allocations.some(row => row.sourceType !== 'LOGISTICS_ALLOCATION_REVISION')
      || exits.some(exit => exit.sourceType !== 'GUARD_PHYSICAL_EXIT' || !allocations.some(row =>
        row.sourceId === exit.metadata?.allocationLineId && row.quantity === exit.quantity))
      || new Set(exits.map(exit => exit.metadata?.allocationLineId)).size !== exits.length) return;
  const decision = closures.find(entry => entry.effectiveAt <= cutoff && entry.pricingRowId === price[0].sourceId
    && parseExactQuantityAtoms(entry.metres) === remaining
    && entry.allocationHashes.length === allocations.length
    && entry.allocationHashes.every(hash => allocations.some(row => row.integrityHash === hash))
    && exits.some(exit => exit.integrityHash === entry.firstExitHash));
  if (decision) return { id: decision.id, metres: decision.metres, reason: decision.reason };
}

function projectPhysicalQuantities<T extends PhysicalRowIdentity>(
  allEvidence: readonly QuantityEvidenceFor<T>[], identityFor: (item: T) => T,
  rowKey: (item: T) => string, options: ProjectionOptions<T>,
): ProjectionFor<T> {
  const mode = options.mode || 'OPERATIONAL_AS_OF';
  const cutoff = options.cutoff || new Date().toISOString();
  const included = allEvidence.filter((item) => {
    if (item.effectiveAt > cutoff) return false;
    return mode !== 'AUDIT_KNOWN_AT' || item.recordedAt <= cutoff;
  });
  const grouped = new Map<string, QuantityEvidenceFor<T>[]>();
  for (const item of included) {
    const key = rowKey(item);
    grouped.set(key, [...(grouped.get(key) || []), item]);
  }
  const lastVerified = new Map((options.lastVerifiedRows || []).map((row) => [rowKey(row), row]));

  const rows = [...grouped.entries()].map(([key, unsorted]): ProjectionRowFor<T> => {
    const events = [...unsorted].sort(eventOrder);
    const identity = events[0];
    let grossContracted: bigint | null = null;
    let excessRetired = 0n;
    const dispatchById = new Map(events.filter(isPhysicalDispatchEvidence).map((item) => [item.id, item]));
    const managerialExitsByReleaseId = new Map(events
      .filter(item => item.kind === 'PHYSICAL_EXIT' && item.sourceType === MANAGER_RECORDED_PAST_EXIT_SOURCE
        && typeof item.metadata?.cancellationReleaseId === 'string')
      .map(item => [item.metadata!.cancellationReleaseId, item]));
    const reversedReturns = new Set<string>();
    const returnedByDispatch = new Map<string, bigint>();
    let reserved = 0n;
    let dispatched = 0n;
    let unresolvedLegacy = 0n;
    const verifiedReturns = new Map(events
      .filter((item) => item.kind === 'GUARD_RETURN_VERIFIED' && item.guardReturnValidated)
      .map((item) => [item.id, parseShipmentQuantityToScaledInteger(item.quantity)]));
    const awaitingReturnAccounting = new Set(verifiedReturns.keys());
    const usedReturnCorrections = new Set<string>();
    let health: ShipmentProjectionHealth = 'CURRENT';
    const healthReasons: string[] = [];

    const worsenHealth = (next: ShipmentProjectionHealth, reason: string) => {
      if (healthPriority[next] > healthPriority[health]) health = next;
      if (!healthReasons.includes(reason)) healthReasons.push(reason);
    };

    for (const item of events) {
      const quantity = parseShipmentQuantityToScaledInteger(item.quantity);
      switch (item.kind) {
        case 'CONTRACTED_SET': grossContracted = quantity; break;
        case 'ALLOCATION_FINALIZED': reserved += quantity; break;
        case 'ALLOCATION_RELEASED': {
          const exit = managerialExitsByReleaseId.get(item.id);
          if (item.sourceType !== 'FINALIZED_LOADING_CANCELLATION' || !exit) {
            reserved -= quantity;
          } else if (exit.effectiveAt >= item.effectiveAt || exit.metadata?.allocationRevisionId !== item.metadata?.revisionId ||
              exit.metadata?.allocationLineId !== item.metadata?.revisionLineId || exit.metadata?.loadingId !== item.metadata?.loadingId ||
              parseShipmentQuantityToScaledInteger(exit.quantity) !== quantity) {
            worsenHealth('EVIDENCE_CONFLICT', 'Past exit does not match the cancellation release');
          }
          break;
        }
        case 'PHYSICAL_EXIT':
        case 'MANUAL_OUTAGE_EXIT': reserved -= quantity; dispatched += quantity; break;
        case 'DISPATCH_CORRECTION_POSTED':
          if (quantity < 0n) {
            if (item.metadata?.reversalOfId) {
              dispatched += quantity;
              break;
            }
            const returnEvidenceId = String(item.returnEvidenceId || item.metadata?.returnEvidenceId || '');
            const verifiedReturnQuantity = verifiedReturns.get(returnEvidenceId);
            if (!returnEvidenceId || verifiedReturnQuantity === undefined) {
              worsenHealth('EVIDENCE_CONFLICT', 'Negative return correction lacks verified Guard inbound evidence');
              break;
            }
            if (usedReturnCorrections.has(returnEvidenceId) || -quantity > verifiedReturnQuantity) {
              worsenHealth('EVIDENCE_CONFLICT', 'Verified Guard return evidence is reused or correction exceeds the accepted return');
              break;
            }
            usedReturnCorrections.add(returnEvidenceId);
            awaitingReturnAccounting.delete(returnEvidenceId);
          }
          dispatched += quantity;
          break;
        case 'EXCESS_RETURN_FINALIZED': {
          const dispatchId = item.dispatchEvidenceId || '';
          const dispatch = dispatchById.get(dispatchId);
          const failure = excessShipmentReturnEvidenceFailure(item, dispatch);
          if (!dispatch || failure) {
            worsenHealth('EVIDENCE_CONFLICT', failure || 'Excess return lacks matching physical dispatch evidence');
            break;
          }
          const reversal = item.metadata?.reversesReturnId;
          if (reversal) {
            const prior = events.find(candidate => candidate.id === reversal);
            const linkedLegacy = prior && !prior.metadata?.projectReturnDraftId && !item.metadata?.projectReturnDraftId
              && typeof item.metadata?.legacyFinalizationId === 'string' && item.metadata.legacyFinalizationId.length > 0
              && prior.sourceType === EXCESS_SHIPMENT_RETURN_SOURCE && prior.sourceId === item.metadata.legacyDraftRowId
              && prior.metadata?.returnCaseId === item.metadata.returnCaseId && item.sourceId === 'reverse-return:' + prior.id;
            if (!prior || prior.kind !== 'EXCESS_RETURN_FINALIZED' || prior.metadata?.reversesReturnId
              || (!linkedLegacy && (!prior.metadata?.projectReturnDraftId || prior.metadata.projectReturnDraftId !== item.metadata?.projectReturnDraftId))
              || prior.metadata?.disposition !== item.metadata?.disposition || prior.dispatchEvidenceId !== dispatchId
              || prior.quantity !== item.quantity || prior.effectiveAt > item.effectiveAt || reversedReturns.has(prior.id)) {
              worsenHealth('EVIDENCE_CONFLICT', 'Invalid reversal of project return');
              break;
            }
            reversedReturns.add(prior.id);
          }
          const net = reversal ? -quantity : quantity;
          const returned = (returnedByDispatch.get(dispatchId) || 0n) + net;
          if (quantity <= 0n || returned > parseShipmentQuantityToScaledInteger(dispatch.quantity)) {
            worsenHealth('EVIDENCE_CONFLICT', 'Excess return exceeds its remaining physical dispatch quantity');
            break;
          }
          returnedByDispatch.set(dispatchId, returned);
          if (!(item.metadata?.projectReturnDraftId && item.metadata.disposition === 'REDELIVERY')) {
            excessRetired += net;
          }
          dispatched -= net;
          break;
        }
        case 'GUARD_RETURN_VERIFIED': {
          if (!item.guardReturnValidated) {
            worsenHealth('EVIDENCE_CONFLICT', 'Guard return evidence was not validated against a completed inbound movement');
            break;
          }
          const dispatch = dispatchById.get(item.dispatchEvidenceId || '');
          if (dispatch) {
            const returned = (returnedByDispatch.get(dispatch.id) || 0n) + quantity;
            if (returned > parseShipmentQuantityToScaledInteger(dispatch.quantity)) {
              worsenHealth('EVIDENCE_CONFLICT', 'Guard return exceeds its remaining physical dispatch quantity');
            }
            returnedByDispatch.set(dispatch.id, returned);
          }
          break;
        }
        case 'LEGACY_UNRECONCILED_RESERVED':
          reserved += quantity;
          unresolvedLegacy += quantity;
          break;
        case 'LEGACY_DISPATCHED':
          if (item.metadata?.reviewOf) { reserved -= quantity; unresolvedLegacy -= quantity; }
          dispatched += quantity;
          break;
        case 'LEGACY_RELEASED':
          if (item.metadata?.reviewOf) { reserved -= quantity; unresolvedLegacy -= quantity; }
          break;
        case 'LEGACY_STILL_RESERVED':
          if (item.metadata?.reviewOf) unresolvedLegacy -= quantity;
          break;
        case 'PROJECTION_STALE': worsenHealth('STALE', 'Projection refresh is incomplete'); break;
        case 'EVIDENCE_CONFLICT':
          worsenHealth('EVIDENCE_CONFLICT', String(item.metadata?.reason || 'Source evidence conflicts'));
          break;
        case 'DISPATCH_CORRECTION_DRAFT': break;
      }
    }

    const contracted = grossContracted === null ? null : grossContracted - excessRetired;
    if (contracted === null) worsenHealth('EVIDENCE_CONFLICT', 'Contracted quantity evidence is missing');
    if (excessRetired > 0n && (dispatched < 0n || (contracted !== null && contracted < 0n))) {
      worsenHealth('EVIDENCE_CONFLICT', 'Excess retirement conflicts with dispatched or approved gross quantity');
    }
    if (reserved < 0n) worsenHealth('EVIDENCE_CONFLICT', 'Reserved quantity movement has no matching reservation');
    if (unresolvedLegacy > 0n) worsenHealth('LEGACY_UNRECONCILED', 'Legacy finalized loading awaits review');
    if (unresolvedLegacy < 0n) worsenHealth('EVIDENCE_CONFLICT', 'Legacy review has no matching held quantity');
    if (awaitingReturnAccounting.size > 0) worsenHealth('EVIDENCE_CONFLICT', 'Verified physical return awaits Accounting correction');

    const finalHealth = health as ShipmentProjectionHealth;
    const verified = lastVerified.get(key);
    const available = contracted === null ? 0n : contracted - reserved - dispatched;
    const closure = finalHealth === 'CURRENT' ? matchingRemainderClosure(events, available, cutoff) : undefined;
    const computed = contracted === null ? null : {
      contracted: formatShipmentQuantity(contracted),
      finalizedReserved: formatShipmentQuantity(reserved),
      physicallyDispatched: formatShipmentQuantity(dispatched),
      availableToLoad: formatShipmentQuantity(closure ? 0n : available),
      ...(excessRetired > 0n ? {
        approvedGrossContracted: formatShipmentQuantity(contracted + excessRetired),
        excessRetired: formatShipmentQuantity(excessRetired),
      } : {}),
    };
    const quantities = finalHealth !== 'CURRENT' && verified ? verified.quantities : computed;

    return {
      ...identityFor(identity),
      quantities,
      health: finalHealth,
      healthReasons,
      hasNegativeAvailability: quantities ? parseShipmentQuantityToScaledInteger(quantities.availableToLoad) < 0n : false,
      canAuthorizeLoading: finalHealth === 'CURRENT' && quantities !== null && parseShipmentQuantityToScaledInteger(quantities.availableToLoad) >= 0n,
      cutoff,
      lastVerifiedAt: finalHealth !== 'CURRENT' && verified ? verified.verifiedAt : finalHealth === 'CURRENT' ? cutoff : null,
      ...(closure ? { remainderClosure: closure } : {}),
      sourceEvidenceIds: events.map((item) => item.id).concat(closure ? [`remainder-closure:${closure.id}`] : []),
    };
  }).sort((left, right) => rowKey(left).localeCompare(rowKey(right)));

  const byUnit = new Map<string, { contracted: bigint; reserved: bigint; dispatched: bigint; available: bigint; affected: number; known: number; complete: boolean }>();
  for (const row of rows) {
    const aggregate = byUnit.get(row.unit) || { contracted: 0n, reserved: 0n, dispatched: 0n, available: 0n, affected: 0, known: 0, complete: true };
    if (!row.quantities) {
      aggregate.affected += 1;
      aggregate.complete = false;
    } else {
      aggregate.known += 1;
      aggregate.contracted += parseShipmentQuantityToScaledInteger(row.quantities.contracted);
      aggregate.reserved += parseShipmentQuantityToScaledInteger(row.quantities.finalizedReserved);
      aggregate.dispatched += parseShipmentQuantityToScaledInteger(row.quantities.physicallyDispatched);
      aggregate.available += parseShipmentQuantityToScaledInteger(row.quantities.availableToLoad);
      if (row.health !== 'CURRENT') {
        aggregate.affected += 1;
        aggregate.complete = false;
      }
    }
    byUnit.set(row.unit, aggregate);
  }

  return {
    mode,
    cutoff,
    rows,
    totalsByUnit: [...byUnit.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([unit, value]) => ({
      unit,
      contracted: value.known ? formatShipmentQuantity(value.contracted) : null,
      finalizedReserved: value.known ? formatShipmentQuantity(value.reserved) : null,
      physicallyDispatched: value.known ? formatShipmentQuantity(value.dispatched) : null,
      availableToLoad: value.known ? formatShipmentQuantity(value.available) : null,
      affectedRowCount: value.affected,
      isComplete: value.complete,
    })),
  };
}
