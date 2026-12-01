import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Prisma } from '@prisma/client';
import type { InvoiceSource } from '../salesDispatchInvoice/source';
import { calculateStatementAdjustment } from '../statementAdjustment';
import { guardPhysicalExitIntegrityHash } from '../physicalGateExit';
import { readCommitmentDetails, readCommitments } from '../sellerCommitments/service';
import { commercialPricingFixture, json, ordinaryFixture, partnerFixture, withFixture } from './dispatchCommitmentFixture';

const metric = 'OUTBOUND_CARGO';
const lastDay = '2025-03-20T20:29:59.999Z';
const newYear = '2025-03-20T20:30:00.000Z';

async function assign(tx: Prisma.TransactionClient, actorId: string, sellerId: string, month = '1403-12') {
  const query = {sellerId, metric, month};
  await tx.sellerCommitmentRevision.create({data: {...query, actorId, requestId: randomUUID(), revision: 1, targetToman: '4000000000'}});
  return query;
}

async function guardExit(tx: Prisma.TransactionClient, actorId: string, source: InvoiceSource, invoiceId: string | null, when: string, index = 0) {
  const binding = source.evidence[index];
  const revision = await tx.logisticsAllocationRevision.findUniqueOrThrow({where: {id: binding.revisionId}, include: {queueTurn: true}});
  const turn = revision.queueTurn;
  const occurredAt = new Date(when);
  const proof = {waybillId: binding.waybillId, waybillIntegrityHash: binding.waybillHash, driverSource: turn.driverSource,
    driverId: turn.externalDriverId ?? turn.id, method: turn.driverSource === 'PERSONAL_PICKUP' ? 'PERSONAL_PICKUP_ACCOUNTING' : 'EXTERNAL_OTP_GUARD'};
  const session = await tx.dispatchConfirmationSession.create({data: {...proof, accountingActorId: actorId,
    workstationId: 'test', expiresAt: occurredAt, status: 'CONFIRMED'}});
  const auth = await tx.dispatchExitAuthorization.create({data: {...proof, sessionId: session.id, status: 'CONSUMED',
    validUntil: occurredAt, evidenceSnapshot: {}, integrityHash: randomUUID()}});
  const snapshot = {schemaVersion: 1, ...(invoiceId ? {salesInvoiceId: invoiceId} : {}), authorizationId: auth.id,
    authorizationIntegrityHash: auth.integrityHash, ...proof, allocationRevisionId: revision.id, allocationIntegrityHash: binding.allocationHash,
    queueTurnId: turn.id, occurredAt: when, recordedBy: actorId};
  return tx.guardPhysicalExit.create({data: {authorizationId: auth.id, waybillId: binding.waybillId, queueTurnId: turn.id,
    allocationRevisionId: revision.id, occurredAt, recordedAt: occurredAt, recordedBy: actorId, snapshot: json(snapshot),
    integrityHash: guardPhysicalExitIntegrityHash(snapshot)}});
}

test('an issued loading contributes only after Guard exit and each seller sees their own share on the vehicle', async () => {
  await withFixture(async (tx, client) => {
    const {management, personal, colleague, source, issue} = await ordinaryFixture(tx);
    const query = await assign(tx, management.userId, personal.userId);
    const otherQuery = await assign(tx, management.userId, colleague.id);
    const invoice = await issue('2025-03-18T10:00:00Z', source);
    assert.deepEqual((await readCommitmentDetails(client, personal, query)).evidence, []);
    const exit = await guardExit(tx, management.userId, source, invoice.id, lastDay);
    for (const access of [personal, management]) {
      assert.equal((await readCommitments(client, access, query)).commitments[0].actualToman, '2000000000');
      const detail = await readCommitmentDetails(client, access, query);
      assert.deepEqual(detail.evidence.map(row => [row.occurredAt.toISOString(),row.amountToman]), [[lastDay,'2000000000']]);
      assert.ok(detail.evidence[0].id.includes(exit.id));
      assert.ok(detail.evidence[0].note?.includes(invoice.number.toString()));
      assert.doesNotMatch(JSON.stringify(detail), new RegExp(source.lines[1].contractNumber));
    }
    assert.equal((await readCommitments(client, management, otherQuery)).commitments[0].actualToman, '1000000000');
    await assert.rejects(readCommitmentDetails(client, personal, otherQuery), {status: 403});
  });
});

test('two vehicles on one invoice credit their departure months including a later registered paper exit', async () => {
  await withFixture(async (tx, client) => {
    const {management, personal, source, issue, vehicleLoad, number} = await ordinaryFixture(tx);
    const original = await assign(tx, management.userId, personal.userId);
    const following = await assign(tx, management.userId, personal.userId, '1404-01');
    const second = await vehicleLoad([[personal.userId, '17500000000']], number + 1n);
    source.evidence.push(second.binding);
    source.lines.push(...second.lines);
    source.grossAmount = source.netAmount = '48200000000';
    const invoice = await issue('2025-03-16T00:00:00Z', source);
    await guardExit(tx, management.userId, source, invoice.id, newYear, 1);
    const occurred = new Date(lastDay), recorded = new Date('2025-03-21T11:00:00Z');
    const outage = await tx.dispatchOutage.create({data: {scope: 'DISPATCH', reason: 'قطعی', verification: {}, status: 'ENDED',
      actualStartedAt: new Date('2025-03-20'), verifiedAt: occurred, verifiedBy: management.userId,
      endedAt: recorded, actualEndedAt: recorded, endedBy: management.userId}});
    const [binding] = source.evidence, queueTurnId = source.lines[0].driverId;
    const manual = await tx.manualOutageExit.create({data: {paperNumber: randomUUID(), outageId: outage.id, waybillId: binding.waybillId,
      queueTurnId, allocationRevisionId: binding.revisionId, actualOccurredAt: occurred, status: 'APPROVED', paperEvidence: {},
      accountingApprovedBy: management.userId, guardApprovedBy: personal.userId, accountingApprovedAt: recorded, guardApprovedAt: recorded}});
    assert.deepEqual((await readCommitmentDetails(client, personal, original)).evidence, []);
    const snapshot = {schemaVersion: 1, method: 'MANUAL_OUTAGE_EXIT', outageId: outage.id, paperNumber: manual.paperNumber,
      waybillId: binding.waybillId, waybillIntegrityHash: binding.waybillHash, allocationRevisionId: binding.revisionId,
      allocationIntegrityHash: binding.allocationHash, queueTurnId, actualOccurredAt: lastDay, recordedAt: recorded.toISOString(),
      accountingApprovedBy: management.userId, guardApprovedBy: personal.userId, biometricSuccess: false, otpSuccess: false, paperEvidence: {}};
    await tx.manualOutageExit.update({where: {id: manual.id}, data: {status: 'REGISTERED', snapshot,
      integrityHash: guardPhysicalExitIntegrityHash(snapshot), recordedAt: recorded, recordedBy: management.userId}});
    const before = await readCommitmentDetails(client, personal, original), after = await readCommitmentDetails(client, personal, following);
    assert.deepEqual(before.evidence.map(row => [row.occurredAt.toISOString(),row.amountToman]), [[lastDay,'2000000000']]);
    assert.ok(before.evidence[0].note?.includes(manual.paperNumber));
    assert.deepEqual(after.evidence.map(row => [row.occurredAt.toISOString(),row.amountToman]), [[newYear,'1750000000']]);
  });
});

test('a later reissue leaves the movement on the original invoice and its posted correction adjusts only the matching share', async () => {
  await withFixture(async (tx, client) => {
    const {management, personal, colleague, source, issue, number} = await ordinaryFixture(tx);
    const query = await assign(tx, management.userId, personal.userId);
    const other = await assign(tx, management.userId, colleague.id);
    const first = await issue('2025-03-16T00:00:00Z', source);
    await guardExit(tx, management.userId, source, first.id, lastDay);
    await tx.salesDispatchInvoice.update({where: {id: first.id}, data: {voidedAt: new Date(newYear), voidedBy: management.userId, voidReason: 'اصلاح اداری'}});
    await issue(newYear, {...source, lines: source.lines.map(line => ({...line, netAmount: '100'}))}, number + 1n, first.id);
    assert.equal((await readCommitments(client, personal, query)).commitments[0].actualToman, '2000000000');
    const line = await tx.logisticsAllocationRevisionLine.findUniqueOrThrow({where: {id: source.lines[0].key}});
    const contractId = line.sourceContractId!, contractItemId = line.sourceContractItemId!;
    const correctionId = randomUUID(), correctionLineId = randomUUID(), reason = 'اصلاح مقدار بار';
    const adjustmentId = randomUUID(), correctionIntegrityHash = guardPhysicalExitIntegrityHash(correctionId), waybillId = source.evidence[0].waybillId;
    const sourceLine = {correctionLineId, contractId, contractItemId, productRowId: line.productRowId, label: 'سنگ', unit: line.unit, quantity: '-0.25'};
    await tx.dispatchCorrection.create({data: {id: correctionId, waybillId, reason, effectiveAt: new Date(newYear),
      createdBy: management.userId, lines: {create: {id: correctionLineId, contractId, contractItemId,
        productRowId: line.productRowId, unit: line.unit, quantity: '-0.25'}}}});
    const posted = new Date('2025-03-22T00:00:00Z');
    await tx.dispatchCorrection.update({where: {id: correctionId}, data: {status: 'POSTED', integrityHash: correctionIntegrityHash,
      postedBy: management.userId, postedAt: posted}});
    const pricingVersionId = randomUUID(), pricingRowId = randomUUID();
    const adjusted = calculateStatementAdjustment({adjustmentId, correctionId, waybillId, sequence: 1, reason,
      correctionIntegrityHash, originalStatementDocumentId: first.id, originalStatementSha256: first.pdfSha256,
      originalStatementSourceIntegrityHash: first.sourceHash, issuedAt: posted.toISOString(), issuedBy: management.userId, currency: 'RIAL',
      versions: [{id: pricingVersionId, contractId, versionNumber: 1, sourceFinancialRecordId: randomUUID(), approvedAt: first.issuedAt.toISOString(),
        approvedBy: management.userId, schemaVersion: 1, currency: 'RIAL', grossAmount: '20000000000', discountAmount: '0',
        netAmount: '20000000000', integrityHash: randomUUID(), readinessEvidenceHash: randomUUID(), rows: [{id: pricingRowId, contractItemId,
          productRowId: line.productRowId, ordinal: 0, contractedQuantity: '1.000', unit: line.unit, canonicalAllInTotal: '20000000000',
          discountEligible: true, componentEvidence: {discountBasis: '20000000000'}, integrityHash: randomUUID()}]}],
      priorEvents: [{pricingRowId, pricingVersionId, quantity: '1.000', grossAmount: '20000000000', discountAmount: '0', ledgerSequence: 1, integrityVerified: true}],
      lines: [sourceLine], renderContext: {waybillNumber: number.toString(), customerName: 'مشتری', projectOrDestination: 'پروژه',
        vehiclePlate: 'آزمون', templateVersion: 'statement-adjustment-v1'}});
    await tx.salesInvoiceCorrection.create({data: {id: adjustmentId, correctionId, snapshot: json(adjusted.snapshot),
      integrityHash: adjusted.integrityHash, recordedBy: management.userId}});
    for (const access of [personal, management]) {
      const total = (await readCommitments(client, access, query)).commitments[0];
      assert.equal(total.actualToman, '1500000000');
      const detail = await readCommitmentDetails(client, access, query);
      assert.ok(detail.evidence.some(row => row.note?.includes(correctionId) && row.note.includes(reason)));
      assert.ok(detail.evidence.every(row => row.occurredAt.toISOString() === lastDay));
    }
    assert.equal((await readCommitments(client, management, other)).commitments[0].actualToman, '1000000000');
  });
});

test('personal car pickup starts at Guard departure without a driver or plate', async () => {
  await withFixture(async (tx, client) => {
    const {management, personal, source, issue} = await ordinaryFixture(tx, 'PERSONAL_PICKUP');
    const query = await assign(tx, management.userId, personal.userId);
    const invoice = await issue('2025-03-19T10:00:00Z', source);
    assert.deepEqual((await readCommitmentDetails(client, personal, query)).evidence, []);
    await guardExit(tx, management.userId, source, invoice.id, lastDay);
    const [exit] = (await readCommitmentDetails(client, personal, query)).evidence;
    assert.equal(exit.amountToman, '2000000000');
    assert.match(exit.note!, /سواری شخصی/);
  });
});

test('Partner cargo credits Sabalan wholesale at Guard departure with the authorized case reference', async () => {
  await withFixture(async (tx, client) => {
    const {actorId, sellerId, source, invoice, caseNumber} = await partnerFixture(tx, client);
    const query = await assign(tx, actorId, sellerId, '1405-07');
    const personal = {userId: sellerId, role: 'USER', departmentId: 'historical-department', canCompany: false, canManage: false};
    await guardExit(tx, actorId, source, invoice.id, '2026-10-02T10:00:00.000Z');
    for (const access of [personal, {...personal, userId: actorId, role: 'ADMIN', canCompany: true, canManage: true}]) {
      const {evidence} = await readCommitmentDetails(client, access, query);
      assert.deepEqual(evidence.map(row => row.amountToman), ['80']);
      if (access.userId === sellerId) {
        assert.equal(evidence[0].reference, caseNumber);
        assert.ok(!JSON.stringify(evidence).includes(invoice.number.toString()));
      } else assert.match(evidence[0].note!, /پرونده همکار/);
      assert.doesNotMatch(JSON.stringify(evidence), /RETAIL_ONLY/);
    }
  });
});

test('an unnumbered historical Guard exit uses verified allocation prices and the recorded seller', async () => {
  await withFixture(async (tx, client) => {
    const {personal, management, colleague, source, issue} = await ordinaryFixture(tx);
    const query = await assign(tx, management.userId, personal.userId);
    await commercialPricingFixture(tx, source, personal.userId, colleague.id);
    await guardExit(tx, management.userId, source, null, lastDay);
    await issue(newYear, {...source, lines: source.lines.map(line => ({...line, netAmount: '100'}))});
    const {evidence} = await readCommitmentDetails(client, personal, query);
    assert.deepEqual(evidence.map(row => row.amountToman).sort(), ['1000000000','2000000000','70000000']);
    assert.ok(evidence.every(row => row.note?.includes('تخصیص') && !row.note.includes('فاکتور')));
  });
});
