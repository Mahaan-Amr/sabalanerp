import { groupedDeliveryEvidence } from './legacyLoadingEvidence';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import {
  approvedPricingOperationalContractItemId, buildApprovedPricingVersion, canonicalApprovedPricingHash as digest,
  lockFinancialApprovalRecord, persistedApprovedPricingInclude, persistedApprovedPricingRowIntegrityMatches,
  persistedApprovedPricingVersionIntegrityMatches, PrismaApprovedPricingRepository,
  publishCurrentApprovedPricingReadinessWithinTransaction, sealApprovedPricing,
  type ApprovedPricingAuditContext,
} from './approvedPricing';
import { isCommerciallyFinal } from './ordinaryContractLifecycle';
import { hasFinancialDispatchApproval } from './contractDispatchCredit';
import {
  captureContractQuantityVersionAtFinancialApproval, lockShipmentTruth, mapPersistedEvidence,
  readShipmentQuantityProjection, shipmentQuantityEvidenceHashMatches,
} from './shipmentQuantityProjectionStore';

type Tx = Prisma.TransactionClient;
const object = (value: unknown) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Missing contract evidence');
  return value as Record<string, unknown>;
};

// A legacy optimizer stored zero pieces and scheduled the actual metres. Recover a
// missing link from a unique match or a fully reconciled group in a single
// frozen delivery. The normal optimizer verifier still checks the plan,
// production, graph, unit, invoice and all quantities. Never edit frozen evidence.
class LoadingRepairPricingRepository extends PrismaApprovedPricingRepository {
  protected override readonly recoverLegacyLoadingRows = true;

  override async loadSource(id: string) {
    const source = await super.loadSource(id);
    if (source?.contract.productGraph?.quantityPolicyProvenance?.producer !== 'LEGACY_MIGRATION') return source;
    const data = object(source.contract.contractData);
    const snapshot = object(source.leaf.sourceSnapshot);
    if (!Array.isArray(data.products) || !Array.isArray(data.deliveries) || data.deliveries.length !== 1
      || !Array.isArray(snapshot.deliveries) || snapshot.deliveries.length !== 1) return source;
    const wizard = object(data.deliveries[0]);
    const delivery = object(snapshot.deliveries[0]);
    if (!Array.isArray(wizard.products) || !Array.isArray(delivery.products)) return source;
    const scheduled = wizard.products.map(p => ({ ...object(p) }));
    const persisted = delivery.products.map(p => ({ ...object(p) }));
    const groups = groupedDeliveryEvidence(source.contract.contractNumber, data.products, scheduled, persisted, String(delivery.id));
    if (groups) {
      const compatibility = source.contract.productGraph.compatibility;
      if (!compatibility) throw new Error('Missing migration evidence');
      compatibility.deliveryGroups = groups;
      source.contract.contractData = { ...data, deliveries: [{ ...wizard, products: scheduled }] };
      return source;
    }
    for (const [index, product] of data.products.entries()) {
      if (!product.rowId || product.smartCutDerivedQuantity !== true || product.productType !== 'longitudinal'
        || persisted.some(p => p.productRowId === product.rowId)) continue;
      const plan = new Prisma.Decimal(String(product.smartCutPlan?.totalRequestedLengthM));
      const matches = scheduled.filter(p => p.productId === product.productId && p.unit === 'meter'
        && new Prisma.Decimal(String(p.quantity)).toDecimalPlaces(3).eq(plan.toDecimalPlaces(3)));
      if (matches.length !== 1 || matches[0].productIndex !== index
        || (matches[0].productRowId != null && matches[0].productRowId !== product.rowId)) continue;
      const amount = new Prisma.Decimal(String(matches[0].quantity)).toDecimalPlaces(2);
      const rows = persisted.filter(p => p.productId === product.productId && amount.eq(String(p.quantity)));
      if (rows.length !== 1 || rows[0].productRowId != null || rows[0].deliveryId !== delivery.id) continue;
      matches[0].productRowId = product.rowId;
      rows[0].productRowId = product.rowId;
    }
    source.contract.contractData = { ...data, deliveries: [{ ...wizard, products: scheduled }] };
    source.leaf.sourceSnapshot = { ...snapshot, deliveries: [{ ...delivery, products: persisted }] };
    return source;
  }
}

export const legacyLoadingScope = {
  contractNumber: { notIn: ['100127', '100138', '100186', '100207'] },
  commercialFlowVersion: 0, partnerKind: null, partnerCaseId: null, isInactive: false,
  status: { in: ['SIGNED', 'APPROVED', 'PRINTED'] },
  items: { some: { retiredAt: null, shipmentQuantityEvidence: { none: { kind: 'CONTRACTED_SET' } } } },
} satisfies Prisma.SalesContractWhereInput;

// Pure reads for the manifest. Repeated under locks before any write.
export async function planLegacyLoadingRepair(tx: Tx, contractId: string) {
  const contract = await tx.salesContract.findFirstOrThrow({
    where: { ...legacyLoadingScope, id: contractId },
    include: { items: { orderBy: { id: 'asc' } }, shipmentQuantityEvidence: { orderBy: { id: 'asc' } },
      approvedPricingHead: true, approvedPricingVersions: { include: persistedApprovedPricingInclude },
      _count: { select: { logisticsLoadingLines: true, logisticsLoadingDriverAllocations: true } } },
  });
  if (!isCommerciallyFinal(contract) || contract.items.some(i => i.retiredAt)
    || contract._count.logisticsLoadingLines || contract._count.logisticsLoadingDriverAllocations)
    throw new Error('Prior fulfillment, retired rows or non-final contract');
  const records = await tx.accountingFinancialRecord.findMany({
    where: { contractId, kind: 'INVOICE_CANDIDATE', status: { not: 'VOIDED' }, voidedAt: null, financiallyApprovedAt: { not: null } },
    select: { id: true, sourceSnapshot: true, customerId: true, financiallyApprovedAt: true, financiallyApprovedBy: true },
  });
  const record = records[0];
  if (records.length !== 1 || !record.financiallyApprovedAt || !record.financiallyApprovedBy
    || record.customerId !== contract.customerId || !await hasFinancialDispatchApproval(tx, contractId))
    throw new Error('A single matching approved invoice is required');
  const data = object(contract.contractData);
  const frozen = object(record.sourceSnapshot);
  const original = object(frozen.contractData);
  const corrections = await tx.accountingCorrectionRequest.findMany({
    where: { contractId }, select: { id: true, status: true, resolvedAt: true }, orderBy: { id: 'asc' },
  });
  const hold = corrections.some(q => q.status !== 'RESOLVED' && q.status !== 'CANCELLED');
  if (!Array.isArray(data.products) || !Array.isArray(original.products)) throw new Error('Missing product lists');
  let identical = digest(data.products) === digest(original.products);
  if (contract.contractNumber === '100162') {
    const current = data.products.length === 1 && data.products[0];
    const prior = original.products.length === 1 && original.products[0];
    if (!current || !prior || !contract.totalAmount?.eq(62400000)
      || object(data.payment).totalContractAmount !== object(original.payment).totalContractAmount
      || digest(data.discount ?? null) !== digest(original.discount ?? null)
      || !corrections.some(q => q.status === 'RESOLVED' && q.resolvedAt && q.resolvedAt > record.financiallyApprovedAt!)
      || current.width !== '40' || prior.width !== 40 || prior.widthUnit !== 'cm' || prior.length !== 0.8
      || prior.quantity !== 125 || prior.squareMeters !== 40 || prior.calibrationCutEnabled !== true
      || current.calibrationCutEnabled !== false || !Array.isArray(current.finishings) || current.finishings.length
      || prior.finishings != null || !prior.rowId || !current.rowId || current.rowId === prior.rowId) throw new Error('Unverified single-row correction');
    const { rowId, finishings, ...fields } = current;
    identical = digest({ ...fields, rowId: prior.rowId, width: 40, calibrationCutEnabled: true }) === digest(prior);
  }
  if (frozen.id !== contractId || frozen.customerId !== contract.customerId || frozen.currency !== contract.currency
    || !contract.totalAmount?.eq(String(frozen.totalAmount))
    || !identical || !data.projectId || data.projectId !== original.projectId
    || !await tx.projectAddress.count({ where: { id: String(data.projectId), customerId: contract.customerId, isActive: true } }))
    throw new Error('Contract, approval snapshot or project differs');
  const conflicts = new Map<string, string>();
  for (const entry of contract.shipmentQuantityEvidence) {
    if (entry.kind === 'CONTRACTED_SET' && entry.sourceType === 'FINANCIALLY_APPROVED_CONTRACT_QUANTITY_VERSION'
      && entry.quantity.isZero() && entry.sourceId === `${record.id}:${entry.contractItemId}`
      && contract.items.some(i => i.id === entry.contractItemId && i.productRowId === entry.productRowId
        && i.productType === 'longitudinal' && i.quantity.isZero())
      && shipmentQuantityEvidenceHashMatches(mapPersistedEvidence(entry))) continue;
    if (!entry.contractItemId || entry.sourceType !== 'CONTRACT_QUANTITY_VERSION_CAPTURE_CONFLICT'
      || entry.kind !== 'EVIDENCE_CONFLICT' || entry.sourceId !== `${record.id}:${entry.contractItemId}`
      || conflicts.has(entry.contractItemId) || !shipmentQuantityEvidenceHashMatches(mapPersistedEvidence(entry)))
      throw new Error('Shipment history requires independent reconciliation');
    conflicts.set(entry.contractItemId, entry.id);
  }

  const repository = new LoadingRepairPricingRepository(tx);
  const source = await repository.loadSource(record.id);
  if (!source) throw new Error('Missing financial source');
  const version = contract.approvedPricingVersions[0];
  if (contract.approvedPricingVersions.length > 1 || (version && (
    version.id !== contract.approvedPricingHead?.currentVersionId || version.sourceFinancialRecordId !== record.id
    || !persistedApprovedPricingVersionIntegrityMatches(version)
    || version.rows.some(row => !persistedApprovedPricingRowIntegrityMatches(version, row)))))
    throw new Error('Pricing history requires independent reconciliation');
  const prices = version?.rows ?? buildApprovedPricingVersion(source, 1).rows;
  const products = object(source.contract.contractData).products;
  const rawProducts = data.products;
  if (!Array.isArray(products) || prices.length !== contract.items.length || products.length !== prices.length)
    throw new Error('Incomplete approved rows');
  const positions = new Set<number>();
  const bindings = contract.items.map(item => {
    const link = source.contract.productGraph?.compatibility?.liveContractItemRebindings?.find(r => r.linkedContractItemId === item.id);
    const sourceItemId = link?.sourceContractItemId ?? item.id;
    const row = prices.find(r => r.contractItemId === sourceItemId && (!link || link.productRowId === r.productRowId));
    if (!row?.productRowId || (item.productRowId && item.productRowId !== row.productRowId)
      || !new Prisma.Decimal(row.contractedQuantity).gt(0)) throw new Error('Missing or conflicting approved row');
    const index = products.findIndex(p => p.rowId === row.productRowId);
    const product = products[index];
    const frozenItem = source.contract.items.find(i => i.id === sourceItemId);
    if (!product || (rawProducts[index]?.rowId && rawProducts[index].rowId !== row.productRowId)
      || (rawProducts[index]?.productRowId && rawProducts[index].productRowId !== row.productRowId)
      || positions.has(index) || product.productId !== item.productId || product.productType !== item.productType
      || frozenItem?.productRowId !== row.productRowId || !item.quantity.eq(frozenItem.quantity)
      || !item.totalPrice.eq(frozenItem.totalPrice) || (product.productRowId && product.productRowId !== row.productRowId))
      throw new Error('Live item, approved item and graph disagree');
    positions.add(index);
    return { itemId: item.id, sourceItemId, previousId: item.productRowId, rowId: row.productRowId, index,
      quantity: row.contractedQuantity.toString(), unit: row.unit };
  });
  const plan = { contractId, hold, needsSnapshotIds: rawProducts.some(p => !p.rowId), contractNumber: contract.contractNumber, financialRecordId: record.id,
    approvedAt: record.financiallyApprovedAt, pricingVersionId: version?.id ?? null, bindings,
    conflicts: [...conflicts], sourceHash: digest({ snapshot: record.sourceSnapshot, liveProducts: data.products, livePayment: data.payment,
      corrections: corrections.map(q => ({ ...q, resolvedAt: q.resolvedAt?.toISOString() })),
      graph: source.contract.productGraph, invoiceItems: [...source.leaf.invoiceItems].sort((a, b) => a.id.localeCompare(b.id)),
      approvalActor: record.financiallyApprovedBy, invoiceAmount: source.leaf.amount }) };
  return { ...plan, fingerprint: digest({ ...plan, approvedAt: plan.approvedAt.toISOString() }) };
}

// Only for an admitted maintenance caller. No application request, startup or scheduled job runs repairs.
export async function repairLegacyLoading(plan: Awaited<ReturnType<typeof planLegacyLoadingRepair>>,
  actorId: string, audit: ApprovedPricingAuditContext) {
  if (!actorId.trim()) throw new Error('Repair actor required');
  return prisma.$transaction(async tx => {
    const { contractId, financialRecordId } = plan;
    await lockFinancialApprovalRecord(tx, financialRecordId);
    await tx.$queryRaw(Prisma.sql`SELECT id FROM sales_contracts WHERE id = ${contractId} FOR UPDATE`);
    await lockShipmentTruth(tx, plan.bindings.map(row => row.itemId));
    const current = await planLegacyLoadingRepair(tx, contractId);
    if (current.hold) throw new Error('Open sales correction prevents repair');
    if (current.fingerprint !== plan.fingerprint) throw new Error('Repair evidence changed');
    // A re-created item must already own its verified graph identity when the
    // pricing foreign key is checked. Roll back both writes on any discrepancy.
    for (const row of current.bindings) {
      if (!row.previousId) await tx.contractItem.update({
        where: { id: row.itemId, contractId, productRowId: null }, data: { productRowId: row.rowId },
      });
    }
    const { version } = await sealApprovedPricing(new LoadingRepairPricingRepository(tx, audit), financialRecordId);
    if (version.rows.length !== current.bindings.length || current.bindings.some(binding =>
      !version.rows.some(row => row.contractItemId === binding.sourceItemId && row.productRowId === binding.rowId
        && row.unit === binding.unit && new Prisma.Decimal(row.contractedQuantity).eq(binding.quantity)))) {
      throw new Error('Persisted price rows differ from reviewed loading evidence');
    }
    // Patch identity only. Do not round-trip historical monetary JSON through JavaScript.
    const ids = [...current.bindings].sort((a, b) => a.index - b.index).map(row => row.rowId);
    if (current.needsSnapshotIds) await tx.$executeRaw(Prisma.sql`UPDATE sales_contracts SET "contractData" = jsonb_set("contractData", '{products}',
      (SELECT jsonb_agg(product || jsonb_build_object('rowId', ids.value) ORDER BY pos)
       FROM jsonb_array_elements("contractData"->'products') WITH ORDINALITY AS p(product, pos)
       JOIN jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) WITH ORDINALITY AS ids(value, pos) USING (pos))),
      "updatedAt" = CURRENT_TIMESTAMP WHERE id = ${contractId}`);
    await publishCurrentApprovedPricingReadinessWithinTransaction(tx, { contractId, pricingVersionId: version.id,
      sourceFinancialRecordId: financialRecordId, evaluatedBy: actorId });
    await captureContractQuantityVersionAtFinancialApproval(tx, { contractId, financialRecordId,
      approvedAt: current.approvedAt, repair: { recordedAt: new Date(), conflicts: new Map(current.conflicts) } });
    const result = await readShipmentQuantityProjection(tx, { contractId });
    for (const binding of current.bindings) {
      const row = result.rows.find(r => r.contractItemId === binding.itemId && r.productRowId === binding.rowId);
      if (!row?.canAuthorizeLoading || row.health !== 'CURRENT' || row.unit !== binding.unit || !row.quantities
        || !new Prisma.Decimal(binding.quantity).eq(row.quantities.availableToLoad))
        throw new Error('Repaired balance does not match approved quantity');
    }
    await tx.accountingAuditLog.create({ data: { actorId, action: 'LEGACY_LOADING_IDENTITY_REPAIRED',
      contractId, recordId: financialRecordId, note: audit.reason,
      beforeState: { fingerprint: current.fingerprint, conflicts: current.conflicts, sourceHash: current.sourceHash },
      afterState: { bindings: current.bindings, pricingVersionId: version.id, correlationId: audit.correlationId } } });
    return current.contractNumber;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30000 });
}
