import { canonicalApprovedPricingHash } from '../approvedPricing/domain';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { bytesHash, invoiceSourceHash, type InvoiceLine, type InvoiceSource } from '../salesDispatchInvoice/source';
import { seedHistoricalAccountingRead } from './partnerAccountingHistoricalReadSeed';
import { buildCaseCommitmentEvent } from '../partnerSales/cases/events';

const url = new URL(process.env.LOCAL_QA_DATABASE_URL || process.env.DATABASE_URL || '');
assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname) && url.port === '55432' && /^\/(sabalanerp|sab520_qa_\d+)$/.test(url.pathname));
export const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value));
export async function withFixture(work: (tx: Prisma.TransactionClient, client: PrismaClient) => Promise<void>) {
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

async function truck(tx: Prisma.TransactionClient, actorId: string, loadingId: string) {
  const driver = await tx.externalDriver.create({data: {firstName: 'راننده', lastName: 'آزمون', nationalCode: String(Math.floor(Math.random()*1e10)).padStart(10,'0'),
    phone: '09120000000', statusRecordedBy: actorId, createdBy: actorId}});
  const vehicle = await tx.externalVehicle.create({data: {vehicleType: 'آزمون', statusRecordedBy: actorId, createdBy: actorId}});
  return tx.guardDriverQueueTurn.create({data: {driverSource: 'EXTERNAL', externalDriverId: driver.id, externalVehicleId: vehicle.id,
    admittedBy: actorId, status: 'LOADING_FINALIZED', admissionSnapshot: {}, integrityHash: randomUUID(), loadingId: loadingId}});
}

export async function ordinaryFixture(tx: Prisma.TransactionClient, transport: 'EXTERNAL' | 'PERSONAL_PICKUP' = 'EXTERNAL') {
  const department = await tx.department.create({data: {name: randomUUID(), namePersian: 'آزمون'}});
  async function user(role: 'USER' | 'ADMIN') {
    const id = randomUUID();
    return tx.user.create({data: {id, username: id, email: id + '@example.invalid', firstName: 'فروشنده', lastName: 'آزمون',
      role, password: 'unused', departmentId: department.id, workspacePermissions: {create: [
        {workspace: 'sales', permissionLevel: 'view'}, {workspace: 'accounting', permissionLevel: 'view'}]},
      featurePermissions: {create: {workspace: 'accounting', feature: 'accounting_dispatch_candidates_view', permissionLevel: 'view'}}}});
  }
  const manager = await user('ADMIN'), seller = await user('USER'), colleague = await user('USER');
  const customer = await tx.crmCustomer.create({data: {firstName: 'مشتری', lastName: 'آزمون'}});
  const project = await tx.projectAddress.create({data: {customerId: customer.id, projectName: 'پروژه', address: 'نشانی'}});
  const loading = await tx.logisticsLoading.create({data: {loadingNumber: randomUUID(), customerId: customer.id,
    projectId: project.id, status: 'FINALIZED', createdBy: manager.id}});
  const batch = await tx.logisticsAllocationBatch.create({data: {loadingId: loading.id, idempotencyKey: randomUUID(), finalizedBy: manager.id}});
  const number = 9007199254740993n + BigInt(Math.floor(Math.random()*10000000));
  async function vehicleLoad(shares: ReadonlyArray<readonly [string | null, string]>, waybillNumber: bigint) {
    const turn = transport === 'PERSONAL_PICKUP' ? await tx.guardDriverQueueTurn.create({data: {driverSource: transport, loadingId: loading.id,
      admittedBy: manager.id, status: 'LOADING_FINALIZED', admissionSnapshot: {kind: 'PERSONAL_PICKUP_SELECTION'}, integrityHash: randomUUID()}})
      : await truck(tx, manager.id, loading.id);
    const revision = await tx.logisticsAllocationRevision.create({data: {batchId: batch.id, loadingId: loading.id, queueTurnId: turn.id,
      revisionNumber: 1, snapshot: {}, integrityHash: randomUUID(), finalizedBy: manager.id}});
    const lines: InvoiceLine[] = [];
    for (const [credit, net] of shares) {
      const contract = await tx.salesContract.create({data: {contractNumber: randomUUID(), title: 'fixture', titlePersian: 'آزمون', content: '',
        customerId: customer.id, departmentId: department.id, createdBy: seller.id, responsibleSellerId: credit ?? seller.id,
        realizedSellerId: credit, realizedAt: credit ? new Date('2025-01-01') : null, isInactive: credit === seller.id}});
      const allocation = await tx.logisticsAllocationRevisionLine.create({data: {revisionId: revision.id, sourceContractId: contract.id,
        sourceContractItemId: randomUUID(), productId: randomUUID(), productRowId: 'shared-row-id', unit: 'm2', quantity: '1', snapshot: {}, integrityHash: randomUUID()}});
      lines.push({key: allocation.id, contractNumber: contract.contractNumber, project: '', productRowId: allocation.productRowId, code: '', label: 'سنگ',
        length: '', width: '', details: [], quantity: '1', unit: 'm2', grossAmount: net, discountAmount: '0', netAmount: net, driverId: turn.id});
    }
    const candidate = await tx.accountingDispatchCandidate.create({data: {allocationRevisionId: revision.id, status: 'ACCEPTED'}});
    const waybill = await tx.accountingDispatchWaybill.create({data: {number: waybillNumber, candidateId: candidate.id, snapshot: {}, issuedBy: manager.id, integrityHash: randomUUID()}});
    return {lines, binding: {revisionId: revision.id, waybillId: waybill.id, waybillHash: waybill.integrityHash,
      allocationHash: revision.integrityHash, pricing: [], financialRecordIds: [], corrections: []}};
  }
  const first = await vehicleLoad([[seller.id,'20000000000'], [colleague.id, '10000000000'], [null, '700000000']], number);
  const source: InvoiceSource = {schemaVersion: 1, loadingId: loading.id, loadingNumber: loading.loadingNumber, customerId: customer.id,
    customerName: 'مشتری', counterparty: 'مشتری', drivers: [], lines: first.lines, currency: 'RIAL',
    evidence: [first.binding], grossAmount: '30700000000', discountAmount: '0', netAmount: '30700000000'};
  const issue = async (when: string, value: InvoiceSource, documentNumber = number, replacesId?: string) => {
    const pdf = Buffer.from('historical document');
    return tx.salesDispatchInvoice.create({data: {loadingId: loading.id, number: documentNumber, issuedBy: manager.id, requestKey: randomUUID(),
      issuedAt: new Date(when), sourceHash: invoiceSourceHash(value), pdf, pdfSha256: bytesHash(pdf), replacesId,
      snapshot: json({...value, number: documentNumber.toString(), issuedAt: when, replacesNumber: replacesId ? number.toString() : null, pdfLayoutVersion: 4})}});
  };
  const personal = {userId: seller.id, role: seller.role, departmentId: department.id, canManage: false, canCompany: false};
  const management = {...personal, userId: manager.id, role: manager.role, canManage: true};
  return {issue, vehicleLoad, personal, management, colleague, source, number, loading};
}

export async function partnerFixture(tx: Prisma.TransactionClient, client: PrismaClient) {
  const {fixture: {row}, actorId} = await seedHistoricalAccountingRead(client);
  const sellerId = 'historical-partner', when = new Date('2026-10-01T10:00:00Z');
  await tx.workspacePermission.create({data: {userId: actorId, workspace: 'accounting', permissionLevel: 'view'}});
  const event = buildCaseCommitmentEvent({owner: {caseId: row.id, revision: 1, integrityHash: row.integrityHash},
    recordedAt: when.toISOString(), effectiveDate: '2026-10-01', actorId, eventId: 'historical-commit-event', commandId: randomUUID(),
    correlationId: randomUUID(), trigger: 'SIGNED', internalRecordId: row.internalRecordId,
    salesCreditOwnerId: sellerId, sabalanNetAmount: {currency: 'IRR', amount: '1600'}});
  await tx.partnerCaseEvent.create({data: {id: event.eventId, type: event.type, caseId: row.id, caseRevision: 1, integrityHash: row.integrityHash,
    sequence: 1, commandId: event.commandId, correlationId: event.correlationId, actorId, recordedAt: when, effectiveDate: when, evidence: {publicEvent: event}}});
  const owner = {sourceKind: 'PARTNER_CASE' as const, partnerCaseId: row.id, partnerCaseRevision: 1, partnerIntegrityHash: row.integrityHash, partnerDeliveryId: 'fixture-delivery'};
  const loading = await tx.logisticsLoading.create({data: {...owner, customerId: 'historical-customer', loadingNumber: randomUUID(), status: 'FINALIZED',
    partnerSourceSnapshot: {}, partnerSourceHash: randomUUID(), createdBy: actorId}});
  const turn = await truck(tx, actorId, loading.id);
  const revision = await tx.logisticsAllocationRevision.create({data: {...owner, loadingId: loading.id, batchId: randomUUID(), queueTurnId: turn.id,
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
  return {actorId, sellerId, number, source, invoice, when, caseNumber: row.caseNumber};
}

export async function commercialPricingFixture(tx: Prisma.TransactionClient, source: InvoiceSource, sellerId: string, reassignedTo: string) {
  const [binding] = source.evidence;
  const allocations = await tx.logisticsAllocationRevisionLine.findMany({where: {revisionId: binding.revisionId}});
  const contractIds = allocations.map(row => row.sourceContractId!);
  await tx.salesContract.updateMany({where: {id: {in: contractIds}}, data: {realizedSellerId: null, realizedAt: null, responsibleSellerId: reassignedTo}});
  const contracts = contractIds.map(id => ({id, revision: 1}));
  const content = {currency: source.currency, partner: null, contracts,
    lines: allocations.map(row => {
      const line = source.lines.find(entry => entry.key === row.id)!;
      return {allocationRevisionLineId: row.id, contractId: row.sourceContractId, contractItemId: row.sourceContractItemId, contractNumber: line.contractNumber,
        productRowId: line.productRowId, quantity: '1.000', unit: line.unit, grossAmount: line.grossAmount,
        discountAmount: line.discountAmount, netAmount: line.netAmount, description: line.label, code: line.code};
    })};
  const identity = {revisionId: binding.revisionId, modeRevision: 7, sellerId: sellerId};
  const integrityHash = 'sha256-v2:' + canonicalApprovedPricingHash({...identity, content});
  await tx.dispatchCommercialPricing.create({data: {...identity, content, integrityHash}});
  binding.pricing = contracts.map(contract => ({contractId: contract.id, integrityHash, readinessEvidenceHash: integrityHash,
    pricingVersionId: 'commercial:' + binding.revisionId}));
}
