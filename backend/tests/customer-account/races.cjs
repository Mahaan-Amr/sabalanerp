const assert = require('node:assert/strict');
const { randomUUID: key } = require('node:crypto');
module.exports = async (t, { load, db, f, origin, cookies }) => {
  const { recordCustomerAccountOperation, recordCustomerWorkspaceTreasury, readCustomerWorkspace } = load(
    './src/services/accountingCustomerWorkspace.ts',
  );
  for (const mode of [
    'same',
    'receipt',
    'credit',
    'debt',
    'legacy',
    'invalid period, rule, foreign source and amount',
  ])
    await t.test(mode, async () => {
      const customer = await f.customer();
      const send = async (body, path = '') => {
        const r = await fetch(
          origin + '/api/accounting/ledger/customer-accounts/' + encodeURIComponent(customer) + '/treasury' + path,
          {
            method: 'POST',
            headers: { cookie: 'sabalan_session=' + cookies[0].value, 'content-type': 'application/json' },
            body: JSON.stringify(body),
          },
        );
        return { status: r.status, ...(await r.json()) };
      };
      const receipts = [];
      for (let i = 0; i < 2; i++) {
        for (const [kind, amountRials] of [
          ['DEBIT', 1500n],
          ['CREDIT', 600n],
        ])
          await recordCustomerAccountOperation(db, customer, {
            ...f.common,
            kind,
            amountRials,
            idempotencyKey: key(),
          });
        receipts.push(
          (
            await recordCustomerWorkspaceTreasury(db, customer, {
              ...f.common,
              kind: 'RECEIPT',
              amountRials: 1000n,
              financialAccountId: f.financial.id,
              bankLedgerId: f.bank.id,
              allocations: [],
              idempotencyKey: key(),
            })
          ).id,
        );
      }
      const read = async () => readCustomerWorkspace(db, { id: customer, userId: f.actor.id, asOf: new Date() });
      const before = await read();
      const ids = (kind) => before.openItems.filter((x) => x.kind === kind).map((x) => x.id);
      const base = {
        kind: 'ALLOCATION',
        amountRials: '0',
        occurredAt: f.common.occurredAt.toISOString(),
        periodId: f.common.periodId,
        postingRuleId: f.common.postingRuleId,
        reason: f.common.reason,
        reference: f.common.reference,
        confirmed: true,
        allocations: [],
      };
      const group = (r, c, d) => ({
        ...base,
        idempotencyKey: key(),
        sourceAllocations: [
          { receiptId: receipts[r], allocations: [{ openItemId: ids('RECEIVABLE')[d], amountRials: '734' }] },
          {
            creditItemId: ids('CREDIT')[c],
            allocations: [{ openItemId: ids('RECEIVABLE')[d], amountRials: '500' }],
          },
        ],
      });
      let winner = group(0, 0, 0),
        loser = group(+(mode !== 'receipt'), +(mode !== 'credit'), +(mode !== 'debt'));
      const reserve = (x) => send(x, '/allocation-intent');
      const ok = (x) => assert.equal(x.status, 200, JSON.stringify(x));
      const count = () =>
        Promise.all([
          db.accountingSettlementAllocation.count(),
          db.accountingCustomerCommand.count(),
          db.accountingLedgerVoucher.count(),
        ]);
      const baseline = await count();
      if (mode.startsWith('invalid')) {
        const foreign = await recordCustomerWorkspaceTreasury(db, await f.customer(), {
          ...f.common,
          kind: 'RECEIPT',
          amountRials: 1000n,
          financialAccountId: f.financial.id,
          bankLedgerId: f.bank.id,
          allocations: [],
          idempotencyKey: key(),
        });
        const beforeRejections = await count();
        const [receipt, credit] = winner.sourceAllocations;
        for (const [changes, code] of [
          [{ periodId: key() }, 'INVALID_ACCOUNTING_CONTEXT'],
          [{ postingRuleId: key() }, 'INVALID_ACCOUNTING_CONTEXT'],
          [{ sourceAllocations: [credit, { ...receipt, receiptId: foreign.id }] }, 'RECEIPT_NOT_FOUND'],
          [
            {
              sourceAllocations: [
                receipt,
                { ...credit, allocations: [{ ...credit.allocations[0], amountRials: '601' }] },
              ],
            },
            'CREDIT_OVER_ALLOCATED',
          ],
        ]) {
          const bad = { ...winner, ...changes, idempotencyKey: key() };
          ok(await reserve(bad));
          const failure = await send(bad);
          assert.equal(failure.code, code, JSON.stringify(failure));
          assert.deepEqual(await count(), beforeRejections);
          ok(await send(bad, '/allocation-intent/cancel'));
        }
        assert.deepEqual((await read()).openItems, before.openItems);
        return;
      }
      if (mode === 'same' || mode === 'legacy') {
        ok(await reserve(winner));
        loser =
          mode === 'same'
            ? winner
            : {
                ...base,
                idempotencyKey: key(),
                receiptId: receipts[0],
                allocations: [{ openItemId: ids('RECEIVABLE')[1], amountRials: '734' }],
              };
        const replies = await Promise.all([send(winner), send(loser)]);

        if (mode === 'legacy') assert.equal(replies[1].status, 409);
        for (const x of replies)
          if (x.status !== 200)
            assert.ok(
              ['ACCOUNTING_CONCURRENT_CHANGE', 'ALLOCATION_INTENT_PENDING', 'RECEIPT_OVER_ALLOCATED'].includes(
                x.code,
              ),
              JSON.stringify(x),
            );
      } else {
        const replies = await Promise.all([reserve(winner), reserve(loser)]);
        assert.deepEqual(replies.map((x) => x.status).sort(), [200, 409], JSON.stringify(replies));
        if (replies[1].status === 200) [winner, loser] = [loser, winner];
      }
      const committed = await send(winner);
      ok(committed);
      assert.deepEqual((await send(winner)).data, committed.data);
      assert.deepEqual((await send(winner, '/status')).data, { status: 'COMMITTED', result: committed.data });
      const after = await count();
      assert.equal(after[0], baseline[0] + 2);
      assert.equal(after[2], baseline[2] + 2);
      assert.equal((await send({ ...winner, reference: 'changed evidence' })).status, 409);
      if (mode !== 'same') {
        if (mode !== 'legacy') ok(await reserve(loser));
        const rejected = await send(loser);
        assert.equal(
          rejected.code,
          { legacy: 'RECEIPT', credit: 'CREDIT', receipt: 'RECEIPT', debt: 'OPEN_ITEM' }[mode] + '_OVER_ALLOCATED',
          JSON.stringify(rejected),
        );
        if (mode !== 'legacy') ok(await send(loser, '/allocation-intent/cancel'));
      }
      assert.deepEqual(await count(), after);
      const rows = await db.accountingSettlementAllocation.findMany({
        include: { lines: true },
        where: { parentCommandKey: winner.idempotencyKey },
      });
      assert.deepEqual(rows.flatMap((x) => x.lines.map((y) => BigInt(y.amountRials.toString()))).sort(), [
        500n,
        734n,
      ]);
      const a = await read();
      assert.deepEqual(
        [a.debitOpenRials, a.standaloneCreditRials, a.unallocatedCreditRials, a.netBalanceRials],
        [1766n, 700n, 1266n, -200n],
      );
    });
};
