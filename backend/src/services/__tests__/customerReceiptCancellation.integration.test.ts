import assert from 'node:assert/strict';
import test from 'node:test';
import * as XLSX from 'xlsx';
import { randomUUID } from 'node:crypto';
import { withReceiptExercise } from './customerReceiptExercise';

const url = process.env.ACCOUNTING_LEDGER_TEST_DATABASE_URL;

test('local receipt rehearsal preserves debts, rejects stale shares and posts one linked offset', { skip: !url, timeout: 300000 }, async () => {
  await withReceiptExercise(url!, async ({ f, id, workspace, read, receive, receipt, send, post, headers, base }) => {
    const before = await read();
    assert.equal(before.netBalanceRials, -499720000n);
    const cancel = { ...f.common, actor: { ...f.actor, profile: 'ACCOUNTING_MANAGER' as const }, kind: 'CANCEL_RECEIPT' as const, amountRials: 0n, expectedAmountRials: 500000000n,
      receiptId: receipt.id, allocations: [], idempotencyKey: randomUUID() };
    const availability = async () => {
      for (const suffix of ['', '/context']) {
        const response = await fetch(base + suffix, { headers });
        assert.equal(response.status, 200);
        const { data } = await response.json() as { data: { receiptCancellation: { status: string }; sourceShareWrites: { status: string } } };
        assert.equal(data.receiptCancellation.status, 'AVAILABLE');
        assert.equal(data.sourceShareWrites.status, 'AVAILABLE');
      }
    };
    await availability();
    const promise = { note: 'پیگیری آموزشی', previousId: null, promiseDate: '2099-01-02', reminderDate: '2099-01-01', amountRials: '280000' };
    const followUp = () => fetch(base + '/collections', { method: 'POST', headers, body: JSON.stringify(promise) });
    const first = await followUp();
    assert.equal(first.status, 200, await first.text());
    assert.equal((await followUp()).status, 409);
    const history = (await (await fetch(base, { headers })).json() as { data: { collections: { ownerId: string; amountRials: string }[] } }).data.collections;
    assert.equal(history.length, 1);
    assert.equal(history[0].ownerId, f.actor.id);
    assert.equal(history[0].amountRials, '280000');
    assert.equal((await read()).netBalanceRials, before.netBalanceRials);
    const unauthenticated = await fetch(base + '/treasury', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'CANCEL_RECEIPT', receiptId: receipt.id }) });
    assert.equal(unauthenticated.status, 401);
    await assert.rejects(post({ ...cancel, actor: { ...f.actor, profile: 'VIEWER' } }), { code: 'ACCOUNTING_WRITE_FORBIDDEN' });
    assert.equal((await read()).netBalanceRials, before.netBalanceRials);
    assert.equal((await send({ ...cancel, confirmed: false })).status, 400);
    await assert.rejects(post({ ...cancel, actor: f.actor }), { code: 'ACCOUNTING_MANAGER_REQUIRED' });
    const setPermission = (permissionLevel: 'edit' | 'admin') => f.db.workspacePermission.updateMany({
      where: { userId: f.actor.id, workspace: 'accounting' }, data: { permissionLevel },
    });
    await setPermission('edit');
    assert.equal((await send(cancel)).status, 403);
    await setPermission('admin');
    const accepted = await send(cancel);
    const result = await accepted.json() as { data: { id: string } };
    assert.equal(accepted.status, 200, JSON.stringify(result));
    assert.equal((await (await send(cancel)).json() as typeof result).data.id, result.data.id);
    const refreshed = await fetch(base, { headers });
    assert.equal(refreshed.status, 200);
    assert.equal((await refreshed.json() as { data: { netBalanceRials: string } }).data.netBalanceRials, '280000');
    const after = await read();
    const origin = new URL(base).origin;
    const listed = await fetch(origin + '/customer-accounts', { headers });
    assert.equal(listed.status, 200);
    const list = await listed.json() as { data: { items: Array<{ id: string; netBalanceRials: string }> } };
    assert.equal(list.data.items.find(row => row.id === after.profile!.id)?.netBalanceRials, '280000');
    const profile = origin + '/customer-profiles/' + after.profile!.id;
    const projected = await fetch(profile + '/projection', { headers });
    assert.equal(projected.status, 200);
    assert.equal((await projected.json() as { data: { unallocatedCreditRials: string } }).data.unallocatedCreditRials, '0');
    const preview = await fetch(profile + '/statement', { headers });
    assert.equal(preview.status, 200);
    const { data: report } = await preview.json() as { data: { closing: string; rows: Array<{ label: string; receiptVoucherId: string; receipt: string }> } };
    assert.equal(report.closing, '280000');
    const cancelled = report.rows.find(row => row.label === 'لغو دریافت');
    assert.equal(cancelled?.receiptVoucherId, before.receipts[0].postedVoucherId);
    assert.ok(cancelled?.receipt);
    assert.equal((await fetch(profile + '/statement?from=2026-10-04&through=2026-10-03', { headers })).status, 400);
    const excel = await fetch(profile + '/export.xlsx', { headers });
    assert.equal(excel.status, 200);
    const book = XLSX.read(Buffer.from(await excel.arrayBuffer()), { type: 'buffer' });
    const statement = XLSX.utils.sheet_to_json<Record<string, string>>(book.Sheets[book.SheetNames[0]]);
    assert.equal(statement.find(row => row['شرح'] === 'لغو دریافت')?.['بدهکار'], '500000000');
    assert.equal(statement[statement.length - 1]['مانده'], '280000');
    assert.equal(statement.find(row => row['شرح'] === 'لغو دریافت')?.['رسید'], cancelled.receipt);
    const pdf = await fetch(profile + '/export.pdf', { headers });
    assert.equal(pdf.status, 200);
    assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
    assert.equal(after.netBalanceRials, 280000n);
    assert.equal(after.refundableRials, 0n);
    assert.equal(after.unallocatedCreditRials, 0n);
    assert.equal(after.receipts[0].effectiveAmountRials, 0n);
    assert.equal(after.receipts[0].adjustments.length, 1);
    const offset = after.receipts[0].adjustments[0].ledgerVoucherId;
    assert.notEqual(offset, before.receipts[0].postedVoucherId);
    for (const voucher of [offset, before.receipts[0].postedVoucherId]) {
      const evidence = await fetch(origin + '/vouchers/' + voucher + '/evidence', { headers });
      assert.equal(evidence.status, 200);
    }
    assert.ok(after.movements.some(row => row.voucherId === offset && row.debit === '500000000'));
    const lines = await f.db.accountingLedgerVoucher.findUniqueOrThrow({ where: { id: offset }, include: { lines: true } });
    assert.equal(lines.status, 'POSTED');
    assert.ok(lines.lines.some(row => row.accountId === f.bank.id && row.financialAccountId === f.financial.id && row.creditRials.eq(500000000)));
    assert.ok(lines.lines.some(row => row.accountId === f.advance.id && row.debitRials.eq(500000000)));
    const second = await receive();
    const debt = after.openItems[0];
    const shares = [{ openItemId: debt.id, amountRials: 200000n }];
    const allocation = await post({ ...f.common, kind: 'ALLOCATION', receiptId: second.id, amountRials: 0n, allocations: shares, idempotencyKey: randomUUID() });
    const stale = { ...cancel, receiptId: second.id, idempotencyKey: randomUUID() };
    await assert.rejects(post(stale), { code: 'RECEIPT_CHANGED' });
    assert.equal((await read()).debitOpenRials, 80000n);
    const reverseAllocation = { ...f.common, kind: 'REVERSE_ALLOCATION', allocationId: allocation.id, amountRials: 0n,
      allocations: [], idempotencyKey: randomUUID() };
    await setPermission('edit');
    assert.equal((await send(reverseAllocation)).status, 403);
    const direct = await fetch(origin + '/treasury/allocations/' + allocation.id + '/reverse', {
      method: 'POST', headers, body: JSON.stringify({ documentDate: f.common.occurredAt, reason: f.common.reason,
        actor: cancel.actor, idempotencyKey: randomUUID() }),
    });
    assert.equal(direct.status, 403);
    const consumed = [{ allocationId: allocation.id, lines: shares }];
    assert.equal((await send({ ...stale, kind: 'CORRECT_RECEIPT', amountRials: '1', reversals: consumed })).status, 403);
    await setPermission('admin');
    assert.equal((await send({ ...stale, reversals: [{ allocationId: allocation.id,
      lines: [{ openItemId: 'other', amountRials: '200000' }] }] })).status, 409);
    assert.equal((await read()).debitOpenRials, 80000n);
    await post({ ...stale, reversals: [{ allocationId: allocation.id, lines: shares }] });
    assert.equal((await read()).netBalanceRials, 280000n);
    const third = await receive();
    await workspace.recordCustomerAccountOperation(f.db, id, { ...f.common, kind: 'REFUND', amountRials: 1n,
      receiptId: third.id, financialAccountId: f.financial.id, bankLedgerId: f.bank.id, idempotencyKey: randomUUID() });
    await assert.rejects(post({ ...cancel, receiptId: third.id, idempotencyKey: randomUUID() }), { code: 'CORRECTION_REFUND_CONFLICT' });
    assert.equal((await read()).unallocatedCreditRials, 499999999n);
    const fourth = await receive();
    const concurrent = await Promise.allSettled([1, 2].map(() =>
      post({ ...cancel, receiptId: fourth.id, idempotencyKey: randomUUID() })));
    assert.equal(concurrent.filter(row => row.status === 'fulfilled').length, 1);
    assert.equal(await f.db.accountingCustomerReceiptAdjustment.count({ where: { receiptId: fourth.id } }), 1);
    assert.equal((await read()).unallocatedCreditRials, 499999999n);


    assert.equal((await read()).sourceShareWrites.status, 'AVAILABLE');
    const customer = await f.customer();
    const snapshot = () => workspace.readCustomerWorkspace(f.db, { id: customer, asOf: new Date(), userId: f.actor.id });
    await workspace.recordCustomerAccountOperation(f.db, customer, { ...f.common, kind: 'DEBIT', amountRials: 500000000n, idempotencyKey: randomUUID() });
    const issue = (input: Parameters<typeof post>[0]) => workspace.recordCustomerWorkspaceTreasury(f.db, customer, input);
    await issue({ ...f.common, kind: 'RECEIPT', amountRials: 500000000n, idempotencyKey: randomUUID(), allocations: [], parts: [
      { key: 'check', kind: 'CHECK', amountRials: 500000000n, financialAccountId: f.financial.id, ledgerAccountId: f.checks.id,
        check: { serialNumber: 'training-500', bankName: 'بانک آزمون', dueAt: f.common.occurredAt } },
    ] });
    const initial = await snapshot();
    const check = { ...f.common, receiptId: initial.receipts[0].id, financialAccountId: f.financial.id, amountRials: 0n, allocations: [] };
    const openItemId = initial.openItems[0].id;
    const applied = await issue({ ...check, kind: 'ALLOCATION', idempotencyKey: randomUUID(), allocations: [{ openItemId, amountRials: 500000000n }] });
    await issue({ ...check, kind: 'CHECK_DEPOSIT', expectedSequence: 1, collectionLedgerId: f.collection.id, idempotencyKey: randomUUID() });
    const settle = { ...check, kind: 'CHECK_SETTLE' as const, amountRials: 300000000n, unpaidRials: 200000000n, expectedSequence: 2,
      bankLedgerId: f.bank.id, feeRials: 15000n, feeLedgerAccountId: f.cost.id, idempotencyKey: randomUUID() };
    await assert.rejects(issue({ ...settle, actor: cancel.actor, idempotencyKey: randomUUID(),
      reversals: [{ allocationId: applied.id, lines: [{ openItemId, amountRials: 200000001n }] }] }),
    { code: 'CHECK_REVERSAL_FORBIDDEN' });
    assert.equal((await snapshot()).debitOpenRials, 0n);
    await assert.rejects(issue({ ...settle, actor: { ...f.actor, profile: 'VIEWER' } }), { code: 'ACCOUNTING_WRITE_FORBIDDEN' });
    const settled = await issue(settle);
    assert.deepEqual(await issue(settle), settled);
    const fee = await f.db.accountingLedgerVoucher.findUniqueOrThrow({ where: { idempotencyKey: settle.idempotencyKey + ':fee' }, include: { lines: true } });
    assert.ok(fee.lines.some(line => line.accountId === f.cost.id && line.debitRials.eq(15000)));
    assert.ok(fee.lines.some(line => line.accountId === f.bank.id && line.creditRials.eq(15000)));
    const final = await snapshot();
    assert.equal(final.receipts[0].allocatedRials, 500000000n);
    assert.deepEqual(final.reconciliation?.issues, []);
    assert.equal(final.netBalanceRials, 200000000n);
    assert.equal(final.debitOpenRials, 200000000n);
    assert.equal(final.unallocatedCreditRials, 0n);
    assert.equal((await read()).unallocatedCreditRials, 499999999n);

    const partial = await fetch(origin + '/customer-profiles/' + final.profile!.id + '/statement', { headers });
    assert.match(await partial.text(), /بخشی وصول، بخشی پرداخت‌نشده/);

    const beforeOffset = await read();
    const reversal = { ...f.common, kind: 'REVERSE_REFUND' as const, amountRials: 1n,
      refundId: beforeOffset.refunds[0].id, idempotencyKey: randomUUID() };
    const reverse = (command: typeof reversal) => workspace.recordCustomerAccountOperation(f.db, id, command);
    await assert.rejects(workspace.recordCustomerAccountOperation(f.db, customer, reversal), { code: 'REFUND_CHANGED' });
    await assert.rejects(reverse({ ...reversal, amountRials: 2n }), { code: 'REFUND_CHANGED' });
    const treasury = await import('../accountingCustomerTreasuryPrisma');
    const bankLine = (amountRials: bigint, direction: 'INBOUND' | 'OUTBOUND') => treasury.importBankStatementLinePrisma(f.db, {
      financialAccountId: f.financial.id, adapterType: 'MANUAL', mappingVersion: 1, sourceIdentity: randomUUID(),
      bookedAt: f.common.occurredAt, amountRials, direction, description: 'مدرک بانک', evidence: {},
    });
    const outbound = await bankLine(1n, 'OUTBOUND');
    const [proposal] = await treasury.proposeBankMatchesPrisma(f.db, outbound.id);
    const match = { matchId: proposal.id, actor: f.actor, reason: 'آزمون تطبیق صورت‌حساب بانکی' };
    await treasury.confirmBankMatchPrisma(f.db, match);
    await assert.rejects(reverse(reversal), { code: 'BANK_MATCH_CONFIRMED' });
    await treasury.reverseBankMatchPrisma(f.db, match);
    const saved = await reverse(reversal);
    await assert.rejects(treasury.confirmBankMatchPrisma(f.db, match), { code: 'BANK_MATCH_STALE' });
    assert.deepEqual(await treasury.proposeBankMatchesPrisma(f.db, outbound.id), []);
    assert.deepEqual(await reverse(reversal), saved);
    await assert.rejects(reverse({ ...reversal, idempotencyKey: randomUUID() }), { code: 'REFUND_CHANGED' });
    const restored = await read();
    assert.deepEqual(restored.reconciliation?.issues, []);
    assert.equal(restored.refundableRials, 500000000n);
    assert.equal(restored.refunds[0].reversalVoucherId, saved.voucherId);
    assert.ok(restored.movements.some(row => row.voucherId === beforeOffset.refunds[0].postedVoucherId));
    assert.ok(restored.movements.some(row => row.voucherId === saved.voucherId && row.credit === '1'));
    const inbound = await bankLine(500000000n, 'INBOUND');
    const candidate = (await treasury.proposeBankMatchesPrisma(f.db, inbound.id)).find(row => row.treasuryTransactionId === third.id);
    assert.ok(candidate);
    const receiptMatch = { ...match, matchId: candidate.id };
    await treasury.confirmBankMatchPrisma(f.db, receiptMatch);
    const cancellation = { ...cancel, receiptId: third.id, idempotencyKey: randomUUID() };
    await assert.rejects(post(cancellation), { code: 'BANK_MATCH_CONFIRMED' });
    await treasury.reverseBankMatchPrisma(f.db, receiptMatch);
    await post(cancellation);
    await assert.rejects(treasury.confirmBankMatchPrisma(f.db, receiptMatch), { code: 'BANK_MATCH_STALE' });
    assert.ok(!(await treasury.proposeBankMatchesPrisma(f.db, inbound.id)).some(row => row.treasuryTransactionId === third.id));
    const replacement = { ...f.common, kind: 'RECEIPT' as const, amountRials: 500000000n, allocations: [],
      bankLedgerId: f.bank.id, financialAccountId: f.financial.id, replacesCancellationVoucherId: offset, idempotencyKey: randomUUID() };
    const replace = (input: typeof replacement) => workspace.recordCustomerWorkspaceTreasury(f.db, customer, input);
    await assert.rejects(replace({ ...replacement, replacesCancellationVoucherId: 'missing' }), { code: 'INVALID_RECEIPT_REPLACEMENT' });
    const recorded = await replace(replacement);
    assert.equal((await replace(replacement)).id, recorded.id);
    await assert.rejects(replace({ ...replacement, idempotencyKey: randomUUID() }), { code: 'RECEIPT_ALREADY_REPLACED' });
    assert.equal((await read()).netBalanceRials, 280000n);
    const partnerProfile = await f.db.$transaction(async tx => {
      const owner = randomUUID();
      await tx.user.create({ data: { id: owner, username: owner, email: owner + '@example.invalid',
        password: 'not-a-login', firstName: 'Fixture', lastName: 'Partner', role: 'USER' } });
      await tx.partnerProfile.create({ data: { id: owner, userId: owner, state: 'ACTIVE' } });
      await tx.$executeRaw`SELECT set_config('sabalan.partner_crm_profile', ${owner}, true)`;
      const external = await tx.crmCustomer.create({ data: { firstName: 'مشتری', lastName: 'همکار',
        ownerUserId: owner, partnerOwnerProfileId: owner, partnerRevision: 1 } });
      return treasury.provisionCustomerAccountingProfileWithin(tx, { legalEntityId: f.book.legalEntityId,
        relationshipId: randomUUID(), relationshipVersion: 1, partySourceId: external.id,
        displayName: 'مشتری همکار', approvedAt: f.common.occurredAt, evidence: {}, actor: f.actor });
    });
    for (const suffix of ['/statement', '/export.xlsx', '/export.pdf']) {
      const denied = await fetch(origin + '/customer-profiles/' + partnerProfile.id + suffix, { headers });
      assert.equal(denied.status, 403);
      assert.equal((await denied.json() as { code: string }).code, 'DIRECT_CUSTOMER_REQUIRED');
    }
    assert.equal((await read()).netBalanceRials, 280000n);
    const bounce = { ...f.common, kind: 'CHECK_SETTLE', amountRials: 0n, unpaidRials: 5000n,
      financialAccountId: f.financial.id, expectedSequence: 1, allocations: [], idempotencyKey: randomUUID() };
    await post({ ...f.common, kind: 'RECEIPT', amountRials: 5000n, idempotencyKey: randomUUID(), allocations: [], parts: [
      { key: 'check', kind: 'CHECK', amountRials: 5000n, financialAccountId: f.financial.id, ledgerAccountId: f.checks.id,
        check: { serialNumber: 'dishonour-full', bankName: 'بانک آزمون', dueAt: f.common.occurredAt } },
    ] });
    const incoming = await read();
    const instrument = incoming.receipts.find(row => row.componentKind === 'CHECK')!;
    const charge = incoming.openItems.find(item => item.kind === 'RECEIVABLE')!;
    await post({ ...f.common, kind: 'ALLOCATION', receiptId: instrument.id, amountRials: 0n,
      idempotencyKey: randomUUID(), allocations: [{ openItemId: charge.id, amountRials: 2000n }] });
    const command = { ...bounce, receiptId: instrument.id, allocationVersion: (await read()).allocationVersion };
    await setPermission('edit');
    const changed = await send({ ...command, allocationVersion: incoming.allocationVersion });
    assert.equal(changed.status, 409);
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await send(command);
      assert.equal(response.status, 200, await response.text());
    }
    const bounced = await read();
    const original = bounced.receipts.find(row => row.id === instrument.id)!;
    assert.equal(original.allocatedRials, 2000n);
    assert.equal(original.freeRials, 0n);
    assert.equal(original.refundableRials, 0n);
    assert.deepEqual(original.adjustments.map(row => row.deltaRials), [-3000n]);
    const obligation = bounced.openItems.find(row => row.checkInstrumentId === instrument.checkInstrumentId)!;
    assert.equal(obligation.remainingRials, 2000n);
    assert.deepEqual(bounced.reconciliation?.issues, []);
    await assert.rejects(post({ ...reverseAllocation, actor: cancel.actor, allocationId: original.allocations[0].id,
      idempotencyKey: randomUUID(), kind: 'REVERSE_ALLOCATION' }), { code: 'CHECK_OBLIGATION_LINKED' });
    const funds = await receive();
    const repay = { ...f.common, kind: 'ALLOCATION' as const, amountRials: 0n, receiptId: funds.id,
      idempotencyKey: randomUUID(), allocations: [{ openItemId: obligation.id, amountRials: 1234n }] };
    await post(repay);
    await post(repay);
    assert.equal((await read()).openItems.find(row => row.id === obligation.id)?.remainingRials, 766n);
    await post({ ...repay, idempotencyKey: randomUUID(), allocations: [{ openItemId: obligation.id, amountRials: 766n }] });
    assert.equal((await read()).activityItems.find(row => row.id === obligation.id)?.remainingRials, 0n);

    const department = await f.db.department.create({ data: { name: randomUUID(), namePersian: 'آزمون' } });
    const customerId = id.slice('customer:'.length);
    const contract = await f.db.salesContract.create({ data: { customerId, createdBy: f.actor.id, responsibleSellerId: f.actor.id,
      departmentId: department.id, contractNumber: randomUUID(), title: 'test', titlePersian: 'آزمون', content: '', status: 'SIGNED',
      commercialFlowVersion: 1, commercialRevision: 1, salesApprovalRevision: 1, customerAcceptanceRevision: 1,
      createdAt: f.common.occurredAt, totalAmount: 500 } });
    const project = await f.db.projectAddress.create({ data: { customerId, address: 'نشانی آزمون' } });
    const loading = await f.db.logisticsLoading.create({ data: { projectId: project.id, customerId, createdBy: f.actor.id, loadingNumber: randomUUID() } });
    const invoice = await f.db.salesDispatchInvoice.create({ data: { loadingId: loading.id, requestKey: randomUUID(), issuedBy: f.actor.id,
      sourceHash: 'a'.repeat(64), snapshot: {}, pdf: Buffer.from('synthetic'), pdfSha256: 'b'.repeat(64) } });
    await post({ ...f.common, kind: 'RECEIPT', amountRials: 5000n, idempotencyKey: randomUUID(), allocations: [], parts: [
      { key: 'reserved', kind: 'CHECK', amountRials: 5000n, financialAccountId: f.financial.id, ledgerAccountId: f.checks.id,
        check: { serialNumber: 'dishonour-reserved', bankName: 'بانک آزمون', dueAt: f.common.occurredAt } },
    ] });
    const chequeId = (await read()).receipts.find(row => row.componentKind === 'CHECK' && row.id !== instrument.id)!.id;
    const plan = { ...f.common, kind: 'ALLOCATION' as const, amountRials: 0n, allocations: [], idempotencyKey: randomUUID(),
      sourceAllocations: [{ receiptId: chequeId, allocations: [{ openItemId: charge.id, amountRials: 2000n }] }],
      designations: [{ receiptId: chequeId, contractId: contract.id, amountRials: 2000n, version: (await read()).contracts[0].advance!.version }] };
    const { prepareCustomerAllocationIntent } = await import('../accountingCustomerAllocationIntent');
    await prepareCustomerAllocationIntent(f.db, id, plan);
    await post(plan);
    const designated = (await read()).advanceMovements.find(row => row.receiptId === chequeId)!;
    await f.db.accountingCustomerAdvanceMovement.create({ data: { receiptId: chequeId, profileId: designated.profileId,
      contractId: contract.id, originId: designated.id, invoiceId: invoice.id, kind: 'RESERVE', actorId: f.actor.id,
      commandKey: randomUUID(), reason: f.common.reason, deltaRials: 0, reservedDeltaRials: 2000, occurredAt: f.common.occurredAt } });
    const reservedBefore = await read();
    const response = await send({ ...bounce, receiptId: chequeId, unpaidRials: 2500n,
      allocationVersion: reservedBefore.allocationVersion, idempotencyKey: randomUUID() });
    assert.equal(response.status, 200, await response.text());
    const reduced = await read();
    const share = reduced.receipts.find(row => row.id === chequeId)!;
    assert.equal(share.reservedRials, 500n);
    assert.equal(share.designatedRials, 500n);
    assert.equal(share.freeRials, 0n);
    assert.equal(reduced.debitOpenRials, reservedBefore.debitOpenRials);
    assert.deepEqual(reduced.reconciliation?.issues, []);
    const { activeReservations } = await import('../salesDispatchInvoice/reservations');
    assert.deepEqual((await activeReservations(f.db, invoice.id)).map(row => [row.originId, row.amountRials]), [[designated.id, 500n]]);
  });
});
