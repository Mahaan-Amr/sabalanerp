import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { readCommitmentDetails, readCommitments } from '../sellerCommitments/service';
import { inFixture, ordinarySales, url } from './sellerCommitmentReceiptFixture';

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
    const {evidence} = await readCommitmentDetails(db, seller, query);
    assert.deepEqual(evidence.map(row => [row.id, row.amountToman, row.reference, row.occurredAt.toISOString()]),
      [[cheque.id, '7000000000', contract.contractNumber, received.toISOString()]]);
    assert.match(evidence[0].note!, /AS-188/);
    assert.match(evidence[0].note!, /عدم پرداخت/);
    assert.equal((await readCommitments(db, seller, query)).commitments[0].actualToman, '7000000000');
    await assert.rejects(readCommitmentDetails(db, other, {...query, sellerId: seller.userId}), {status: 403});
  });
});
