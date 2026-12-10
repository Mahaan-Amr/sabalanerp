import assert from 'node:assert/strict';
import { test } from 'node:test';
import { goalTemplates, validateGoalFilters } from '../sellerGoals/metrics';

test('range goals reuse the five monthly templates and accept only catalog-owned filters', () => {
  for (const key of ['FINALIZED_CONTRACT', 'CASH_RECEIPTS', 'CHEQUES_RECEIVED', 'ISSUED_INVOICES', 'OUTBOUND_CARGO']) {
    assert.equal(goalTemplates.find(template => template.key === key)?.unit, 'TOMAN');
  }
  assert.deepEqual(validateGoalFilters('FINALIZED_CONTRACT', {saleKind: 'ORDINARY'}), {saleKind: 'ORDINARY'});
  assert.throws(() => validateGoalFilters('FINALIZED_CONTRACT', {saleKind: 'STANDARD'}));
  assert.throws(() => validateGoalFilters('FINALIZED_CONTRACT', {sellerId: 'another'}));
  assert.throws(() => validateGoalFilters('CASH_RECEIPTS', {saleKind: 'ORDINARY'}));
  assert.throws(() => validateGoalFilters('constructor', {}));
});

import { Prisma } from '@prisma/client';
import { evaluateGoalMetric, evaluateTeamGoalMetric, type GoalMetricContext } from '../sellerGoals/metrics';

const start = new Date('2026-03-20T20:30:00Z');
const end = new Date('2026-03-22T20:30:00Z');
const access = {userId: 'seller', role: 'USER', departmentId: 'sales', canManage: false, canCompany: false};

function context(stub: object): GoalMetricContext {
  return {db: stub as Prisma.TransactionClient, sellerId: 'seller', access, start, end};
}

test('range contract counts do not depend on the frozen amount or disclose source identities', async () => {
  const fact = {id: 'audit', contractId: 'contract', sellerId: 'seller', occurredAt: start, reference: 'private-number',
    amount: null, currency: 'UNKNOWN', customerId: 'customer'};
  const result = await evaluateGoalMetric('FINALIZED_CONTRACT_COUNT', {saleKind: 'ORDINARY'}, context({
    partnerProfile: {findUnique: async () => null},
    $queryRaw: async () => [fact],
    salesContract: {findMany: async () => [{id: 'contract'}]},
  }));
  assert.equal(result.actual, '1');
  assert.deepEqual(result.evidence, [{id: 'row-1', occurredAt: start, reference: 'قرارداد قطعی', value: '1'}]);
});

test('distinct customers contribute once in the range and missing customer identity makes the result unavailable', async () => {
  const fact = {id: 'audit', contractId: 'contract', sellerId: 'seller', occurredAt: start, reference: 'private-number',
    amount: '100', currency: 'TOMAN', customerId: 'customer'};
  const facts = [fact, {...fact, id: 'later', contractId: 'second', occurredAt: new Date(start.getTime() + 1000)}];
  const db = {partnerProfile: {findUnique: async () => null}, $queryRaw: async () => facts,
    salesContract: {findMany: async () => [{id: 'contract'}, {id: 'second'}]}};
  const filters = {saleKind: 'ORDINARY'};
  assert.deepEqual(await evaluateGoalMetric('FINALIZED_CUSTOMER_COUNT', filters, context(db)), {
    actual: '1', evidence: [{id: 'row-1', occurredAt: start, reference: 'مشتری قرارداد قطعی', value: '1'}],
  });
  assert.deepEqual(await evaluateGoalMetric('FINALIZED_CUSTOMER_COUNT', filters, context({
    ...db, $queryRaw: async () => [...facts, {...fact, customerId: null}],
  })), {actual: null, evidence: []});
});

test('Sales realization counts use recorded realization even when several historical events are returned', async () => {
  const realized = {contractId: 'contract', effectiveAt: start, contract: {partnerCaseId: null}};
  const result = await evaluateGoalMetric('SALES_REALIZATION_COUNT', {saleKind: 'ORDINARY'}, context({
    partnerProfile: {findUnique: async () => null}, $queryRaw: async () => [],
    salesReportingEvent: {findMany: async () => [realized, realized]},
  }));
  assert.equal(result.actual, '1');
  assert.equal(result.evidence[0]?.value, '1');
});

test('a later valid financial approval supersedes an earlier contract registration', async () => {
  const approval = (id: string, contractId: string, financiallyApprovedAt: Date, amount: string) => ({
    id, contractId, financiallyApprovedAt, amount: new Prisma.Decimal(amount), currency: 'IRR',
    kind: 'INVOICE_CANDIDATE', status: 'POSTED', metadata: {},
  });
  const result = await evaluateGoalMetric('ACCOUNTING_REGISTERED_AMOUNT', {saleKind: 'ORDINARY'}, context({
    partnerProfile: {findUnique: async () => null},
    $queryRaw: async () => [],
    salesContract: {findMany: async () => [{id: 'first', partnerCaseId: null}, {id: 'second', partnerCaseId: null}]},
    accountingFinancialRecord: {findMany: async () => [
      approval('previous', 'first', start, '950'),
      {...approval('replacement', 'first', end, '850'), metadata: {replacesRecordId: 'previous'}},
      approval('current', 'second', start, '250'),
    ]},
  }));
  assert.equal(result.actual, '25');
  assert.deepEqual(result.evidence.map(row => row.value), ['25']);
});

test('product volume uses the frozen line unit and commercial net excludes the attributable discount', async () => {
  const fact = {id: 'audit', contractId: 'contract', sellerId: 'seller', occurredAt: start, reference: 'private-number',
    amount: '160', currency: 'TOMAN', customerId: 'customer', contractData: {products: [
      {rowId: 'one', productId: 'product', productType: 'prepared', preparedUnit: 'count', preparedQuantity: '3', totalPrice: '100', originalTotalPrice: '100', meta: {isLayer: false}},
      {rowId: 'two', productId: 'product', productType: 'prepared', preparedUnit: 'squareMeter', preparedQuantity: '2', totalPrice: '100', originalTotalPrice: '100', meta: {isLayer: false}},
    ], discount: {enabled: true, amount: '40', baseSubtotal: '200', percent: '20', currency: 'TOMAN'},
    payment: {currency: 'TOMAN', totalContractAmount: '160'}}};
  const db = {partnerProfile: {findUnique: async () => null}, $queryRaw: async () => [fact],
    salesContract: {findMany: async () => [{id: 'contract'}]}};
  const filters = {productId: 'product', saleKind: 'ORDINARY'};
  assert.equal((await evaluateGoalMetric('FINALIZED_PRODUCT_QUANTITY_PIECE', filters, context(db))).actual, '3');
  assert.equal((await evaluateGoalMetric('FINALIZED_PRODUCT_NET_AMOUNT', filters, context(db))).actual, '160');
  assert.deepEqual((await evaluateGoalMetric('FINALIZED_PRODUCT_NET_AMOUNT', filters, context(db))).evidence.map(row => row.value), ['80', '80']);
});

test('collection rate uses due obligations and signed clearance movements through the exclusive end', async () => {
  const payment = {id: 'payment', contractId: 'contract', receivableId: 'due', method: 'CHECK', checkStatus: 'RETURNED',
    amount: new Prisma.Decimal(50), currency: 'IRR', status: 'REVERSED', occurredAt: end, metadata: {collectionMovements: [
      {kind: 'CHECK_CLEARED', amount: '50', effectiveAt: new Date(start.getTime() - 3000).toISOString()},
      {kind: 'CHECK_RETURNED', amount: '-50', effectiveAt: end.toISOString()},
    ]}};
  const db = {partnerProfile: {findUnique: async () => null}, $queryRaw: async () => [],
    salesContract: {findMany: async () => [{id: 'contract', realizedSellerId: 'seller', reportingEvents: []}]},
    accountingReceivable: {findMany: async () => [{id: 'due', contractId: 'contract', dueDate: start,
      originalAmount: new Prisma.Decimal(200), currency: 'IRR', paymentStatuses: [payment]}]}};
  const filters = {saleKind: 'ORDINARY'};
  const measured = await evaluateGoalMetric('COLLECTION_RATE', filters, context(db));
  assert.equal(measured.actual, '25');
  assert.equal(measured.evidence[0]?.value, '25');
  const empty = await evaluateGoalMetric('COLLECTION_RATE', filters, context({...db,
    accountingReceivable: {findMany: async () => []}}));
  assert.deepEqual(empty, {actual: null, evidence: []});
});

test('team collection combines due and collected amounts rather than averaging rates', async () => {
  const obligation = (sellerId: string, due: number, collected?: number) => ({
    id: 'due-' + sellerId, contractId: sellerId, dueDate: start, originalAmount: new Prisma.Decimal(due), currency: 'IRR',
    paymentStatuses: collected ? [{
      id: 'payment-' + sellerId, contractId: sellerId, receivableId: 'due-' + sellerId, method: 'CASH',
      amount: new Prisma.Decimal(collected), currency: 'IRR', status: 'RECEIVED', metadata: {collectionMovements: [
        {kind: 'RECEIVED', amount: String(collected), effectiveAt: start.toISOString()},
      ]},
    }] : [],
  });
  const result = await evaluateTeamGoalMetric('COLLECTION_RATE', {saleKind: 'ORDINARY'}, {
    ...context({partnerProfile: {findUnique: async () => null}, $queryRaw: async () => [],
      salesContract: {findMany: async ({where}: {where: {AND: [unknown, {OR: [{realizedSellerId: string}]}]}}) => {
        const sellerId = where.AND[1].OR[0].realizedSellerId;
        return [{id: sellerId, realizedSellerId: sellerId, reportingEvents: []}];
      }},
      accountingReceivable: {findMany: async () => [obligation('seller', 100, 100), obligation('second', 300)]},
    }),
    access: {...access, canManage: true},
  }, ['seller', 'second']);
  assert.equal(result.actual, '25');
  assert.deepEqual([...result.actuals], [['seller', '100'], ['second', '0']]);
  assert.equal(result.additive, false);
});

test('team realization growth compares pooled periods even when a member has no baseline', async () => {
  const result = await evaluateTeamGoalMetric('SALES_REALIZATION_COUNT_GROWTH', {saleKind: 'ORDINARY'}, {
    ...context({
      partnerProfile: {findUnique: async () => null},
      salesReportingEvent: {findMany: async ({where}: {where: {sellerId: string; effectiveAt: {gte: Date}}}) => {
        const current = where.effectiveAt.gte >= start;
        const contracts = where.sellerId === 'seller' ? (current ? ['shared', 'second'] : ['earlier']) : (current ? ['shared'] : []);
        return contracts.map(contractId => ({contractId, effectiveAt: start, contract: {partnerCaseId: null}}));
      }},
    }),
    access: {...access, canManage: true},
  }, ['seller', 'other']);
  assert.equal(result.actual, '100');
  assert.deepEqual([...result.actuals], [['seller', '100'], ['other', null]]);
  assert.equal(result.additive, false);
});
