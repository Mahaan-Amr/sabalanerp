import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { cancelFinalizedOrdinaryLoading, decideAccountingDispatchCandidate, finalizeCanonicalLoadingAllocations } from '../dispatchAllocation';
import { PhysicalGateExitService } from '../physicalGateExit';
import { readShipmentQuantityProjection } from '../shipmentQuantityProjectionStore';
import { createSalesInvoiceService } from '../salesDispatchInvoice/service';
import { getBuyerInvoiceConfirmation, readBuyerInvoicePdf, readBuyerInvoicePresentation, verifyBuyerInvoiceCode } from '../salesDispatchInvoice/buyerConfirmation';
import { deliverPendingDispatchBuyerSms } from '../dispatchBuyerSmsWorker';
import smsService from '../smsService';
import { createAuthorizedActorFixture } from './shipmentStatementConcurrency/authorityFixture';
import { createTemporaryConcurrencyDatabase } from './shipmentStatementConcurrency/database';
import { createConcurrentPricingFixture, seedCanonicalContractTemplate } from './shipmentStatementConcurrency/pricingFixture';

test('a manager can record a previously cancelled departure without double-releasing its allocation', async context => {
  const sourceDatabaseUrl = process.env.DATABASE_URL;
  assert.ok(sourceDatabaseUrl, 'DATABASE_URL must point at sabalanerp-local');
  const database = await createTemporaryConcurrencyDatabase({
    repositoryRoot: path.resolve(process.cwd(), '..'), sourceDatabaseUrl, migrateEmptySchema: true,
  });
  const db = database.client();
  try {
    process.env.JWT_SECRET ||= 'test-only-manager-past-exit-confirmation';
    context.mock.method(smsService, 'hasSalesInvoiceBuyerTemplate', () => true);
    const sent: { token: string; code: string }[] = [];
    context.mock.method(smsService, 'sendSalesInvoiceBuyerConfirmation', async (message: { token: string; code: string }) => {
      sent.push(message);
      return { success: true };
    });
    await seedCanonicalContractTemplate(db, database.runId);
    const fixture = await createConcurrentPricingFixture(db, database.runId, database.databaseUrl, { activateCutover: false });
    const { actor, authority } = await createAuthorizedActorFixture(db, { runId: database.runId, workspace: 'accounting',
      feature: 'accounting_dispatch_candidates_manage', workspacePermission: 'admin' });
    const loadingId = fixture.loadings[0].id;
    await db.phoneNumber.create({ data: { customerId: fixture.loadings[0].customerId, number: '09120000000', type: 'mobile' } });
    await finalizeCanonicalLoadingAllocations(db, { loadingId, actorId: fixture.actorId,
      effectiveAuthority: fixture.effectiveAuthority, idempotencyKey: `finalize-${database.runId}` });
    const revision = await db.logisticsAllocationRevision.findFirstOrThrow({ where: { loadingId },
      include: { candidate: true, lines: true } });
    assert.ok(revision.candidate);
    await decideAccountingDispatchCandidate(db, { candidateId: revision.candidate.id, action: 'ACCEPT',
      actorId: actor.id, effectiveAuthority: authority, idempotencyKey: `accept-${database.runId}` });
    const waybill = await db.accountingDispatchWaybill.findFirstOrThrow({ where: { candidateId: revision.candidate.id } });
    const invoices = createSalesInvoiceService(db, async () => Buffer.from('%PDF-manager-past-exit'));
    await invoices.issue({ actorId: actor.id, workspace: 'accounting' }, loadingId, `invoice-${database.runId}`);
    const invoice = await db.salesDispatchInvoice.findFirstOrThrow({ where: { loadingId } });
    await cancelFinalizedOrdinaryLoading(db, { loadingId, actorId: actor.id, reason: 'آزمایش لغو بارگیری',
      expectedDocumentIds: [waybill.id, invoice.id] });
    const pastExit = new PhysicalGateExitService(db);
    const input = { loadingId, waybillId: waybill.id, actorId: actor.id, actorRole: 'MANAGER',
      occurredAt: invoice.issuedAt, notifyBuyer: true };
    await assert.rejects(() => pastExit.recordPastExit({ ...input, actorRole: 'USER' }), /فقط مدیر/);
    await assert.rejects(() => pastExit.recordPastExit(input), /اختیار مدیریتی/);
    await db.user.update({ where: { id: actor.id }, data: { role: 'MANAGER' } });
    await assert.rejects(() => pastExit.recordPastExit({ ...input, occurredAt: new Date(waybill.issuedAt.getTime() - 1) }), /بارنامه و تخصیص معتبر نبوده‌اند/);
    const competingLoading = fixture.loadings[1];
    await db.logisticsLoadingLine.updateMany({ where: { loadingId: competingLoading.id }, data: { quantity: '2' } });
    await db.logisticsAllocationDraftLine.updateMany({ where: { draft: { loadingId: competingLoading.id } }, data: { quantity: '2' } });
    await finalizeCanonicalLoadingAllocations(db, { loadingId: competingLoading.id, actorId: fixture.actorId,
      effectiveAuthority: fixture.effectiveAuthority, idempotencyKey: `competing-${database.runId}` });
    await assert.rejects(() => pastExit.recordPastExit(input), error =>
      error instanceof Error && error.message.includes(competingLoading.loadingNumber));
    assert.equal(await db.guardPhysicalExit.count({ where: { waybillId: waybill.id } }), 0);
    await cancelFinalizedOrdinaryLoading(db, { loadingId: competingLoading.id, actorId: actor.id, reason: 'آزادسازی مقدار آزمایشی' });
    const [exit, replay] = await Promise.all([pastExit.recordPastExit(input), pastExit.recordPastExit(input)]);
    assert.equal(exit.id, replay.id);
    assert.equal(exit.method, 'MANAGER_RECORDED_PAST_EXIT');
    assert.equal(exit.authorizationId, null);
    assert.equal(exit.occurredAt.getTime(), input.occurredAt.getTime());
    assert.equal((await db.logisticsLoading.findUniqueOrThrow({ where: { id: loadingId } })).status, 'CANCELLED');
    assert.equal((await db.accountingDispatchWaybill.findUniqueOrThrow({ where: { id: waybill.id } })).status, 'VOIDED');
    assert.equal(await db.dispatchBuyerSmsIntent.count({ where: { physicalExitId: exit.id } }), 1);
    await deliverPendingDispatchBuyerSms(db);
    await deliverPendingDispatchBuyerSms(db);
    assert.equal(sent.length, 1);
    assert.equal((await getBuyerInvoiceConfirmation(sent[0].token, new Date(), db))?.status, 'PENDING');
    const verified = await verifyBuyerInvoiceCode(sent[0].token, sent[0].code, new Date(), db);
    assert.ok(verified);
    const details = await readBuyerInvoicePresentation(sent[0].token, verified.ticket, new Date(), db);
    assert.match(details?.historicalNotice ?? '', /ابطال شده/);
    assert.equal(await readBuyerInvoicePdf(sent[0].token, verified.ticket, new Date(), db), null);
    const [line] = revision.lines;
    const projection = await readShipmentQuantityProjection(db, { contractId: line.sourceContractId! });
    const row = projection.rows.find(item => item.contractItemId === line.sourceContractItemId);
    assert.equal(row?.health, 'CURRENT');
    assert.equal(Number(row?.quantities?.physicallyDispatched), 1);
    assert.equal(Number(row?.quantities?.availableToLoad), 1);
  } finally {
    await db.$disconnect();
    await database.cleanup();
  }
});
