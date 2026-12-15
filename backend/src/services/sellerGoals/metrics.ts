import type { Prisma } from '@prisma/client';
import { commitmentActorIsPartner, commitmentContractScope, commitmentPartnerCaseVisible, requireEvidenceSeller } from '../sellerCommitments/contractScope';
import { commitmentProviders } from '../sellerCommitments/providers';
import { amountInToman, CommitmentDecimal } from '../sellerCommitments/money';
import { commercialFinalityFacts } from '../sellerCommitments/finalizedContracts';
import { CommitmentError, type CommitmentEvidenceAccess, type CommitmentEvidenceContext } from '../sellerCommitments/types';
import { commercialProductValues } from './commercialProducts';
import { collectionObligationsBySeller, collectionRate, collectionTotals } from './collectionRate';
import { treasuryCashMovements } from './treasuryCashMovements';
import { recordedCashMovements } from './recordedCashMovements';
import { ordinaryReceiptContracts } from '../sellerCommitments/ordinaryReceiptContracts';
import { visibleEvidence } from '../sellerCommitments/detailAccess';
import { accountingRegistrations, createdOrdinaryContracts } from './contractIndicators';
import { growthValue, previousGrowthPeriod, realizationCountGrowth } from './realizationGrowth';

export type GoalMetricUnit = 'TOMAN' | 'COUNT' | 'PERCENT' | 'DAY' | 'M2' | 'M' | 'PIECE';
export type GoalMetricDirection = 'AT_LEAST' | 'AT_MOST';
export type GoalTemplate = {
  key: string;
  category: string;
  label: string;
  unit: GoalMetricUnit;
  direction: GoalMetricDirection;
  filters: string[];
};
export type GoalMetricEvidence = {id: string; occurredAt: Date; reference: string; value: string; note?: string};
export type GoalMetricContext = {db: Prisma.TransactionClient; sellerId: string; access: CommitmentEvidenceAccess; start: Date; end: Date};
export type GoalMetricResult = {actual: string | null; evidence: GoalMetricEvidence[]};

const sales = 'قرارداد و فروش';
const outcomes = 'رشد و نتیجه فروش';
const customers = 'مشتریان';
const products = 'محصولات';
const accounting = 'حسابداری و وصول';
const template = (key: string, category: string, label: string, unit: GoalMetricUnit, filters: string[] = [],
  direction: GoalMetricDirection = 'AT_LEAST'): GoalTemplate => ({key, category, label, unit, direction, filters});

export const goalTemplates: GoalTemplate[] = [
  template('FINALIZED_CONTRACT', sales, commitmentProviders.FINALIZED_CONTRACT.label, 'TOMAN', ['saleKind']),
  template('FINALIZED_CONTRACT_COUNT', sales, 'تعداد قراردادهای قطعی', 'COUNT', ['saleKind']),
  template('ORDINARY_CONTRACT_CREATED_COUNT', sales, 'تعداد قراردادهای عادی ثبت‌شده توسط فروشنده', 'COUNT'),
  template('SALES_REALIZATION_COUNT', outcomes, 'تعداد فروش‌های محقق‌شده', 'COUNT', ['saleKind']),
  template('SALES_REALIZATION_COUNT_GROWTH', outcomes, 'رشد تعداد تحقق فروش نسبت به بازهٔ قبل', 'PERCENT', ['saleKind']),
  template('FINALIZED_CUSTOMER_COUNT', customers, 'تعداد مشتریان قراردادهای قطعی', 'COUNT', ['saleKind']),
  template('FINALIZED_PRODUCT_NET_AMOUNT', products, 'مبلغ خالص محصول در قراردادهای قطعی', 'TOMAN', ['saleKind', 'productId']),
  template('FINALIZED_PRODUCT_QUANTITY_M2', products, 'مقدار محصول در قراردادهای قطعی (متر مربع)', 'M2', ['saleKind', 'productId']),
  template('FINALIZED_PRODUCT_QUANTITY_M', products, 'مقدار محصول در قراردادهای قطعی (متر طول)', 'M', ['saleKind', 'productId']),
  template('FINALIZED_PRODUCT_QUANTITY_PIECE', products, 'تعداد قطعه محصول در قراردادهای قطعی', 'PIECE', ['saleKind', 'productId']),
  template('CUSTOMER_CASH_COLLECTIONS', accounting, 'دریافت نقدی از مشتریان', 'TOMAN'),
  template('CASH_RECEIPTS', accounting, commitmentProviders.CASH_RECEIPTS.label, 'TOMAN'),
  template('CHEQUES_RECEIVED', accounting, commitmentProviders.CHEQUES_RECEIVED.label, 'TOMAN'),
  template('COLLECTION_RATE', accounting, 'نرخ وصول مطالبات سررسیدشده', 'PERCENT', ['saleKind']),
  template('ACCOUNTING_REGISTERED_COUNT', accounting, 'تعداد قراردادهای ثبت‌شدهٔ معتبر در حسابداری', 'COUNT', ['saleKind']),
  template('ACCOUNTING_REGISTERED_AMOUNT', accounting, 'مبلغ قراردادهای ثبت‌شدهٔ معتبر در حسابداری', 'TOMAN', ['saleKind']),
  template('ISSUED_INVOICES', sales, commitmentProviders.ISSUED_INVOICES.label, 'TOMAN'),
  template('OUTBOUND_CARGO', sales, commitmentProviders.OUTBOUND_CARGO.label, 'TOMAN'),
];

function goalTemplate(key: string) {
  const definition = goalTemplates.find(row => row.key === key);
  if (!definition) throw new CommitmentError(400, 'شاخص فروش معتبر انتخاب کنید.');
  return definition;
}

export function validateGoalFilters(templateKey: string, input: unknown): Record<string, string> {
  const definition = goalTemplate(templateKey);
  if (input === undefined) input = {};
  if (typeof input !== 'object' || input === null || Array.isArray(input) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input))) {
    throw new CommitmentError(400, 'فیلترهای شاخص معتبر نیست.');
  }
  const filters: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!definition.filters.includes(key) || typeof value !== 'string' ||
      (key === 'saleKind' && !['ORDINARY', 'PARTNER'].includes(value)) ||
      (key === 'productId' && !/^[a-zA-Z0-9_-]{1,128}$/.test(value))) {
      throw new CommitmentError(400, 'فیلترهای شاخص معتبر نیست.');
    }
    filters[key] = value;
  }
  if (definition.filters.includes('productId') && !filters.productId) {
    throw new CommitmentError(400, 'محصول را انتخاب کنید.');
  }
  return filters;
}

type Contribution = Omit<GoalMetricEvidence, 'id' | 'value'> & {value: Prisma.Decimal | string};

function sumEvidence(rows: Contribution[]): GoalMetricResult {
  const actual = rows.reduce((sum, row) => sum.plus(row.value), new CommitmentDecimal(0));
  const evidence = rows.sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())
    .map((row, index) => ({...row, id: 'row-' + (index + 1), value: new CommitmentDecimal(row.value).toFixed()}));
  return {actual: actual.toFixed(), evidence};
}

const unavailable: GoalMetricResult = {actual: null, evidence: []};

async function salesRealizations(range: CommitmentEvidenceContext, saleKind?: string) {
  const {db, access, sellerId, month} = range;
  const partner = await commitmentActorIsPartner(db, access);
  if (partner && saleKind === 'ORDINARY') return [];
  const partitions: Prisma.SalesContractWhereInput[] = [];
  if (!partner && saleKind !== 'PARTNER') partitions.push({partnerKind: null, partnerCaseId: null});
  if (saleKind !== 'ORDINARY') partitions.push({partnerKind: 'PARTNER_CUSTOMER', partnerCaseId: {not: null}});
  const events = await db.salesReportingEvent.findMany({
    where: {eventType: 'REALIZED', sellerId, effectiveAt: {gte: month.start, lt: month.end},
      contract: {AND: [await commitmentContractScope(range), {OR: partitions}]}},
    orderBy: [{effectiveAt: 'asc'}, {id: 'asc'}],
    select: {contractId: true, effectiveAt: true, contract: {select: {partnerCaseId: true}}},
  });
  const seen = new Set<string>();
  const result: Array<Contribution & {contractId: string}> = [];
  for (const event of events) {
    if (seen.has(event.contractId)) continue;
    seen.add(event.contractId);
    if (event.contract.partnerCaseId &&
      !await commitmentPartnerCaseVisible(db, access, sellerId, event.contract.partnerCaseId)) continue;
    result.push({contractId: event.contractId, occurredAt: event.effectiveAt, reference: 'رویداد تحقق فروش', value: '1'});
  }
  return result;
}

export async function evaluateGoalMetric(templateKey: string, input: Record<string, string>, context: GoalMetricContext): Promise<GoalMetricResult> {
  const filters = validateGoalFilters(templateKey, input);
  const definition = goalTemplate(templateKey);
  requireEvidenceSeller(context.access, context.sellerId);
  const range: CommitmentEvidenceContext = {...context, month: {key: '', start: context.start, end: context.end}};
  if (templateKey === 'CUSTOMER_CASH_COLLECTIONS') {
    const partner = await commitmentActorIsPartner(range.db, range.access);
    const ordinary = partner ? new Map<string, string>() : await ordinaryReceiptContracts(range);
    const [standalone, treasury] = await Promise.all([recordedCashMovements(range, ordinary), treasuryCashMovements(range, ordinary)]);
    if (!treasury) return unavailable;
    const rows = treasury.concat(standalone);
    if ('teamSellerIds' in range.access) {
      return sumEvidence(rows.map(({occurredAt, value}) => ({occurredAt, value, reference: definition.label})));
    }
    if (!rows.length) return sumEvidence([]);
    const evidence = await visibleEvidence(range, rows.map(({value, ...row}, index) => ({
      ...row, amountToman: value, id: 'receipt-' + (index + 1),
    })), definition.label);
    return sumEvidence(evidence.map(({occurredAt, reference, note, amountToman}) => ({occurredAt, reference, note, value: amountToman})));
  }
  if (templateKey === 'COLLECTION_RATE') return collectionRate(range, filters.saleKind);
  if (templateKey === 'ORDINARY_CONTRACT_CREATED_COUNT') {
    const rows = await createdOrdinaryContracts(range);
    return rows ? sumEvidence(rows) : unavailable;
  }
  if (templateKey === 'ACCOUNTING_REGISTERED_COUNT' || templateKey === 'ACCOUNTING_REGISTERED_AMOUNT') {
    const rows = await accountingRegistrations(range, filters.saleKind, templateKey === 'ACCOUNTING_REGISTERED_COUNT');
    return rows ? sumEvidence(rows) : unavailable;
  }
  if (templateKey === 'SALES_REALIZATION_COUNT_GROWTH') {
    return realizationCountGrowth(context, async period => String((await salesRealizations({
      ...range, month: {...range.month, ...period},
    }, filters.saleKind)).length));
  }
  if (definition.filters.includes('productId')) {
    const unit = definition.unit;
    if (unit !== 'TOMAN' && unit !== 'M2' && unit !== 'M' && unit !== 'PIECE') return unavailable;
    const facts = await commercialFinalityFacts(range, {...filters, includeSnapshot: true});
    const values = await commercialProductValues(range, facts, filters.productId, unit);
    return values ? sumEvidence(values) : unavailable;
  }
  if (templateKey === 'SALES_REALIZATION_COUNT') {
    const rows = await salesRealizations(range, filters.saleKind);
    return sumEvidence(rows.map(({occurredAt, reference, value}) => ({occurredAt, reference, value})));
  }
  if (templateKey === 'FINALIZED_CUSTOMER_COUNT') {
    const contracts = await commercialFinalityFacts(range, filters);
    const firstByCustomer = new Map<string, Date>();
    for (const fact of contracts) {
      if (!fact.customerId) return unavailable;
      const first = firstByCustomer.get(fact.customerId);
      if (!first || fact.occurredAt < first) firstByCustomer.set(fact.customerId, fact.occurredAt);
    }
    return sumEvidence([...firstByCustomer.values()].map(occurredAt => ({
      occurredAt, reference: 'مشتری قرارداد قطعی', value: '1',
    })));
  }
  if (templateKey === 'FINALIZED_CONTRACT_COUNT' || templateKey === 'FINALIZED_CONTRACT') {
    const contracts = await commercialFinalityFacts(range, filters);
    const rows: Contribution[] = [];
    for (const fact of contracts) {
      const value = templateKey === 'FINALIZED_CONTRACT_COUNT' ? '1' :
        fact.amount !== null && fact.currency && amountInToman(fact.amount, fact.currency);
      if (!value) return unavailable;
      rows.push({occurredAt: fact.occurredAt, reference: 'قرارداد قطعی', value});
    }
    return sumEvidence(rows);
  }
  const rows = await commitmentProviders[templateKey].evidence(range);
  return sumEvidence(rows.map(row => ({occurredAt: row.occurredAt, reference: definition.label, value: row.amountToman})));
}

export async function evaluateTeamGoalMetric(templateKey: string, input: unknown,
  context: Omit<GoalMetricContext, 'sellerId'>, sellerIds: string[]) {
  const filters = validateGoalFilters(templateKey, input);
  const actuals = new Map<string, string | null>();
  const range = (sellerId: string, period = {start: context.start, end: context.end}): CommitmentEvidenceContext =>
    ({...context, sellerId, month: {key: '', ...period}});
  let actual: string | null = null;
  let additive = false;
  if (templateKey === 'COLLECTION_RATE') {
    const obligations = await collectionObligationsBySeller(range(sellerIds[0]), sellerIds, filters.saleKind);
    if (obligations) {
      for (const [id, items] of obligations) {
        actuals.set(id, collectionTotals(items).actual?.toFixed() ?? null);
      }
      actual = collectionTotals([...obligations.values()].flat()).actual?.toFixed() ?? null;
    }
  } else if (templateKey === 'SALES_REALIZATION_COUNT_GROWTH' || templateKey === 'SALES_REALIZATION_COUNT') {
    const growth = templateKey === 'SALES_REALIZATION_COUNT_GROWTH';
    const prior = growth ? previousGrowthPeriod(context) : undefined;
    const currentIds = new Set<string>();
    const previousIds = new Set<string>();
    let personalTotal = 0;
    for (const id of sellerIds) {
      const current = await salesRealizations(range(id), filters.saleKind);
      current.forEach(row => currentIds.add(row.contractId));
      personalTotal += current.length;
      if (!prior) {
        actuals.set(id, String(current.length));
        continue;
      }
      const previous = await salesRealizations(range(id, prior), filters.saleKind);
      previous.forEach(row => previousIds.add(row.contractId));
      actuals.set(id, growthValue(current.length, previous.length));
    }
    actual = growth ? growthValue(currentIds.size, previousIds.size) : String(currentIds.size);
    additive = !growth && personalTotal === currentIds.size;
  } else if (templateKey === 'FINALIZED_CUSTOMER_COUNT') {
    const combined = new Set<string>();
    let complete = true;
    let personalTotal = 0;
    for (const id of sellerIds) {
      const facts = await commercialFinalityFacts(range(id), filters);
      const customers = new Set(facts.flatMap(row => row.customerId ? [row.customerId] : []));
      customers.forEach(customer => combined.add(customer));
      personalTotal += customers.size;
      const valid = facts.every(row => row.customerId);
      complete &&= valid;
      actuals.set(id, valid ? String(customers.size) : null);
    }
    if (complete) actual = String(combined.size);
    additive = complete && combined.size === personalTotal;
  } else {
    for (const id of sellerIds) {
      actuals.set(id, (await evaluateGoalMetric(templateKey, filters, {...context, sellerId: id})).actual);
    }
    additive = true;
    let combined = new CommitmentDecimal(0);
    for (const value of actuals.values()) {
      if (value === null) return {actual, actuals, additive};
      combined = combined.plus(value);
    }
    actual = combined.toFixed();
  }
  return {actual, actuals, additive};
}
