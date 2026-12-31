import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { registrySource, registryTarget } from './biometric-registry-binding.mjs';
import { digest } from './biometric-registry-state.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const failure = () => new Error('ERP_INSTALLATION_RECOVERY_CENSUS_HOLD');
function check(ok) { if (!ok) throw failure(); }

function stopped(row, old, target, proof) {
  const {Config: config, State: state, HostConfig: host} = row;
  const labels = config.Labels;
  check(row.Name === '/sabalanerp-' + old.service + '-1' && row.Image === old.image &&
    config.Image === old.image && labels['com.docker.compose.project'] === 'sabalanerp' &&
    labels['com.docker.compose.service'] === old.service && labels['com.docker.compose.oneoff'] === 'False' &&
    state.Pid === 0 && state.ExitCode === 0 && state.Error === '' && state.Running === false &&
    state.Restarting === false && state.Paused === false && state.Dead === false && state.OOMKilled === false &&
    host.Privileged === false && host.AutoRemove === false && host.PublishAllPorts === false &&
    !host.PidMode && !host.Init && !host.CapAdd?.length && !Object.keys(host.PortBindings ?? {}).length);
  const setting = 'BIOMETRIC_WORKSTATION_REGISTRY_DIR=';
  const values = config.Env.filter(line => line.startsWith(setting));
  const mounts = row.Mounts.filter(m => m.Destination === registryTarget);
  if (!target) {
    check(row.Id === old.id && state.Status === 'exited' && !values.length && !mounts.length &&
      hash([state.StartedAt, row.RestartCount]) === old.lifetimeSha256);
    return;
  }
  if(target.state==='drained') {
    check(Array.isArray(proof) && proof.length===6 && proof.slice(3).every(digest) &&
      same(proof.slice(0,3),[row.Id,state.StartedAt,state.FinishedAt]) && state.Status==='exited' &&
      Date.parse(state.StartedAt)>0 && Date.parse(state.StartedAt)<Date.parse(state.FinishedAt));
  } else check(!proof && target.state==='created' && state.Status==='created' &&
    state.StartedAt === '0001-01-01T00:00:00Z' && state.FinishedAt === state.StartedAt);
  check(row.Id === target.observedId &&
    row.RestartCount === 0 && host.RestartPolicy.Name === 'no' && host.RestartPolicy.MaximumRetryCount === 0 &&
    ['none', 'sabalanerp_app_network'].includes(host.NetworkMode) &&
    [host.PortBindings, row.NetworkSettings.Ports].every(value => value === null || same(value, {})) &&
    same(values, [setting + registryTarget]) && mounts.length === 1 && mounts[0].Type === 'bind' &&
    mounts[0].Source === registrySource && mounts[0].RW === false && mounts[0].Propagation === 'rprivate');
}

// first is the owner's authenticated readerCensus snapshot. removed is an
// ordered array of full IDs from that owner, never inferred from absences.
// Success only compares snapshots. It does not imply that every name is free.
export function verifyInstallationRecoveryCensus({plan, inventory, first, current, removed, replacement, closedPair}) {
  try {
    check(inventory.format === 'sabalan-biometric-reader-inventory/v1' &&
      inventory.previousBackend !== inventory.candidateBackend && hash(inventory) === plan.inventorySha256 &&
      digest(plan.decision) && digest(plan.reference) && Object.isFrozen(plan) &&
      Array.isArray(plan.readers) && Object.isFrozen(plan.readers) && [1, 2].includes(plan.readers.length) &&
      Array.isArray(first) && [1, 2].includes(first.length) && Array.isArray(current) &&
      Array.isArray(removed) && current.length + removed.length === first.length);
    const [worker, api] = inventory.carriers;
    check(inventory.carriers.length === 2 && worker.service === 'backend' &&
      worker.image === inventory.previousBackend && worker.activeClaimSha256 === inventory.priorWorker &&
      digest(worker.id) && digest(api.id) && worker.id !== api.id && /^backend-api-[a-f0-9]{48}$/.test(api.service));
    const originals = new Map(inventory.carriers.map(old => [old.service, old]));
    const targets = new Map();
    const staged = [];
    for (const item of plan.readers) {
      const old = originals.get(item.service);
      check(Object.isFrozen(item) && old && !targets.has(item.service) && item.previousId === old.id &&
        item.image === old.image && digest(item.configHash) && digest(item.mountsSha256) &&
        item.mountsSha256 === old.mountsSha256);
      targets.set(item.service, item);
      if (['created','drained'].includes(item.state)) {
        check(digest(item.observedId) && item.observedId !== worker.id && item.observedId !== api.id &&
          !staged.includes(item.observedId));
        staged.push(item.observedId);
      } else check(item.state === 'census-gap' && item.observedId === null);
    }
    if(closedPair) check(replacement && closedPair.length===2 && plan.readers.length===2 &&
      plan.readers.every(item=>item.state==='drained') && same(staged,closedPair.map(row=>row[0])));
    check(first.length === originals.size - targets.size + staged.length &&
      removed.length <= staged.length && same(removed, staged.slice(0, removed.length)));
    const remaining = new Map();
    for (const row of first) {
      const service = row.Config.Labels['com.docker.compose.service'];
      const old = originals.get(service);
      check(old && originals.delete(service));
      if (replacement && service === 'backend') {
        check(replacement.id === row.Id && replacement.image === inventory.candidateBackend &&
          replacement.image !== old.image && ['created','drained'].includes(targets.get(service)?.state));
        stopped(row, {...old,image:replacement.image}, targets.get(service),closedPair?.[0]);
      } else stopped(row, old, targets.get(service),closedPair?.[1]);
      if (!removed.includes(row.Id)) remaining.set(row.Id, row);
    }
    for (const service of originals.keys()) check(targets.get(service)?.state === 'census-gap');
    for (const row of current) {
      const previous = remaining.get(row.Id);
      check(previous && remaining.delete(row.Id) && same(previous, row));
    }
    check(remaining.size === 0);
  } catch {
    throw failure();
  }
}
