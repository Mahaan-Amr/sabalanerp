import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateDirectoryReader } from './lib/customer-allocation-controller.mjs';
import { verifySepidarPartyEffectiveDateEvidence } from './lib/sepidar-party-effective-date-evidence.mjs';
import { applySepidarPartyEffectiveDates } from './lib/sepidar-party-effective-date-transaction.mjs';

const approved = Object.freeze({
  preparationSha256: '6001affcc2cbdd25153aeea61e866227a50bcc0154d839f265ebe281ae83e12d',
  approvalSha256: 'e3d22932d66d903368a07009e3ede496ef207149eb2b46e607ea31960ab3a40c',
  captureSha256: 'a91f1843adfd446ccac1f284e743906074f2457b202671f1bf6730f725f44473',
  replySha256: '73323c6c75e4836c6136f828ea840aab78514735b997802e809d7cd26ed77b18',
  planSha256: '6f239f8a48343eead8986a90b616cec093520d9bf43d7f7c125be7a4d1c46cb3',
  accountantId: 'cmww3g1sa028gpe7mz7xoy320',
  ticket: 'SUP-20261128-A98D35',
  ticketId: 'cmx027l1100xu5peqt9nr16cd',
});

const refuse = () => { throw new Error('SEPIDAR_OPENING_PARTY_DATE_RELEASE_REFUSED'); };
const sha256 = /^[a-f0-9]{64}$/;
const deploymentKey = /^[a-zA-Z0-9_-]{1,160}$/;
const byteLimit = 4 * 1024 * 1024;
const files = {
  preparation: 'preparation.json',
  approval: 'accounting-approval.json',
  capture: 'captured.json',
  reply: 'accountant-reply.json',
  plan: 'date-change-plan.json',
};
const loadEvidence = directory => {
  const read = privateDirectoryReader(directory);
  return Object.fromEntries(Object.entries(files).map(([key, name]) => [key, read(name, byteLimit)]));
};

export async function runSepidarPartyEffectiveDateRelease({ client, bytes, pinned, ...boundary }) {
  const evidence = verifySepidarPartyEffectiveDateEvidence(bytes, pinned);
  return applySepidarPartyEffectiveDates(client, { ...boundary, evidence, pins: pinned });
}

async function applyForControlContainer() {
  const { DEPLOYMENT_ID: deploymentId, DEPLOYMENT_RELEASE_ID: releaseId, DEPLOYMENT_TARGET_COMMIT: targetCommit,
    DEPLOYMENT_LEASE_TOKEN: leaseToken, DEPLOYMENT_OWNER: owner, DEPLOYMENT_MODE, DEPLOYMENT_PHASE,
    BACKEND_RUNTIME_ROLE, RECOVERY_COORDINATION_DIR, DATABASE_URL } = process.env;
  if (process.getuid?.() !== 0 || DEPLOYMENT_MODE !== 'release' || DEPLOYMENT_PHASE !== 'MIGRATIONS_APPLIED'
    || BACKEND_RUNTIME_ROLE !== 'control' || !deploymentKey.test(deploymentId ?? '') || !deploymentKey.test(releaseId ?? '')
    || !/^[a-f0-9]{40}$/.test(targetCommit ?? '') || !sha256.test(leaseToken ?? '') || !owner?.trim()
    || RECOVERY_COORDINATION_DIR !== '/app/recovery-coordination'
    || readFileSync('/app/.allocation-build-commit', 'utf8').trim() !== targetCommit) refuse();

  const connection = new URL(DATABASE_URL);
  if (!['postgres:', 'postgresql:'].includes(connection.protocol) || connection.host !== 'postgres:5432'
    || !connection.username || !connection.password || !/^\/[a-zA-Z0-9_]+$/.test(connection.pathname)
    || connection.hash || [...connection.searchParams.keys()].some(key =>
      !['schema', 'connection_limit', 'pool_timeout', 'application_name'].includes(key))) refuse();
  connection.search = '';
  const { readCanonicalCheckpointMetadata, checkpointMetadataTransport } =
    await import('/app/dist/services/deploymentCheckpointMetadataIdentity.js');
  const markerPath = path.join(RECOVERY_COORDINATION_DIR, 'deployment-maintenance.json');
  const checkpointPath = path.join(RECOVERY_COORDINATION_DIR, 'deployment-checkpoint.json');
  const checkpointBytes = readFileSync(checkpointPath);
  const { metadata: checkpoint, sha256: checkpointMetadataSha256 } = readCanonicalCheckpointMetadata(JSON.parse(checkpointBytes));
  if (checkpoint.deploymentId !== deploymentId || checkpoint.releaseId !== releaseId || checkpoint.targetCommit !== targetCommit
    || checkpoint.localVerified !== true || checkpoint.localRestoreVerified !== true || checkpoint.remoteVerified !== true
    || checkpoint.captureMethod !== 'PROTECTED_MAINTENANCE_COMPLETE' || !sha256.test(checkpoint.checksum ?? '')
    || checkpoint.sourceDatabase?.name !== connection.pathname.slice(1)) refuse();
  const verifyMaintenance = () => {
    const marker = JSON.parse(readFileSync(markerPath, 'utf8'));
    return marker.deploymentId === deploymentId && marker.releaseId === releaseId
      && checkpointBytes.equals(readFileSync(checkpointPath));
  };
  if (!verifyMaintenance()) refuse();

  const bytes = loadEvidence('/run/deployment-secrets/sepidar-party-date-evidence');
  verifySepidarPartyEffectiveDateEvidence(bytes, approved);
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: connection.toString(), application_name: 'sabalanerp-deployment',
    connectionTimeoutMillis: 5_000, query_timeout: 22_000 });
  try {
    await client.connect();
    const result = await runSepidarPartyEffectiveDateRelease({ client, bytes, pinned: approved, checkpoint, checkpointMetadataSha256,
      identity: { deploymentId, releaseId, targetCommit, leaseToken, owner }, verifyMaintenance,
      hashCheckpoint: metadata => checkpointMetadataTransport(metadata).canonicalMetadataSha256 });
    process.stdout.write(result.dateChangePlanSha256 + '\n');
  } finally {
    await client.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [mode, ...args] = process.argv.slice(2);
    if (mode === 'preflight' && args.length === 2) {
      const [effectiveDateDirectory, enrollmentDirectory] = args;
      const bytes = loadEvidence(effectiveDateDirectory);
      const enrollment = privateDirectoryReader(enrollmentDirectory);
      if (!bytes.preparation.equals(enrollment(files.preparation, byteLimit))
        || !bytes.approval.equals(enrollment(files.approval, byteLimit))) refuse();
      verifySepidarPartyEffectiveDateEvidence(bytes, approved);
    } else if (mode === 'apply' && args.length === 0) {
      await applyForControlContainer();
    } else refuse();
  } catch (error) {
    const message = /^SEPIDAR_OPENING_PARTY_DATE_[A-Z_]+$/.test(error?.message) ? error.message
      : 'SEPIDAR_OPENING_PARTY_DATE_RELEASE_REFUSED';
    process.stderr.write(message + '\n');
    process.exitCode = 1;
  }
}
