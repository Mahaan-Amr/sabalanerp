import { createHash } from 'node:crypto';
import { enrollmentWorker } from './erp-enrolled-cut.mjs';
import { validatePreservationJournal } from './preserved-clamav.mjs';
import { isDeepStrictEqual as same } from 'node:util';
import { validateMaintenanceResume } from '../../backend/scripts/maintenance-image-binding.mjs';
import { validateInstalledApplicationGraph } from './prebuilt-release-plan.mjs';

const failure = () => new Error('BIOMETRIC_WORKER_CANDIDATE_INPUT_UNPROVEN');
function check(value) {
  if (!value) throw failure();
}

// Called under the installation owner's guard. record is the saved Maintenance
// record, worker is prepareInstallationReaders' standalone projection, and
// image is the observed target image, never the stopped predecessor's Config.
export function candidateWorkerComposeInputs({ session, rows, request, pin }, record, worker, image) {
  return composeInputs({session, rows, request, pin}, record, worker, image, false);
}

// Private release owner only. Do not synthesize an installation request.
export function releaseWorkerComposeInputs(context, record, worker, image, previous) {
  const {session, rows, pin} = context;
  validatePreservationJournal(rows);
  const beat = rows.at(-1);
  const transitions = rows.filter(row => row.event === 'phase-transition');
  const start = transitions.at(-1);
  check(session.phase === 'RELEASE_STARTED' && session.bootstrap === false &&
    start.phase === session.phase && transitions.at(-2)?.phase === 'MIGRATIONS_APPLIED' &&
    transitions.filter(row => row.phase === session.phase).length === 1 &&
    Date.parse(start.at) <= Date.parse(beat.at) &&
    rows.every(row => row.deploymentId === session.deploymentId &&
      !['ROLLBACK_STARTED', 'TRAFFIC_OPENED', 'GATES_PASSED'].includes(row.phase)) &&
    rows[start.sequence - 1] === start && start.sequence < rows.length &&
    rows.slice(start.sequence).every(row => row.event === 'lease-heartbeat' && row.phase === session.phase) &&
    Date.parse(beat.at) <= Date.now() && Date.parse(beat.details.leaseExpiresAt) > Date.now() + 30000);
  const entries = rows.filter(row => row.event === 'biometric-reader-inventory');
  check(entries.length === 1 && entries[0].phase === 'TRAFFIC_BLOCKED');
  const {inventory, inventorySha256} = entries[0].details;
  const old = enrollmentWorker(inventory);
  const carriers = inventory.carriers.filter(item => item.service === 'backend');
  check(createHash('sha256').update(JSON.stringify(inventory)).digest('hex') === inventorySha256 &&
    inventory.deploymentId === session.deploymentId && inventory.releaseId === session.releaseId &&
    inventory.targetCommit === session.targetCommit && inventory.maintenanceSha256 === session.maintenanceImages.planSha256 &&
    inventory.candidateBackend === session.controlImage && worker.image === session.controlImage &&
    worker.socket === pin.socketDirectory && image.Id === worker.image &&
    carriers.length === 1 && same(carriers[0], worker.predecessor) &&
    carriers[0].activeClaimSha256 === inventory.priorWorker && carriers[0].image === old.image &&
    Object.isFrozen(previous) && previous.containerId === carriers[0].id &&
    previous.backendImage === old.image && previous.sourceCommit === old.commit &&
    /^[a-f0-9]{64}$/.test(previous.configHash) && !Object.hasOwn(session, 'preservedClamav') &&
    !session.rollbackReleaseSet.clamav);
  return composeInputs(context, record, worker, image, true);
}

function composeInputs({session, rows, request, pin}, record, worker, image, release) {
  try {
    const binding = validateMaintenanceResume(session, rows[0], record, session.maintenanceImages);
    if (!release) {
      check(binding.planSha256 === request.maintenanceSha256 &&
        ((request.command === 'installation-stage' && request.phase === 'MUTATION_STARTED') ||
          (request.command === 'installation-drain' && request.phase === 'TRAFFIC_BLOCKED')) &&
        session.phase === request.phase && session.deploymentId === request.deploymentId &&
        session.releaseId === request.releaseId && session.targetCommit === request.targetCommit);
    }
    check(binding.format === 'sabalan-maintenance-image-binding/v2' && session.bootstrap === false &&
      session.deploymentId === 'deploy-' + session.releaseId &&
      typeof session.releaseId === 'string' && /^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release$/.test(session.releaseId) &&
      session.previousApplicationTopology === 'erp-only' && session.targetApplicationTopology === 'erp-only');

    const { images, applicationCommit, applicationSourceHash, target, imageStore, uploadPolicy,
      inquirySourceCommit } = binding.content;
    const { backend, frontend } = images;
    check(target.composeFile === 'docker-compose.prod.yml' && target.qaPlanSha256 === null &&
      inquirySourceCommit === null && uploadPolicy === 'no-malware-scan' &&
      backend.image !== frontend.image && frontend.browser.id === frontend.browser.nativeBuildId &&
      worker.image === backend.image && worker.commit === applicationCommit && worker.buildId === null &&
      worker.role === 'standalone' && worker.socket === '/run/sabalan-postgres' &&
      Number.isSafeInteger(pin.socketGid) && pin.socketGid > 0);

    validateInstalledApplicationGraph(backend, image, imageStore);
    const { Labels, Cmd } = image.Config;
    check(Labels['io.sabalan.performance.source-commit'] === applicationCommit &&
      Labels['io.sabalan.performance.source-hash'] === applicationSourceHash &&
      Labels['io.sabalan.release.application-topology'] === 'erp-only' &&
      Labels['io.sabalan.release.upload-policy'] === uploadPolicy &&
      !Object.hasOwn(Labels, 'io.sabalan.browser.build-id') &&
      same(Cmd, worker.command) && same(Cmd, ['sh', 'scripts/with-backend-control-ownership.sh',
        'sh', 'scripts/start-backend.sh']));

    const previous = session.rollbackReleaseSet;
    check(worker.predecessor.service === 'backend' && worker.predecessor.image === previous.backend &&
      ['backend', 'nginx', 'postgres'].every(role => typeof previous[role] === 'string' &&
        /^sha256:[a-f0-9]{64}$/.test(previous[role])));

    // Compose interpolation only. Do not copy the host environment, control
    // grants or previous release's schema, policy and infrastructure hashes.
    // The owner supplies the pinned base, private env file and native overlays.
    return Object.freeze({
      APP_COMMIT: applicationCommit,
      DEPLOYMENT_RELEASE_ID: session.releaseId,
      // Match deploy.sh so the env file cannot select a prior runtime ID.
      DEPLOYMENT_RUNTIME_RELEASE_ID: '',
      DEPLOYMENT_APPLICATION_TOPOLOGY: 'erp-only',
      DEPLOYMENT_BACKEND_IMAGE: backend.image,
      DEPLOYMENT_FRONTEND_IMAGE: frontend.image,
      DEPLOYMENT_INQUIRY_IMAGE: '',
      DEPLOYMENT_BROWSER_BUILD_ID: frontend.browser.id,
      DEPLOYMENT_NGINX_IMAGE: previous.nginx,
      DEPLOYMENT_POSTGRES_IMAGE: previous.postgres,
      PERFORMANCE_RELEASE_COMMIT: applicationCommit,
      PERFORMANCE_RELEASE_SOURCE_HASH: applicationSourceHash,
      PERFORMANCE_RELEASE_BACKEND_IMAGE: backend.image,
      PERFORMANCE_RELEASE_FRONTEND_IMAGE: frontend.image,
      PERFORMANCE_RELEASE_INQUIRY_IMAGE: '',
      SABALAN_POSTGRES_SOCKET_GID: String(pin.socketGid),
      COMPOSE_PROFILES: '',
    });
  } catch {
    throw failure();
  }
}
