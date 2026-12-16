import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalGoPayload } from './lib/customer-allocation-go-manifest.mjs';
import { validatePreservationJournal } from './preserved-clamav.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const commit = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const image = value => /^sha256:[a-f0-9]{64}$/.test(value);
const runtimeReleaseId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(value);
const requireProof = condition => {
  if (!condition) throw new Error('CUSTOMER_CHEQUE_RELEASE_UNPROVEN');
};

function prepareAdmission(mode, previousScope, migrationSha256, {
  DEPLOYMENT_ID: deploymentId, DEPLOYMENT_RELEASE_ID: releaseId, DEPLOYMENT_TARGET_COMMIT: buildCommit,
  DEPLOYMENT_BACKEND_IMAGE: backend, DEPLOYMENT_FRONTEND_IMAGE: frontend, DEPLOYMENT_INQUIRY_IMAGE: inquiry,
  DEPLOYMENT_PREVIOUS_PERFORMANCE_ENVIRONMENT: previousRuntimeJson,
  DEPLOYMENT_PREVIOUS_BACKEND_IMAGE: retainedBackend, DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE: retainedFrontend,
  DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE: retainedInquiry,
  DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY: target = 'legacy-inquiry',
  DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY: retained = 'legacy-inquiry',
}) {
  requireProof(['ordinary', 'continuity', 'lifecycle-only'].includes(mode)
    && ['CLOSED', 'LIFECYCLE', 'RECEIPT'].includes(previousScope));
  if (mode === 'continuity' && previousScope === 'CLOSED') return undefined;
  requireProof(mode !== 'lifecycle-only' || previousScope !== 'CLOSED');

  const previous = JSON.parse(previousRuntimeJson);
  const retainedCommit = previous.PERFORMANCE_RELEASE_COMMIT;
  const retainedReleaseId = previous.DEPLOYMENT_RELEASE_ID;
  function releaseImages(topology, backend, frontend, inquiry) {
    if (topology === 'erp-only') {
      requireProof(inquiry === '');
      return { backend, frontend };
    }
    requireProof(topology === 'legacy-inquiry');
    return { backend, frontend, inquiry };
  }
  requireProof(retained !== 'erp-only' || target === 'erp-only');
  const candidateImages = releaseImages(target, backend, frontend, inquiry);
  const retainedImages = releaseImages(retained, retainedBackend, retainedFrontend, retainedInquiry);
  requireProof(runtimeReleaseId(releaseId) && deploymentId === 'deploy-' + releaseId
    && runtimeReleaseId(retainedReleaseId) && releaseId !== retainedReleaseId
    && [buildCommit, retainedCommit].every(commit) && hash(migrationSha256)
    && [...Object.values(candidateImages), ...Object.values(retainedImages)].every(image));

  const receipt = mode === 'ordinary' || (mode === 'continuity' && previousScope === 'RECEIPT');
  const manifest = {
    ...(target === 'erp-only'
      ? { format: 'sabalan-customer-cheque-protected-release/v2', target, retained }
      : { format: 'sabalan-customer-cheque-protected-release/v1' }),
    mode, previousScope, deploymentId, releaseId, buildCommit, retainedCommit, retainedReleaseId,
    candidateImages, retainedImages, migrationSha256, receipt, lifecycle: true,
  };
  return { receipt, lifecycle: true, manifestSha256: sha256(canonicalGoPayload(manifest)) };
}

function verifyStarted(containers, image, buildCommit, releaseId) {
  requireProof(commit(buildCommit) && runtimeReleaseId(releaseId)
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
    } else if (mode === 'prepare-admission') {
      requireProof(args.length === 3);
      const admission = prepareAdmission(...args, process.env);
      if (admission) process.stdout.write(JSON.stringify(admission));
    } else {
      requireProof(false);
    }
  } catch {
    process.stderr.write('CUSTOMER_CHEQUE_RELEASE_UNPROVEN\n');
    process.exitCode = 1;
  }
}
