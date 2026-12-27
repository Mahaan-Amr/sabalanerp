import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { readCommitmentDetails, readCommitments } from '../sellerCommitments/service';
import { customerFinanceData } from './customerFinanceFixture';
import { recordCustomerAccountOperation } from '../accountingCustomerWorkspace';
import { allocateCustomerReceiptPrisma, createReceivableCheckPrisma, confirmBankMatchPrisma, importBankStatementLinePrisma,
  proposeBankMatchesPrisma, recordCustomerReceiptPrisma, reverseCustomerAllocationPrisma } from '../accountingCustomerTreasuryPrisma';

import { inFixture, mixedReceipt, ordinarySales, partnerReceiptFixture, url } from './sellerCommitmentReceiptFixture';
const query = {month: '1405-07', metric: 'CASH_RECEIPTS'};
const received = new Date('2026-10-01T10:00:00Z');

test('the realized seller receives registered POS and bank payments in their original currency and month', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const {contracts: [contract], sellers: [seller, other]} = await ordinarySales(tx, query, received);
    const payment = async (method: 'CARD'|'BANK_TRANSFER'|'CASH'|'CHECK', currency: string, amount: string, registered = true) => {
      const row = await tx.accountingPaymentStatus.create({data: {contractId: contract.id, method, currency, amount,
        occurredAt: received, status: registered ? 'RECEIVED' : 'EXPECTED', createdBy: other.userId,
        metadata: {collectionMovements: [{kind: 'RECEIVED', effectiveAt: received.toISOString(), amount}]}}});
      if (registered) await tx.accountingAuditLog.create({data: {action: 'REGISTER_RECEIPT', actorId: other.userId,
        contractId: contract.id, entityType: 'AccountingPaymentStatus', entityId: row.id, afterState: JSON.parse(JSON.stringify(row))}});
      return row;
    };
    const pos = await payment('CARD', 'ریال', '1001');
    const bank = await payment('BANK_TRANSFER', 'TOMAN', '300');
    await payment('BANK_TRANSFER', 'IRR', '9000', false);
    await payment('CHECK', 'IRT', '700');
    await payment('CASH', 'IRT', '500');
    await tx.salesContract.update({where: {id: contract.id}, data: {realizedSellerId: null, createdBy: other.userId, responsibleSellerId: other.userId}});
    const realization = {contractId: contract.id, eventType: 'REALIZED', sellerId: seller.userId,
      createdBy: seller.userId, effectiveAt: received, amount: '1000'} as const;
    await tx.salesReportingEvent.create({data: {...realization, sourceKey: 'unverified:' + contract.id}});
    assert.equal((await readCommitments(db, seller, query)).commitments[0].actualToman, '0');
    await tx.salesReportingEvent.create({data: {...realization, sourceKey: 'realized:' + contract.id}});
    const {evidence} = await readCommitmentDetails(db, seller, query);
    assert.deepEqual(evidence.map(row => [row.id, row.amountToman, row.occurredAt.toISOString()]).sort(),
      [[pos.id,'100.1',received.toISOString()], [bank.id,'300',received.toISOString()]].sort());
    assert.equal((await readCommitments(db, seller, query)).commitments[0].actualToman, '400.1');
    await tx.workspacePermission.deleteMany({where: {userId: seller.userId, workspace: 'accounting'}});
    await tx.featurePermission.create({data: {userId: seller.userId, workspace: 'sales', feature: 'sales_contracts_view', permissionLevel: 'none'}});
    const restricted = await readCommitmentDetails(db, seller, query);
    assert.deepEqual(restricted.evidence.map(row => row.amountToman).sort(), ['100.1','300']);
    for (const value of [pos.id, bank.id, contract.id, contract.contractNumber]) assert.ok(!JSON.stringify(restricted).includes(value));
    assert.equal((await readCommitments(db, other, query)).commitments[0].actualToman, '0');
    await assert.rejects(readCommitmentDetails(db, other, {...query, sellerId: seller.userId}), {status: 403});
  });
});


test('a late bank allocation updates the original locked month and only exposes the credited seller share', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const {contracts, sellers, customer} = await ordinarySales(tx, query, received);
    const f = await customerFinanceData(db);
    const customerKey = 'customer:' + customer.id;
    const items: Array<{id: string; profileId: string}> = [];
    for (const contract of contracts) {
      const debit = await recordCustomerAccountOperation(db, customerKey, {...f.common, kind: 'DEBIT',
        amountRials: 100000000000n, idempotencyKey: randomUUID()});
      items.push(await tx.accountingCustomerOpenItem.findFirstOrThrow({where: {ledgerVoucherId: debit.voucherId!}}));
    }
    const opening = await tx.accountingCustomerOpeningReview.create({data: {profileId: items[0].profileId, basisAt: received,
      totalRials: '200000000000', transferRials: '0', snapshotHash: randomUUID(), idempotencyKey: randomUUID(),
      commandHash: randomUUID(), createdBy: f.actor.id, evidence: {itemLinks: items.map((item, index) => ({itemId: item.id, lineKey: contracts[index].id}))}}});
    for (const contract of contracts) await tx.accountingCustomerOpeningAttribution.create({data: {openingReviewId: opening.id,
      lineKey: contract.id, sequence: 1, contractId: contract.id, reason: 'تطبیق قرارداد', reference: contract.contractNumber,
      idempotencyKey: randomUUID(), commandHash: randomUUID(), createdBy: f.actor.id}});
    // The historical deposit was subsequently linked to the immutable direct Accounting registration.
    const payment = await tx.accountingPaymentStatus.create({data: {contractId: contracts[0].id, method: 'BANK_TRANSFER',
      currency: 'IRR', amount: '100000000000', status: 'RECEIVED', occurredAt: received, createdBy: f.actor.id}});
    const posted = await recordCustomerReceiptPrisma(tx, {profileId: opening.profileId, bookId: f.book.id, fiscalYearId: f.year.id,
      periodId: f.common.periodId, amountRials: 100000000000n, occurredAt: received, financialAccountId: f.financial.id,
      bankAccountLedgerId: f.bank.id, customerAdvanceLedgerId: f.advance.id, source: {type: 'CUSTOMER_PAYMENT_STATUS', id: payment.id,
        version: 1, payload: JSON.parse(JSON.stringify(payment))}, actor: f.actor, idempotencyKey: randomUUID(), correlationId: randomUUID()});
    const allocation = {treasuryTransactionId: posted.id, bookId: f.book.id, fiscalYearId: f.year.id, periodId: f.common.periodId,
      customerAdvanceLedgerId: f.advance.id, receivableLedgerId: f.receivable.id, actor: f.actor, documentDate: received,
      idempotencyKey: randomUUID(), correlationId: randomUUID(), allocations: [
        {openItemId: items[0].id, amountRials: 60000000000n}, {openItemId: items[1].id, amountRials: 30000000000n}]};
    await allocateCustomerReceiptPrisma(tx, allocation);
    const total = async (index: number) => (await readCommitments(db, sellers[index], query)).commitments[0].actualToman;
    assert.equal(await total(0), '0');
    const line = await importBankStatementLinePrisma(db, {financialAccountId: f.financial.id, adapterType: 'MANUAL', mappingVersion: 1,
      sourceIdentity: randomUUID(), bookedAt: received, amountRials: 100000000000n, direction: 'INBOUND', description: 'مدرک بانک', evidence: {reference: 'bank-archive'}});
    const [match] = await proposeBankMatchesPrisma(db, line.id);
    await confirmBankMatchPrisma(db, {matchId: match.id, actor: f.actor, reason: 'تأیید واریز بانکی'});
    await allocateCustomerReceiptPrisma(tx, allocation);
    assert.deepEqual(await Promise.all([total(0), total(1)]), ['6000000000','3000000000']);
    const late = await allocateCustomerReceiptPrisma(tx, {...allocation, idempotencyKey: randomUUID(), documentDate: new Date('2026-11-02'),
      allocations: [{openItemId: items[1].id, amountRials: 10000000000n}]});
    assert.equal(await total(1), '4000000000');
    const details = await readCommitmentDetails(db, sellers[1], query);
    assert.deepEqual(details.evidence.map(row => [row.amountToman, row.occurredAt.toISOString()]), [['4000000000', received.toISOString()]]);
    assert.ok(!JSON.stringify(details).includes(contracts[0].contractNumber));
    assert.deepEqual(details.history.map(row => row.targetToman), ['10000000000']);
    await reverseCustomerAllocationPrisma(tx, {...allocation, actor: { ...f.actor, profile: 'ACCOUNTING_MANAGER' as const }, allocationId: late.id, documentDate: new Date('2026-11-03'),
      reason: 'برگشت تخصیص برای آزمون', idempotencyKey: randomUUID()});
    await tx.accountingAuditLog.create({data: {action: 'REGISTER_RECEIPT', entityType: 'AccountingPaymentStatus', entityId: payment.id,
      contractId: payment.contractId, actorId: f.actor.id, afterState: JSON.parse(JSON.stringify(payment))}});
    assert.equal(await total(0), '6000000000');
    assert.equal(await total(1), '3000000000');
    await tx.accountingCustomerOpeningAttribution.create({data: {openingReviewId: opening.id, lineKey: contracts[0].id,
      sequence: 2, contractId: null, reason: 'حذف انتساب قبلی', reference: 'تطبیق مجدد', idempotencyKey: randomUUID(),
      commandHash: randomUUID(), createdBy: f.actor.id}});
    assert.equal(await total(0), '0');
    // Accounting's receipt reversal retains the historical posting and confirmed bank match.
    const reversed = await tx.accountingPaymentStatus.update({where: {id: payment.id}, data: {status: 'REVERSED'}});
    await tx.accountingAuditLog.create({data: {action: 'REVERSE_RECEIPT', entityType: 'AccountingPaymentStatus',
      entityId: payment.id, contractId: payment.contractId, actorId: f.actor.id,
      beforeState: JSON.parse(JSON.stringify(payment)), afterState: JSON.parse(JSON.stringify(reversed))}});
    assert.equal(await total(1), '0');
  });
});


test('a bank match for the proceeds of a registered cheque never credits the cash target', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const {seller, contract, f, profile, allocate} = await mixedReceipt(db, tx, query, received);
    const cheque = await tx.accountingPaymentStatus.create({data: {contractId: contract.id, method: 'CHECK',
      checkStatus: 'CLEARED', status: 'RECEIVED', amount: '1840', currency: 'IRR', occurredAt: received, createdBy: f.actor.id}});
    const snapshot = JSON.parse(JSON.stringify({...cheque, checkStatus: 'RECEIVED'}));
    await tx.accountingAuditLog.create({data: {action: 'REGISTER_RECEIPT', entityType: 'AccountingPaymentStatus',
      entityId: cheque.id, contractId: contract.id, actorId: f.actor.id, afterState: snapshot}});
    const legacy = await recordCustomerReceiptPrisma(tx, {profileId: profile.id, bookId: f.book.id, fiscalYearId: f.year.id,
      periodId: f.common.periodId, amountRials: 1840n, occurredAt: received, financialAccountId: f.financial.id,
      bankAccountLedgerId: f.bank.id, customerAdvanceLedgerId: f.advance.id, source: {type: 'CUSTOMER_PAYMENT_STATUS',
        id: cheque.id, version: 1, payload: snapshot}, actor: f.actor, idempotencyKey: randomUUID(), correlationId: randomUUID()});
    await allocate(legacy.id, 1840n);
    const bank = await importBankStatementLinePrisma(db, {financialAccountId: f.financial.id, adapterType: 'MANUAL', mappingVersion: 1,
      sourceIdentity: randomUUID(), bookedAt: received, amountRials: 1840n, direction: 'INBOUND', description: 'وصول چک', evidence: {}});
    const [match] = await proposeBankMatchesPrisma(db, bank.id);
    await confirmBankMatchPrisma(db, {matchId: match.id, actor: f.actor, reason: 'وصول چک ثبت‌شده'});
    assert.equal((await readCommitments(db, seller, query)).commitments[0].actualToman, '3000000000');
  });
});

test('only the authorized realized seller receives Sabalan-side Partner bank payments', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const {row, actorId, id, invoice, prepared} = await partnerReceiptFixture(db, tx, received);
    const payment = await tx.accountingPaymentStatus.create({data: {receivableId: id, method: 'BANK_TRANSFER', amount: '300',
      currency: invoice.currency, occurredAt: received, status: 'RECEIVED', createdBy: actorId, metadata: {owner: prepared.owner,
        collectionMovements: [{kind: 'RECEIVED', amount: '300', effectiveAt: received.toISOString(), confidence: 'authoritative'}]}}});
    await tx.accountingAuditLog.create({data: {action: 'REGISTER_RECEIPT', actorId, entityType: 'AccountingPaymentStatus',
      entityId: payment.id, afterState: JSON.parse(JSON.stringify(payment))}});
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'origin'");
    await tx.sellerCommitmentRevision.create({data: {...query, sellerId: actorId, actorId, revision: 1, requestId: randomUUID(), targetToman: 200}});
    const admin = {userId: actorId, role: 'ADMIN', canCompany: true, canManage: true};
    const detail = await readCommitmentDetails(db, admin, {...query, sellerId: actorId});
    assert.deepEqual(detail.evidence.map(item => [item.id, item.reference, item.amountToman]), [[payment.id, row.internalRecord.recordNumber, '30']]);
    const sellerId = row.profile.userId;
    await tx.salesContract.update({where: {id: row.customerContractId}, data: {realizedSellerId: sellerId}});
    await tx.sellerCommitmentRevision.create({data: {...query, sellerId, actorId, revision: 1, requestId: randomUUID(), targetToman: 200}});
    const owner = await readCommitmentDetails(db, {userId: sellerId, role: 'USER', departmentId: 'historical-department',
      canCompany: false, canManage: false}, query);
    assert.deepEqual(owner.evidence.map(item => [item.reference, item.amountToman]), [[row.caseNumber, '30']]);
    for (const hidden of [payment.id, row.internalRecord.recordNumber]) assert.ok(!JSON.stringify(owner).includes(hidden));
  });
});


for (const method of ['CHECK', 'BANK_TRANSFER'] as const) test('a mixed historical ' + method + ' and its reviewed components count once in the handover month', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const {seller, contract, f, profile, post, allocate, common} = await mixedReceipt(db, tx, query, received);
    const actual = async () => (await readCommitments(db, seller, query)).commitments.find(row => row.metric === query.metric)!.actualToman;
    assert.equal(await actual(), '3000000000');

    // The reviewed legacy parent has no instrument identity. Both verified children reuse its posted receipt voucher.
    const registered = await tx.accountingPaymentStatus.create({data: {contractId: contract.id, method,
      checkStatus: method === 'CHECK' ? 'RECEIVED' : null, status: 'RECEIVED', amount: '100', currency: 'IRR', occurredAt: received, createdBy: f.actor.id}});
    const snapshot = JSON.parse(JSON.stringify(registered));
    await tx.accountingAuditLog.create({data: {action: 'REGISTER_RECEIPT', entityType: 'AccountingPaymentStatus', entityId: registered.id,
      contractId: registered.contractId, actorId: f.actor.id, afterState: snapshot}});
    const old = await recordCustomerReceiptPrisma(tx, {profileId: profile.id, bookId: f.book.id, fiscalYearId: f.year.id, periodId: f.common.periodId,
      amountRials: 100n, occurredAt: received, financialAccountId: f.financial.id, bankAccountLedgerId: f.bank.id, customerAdvanceLedgerId: f.advance.id,
      source: {type: 'CUSTOMER_PAYMENT_STATUS', id: registered.id, version: 1, payload: snapshot},
      actor: f.actor, idempotencyKey: randomUUID(), correlationId: randomUUID()});
    const resolutionDate = new Date('2026-11-02T10:00:00Z'), resolutionKey = randomUUID();
    const check = {serialNumber: 'ARCHIVE-77', bankName: 'بانک', dueAt: '2026-11-18T00:00:00.000Z'};
    const reviewed = [{key: 'pos', kind: 'CARD', amountRials: '1'}, {key: 'notes', kind: 'CASH', amountRials: '1'},
      {key: 'instrument', kind: 'CHECK', amountRials: '98', check}]
      .map(part => ({...part, financialAccountId: part.kind === 'CASH' ? f.cashbox.id : f.financial.id,
        ledgerAccountId: part.kind === 'CASH' ? f.cashLedger.id : f.bank.id}));
    const resolutionPayload = {receiptId: old.id, profileId: profile.id, parts: reviewed};
    const instrument = await createReceivableCheckPrisma(tx, {legalEntityId: f.book.legalEntityId, profileId: profile.id,
      ...check, dueAt: new Date(check.dueAt), amountRials: 98n, occurredAt: resolutionDate, evidence: resolutionPayload, actor: f.actor});
    const resolvedVoucher = await post('CUSTOMER_RECEIPT_RESOLUTION', resolutionKey, 100n, resolutionPayload, resolutionDate);
    const children: Array<{id: string; key: string}> = [];
    for (const part of reviewed) {
      const sourceId = resolutionKey + ':' + part.key;
      const child = await tx.accountingTreasuryTransaction.create({data: {...common, financialAccountId: part.financialAccountId, amountRials: part.amountRials, componentKind: part.kind,
        checkInstrumentId: part.kind === 'CHECK' ? instrument.id : undefined, receiptGroupId: resolutionKey, sourceParentId: old.id, sourceAssetLedgerId: part.ledgerAccountId, idempotencyKey: sourceId,
        sourceType: 'CUSTOMER_RECEIPT_RESOLUTION', sourceId, sourceHash: resolvedVoucher.source.hash, postedVoucherId: old.postedVoucherId}});
      children.push({id: child.id, key: part.key});
    }
    await tx.accountingCustomerReceiptResolution.create({data: {receiptId: old.id, occurredAt: resolutionDate, idempotencyKey: resolutionKey,
      commandHash: resolvedVoucher.source.hash, evidence: {...resolutionPayload, children, ledgerVoucherId: resolvedVoucher.id}, createdBy: f.actor.id}});
    for (const [index, child] of children.entries()) await allocate(child.id, BigInt(reviewed[index].amountRials), resolutionDate);
    assert.equal(await actual(), '3000000000.1');
    const {evidence} = await readCommitmentDetails(db, seller, query);
    assert.deepEqual(evidence.map(row => row.occurredAt.toISOString()), [received.toISOString(),received.toISOString()]);
    const chequeQuery = {...query, metric: 'CHEQUES_RECEIVED'};
    await tx.sellerCommitmentRevision.create({data: {...chequeQuery, sellerId: seller.userId, actorId: seller.userId,
      revision: 1, requestId: randomUUID(), targetToman: '10000000000'}});
    const details = await readCommitmentDetails(db, seller, chequeQuery);
    assert.ok(!details.evidence.some(row => row.id === registered.id), 'the resolved source replaces its original payment');
    const archived = details.evidence.find(row => row.note?.includes(check.serialNumber));
    assert.deepEqual([archived?.amountToman, archived?.occurredAt.toISOString()], ['9.8', received.toISOString()]);
    if (method === 'BANK_TRANSFER') {
      const reversed = await tx.accountingPaymentStatus.update({where: {id: registered.id}, data: {status: 'REVERSED'}});
      await tx.accountingAuditLog.create({data: {action: 'REVERSE_RECEIPT', entityType: 'AccountingPaymentStatus',
        entityId: registered.id, actorId: f.actor.id, contractId: contract.id, beforeState: snapshot, afterState: JSON.parse(JSON.stringify(reversed))}});
      assert.equal(await actual(), '3000000000');
      assert.equal((await readCommitments(db, seller, chequeQuery)).commitments.find(row => row.metric === 'CHEQUES_RECEIVED')!.actualToman, '7000000000');
    }
  });
});
