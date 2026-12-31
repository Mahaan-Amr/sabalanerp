import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same, types } from 'node:util';
import { digest } from './biometric-registry-state.mjs';
import { enrollmentWorker } from './erp-enrolled-cut.mjs';
import { erpApiCarrierPlan } from './erp-api-carrier.mjs';
import { legacyEngineStorage } from './biometric-legacy-engine-storage.mjs';

const network = 'sabalanerp_app_network';
const buildLabel = 'io.sabalan.browser.build-id';
const prefix = 'com.docker.compose.';
const command = ['sh', 'scripts/with-backend-control-ownership.sh', 'sh', 'scripts/start-backend.sh'];
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const failure = () => new Error('ERP_LEGACY_ENGINE_INPUT_UNPROVEN');
function check(ok) { if (!ok) throw failure(); }

function literal(value) {
  check(typeof value === 'string' && !value.includes('\0'));
  const raw = value.replaceAll('$$', () => '$');
  check(raw.replaceAll('$', () => '$$') === value);
  return raw;
}

function healthcheck(spec, worker) {
  const h = spec.healthcheck;
  const Test = h.test.map(literal);
  check(Object.keys(h).every(k => ['test','interval','timeout','retries','start_period','start_interval'].includes(k)));
  if (worker) {
    check(Test.length === 2 && Test[0] === 'CMD-SHELL' && h.interval === '15s' &&
      h.timeout === '8s' && h.retries === 8 && h.start_period === undefined && h.start_interval === undefined);
    return {Test, Interval: 15_000_000_000, Timeout: 8_000_000_000, Retries: 8};
  }
  check(Test.length === 4 && same(Test.slice(0, 3), ['CMD','node','-e']) &&
    h.interval === '3s' && h.timeout === '3s' && h.retries === 10);
  const result = {Test, Interval: 3_000_000_000, Timeout: 3_000_000_000, Retries: 10};
  for (const [field, key] of [['start_period','StartPeriod'], ['start_interval','StartInterval']]) {
    if (!Object.hasOwn(h, field)) continue;
    const value = h[field];
    check(typeof value === 'string' && /^[1-9][0-9]*ns$/.test(value));
    const ns = Number(value.slice(0, -2));
    check(Number.isSafeInteger(ns));
    result[key] = ns;
  }
  return result;
}

function body(graph, item, old, inventory, version, evidence) {
  const {service, image, configHash} = item;
  const {mounts, volumes, previousVersion, image: inspected} = evidence;
  const worker = service === 'backend';
  const name = 'sabalanerp-' + service + '-1';
  check(graph.name === 'sabalanerp' && same(Object.keys(graph.services), [service]) &&
    same(graph.networks, {app_network:{external:true, name:network}}) &&
    previousVersion === version && digest(configHash) && /^sha256:[a-f0-9]{64}$/.test(image) &&
    inspected.Id === image && hash(mounts.map(hash).sort()) === old.mountsSha256);
  const spec = graph.services[service];
  const base = inspected.Config;
  check(spec.image === image && spec.restart === 'no' && spec.pull_policy === 'never' &&
    ['5m','5m0s','300s'].includes(spec.stop_grace_period) &&
    Array.isArray(spec.group_add) && spec.group_add.every(g => typeof g === 'string' && /^[1-9][0-9]*$/.test(g)) &&
    (same(spec.networks, ['app_network']) || same(spec.networks, {app_network:null}) ||
      same(spec.networks, {app_network:{}})) &&
    (base.Entrypoint === null || same(base.Entrypoint, ['docker-entrypoint.sh'])) &&
    !Object.keys(base.Labels).some(k => k.startsWith(prefix)) &&
    Object.keys(base.Volumes ?? {}).every(target => spec.volumes.some(m => m.target === target)));
  const env = Object.create(null);
  for (const [key, value] of Object.entries(spec.environment)) {
    check(/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && !key.startsWith('DEPLOYMENT_SMS_') &&
      !['DEPLOYMENT_LEASE_TOKEN','ERP_API_QA_SHA256','BIOMETRIC_WORKSTATION_REGISTRY_DIR',
        'SABALAN_DIRECT_TARGET','DEPLOYMENT_ACCOUNTING_GRANT_SHA256'].includes(key));
    env[key] = literal(value);
  }
  // Engine merges image defaults. No additional key may appear at create.
  check((base.Env ?? []).every(line => line.includes('=') && Object.hasOwn(env, line.split('=', 1)[0])) &&
    env.SABALAN_DATABASE_TRANSPORT === 'native-postgres-v1' && env.DEPLOYMENT_BACKEND_IMAGE === image &&
    Object.hasOwn(env, 'BIOMETRIC_WORKSTATIONS_JSON') && env.APP_COMMIT === env.PERFORMANCE_RELEASE_COMMIT &&
    base.Labels['io.sabalan.performance.source-commit'] === env.APP_COMMIT);
  if (worker) {
    check(spec.group_add.length === 1 && same(spec.command, command) &&
      same(spec.entrypoint ?? null, base.Entrypoint) && spec.labels === undefined &&
      !Object.hasOwn(base.Labels, buildLabel) && env.APP_COMMIT === enrollmentWorker(inventory).commit &&
      (env.BACKEND_RUNTIME_ROLE ?? 'standalone') === 'standalone' &&
      !Object.keys(env).some(k => k.startsWith('ERP_API_')));
  } else {
    const buildId = env.ERP_API_BUILD_ID;
    const api = erpApiCarrierPlan({buildId, image, commit:env.APP_COMMIT,
      workerSha256:inventory.priorWorker, edgeAddress:env.ERP_API_EDGE_IPV4});
    const matches = inventory.readers.filter(r => r.service === service);
    check(matches.length === 1 && matches[0].buildId === buildId && matches[0].image === image &&
      service === api.service && env.BACKEND_RUNTIME_ROLE === 'erp-api' && env.ERP_API_IMAGE === image &&
      env.ERP_API_WORKER_SHA256 === inventory.priorWorker && same(Object.keys(spec.labels), [buildLabel]) &&
      literal(spec.labels[buildLabel]) === buildId && spec.command === undefined &&
      spec.entrypoint === undefined && same(base.Cmd, command));
  }
  const labels = Object.fromEntries(Object.entries({
    project:graph.name, service, image, 'container-number':'1', oneoff:'False', version,
    'config-hash':configHash, 'project.config_files':'-', 'project.environment_file':'/dev/null',
    'project.working_dir':'/opt/sabalanerp', depends_on:'',
  }).map(([key, value]) => [prefix + key, value]));
  if (!worker) labels[buildLabel] = env.ERP_API_BUILD_ID;
  const {Binds, Mounts} = legacyEngineStorage(graph, service, old, {mounts, volumes});
  check(Array.isArray(Mounts) && (Binds == null || Array.isArray(Binds)) &&
    Mounts.length + (Binds?.length ?? 0) === mounts.length);
  return Buffer.from(JSON.stringify({
    Image:image, Env:Object.entries(env).map(([k,v]) => k + '=' + v), Labels:labels,
    ...(worker ? {Cmd:spec.command, Entrypoint:spec.entrypoint} : {}),
    Healthcheck:healthcheck(spec, worker), StopTimeout:300,
    HostConfig:{Binds, Mounts, GroupAdd:spec.group_add, NetworkMode:network,
      RestartPolicy:{Name:'no', MaximumRetryCount:0}, Privileged:false, AutoRemove:false, PublishAllPorts:false},
    NetworkingConfig:{EndpointsConfig:{[network]:{Aliases:[name, service]}}},
  }));
}

// Inside transition.withCreationInputs only. The owner pins the current
// Compose version and each predecessor's version before removal. The name
// belongs in the Engine query, never in the JSON body. No transport here.
const inspectOnly = () => {};
export function inspectLegacyEngineRequests(options, worker, api) {
  withLegacyEngineRequests(options, worker, api, inspectOnly);
}

export function withLegacyEngineRequests({plan, inventory, composeVersion, evidence}, worker, api, consume) {
  const buffers = [];
  try {
    check(Buffer.isBuffer(worker) && Buffer.isBuffer(api) && Object.isFrozen(plan) &&
      Object.isFrozen(plan.readers) && digest(plan.decision) && digest(plan.reference) &&
      plan.inventorySha256 === hash(inventory) && inventory.carriers.length === 2 &&
      inventory.previousBackend !== inventory.candidateBackend && [1,2].includes(plan.readers.length) &&
      typeof composeVersion === 'string' && /^[0-9][0-9A-Za-z.+_-]*$/.test(composeVersion) &&
      types.isMap(evidence) && typeof consume === 'function' && !types.isAsyncFunction(consume) &&
      !types.isGeneratorFunction(consume) && !types.isProxy(consume));
    const previous = enrollmentWorker(inventory);
    const [backend, retained] = inventory.carriers;
    check(backend.service === 'backend' && backend.image === previous.image &&
      /^backend-api-[a-f0-9]{48}$/.test(retained.service) &&
      inventory.readers.some(r => r.service === retained.service && r.image === retained.image));
    const requests = new Map();
    for (const item of plan.readers) {
      const {service} = item;
      const old = inventory.carriers.find(r => r.service === service);
      check(Object.isFrozen(item) && !requests.has(service) && old.id === item.previousId &&
        old.image === item.image && old.mountsSha256 === item.mountsSha256 &&
        (item.state === 'census-gap' ? item.observedId === null : ['created','drained'].includes(item.state) && digest(item.observedId)));
      const input = service === 'backend' ? worker : api;
      const bytes = body(JSON.parse(input.toString('utf8')), item, old, inventory, composeVersion, evidence.get(service));
      buffers.push(bytes);
      requests.set(service, bytes);
    }
    if (consume === inspectOnly) return;
    const ids = consume(requests);
    check(types.isMap(ids) && Object.getPrototypeOf(ids) === Map.prototype &&
      Reflect.ownKeys(ids).length === 0 && ids.size === plan.readers.length &&
      plan.readers.every(({service}) => digest(Map.prototype.get.call(ids, service))));
    return ids;
  } catch {
    throw failure();
  } finally {
    for (const bytes of buffers) bytes.fill(0);
  }
}
