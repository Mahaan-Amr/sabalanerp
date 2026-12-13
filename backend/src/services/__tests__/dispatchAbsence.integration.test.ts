import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { randomInt, randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FulfillmentViewSchema } from '@sabalanerp/partner-sales-contracts';
import { seedHistoricalAccountingRead } from './partnerAccountingHistoricalReadSeed';
import { createReadyPartnerLoadingDriver } from './partnerLoadingDriverFixture';
import { createPartnerCaseLoading, findLoadablePartnerDeliveries } from '../dispatchAllocation';
import { buildCaseCommitmentEvent } from '../partnerSales/cases/events';
import { listCrossWorkspaceDuties } from '../crossWorkspaceDutyInbox';
import { reconstructLegacyWaybill } from '../legacyWaybillReconstruction';
import { renderDispatchDocumentPdf } from '../../documents/dispatch/dispatchDocumentPdf';
import { readSellerDispatchInvoicePdf, sellerDispatchInvoiceScope } from '../salesDispatchInvoice/sellerAccess';
import { decideBuyerInvoice, getBuyerInvoiceConfirmation, readBuyerInvoicePdf, readBuyerInvoicePresentation, resendBuyerInvoiceCodeByInvoice,
  sendBuyerInvoiceConfirmation, verifyBuyerInvoiceCode } from '../salesDispatchInvoice/buyerConfirmation';
import smsService from '../smsService';
import { createDispatchDeliveryReceiptRouter } from '../../routes/public-delivery-receipts';
import { deliverPendingDispatchDeliverySms } from '../dispatchDeliverySmsWorker';
import { readDriverDistribution } from '../driverDistribution';
import { createTemporaryConcurrencyDatabase } from './shipmentStatementConcurrency/database';
import { listLocalDispatchSms, localDispatchSmsInboxEnabled } from '../localDispatchSmsInbox';
import { configureDispatchDocumentsRuntime } from '../dispatchDocuments/runtime';
import { admitGuardDriverQueueTurn, makeGuardQueueTurnAvailable, reserveGuardQueueTurn } from '../guardDriverQueue';
import { PrismaClient, type DispatchExitAuthorization } from '@prisma/client';
import { readAccountingDispatchContinuity, setAccountingDispatchContinuity } from '../accountingDispatchContinuity';
import { decideAccountingDispatchCandidate, finalizeCanonicalLoadingAllocations, saveCanonicalAllocationDraft } from '../dispatchAllocation';
import { DispatchConfirmationService } from '../dispatchConfirmation';
import { listDispatchFinancialFollowups } from '../dispatchFinancialFollowup';
import { approvedPricingVersionIntegrityHash } from '../approvedPricing/domain';
import { ordinaryLoadingEligible } from '../ordinaryContractDispatchEligibility';
import { selectLoadingTransport } from '../personalLoadingPickup';
import { PhysicalGateExitService } from '../physicalGateExit';
import { createSalesInvoiceService } from '../salesDispatchInvoice/service';
import { authorizeSellerDispatch, readSellerDispatchDuty, sellerDispatchLoadingContext, sellerDispatchLoadingParts } from '../sellerDispatchWork';

const target = new URL(process.env.DATABASE_URL ?? '');
assert.equal(target.hostname, '127.0.0.1');
assert.equal(target.port, '55432');
assert.equal(target.pathname, '/sabalanerp');
const testDeliveryReceipts = process.env.TEST_DISPATCH_DELIVERY_RECEIPTS === '1';
const rollback = Symbol('rollback local dispatch fixture');
const storageRoot = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'sabalan-dispatch-absence-'));

async function checkBuyer(client: PrismaClient, invoiceId: string, number: string, expectedPdf: Buffer, partner = false) {
  const row = await client.salesInvoiceBuyerConfirmation.findUniqueOrThrow({ where: { invoiceId } });
  const original = smsService.sendSalesInvoiceBuyerConfirmation;
  const messages: Array<{ token: string; code: string; invoiceNumber: string }> = [];
  smsService.sendSalesInvoiceBuyerConfirmation = async message => {
    messages.push(message);
    return localDispatchSmsInboxEnabled() ? original.call(smsService, message) : { success: true };
  };
  try {
    await sendBuyerInvoiceConfirmation(row, number, client);
    const first = messages[0];
    assert.equal((await getBuyerInvoiceConfirmation(first.token, row.lastRequestedAt, client))?.invoiceNumber, number);
    assert.equal(await readBuyerInvoicePdf(first.token, '', row.lastRequestedAt, client), null);
    assert.equal(await readBuyerInvoicePresentation(first.token, '', row.lastRequestedAt, client), null);
    const later = new Date(row.lastRequestedAt.getTime() + 65_000);
    const duty = await client.crossWorkspaceDuty.findFirstOrThrow({ where: { sourceType: 'SELLER_DISPATCH',
      sourceId: (await client.salesDispatchInvoice.findUniqueOrThrow({ where: { id: invoiceId } })).loadingId,
      status: 'COMPLETED' } });
    assert.ok(duty.currentAssigneeUserId);
    assert.equal((await readSellerDispatchDuty(client, duty.currentAssigneeUserId, duty.sourceId))?.canAct, false);
    assert.equal(await resendBuyerInvoiceCodeByInvoice(client, invoiceId, duty.sourceId, duty.currentAssigneeUserId, later), true);
    const renewed = await client.salesInvoiceBuyerConfirmation.findUniqueOrThrow({ where: { invoiceId } });
    assert.equal(renewed.codeGeneration, 1);
    await sendBuyerInvoiceConfirmation(renewed, number, client);
    const sent = messages[1];
    assert.equal(sent.token, first.token);
    if (localDispatchSmsInboxEnabled()) {
      const preview = listLocalDispatchSms().find(message => message.buyerPath === `/f/${sent.token}`);
      assert.equal(preview?.reference, number);
      assert.equal(preview?.code, sent.code);
    }
    assert.equal(await verifyBuyerInvoiceCode(sent.token, 'invalid', later, client), null);
    const verified = await verifyBuyerInvoiceCode(sent.token, sent.code, later, client);
    assert.ok(verified);
    assert.deepEqual(await readBuyerInvoicePdf(sent.token, verified.ticket, later, client), expectedPdf);
    const sepidarNumber = `00${BigInt(`0x${randomUUID().replace(/-/g, '')}`)}`;
    await client.sepidarDispatchInvoice.create({ data: { number: sepidarNumber, loadingId: duty.sourceId } });
    const withSepidar = await readBuyerInvoicePdf(sent.token, verified.ticket, later, client);
    if (partner) {
      assert.deepEqual(withSepidar, expectedPdf);
    } else {
      assert.equal(withSepidar?.subarray(0, 5).toString(), '%PDF-');
      assert.notDeepEqual(withSepidar, expectedPdf);
    }
    await client.sepidarDispatchInvoice.delete({ where: { number: sepidarNumber } });
    const invoice = await readBuyerInvoicePresentation(sent.token, verified.ticket, later, client);
    assert.ok(invoice);
    assert.equal(invoice.invoiceNumber, number);
    assert.ok(invoice.parties.some(party => party.title === 'مشخصات خریدار' && party.fields?.length));
    assert.ok(invoice.groups.some(group => group.rows.some(item => item.fields?.some(([label]) => label === 'مقدار بارگیری'))));
    assert.ok(invoice.totals.some(([label]) => label === 'مبلغ پرداختنی'));
    if (partner) {
      const retail = await client.partnerCustomerDispatchInvoice.findUniqueOrThrow({ where: { invoiceId } });
      const snapshot = retail.snapshot as { contractNumber: string; seller: { displayName: string } };
      const fa = (value: string) => value.replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]);
      assert.equal(invoice.groups[0].reference, fa(`قرارداد ${snapshot.contractNumber}`));
      assert.deepEqual(invoice.parties[0].fields?.[0], ['نام', fa(snapshot.seller.displayName)]);
      assert.equal(invoice.transport, undefined);
      assert.doesNotMatch(JSON.stringify(invoice), /financialRecordIds|wholesale|contractOutputHash|productRowId/);
    } else {
      assert.ok(invoice.transport?.length);
      assert.equal(invoice.terms?.length, 5);
      assert.ok(invoice.amountInWords);
    }
    assert.equal(await readBuyerInvoicePresentation(sent.token, verified.ticket, new Date(later.getTime() + 30 * 60_000), client), null);
    assert.equal(await decideBuyerInvoice(sent.token, verified.ticket, partner ? 'مغایرت آزمایشی' : null, later, client), true);
    assert.equal(await readBuyerInvoicePresentation(sent.token, verified.ticket, later, client), null);
    assert.deepEqual(await readBuyerInvoicePdf(sent.token, verified.ticket, later, client), expectedPdf);
  } finally {
    smsService.sendSalesInvoiceBuyerConfirmation = original;
  }
}

async function checkSellerInvoice(client: PrismaClient, sellerId: string, outsiderId: string, contractId: string, invoiceId: string) {
  const scope = await sellerDispatchInvoiceScope(client, sellerId, contractId);
  assert.ok(scope);
  assert.equal(await sellerDispatchInvoiceScope(client, outsiderId, contractId), null);
  const document = await readSellerDispatchInvoicePdf(client, scope, invoiceId);
  assert.ok(document);
  assert.equal(document.pdf.subarray(0, 5).toString(), '%PDF-');
  return document;
}

async function checkDuty(client: PrismaClient, sellerId: string, loadingId: string) {
  const tasks = await listCrossWorkspaceDuties(client, { actorUserId: sellerId, workspaceCode: 'SALES', view: 'assigned' });
  const task = tasks.find(task => task.sourceActionCode === 'SELLER_DISPATCH_REVIEW' &&
    task.destinationHref === `/dashboard/sales/duties/dispatch/${loadingId}`);
  assert.ok(task);
  const loading = await authorizeSellerDispatch(client, sellerId, loadingId);
  assert.ok(loading);
  const context = sellerDispatchLoadingContext(loading);
  assert.equal(task.fields.title, context.title);
  assert.ok(task.fields.title.includes('قرارداد'));
  assert.ok(!task.fields.title.includes(loading.loadingNumber));
  assert.ok(context.customerName && context.projectAddress);
  assert.ok(sellerDispatchLoadingParts(loading).every(part => part.lines.length && part.lines.every(line =>
    line.contractNumber && context.contractNumbers.includes(line.contractNumber))));

}

async function checkPartner(client: PrismaClient) {
  const { fixture, actorId: accountantId } = await seedHistoricalAccountingRead(client);
  const draftFinancial = await client.accountingFinancialRecord.delete({ where: { id: fixture.invoice.id } });
  const owner = fixture.invoice.sourceSnapshot.partnerPreparation.owner;
  const sellerId = fixture.row.profile.userId;
  const at = new Date(Date.now() - 1000);
  const contractId = fixture.row.customerContractId;
  await client.salesContract.update({ where: { id: contractId }, data: { status: 'SIGNED',
    commercialFlowVersion: 2, commercialRevision: 1, salesApprovalRevision: 1, customerAcceptanceRevision: 1,
    totalAmount: 2000, commercialExpiresAt: new Date(at.getTime() + 3_600_000) } });
  const view = FulfillmentViewSchema.parse(fixture.revision.internalProjection.fulfillment);
  for (const row of view.products) {
    await client.partnerProductRow.create({ data: { id: row.productRowId, caseId: owner.caseId } });
    await client.partnerCaseRowBinding.create({ data: { caseId: owner.caseId, revision: owner.revision,
      productRowId: row.productRowId, unit: row.unit, quantity: row.quantity,
      configurationHash: fixture.revision.wholesaleEnvelope.products[0].configurationHash, precisionPolicyVersion: 'measured-v1' } });
  }
  for (const delivery of view.deliveries) {
    await client.partnerCaseDelivery.create({ data: { id: delivery.deliveryId, caseId: owner.caseId,
      revision: owner.revision, destination: delivery.destination, date: new Date(delivery.date) } });
    await client.partnerCaseDeliveryItem.createMany({ data: delivery.items.map(item => ({
      caseId: owner.caseId, revision: owner.revision, deliveryId: delivery.deliveryId,
      productRowId: item.productRowId, quantity: item.quantity,
    })) });
  }
  const event = buildCaseCommitmentEvent({ owner, eventId: 'historical-commit-event', actorId: sellerId, commandId: randomUUID(),
    correlationId: randomUUID(), recordedAt: at.toISOString(), effectiveDate: at.toISOString().slice(0, 10),
    trigger: 'SIGNED', internalRecordId: fixture.row.internalRecordId, salesCreditOwnerId: sellerId,
    sabalanNetAmount: fixture.invoice.sourceSnapshot.partnerPreparation.amount });
  await client.partnerCaseEvent.create({ data: { id: event.eventId, caseId: owner.caseId, caseRevision: owner.revision,
    integrityHash: owner.integrityHash, sequence: 1, type: event.type, actorId: sellerId, commandId: event.commandId,
    correlationId: event.correlationId, effectiveDate: at, evidence: { publicEvent: event } } });
  await client.partnerProfile.update({ where: { userId: sellerId }, data: { irreversibleAt: at } });
  await client.$executeRawUnsafe("SET LOCAL session_replication_role = 'origin'");
  const setMode = async (enabled: boolean) => setAccountingDispatchContinuity(client, {
    enabled, actorId: accountantId, expectedRevision: (await readAccountingDispatchContinuity(client)).revision,
  });
  const actor = { actorId: accountantId, correlationId: randomUUID(), reason: 'آزمون محلی ارسال همکار' };
  const discover = () => findLoadablePartnerDeliveries(client, { ...actor, customerIds: ['historical-customer'] });
  assert.deepEqual(await discover(), []);
  await setMode(true);
  const delivery = (await discover())[0];
  assert.ok(delivery, 'signed Partner delivery is discoverable without approved financial evidence');
  const created = await createPartnerCaseLoading(client, { ...actor, expected: owner, deliveryId: delivery.deliveryId,
    idempotencyKey: randomUUID() });
  assert.ok(created.ok, JSON.stringify(created));
  const { loadingId } = created.value;
  const row = view.deliveries.find(item => item.deliveryId === delivery.deliveryId)!.items[0];
  const unit = view.products.find(item => item.productRowId === row.productRowId)!.unit;
  const quantities = testDeliveryReceipts
    ? ['1', String(Number(row.quantity) - 1)]
    : [row.quantity];
  for (const quantity of quantities) {
    const { driver, vehicle } = await createReadyPartnerLoadingDriver(client, accountantId, {
      firstName: 'آزمون', lastName: 'راننده', nationalCode: String(randomInt(1000000000, 9000000000)), phone: '09120003340',
      plate: 'آزمون-' + randomUUID(), normalizedPlate: randomUUID(), vehicleType: 'آزمون محلی',
    });
    const turn = await admitGuardDriverQueueTurn(client, {
      source: 'EXTERNAL', driverId: driver.id, vehicleId: vehicle.id, actorId: accountantId,
    });
    await makeGuardQueueTurnAvailable(client, turn.id, accountantId);
    await reserveGuardQueueTurn(client, { ...actor, turnId: turn.id, loadingId, expected: owner });
    await saveCanonicalAllocationDraft(client, { ...actor, loadingId, queueTurnId: turn.id, expected: owner,
      lines: [{ sourceKind: 'PARTNER_CASE', productRowId: row.productRowId, unit, quantity }] });
  }
  const batch = await finalizeCanonicalLoadingAllocations(client, { ...actor, loadingId, expected: owner,
    idempotencyKey: randomUUID(), effectiveAuthority: { actorRole: 'ADMIN', workspace: 'logistics', workspacePermission: 'edit' } });
  const candidates = batch.revisions.map(revision => {
    assert.ok(revision.candidate);
    return revision.candidate;
  });
  assert.equal(candidates.length, quantities.length);
  for (const candidate of candidates) {
    assert.ok(await client.dispatchCommercialPricing.findUnique({ where: { revisionId: candidate.allocationRevisionId } }));
  }
  assert.ok(await authorizeSellerDispatch(client, sellerId, loadingId));
  assert.ok(await authorizeSellerDispatch(client, accountantId, loadingId));
  const manager = await client.user.create({ data: { email: `${randomUUID()}@example.invalid`, username: randomUUID(),
    password: 'test-only', firstName: 'آزمون', lastName: 'مدیریت', role: 'MANAGER' } });
  const outsider = await client.user.create({ data: { email: `${randomUUID()}@example.invalid`, username: randomUUID(),
    password: 'test-only', firstName: 'آزمون', lastName: 'فروش', role: 'USER' } });
  assert.ok(await authorizeSellerDispatch(client, manager.id, loadingId));
  assert.equal(await authorizeSellerDispatch(client, outsider.id, loadingId), null);
  for (const actor of [accountantId, manager.id]) {
    const tasks = await listCrossWorkspaceDuties(client, { actorUserId: actor, workspaceCode: 'SALES', view: 'assigned' });
    assert.ok(tasks.some(task => task.destinationHref === `/dashboard/sales/duties/dispatch/${loadingId}`));
  }
  await checkDuty(client, sellerId, loadingId);
  const documents = configureDispatchDocumentsRuntime({ prisma: client, templateVersion: 'local-e2e', generatorVersion: 'local-e2e',
    storageRoot, publisher: { publish: async input => ({ ...await renderDispatchDocumentPdf(input), mediaType: 'application/pdf' }) } });
  for (const candidate of candidates) {
    await decideAccountingDispatchCandidate(client, { candidateId: candidate.id, action: 'ACCEPT', idempotencyKey: randomUUID(),
      actorId: accountantId, effectiveAuthority: { actorRole: 'ADMIN', workspace: 'accounting', sellerDelegation: true } });
  }
  const invoices = createSalesInvoiceService(client, undefined, documents.documentStorage);
  const receipt = await invoices.issue({ actorId: accountantId, workspace: 'accounting', sellerDelegation: true,
    requireDispatchDocumentGate: true, expectedRevisionIds: candidates.map(candidate => candidate.allocationRevisionId) }, loadingId, 'partner-absence-invoice');
  const retail = await client.partnerCustomerDispatchInvoice.findUnique({ where: { invoiceId: receipt.id } });
  assert.ok(retail);
  const document = await checkSellerInvoice(client, sellerId, accountantId, contractId, receipt.id);
  assert.equal(document.number, retail.number.toString());
  let code: string | undefined;
  const confirmation = new DispatchConfirmationService(client, { connector: new Proxy({} as never, {
    get: () => assert.fail('Absence must use SMS instead of biometrics') }), vault: {} as never,
    otpSecret: randomUUID(), sendOtp: async message => {
      if (localDispatchSmsInboxEnabled()) {
        assert.equal((await smsService.sendDispatchConfirmationOtp({ ...message, phoneNumber: message.phone })).success, true);
        code = listLocalDispatchSms().find(entry => entry.kind === 'DRIVER' && entry.reference === message.dispatchNumber)?.code;
      } else code = message.code;
    } });
  const authorizations: DispatchExitAuthorization[] = [];
  for (const candidate of candidates) {
    const waybill = await client.accountingDispatchWaybill.findFirstOrThrow({ where: { candidateId: candidate.id } });
    const session = await confirmation.startSession({
      waybillId: waybill.id, actorId: manager.id, workstationId: 'SELLER-WEB', sellerDelegation: true,
    });
    assert.equal(session.method, 'EXTERNAL_FALLBACK');
    assert.ok(code);
    await confirmation.verifyOtp({ sessionId: session.id, code, actorId: manager.id, sellerDelegation: true });
    authorizations.push(await client.dispatchExitAuthorization.findUniqueOrThrow({ where: { sessionId: session.id } }));
  }
  assert.equal(await client.crossWorkspaceDuty.count({ where: { sourceId: loadingId, status: 'COMPLETED' } }), 1);
  await setMode(false);
  if (testDeliveryReceipts) process.env.DISPATCH_DELIVERY_RECEIPTS_EFFECTIVE_AT = at.toISOString();
  const gate = new PhysicalGateExitService(client);
  const exits: Awaited<ReturnType<PhysicalGateExitService['recordExit']>>[] = [];
  for (const authorization of authorizations) {
    exits.push(await gate.recordExit({ authorizationId: authorization.id, actorId: accountantId, idempotencyKey: randomUUID(),
      correlationId: randomUUID(), effectiveAuthority: { workspace: 'security' } }));
  }
  if (testDeliveryReceipts) {
    assert.ok(exits.every(exit => !exit.smsIntent));
    await checkDeliveryReceipts(client, accountantId, exits);
  } else {
    assert.ok(exits[0].smsIntent);
    await checkBuyer(client, receipt.id, document.number, document.pdf, true);
  }
  assert.equal(await client.accountingFinancialRecord.count({ where: { sourceId: fixture.row.internalRecordId } }), 0);
  const followup = () => listDispatchFinancialFollowups(client, accountantId).then(rows => rows.find(row => row.contractId === contractId));
  assert.equal((await followup())?.loadings[0].id, loadingId);
  await client.accountingFinancialRecord.create({ data: { id: draftFinancial.id, kind: draftFinancial.kind,
    sourceId: draftFinancial.sourceId, sourceKind: draftFinancial.sourceKind, sourceSnapshot: fixture.invoice.sourceSnapshot,
    currency: draftFinancial.currency, amount: draftFinancial.amount, createdBy: accountantId, status: 'ISSUED',
    financiallyApprovedAt: at, financiallyApprovedBy: accountantId } });
  assert.equal(await followup(), undefined);
  console.log('Partner seller: discoverable delivery, no approved finance, owner duty, retail invoice, driver SMS permit, exit and financial follow-up.');
}

async function checkDeliveryReceipts(client: PrismaClient, accountantId: string, exits: { id: string; occurredAt: Date }[]) {
  assert.ok(localDispatchSmsInboxEnabled(), 'This test requires the sandbox dispatch SMS inbox.');
  const findMessages = () => exits.map(exit => listLocalDispatchSms().find(message =>
    message.kind === 'DELIVERY_RECEIPT' && message.reference === exit.id));
  assert.deepEqual(findMessages(), [undefined, undefined]);
  await deliverPendingDispatchDeliverySms(client, new Date(), async () => ({ success: false, failureKind: 'HTTP', httpStatus: 503 }));
  assert.deepEqual(findMessages(), [undefined, undefined]);
  const distribution = async () => (await readDriverDistribution(client, {
    actorId: accountantId, correlationId: randomUUID(),
  })).rows.filter(row => exits.some(exit => exit.id === row.exitId));
  const pending = await distribution();
  assert.equal(pending.length, 2);
  assert.ok(pending[0].salesInvoiceNumber);
  assert.equal(pending[0].salesInvoiceNumber, pending[1].salesInvoiceNumber);
  assert.ok(pending.every(row => !row.buyerConfirmed && !row.returned));

  // The actual sandbox delivery for the two exits must use the sealed end-customer number.
  await deliverPendingDispatchDeliverySms(client, new Date(Date.now() + 120_000));
  const [first, second] = findMessages();
  assert.ok(first && second);
  assert.notEqual(first.code, second.code);
  for (const message of [first, second]) {
    assert.equal(message.buyerPath, undefined);
    assert.equal(message.recipient, '0912••••01');
  }

  let now = new Date();
  const app = express();
  app.use(express.json(), createDispatchDeliveryReceiptRouter(client, () => now));
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const origin = `http://127.0.0.1:${address.port}`;
    async function verify(code: string) {
      const response = await fetch(`${origin}/delivery-receipts/verify`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
      });
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return { status: response.status, body: await response.json() };
    }
    const invalid = await verify('invalid');
    assert.deepEqual(invalid, { status: 400, body: { confirmed: false } });
    const confirmed = await verify(first.code.replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]));
    assert.deepEqual(confirmed, { status: 200, body: { confirmed: true } });
    assert.deepEqual(await verify(first.code), invalid);
    assert.equal((await distribution()).find(row => row.exitId === exits[0].id)?.buyerConfirmed, true);
    assert.equal((await distribution()).find(row => row.exitId === exits[1].id)?.buyerConfirmed, false);
    now = new Date(exits[1].occurredAt.getTime() + 24 * 60 * 60_000);
    assert.deepEqual(await verify(second.code), invalid);
    assert.equal((await distribution()).find(row => row.exitId === exits[1].id)?.buyerConfirmed, false);
    console.log('Delivery receipts: two Partner departures on a shared invoice, sandbox retry to the end customer, exact Accounting results, replay and expiry rejection.');
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

async function main() {
  const isolated = await createTemporaryConcurrencyDatabase({
    sourceDatabaseUrl: target.toString(), repositoryRoot: path.resolve(process.cwd(), '..'), migrateEmptySchema: true,
  });
  const database = isolated.client();
  try {
    await database.$transaction(async tx => {
      const client = new Proxy(tx, { get(target, key, receiver) {
        if (key === '$transaction') return async (work: (client: typeof tx) => unknown) => work(client);
        if (key === '$queryRawUnsafe') return async (query: string, ...values: unknown[]) =>
          query.includes("nextval('accounting_dispatch_waybill_number_seq')")
            ? [{ number: -BigInt(`0x${randomUUID().slice(0, 8)}`) }]
            : tx.$queryRawUnsafe(query, ...values);
        if (key === '$queryRaw') return async (query: TemplateStringsArray | Parameters<typeof tx.$queryRaw>[0], ...values: unknown[]) =>
          Array.isArray(query) && query.join('').includes("nextval('sales_dispatch_invoice_number_seq')")
            ? [{ number: BigInt(`0x${randomUUID().slice(0, 8)}`) }]
            : tx.$queryRaw(query, ...values);
        return Reflect.get(target, key, receiver);
      } }) as PrismaClient;
      if (testDeliveryReceipts) {
        await checkPartner(client);
        throw rollback;
      }
      const makeActor = () => tx.user.create({ data: {
        email: `${randomUUID()}@example.invalid`, username: randomUUID(), password: 'test-only',
        firstName: 'آزمون', lastName: 'ارسال', role: 'ADMIN',
      } });
      const seller = await makeActor();
      const accountant = await makeActor();
      const guard = await makeActor();
      const customer = await tx.crmCustomer.create({ data: { firstName: 'آزمون', lastName: 'ارسال',
        phoneNumbers: { create: { number: '09123456789', type: 'MOBILE', isPrimary: true } } } });
      const project = await tx.projectAddress.create({ data: { customerId: customer.id, address: 'نشانی آزمون' } });
      const department = await tx.department.create({ data: { name: 'Dispatch test', namePersian: 'آزمون ارسال' } });
      const product = await tx.product.create({ data: {
        code: 'dispatch-test', name: 'Dispatch test', namePersian: 'سنگ آزمون',
        cuttingDimensionCode: 'prepared', cuttingDimensionName: 'Prepared', cuttingDimensionNamePersian: 'آماده',
        stoneTypeCode: 'test', stoneTypeName: 'Test', stoneTypeNamePersian: 'آزمون',
        widthCode: '40', widthValue: 40, widthName: '40', thicknessCode: '2', thicknessValue: 2, thicknessName: '2',
        mineCode: 'test', mineName: 'Test', mineNamePersian: 'آزمون',
        finishCode: 'test', finishName: 'Test', finishNamePersian: 'آزمون',
        colorCode: 'test', colorName: 'Test', colorNamePersian: 'آزمون',
        qualityCode: 'test', qualityName: 'Test', qualityNamePersian: 'آزمون', images: [],
      } });
      const rowId = randomUUID();
      const at = new Date();
      const contract = await tx.salesContract.create({ data: {
        contractNumber: `ABSENCE-${randomUUID()}`, title: 'Dispatch absence', titlePersian: 'آزمون ارسال', content: '',
        status: 'SIGNED', customerId: customer.id, departmentId: department.id, createdBy: seller.id, responsibleSellerId: seller.id,
        commercialFlowVersion: 1, commercialRevision: 1, commercialExpiresAt: new Date(at.getTime() + 3_600_000),
        customerAcceptanceRevision: 1, customerAcceptanceMethod: 'DIGITAL', salesApprovalRevision: 1, totalAmount: 20,
        contractData: { products: [{ rowId, productId: product.id, quantity: '2.000', unit: 'count', width: 0.4, calculationSnapshot: { measuredLength: 4.2 } }] },
      } });
      const item = await tx.contractItem.create({ data: { contractId: contract.id, productId: product.id, productRowId: rowId,
        productType: 'count', quantity: 2, unitPrice: 10, totalPrice: 20 } });
      await tx.contractPublicConfirmation.create({ data: { contractId: contract.id, tokenHash: randomUUID(),
        phoneNumber: '09123456789', otpCodeHash: randomUUID(), otpExpiresAt: at, linkExpiresAt: at,
        status: 'VERIFIED', verifiedAt: at, commercialRevision: 1, createdBy: seller.id } });
      const setMode = async (enabled: boolean) => setAccountingDispatchContinuity(client, {
        enabled, actorId: accountant.id, expectedRevision: (await readAccountingDispatchContinuity(tx)).revision,
      });
      await setMode(false);
      assert.equal(await ordinaryLoadingEligible(tx, contract), false);
      await setMode(true);
      const current = await tx.salesContract.findUniqueOrThrow({ where: { id: contract.id } });
      assert.equal(current.commercialExpiresAt, null);
      assert.ok(current.commercialExpiryPausedAt);
      assert.equal(await ordinaryLoadingEligible(tx, current), true);
      const makeLoading = () => tx.logisticsLoading.create({ data: {
        loadingNumber: `ABSENCE-${randomUUID()}`, customerId: customer.id, projectId: project.id, createdBy: accountant.id,
        lines: { create: { sourceContractId: contract.id, sourceContractItemId: item.id,
          productRowId: rowId, productId: product.id, quantity: 1, unit: 'count' } },
      } });
      const finalize = async (loading: Awaited<ReturnType<typeof makeLoading>>) => {
        const selected = await selectLoadingTransport(client, { loadingId: loading.id, actorId: accountant.id, mode: 'PERSONAL' });
        assert.ok(selected.turn);
        await saveCanonicalAllocationDraft(client, { loadingId: loading.id, queueTurnId: selected.turn.id, actorId: accountant.id,
          lines: [{ sourceContractItemId: item.id, quantity: '1', unit: 'count' }] });
        const batch = await finalizeCanonicalLoadingAllocations(client, { loadingId: loading.id, idempotencyKey: randomUUID(), actorId: accountant.id,
          effectiveAuthority: { actorRole: 'ADMIN', workspace: 'logistics', workspacePermission: 'edit' } });
        const candidate = batch.revisions[0].candidate;
        assert.ok(candidate);
        assert.equal(await tx.dispatchCommercialPricing.count({ where: { revisionId: candidate.allocationRevisionId } }), 1);
        return candidate;
      };
      const loading = await makeLoading();
      const candidate = await finalize(loading);
      const open = await makeLoading();
      const openCandidate = await finalize(open);
      assert.ok(await authorizeSellerDispatch(tx, seller.id, loading.id));
      assert.ok(await authorizeSellerDispatch(tx, accountant.id, loading.id));
      await checkDuty(client, seller.id, loading.id);
      const invoices = createSalesInvoiceService(client);
      const context = { actorId: seller.id, workspace: 'accounting' as const, sellerDelegation: true };
      await decideAccountingDispatchCandidate(client, { candidateId: candidate.id, action: 'ACCEPT', idempotencyKey: randomUUID(),
        actorId: seller.id, effectiveAuthority: { actorRole: seller.role, workspace: 'accounting', sellerDelegation: true } });
      const waybill = await tx.accountingDispatchWaybill.findFirstOrThrow({ where: { candidateId: candidate.id } });
      await reconstructLegacyWaybill(client, { waybillId: waybill.id, actorId: seller.id,
        sellerDelegation: true, reason: 'صدور سند بارگیری در آزمون محلی' });
      const invoice = await invoices.issue({ ...context, requireDispatchDocumentGate: true,
        expectedRevisionIds: [candidate.allocationRevisionId] }, loading.id, 'absence-invoice');
      const document = await checkSellerInvoice(client, seller.id, accountant.id, contract.id, invoice.id);
      const confirmation = new DispatchConfirmationService(client, { connector: new Proxy({} as never, {
        get: () => assert.fail('Personal pickup must not access biometrics') }), vault: {} as never,
        otpSecret: randomUUID(), sendOtp: async () => assert.fail('Personal pickup must not send driver OTP') });
      const permit = await confirmation.startSession({ waybillId: waybill.id, actorId: seller.id,
        workstationId: 'SELLER-WEB', sellerDelegation: true });
      assert.equal(permit.status, 'CONFIRMED');
      assert.equal(await tx.crossWorkspaceDuty.count({ where: { sourceId: loading.id, status: 'COMPLETED' } }), 1);
      const authorization = await tx.dispatchExitAuthorization.findUniqueOrThrow({ where: { sessionId: permit.id } });
      await setMode(false);
      assert.equal(await authorizeSellerDispatch(tx, seller.id, open.id), null);
      assert.equal(await tx.crossWorkspaceDuty.count({ where: { sourceId: open.id, status: 'CANCELLED' } }), 1);
      const sellerQueue = await listCrossWorkspaceDuties(tx, { actorUserId: seller.id, workspaceCode: 'SALES', view: 'assigned' });
      assert.equal(JSON.stringify(sellerQueue).includes(open.id), false);
      await decideAccountingDispatchCandidate(client, { candidateId: openCandidate.id, action: 'ACCEPT',
        idempotencyKey: randomUUID(), actorId: accountant.id });
      const returnedWaybill = await tx.accountingDispatchWaybill.findFirstOrThrow({ where: { candidateId: openCandidate.id } });
      await reconstructLegacyWaybill(client, { waybillId: returnedWaybill.id, actorId: accountant.id,
        reason: 'ثبت بارگیری باز پس از بازگشت حسابداری' });
      await invoices.issue({ actorId: accountant.id, workspace: 'accounting', requireDispatchDocumentGate: true,
        expectedRevisionIds: [openCandidate.allocationRevisionId] }, open.id, 'returned-invoice');
      assert.equal(await tx.salesDispatchInvoice.count({ where: { loadingId: open.id, issuedBy: accountant.id } }), 1);
      assert.ok((await tx.salesContract.findUniqueOrThrow({ where: { id: contract.id } })).commercialExpiresAt);
      const gate = new PhysicalGateExitService(client, { sendBuyerSms: async () => ({ outcome: 'SENT', providerMessageId: 'local' }) });
      const readExit = async () => (await gate.listCurrentlyAuthorized()).find(entry => entry.id === authorization.id);
      assert.deepEqual((await readExit())?.sepidarInvoiceNumbers, []);
      const invoiceNumber = `00${BigInt(`0x${randomUUID().replace(/-/g, '')}`)}`;
      await tx.sepidarDispatchInvoice.create({ data: { number: invoiceNumber, loadingId: loading.id } });
      assert.deepEqual((await readExit())?.sepidarInvoiceNumbers, [invoiceNumber]);
      await tx.sepidarDispatchInvoice.delete({ where: { number: invoiceNumber } });
      const exit = await gate.recordExit({ authorizationId: authorization.id, actorId: guard.id, idempotencyKey: randomUUID(),
        correlationId: randomUUID(), effectiveAuthority: { workspace: 'security' } });
      assert.ok(exit.smsIntent);
      await checkBuyer(client, invoice.id, document.number, document.pdf);
      assert.equal(await tx.accountingFinancialRecord.count({ where: { contractId: contract.id } }), 0);
      const followup = () => listDispatchFinancialFollowups(tx, accountant.id).then(rows => rows.find(row => row.contractId === contract.id));
      assert.deepEqual((await followup())?.loadings, [{ id: loading.id, number: loading.loadingNumber }]);
      const posted = await tx.accountingFinancialRecord.create({ data: { kind: 'INVOICE_CANDIDATE', status: 'ISSUED',
        sourceKind: 'SALES_CONTRACT', sourceId: contract.id, contractId: contract.id, customerId: customer.id,
        sourceSnapshot: { customerId: customer.id }, amount: 19, currency: contract.currency, sepidarAmount: 19,
        systemInvoiceNumber: randomUUID(), systemInvoiceDate: at, financiallyApprovedAt: at, financiallyApprovedBy: accountant.id,
        createdBy: accountant.id } });
      assert.equal((await followup())?.discrepancy, true);
      await tx.accountingFinancialRecord.update({ where: { id: posted.id }, data: { amount: 200, sepidarAmount: 200, currency: 'IRR' } });
      assert.equal(await followup(), undefined);
      await tx.accountingFinancialRecord.update({ where: { id: posted.id }, data: { amount: 203, sepidarAmount: 203 } });
      assert.equal((await followup())?.discrepancy, true);
      const approval = {
        id: randomUUID(), contractId: contract.id, sourceFinancialRecordId: posted.id,
        versionNumber: 1, approvedAt: at, approvedBy: accountant.id, schemaVersion: 1,
        currency: contract.currency, grossAmount: '20.3', discountAmount: '0', netAmount: '20.3',
        sourceEvidence: {
          financialApproval: { mode: 'FROM_CONTRACT_TOTAL', financialRecordId: posted.id, currency: 'ریال', amount: '200' },
          financialAmountNormalizations: [{ scope: 'invoice', rawInvoiceAmount: '200', sealedInvoiceAmount: '203' }],
        },
      };
      await tx.contractApprovedPricingVersion.create({ data: {
        ...approval, origin: 'FINANCIAL_APPROVAL',
        integrityHash: approvedPricingVersionIntegrityHash({ ...approval, rowHashes: [] }),
      } });
      assert.equal(await followup(), undefined);
      await tx.accountingFinancialRecord.update({ where: { id: posted.id }, data: { amount: 204, sepidarAmount: 204 } });
      assert.equal((await followup())?.discrepancy, true);
      console.log('Internal seller: final contract, no-finance allocation, owning duty, invoice, permit, switch-off, exit and financial follow-up.');
      await checkPartner(client);
      throw rollback;
    }, { timeout: 60_000 });
  } catch (error) {
    if (error !== rollback) throw error;
  } finally {
    await database.$disconnect();
    await isolated.cleanup();
    rmSync(storageRoot, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
