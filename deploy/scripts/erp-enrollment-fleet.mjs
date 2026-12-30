import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';

const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const image = value => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
const sha = value => createHash('sha256').update(value).digest('hex');
const failure = () => new Error('ERP_ENROLLMENT_FLEET_MISMATCH');
function check(ok) { if (!ok) throw failure(); }

// Project only the fields used for comparison. verifyBiometricFleet owns the
// host base and bind checks. checkSource owns the independent observation cut.
function hostReader(row, prior) {
  const {Config: config, State: state} = row;
  const labels = config.Labels;
  const service = labels['com.docker.compose.service'];
  const value = key => config.Env.filter(line => line.startsWith(key + '='))
    .map(line => line.slice(key.length + 1));
  const roles = value('BACKEND_RUNTIME_ROLE');
  check(row.Name === '/sabalanerp-' + service + '-1' &&
    labels['com.docker.compose.oneoff'] === 'False' && row.HostConfig.Privileged === false);
  const worker = service === 'backend';
  const buildId = worker ? null : labels['io.sabalan.browser.build-id'];
  if (worker) {
    check((!roles.length || same(roles, ['standalone'])) &&
      labels['io.sabalan.performance.source-commit'] === prior.targetCommit &&
      same(value('APP_COMMIT'), [prior.targetCommit]) &&
      same(value('DEPLOYMENT_RELEASE_ID'), [prior.releaseId]) &&
      same(value('PERFORMANCE_RELEASE_COMMIT'), [prior.targetCommit]) &&
      same(value('PERFORMANCE_RELEASE_BACKEND_IMAGE'), [row.Image]) && !value('ERP_API_BUILD_ID').length);
  } else {
    // The retained container's original environment survives the rebind.
    // The live Worker claim and grant are checked by the runtime owner.
    check(same(roles, ['erp-api']) && same(value('ERP_API_BUILD_ID'), [buildId]) &&
      same(value('ERP_API_IMAGE'), [row.Image]) && same(value('ERP_API_WORKER_SHA256'), [prior.priorWorker]));
  }
  return {container:row.Id, image:row.Image, service, buildId, project:labels['com.docker.compose.project'],
    oneoff:false, role:worker ? 'standalone' : roles[0], status:state.Status, running:state.Running,
    pid:state.Pid, health:state.Health?.Status, paused:state.Paused, dead:state.Dead, restarting:state.Restarting,
    oomKilled:state.OOMKilled, exitCode:state.ExitCode, error:state.Error, startedAt:state.StartedAt,
    restartCount:row.RestartCount};
}

// inventory is the original journal row returned by generationOneBoundary.
// Host: {inventory, session, initial} after verifyBiometricFleet.
// Issuer: {inventory, r, source} after checkSource, from independent custody.
// Neither path infers a service from the position of a sorted ID or image.
export function verifyEnrollmentFleet({inventory, session, initial, r, source}) {
  return verifyFleet({inventory, session, initial, r, source});
}

export function verifyRegistrationFleet({inventory, historical, r, source}) {
  check(r.command === 'register-pc03' && r.phase === 'LEASE_ACQUIRED' &&
    historical.phase === 'GATES_PASSED' && historical.deploymentId === 'deploy-' + r.releaseId &&
    historical.deploymentId !== r.deploymentId && historical.releaseId === r.releaseId &&
    historical.targetCommit === r.targetCommit && source.completedDeploymentId === historical.deploymentId);
  return verifyFleet({inventory, historical, r, source});
}

function verifyFleet({inventory, session, initial, historical, r, source}) {
  try {
    const host = session !== undefined;
    check(host ? initial && r === undefined && source === undefined :
      initial === undefined && r && source);
    const binding = historical ?? (host ? session : r);
    const {inventory: prior, inventorySha256} = inventory.details;
    check(inventory.event === 'biometric-reader-inventory' && inventory.phase === 'TRAFFIC_BLOCKED' &&
      inventory.deploymentId === binding.deploymentId && binding.phase === 'GATES_PASSED' &&
      prior.format === 'sabalan-biometric-reader-inventory/v1' && prior.heartbeat === inventory.previousHash &&
      inventorySha256 === sha(JSON.stringify(prior)) && digest(prior.priorWorker) &&
      ['deploymentId','releaseId','targetCommit'].every(key => binding[key] === prior[key]) &&
      typeof prior.targetCommit === 'string' && /^[a-f0-9]{40}$/.test(prior.targetCommit) &&
      Array.isArray(prior.carriers) && prior.carriers.length === 2 && Array.isArray(prior.readers));
    const [worker, api] = prior.carriers;
    const retained = prior.readers.filter(reader => reader.service === api.service);
    check(worker.service === 'backend' && worker.image === prior.previousBackend &&
      worker.activeClaimSha256 === prior.priorWorker && digest(worker.id) && digest(api.id) && worker.id !== api.id &&
      [worker.image, api.image, prior.candidateBackend].every(image) &&
      new Set([worker.image, api.image, prior.candidateBackend]).size === 3 &&
      retained.length === 1 && retained[0].image === api.image && typeof retained[0].buildId === 'string' &&
      /^[a-z][a-z0-9_-]{7,95}$/.test(retained[0].buildId) &&
      api.service === 'backend-api-' + sha(retained[0].buildId).slice(0, 48));

    let fleet, ids;
    if (host) {
      check(session.bootstrap === false && session.previousApplicationTopology === 'erp-only' &&
        session.targetApplicationTopology === 'erp-only' && session.rollbackReleaseSet.backend === worker.image &&
        session.controlImage === prior.candidateBackend && session.maintenanceImages.planSha256 === prior.maintenanceSha256 &&
        session.maintenanceImages.content.images.backend.image === session.controlImage &&
        session.maintenanceImages.content.applicationCommit === session.targetCommit &&
        Array.isArray(initial.rows) && initial.rows.length === 2);
      fleet = initial.rows.map(row => hostReader(row, prior));
      ids = initial.expectedIds;
    } else {
      check(r.generation === 1 && digest(r.recoveryReference) && source.generation === r.generation &&
        source.recoveryReference === r.recoveryReference && source.heartbeat === r.heartbeat &&
        source.journalAnchor === r.journalAnchor && source.cut.phase === r.phase &&
        ['deploymentId','releaseId','targetCommit'].every(key => source.cut[key] === r[key]) &&
        same(r.images, [prior.candidateBackend, api.image].sort()));
      // Match the independent stagedReaders census. Never let a top-level
      // value substitute for a missing state observation.
      fleet = source.fleet.map(({container, image, service, buildId, project, oneoff, role, restartCount, state}) => {
        const {status, running, pid, health, paused, dead, restarting, oomKilled, exitCode, error, startedAt} = state;
        return {container, image, service, buildId, project, oneoff, role, restartCount, status, running,
          pid, health, paused, dead, restarting, oomKilled, exitCode, error, startedAt};
      });
      ids = r.containers;
    }
    check(Array.isArray(fleet) && fleet.length === 2 && new Set(fleet.map(item => item.service)).size === 2 &&
      Array.isArray(ids) && ids.length === 2 && ids.every(digest) && ids[0] < ids[1] &&
      same(fleet.map(item => item.container).sort(), ids));
    for (const item of fleet) {
      check(item.container !== worker.id && item.container !== api.id && item.project === 'sabalanerp' &&
        item.oneoff === false && item.status === 'running' && item.running === true && item.health === 'healthy' &&
        Number.isSafeInteger(item.pid) && item.pid > 1 && item.paused === false && item.dead === false &&
        item.restarting === false && item.oomKilled === false && item.exitCode === 0 && item.error === '' &&
        item.restartCount === 0 &&
        typeof item.startedAt === 'string' && Date.parse(item.startedAt) > 0);
      if (item.service === 'backend') {
        check(item.image === prior.candidateBackend && item.role === 'standalone' && item.buildId === null);
      } else {
        check(item.service === api.service && item.role === 'erp-api' && item.image === api.image &&
          item.buildId === retained[0].buildId);
      }
    }
    check(fleet[0].pid !== fleet[1].pid);
  } catch {
    throw failure();
  }
}
