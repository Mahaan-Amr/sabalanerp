import { partnerServiceComponents } from '../../salesRounding';
import { exactQuantityText } from '../../exactQuantity';
import { Prisma } from '@prisma/client';
import { PartnerEventSchema, canonicalHash } from '@sabalanerp/partner-sales-contracts';
import { latestPartnerFinancialApproval, readPartnerOfficialPurchase } from '../accounting/officialPurchase';
import { readEffectivePartnerInvoiceApproval } from '../accounting/draftApproval';
import { multiply, sum } from '../reporting/money';
import type { PartnerLoadingSource } from './repository';
import type { LockedPartnerApprovedPricingVersion } from '../../pricedAllocationLedger';

const jsonObject = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const fixedMoney = (value: string) => {
  const [whole, fraction = ''] = value.split('.');
  if (whole.length > 26 || fraction.length > 12) throw new Error('Partner approved price exceeds the shipment money storage boundary.');
  return `${whole}.${fraction.padEnd(12, '0')}`;
};
export class PartnerShipmentPricingConflictError extends Error {}
function requirePricing(condition: unknown, message: string): asserts condition {
  if (!condition) throw new PartnerShipmentPricingConflictError(message);
}

async function readPublishedShipmentApproval(tx: Prisma.TransactionClient, source: PartnerLoadingSource) {
  const events = await tx.partnerCaseEvent.findMany({ where: { caseId: source.owner.caseId },
    orderBy: [{ sequence: 'asc' }, { id: 'asc' }], select: { evidence: true } });
  const published = events.flatMap(row => {
    const parsed = PartnerEventSchema.safeParse(jsonObject(row.evidence)?.publicEvent);
    return parsed.success ? [parsed.data] : [];
  });
  const approval = latestPartnerFinancialApproval(published);
  if (!approval) return;
  const now = (await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`)[0].now;
  const purchase = await readPartnerOfficialPurchase(tx, { internalRecordId: source.internalRecordId,
    approval, cutoff: now, asOf: now, voided: false });
  if (!purchase.covered || purchase.official?.invoice.status !== 'ISSUED') return;
  return { approval, invoiceRecordId: purchase.official.invoice.invoiceRecordId, preparation: purchase.official.invoice.preparation };
}

/** Bind wholesale shipment pricing to the approved invoice and its frozen preparation. */
export async function readPartnerApprovedShipmentPricing(tx: Prisma.TransactionClient, source: PartnerLoadingSource):
Promise<LockedPartnerApprovedPricingVersion & { preparationEvidenceHash: string }> {
  const evidence = await readEffectivePartnerInvoiceApproval(tx, {
    owner: source.owner, internalRecordId: source.internalRecordId, pendingReceivableOnly: true,
  })
    ?? await readPublishedShipmentApproval(tx, source);
  requirePricing(evidence, 'تأیید مالی رسمی سند فروش عمده برای نهایی‌سازی بارگیری لازم است.');
  const { approval: approved, invoiceRecordId, preparation } = evidence;
  if (preparation.owner.caseId !== source.owner.caseId || preparation.internalRecordId !== source.internalRecordId ||
      preparation.products.length !== new Set(preparation.products.map(row => row.productRowId)).size) {
    throw new PartnerShipmentPricingConflictError('شواهد قیمت مصوب فروش عمده با منبع بارگیری همخوان نیست.');
  }
  for (const row of source.rows) {
    const priced = preparation.products.find(product => product.productRowId === row.productRowId);
    requirePricing(priced && priced.unit === row.unit, 'ردیف تحویل در سند فروش عمده مصوب وجود ندارد.');
  }
  const rows = await Promise.all(preparation.products.map(async (row, ordinal) => {
    const total = fixedMoney(row.wholesaleLineTotal ?? multiply(row.quantity, row.wholesaleUnitPrice));
    const serviceEvidenceId = row.serviceRateEvidenceId;
    const priceRowId = serviceEvidenceId ? `partner-service-price:${await canonicalHash({owner: preparation.owner, productRowId: row.productRowId, serviceEvidenceId})}` : preparation.products.slice(0, ordinal).some(previous => previous.approvalEvidenceId === row.approvalEvidenceId)
      ? `partner-price:${await canonicalHash({ owner: preparation.owner, productRowId: row.productRowId, approvalEvidenceId: row.approvalEvidenceId })}`
      : row.approvalEvidenceId;
    requirePricing(priceRowId, 'شاهد نرخ خدمت یا تایید استعلام لازم است.');
    return { ...(preparation.totals.monetaryRounding?.policyVersion === 'sales-milli-rial-v1' ? {
      ...(row.wholesalePricing?.billingServices ? { components: partnerServiceComponents(row.wholesalePricing.billingServices) } : {}),
      salesRounding: true, materialTotal: row.wholesalePricing?.materialAmount,
    } : {}),
      id: priceRowId!, productRowId: row.productRowId, ordinal,
      contractedQuantity: exactQuantityText(row.quantity), unit: row.unit,
      canonicalAllInTotal: total, discountEligible: false, componentEvidence: {
        wholesaleUnitPrice: row.wholesaleUnitPrice, ...(row.approvalEvidenceId ? { approvalEvidenceId: row.approvalEvidenceId } : { serviceRateEvidenceId: row.serviceRateEvidenceId! }),
        financialApprovalEvidenceId: approved.financialApprovalEvidenceId }, integrityHash: await canonicalHash({
          schemaVersion: 1, sourceKind: 'PARTNER_CASE', owner: preparation.owner,
          productRowId: row.productRowId, quantity: row.quantity, unit: row.unit,
          wholesaleUnitPrice: row.wholesaleUnitPrice, ...(row.approvalEvidenceId ? { approvalEvidenceId: row.approvalEvidenceId } : { serviceRateEvidenceId: row.serviceRateEvidenceId! }),
          financialApprovalEvidenceId: approved.financialApprovalEvidenceId }) };
  }));
  const gross = fixedMoney(sum(rows.map(row => row.canonicalAllInTotal)));
  if (gross !== fixedMoney(preparation.totals.net) || preparation.totals.discount !== '0') {
    throw new PartnerShipmentPricingConflictError('جمع ردیف‌های قیمت مصوب با سند مالی همخوان نیست.');
  }
  const readinessEvidenceHash = await canonicalHash({ schemaVersion: 1, purpose: 'PARTNER_SHIPMENT_PRICING_READY',
    owner: preparation.owner, internalRecordId: preparation.internalRecordId,
    invoiceRecordId,
    financialApprovalEvidenceId: approved.financialApprovalEvidenceId,
    preparationEvidenceHash: preparation.evidenceHash });
  const base = { sourceKind: 'PARTNER_CASE' as const, caseId: source.owner.caseId, internalRecordId: source.internalRecordId,
    id: approved.financialApprovalEvidenceId, versionNumber: preparation.owner.revision,
    sourceFinancialRecordId: invoiceRecordId, approvedAt: approved.recordedAt,
    approvedBy: approved.actorId, schemaVersion: 1, currency: preparation.amount.currency,
    grossAmount: gross, discountAmount: '0.000000000000', netAmount: gross, readinessEvidenceHash, rows };
  const { readinessEvidenceHash: _readiness, ...hashable } = base;
  return { ...base, preparationEvidenceHash: preparation.evidenceHash, integrityHash: await canonicalHash(hashable) };
}
