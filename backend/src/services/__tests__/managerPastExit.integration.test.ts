import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { type AddressInfo } from 'node:net';
import express from 'express';
import legacyPublicRouter from '../../routes/public-sales-invoices';
import { createDispatchDeliveryReceiptRouter } from '../../routes/public-delivery-receipts';
import { cancelFinalizedOrdinaryLoading, decideAccountingDispatchCandidate, finalizeCanonicalLoadingAllocations } from '../dispatchAllocation';
import { PhysicalGateExitService } from '../physicalGateExit';
import { readShipmentQuantityProjection } from '../shipmentQuantityProjectionStore';
import { createSalesInvoiceService } from '../salesDispatchInvoice/service';
import { decideBuyerInvoice, getBuyerInvoiceConfirmation, readBuyerInvoicePdf, readBuyerInvoicePresentation, verifyBuyerInvoiceCode } from '../salesDispatchInvoice/buyerConfirmation';
import { deliverPendingDispatchBuyerSms } from '../dispatchBuyerSmsWorker';
import { deliverPendingDispatchDeliverySms } from '../dispatchDeliverySmsWorker';
import { manageAccountingDeliveryCode } from '../dispatchDeliveryRecovery';
import { changeGuardDeliveryReceipt } from '../dispatchDeliveryReceiptOutcome';
import { approveManualOutageExit, createManualOutageExit, endErpWideOutage,
  registerManualOutageExit, verifyErpWideOutage } from '../dispatchCorrectionOutage';
import { admitGuardDriverQueueTurn } from '../guardDriverQueue';
import { DriverDeliveryAdmissionError } from '../dispatchDeliveryAdmission';
import { listLocalDispatchSms } from '../localDispatchSmsInbox';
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
    const previousWorkerCutoff = process.env.DISPATCH_DELIVERY_RECEIPTS_EFFECTIVE_AT;
    try {
      const cutover = new Date();
      process.env.DISPATCH_DELIVERY_RECEIPTS_EFFECTIVE_AT = cutover.toISOString();
      assert.equal((await deliverPendingDispatchBuyerSms(db, cutover)).attempted, 0);
      assert.equal(sent.length, 0);
    } finally {
      if (previousWorkerCutoff === undefined) delete process.env.DISPATCH_DELIVERY_RECEIPTS_EFFECTIVE_AT;
      else process.env.DISPATCH_DELIVERY_RECEIPTS_EFFECTIVE_AT = previousWorkerCutoff;
    }
    await deliverPendingDispatchBuyerSms(db);
    await deliverPendingDispatchBuyerSms(db);
    assert.equal(sent.length, 1);
    assert.equal((await getBuyerInvoiceConfirmation(sent[0].token, new Date(), db))?.status, 'PENDING');
    const verified = await verifyBuyerInvoiceCode(sent[0].token, sent[0].code, new Date(), db);
    assert.ok(verified);
    const details = await readBuyerInvoicePresentation(sent[0].token, verified.ticket, new Date(), db);
    assert.match(details?.historicalNotice ?? '', /ابطال شده/);
    assert.equal(await readBuyerInvoicePdf(sent[0].token, verified.ticket, new Date(), db), null);
    assert.equal(await decideBuyerInvoice(sent[0].token, verified.ticket, 'آزمون مغایرت', new Date(), db), true);
    const priorDecision = await db.salesInvoiceBuyerConfirmation.findUniqueOrThrow({ where: { invoiceId: invoice.id } });
    const previousEffectiveAt = process.env.DISPATCH_DELIVERY_RECEIPTS_EFFECTIVE_AT;
    try {
      process.env.DISPATCH_DELIVERY_RECEIPTS_EFFECTIVE_AT = new Date().toISOString();
      assert.equal(await getBuyerInvoiceConfirmation(sent[0].token, new Date(), db), null);
      assert.equal(await decideBuyerInvoice(sent[0].token, verified.ticket, null, new Date(), db), false);
      assert.deepEqual(await db.salesInvoiceBuyerConfirmation.findUniqueOrThrow({ where: { invoiceId: invoice.id } }), priorDecision);
    } finally {
      if (previousEffectiveAt === undefined) delete process.env.DISPATCH_DELIVERY_RECEIPTS_EFFECTIVE_AT;
      else process.env.DISPATCH_DELIVERY_RECEIPTS_EFFECTIVE_AT = previousEffectiveAt;
    }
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

test('a delayed manager exit applies the cutoff to the actual departure and keeps first code issuance optional', async context => {
  const sourceDatabaseUrl = process.env.DATABASE_URL;
  assert.ok(sourceDatabaseUrl, 'DATABASE_URL must point at sabalanerp-local');
  const database = await createTemporaryConcurrencyDatabase({
    repositoryRoot: path.resolve(process.cwd(), '..'), sourceDatabaseUrl, migrateEmptySchema: true,
  });
  const db = database.client();
  const previousEffectiveAt = process.env.DISPATCH_DELIVERY_RECEIPTS_EFFECTIVE_AT;
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET ||= 'test-only-manager-past-exit-confirmation';
  const sandboxEnvironment = { NODE_ENV: 'development', COMPOSE_PROJECT_NAME: 'sabalanerp-local',
    SMS_IR_ENVIRONMENT: 'sandbox', LOCAL_DISPATCH_SMS_INBOX: '1' };
  for (const [key, value] of Object.entries(sandboxEnvironment)) {
    const previous = process.env[key];
    process.env[key] = value;
    context.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const app = express();
  app.use(express.json(), createDispatchDeliveryReceiptRouter(db), legacyPublicRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const publicVerify = (code: string) => fetch(`${base}/delivery-receipts/verify`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
  });
  try {
    context.mock.method(smsService, 'hasSalesInvoiceBuyerTemplate', () => true);
    const { actor, authority } = await createAuthorizedActorFixture(db, { runId: database.runId, workspace: 'accounting',
      feature: 'accounting_dispatch_candidates_manage', workspacePermission: 'admin' });
    const accounting = await db.user.create({ data: { email: 'accounting-548@example.invalid', username: 'accounting-548',
      password: 'not-a-login', firstName: 'Dispatch', lastName: 'Accounting', role: 'ADMIN' } });
    await db.user.update({ where: { id: actor.id }, data: { role: 'MANAGER' } });
    for (const scenario of [
      { cutoffOffsetMs: 1, notifyBuyer: true, expectedGeneration: null },
      { cutoffOffsetMs: 0, notifyBuyer: false, expectedGeneration: 0 },
      { cutoffOffsetMs: -1, notifyBuyer: true, expectedGeneration: 1 },
    ]) {
      const runId = randomBytes(8).toString('hex');
      await context.test(JSON.stringify(scenario), async () => {
        await seedCanonicalContractTemplate(db, runId);
        const fixture = await createConcurrentPricingFixture(db, runId, database.databaseUrl, { activateCutover: false });
        const prepareDeparture = async (index: number) => {
          const loading = fixture.loadings[index];
          const loadingId = loading.id;
          if (index === 0) {
            await db.phoneNumber.create({ data: { customerId: loading.customerId, number: '09120000000', type: 'mobile' } });
          }
          await finalizeCanonicalLoadingAllocations(db, { loadingId, actorId: fixture.actorId,
            effectiveAuthority: fixture.effectiveAuthority, idempotencyKey: `finalize-${runId}-${index}` });
          const revision = await db.logisticsAllocationRevision.findFirstOrThrow({ where: { loadingId }, include: { candidate: true } });
          await decideAccountingDispatchCandidate(db, { candidateId: revision.candidate!.id, action: 'ACCEPT',
            actorId: actor.id, effectiveAuthority: authority, idempotencyKey: `accept-${runId}-${index}` });
          const waybill = await db.accountingDispatchWaybill.findFirstOrThrow({ where: { candidateId: revision.candidate!.id } });
          const invoices = createSalesInvoiceService(db, async () => Buffer.from('%PDF-manager-past-exit-cutoff'));
          await invoices.issue({ actorId: actor.id, workspace: 'accounting' }, loadingId, `invoice-${runId}-${index}`);
          const invoice = await db.salesDispatchInvoice.findFirstOrThrow({ where: { loadingId } });
          return { loadingId, waybill, invoice };
        };
        const { loadingId, waybill, invoice } = await prepareDeparture(0);
        const recordedAt = new Date(invoice.issuedAt.getTime() + 1_000);
        process.env.DISPATCH_DELIVERY_RECEIPTS_EFFECTIVE_AT = new Date(invoice.issuedAt.getTime() + scenario.cutoffOffsetMs).toISOString();
        const service = new PhysicalGateExitService(db, { now: () => recordedAt });
        const input = { loadingId, waybillId: waybill.id, actorId: actor.id, actorRole: 'MANAGER',
          occurredAt: invoice.issuedAt, notifyBuyer: scenario.notifyBuyer };
        const exit = await service.recordPastExit(input);
        assert.equal((await service.recordPastExit(input)).id, exit.id);
        const receipt = await db.dispatchDeliveryReceipt.findUnique({ where: { physicalExitId: exit.id } });
        assert.equal(receipt?.deliveryGeneration ?? null, scenario.expectedGeneration);
        assert.equal(await db.dispatchBuyerSmsIntent.count({ where: { physicalExitId: exit.id } }), 0);
        assert.equal(await db.salesInvoiceBuyerConfirmation.count({ where: { invoiceId: invoice.id } }), 0);

        const turn = await db.guardDriverQueueTurn.findUniqueOrThrow({ where: { id: exit.queueTurnId } });
        const admit = () => admitGuardDriverQueueTurn(db, { source: 'EXTERNAL', driverId: turn.externalDriverId!,
          vehicleId: turn.externalVehicleId!, actorId: actor.id });
        if (!receipt) {
          assert.equal((await admit()).status, 'WAITING_AT_GATE');
          for (const endpoint of ['', '/verify', '/details', '/pdf', '/decision', '/resend']) {
            // Valid token shape reaches runtime retirement before any legacy path can inspect a row or ticket.
            const response = await fetch(`${base}/sales-invoices/confirm/${'A'.repeat(22)}${endpoint}`, {
              method: endpoint ? 'POST' : 'GET',
            });
            assert.equal(response.status, 404, endpoint);
            assert.equal(response.headers.get('cache-control'), 'no-store');
          }
          return;
        }
        await assert.rejects(admit, error => error instanceof DriverDeliveryAdmissionError &&
          error.blockingExits.some(block => block.exitId === exit.id && block.occurredAt.getTime() === invoice.issuedAt.getTime()));
        const workerAt = new Date(Math.max(Date.now(), recordedAt.getTime()));
        await deliverPendingDispatchDeliverySms(db, workerAt);
        if (!scenario.notifyBuyer) {
          assert.equal(listLocalDispatchSms().some(message => message.reference === exit.id), false);
          const issued = await manageAccountingDeliveryCode(db, { receiptId: receipt.id, actorId: accounting.id,
            correlationId: runId, action: 'resend' });
          assert.deepEqual(issued, { generation: 1, status: 'PENDING' });
          await deliverPendingDispatchDeliverySms(db, new Date());
        }
        const sms = listLocalDispatchSms().find(message => message.reference === exit.id);
        assert.ok(sms);
        assert.equal(sms.kind, 'DELIVERY_RECEIPT');
        assert.equal(sms.recipient, '0912••••00');
        assert.equal(sms.buyerPath, undefined);
        assert.match(sms.code, /^\d{8}$/);
        if (scenario.notifyBuyer) {
          const [verification, fullReturn] = await Promise.allSettled([
            publicVerify(sms.code),
            changeGuardDeliveryReceipt(db, { receiptId: receipt.id, outcomeVersion: 0, actorId: actor.id, action: 'return' }),
          ]);
          assert.equal(verification.status, 'fulfilled');
          const confirmed = (await verification.value.json() as { confirmed: boolean }).confirmed;
          assert.equal(Number(confirmed) + Number(fullReturn.status === 'fulfilled'), 1);
          const outcome = await db.dispatchDeliveryReceipt.findUniqueOrThrow({ where: { id: receipt.id } });
          assert.equal(outcome.status, confirmed ? 'CONFIRMED' : 'RETURNED');
          assert.equal(outcome.outcomeVersion, 1);
        } else {
          const verified = await publicVerify(sms.code);
          assert.equal(verified.status, 200);
          assert.deepEqual(await verified.json(), { confirmed: true });
        }
        assert.equal((await publicVerify(sms.code)).status, 400);
        assert.equal((await admit()).status, 'WAITING_AT_GATE');

        if (scenario.notifyBuyer) {
          const departure = await prepareDeparture(1);
          const actualOccurredAt = departure.invoice.issuedAt;
          const accountingAuthority = { actorRole: 'ADMIN', workspace: 'accounting', workspacePermission: 'admin' };
          const guardAuthority = { actorRole: 'MANAGER', workspace: 'security', workspacePermission: 'admin' };
          const outage = await verifyErpWideOutage(db, { reason: 'ERP-wide outage test', actualStartedAt: actualOccurredAt,
            verification: { incidentReference: runId, confirmedUnavailableServices: ['backend', 'database'] },
            actorId: accounting.id, authority: accountingAuthority });
          const paper = await createManualOutageExit(db, { outageId: outage.id, waybillId: departure.waybill.id,
            actualOccurredAt, paperNumber: 'MOE-548001', paperEvidence: { attachmentReference: 'test-paper' },
            actorId: accounting.id, authority: accountingAuthority });
          const register = () => registerManualOutageExit(db, { id: paper.id, actorId: actor.id, authority: guardAuthority });
          const receipt = () => db.dispatchDeliveryReceipt.findUnique({ where: { manualOutageExitId: paper.id } });
          assert.equal(await receipt(), null);
          await assert.rejects(register, /Distinct Accounting and Guard approvals/);
          await approveManualOutageExit(db, { id: paper.id, role: 'ACCOUNTING', actorId: accounting.id, authority: accountingAuthority });
          await approveManualOutageExit(db, { id: paper.id, role: 'GUARD', actorId: actor.id, authority: guardAuthority });
          assert.equal(await receipt(), null);
          await endErpWideOutage(db, { outageId: outage.id, actualEndedAt: new Date(),
            actorId: accounting.id, authority: accountingAuthority });
          const registered = await register();
          assert.equal(registered.status, 'REGISTERED');
          assert.equal((await register()).id, registered.id);
          assert.equal((await receipt())?.deliveryGeneration, 0);
          assert.equal(await db.dispatchBuyerSmsIntent.count({ where: { manualOutageExitId: paper.id } }), 0);
          const outageTurn = await db.guardDriverQueueTurn.findUniqueOrThrow({ where: { id: registered.queueTurnId } });
          await assert.rejects(() => admitGuardDriverQueueTurn(db, { source: 'EXTERNAL', driverId: outageTurn.externalDriverId!,
            vehicleId: outageTurn.externalVehicleId!, actorId: actor.id }), error => error instanceof DriverDeliveryAdmissionError &&
              error.blockingExits.some(block => block.source === 'MANUAL_OUTAGE' && block.exitId === paper.id &&
                block.occurredAt.getTime() === actualOccurredAt.getTime()));
        }
      });
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (previousEffectiveAt === undefined) delete process.env.DISPATCH_DELIVERY_RECEIPTS_EFFECTIVE_AT;
    else process.env.DISPATCH_DELIVERY_RECEIPTS_EFFECTIVE_AT = previousEffectiveAt;
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
    await db.$disconnect();
    await database.cleanup();
  }
});
