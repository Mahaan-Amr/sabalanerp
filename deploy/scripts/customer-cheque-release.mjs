import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateDirectoryReader } from './lib/customer-allocation-controller.mjs';
import { canonicalGoPayload } from './lib/customer-allocation-go-manifest.mjs';
import { validatePreservationJournal } from './preserved-clamav.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const commit = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const exact = (object, fields) => object && Object.keys(object).length === fields.length
  && fields.every(field => Object.hasOwn(object, field));
const images = value => exact(value, ['backend', 'frontend', 'inquiry'])
  && Object.values(value).every(id => /^sha256:[a-f0-9]{64}$/.test(id));
const requireProof = condition => {
  if (!condition) throw new Error('CUSTOMER_CHEQUE_QUALIFICATION_REJECTED');
};
const identity = ['buildCommit', 'retainedCommit', 'candidateImages', 'retainedImages', 'migrationSha256'];
const evidenceFiles = {
  populatedMigration: 'populated-migration.json',
  retainedRollback: 'retained-rollback.json',
  lifecycleAfterClosure: 'lifecycle-after-closure.json',
};
const evidenceChecks = {
  populatedMigration: ['populated-migration', ['populatedMigration', 'receiptReadback', 'instrumentReadback', 'ledgerReadback']],
  retainedRollback: ['retained-rollback', ['currentDataRollback', 'receiptReadback', 'instrumentReadback', 'ledgerReadback']],
  lifecycleAfterClosure: ['lifecycle-after-closure', ['intakeClosed', 'coordinatedLifecycle', 'ledgerReadback']],
};

export function verifyCustomerChequeQualification(envelope, expected, approver, readEvidence) {
  requireProof(exact(envelope, ['payload', 'signature']));
  const { payload, signature } = envelope;
  requireProof(exact(payload, ['format', 'keyId', ...identity, 'receipt', 'lifecycle', 'evidence'])
    && payload.format === 'sabalan-customer-cheque-qualification/v1'
    && typeof payload.keyId === 'string' && payload.keyId.length > 0 && payload.keyId === approver.keyId
    && approver.publicKey?.asymmetricKeyType === 'ed25519'
    && [payload.buildCommit, payload.retainedCommit].every(commit)
    && [payload.candidateImages, payload.retainedImages].every(images)
    && hash(payload.migrationSha256)
    && identity.every(key => canonicalGoPayload(payload[key]) === canonicalGoPayload(expected[key]))
    && typeof payload.receipt === 'boolean' && payload.lifecycle === true
    && exact(payload.evidence, Object.keys(evidenceFiles)) && Object.values(payload.evidence).every(hash)
    && typeof signature === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(signature));
  const canonical = Buffer.from(canonicalGoPayload(payload));
  requireProof(verify(null, canonical, approver.publicKey, Buffer.from(signature, 'base64')));
  for (const [field, [kind, checks]] of Object.entries(evidenceChecks)) {
    const bytes = readEvidence(field);
    requireProof(sha256(bytes) === payload.evidence[field]);
    let evidence;
    try { evidence = JSON.parse(bytes); } catch { requireProof(false); }
    requireProof(exact(evidence, ['format', ...identity, 'checks'])
      && evidence.format === 'sabalan-customer-cheque-' + kind + '/v1'
      && identity.every(key => canonicalGoPayload(evidence[key]) === canonicalGoPayload(payload[key]))
      && exact(evidence.checks, checks) && checks.every(check => evidence.checks[check] === true));
  }
  return { receipt: payload.receipt, lifecycle: payload.lifecycle, manifestSha256: sha256(canonical) };
}

function qualify([evidenceDirectory, authorityDirectory, approverSha256, qualificationSha256, buildCommit,
  backend, frontend, inquiry, previousRuntimeJson, retainedBackend, retainedFrontend, retainedInquiry, migrationSha256]) {
  requireProof(evidenceDirectory !== authorityDirectory && hash(approverSha256) && hash(qualificationSha256));
  const evidence = privateDirectoryReader(evidenceDirectory);
  const authority = privateDirectoryReader(authorityDirectory);
  const { keyId, publicKeyPem } = JSON.parse(authority('approver.json', 16 * 1024));
  requireProof(sha256(publicKeyPem) === approverSha256);
  const qualification = evidence('qualification.json', 64 * 1024);
  requireProof(sha256(qualification) === qualificationSha256);
  const envelope = JSON.parse(qualification);
  const previous = JSON.parse(previousRuntimeJson);
  return verifyCustomerChequeQualification(envelope, {
    buildCommit, retainedCommit: previous.PERFORMANCE_RELEASE_COMMIT,
    candidateImages: { backend, frontend, inquiry },
    retainedImages: { backend: retainedBackend, frontend: retainedFrontend, inquiry: retainedInquiry },
    migrationSha256,
  }, { keyId, publicKey: createPublicKey(publicKeyPem) }, field => evidence(evidenceFiles[field], 16 * 1024));
}

function verifyStarted(containers, image, buildCommit, releaseId) {
  requireProof(commit(buildCommit) && typeof releaseId === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(releaseId)
    && /^sha256:[a-f0-9]{64}$/.test(image) && containers.length === 1);
  const [backend] = containers;
  requireProof(backend.State.Running && backend.Image === image
    && backend.Config.Labels['com.docker.compose.project'] === 'sabalanerp'
    && backend.Config.Labels['com.docker.compose.service'] === 'backend');
  for (const [key, value] of [['APP_COMMIT', buildCommit], ['DEPLOYMENT_RELEASE_ID', releaseId]]) {
    const observed = backend.Config.Env.filter(entry => entry.startsWith(key + '='));
    requireProof(observed.length === 1 && observed[0] === key + '=' + value);
  }
}

function verifyRetained(containers, sessionPath, deploymentId) {
  const session = JSON.parse(readFileSync(sessionPath, 'utf8'));
  const entries = readFileSync(join(dirname(sessionPath), 'active-deployment.jsonl'), 'utf8');
  const prepared = validatePreservationJournal(entries.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)));
  const { rollbackRuntimeBackendImage, rollbackRuntimeCommit, rollbackRuntimeReleaseId } = prepared.details;
  requireProof(prepared.event === 'deployment-prepared' && prepared.deploymentId === deploymentId
    && session.deploymentId === deploymentId && session.rollbackReleaseSet.backend === rollbackRuntimeBackendImage
    && session.rollbackPerformanceEnvironment?.PERFORMANCE_RELEASE_COMMIT === rollbackRuntimeCommit
    && session.rollbackPerformanceEnvironment?.DEPLOYMENT_RELEASE_ID === rollbackRuntimeReleaseId);
  verifyStarted(containers, rollbackRuntimeBackendImage, rollbackRuntimeCommit, rollbackRuntimeReleaseId);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [mode, ...args] = process.argv.slice(2);
    if (mode === 'verify-started' || mode === 'verify-retained') {
      requireProof(args.length === (mode === 'verify-started' ? 3 : 2));
      const containers = JSON.parse(readFileSync(0, 'utf8'));
      if (mode === 'verify-started') verifyStarted(containers, ...args);
      else verifyRetained(containers, ...args);
    } else {
      process.stdout.write(JSON.stringify(qualify([mode, ...args])));
    }
  } catch {
    process.stderr.write('CUSTOMER_CHEQUE_QUALIFICATION_REJECTED\n');
    process.exitCode = 1;
  }
}
