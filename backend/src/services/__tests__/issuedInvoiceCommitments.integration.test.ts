import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Prisma, PrismaClient } from '@prisma/client';
import { readCommitmentDetails, readCommitments, saveTarget } from '../sellerCommitments/service';
import { bytesHash, invoiceSourceHash, type InvoiceLine, type InvoiceSource } from '../salesDispatchInvoice/source';
import { createSalesInvoiceService } from '../salesDispatchInvoice/service';
import { seedHistoricalAccountingRead } from './partnerAccountingHistoricalReadSeed';
import { buildCaseCommitmentEvent } from '../partnerSales/cases/events';
import { canonicalApprovedPricingHash } from '../approvedPricing/domain';

const metric = 'ISSUED_INVOICES';
const url = new URL(process.env.LOCAL_QA_DATABASE_URL || process.env.DATABASE_URL || '');
assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname) && url.port === '55432' && /^\/(sabalanerp|sab520_qa_\d+)$/.test(url.pathname));
const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value));
async function withFixture(work: (tx: Prisma.TransactionClient, client: PrismaClient) => Promise<void>) {
  const db = new PrismaClient({datasources: {db: {url: url.toString()}}});
  const done = Symbol();
  try {
    await assert.rejects(db.$transaction(async tx => {
      const client = new Proxy(tx, {get(target, key, receiver) {
        return key === '$transaction' ? (fn: (value: typeof tx) => unknown) => fn(tx) : Reflect.get(target, key, receiver);
      }}) as unknown as PrismaClient;
      await work(tx, client);
      throw done;
    }, {timeout: 30000}), error => error === done);
  } finally { await db.$disconnect(); }
}

async function ordinaryFixture(tx: Prisma.TransactionClient) {
  const department = await tx.department.create({data: {name: randomUUID(), namePersian: 'آزمون'}});
  async function user(role: 'USER' | 'ADMIN') {
    const id = randomUUID();
    return tx.user.create({data: {id, username: id, email: id + '@example.invalid', firstName: 'فروشنده', lastName: 'آزمون',
      role, password: 'unused', departmentId: department.id, workspacePermissions: {create: {workspace: 'sales', permissionLevel: 'view'}}}});
  }
  const manager = await user('ADMIN'), seller = await user('USER'), colleague = await user('USER');
  const customer = await tx.crmCustomer.create({data: {firstName: 'مشتری', lastName: 'آزمون'}});
  const project = await tx.projectAddress.create({data: {customerId: customer.id, projectName: 'پروژه', address: 'نشانی'}});
  const loading = await tx.logisticsLoading.create({data: {loadingNumber: randomUUID(), customerId: customer.id,
    projectId: project.id, status: 'FINALIZED', createdBy: manager.id}});
  const batch = await tx.logisticsAllocationBatch.create({data: {loadingId: loading.id, idempotencyKey: randomUUID(), finalizedBy: manager.id}});
  const driver = await tx.externalDriver.create({data: {firstName: 'راننده', lastName: 'آزمون', nationalCode: String(Math.floor(Math.random()*1e10)).padStart(10,'0'),
    phone: '09120000000', statusRecordedBy: manager.id, createdBy: manager.id}});
  const vehicle = await tx.externalVehicle.create({data: {vehicleType: 'آزمون', statusRecordedBy: manager.id, createdBy: manager.id}});
  const turn = await tx.guardDriverQueueTurn.create({data: {driverSource: 'EXTERNAL', externalDriverId: driver.id, externalVehicleId: vehicle.id,
    admittedBy: manager.id, status: 'LOADING_FINALIZED', admissionSnapshot: {}, integrityHash: randomUUID(), loadingId: loading.id}});
  const revision = await tx.logisticsAllocationRevision.create({data: {batchId: batch.id, loadingId: loading.id, queueTurnId: turn.id,
    revisionNumber: 1, snapshot: {}, integrityHash: randomUUID(), finalizedBy: manager.id}});
  const lines: InvoiceLine[] = [];
  for (const [credit, net] of [[seller.id,'20000000000'], [colleague.id, '10000000000'], [null, '700000000']] as const) {
    const contract = await tx.salesContract.create({data: {contractNumber: randomUUID(), title: 'fixture', titlePersian: 'آزمون', content: '',
      customerId: customer.id, departmentId: department.id, createdBy: seller.id, responsibleSellerId: credit ?? seller.id,
      realizedSellerId: credit, realizedAt: credit ? new Date('2025-01-01') : null, isInactive: credit === seller.id}});
    const allocation = await tx.logisticsAllocationRevisionLine.create({data: {revisionId: revision.id, sourceContractId: contract.id,
      sourceContractItemId: randomUUID(), productId: randomUUID(), productRowId: 'shared-row-id', unit: 'm2', quantity: '1', snapshot: {}, integrityHash: randomUUID()}});
    lines.push({key: allocation.id, contractNumber: contract.contractNumber, project: '', productRowId: allocation.productRowId, code: '', label: 'سنگ',
      length: '', width: '', details: [], quantity: '1', unit: 'm2', grossAmount: net, discountAmount: '0', netAmount: net, driverId: turn.id});
  }
  const candidate = await tx.accountingDispatchCandidate.create({data: {allocationRevisionId: revision.id, status: 'ACCEPTED'}});
  const number = 9007199254740993n + BigInt(Math.floor(Math.random()*10000000));
  const waybill = await tx.accountingDispatchWaybill.create({data: {number, candidateId: candidate.id, snapshot: {}, issuedBy: manager.id, integrityHash: randomUUID()}});
  const source: InvoiceSource = {schemaVersion: 1, loadingId: loading.id, loadingNumber: loading.loadingNumber, customerId: customer.id,
    customerName: 'مشتری', counterparty: 'مشتری', drivers: [], lines, currency: 'RIAL',
    evidence: [{revisionId: revision.id, waybillId: waybill.id, waybillHash: waybill.integrityHash, allocationHash: revision.integrityHash,
      pricing: [], financialRecordIds: [], corrections: []}], grossAmount: '30700000000', discountAmount: '0', netAmount: '30700000000'};
  const issue = async (when: string, value: InvoiceSource, documentNumber = number, replacesId?: string) => {
    const pdf = Buffer.from('historical document');
    return tx.salesDispatchInvoice.create({data: {loadingId: loading.id, number: documentNumber, issuedBy: manager.id, requestKey: randomUUID(),
      issuedAt: new Date(when), sourceHash: invoiceSourceHash(value), pdf, pdfSha256: bytesHash(pdf), replacesId,
      snapshot: json({...value, number: documentNumber.toString(), issuedAt: when, replacesNumber: replacesId ? number.toString() : null, pdfLayoutVersion: 4})}});
  };
  const personal = {userId: seller.id, role: seller.role, departmentId: department.id, canManage: false, canCompany: false};
  const management = {...personal, userId: manager.id, role: manager.role, canManage: true};
  return {issue, personal, management, colleague, source, number, loading};
}

test('manager and seller reconcile only the attributed lines of a shared invoice, including repeated downloads before exit', async () => {
  await withFixture(async (tx, client) => {
    const {issue, management, personal, colleague, source, number, loading} = await ordinaryFixture(tx);
    const {month} = await readCommitments(client, personal, {});
    const query = {month, sellerId: personal.userId, metric};
    await saveTarget(client, management, {...query, targetToman: '4000000000', expectedRevision: 0, requestId: randomUUID()});
    const invoice = await issue(new Date().toISOString(), source);
    const service = createSalesInvoiceService(client);
    for (let i = 0; i < 2; i++) await service.download({actorId: management.userId, workspace: 'accounting'}, loading.id, invoice.id, false, true);
    for (const access of [personal, management]) {
      const view = await readCommitments(client, access, query);
      assert.equal(view.commitments[0].actualToman, '2000000000');
      assert.equal(view.commitments[0].percentage, 50);
      const detail = await readCommitmentDetails(client, access, query);
      assert.deepEqual(detail.evidence.map(row => [row.reference,row.amountToman]), [[number.toString(), '2000000000']]);
      assert.doesNotMatch(JSON.stringify(detail), new RegExp(source.lines[1].contractNumber));
    }
    await assert.rejects(readCommitmentDetails(client, personal, {...query, sellerId: colleague.id}), {status: 403});
  });
});

test('a later void corrects the locked issue month and the authorized replacement starts at Tehran midnight', async () => {
  await withFixture(async (tx, client) => {
    const {issue, personal, management, number, source} = await ordinaryFixture(tx);
    const query = {sellerId: personal.userId, metric};
    for (const month of ['1403-12', '1404-01']) await tx.sellerCommitmentRevision.create({
      data: {...query, month, revision: 1, targetToman: '4000000000', actorId: management.userId, requestId: randomUUID()},
    });
    const first = await issue('2025-03-20T20:29:59.999Z', source);
    const period = {...query, month: '1403-12'}, next = {...query, month: '1404-01'};
    const before = await readCommitments(client, personal, period);
    assert.ok(before.locked);
    assert.equal(before.commitments[0].actualToman, '2000000000');
    const reason = 'اصلاح مقدار بار';
    await tx.salesDispatchInvoice.update({where: {id: first.id}, data: {voidedAt: new Date('2025-03-20T20:30:00Z'), voidedBy: management.userId, voidReason: reason}});
    const adjusted = {...source, currency: 'IRT', lines: source.lines.map((line,i) => i ? line : {...line, netAmount: '1500000000.25'})};
    const replacement = await issue('2025-03-20T20:30:00Z', adjusted, number + 1n, first.id);
    for (const access of [personal, management]) {
      assert.equal((await readCommitments(client, access, period)).commitments[0].actualToman, '0');
      assert.equal((await readCommitments(client, access, next)).commitments[0].actualToman, '1500000000.25');
      const [old] = (await readCommitmentDetails(client, access, period)).evidence;
      const [current] = (await readCommitmentDetails(client, access, next)).evidence;
      assert.deepEqual([old.reference,old.amountToman], [number.toString(), '0']);
      assert.deepEqual([current.reference,current.amountToman], [replacement.number.toString(), '1500000000.25']);
      assert.match(old.note!, new RegExp(replacement.number.toString()));
      assert.match(current.note!, new RegExp(first.number.toString()));
      assert.ok(old.note!.includes(reason) && current.note!.includes(reason));
    }
  });
});

test('the Partner seller reconciles the internal wholesale invoice share without the customer resale price', async () => {
  await withFixture(async (tx, client) => {
    const {fixture: {row}, actorId} = await seedHistoricalAccountingRead(client);
    const sellerId = 'historical-partner', when = new Date('2026-10-01T10:00:00Z');
    const event = buildCaseCommitmentEvent({owner: {caseId: row.id, revision: 1, integrityHash: row.integrityHash},
      recordedAt: when.toISOString(), effectiveDate: '2026-10-01', actorId, eventId: 'historical-commit-event', commandId: randomUUID(),
      correlationId: randomUUID(), trigger: 'SIGNED', internalRecordId: row.internalRecordId,
      salesCreditOwnerId: sellerId, sabalanNetAmount: {currency: 'IRR', amount: '1600'}});
    await tx.partnerCaseEvent.create({data: {id: event.eventId, type: event.type, caseId: row.id, caseRevision: 1, integrityHash: row.integrityHash,
      sequence: 1, commandId: event.commandId, correlationId: event.correlationId, actorId, recordedAt: when, effectiveDate: when, evidence: {publicEvent: event}}});
    const owner = {sourceKind: 'PARTNER_CASE' as const, partnerCaseId: row.id, partnerCaseRevision: 1, partnerIntegrityHash: row.integrityHash, partnerDeliveryId: 'fixture-delivery'};
    const loading = await tx.logisticsLoading.create({data: {...owner, customerId: 'historical-customer', loadingNumber: randomUUID(), status: 'FINALIZED',
      partnerSourceSnapshot: {}, partnerSourceHash: randomUUID(), createdBy: actorId}});
    const revision = await tx.logisticsAllocationRevision.create({data: {...owner, loadingId: loading.id, batchId: randomUUID(), queueTurnId: randomUUID(),
      partnerInternalRecordId: row.internalRecordId, revisionNumber: 1, snapshot: {}, integrityHash: randomUUID(), sealedAt: when, finalizedBy: actorId}});
    const line = await tx.logisticsAllocationRevisionLine.create({data: {...owner, revisionId: revision.id, quantity: '1', unit: 'm2',
      productRowId: 'row1', partnerLineageId: randomUUID(), snapshot: {}, integrityHash: randomUUID()}});
    const candidate = await tx.accountingDispatchCandidate.create({data: {allocationRevisionId: revision.id, status: 'ACCEPTED'}});
    const number = 9007199254740993n + BigInt(Math.floor(Math.random()*10000000));
    const waybill = await tx.accountingDispatchWaybill.create({data: {number, candidateId: candidate.id, snapshot: {}, issuedBy: actorId, integrityHash: randomUUID()}});
    const source: InvoiceSource = {schemaVersion: 1, loadingId: loading.id, loadingNumber: loading.loadingNumber, customerId: loading.customerId,
      customerName: 'مشتری', counterparty: 'همکار', currency: 'IRR', lines: [{key: line.id, contractNumber: row.customerContract.contractNumber,
        project: '', productRowId: line.productRowId, code: '', label: 'سنگ', length: '', width: '', details: [], quantity: '1', unit: 'm2',
        grossAmount: '800', discountAmount: '0', netAmount: '800', driverId: revision.queueTurnId}], drivers: [],
      evidence: [{revisionId: revision.id, waybillId: waybill.id, waybillHash: waybill.integrityHash, allocationHash: revision.integrityHash,
        pricing: [], financialRecordIds: [], corrections: []}], grossAmount: '800', discountAmount: '0', netAmount: '800'};
    const invoice = await tx.salesDispatchInvoice.create({data: {loadingId: loading.id, number, requestKey: randomUUID(), issuedAt: when, issuedBy: actorId,
      sourceHash: invoiceSourceHash(source), snapshot: json({...source, number: number.toString(), issuedAt: when, replacesNumber: null}), pdf: Buffer.from('fixture PDF'), pdfSha256: bytesHash(Buffer.from('fixture PDF'))}});
    await tx.partnerCustomerDispatchInvoice.create({data: {invoiceId: invoice.id, profileId: row.profileId, number: 1n, snapshot: {rows: [{label: 'RETAIL_ONLY', gross: '2300'}]},
      pdf: Buffer.from('fixture PDF'), pdfSha256: bytesHash(Buffer.from('fixture PDF'))}});
    await tx.user.update({where: {id: sellerId}, data: {departmentId: 'historical-department', workspacePermissions: {create: {workspace: 'sales', permissionLevel: 'view'}}}});
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'origin'");
    const query = {sellerId, metric, month: '1405-07'};
    await tx.sellerCommitmentRevision.create({data: {...query, revision: 1, targetToman: '100', actorId, requestId: randomUUID()}});
    const personal = {userId: sellerId, departmentId: 'historical-department', role: 'USER', canManage: false, canCompany: false};
    for (const access of [personal, {...personal, userId: actorId, role: 'ADMIN', canCompany: true, canManage: true}]) {
      const {evidence} = await readCommitmentDetails(client, access, query);
      assert.deepEqual(evidence.map(entry => [entry.reference,entry.amountToman]), [[number.toString(), '80']]);
      assert.doesNotMatch(JSON.stringify(evidence), /RETAIL_ONLY/);
    }
  });
});

test('an invoice issued during Accounting absence credits the seller frozen with its commercial prices before realization', async () => {
  await withFixture(async (tx, client) => {
    const {issue, personal, management, colleague, source} = await ordinaryFixture(tx);
    const [binding] = source.evidence;
    const allocations = await tx.logisticsAllocationRevisionLine.findMany({where: {revisionId: binding.revisionId}});
    const contractIds = allocations.map(row => row.sourceContractId!);
    await tx.salesContract.updateMany({where: {id: {in: contractIds}}, data: {realizedSellerId: null, realizedAt: null, responsibleSellerId: colleague.id}});
    const contracts = contractIds.map(id => ({id, revision: 1}));
    const content = {currency: source.currency, partner: null, contracts,
      lines: allocations.map(row => {
        const line = source.lines.find(entry => entry.key === row.id)!;
        return {allocationRevisionLineId: row.id, contractId: row.sourceContractId, contractItemId: row.sourceContractItemId, contractNumber: line.contractNumber,
          productRowId: line.productRowId, quantity: '1.000', unit: line.unit, grossAmount: line.grossAmount,
          discountAmount: line.discountAmount, netAmount: line.netAmount, description: line.label, code: line.code};
      })};
    const identity = {revisionId: binding.revisionId, modeRevision: 7, sellerId: personal.userId};
    const integrityHash = 'sha256-v2:' + canonicalApprovedPricingHash({...identity, content});
    await tx.dispatchCommercialPricing.create({data: {...identity, content, integrityHash}});
    binding.pricing = contracts.map(contract => ({contractId: contract.id, integrityHash, readinessEvidenceHash: integrityHash,
      pricingVersionId: 'commercial:' + binding.revisionId}));
    const {month} = await readCommitments(client, personal, {});
    const query = {sellerId: personal.userId, metric, month};
    await saveTarget(client, management, {...query, targetToman: '4000000000', expectedRevision: 0, requestId: randomUUID()});
    await issue(new Date().toISOString(), source);
    assert.equal((await readCommitments(client, personal, query)).commitments[0].actualToman, '3070000000');
  });
});

test('a historical realization event establishes credit while unsupported assignments stay out of the invoice total', async () => {
  await withFixture(async (tx, client) => {
    const {issue, personal, management, colleague, source} = await ordinaryFixture(tx);
    const contract = await tx.salesContract.findUniqueOrThrow({where: {contractNumber: source.lines[0].contractNumber}});
    await tx.salesContract.update({where: {id: contract.id}, data: {realizedSellerId: null, responsibleSellerId: colleague.id}});
    await tx.salesReportingEvent.create({data: {contractId: contract.id, eventType: 'REALIZED', sellerId: personal.userId,
      sourceKey: 'realized:' + contract.id, createdBy: personal.userId, effectiveAt: new Date('2025-01-01'), amount: '30000000000'}});
    const {month} = await readCommitments(client, personal, {});
    const query = {sellerId: personal.userId, metric, month};
    await saveTarget(client, management, {...query, targetToman: '4000000000', expectedRevision: 0, requestId: randomUUID()});
    await issue(new Date().toISOString(), source);
    assert.equal((await readCommitments(client, personal, query)).commitments[0].actualToman, '2000000000');
  });
});
