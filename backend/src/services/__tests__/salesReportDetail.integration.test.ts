import type { Prisma } from '@prisma/client';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { prisma } from '../../lib/prisma';
import { buildSalesReportPage } from '../salesReportingService';

test('sales detail counts the authorized population and reads one page at 4,096 contracts', async () => {
  const url = new URL(process.env.DATABASE_URL || '');
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.port, '55432');
  assert.equal(url.pathname, '/sabalanerp');
  const id = 'sales-page-' + randomUUID();
  const access = { userId: id, role: 'MANAGER', departmentId: id, canManage: true, canCompany: false };
  const query = { from: '2026-03-01', to: '2026-04-01' };
  const rollback = new Error('roll back measurement');
  const reads: number[] = [];
  const measured = prisma.$extends({ query: { salesContract: { async findMany({ args, query: run }) {
    const rows = await run(args);
    reads.push(rows.length);
    return rows;
  } } } });
  await assert.rejects(measured.$transaction(async measuredTx => {
    // Prisma extensions preserve the transaction API but expose a different generated generic type.
    const tx = measuredTx as unknown as Prisma.TransactionClient;
    await tx.department.create({ data: { id, name: id, namePersian: id } });
    await tx.user.create({ data: { id, username: id, email: id + '@example.invalid', firstName: 'Sales',
      lastName: 'Fixture', password: 'no-login', role: 'MANAGER', departmentId: id } });
    await tx.crmCustomer.create({ data: { id, firstName: 'Test', lastName: 'Fixture', ownerUserId: id } });
    for (let offset = 0; offset < 4096; offset += 256) {
      await tx.salesContract.createMany({ data: Array.from({ length: 256 }, (_, i) => {
        const key = id + '-' + String(offset + i).padStart(4, '0');
        return { id: key, contractNumber: key, title: 'test', titlePersian: 'test', content: 'test',
          customerId: id, departmentId: id, createdBy: id, responsibleSellerId: id, totalAmount: 10,
          createdAt: new Date('2026-03-21T00:00:00Z') };
      }) });
    }
    const start = performance.now();
    const page = await buildSalesReportPage(access, query, { kind: 'customer', key: id }, { page: 80, pageSize: 25 }, tx);
    assert.deepEqual([page.total, page.totalPages, page.page, page.rows.length], [4096, 164, 80, 25]);
    assert.equal(page.rows[0].id, id + '-1975');
    assert.ok(Math.max(...reads) <= 25, JSON.stringify(reads));
    console.info(JSON.stringify({ cardinality: page.total, elapsedMs: Math.round(performance.now() - start), contractReads: reads }));
    const trendQuery = { from: '2026-02-01', to: '2026-05-01' };
    const contractId = id + '-0000';
    await tx.salesReportingEvent.createMany({ data: [
      { contractId, sourceKey: id + '-prior', eventType: 'ADJUSTMENT', amount: -2, sellerId: id, effectiveAt: new Date('2026-03-20T20:29:59.999Z') },
      { contractId, sourceKey: id + '-new', eventType: 'REALIZED', amount: 10, sellerId: id, effectiveAt: new Date('2026-03-20T20:30:00Z') },
    ] });
    for (const [key, amount] of [['1404-12', -2], ['1405-01', 10]] as const) {
      const row = await buildSalesReportPage(access, trendQuery, { kind: 'trend', key }, { page: 10, pageSize: 2 }, tx);
      assert.deepEqual([row.total, row.page, row.rows[0].id], [1, 1, contractId]);
      assert.deepEqual('trendEvents' in row.rows[0] && row.rows[0].trendEvents?.map(e => e.amount), [amount]);
    }
    for (const [key, amounts] of [
      ['2026-03-20', [-2, 10]], ['tehran:2026-03-20', [-2]], ['tehran:2026-03-21', [10]],
    ] as const) {
      const result = await buildSalesReportPage(access, query, { kind: 'trend', key }, { page: 1, pageSize: 1 }, tx);
      const row = result.rows[0];
      assert.deepEqual('trendEvents' in row && row.trendEvents?.map(e => e.amount).sort((a, b) => a - b), amounts);
    }
    const firstLocalDay = { from: '2026-03-20', to: '2026-03-20' };
    const clipped = await buildSalesReportPage(access, firstLocalDay, { kind: 'trend', key: '2026-03-20' },
      { page: 1, pageSize: 1 }, tx);
    assert.deepEqual('trendEvents' in clipped.rows[0] && clipped.rows[0].trendEvents?.map(e => e.amount), [-2]);
    const retainedMonth = await buildSalesReportPage(access, trendQuery, { kind: 'trend', key: '2026-03' }, { page: 1, pageSize: 1 }, tx);
    assert.deepEqual([retainedMonth.total, retainedMonth.rows[0]?.id], [1, contractId]);
    const foreign = { ...access, departmentId: id + '-other', userId: id + '-other', canManage: false };
    const hidden = await buildSalesReportPage(foreign, query, { kind: 'contracts' }, { page: 1, pageSize: 25 }, tx);
    assert.deepEqual([hidden.total, hidden.rows], [0, []]);

    await tx.accountingFinancialRecord.createMany({ data: [1, 2, 3].map(n => ({
      id: id + '-invoice-' + n, sourceKind: 'SALES_CONTRACT', kind: 'INVOICE_CANDIDATE', status: 'POSTED', createdBy: id, contractId,
      financiallyApprovedAt: new Date('2026-03-0' + n), amount: n * 100,
      metadata: n === 2 ? { replacesRecordId: id + '-invoice-1' } : {},
    })) });
    const conflict = await buildSalesReportPage(access, query, { kind: 'accountingConflict' }, { page: 1, pageSize: 25 }, tx);
    assert.equal(conflict.total, 1);
    const invoice = conflict.rows[0];
    assert.ok('validLeafCount' in invoice);
    assert.deepEqual([invoice.id, invoice.amount, invoice.validLeafCount], [contractId, 300, 2]);
    await tx.partnerProfile.create({ data: { id, userId: id, state: 'ACTIVE' } });
    await tx.partnerCommercialAccount.create({ data: { id, profileId: id } });
    const integrityHash = 'sha256-v1:' + 'a'.repeat(64);
    for (const version of [0, 2]) {
      const key = id + '-partner-' + version;
      const owner = { caseId: key, revision: 1, integrityHash };
      const publicEvent = { schemaVersion: 1, type: 'CASE_COMMITTED', eventId: key + '-commit', commandId: key,
        correlationId: key, actorId: id, recordedAt: '2026-03-22T00:00:00.000Z', effectiveDate: '2026-03-22',
        owner, internalRecordId: key + '-internal', trigger: 'SIGNED', salesCreditOwnerId: id, sabalanNetAmount: { amount: '75.5', currency: 'IRR' } };
      await tx.partnerSaleCase.create({ data: { id: key, caseNumber: key + '-case-number', profileId: id, customerId: id, internalRecordId: key + '-internal',
        customerContractId: key, headRevision: 1, integrityHash } });
      await tx.partnerCaseRevision.create({ data: { caseId: key, revision: 1, integrityHash, graphHash: integrityHash,
        graph: {}, partySnapshots: {}, wholesaleEnvelope: {}, retailEnvelope: {}, paymentEvidence: {}, customerContent: {},
        internalProjection: {}, customerProjection: {}, actorId: id, commandId: key } });
      await tx.sabalanToPartnerSaleRecord.create({ data: { id: key + '-internal', caseId: key, recordNumber: key + '-internal-number',
        commercialAccountId: id, expectedRevision: 1, integrityHash } });
      await tx.salesContract.create({ data: { id: key, contractNumber: key, title: 'test', titlePersian: 'test', content: 'test',
        status: 'SIGNED', customerId: id, departmentId: id, createdBy: id, responsibleSellerId: id, totalAmount: 9999,
        commercialFlowVersion: version, realizedAt: new Date('2026-03-22'), realizedAmount: 90, partnerKind: 'PARTNER_CUSTOMER',
        partnerCaseId: key, partnerRevision: 1, partnerIntegrityHash: integrityHash } });
      if (version === 2) await tx.salesReportingEvent.create({ data: { contractId: key, sourceKey: key,
        eventType: 'REALIZED', sellerId: id, amount: 90, effectiveAt: new Date('2026-03-22') } });
      else {
        const adjustment = { ...publicEvent, eventId: key + '-adjust', type: 'SABALAN_ADJUSTMENT', recordedAt: '2026-03-23T00:00:00.000Z',
          effectiveDate: '2026-03-23', delta: '-5.5', currency: 'IRR', originalRealizationEventId: publicEvent.eventId,
          correctionId: key, reason: 'اصلاح مبلغ قرارداد', trigger: undefined, salesCreditOwnerId: undefined, sabalanNetAmount: undefined };
        for (const [index, e] of [publicEvent, adjustment].entries()) await tx.partnerCaseEvent.create({ data: {
          id: e.eventId, type: e.type, caseId: key, caseRevision: 1, integrityHash, sequence: index + 1,
          actorId: id, commandId: key, correlationId: key, effectiveDate: new Date(e.effectiveDate),
          evidence: JSON.parse(JSON.stringify({ publicEvent: e })) } });
      }
    }
    const mixed = await buildSalesReportPage(access, trendQuery, { kind: 'trend', key: '1405-01' }, { page: 1, pageSize: 2 }, tx);
    assert.deepEqual([mixed.total, mixed.rows.map(r => [r.id, r.amount])],
      [3, [[id + '-partner-0', 75.5], [id + '-partner-2', 90]]]);
    const adjustment = await buildSalesReportPage(access, query, { kind: 'trend', key: '2026-03-23' }, { page: 1, pageSize: 1 }, tx);
    assert.equal(adjustment.rows[0].id, id + '-partner-0');
    assert.deepEqual('trendEvents' in adjustment.rows[0] && adjustment.rows[0].trendEvents?.map(e => e.amount), [-5.5]);
    throw rollback;
  }, { timeout: 60000 }), error => error === rollback);
});
