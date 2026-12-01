import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { readCommitmentDetails, readCommitments } from '../sellerCommitments/service';
import { chequeOutcome, inFixture, mixedReceipt, ordinarySales, partnerReceiptFixture, url } from './sellerCommitmentReceiptFixture';

const query = {month: '1405-07', metric: 'CHEQUES_RECEIVED'};
const received = new Date('2026-10-22T20:29:59.999Z');
const nextMonth = new Date('2026-10-22T20:30:00Z');

test('an actual registered cheque belongs to its Tehran handover month through later bank processing', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const {contracts: [contract], sellers: [seller, other]} = await ordinarySales(tx, query, received);
    const base = {contractId: contract.id, method: 'CHECK' as const, amount: '70000000000', currency: 'IRR',
      checkDueDate: new Date('2026-11-18'), createdBy: other.userId};
    const cheque = await tx.accountingPaymentStatus.create({data: {...base, checkNumber: 'AS-188',
      occurredAt: nextMonth, handoverDate: received, status: 'RECEIVED', checkStatus: 'RECEIVED'}});
    await tx.accountingAuditLog.create({data: {action: 'REGISTER_RECEIPT', actorId: other.userId, contractId: contract.id,
      entityType: 'AccountingPaymentStatus', entityId: cheque.id, afterState: JSON.parse(JSON.stringify(cheque))}});
    await tx.accountingPaymentStatus.update({where: {id: cheque.id}, data: {occurredAt: nextMonth, checkStatus: 'BOUNCED'}});
    await tx.accountingPaymentStatus.create({data: {...base, checkNumber: 'promise', occurredAt: received, status: 'EXPECTED'}});
    await tx.salesContract.update({where: {id: contract.id}, data: {realizedSellerId: null, createdBy: other.userId, responsibleSellerId: other.userId}});
    const realization = {contractId: contract.id, eventType: 'REALIZED', sellerId: seller.userId,
      createdBy: seller.userId, effectiveAt: received, amount: '1000'} as const;
    await tx.salesReportingEvent.create({data: {...realization, sourceKey: 'unverified:' + contract.id}});
    assert.equal((await readCommitments(db, seller, query)).commitments[0].actualToman, '0');
    await tx.salesReportingEvent.create({data: {...realization, sourceKey: 'realized:' + contract.id}});
    const {evidence} = await readCommitmentDetails(db, seller, query);
    assert.deepEqual(evidence.map(row => [row.id, row.amountToman, row.reference, row.occurredAt.toISOString()]),
      [[cheque.id, '7000000000', contract.contractNumber, received.toISOString()]]);
    assert.match(evidence[0].note!, /AS-188/);
    assert.match(evidence[0].note!, /عدم پرداخت/);
    assert.equal((await readCommitments(db, seller, query)).commitments[0].actualToman, '7000000000');
    await assert.rejects(readCommitmentDetails(db, other, {...query, sellerId: seller.userId}), {status: 403});
  });
});

test('only the cheque component of a mixed receipt credits its realized seller', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const {seller, contract, check} = await mixedReceipt(db, tx, query, received);
    const {evidence} = await readCommitmentDetails(db, seller, query);
    assert.deepEqual(evidence.map(row => [row.amountToman, row.reference, row.occurredAt.toISOString()]),
      [['7000000000', contract.contractNumber, received.toISOString()]]);
    assert.ok(evidence[0].note?.includes(check.serialNumber));
  });
});

test('a later partial bank nonpayment preserves the handed-over share while the cheque is deposited', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const fixture = await mixedReceipt(db, tx, query, received);
    const {check, seller, f} = fixture;
    await tx.accountingCheckInstrumentEvent.create({data: {checkInstrumentId: check.id, sequence: 2, eventType: 'DEPOSITED',
      occurredAt: nextMonth, actorId: f.actor.id, evidence: {reference: 'bank deposit'}, evidenceHash: randomUUID()}});
    await chequeOutcome(tx, fixture, false, nextMonth);
    const details = await readCommitmentDetails(db, seller, query);
    assert.deepEqual(details.evidence.map(row => row.amountToman), ['7000000000']);
    assert.match(details.evidence[0].note!, /عدم پرداخت/);
    assert.equal((await readCommitments(db, seller, query)).commitments[0].actualToman, '7000000000');
  });
});

test('cancellation after month close removes the receipt and retains dated cancellation evidence on the original contract', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const fixture = await mixedReceipt(db, tx, query, received);
    await chequeOutcome(tx, fixture, true, nextMonth);
    const details = await readCommitmentDetails(db, fixture.seller, query);
    assert.deepEqual(details.evidence.map(row => [row.amountToman, row.reference, row.occurredAt.toISOString()]),
      [['0', fixture.contract.contractNumber, received.toISOString()]]);
    assert.match(details.evidence[0].note!, /CANCEL-229/);
    assert.match(details.evidence[0].note!, /ثبت تکراری چک مشتری/);
    assert.match(details.evidence[0].note!, /۱۴۰۵/);
    assert.equal((await readCommitments(db, fixture.seller, query)).commitments[0].actualToman, '0');
  });
});

test('only the authorized realized seller receives Sabalan-side Partner cheque handovers', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const {row, actorId, id, invoice, prepared} = await partnerReceiptFixture(db, tx, received);
    const payment = await tx.accountingPaymentStatus.create({data: {receivableId: id, method: 'CHECK', checkNumber: 'partner-572', checkStatus: 'RECEIVED', amount: '300',
      currency: invoice.currency, occurredAt: received, status: 'RECEIVED', createdBy: actorId, metadata: {owner: prepared.owner,
        collectionMovements: []}}});
    await tx.accountingAuditLog.create({data: {action: 'REGISTER_RECEIPT', actorId, entityType: 'AccountingPaymentStatus',
      entityId: payment.id, afterState: JSON.parse(JSON.stringify(payment))}});
    await tx.accountingPaymentStatus.update({where: {id: payment.id}, data: {checkStatus: 'DEPOSITED', occurredAt: nextMonth}});
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'origin'");
    await tx.sellerCommitmentRevision.create({data: {...query, sellerId: actorId, actorId, revision: 1, requestId: randomUUID(), targetToman: 200}});
    const admin = {userId: actorId, role: 'ADMIN', canCompany: true, canManage: true};
    const detail = await readCommitmentDetails(db, admin, {...query, sellerId: actorId});
    assert.deepEqual(detail.evidence.map(item => [item.id, item.reference, item.amountToman]), [[payment.id, row.internalRecord.recordNumber, '30']]);
  });
});

test('a scheduled cheque begins to count when Accounting records its physical handover', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const {contracts: [contract], sellers: [seller]} = await ordinarySales(tx, query, received);
    const scheduled = await tx.accountingPaymentStatus.create({data: {contractId: contract.id, method: 'CHECK',
      checkStatus: 'PENDING_HANDOVER', status: 'EXPECTED', checkNumber: 'SCH-1', amount: '3480', currency: 'IRR',
      checkDueDate: nextMonth, occurredAt: new Date('2026-09-10'), createdBy: seller.userId}});
    const total = async () => (await readCommitments(db, seller, query)).commitments[0].actualToman;
    assert.equal(await total(), '0');
    const handed = await tx.accountingPaymentStatus.update({where: {id: scheduled.id}, data: {checkStatus: 'RECEIVED', occurredAt: received}});
    await tx.accountingAuditLog.create({data: {action: 'UPDATE_CHECK_STATUS', actorId: seller.userId, contractId: contract.id,
      entityType: 'AccountingPaymentStatus', entityId: handed.id, beforeState: JSON.parse(JSON.stringify(scheduled)),
      afterState: JSON.parse(JSON.stringify(handed))}});
    assert.equal(await total(), '348');
  });
});
