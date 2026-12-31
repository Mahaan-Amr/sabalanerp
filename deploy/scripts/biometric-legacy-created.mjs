import { priorWorkerTuples } from './erp-worker-bind-identity.mjs';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { digest } from './biometric-registry-state.mjs';
import { enrollmentWorker } from './erp-enrolled-cut.mjs';
import { assertServingContext, erpApiCarrierPlan, nativeApiSlotBind } from './erp-api-carrier.mjs';

const network = 'sabalanerp_app_network';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const failure = () => new Error('ERP_LEGACY_CREATED_UNPROVEN');
function check(ok) { if (!ok) throw failure(); }

function literal(value) {
  check(typeof value === 'string' && !value.includes('\0'));
  const raw = value.replaceAll('$$', () => '$');
  check(raw.replaceAll('$', () => '$$') === value);
  return raw;
}

// Both renderers use whole seconds for interval/timeout. The retained API
// also preserves nonzero Docker start periods as integer nanoseconds.
function duration(value) {
  const match = typeof value === 'string' && /^(0|[1-9][0-9]*)(ns|s)$/.exec(value);
  check(match);
  const nanos = Number(match[1]) * (match[2] === 's' ? 1_000_000_000 : 1);
  check(Number.isSafeInteger(nanos));
  return nanos;
}

function configuration(row, service, spec, inventory) {
  const {Config: config, HostConfig: host} = row;
  assertServingContext(row);
  const env = Object.create(null);
  for (const line of config.Env) {
    const split = line.indexOf('=');
    const key = line.slice(0, split);
    check(split > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && !Object.hasOwn(env, key) &&
      !['DEPLOYMENT_LEASE_TOKEN', 'ERP_API_QA_SHA256', 'BIOMETRIC_WORKSTATION_REGISTRY_DIR'].includes(key) &&
      !key.startsWith('DEPLOYMENT_SMS_') && Object.hasOwn(spec.environment, key));
    env[key] = line.slice(split + 1);
    check(env[key] === literal(spec.environment[key]));
  }
  check(Object.keys(env).length === Object.keys(spec.environment).length &&
    env.SABALAN_DATABASE_TRANSPORT === 'native-postgres-v1' && env.DEPLOYMENT_BACKEND_IMAGE === row.Image &&
    config.Hostname === row.Id.slice(0, 12) && Object.hasOwn(env, 'BIOMETRIC_WORKSTATIONS_JSON') &&
    config.Labels['io.sabalan.performance.source-commit'] === env.APP_COMMIT &&
    same(config.Cmd, ['sh','scripts/with-backend-control-ownership.sh','sh','scripts/start-backend.sh']) &&
    (config.Entrypoint === null || same(config.Entrypoint, ['docker-entrypoint.sh'])) &&
    config.StopTimeout === 300 && ['5m', '5m0s', '300s'].includes(spec.stop_grace_period) &&
    Array.isArray(spec.group_add) && spec.group_add.every(id => typeof id === 'string' && /^[1-9][0-9]*$/.test(id)) &&
    same(host.GroupAdd ?? [], spec.group_add));
  if (service === 'backend') {
    check(spec.group_add.length === 1 && env.APP_COMMIT === enrollmentWorker(inventory).commit &&
      env.PERFORMANCE_RELEASE_COMMIT === env.APP_COMMIT &&
      (env.BACKEND_RUNTIME_ROLE ?? 'standalone') === 'standalone' &&
      !Object.keys(env).some(key => key.startsWith('ERP_API_')) &&
      !Object.hasOwn(config.Labels, 'io.sabalan.browser.build-id') &&
      same(config.Cmd, spec.command) && same(config.Entrypoint, spec.entrypoint ?? null));
  } else {
    const buildId = env.ERP_API_BUILD_ID;
    const api = erpApiCarrierPlan({buildId, image: row.Image, commit: env.APP_COMMIT,
      workerSha256: inventory.priorWorker, edgeAddress: env.ERP_API_EDGE_IPV4});
    // The pinned retained definition supplies APP_COMMIT. Inventory
    // authenticates the build/service/image tuple, not a separate commit.
    const readers = inventory.readers.filter(item => item.service === service);
    check(api.service === service && readers.length === 1 && readers[0].buildId === buildId &&
      readers[0].image === row.Image &&
      env.BACKEND_RUNTIME_ROLE === 'erp-api' &&
      env.ERP_API_WORKER_SHA256 === inventory.priorWorker && env.ERP_API_IMAGE === row.Image &&
      env.PERFORMANCE_RELEASE_COMMIT === env.APP_COMMIT &&
      config.Labels['io.sabalan.browser.build-id'] === buildId &&
      literal(spec.labels['io.sabalan.browser.build-id']) === buildId);
  }
  const health = config.Healthcheck, expected = spec.healthcheck;
  check(same(health.Test, expected.test.map(literal)) && health.Retries === expected.retries &&
    duration(expected.interval) === health.Interval && duration(expected.timeout) === health.Timeout &&
    duration(expected.start_period ?? '0ns') === (health.StartPeriod ?? 0) &&
    duration(expected.start_interval ?? '0ns') === (health.StartInterval ?? 0));
}

function storage(row, item, graph, spec) {
  const expected = new Map(spec.volumes.map(m => [m.target, m]));
  check(expected.size === spec.volumes.length && expected.size === row.Mounts.length);
  const binds = new Map();
  const volumes = new Map();
  const tuples = [];
  for (const m of row.Mounts) {
    const mount = expected.get(m.Destination);
    check(expected.delete(m.Destination) && mount.type === m.Type && typeof m.RW === 'boolean' &&
      (Object.hasOwn(mount, 'read_only') ? mount.read_only : false) === !m.RW && typeof m.Mode === 'string');
    if (m.Type === 'volume') {
      check(m.Driver === 'local' && same(graph.volumes[mount.source], {external:true, name:m.Name}) &&
        m.Source === '/var/lib/docker/volumes/' + m.Name + '/_data');
      volumes.set(m.Destination, m);
    } else {
      check(m.Type === 'bind' && m.Source === literal(mount.source) && mount.bind.create_host_path === false &&
        (m.Propagation === 'rprivate' || nativeApiSlotBind(m, item.service)));
      binds.set(m.Destination, m);
    }
    tuples.push([m.Type, m.Name ?? null, m.Source ?? null, m.Destination, m.RW, m.Mode, m.Propagation ?? null]);
  }
  const matches = rows => hash(rows.map(t => hash(t)).sort()) === item.mountsSha256;
  check(!expected.size && (matches(tuples) || (item.service === 'backend' &&
    matches(priorWorkerTuples(row.HostConfig, tuples)))));
  // Effective mounts alone cannot show whether a missing bind source
  // would be created. Require each bind in the structured Docker request.
  for (const m of row.HostConfig.Mounts ?? []) {
    if (m.Type === 'volume') {
      const actual = volumes.get(m.Target);
      check(volumes.delete(m.Target) && m.Source === actual.Name && (m.ReadOnly ?? false) === !actual.RW &&
        !m.VolumeOptions?.Subpath && !m.VolumeOptions?.DriverConfig);
      continue;
    }
    const actual = binds.get(m.Target);
    check(m.Type === 'bind' && binds.delete(m.Target) && m.Source === actual.Source &&
      (m.ReadOnly ?? false) === !actual.RW && !m.BindOptions?.CreateMountpoint &&
      !m.BindOptions?.NonRecursive && !m.BindOptions?.ReadOnlyNonRecursive &&
      ((m.BindOptions?.Propagation ?? 'rprivate') === actual.Propagation ||
        (!m.BindOptions?.Propagation && nativeApiSlotBind(actual, item.service))));
  }
  for (const value of row.HostConfig.Binds ?? []) {
    const [name, target, mode, ...extra] = value.split(':');
    const actual = volumes.get(target);
    check(!extra.length && volumes.delete(target) && name === actual.Name &&
      (mode ?? 'rw') === (actual.RW ? 'rw' : 'ro'));
  }
  check(!binds.size && !volumes.size);
}

function created(row, item, graph, inventory) {
  const {service, image, configHash} = item;
  const {State: state, Config: config, HostConfig: host, NetworkSettings: net} = row;
  const labels = config.Labels;
  const spec = graph.services[service];
  check(graph.name === 'sabalanerp' && same(Object.keys(graph.services), [service]) &&
    spec.image === image && spec.restart === 'no' && spec.pull_policy === 'never' &&
    row.Image === image && config.Image === image && row.Name === '/sabalanerp-' + service + '-1' &&
    labels['com.docker.compose.project'] === graph.name && labels['com.docker.compose.service'] === service &&
    labels['com.docker.compose.oneoff'] === 'False' && labels['com.docker.compose.container-number'] === '1' &&
    labels['com.docker.compose.image'] === image && digest(configHash) &&
    labels['com.docker.compose.config-hash'] === configHash);
  check(state.Status === 'created' && state.Pid === 0 && state.ExitCode === 0 && state.Error === '' &&
    state.StartedAt === '0001-01-01T00:00:00Z' && state.FinishedAt === state.StartedAt && row.RestartCount === 0 &&
    [state.Running, state.Restarting, state.Dead, state.Paused, state.OOMKilled, host.AutoRemove,
      host.Privileged, host.PublishAllPorts].every(flag => flag === false) &&
    !host.PidMode && !host.Init && !host.CapAdd?.length && !host.Devices?.length &&
    same(host.RestartPolicy, {Name:'no', MaximumRetryCount:0}) &&
    [host.PortBindings, net.Ports].every(value => value === null || same(value, {})));
  check(same(graph.networks, {app_network:{external:true, name:network}}) &&
    (same(spec.networks, ['app_network']) || same(spec.networks, {app_network:null}) ||
      same(spec.networks, {app_network:{}})) && host.NetworkMode === network &&
    same(Object.keys(net.Networks), [network]));
  const endpoint = net.Networks[network];
  check(Array.isArray(endpoint.Aliases) && endpoint.Aliases.includes(service) &&
    endpoint.Aliases.every(alias => alias === service || alias === row.Name.slice(1)) && !endpoint.Links?.length &&
    !Object.keys(endpoint.IPAMConfig ?? {}).length && !Object.keys(endpoint.DriverOpts ?? {}).length);
  configuration(row, service, spec, inventory);
  storage(row, item, graph, spec);
}

// Synchronous only, inside withLegacyRestoreInputs. The owner supplies fresh
// full inspect rows for the exact newly created IDs, excluding exited peers.
// The owner separately guards the census, name ownership and deployment lease.
export function verifyLegacyCreated({plan, inventory, rows}, workerInput, apiInput) {
  try {
    enrollmentWorker(inventory);
    check(Object.isFrozen(plan) && Object.isFrozen(plan.readers) && plan.inventorySha256 === hash(inventory) &&
      digest(plan.decision) && digest(plan.reference) && inventory.carriers.length === 2 &&
      inventory.previousBackend !== inventory.candidateBackend && Array.isArray(rows) &&
      rows.length === plan.readers.length && rows.length > 0 && rows.length <= 2 &&
      Buffer.isBuffer(workerInput) && Buffer.isBuffer(apiInput));
    const remaining = new Map(inventory.carriers.map(old => [old.service, old]));
    const ids = new Set([...inventory.carriers.map(old => old.id), ...plan.readers.map(item => item.observedId)]);
    for (const item of plan.readers) {
      const old = remaining.get(item.service);
      check(Object.isFrozen(item) && remaining.delete(item.service) && old.id === item.previousId &&
        old.image === item.image && old.mountsSha256 === item.mountsSha256 &&
        (item.state === 'census-gap' ? item.observedId === null : ['created','drained'].includes(item.state) && digest(item.observedId)));
      const matches = rows.filter(row => row.Config.Labels['com.docker.compose.service'] === item.service);
      check(matches.length === 1 && digest(matches[0].Id) && !ids.has(matches[0].Id));
      ids.add(matches[0].Id);
      const input = item.service === 'backend' ? workerInput : apiInput;
      created(matches[0], item, JSON.parse(input.toString('utf8')), inventory);
    }
  } catch {
    throw failure();
  }
}

function indexCensus(rows) {
  check(Array.isArray(rows));
  const ids = new Map(), names = new Set();
  for (const row of rows) {
    check(digest(row.Id) && !ids.has(row.Id) && typeof row.Name === 'string' &&
      row.Name.startsWith('/') && !names.has(row.Name));
    ids.set(row.Id, row);
    names.add(row.Name);
  }
  return ids;
}

// Compare two full, detached inspect snapshots of the same scope. The live
// owner supplies a separate service -> ID map from the actual creation results.
// Never infer those IDs from a name, a label, or the difference of the lists.
export function verifyLegacyCreationCensus({plan, inventory, before, after, createdIds}, workerInput, apiInput) {
  try {
    const prior = indexCensus(before), current = indexCensus(after);
    check(createdIds instanceof Map && createdIds.size === plan.readers.length &&
      current.size === prior.size + createdIds.size);
    const targets = new Set(plan.readers.map(item => item.service));
    check(targets.size === createdIds.size);
    for (const [id, old] of prior) {
      const row = current.get(id);
      check(row && old !== row && same(old, row));
      const labels = old.Config.Labels;
      if (labels?.['com.docker.compose.project'] === 'sabalanerp') {
        const service = labels['com.docker.compose.service'];
        if (service === 'backend' || service?.startsWith('backend-api-')) {
          check(!targets.has(service) && inventory.carriers.some(item =>
            item.service === service && item.id === id && item.image === old.Image));
        }
      }
    }
    for (const old of inventory.carriers) {
      if (targets.has(old.service)) {
        check(!prior.has(old.id));
        continue;
      }
      const row = prior.get(old.id);
      const labels = row.Config.Labels;
      check(row.Image === old.image && row.Name === '/sabalanerp-' + old.service + '-1' &&
        labels['com.docker.compose.project'] === 'sabalanerp' && labels['com.docker.compose.oneoff'] === 'False' &&
        labels['com.docker.compose.service'] === old.service && row.State.Status === 'exited' &&
        row.State.Running === false && row.State.Pid === 0 && row.State.ExitCode === 0 &&
        hash([row.State.StartedAt, row.RestartCount]) === old.lifetimeSha256);
    }
    const rows = [];
    const fresh = new Set();
    for (const item of plan.readers) {
      const id = createdIds.get(item.service);
      check(digest(id) && !fresh.has(id) && !prior.has(id) && current.has(id) &&
        (item.observedId === null || !prior.has(item.observedId)));
      const row = current.get(id);
      check(row.Config.Labels['com.docker.compose.service'] === item.service);
      fresh.add(id);
      rows.push(row);
    }
    verifyLegacyCreated({plan, inventory, rows}, workerInput, apiInput);
  } catch {
    throw failure();
  }
}
