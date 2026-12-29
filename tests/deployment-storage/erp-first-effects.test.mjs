import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recordGreen, readBlue } from '../../deploy/scripts/erp-first-effects.mjs';

// Synthetic CommonJS only. Archive modules run exclusively in the isolated host diagnostic.
const head = 'a'.repeat(64);
const modules = {
  submission: 'exports.smsSubmissionIsUnknown = result => !result.success;',
  policy: `
    exports.resolveCancellationRecipient = customer => customer.phoneNumbers[0].number;
    exports.classify = require('./smsSubmission').smsSubmissionIsUnknown;
  `,
  notice: `
    const { Prisma } = require('@prisma/client');
    const policy = require('./contractCancellationNoticePolicy');
    const { assertSmsWorkerOwner } = require('./recoveryRuntime');
    const sms = require('./smsService');
    exports.deliverContractCancellationNotice = async (db, id, gateway = sms.default) => {
      assertSmsWorkerOwner();
      let attempt;
      for (const submit of [false, true]) {
        const where = { id };
        const notice = await db.$transaction(async tx => {
          const notices = tx.contractCancellationNotice;
          const attempts = tx.contractCancellationNoticeAttempt;
          const initial = submit ? prior : await notices.findUnique({ where });
          const owner = { id: initial.contractId };
          await tx.salesContract.findUnique({ where: owner, select: { partnerCaseId: true } });
          await tx.$queryRaw(Prisma.sql(['SELECT "id" FROM "sales_contracts" WHERE "id" = ', ' FOR UPDATE'], owner.id));
          await tx.$queryRaw(Prisma.sql(['SELECT "id" FROM "contract_cancellation_notices" WHERE "id" = ', ' FOR UPDATE'], id));
          const current = await notices.findUnique({ where: submit ? {
            id, status: 'SENDING', attemptCount: attempt.sequence, attempts: { some: {
              id: attempt.id, status: 'SENDING', completedAt: null, providerMessageId: null } },
          } : {
            id, status: { in: ['PENDING', 'RETRY', 'NEEDS_PHONE', 'NEEDS_SELECTION'] },
            attempts: { every: { status: { in: ['FAILED', 'SUPPRESSED'] }, providerMessageId: null, completedAt: { not: null } } },
            availableAt: { lte: new Date() },
          } });
          if (!current) return;
          const sale = await tx.salesContract.findUnique({ where: owner, include: { customer: { include: { phoneNumbers: true } } } });
          const phoneNumber = policy.resolveCancellationRecipient(sale.customer);
          if (!submit) {
            attempt = await attempts.create({ data: { noticeId: id, sequence: 1, phoneNumber, status: 'SENDING' } });
            await notices.update({ where, data: { status: 'SENDING', attemptCount: 1, lastAttemptAt: new Date() } });
          } else {
            assertSmsWorkerOwner();
            const result = await gateway.sendContractCancellationMessage({ phoneNumber, contractNumber: sale.contractNumber });
            if (policy.classify(result)) throw Error();
            await attempts.update({ where: { id: attempt.id }, data: {
              status: 'SENT', completedAt: new Date(), providerMessageId: String(result.messageId), error: null } });
            await notices.update({ where, data: {
              status: 'SENT', lastError: null, availableAt: new Date(Date.now() + 120000) } });
          }
          return current;
        }, submit ? { timeout: 45000 } : undefined);
        if (!notice) return;
        var prior = notice;
      }
    };
  `,
};

function scratch(t) {
  const cwd = process.cwd();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'offline-worker-'));
  t.after(() => {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  process.chdir(dir);
}

test('Green persists one claim, receipt and completion, Blue reopens twice', async t => {
  scratch(t);
  await recordGreen(modules, head);
  await assert.rejects(recordGreen(modules, head));
  await assert.rejects(readBlue(modules, 'b'.repeat(64)));
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await readBlue(modules, head),
      { attempts: 1, receipts: 1, status: 'SENT', head, productionAdmission: false });
  }
  fs.appendFileSync('receipt.json', 'x');
  await assert.rejects(readBlue(modules, head));
});

test('rejects swallowed duplicates, weakened predicates and idle readers', async t => {
  scratch(t);
  await recordGreen(modules, head);
  for (const notice of [
    modules.notice.replace('if (!current) return;', 'if (!current) { try { gateway.sendContractCancellationMessage({}); } catch {} return; }'),
    modules.notice.replace('const notices =', 'try { tx.unsupported(); } catch {} const notices ='),
    modules.notice.replace("'PENDING'", "'SENT'"),
    'exports.deliverContractCancellationNotice = async () => {};',
  ]) await assert.rejects(readBlue({ ...modules, notice }, head));
});

test('rejects unapproved imports and invalid keys', async t => {
  scratch(t);
  await assert.rejects(recordGreen(modules, '../'));
  await assert.rejects(recordGreen({ ...modules, notice: "require('node:fs')" }, head), /Unsupported/);
});
