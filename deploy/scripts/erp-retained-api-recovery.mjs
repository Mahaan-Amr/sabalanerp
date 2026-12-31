import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {erpApiCarrierPlan, recoveryApiMounts, blockedApiHealth, closedPredecessor, retainedWorkerBinding} from './erp-api-carrier.mjs';
import {retainedApiGraph} from './erp-retained-api-staging.mjs';
import {canonicalConfigurationSha256 as canonical} from './canonical-previous-release-configuration.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function check(ok) { if (!ok) throw new Error('ERP_RETAINED_API_RECOVERY_UNPROVEN'); }
const overrides = new Set([
  'APP_COMMIT','BACKEND_RUNTIME_ROLE','DEPLOYMENT_BACKEND_IMAGE','DEPLOYMENT_FRONTEND_IMAGE',
  'DEPLOYMENT_RELEASE_ID','ERP_API_BUILD_ID','ERP_API_EDGE_IPV4','ERP_API_IMAGE','ERP_API_WORKER_SHA256',
  'PERFORMANCE_RELEASE_BACKEND_IMAGE','PERFORMANCE_RELEASE_COMMIT','PERFORMANCE_RELEASE_FRONTEND_IMAGE',
  'PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH','PERFORMANCE_RELEASE_SOURCE_HASH','PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH',
]);

function environment(lines) {
  const values = Object.create(null);
  for (const line of lines) {
    const n = line.indexOf('='), key = line.slice(0,n);
    check(n > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && !Object.hasOwn(values,key));
    values[key] = line.slice(n+1);
  }
  check(!Object.hasOwn(values,'BIOMETRIC_WORKSTATION_REGISTRY_DIR') && !Object.hasOwn(values,'DEPLOYMENT_LEASE_TOKEN'));
  return values;
}

// Both observers derive this projection from their own healthy census before
// drain. Never duplicate shared secrets or save an arbitrary Compose document.
export function captureRetainedApis(inventory, worker, readers = []) {
  const base = environment(worker.Env);
  const expected = inventory.carriers.filter(item => item.service !== 'backend');
  check(Array.isArray(readers) && readers.length === expected.length);
  return expected.map(old => {
    const matches = readers.filter(row => row.Id === old.id);
    check(matches.length === 1);
    const {Config: config, HostConfig: host, State: state, RestartCount, Image, Mounts} = matches[0];
    const labels = config.Labels;
    check(Image === old.image && config.Image === Image && state.Status === 'running' &&
      state.Running && !state.Paused && !state.Restarting &&
      (closedPredecessor(old) ? blockedApiHealth(matches[0], inventory.deploymentId) === old.health :
        state.Health.Status === 'healthy') &&
      hash([state.Pid,state.StartedAt,RestartCount]) === old.instanceSha256 &&
      hash([state.StartedAt,RestartCount]) === old.lifetimeSha256 &&
      labels['com.docker.compose.project'] === 'sabalanerp' && labels['com.docker.compose.service'] === old.service &&
      labels['com.docker.compose.oneoff'] === 'False' && host.NetworkMode === 'sabalanerp_app_network' &&
      !host.Privileged && !host.AutoRemove && !host.PublishAllPorts && !host.CapAdd?.length &&
      !host.PidMode && !host.Init && !Object.keys(host.PortBindings ?? {}).length && config.StopTimeout === 300);
    const env = environment(config.Env);
    check(old.status === 'running' && (old.health === 'healthy' || closedPredecessor(old)) && digest(old.activeClaimSha256) &&
      same(config.Cmd,['sh','scripts/with-backend-control-ownership.sh','sh','scripts/start-backend.sh']) &&
      (config.Entrypoint === null || same(config.Entrypoint,['docker-entrypoint.sh'])) &&
      !Object.keys(env).some(k => k.startsWith('DEPLOYMENT_SMS_') || k === 'ERP_API_QA_SHA256' ||
        k === 'SABALAN_DIRECT_TARGET' || k === 'DEPLOYMENT_ACCOUNTING_GRANT_SHA256'));
    check(Object.keys(base).every(key => Object.hasOwn(env,key)));
    const changes = Object.fromEntries(Object.entries(env).filter(([key,value]) => base[key] !== value));
    check(Object.keys(changes).every(key => overrides.has(key)) &&
      labels['io.sabalan.browser.build-id'] === env.ERP_API_BUILD_ID &&
      labels['io.sabalan.performance.source-commit'] === env.APP_COMMIT);
    const mounts = Mounts.map(m => [m.Type,m.Name ?? null,m.Source,m.Destination,m.RW,m.Mode,m.Propagation ?? null])
      .sort((a,b) => a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0);
    const composeVersion = labels['com.docker.compose.version'];
    check(typeof composeVersion === 'string' && /^[0-9][0-9A-Za-z.+_-]*$/.test(composeVersion));
    return {id:old.id, service:old.service, image:Image, changes, mounts, composeVersion,
      health:config.Healthcheck, groups:host.GroupAdd ?? [], environmentSha256:canonical(env)};
  });
}

// Render only from the independently pinned, decrypted definition. No
// original container, current environment, editable tag or caller command.
export function withRecoveredApis(saved, inventory, consume) {
  try {
    const carriers = inventory.carriers.filter(row => row.service !== 'backend');
    const entries = saved.retainedApis ?? [];
    check(Array.isArray(entries) && entries.length === carriers.length);
    const seen = new Set();
    for (const [i,old] of carriers.entries()) {
      const entry = entries[i];
      const {id,service,image,changes,mounts,health,groups} = entry;
      check(!seen.has(service) && old.id === id && old.service === service && old.image === image &&
        digest(id) && Object.keys(changes).every(key => overrides.has(key) && typeof changes[key] === 'string'));
      seen.add(service);
      const env = {...environment(saved.config.Env), ...changes};
      const buildId = env.ERP_API_BUILD_ID;
      const plan = erpApiCarrierPlan({buildId,image,commit:env.APP_COMMIT,
        workerSha256:inventory.priorWorker,edgeAddress:env.ERP_API_EDGE_IPV4});
      check(plan.service === service && canonical(env) === entry.environmentSha256 &&
        inventory.readers.some(item => item.service === service && item.buildId === buildId && item.image === image) &&
        env.BACKEND_RUNTIME_ROLE === 'erp-api' && env.ERP_API_IMAGE === image &&
        env.DEPLOYMENT_BACKEND_IMAGE === image && env.PERFORMANCE_RELEASE_COMMIT === env.APP_COMMIT &&
        hash(mounts.map(hash).sort()) === old.mountsSha256 &&
        new Set(mounts.map(m => m[3])).size === mounts.length);
      env.ERP_API_WORKER_SHA256 = retainedWorkerBinding(old,env.ERP_API_WORKER_SHA256,inventory.priorWorker);
      const projection = mounts.map(([Type,Name,Source,Destination,RW,Mode,Propagation]) =>
        ({Type,Name,Source,Destination,RW,Mode,Propagation}));
      const requiredMounts = recoveryApiMounts(plan);
      for (const enrolled of [false,true]) {
        const graph = retainedApiGraph({service,image,buildId,groups,health,env,projection,requiredMounts,enrolled});
        const bytes = Buffer.from(JSON.stringify(graph));
        try { check(consume(service,enrolled,bytes) === undefined); }
        finally { bytes.fill(0); }
      }
    }
  } catch { throw new Error('ERP_RETAINED_API_RECOVERY_UNPROVEN'); }
}

// Docker inspect does not preserve mount order. Targets are unique and
// verified above and on the stopped path. Compare all remaining fields.
export function apiRenderPin(bytes, service) {
  const graph = JSON.parse(bytes.toString('utf8'));
  const mounts = graph.services[service].volumes;
  check(new Set(mounts.map(m => m.target)).size === mounts.length);
  mounts.sort((a,b) => a.target < b.target ? -1 : a.target > b.target ? 1 : 0);
  return canonical(graph);
}
