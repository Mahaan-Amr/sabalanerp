import { cutAreaAmount } from './partnerSales/fulfillment/cutAreaAmount';
import { cutAreaShare } from './partnerSales/fulfillment/cutArea';
import { Prisma } from '@prisma/client';
import { canonicalHash } from '@sabalanerp/partner-sales-contracts';
import { canonicalApprovedPricingHash } from './approvedPricing/domain';
import { exactQuantityText } from './exactQuantity';
import { readAccountingDispatchContinuity } from './accountingDispatchContinuity';
import { commercialDeadlinePassed, isCommerciallyFinal } from './ordinaryContractLifecycle';
import { assertPartnerFinancialFinality } from './partnerSales/cases/commercialLifecycle';
import { readPartnerRevisionProjections } from './partnerSales/cases/lifecycle';
import { readShipmentQuantityProjection, resolveContractProductSnapshot, shipmentQuantityEvidenceIntegrityHash } from './shipmentQuantityProjectionStore';

type Tx = Prisma.TransactionClient;
const Decimal = Prisma.Decimal.clone({ precision: 100 });
const fixed = (n: Prisma.Decimal) => n.toFixed(12);
export class DispatchCommercialPricingError extends Error {}
const problem = (message: string): never => { throw new DispatchCommercialPricingError(message); };
const obj = (value: unknown): Record<string, any> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, any> : {};

type CommercialPriceRow = {
  contractId: string; contractNumber: string; productRowId: string; contractItemId?: string;
  quantity: string; unit: string; gross: string; discount: string; description: string; code: string;
  productSnapshot?: Prisma.JsonValue;
};
export type CommercialPricingPlan = {
  modeRevision: number;
  sellerId: string;
  currency: string;
  contracts: { id: string; revision: number; payable?: string }[];
  partner: { caseId: string; internalRecordId: string; counterpartyId: string; counterpartyName: string } | null;
  rows: CommercialPriceRow[];
};

export async function readOrdinaryCommercialPricing(tx: Tx, contractIds: string[]): Promise<CommercialPricingPlan | undefined> {
  const mode = await readAccountingDispatchContinuity(tx);
  if (!mode.activatedAt) return undefined;
  const contracts = await tx.salesContract.findMany({ where: { id: { in: contractIds } }, orderBy: { id: 'asc' },
    include: { items: { where: { retiredAt: null }, include: { product: { select: { namePersian: true, code: true } } } } } });
  if (!contracts.length || contracts.length !== contractIds.length) return problem('قراردادهای بارگیری کامل نیستند.');
  const owner = contracts[0].responsibleSellerId;
  const currency = contracts[0].currency;
  if (contracts.some(contract => contract.responsibleSellerId !== owner || contract.currency !== currency))
    return problem('در حالت نبود حسابدار، همه قراردادهای یک بارگیری باید فروشنده و ارز یکسان داشته باشند.');
  if (contracts.some(contract => contract.partnerKind || contract.partnerCaseId || !isCommerciallyFinal(contract) ||
      commercialDeadlinePassed(contract)))
    return problem('فقط نسخهٔ قطعی و معتبر قرارداد را می‌توان در نبود حسابدار ارسال کرد.');
  const rows: CommercialPriceRow[] = [];
  for (const contract of contracts) {
    const quantities = await readShipmentQuantityProjection(tx, { contractId: contract.id });
    const quantityByItem = new Map(quantities.rows.map(row => [row.contractItemId, row]));
    const gross = contract.items.reduce((sum, item) => sum.plus(item.totalPrice), new Decimal(0));
    const payable = contract.totalAmount;
    if (!payable || !gross.isPositive() || payable.lt(0) || payable.gt(gross))
      return problem('جمع قیمت اقلام با مبلغ نسخه قطعی قرارداد مطابقت ندارد.');
    const discount = gross.minus(payable);
    const discountEvidence = obj(obj(contract.contractData).discount);
    if (discount.gt(0) && (discountEvidence.enabled !== true || !new Decimal(discountEvidence.amount ?? -1).eq(discount)))
      return problem('شاهد تخفیف نسخه قطعی قرارداد معتبر نیست.');
    for (const item of contract.items) {
      const quantity = quantityByItem.get(item.id);
      const resolved = resolveContractProductSnapshot(contract.contractData, item);
      if (!item.productRowId || !quantity?.quantities || quantity.health !== 'CURRENT' || !resolved.snapshot)
        return problem('شاهد مقدار ردیف قرارداد قطعی کامل نیست.');
      rows.push({ contractId: contract.id, contractNumber: contract.contractNumber, productRowId: item.productRowId,
        contractItemId: item.id, quantity: quantity.quantities.contracted, unit: quantity.unit,
        gross: fixed(item.totalPrice), discount: fixed(discount.mul(item.totalPrice).div(gross)),
        description: item.product?.namePersian || '', code: item.product?.code || '', productSnapshot: resolved.snapshot });
    }
  }
  return { modeRevision: mode.revision, sellerId: owner, currency, partner: null,
    contracts: contracts.map(contract => ({ id: contract.id, revision: contract.commercialRevision, payable: contract.totalAmount?.toFixed() })), rows };
}

export async function readPartnerCommercialPricing(tx: Tx, owner: { caseId: string; revision: number; integrityHash: string }): Promise<CommercialPricingPlan | undefined> {
  const mode = await readAccountingDispatchContinuity(tx);
  if (!mode.activatedAt) return undefined;
  const contract = await assertPartnerFinancialFinality(tx, owner.caseId);
  const views = await readPartnerRevisionProjections(tx, owner);
  const accounting = views?.accounting;
  const root = await tx.partnerSaleCase.findUnique({ where: { id: owner.caseId },
    select: { headRevision: true, integrityHash: true, profile: { select: { userId: true } } } });
  if (!accounting || !root || root.headRevision !== owner.revision || root.integrityHash !== owner.integrityHash)
    return problem('شاهد قطعی قیمت فروش سبلان به همکار معتبر نیست.');
  return { modeRevision: mode.revision, sellerId: root.profile.userId, currency: accounting.totals.currency,
    contracts: [{ id: contract.id, revision: contract.commercialRevision, payable: accounting.totals.payable }],
    partner: { caseId: owner.caseId, internalRecordId: accounting.recordId,
      counterpartyId: accounting.commercialAccountId, counterpartyName: accounting.debtor.displayName },
    rows: accounting.products.map(row => ({ contractId: contract.id, contractNumber: contract.contractNumber,
      productRowId: row.productRowId, quantity: row.quantity, unit: row.unit,
      gross: fixed(new Decimal(row.wholesaleLineTotal ?? new Decimal(row.wholesaleUnitPrice).mul(row.quantity))),
      discount: '0.000000000000', code: '', description: row.description })),
  };
}

type Line = { snapshot: Prisma.JsonValue; id: string; productRowId: string; sourceContractId: string | null; sourceContractItemId: string | null; quantity: Prisma.Decimal; unit: string };
function projectCommercialLines(plan: CommercialPricingPlan, lines: Line[]) {
  return lines.map(line => {
    const row = plan.rows.find(entry => entry.productRowId === line.productRowId &&
      (plan.partner || entry.contractId === line.sourceContractId && entry.contractItemId === line.sourceContractItemId));
    if (!row || row.unit !== line.unit || line.quantity.lte(0) || line.quantity.gt(row.quantity))
      return problem('مقدار بارگیری با مقدار مصوب ردیف قرارداد قطعی مطابقت ندارد.');
    const area = plan.partner && cutAreaShare(line.snapshot, line.quantity);
    if (area && !new Decimal(area.totalMaterial).eq(row.quantity)) return problem('مقدار سنگ مصرفی با ردیف تجاری مطابقت ندارد.');
    const ratio = new Decimal(line.quantity).div(row.quantity);
    const share = (total: string) => area ? cutAreaAmount(total, plan.currency, area)
      : new Decimal(total).mul(ratio).toDecimalPlaces(12);
    const grossAmount = share(row.gross);
    const discountAmount = share(row.discount);
    return { allocationRevisionLineId: line.id, contractId: row.contractId, contractItemId: row.contractItemId ?? '',
      contractNumber: row.contractNumber, productRowId: line.productRowId, quantity: exactQuantityText(line.quantity),
      unit: line.unit, grossAmount: fixed(grossAmount), discountAmount: fixed(discountAmount),
      netAmount: fixed(grossAmount.minus(discountAmount)), description: row.description, code: row.code,
      ...(row.productSnapshot ? { productSnapshot: row.productSnapshot } : {}) };
  });
}

// Ordinary product snapshots are persisted ERP JSON and can contain numeric
// measurements. Allocation prices and quantities remain exact decimal strings.
const commercialEvidenceHash = (value: unknown) => `sha256-v2:${canonicalApprovedPricingHash(value)}`;

export async function bindDispatchCommercialPricing(tx: Tx, revisionId: string, plan: CommercialPricingPlan) {
  const rows = await tx.logisticsAllocationRevisionLine.findMany({ where: { revisionId }, orderBy: { id: 'asc' } });
  const content = { currency: plan.currency, contracts: plan.contracts, partner: plan.partner,
    lines: projectCommercialLines(plan, rows) };
  const identity = { revisionId, modeRevision: plan.modeRevision, sellerId: plan.sellerId };
  const integrityHash = commercialEvidenceHash({ ...identity, content });
  await tx.dispatchCommercialPricing.create({ data: { ...identity, content, integrityHash } });
  if (!plan.partner) {
    const at = (await tx.logisticsAllocationRevision.findUniqueOrThrow({ where: { id: revisionId }, select: { finalizedAt: true } })).finalizedAt;
    for (const row of plan.rows) {
      const sourceVersion = Math.max(1, plan.contracts.find(contract => contract.id === row.contractId)!.revision);
      const sourceId = `${row.contractId}:${sourceVersion}:${row.contractItemId}`;
      const baseline = { id: '', sourceId, sourceVersion, sourceType: 'COMMERCIAL_QUANTITY_FOR_DISPATCH',
        contractId: row.contractId, contractItemId: row.contractItemId!, productRowId: row.productRowId,
        unit: row.unit, quantity: exactQuantityText(row.quantity), kind: 'CONTRACTED_SET' as const,
        effectiveAt: at.toISOString(), recordedAt: at.toISOString(), integrityHash: '',
        metadata: { commercialRevision: sourceVersion } };
      const hash = shipmentQuantityEvidenceIntegrityHash(baseline);
      const { id: _id, ...stored } = baseline;
      await tx.shipmentQuantityEvidence.createMany({ skipDuplicates: true,
        data: { ...stored, effectiveAt: at, recordedAt: at, integrityHash: hash } });
    }
  }
  return integrityHash;
}

export type DispatchCommercialContent = {
  currency: string; contracts: CommercialPricingPlan['contracts']; partner: CommercialPricingPlan['partner'];
  lines: ReturnType<typeof projectCommercialLines>;
};

export async function readDispatchCommercialPricing(tx: Tx, revisionId: string) {
  const row = await tx.dispatchCommercialPricing.findUnique({ where: { revisionId },
    include: { revision: { select: { lines: true } } } });
  if (!row) return null;
  const content = row.content as unknown as DispatchCommercialContent;
  const payload = { revisionId, modeRevision: row.modeRevision, sellerId: row.sellerId, content };
  const expectedHash = row.integrityHash.startsWith('sha256-v1:') ? await canonicalHash(payload) : commercialEvidenceHash(payload);
  if (row.integrityHash !== expectedHash ||
      content.lines.length !== row.revision.lines.length ||
      row.revision.lines.some(line => !content.lines.some(saved => saved.allocationRevisionLineId === line.id &&
        saved.productRowId === line.productRowId && saved.unit === line.unit && saved.quantity === exactQuantityText(line.quantity))))
    return problem('شاهد قیمت تجاری تخصیص تغییر کرده است.');
  return { ...row, content };
}

export async function assertDispatchCommercialPricingCurrent(tx: Tx, revisionId: string,
  Conflict: new (message: string) => Error = DispatchCommercialPricingError) {
  const proof = await readDispatchCommercialPricing(tx, revisionId);
  if (!proof) return false;
  const ids = proof.content.contracts.map(row => row.id).sort();
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "sales_contracts" WHERE "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR UPDATE`);
  const current = await tx.salesContract.findMany({ where: { id: { in: ids } } });
  if (current.length !== ids.length || current.some(contract => contract.isInactive ||
      contract.status === 'CANCELLED' || contract.status === 'EXPIRED' ||
      !proof.content.contracts.some(source => source.id === contract.id && source.revision === contract.commercialRevision))) {
    throw new Conflict('نسخهٔ قطعی قرارداد تغییر کرده است؛ بارگیری نیاز به بازبینی دارد.');
  }
  return true;
}
