import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Offline diagnostic only. The caller must isolate the process, credentials,
// network and working directory. vm supplies module bindings, not isolation.
const clock = Date.UTC(2026, 0, 1);
const phoneNumber = '09000000002';
const files = ['pending.json', 'claimed.json', 'receipt.json', 'sent.json'];

function fixture(head) {
  assert.match(head, /^[a-f0-9]{64}$/);
  const contractNumber = 'QA-' + head;
  const contract = { id: head, contractNumber, status: 'CANCELLED', partnerCaseId: null,
    customer: { isActive: true, cardDeletedAt: null,
      phoneNumbers: [{ number: phoneNumber, type: 'mobile', isActive: true, isPrimary: true }] } };
  const notice = { id: 'notice-' + head, contractId: head, contractNumber, customerId: 'customer-' + head,
    selectedPhone: null, status: 'PENDING', attemptCount: 0, availableAt: new Date(clock) };
  const attempt = { id: 'attempt-' + head, noticeId: notice.id, sequence: 1, phoneNumber, status: 'SENDING', completedAt: null, providerMessageId: null };
  return {
    'pending.json': { contract, notice, attempts: [] },
    'claimed.json': { contract, notice: { ...notice, status: 'SENDING', attemptCount: 1,
      lastAttemptAt: new Date(clock) }, attempts: [attempt] },
    'receipt.json': { head, phoneNumber, contractNumber, messageId: 404 },
    'sent.json': { contract, notice: { ...notice, status: 'SENT', attemptCount: 1,
      lastAttemptAt: new Date(clock), lastError: null, availableAt: new Date(clock + 120_000) },
      attempts: [{ ...attempt, status: 'SENT', completedAt: new Date(clock), providerMessageId: '404', error: null }] },
  };
}

function save(file, value) {
  fs.writeFileSync(file, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
}

function read(file, expected) {
  const stat = fs.lstatSync(file);
  assert.ok(stat.isFile() && stat.nlink === 1 && stat.size < 8192);
  const row = JSON.parse(fs.readFileSync(file, 'utf8'), (key, value) =>
    value !== null && ['availableAt', 'lastAttemptAt', 'completedAt'].includes(key) ? new Date(value) : value);
  assert.deepEqual(row, expected[file]);
  return row;
}

function verify(expected) {
  assert.deepEqual(fs.readdirSync('.').sort(), [...files].sort());
  for (const file of files) read(file, expected);
}

function loadWorker({ notice, policy, submission }, now, reject, assertSmsWorkerOwner) {
  function load(source, deps) {
    assert.equal(typeof source, 'string');
    const exports = {};
    const context = vm.createContext({ exports, now,
      require: name => deps.has(name) ? deps.get(name) : reject() },
      { codeGeneration: { strings: false, wasm: false } });
    vm.runInContext(`
      globalThis.Date = class extends Date {
        constructor(...args) { super(...(args.length ? args : [now])); }
        static now() { return now; }
      };
      (function(exports, require) {
        ${source}
      })(exports, require);`, context, { timeout: 1000 });
    return exports;
  }
  const helper = load(submission, new Map());
  assert.equal(typeof helper.smsSubmissionIsUnknown, 'function');
  const rules = load(policy, new Map([['./smsSubmission', helper]]));
  assert.equal(typeof rules.resolveCancellationRecipient, 'function');
  const disabled = new Proxy({ __esModule: true }, {
    get: (_, key) => key === '__esModule' ? true : reject(),
  });
  const worker = load(notice, new Map([
    ['./contractCancellationNoticePolicy', rules],
    ['./backgroundJobLifecycle', disabled], ['./recoveryRuntime', { assertSmsWorkerOwner }], ['./smsService', disabled],
    ['@prisma/client', { Prisma: { sql: (parts, ...values) => ({ text: parts.join('?'), values }) } }],
  ]));
  return worker.deliverContractCancellationNotice;
}

async function deliver(modules, expected, blue) {
  let failed = false;
  function reject() {
    failed = true;
    throw new Error('Unsupported offline worker operation');
  }
  function strictApi(api) {
    return new Proxy(api, {
      get(target, key) {
        if (!Object.hasOwn(target, key)) reject();
        const value = target[key];
        return typeof value === 'object' ? strictApi(value) : value;
      },
    });
  }
  const now = clock + (blue ? 86_400_000 : 0);
  let ownerChecks = 0;
  // Simulate ownership of this single in-process local gateway only.
  const run = loadWorker(modules, now, reject, () => {
    if (++ownerChecks === 1 && !active) return;
    step('checkOwner');
  });
  let transactions = 0;
  let submissions = 0;
  let active = false;
  let operations = [];
  function step(name, arg) {
    const next = operations.shift();
    if (!active || !next || next[0] !== name) reject();
    try { assert.deepEqual(structuredClone(arg), next[1]); }
    catch { reject(); }
  }
  const gateway = {
    sendContractCancellationMessage(input) {
      submissions++;
      step('submit', input);
      save('receipt.json', { head: expected['receipt.json'].head, ...input, messageId: 404 });
      return { success: true, messageId: 404 };
    },
  };
  const database = {
    async $transaction(work, options) {
      if (!ownerChecks || active || ++transactions > (blue ? 1 : 2)) reject();
      active = true;
      const submit = transactions === 2;
      assert.deepEqual(structuredClone(options), submit ? { timeout: 45_000 } : undefined);
      const state = read(blue ? 'sent.json' : submit ? 'claimed.json' : 'pending.json', expected);
      const { contract, notice, attempts } = state;
      const where = { id: notice.id };
      const lock = (table, id) => ['lock', { text: 'SELECT "id" FROM "' + table + '" WHERE "id" = ? FOR UPDATE', values: [id] }];
      const filter = submit ? {
        ...where, status: 'SENDING', attemptCount: 1,
        attempts: { some: { id: attempts[0].id, status: 'SENDING', completedAt: null, providerMessageId: null } },
      } : {
        ...where, status: { in: ['PENDING', 'RETRY', 'NEEDS_PHONE', 'NEEDS_SELECTION'] },
        attempts: { every: { status: { in: ['FAILED', 'SUPPRESSED'] }, providerMessageId: null, completedAt: { not: null } } },
        availableAt: { lte: new Date(now) },
      };
      operations = [
        ...submit ? [] : [['initial', { where }]],
        ['owner', { where: { id: contract.id }, select: { partnerCaseId: true } }],
        lock('sales_contracts', contract.id), lock('contract_cancellation_notices', notice.id),
        ['current', { where: filter }],
      ];
      if (!blue) {
        operations.push(['recipient', { where: { id: contract.id }, include: { customer: { include: { phoneNumbers: true } } } }]);
        if (submit) {
          operations.push(['checkOwner'], ['submit', { phoneNumber, contractNumber: contract.contractNumber }],
            ['complete', { where: { id: attempts[0].id }, data: { status: 'SENT', completedAt: new Date(clock),
              providerMessageId: '404', error: null } }],
            ['update', { where, data: { status: 'SENT', lastError: null, availableAt: new Date(clock + 120_000) } }]);
        } else {
          operations.push(['create', { data: { noticeId: notice.id, sequence: 1, phoneNumber, status: 'SENDING' } }],
            ['update', { where, data: { status: 'SENDING', attemptCount: 1, lastAttemptAt: new Date(clock) } }]);
        }
      }
      const result = await work(strictApi({
        $queryRaw(query) { step('lock', query); return [{ id: query.values[0] }]; },
        salesContract: { findUnique(query) {
          step(query.select ? 'owner' : 'recipient', query);
          return query.select ? { partnerCaseId: null } : structuredClone(contract);
        } },
        contractCancellationNotice: {
          findUnique(query) {
            const q = query.where;
            if (!q.status) {
              step('initial', query);
              return structuredClone(notice);
            }
            step('current', query);
            const { some, every } = q.attempts;
            const matches = some
              ? q.status === notice.status && q.attemptCount === notice.attemptCount &&
                attempts.some(row => Object.entries(some).every(([key, value]) => row[key] === value))
              : q.status.in.includes(notice.status) && notice.availableAt <= q.availableAt.lte &&
                attempts.every(row => every.status.in.includes(row.status) &&
                  row.providerMessageId === every.providerMessageId && row.completedAt !== every.completedAt.not);
            return matches ? structuredClone(notice) : null;
          },
          update(query) { step('update', query); return structuredClone(Object.assign(notice, query.data)); },
        },
        contractCancellationNoticeAttempt: {
          create(query) {
            step('create', query);
            attempts.push({ id: 'attempt-' + contract.id, completedAt: null, providerMessageId: null, ...query.data });
            return structuredClone(attempts[0]);
          },
          update(query) { step('complete', query); return structuredClone(Object.assign(attempts[0], query.data)); },
        },
      }));
      if (failed || operations.length) reject();
      if (!blue) save(submit ? 'sent.json' : 'claimed.json', state);
      active = false;
      return result;
    },
  };
  await run(strictApi(database), expected['pending.json'].notice.id, strictApi(gateway));
  assert.ok(!failed && !active && transactions === (blue ? 1 : 2) && submissions === (blue ? 0 : 1));
  verify(expected);
}

export async function recordGreen(greenModules, head) {
  const expected = fixture(head);
  assert.deepEqual(fs.readdirSync('.'), []);
  save('pending.json', expected['pending.json']);
  await deliver(greenModules, expected, false);
}

export async function readBlue(blueModules, head) {
  const expected = fixture(head);
  verify(expected);
  await deliver(blueModules, expected, true);
  const { attempts, notice } = read('sent.json', expected);
  return { attempts: attempts.length, receipts: 1, status: notice.status, head, productionAdmission: false };
}
