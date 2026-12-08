import assert from 'node:assert/strict';
import test from 'node:test';
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { buildSalesReport, buildSalesReportPage, buildSalesReportSummary } from '../salesReportingService';

test('sales summary and full-report trend evidence preserve effective-date amounts', async (t) => {
  const access = { userId: 'manager', role: 'ADMIN', canManage: true, canCompany: true, canOpenSalesSource: true };
  const query = { from: '2026-04-01T12:00:00Z', to: '2026-04-12T12:00:00Z' };
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-04-12T10:00:00Z') });
  const contracts = [
    { id: 'realized', eventType: 'REALIZED', amount: '300.25', effectiveAt: '2026-04-03T10:00:00Z' },
    { id: 'adjusted', eventType: 'ADJUSTMENT', amount: '-19.75', effectiveAt: '2026-04-03T11:00:00Z' },
    { id: 'outside', eventType: 'REALIZED', amount: '1000', effectiveAt: '2026-03-01T10:00:00Z' },
  ].map(({ id, eventType, amount, effectiveAt }) => ({
    id, status: 'PRINTED', customerId: id, contractNumber: id, commercialFlowVersion: 0,
    responsibleSellerId: 'seller', realizedSellerId: 'seller', createdBy: 'seller', partnerKind: null, partnerCaseId: null,
    totalAmount: new Prisma.Decimal(amount), createdAt: new Date('2026-02-15T10:00:00Z'),
    updatedAt: new Date(effectiveAt), realizedAt: new Date(effectiveAt), realizedAmount: new Prisma.Decimal(amount),
    customer: { firstName: id }, items: [], deliveries: [], payments: [],
    reportingEvents: [{ contractId: id, eventType, amount: new Prisma.Decimal(amount), effectiveAt: new Date(effectiveAt), sellerId: 'seller' }],
  }));
  const owner = { caseId: 'legacy-partner-case', revision: 1, integrityHash: `sha256-v1:${'a'.repeat(64)}` };
  const legacyCommit = {
    schemaVersion: 1, type: 'CASE_COMMITTED', eventId: 'partner-commit', commandId: 'partner-command',
    correlationId: 'partner-correlation', actorId: 'partner-seller', recordedAt: '2026-04-03T10:00:00.000Z',
    effectiveDate: '2026-04-03', owner, internalRecordId: 'partner-internal', trigger: 'SIGNED',
    salesCreditOwnerId: 'partner-seller', sabalanNetAmount: { amount: '75.5', currency: 'IRR' },
  };
  const legacyAdjustment = {
    ...legacyCommit, type: 'SABALAN_ADJUSTMENT', eventId: 'partner-adjustment', trigger: undefined,
    salesCreditOwnerId: undefined, sabalanNetAmount: undefined, recordedAt: '2026-04-04T10:00:00.000Z',
    effectiveDate: '2026-04-04', currency: 'IRR', delta: '-5.5', originalRealizationEventId: 'partner-commit',
    correctionId: 'partner-correction', reason: 'اصلاح مبلغ قرارداد',
  };
  const partnerRows = [
    {
      ...contracts[0], id: 'legacy-partner', customerId: 'legacy-partner', contractNumber: 'legacy-partner',
      partnerKind: 'PARTNER_CUSTOMER', partnerCaseId: owner.caseId, totalAmount: new Prisma.Decimal(9_000),
      partnerCase: { id: owner.caseId, internalRecordId: 'partner-internal',
        events: [legacyCommit, legacyAdjustment].map((publicEvent) => ({
          id: publicEvent.eventId, type: publicEvent.type, caseRevision: owner.revision, integrityHash: owner.integrityHash,
          evidence: JSON.parse(JSON.stringify({ publicEvent })),
        })) },
    },
    {
      ...contracts[0], id: 'current-partner', customerId: 'current-partner', contractNumber: 'current-partner',
      commercialFlowVersion: 2, partnerKind: 'PARTNER_CUSTOMER', partnerCaseId: 'current-partner-case',
      totalAmount: new Prisma.Decimal(8_000), realizedAmount: new Prisma.Decimal(90),
      realizedAt: new Date('2026-04-06T12:00:00Z'),
      reportingEvents: [{ ...contracts[0].reportingEvents[0], contractId: 'current-partner',
        amount: new Prisma.Decimal(90), effectiveAt: new Date('2026-04-06T12:00:00Z') }],
      partnerCase: { id: 'current-partner-case', internalRecordId: 'current-partner-internal', events: [] },
    },
  ];
  const stubRead = (delegate: { findMany: (...args: any[]) => unknown }, read: (...args: any[]) => Promise<unknown>) => {
    const original = delegate.findMany;
    const mock = t.mock.fn(read);
    delegate.findMany = mock;
    t.after(() => { delegate.findMany = original; });
    return mock;
  };
  const readContracts = stubRead(prisma.salesContract, async (args: any) => {
    if (args.where.id?.in) return [...contracts, ...partnerRows].filter(({ id }) => args.where.id.in.includes(id));
    const selected = args.where.AND[1]?.partnerKind === 'PARTNER_CUSTOMER' ? partnerRows : contracts;
    const range = args.select.reportingEvents.where?.effectiveAt;
    return range ? selected.map((row) => ({ ...row, reportingEvents: row.reportingEvents
      .filter(({ effectiveAt }) => effectiveAt >= range.gte && effectiveAt <= range.lte) })) : selected;
  });
  const readPayments = stubRead(prisma.accountingPaymentStatus, async () => []);
  stubRead(prisma.accountingReceivable, async () => []);
  stubRead(prisma.accountingFinancialRecord, async () => []);
  const readLoadings = stubRead(prisma.logisticsLoadingLine, async () => []);
  const readProjects = stubRead(prisma.crmPotentialProject, async () => []);

  const summary = await buildSalesReportSummary(access, query, 'overview');
  assert.equal(readPayments.mock.callCount() + readLoadings.mock.callCount() + readProjects.mock.callCount(), 0);
  const projection = readContracts.mock.calls[0].arguments[0].select;
  assert.equal(Boolean(projection.contractData || projection.items || projection.customer), false);
  assert.equal('contracts' in summary, false);
  const reference = await buildSalesReport(access, query);
  assert.ok('cards' in summary && 'trend' in summary);
  assert.deepEqual(summary.cards, reference.cards);
  assert.deepEqual(summary.trend, reference.trend);
  assert.equal(summary.cards.grossRealized, 465.75);
  assert.equal(summary.cards.adjustments, -25.25);
  assert.equal(summary.cards.netRealized, 440.5);
  assert.equal(summary.cards.customerCount, 3);
  assert.deepEqual(summary.statusDistribution, reference.statusDistribution);

  const nowruzQuery = { from: '2026-02-01', to: '2026-05-01' };
  const effectiveAt = contracts[0].reportingEvents[0].effectiveAt;
  contracts[0].reportingEvents[0].effectiveAt = new Date('2026-03-20T20:30:00Z');
  const nowruzReport = await buildSalesReportSummary(access, nowruzQuery, 'overview');
  assert.ok('trend' in nowruzReport);
  assert.deepEqual(nowruzReport.trend.map(row => row.key), ['1405-02', '1405-01', '1404-12', '1404-11']);
  assert.equal(nowruzReport.period.from, '2026-01-31T20:30:00.000Z');
  const fullNowruz = await buildSalesReport(access, nowruzQuery);
  assert.deepEqual(fullNowruz.contracts.find(row => row.id === 'realized')?.trendKeys, ['1405-01']);
  const metadata = await buildSalesReportSummary(access, { period: 'today' }, 'metadata');
  assert.deepEqual(metadata.period, { from: '2026-04-11T20:30:00.000Z', to: '2026-04-12T20:29:59.999Z' });
  const allMetadata = await buildSalesReportSummary(access, { period: 'all' }, 'metadata');
  assert.deepEqual(allMetadata.period, { to: '2026-04-12T20:29:59.999Z' });
  const dailyQuery = { from: '2026-03-20', to: '2026-03-21' };
  const daily = await buildSalesReport(access, dailyQuery);
  assert.deepEqual(daily.trend.map(row => row.key), ['tehran:2026-03-21', 'tehran:2026-03-20']);
  assert.deepEqual(daily.contracts.find(row => row.id === 'realized')?.trendKeys, ['tehran:2026-03-21']);
  const pinned = { period: 'all', from: daily.period.from, to: daily.period.to };
  const later = await buildSalesReport(access, pinned);
  assert.equal(later.period.from, daily.period.from);
  assert.equal(later.period.to, daily.period.to);
  assert.equal(later.period.previousLabel, undefined);
  const allThroughDay = await buildSalesReport(access, { period: 'all', to: daily.period.to });
  assert.equal(allThroughDay.period.to, daily.period.to);
  assert.ok(allThroughDay.period.from < daily.period.from);
  contracts[0].reportingEvents[0].effectiveAt = effectiveAt;

  const personalAccess = { ...access, userId: 'seller', canManage: false, canCompany: false };
  await assert.rejects(buildSalesReportPage(personalAccess, query, { kind: 'seller', key: 'partner-seller' }, { page: 1, pageSize: 25 }), /not permitted/);
  await assert.rejects(buildSalesReportPage(personalAccess, query, { kind: 'accountingConflict' }, { page: 1, pageSize: 25 }), /not permitted/);
});
