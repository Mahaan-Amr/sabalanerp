import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrationCatalogSha256 } from './customer-allocation-release.mjs';
import { privateDirectoryReader } from './lib/customer-allocation-controller.mjs';
import { canonicalGoPayload } from './lib/customer-allocation-go-manifest.mjs';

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

export function verifyCustomerChequeQualification(envelope, expected, approver) {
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
  return { receipt: payload.receipt, lifecycle: payload.lifecycle, manifestSha256: sha256(canonical) };
}

function qualify([evidenceDirectory, authorityDirectory, approverSha256, qualificationSha256, buildCommit,
  backend, frontend, inquiry, previousRuntimeJson, retainedBackend, retainedFrontend, retainedInquiry]) {
  requireProof(evidenceDirectory !== authorityDirectory && hash(approverSha256) && hash(qualificationSha256));
  const evidence = privateDirectoryReader(evidenceDirectory);
  const authority = privateDirectoryReader(authorityDirectory);
  const { keyId, publicKeyPem } = JSON.parse(authority('approver.json', 16 * 1024));
  requireProof(sha256(publicKeyPem) === approverSha256);
  const qualification = evidence('qualification.json', 64 * 1024);
  requireProof(sha256(qualification) === qualificationSha256);
  const envelope = JSON.parse(qualification);
  const previous = JSON.parse(previousRuntimeJson);
  const result = verifyCustomerChequeQualification(envelope, {
    buildCommit, retainedCommit: previous.PERFORMANCE_RELEASE_COMMIT,
    candidateImages: { backend, frontend, inquiry },
    retainedImages: { backend: retainedBackend, frontend: retainedFrontend, inquiry: retainedInquiry },
    migrationSha256: migrationCatalogSha256('backend/prisma/migrations'),
  }, { keyId, publicKey: createPublicKey(publicKeyPem) });
  for (const [field, file] of Object.entries(evidenceFiles)) {
    requireProof(sha256(evidence(file, 8 * 1024 * 1024)) === envelope.payload.evidence[field]);
  }
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [mode, ...args] = process.argv.slice(2);
    if (mode === 'verify-started') {
      const [image, buildCommit, releaseId] = args;
      const containers = JSON.parse(readFileSync(0, 'utf8'));
      requireProof(args.length === 3 && commit(buildCommit) && /^[a-zA-Z0-9_-]{1,160}$/.test(releaseId)
        && /^sha256:[a-f0-9]{64}$/.test(image) && containers.length === 1);
      const [backend] = containers;
      requireProof(backend.State.Running && backend.Image === image
        && backend.Config.Labels['com.docker.compose.project'] === 'sabalanerp'
        && backend.Config.Labels['com.docker.compose.service'] === 'backend'
        && backend.Config.Env.filter(value => value.startsWith('APP_COMMIT=')).join('') === 'APP_COMMIT=' + buildCommit
        && backend.Config.Env.filter(value => value.startsWith('DEPLOYMENT_RELEASE_ID=')).join('') === 'DEPLOYMENT_RELEASE_ID=' + releaseId);
    } else {
      process.stdout.write(JSON.stringify(qualify([mode, ...args])));
    }
  } catch {
    process.stderr.write('CUSTOMER_CHEQUE_QUALIFICATION_REJECTED\n');
    process.exitCode = 1;
  }
}
