import { closeSync, fsyncSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { privateDirectoryReader } from './lib/customer-allocation-controller.mjs';
import { readSepidarOpeningEvidence } from './lib/sepidar-opening-controller.mjs';
import { postApprovedSepidarOpeningBatch } from './lib/sepidar-opening-posting.mjs';

const reject = () => { throw new Error('SEPIDAR_OPENING_NATIVE_POSTING_REFUSED'); };
const approvedAccountant = 'cmww3g1sa028gpe7mz7xoy320';
let receipt;
let disconnect;
try {
  const { values } = parseArgs({ options: {
    evidence: { type: 'string' }, 'qualification-sha256': { type: 'string' },
    receipt: { type: 'string' }, apply: { type: 'boolean' },
  } });
  if (process.getuid?.() !== 0 || process.env.BACKEND_RUNTIME_ROLE !== 'control'
    || values.evidence !== '/sepidar-post-evidence'
    || !/^[a-f0-9]{64}$/.test(values['qualification-sha256'] ?? '')
    || Boolean(values.apply) !== Boolean(values.receipt)) reject();
  if (values.receipt) {
    if (path.dirname(values.receipt) !== '/sepidar-post-receipts'
      || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,155}$/.test(path.basename(values.receipt))) reject();
    privateDirectoryReader('/sepidar-post-receipts');
  }
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.host !== 'postgres:5432'
    || decodeURIComponent(url.username) !== 'sabalan_application_runtime' || !url.password
    || url.hash || !/^\/[A-Za-z0-9_]+$/.test(url.pathname) || url.searchParams.has('options')) reject();

  const proofBytes = readFileSync(0);
  if (proofBytes.length > 16 * 1024) reject();
  const hostProof = JSON.parse(proofBytes);
  const releaseId = process.env.DEPLOYMENT_RELEASE_ID;
  const buildCommit = readFileSync('/app/.allocation-build-commit', 'utf8').trim();
  if (buildCommit !== hostProof.buildCommit || releaseId !== hostProof.releaseId) reject();

  const read = privateDirectoryReader(values.evidence);
  const evidence = readSepidarOpeningEvidence(read, {
    accounting57: true, approvalKeySha256: 'none', qualificationSha256: values['qualification-sha256'],
  });
  evidence.accountingAdmission = JSON.parse(read('accounting-admission.json', 4 * 1024 * 1024));
  if (evidence.qualification.buildCommit !== buildCommit
    || evidence.qualification.commands.length !== 57 || evidence.qualification.commands.some(line => line.actorId !== approvedAccountant)
    || evidence.accountingAuthority.authority !== 'sabalan-accounting-ticket:SUP-20261128-A98D35') reject();
  const execution = {
    execution: 'native-protected-host', executedBy: 'system:sepidar-opening',
    authorizedBy: approvedAccountant, authority: evidence.accountingAuthority.authority,
    releaseId, deploymentId: hostProof.deploymentId, manifestSha256: evidence.accountingAdmission.manifestSha256,
  };
  const { prisma, disconnectDatabase } = await import('/app/dist/lib/prisma.js');
  disconnect = disconnectDatabase;
  const { createSepidarNativeCustomerPostingGateway } = await import('/app/dist/services/sepidarNativeCustomerPosting.js');
  const gateway = await createSepidarNativeCustomerPostingGateway(prisma, {
    source: read('source.json', 4 * 1024 * 1024), execution,
    bookId: evidence.qualification.bookId, basisAt: evidence.qualification.basisAt,
    counterAccountId: evidence.qualification.counterAccountId,
  });
  if (values.receipt) {
    receipt = openSync(values.receipt, 'wx', 0o600);
    const directory = openSync('/sepidar-post-receipts', 'r');
    try { fsyncSync(directory); }
    finally { closeSync(directory); }
  }
  const record = row => {
    if (receipt === undefined) return;
    writeFileSync(receipt, JSON.stringify(row) + '\n');
    fsyncSync(receipt);
  };
  const result = await postApprovedSepidarOpeningBatch({
    evidence, hostProof, gateway, record, execution: { ...execution, buildCommit }, apply: values.apply,
  });
  record({ status: 'SUMMARY', ...result });
  process.stdout.write(JSON.stringify(result) + '\n');
} catch (error) {
  const message = /^SEPIDAR_OPENING_[A-Z_]+$/.test(error?.message) ? error.message : 'SEPIDAR_OPENING_NATIVE_POSTING_REFUSED';
  process.stderr.write(message + '\n');
  process.exitCode = 1;
} finally {
  if (receipt !== undefined) closeSync(receipt);
  await disconnect?.();
}
