import { assertRedeliveryUnused, RedeliveryError } from './projectReturnRedelivery';
import type { Prisma, ShipmentQuantityEvidence } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { exactQuantityText, parseExactQuantityAtoms as atoms, formatExactQuantityAtoms as format } from './exactQuantity';
import { EXCESS_SHIPMENT_RETURN_SOURCE } from './shipmentQuantityProjection';
import { lockShipmentTruth, persistShipmentQuantityProjection, readPhysicalDispatchReturnHolding,
  readShipmentQuantityProjection, shipmentQuantityEvidenceIntegrityHash, shipmentQuantitySourceFields } from './shipmentQuantityProjectionStore';
import { readPartnerShipmentQuantityProjection } from './partnerSales/fulfillment/quantityStore';
import { StoneReturnAllocationError } from './stoneReturnAllocationRules';
import type { ReturnGroup } from './projectReturnSettlement';

type Tx = Prisma.TransactionClient;
const conflict = (): never => { throw new StoneReturnAllocationError(409, 'شواهد تحویل یا ماندهٔ قابل بارگیری برای ثبت مرجوعی سازگار نیست.'); };

export function matchReturnQuantity(quantity: bigint, available: bigint) {
  const matched = available <= 0n ? 0n : available < quantity ? available : quantity;
  return { matched, pending: quantity - matched };
}

async function current(tx: Tx, dispatch: ShipmentQuantityEvidence, addedId?: string) {
  const projection = dispatch.partnerCaseId
    ? await readPartnerShipmentQuantityProjection(tx, dispatch.partnerCaseId)
    : await readShipmentQuantityProjection(tx, { contractId: dispatch.contractId! });
  const row = projection.rows.find(r => r.productRowId === dispatch.productRowId && r.unit === dispatch.unit &&
    ('lineageId' in r ? r.lineageId === dispatch.partnerLineageId : r.contractItemId === dispatch.contractItemId));
  if (!row?.quantities || row.health !== 'CURRENT' || (addedId && (!row.sourceEvidenceIds.includes(addedId) || row.hasNegativeAvailability))) return conflict();
  if (addedId && dispatch.contractId) await persistShipmentQuantityProjection(tx,
    await readShipmentQuantityProjection(tx, { contractId: dispatch.contractId }));
  return atoms(row.quantities.physicallyDispatched);
}

async function append(tx: Tx, dispatch: ShipmentQuantityEvidence, quantity: string,
  metadata: Record<string, string>, sourceId: string) {
  const at = new Date();
  const event = { ...shipmentQuantitySourceFields(dispatch), id: randomUUID(), productRowId: dispatch.productRowId,
    unit: dispatch.unit, kind: 'EXCESS_RETURN_FINALIZED' as const, quantity, dispatchEvidenceId: dispatch.id,
    effectiveAt: at.toISOString(), recordedAt: at.toISOString(), sourceType: EXCESS_SHIPMENT_RETURN_SOURCE,
    sourceId, sourceVersion: 1, metadata, integrityHash: '' };
  await tx.shipmentQuantityEvidence.create({ data: { ...event, effectiveAt: at, recordedAt: at,
    integrityHash: shipmentQuantityEvidenceIntegrityHash(event) } });
  await current(tx, dispatch, event.id);
  return event.id;
}

async function lock(tx: Tx, dispatch: ShipmentQuantityEvidence) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'SHIPMENT_EVIDENCE:' + dispatch.id}))`;
  if (dispatch.partnerCaseId) await tx.$queryRaw`SELECT id FROM partner_sale_cases WHERE id = ${dispatch.partnerCaseId} FOR UPDATE`;
  else await lockShipmentTruth(tx, [dispatch.contractItemId!]);
}

export async function deliverReturnWithin(tx: Tx, group: ReturnGroup, actorId: string, preview?: Map<string,bigint>) {
  const receipt = await tx.projectReturnCase.findUniqueOrThrow({ where: { id: group.caseId }, select: { createdAt: true } });
  const result: Array<{ itemId: string; evidenceIds: string[]; pendingRedeliveryQuantity: string;
    pendingFinalQuantity: string; reopenedQuantity: string }> = [];
  for (const [index, row] of group.rows.entries()) {
    const partnerCaseId = 'partnerCaseId' in row ? row.partnerCaseId : null;
    const dispatches = !partnerCaseId && !row.contractItemId ? [] : await tx.shipmentQuantityEvidence.findMany({
      where: { kind: { in: ['PHYSICAL_EXIT', 'MANUAL_OUTAGE_EXIT'] }, productRowId: row.productRowId,
        effectiveAt: { lte: receipt.createdAt }, unit: row.unit, id: row.dispatchEvidenceId ?? undefined,
        ...(partnerCaseId ? { partnerCaseId, partnerLineage: { internalRecordId: group.contractId } }
          : { contractId: group.contractId, contractItemId: row.contractItemId }) },
      orderBy: [{ effectiveAt: 'asc' }, { id: 'asc' }],
    });
    const evidenceIds: string[] = [];
    const pending = { REDELIVERY: atoms(row.redeliveryQuantity ?? '0'), FINAL: atoms(row.finalQuantity) };
    for (const dispatch of dispatches) {
      if (!pending.REDELIVERY && !pending.FINAL) break;
      if (!preview) await lock(tx, dispatch);
      const physical = await current(tx, dispatch);
      let capacity = dispatch.partnerCaseId
        ? atoms(exactQuantityText(dispatch.quantity)) - (await tx.shipmentQuantityEvidence.findMany({ where: {
          dispatchEvidenceId: dispatch.id, kind: { in: ['EXCESS_RETURN_FINALIZED', 'GUARD_RETURN_VERIFIED'] },
        } })).reduce((sum, item) => sum + ((item.metadata as Record<string, unknown>)?.reversesReturnId ? -1n : 1n)
          * atoms(exactQuantityText(item.quantity)), 0n)
        : atoms((await readPhysicalDispatchReturnHolding(tx, dispatch.id)).remainingQuantity);
      const dispatchKey = 'exit:' + dispatch.id;
      const rowKey = 'row:' + (dispatch.partnerLineageId ?? dispatch.contractItemId);
      capacity -= preview?.get(dispatchKey) ?? 0n;
      const available = physical - (preview?.get(rowKey) ?? 0n);
      if (available < capacity) capacity = available;
      for (const disposition of ['REDELIVERY', 'FINAL'] as const) {
        const part = matchReturnQuantity(pending[disposition], capacity);
        if (!part.matched) continue;
        pending[disposition] = part.pending;
        capacity -= part.matched;
        if (preview) {
          for (const key of [dispatchKey, rowKey]) preview.set(key, (preview.get(key) ?? 0n) + part.matched);
          continue;
        }
        evidenceIds.push(await append(tx, dispatch, format(part.matched), {
          returnCaseId: group.caseId, projectReturnDraftId: group.draftId, actorId, disposition,
          netRateRials: row.netRateRials!, itemId: row.itemId,
          ...(disposition === 'REDELIVERY' && { originalRials: row.amountRials, originalQuantity: row.quantity,
            ...(row.redeliveryAgreement && { agreementReference: row.redeliveryAgreement.reference,
              agreedRateRials: row.redeliveryAgreement.rateRials }) }),
        }, JSON.stringify([group.draftId, row.itemId, index, dispatch.id, disposition])));
      }
    }
    result.push({ itemId: row.itemId, evidenceIds, pendingRedeliveryQuantity: format(pending.REDELIVERY),
      pendingFinalQuantity: format(pending.FINAL), reopenedQuantity: format(atoms(row.redeliveryQuantity ?? '0') - pending.REDELIVERY) });
  }
  return result;
}

export async function undoDeliveryWithin(tx: Tx, ids: string[], draftId: string, actorId: string) {
  for (const id of ids) {
    const row = await tx.shipmentQuantityEvidence.findUniqueOrThrow({ where: { id }, include: { dispatchEvidence: true } });
    const metadata = row.metadata as Record<string,string>;
    if (!row.dispatchEvidence || row.kind !== 'EXCESS_RETURN_FINALIZED' ||
        metadata.projectReturnDraftId !== draftId || metadata.reversesReturnId) return conflict();
    await lock(tx, row.dispatchEvidence);
    if (metadata.disposition === 'REDELIVERY') {
      try { await assertRedeliveryUnused(tx, row); } catch (error) {
        if (error instanceof RedeliveryError) throw new StoneReturnAllocationError(409, error.message);
        throw error;
      }
    }
    await append(tx, row.dispatchEvidence, exactQuantityText(row.quantity), { ...metadata, actorId,
      reversesReturnId: id }, 'reverse-return:' + id);
  }
}

// A legacy finalization predates project draft metadata. Its receipt, draft rows,
// dispatch evidence and valuation layers must all match the verified historical base.
export async function reverseLegacyDeliveryWithin(tx: Tx,
  base: Awaited<ReturnType<typeof import('./projectReturnLegacyBase').readLegacyProjectReturnBase>>,
  postingId: string, actorId: string) {
  const layers = await tx.accountingInventoryValuationLayer.findMany({
    where: { identityId: base.inventoryIdentityId }, include: { consumptions: true },
  });
  if (layers.length !== base.rows.length) return conflict();
  for (const row of base.rows) {
    const layer = layers.find(item => item.sourceType === EXCESS_SHIPMENT_RETURN_SOURCE && item.sourceId === row.id);
    const prior = await tx.shipmentQuantityEvidence.findFirst({ where: {
      sourceId: row.id, kind: 'EXCESS_RETURN_FINALIZED', sourceType: EXCESS_SHIPMENT_RETURN_SOURCE,
      dispatchEvidenceId: row.dispatchEvidenceId,
    }, include: { dispatchEvidence: true } });
    if (!layer || layer.consumptions.length || !layer.quantity.eq(row.quantity) || !prior?.dispatchEvidence ||
        !prior.quantity.eq(row.quantity) || (prior.metadata as Prisma.JsonObject).returnCaseId !== base.receipt.id) return conflict();
    await lock(tx, prior.dispatchEvidence);
    await append(tx, prior.dispatchEvidence, exactQuantityText(prior.quantity), {
      returnCaseId: base.receipt.id, actorId, legacyDraftRowId: row.id, legacyFinalizationId: base.finalizationId,
      reversesReturnId: prior.id,
    }, 'reverse-return:' + prior.id);
    await tx.accountingInventoryLayerConsumption.create({ data: {
      id: randomUUID(), identityId: layer.identityId, layerId: layer.id, unit: layer.unit,
      quantity: layer.quantity, valueRials: layer.valueRials, purpose: 'PROJECT_RETURN_REVERSAL', sourceId: postingId,
    } });
  }
}
