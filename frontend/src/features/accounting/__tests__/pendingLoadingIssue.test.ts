import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { legacyRetryCommand, readLoadingIssueReceipt, loadingIssueAction, pendingIssuesForTrip, clearOtherActorLoadingIssues, forgetLoadingIssue, rememberLoadingIssue, storedLoadingIssue } from '../pendingLoadingIssue';

function session(t: TestContext) {
  const entries = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true, value: {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
      removeItem: (key: string) => entries.delete(key),
    },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
  });
  return entries;
}

test('a pending dispatch command survives the page and is retired only by its owning actor and exact identity', t => {
  const entries = session(t);
  const command = { id: '64114da0-e0ce-4dbc-8188-9c963f004bda',
    recovery: { waybillId: 'old-waybill', invoiceId: 'old-invoice', reason: 'اصلاح اطلاعات راننده' } };
  rememberLoadingIssue('accountant-a', 'loading-a', command);
  assert.deepEqual(storedLoadingIssue('accountant-a', 'loading-a'), command);
  assert.equal(storedLoadingIssue('accountant-a', 'loading-b'), undefined);
  forgetLoadingIssue('accountant-a', 'loading-a', 'another-command');
  assert.deepEqual(storedLoadingIssue('accountant-a', 'loading-a'), command);
  forgetLoadingIssue('accountant-a', 'loading-a', command.id);
  assert.equal(storedLoadingIssue('accountant-a', 'loading-a'), undefined);
  rememberLoadingIssue('accountant-a', 'loading-a', command);
  clearOtherActorLoadingIssues('accountant-b');
  assert.equal(storedLoadingIssue('accountant-b', 'loading-a'), undefined);
  assert.equal(entries.size, 0);
});

test('every trip sees the unresolved pre-upgrade command as receipt-only', t => {
  session(t);
  const command = { id: '64114da0-e0ce-4dbc-8188-9c963f004bda',
    recovery: { waybillId: 'old-waybill', invoiceId: 'old-invoice', reason: 'اصلاح اطلاعات راننده' } };
  rememberLoadingIssue('a', 'loading', command);
  for (const trip of ['one', 'two']) {
    const pending = pendingIssuesForTrip('a', 'loading', trip);
    assert.deepEqual(pending.receiptOnly, command);
    assert.equal(pending.tripCommand, undefined);
  }
  assert.equal(pendingIssuesForTrip('a', 'another', 'one').receiptOnly, undefined);
});

test('issuance and retries check the original receipt first and only resume the selected trip after resolution', t => {
  session(t);
  const old = { id: '64114da0-e0ce-4dbc-8188-9c963f004bda' };
  const trip = { id: 'a21a13f2-4e1f-48dc-95a0-008674eed554' };
  rememberLoadingIssue('a', 'loading', old);
  rememberLoadingIssue('a', '["loading","one"]', trip);
  for (const command of [old, trip]) {
    assert.deepEqual(loadingIssueAction('a', 'loading', 'one', command), {
      kind: 'receipt', storageId: 'loading', command: old,
    });
  }
  forgetLoadingIssue('a', 'loading', old.id);
  assert.deepEqual(loadingIssueAction('a', 'loading', 'one', old), {
    kind: 'receipt', storageId: '["loading","one"]', command: trip,
  });
  assert.deepEqual(loadingIssueAction('a', 'loading', 'one', trip), {
    kind: 'issue', storageId: '["loading","one"]', command: trip, queueTurnId: 'one',
  });
  assert.equal(pendingIssuesForTrip('a', 'loading', 'two').tripCommand, undefined);
});

test('a missing or mismatched receipt keeps the loading command pending until its exact receipt arrives', async t => {
  session(t);
  const old = { id: '64114da0-e0ce-4dbc-8188-9c963f004bda' };
  const invoice = { id: 'invoice', number: '42' };
  rememberLoadingIssue('a', 'loading', old);
  let result: unknown;
  const api = {
    async getLoadingDocumentIssueReceipt(loading: string, command: string) {
      assert.deepEqual([loading, command], ['loading', old.id]);
      if (!result) throw { response: { status: 404, data: { code: 'LOADING_ISSUE_RECEIPT_MISSING' } } };
      return { data: { data: result } };
    },
  };
  await assert.rejects(readLoadingIssueReceipt(api, 'loading', old));
  result = { status: 'ISSUED', commandId: 'other', invoice };
  await assert.rejects(readLoadingIssueReceipt(api, 'loading', old));
  assert.deepEqual(pendingIssuesForTrip('a', 'loading', 'two').receiptOnly, old);
  result = { status: 'ISSUED', commandId: old.id, invoice };
  assert.deepEqual(await readLoadingIssueReceipt(api, 'loading', old), invoice);
});

test('only an exact pending whole-loading command with one known trip can resume after a missing receipt', t => {
  session(t);
  const old = { id: '64114da0-e0ce-4dbc-8188-9c963f004bda',
    recovery: { waybillId: 'waybill', invoiceId: 'invoice', reason: 'اصلاح' } };
  rememberLoadingIssue('a', 'loading', old);
  const one = { loadingId: 'loading', queueTurnId: 'one' };
  const retry = (rows: {loadingId: string; queueTurnId?: string}[], command = old, missing = true) =>
    legacyRetryCommand('a', 'loading', command, missing, rows);
  assert.deepEqual(retry([one]), old);
  assert.equal(retry([one], old, false), undefined);
  assert.equal(retry([one], { ...old, recovery: { ...old.recovery, reason: 'changed' } }), undefined);
  assert.equal(retry([one], { ...old, id: 'another' }), undefined);
  assert.equal(retry([]), undefined);
  assert.equal(retry([one, { ...one, queueTurnId: 'two' }]), undefined);
  assert.equal(retry([one, { loadingId: 'loading' }]), undefined);
  assert.equal(retry([{ ...one, loadingId: 'other' }]), undefined);
  assert.deepEqual(storedLoadingIssue('a', 'loading'), old);
});
