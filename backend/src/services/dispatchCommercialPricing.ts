import { parseCanonicalProductGraph, projectCanonicalProductGraph } from '@sabalanerp/contract-product-graph';
import { isContractRowDiscountEligible } from './contractDiscountEvidence';
import { partnerServiceComponents, distributeSalesAmount, runningAmount, salesComponents, type SalesComponent } from './salesRounding';
import { widthCut, widthCutGross } from './widthCut';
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
  serviceTarget?: string; components?: SalesComponent[]; salesRounding?: boolean; materialTotal?: string; productSnapshot?: Prisma.JsonValue; loadedBefore?: string;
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
    include: { productGraphState: { select: { graph: true } },
      items: { orderBy: { id: 'asc' }, where: { retiredAt: null }, include: { product: { select: { namePersian: true, code: true } } } } } });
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
    const data = obj(contract.contractData);
    const salesRounding = obj(data.monetaryRounding).policyVersion === 'sales-milli-rial-v1';
    const services = salesRounding && Array.isArray(data.serviceRows)
      ? data.serviceRows.reduce((sum: Prisma.Decimal, row: unknown) => sum.plus(obj(row).totalPrice), new Decimal(0))
      : new Decimal(0);
    const payable = contract.totalAmount;
    if (!payable || !gross.gt(0) || services.lt(0) || payable.lt(0) || payable.gt(gross.plus(services)))
      return problem('جمع قیمت اقلام با مبلغ نسخه قطعی قرارداد مطابقت ندارد.');
    const discount = gross.plus(services).minus(payable);
    const discountEvidence = obj(data.discount);
    if ((discount.gt(0) || discountEvidence.enabled === true) &&
        (discountEvidence.enabled !== true || !new Decimal(discountEvidence.amount ?? -1).eq(discount)))
      return problem('شاهد تخفیف نسخه قطعی قرارداد معتبر نیست.');
    const graph = salesRounding && contract.productGraphState
      ? parseCanonicalProductGraph(contract.productGraphState.graph) : undefined;
    const projected = graph && projectCanonicalProductGraph(graph, 'accounting').products;
    if (salesRounding && (!projected || projected.length !== contract.items.length))
      return problem('شواهد قیمت محصولات قرارداد کامل نیست.');
    const bases = (projected ?? []).map(row => {
      const item = contract.items.find(item => item.productRowId === row.productRowId);
      if (!item) return problem('ردیف نسخه قطعی قرارداد پیدا نشد.');
      const base = new Decimal(row.baseAmountToman ?? '0');
      const eligible = discount.gt(0) && isContractRowDiscountEligible(
        obj(resolveContractProductSnapshot(contract.contractData, item).snapshot), base, row.productRowId, () => undefined);
      return { productRowId: row.productRowId, basis: item.totalPrice.toFixed(), discount: eligible ? base.toFixed() : '0' };
    });
    const supplements = distributeSalesAmount(services.toFixed(), currency, bases);
    const discounts = salesRounding ? distributeSalesAmount(discount.toFixed(), currency,
      bases.map(row => ({ ...row, basis: row.discount }))) : undefined;
    for (const item of contract.items) {
      const rowDiscount = discounts ? new Decimal(discounts.get(item.productRowId!)!) : discount.mul(item.totalPrice).div(gross);
      const quantity = quantityByItem.get(item.id);
      const resolved = resolveContractProductSnapshot(contract.contractData, item);
      if (!item.productRowId || !quantity?.quantities || quantity.health !== 'CURRENT' || !resolved.snapshot)
        return problem('شاهد مقدار ردیف قرارداد قطعی کامل نیست.');
      const canonical = graph?.rows.find(row => row.productRowId === item.productRowId);
      const operations = projected?.find(row => row.productRowId === item.productRowId)?.operations;
      if (canonical && !new Decimal(canonical.commercial.totalAmountToman ?? '-1').eq(item.totalPrice))
        return problem('مبلغ محصول با نسخه قطعی قرارداد مطابقت ندارد.');
      rows.push({ serviceTarget: supplements.get(item.productRowId), components: canonical ? salesComponents(canonical.commercial.calculationSnapshot, operations) : undefined,
        contractId: contract.id, contractNumber: contract.contractNumber, productRowId: item.productRowId,
        contractItemId: item.id, quantity: quantity.quantities.contracted,
        loadedBefore: new Decimal(quantity.quantities.finalizedReserved).plus(quantity.quantities.physicallyDispatched).toFixed(), unit: quantity.unit,
        gross: fixed(item.totalPrice), salesRounding, discount: fixed(rowDiscount),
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
  const salesRounding = accounting.totals.monetaryRounding?.policyVersion === 'sales-milli-rial-v1';
  const loaded = new Map<string, Prisma.Decimal>();
  if (salesRounding) {
    const prior = await tx.logisticsAllocationRevisionLine.findMany({
      where: { sourceKind: 'PARTNER_CASE', partnerCaseId: owner.caseId,
        revision: { candidate: { status: { in: ['PENDING', 'ACCEPTED'] } } } },
      select: { productRowId: true, quantity: true },
    });
    for (const line of prior) loaded.set(line.productRowId, (loaded.get(line.productRowId) ?? new Decimal(0)).plus(line.quantity));
  }
  return { modeRevision: mode.revision, sellerId: root.profile.userId, currency: accounting.totals.currency,
    contracts: [{ id: contract.id, revision: contract.commercialRevision, payable: accounting.totals.payable }],
    partner: { caseId: owner.caseId, internalRecordId: accounting.recordId,
      counterpartyId: accounting.commercialAccountId, counterpartyName: accounting.debtor.displayName },
    rows: accounting.products.map(row => ({ ...(salesRounding ? { salesRounding,
      components: partnerServiceComponents(row.wholesalePricing?.billingServices),
      materialTotal: row.wholesalePricing?.materialAmount, loadedBefore: loaded.get(row.productRowId)?.toFixed() ?? '0' } : {}), contractId: contract.id, contractNumber: contract.contractNumber,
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
    const share = (total: string, includeServices = false) => area
      ? cutAreaAmount(total, plan.currency, area, includeServices ? row.materialTotal : undefined, row.components)
      : new Decimal(total).mul(ratio).toDecimalPlaces(12);
    const product = obj(row.productSnapshot);
    const cut = widthCut(obj(product.smartCutPlan).widthCut);
    const quantityBasis = row.loadedBefore === undefined ? undefined : {
      contractedQuantity: row.quantity, beforeQuantity: row.loadedBefore,
      afterQuantity: new Decimal(row.loadedBefore).plus(line.quantity).toFixed() };
    // This plan is shared by all drivers finalized under the same row locks.
    if (quantityBasis) row.loadedBefore = quantityBasis.afterQuantity;
    const productAmount = !area && row.components?.length && quantityBasis
      ? runningAmount(row.gross, plan.currency, quantityBasis, row.components, cut)
      : cut && quantityBasis
      ? widthCutGross(cut, quantityBasis, row.gross, String(product.originalTotalPrice), plan.currency)
      : row.salesRounding && quantityBasis && !area ? runningAmount(row.gross, plan.currency, quantityBasis) : share(row.gross, true);
    const serviceAmount = row.serviceTarget && quantityBasis
      ? runningAmount(row.serviceTarget, plan.currency, quantityBasis) : new Decimal(0);
    const grossAmount = productAmount.plus(serviceAmount);
    const discountAmount = row.salesRounding && quantityBasis ? runningAmount(row.discount, plan.currency, quantityBasis) : share(row.discount);
    return { allocationRevisionLineId: line.id, contractId: row.contractId, contractItemId: row.contractItemId ?? '',
      contractNumber: row.contractNumber, productRowId: line.productRowId, quantity: exactQuantityText(line.quantity),
      unit: line.unit, grossAmount: fixed(grossAmount), discountAmount: fixed(discountAmount),
      netAmount: fixed(grossAmount.minus(discountAmount)), description: row.description, code: row.code,
      ...(row.salesRounding ? { salesRounding: true, productGross: row.gross } : {}),
      ...(!serviceAmount.isZero() ? { serviceAmount: fixed(serviceAmount) } : {}),
      ...(row.components?.some(part => part.material) ? { approvedMaterialArea: row.components.find(part => part.material)!.quantity } : {}),
      ...(quantityBasis ? { quantityBasis } : {}),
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
