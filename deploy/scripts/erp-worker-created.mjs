import { priorWorkerTuples } from './erp-worker-bind-identity.mjs';
import { isDeepStrictEqual as same } from 'node:util';
import { registrySource, registryTarget } from './biometric-registry-binding.mjs';

const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const failure = () => new Error('ERP_CREATED_WORKER_MISMATCH');
function check(ok) {
  if (!ok) throw failure();
}

function environment(lines) {
  const result = Object.create(null);
  for (const line of lines) {
    const split = line.indexOf('=');
    const key = line.slice(0, split);
    check(split > 0 && !line.includes('\0') && !Object.hasOwn(result, key) &&
      !/^(?:ERP_API_|DEPLOYMENT_SMS_)/.test(key) &&
      !['DEPLOYMENT_LEASE_TOKEN', 'DEPLOYMENT_ACCOUNTING_GRANT_SHA256', 'SABALAN_DIRECT_TARGET'].includes(key));
    result[key] = line.slice(split + 1);
  }
  check(result.BIOMETRIC_WORKSTATION_REGISTRY_DIR === registryTarget &&
    result.SABALAN_DATABASE_TRANSPORT === 'native-postgres-v1' &&
    (result.BACKEND_RUNTIME_ROLE ?? 'standalone') === 'standalone');
  return result;
}

// Keep every image label. Only Compose's own invocation metadata can
// change, and its complete expected set must come from the owner.
function labelsFor(previous, expected, image) {
  const prefix = 'com.docker.compose.';
  const labels = {};
  const variable = new Set(['config-hash', 'project.config_files', 'project.environment_file',
    'depends_on', 'replace']);
  for (const [key, value] of Object.entries(previous)) {
    if (!key.startsWith(prefix)) Object.defineProperty(labels, key, { value, enumerable: true });
    else if (!variable.has(key.slice(prefix.length))) check(expected[key] === value);
  }
  for (const [key, value] of Object.entries(expected)) {
    check(key.startsWith(prefix) && typeof value === 'string' &&
      (variable.has(key.slice(prefix.length)) || previous[key] === value));
    labels[key] = value;
  }
  check(expected[prefix + 'project'] === 'sabalanerp' && expected[prefix + 'service'] === 'backend' &&
    expected[prefix + 'image'] === image && expected[prefix + 'container-number'] === '1' &&
    expected[prefix + 'oneoff'] === 'False' && digest(expected[prefix + 'config-hash']) &&
    expected[prefix + 'config-hash'] !== previous[prefix + 'config-hash'] &&
    typeof expected[prefix + 'project.config_files'] === 'string' &&
    (expected[prefix + 'depends_on'] ?? '') === '' && !Object.hasOwn(labels, 'io.sabalan.browser.build-id'));
  return labels;
}

function compareConfig(row, staged, expectedIdentity, expectedComposeLabels) {
  const before = staged.config;
  const config = row.Config;
  const env = environment(config.Env);
  check(before.Hostname === expectedIdentity.containerId.slice(0, 12) &&
    env.DEPLOYMENT_BACKEND_IMAGE === staged.image &&
    env.APP_COMMIT === before.Labels['io.sabalan.performance.source-commit'] &&
    same(config.Cmd, ['sh', 'scripts/with-backend-control-ownership.sh', 'sh', 'scripts/start-backend.sh']) &&
    (config.Entrypoint === null || same(config.Entrypoint, ['docker-entrypoint.sh'])) &&
    Array.isArray(config.Healthcheck.Test) && config.Healthcheck.Test[0] === 'CMD-SHELL');
  check(same({ ...config, Env: env }, { ...before, Env: environment(before.Env),
    Hostname: row.Id.slice(0, 12), Labels: labelsFor(before.Labels, expectedComposeLabels, staged.image) }));
}

const byTarget = (a, b) => a.Target < b.Target ? -1 : a.Target > b.Target ? 1 : 0;
const byDestination = (a, b) => a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0;

function compareMounts(row, staged) {
  check(same(staged.registry, { type: 'bind', source: registrySource, target: registryTarget,
    read_only: true, bind: { create_host_path: false, propagation: 'rprivate' } }));
  const preserved = [];
  let registryCount = 0;
  for (const mount of row.Mounts) {
    const { Type, Name, Source, Destination, RW, Mode, Propagation } = mount;
    if (Destination === registryTarget) {
      check(Type === 'bind' && Source === registrySource && RW === false && Propagation === 'rprivate' &&
        ['', 'ro', 'ro,rprivate', 'rprivate,ro'].includes(Mode));
      registryCount++;
    } else {
      check((Type === 'bind' || (Type === 'volume' && mount.Driver === 'local')) &&
        Source !== registrySource && !Source.startsWith(registrySource + '/') && !registrySource.startsWith(Source + '/') &&
        !Destination.startsWith(registryTarget + '/') && !registryTarget.startsWith(Destination + '/'));
      preserved.push([Type, Name ?? null, Source, Destination, RW, Mode ?? null, Propagation ?? null]);
    }
  }
  check(registryCount === 1 && new Set(preserved.map(m => m[3])).size === preserved.length &&
    (same(preserved.sort(byDestination), staged.mounts) ||
      same(priorWorkerTuples(row.HostConfig, preserved), staged.mounts)));
}

// A short bind may become a structured bind when auto-creation is disabled.
// Only account for an exact prior source:target:ro backed by the same tuple.
// Compare all other Docker options, including volume options, structurally.
// Never infer no-create from the effective Mounts view alone.
function compareHost(row, staged) {
  const host = row.HostConfig;
  const prior = staged.hostConfig;
  const { Binds, Mounts, ...rest } = host;
  const { Binds: oldBinds, Mounts: oldMounts, ...oldRest } = prior;
  check(same(rest, oldRest) && same(host.RestartPolicy, { Name: 'no', MaximumRetryCount: 0 }) &&
    host.Privileged === false && host.AutoRemove === false && !host.PidMode && !host.Init &&
    host.PublishAllPorts === false && host.NetworkMode === 'sabalanerp_app_network' &&
    Array.isArray(host.GroupAdd) && host.GroupAdd.length === 1 && typeof host.GroupAdd[0] === 'string' &&
    /^[1-9][0-9]*$/.test(host.GroupAdd[0]) &&
    [host.PortBindings, row.NetworkSettings.Ports].every(value => value === null || same(value, {})) &&
    Object.keys(row.NetworkSettings.Networks).every(name => name === host.NetworkMode));
  const remaining = [...(oldBinds ?? [])];
  const kept = [];
  let registryCount = 0;
  for (const mount of Mounts) {
    if (mount.Target === registryTarget) {
      const { BindOptions, ...bind } = mount;
      check(same(bind, { Type: 'bind', Source: registrySource, Target: registryTarget, ReadOnly: true }) &&
        (same(BindOptions, { Propagation: 'rprivate' }) ||
          same(BindOptions, { Propagation: 'rprivate', CreateMountpoint: false })));
      registryCount++;
      continue;
    }
    const index = remaining.indexOf(mount.Source + ':' + mount.Target + ':ro');
    if (mount.Type !== 'bind' || index < 0) {
      kept.push(mount);
      continue;
    }
    const { BindOptions = {}, ...bind } = mount;
    check(same(bind, { Type: 'bind', Source: mount.Source, Target: mount.Target, ReadOnly: true }) &&
      Object.keys(BindOptions).every(k => ['Propagation', 'CreateMountpoint'].includes(k)) &&
      (BindOptions.Propagation ?? 'rprivate') === 'rprivate' && (BindOptions.CreateMountpoint ?? false) === false &&
      staged.mounts.some(([type, , source, target, rw, , propagation]) => type === 'bind' &&
        source === mount.Source && target === mount.Target && rw === false && propagation === 'rprivate'));
    remaining.splice(index, 1);
  }
  check(registryCount === 1 && same(remaining.sort(), [...(Binds ?? [])].sort()) &&
    same(kept.sort(byTarget), [...(oldMounts ?? [])].sort(byTarget)));
}

// Private comparison only. The caller owns the fresh full inspect, prior
// identity, independently rendered Compose labels and fleet/lease checks.
// No public result, launch authority or private error payload.
export function verifyCreatedCandidateWorker(input) {
  try {
    const {staged, candidate, expectedComposeLabels: labels} = input;
    const before = staged.config;
    const prefix = 'com.docker.compose.';
    const image = candidate.config;
    check(before.Image === candidate.priorImage && before.Image !== staged.image &&
      before.Labels[prefix + 'image'] === before.Image && labels[prefix + 'image'] === staged.image &&
      same(image.Cmd, before.Cmd) && same(image.Entrypoint, before.Entrypoint) &&
      !Object.keys(image.Labels).some(key => key.startsWith(prefix)) &&
      image.Labels['io.sabalan.performance.source-commit'] === environment(candidate.lines).APP_COMMIT);
    // Compare the entire created configuration. Only image-owned labels,
    // the rendered environment and image identity change between releases.
    const compose = Object.fromEntries(Object.entries(before.Labels).filter(([key]) => key.startsWith(prefix)));
    const config = {...before, Image:staged.image, Env:candidate.lines,
      Labels:{...image.Labels, ...compose, [prefix + 'image']:staged.image}};
    const hostConfig = {...staged.hostConfig, RestartPolicy:{Name:'no', MaximumRetryCount:0}};
    verifyCreatedRestoredWorker({...input, staged:{...staged, config, hostConfig}});
  } catch {
    throw failure();
  }
}

export function verifyCreatedRestoredWorker(input) {
  try {
    const { row, staged, expectedIdentity, expectedComposeLabels } = input;
    const state = row.State;
    check(digest(row.Id) && digest(expectedIdentity.containerId) && row.Id !== expectedIdentity.containerId &&
      row.Name === '/sabalanerp-backend-1' && /^sha256:[a-f0-9]{64}$/.test(staged.image) &&
      row.Image === expectedIdentity.imageId && row.Image === staged.image && row.Config.Image === row.Image &&
      state.Status === 'created' && state.Pid === 0 && state.Running === false && state.Paused === false &&
      state.Restarting === false && state.Dead === false && state.OOMKilled === false && state.ExitCode === 0 &&
      state.Error === '' && state.StartedAt === '0001-01-01T00:00:00Z' && state.FinishedAt === state.StartedAt &&
      row.RestartCount === 0);
    compareConfig(row, staged, expectedIdentity, expectedComposeLabels);
    compareMounts(row, staged);
    compareHost(row, staged);
  } catch {
    throw failure();
  }
}
