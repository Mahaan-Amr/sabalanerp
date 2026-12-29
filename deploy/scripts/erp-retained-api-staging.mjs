import {createHash} from 'node:crypto';
import {posix as path} from 'node:path';
import {isDeepStrictEqual as same} from 'node:util';
import {assertServingContext, createdErpApiCarrierPlan} from './erp-api-carrier.mjs';
import {registrySource, registryTarget} from './biometric-registry-binding.mjs';

const apiCommit = '0607764cfee13baed3ee7638acd966e5e711daaf';
const workerCommit = 'c7cc8358d2a742f1d1623508d14060eabdbc0585';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const failure = () => new Error('ERP_RETAINED_API_STAGING_UNPROVEN');
function check(ok) { if (!ok) throw failure(); }
const escape = text => text.replaceAll('$', () => '$$');

// Exact tests accepted by the live verifier in erp-api-carrier.mjs. Only
// that verifier can qualify the legacy probe against the running image.
const legacyApiHealthTest = ['CMD','node','-e',"fetch('http://127.0.0.1:5000/api/ready',{signal:AbortSignal.timeout(2000)}).then(async r=>process.exit(r.ok&&(await r.json()).runtimeRole==='erp-api'?0:1))"];
const apiHealthTest = ['CMD','node','-e',
  "fetch('http://127.0.0.1:5000/api/ready',{redirect:'error',signal:AbortSignal.timeout(2000)})"
  + ".then(async r=>{const body=await r.json(),cap=r.headers.get('x-sabalan-realtime-receipts');"
  + "const files=require('node:fs').readdirSync('/app/dist/services');"
  + "const terminal=files.includes('realtimeTerminal.js'),store=files.includes('realtimeReceiptStore.js');"
  + "process.exit(r.ok&&body.ready===true&&body.runtimeRole==='erp-api'&&"
  + "(terminal&&store?cap==='durable-v1':!terminal&&!store&&cap===null)?0:1)}).catch(()=>process.exit(1))"];

function healthcheck(health) {
  check(same(health.Test, legacyApiHealthTest) || same(health.Test, apiHealthTest));
  check(health.Interval === 3000000000 && health.Timeout === 3000000000 && health.Retries === 10 &&
    Object.keys(health).every(k => ['Test','Interval','Timeout','Retries','StartPeriod','StartInterval'].includes(k)));
  const result = {test:health.Test.map(escape), interval:'3s', timeout:'3s', retries:10};
  for (const [key, name] of [['StartPeriod','start_period'], ['StartInterval','start_interval']]) {
    if (!Object.hasOwn(health,key)) continue;
    check(Number.isSafeInteger(health[key]) && health[key] >= 0);
    if (health[key]) result[name] = health[key] + 'ns';
  }
  return result;
}

function mountsFor(row, api, definition, volumes) {
  const projection = row.Mounts.map(({Type,Name,Source,Destination,RW,Mode,Propagation}) =>
    ({Type,Name,Source,Destination,RW,Mode,Propagation}));
  const ordered = list => [...list].sort((a,b) => a.Destination < b.Destination ? -1 : a.Destination > b.Destination ? 1 : 0);
  check(same(ordered(projection),ordered(definition.prior.mounts)) &&
    new Set(projection.map(m => m.Destination)).size === projection.length &&
    hash(projection.map(m => hash([m.Type,m.Name ?? null,m.Source,m.Destination,m.RW,m.Mode,m.Propagation ?? null])).sort())
      === api.predecessor.mountsSha256);
  const required = new Map(api.requiredMounts.map(m => [m.target,m]));
  const mounts = projection.map(({Type,Name,Source,Destination:target,RW,Mode,Propagation}) => {
    check(typeof RW === 'boolean' && typeof Mode === 'string' &&
      [target,Source].every(v => typeof v === 'string' && v !== '/' && path.isAbsolute(v) && path.resolve(v) === v && !v.includes('$')));
    const expected = required.get(target);
    if (expected) {
      check(expected.type === Type && expected.readOnly === !RW &&
        (Type === 'bind' ? expected.source === Source : expected.name === Name));
      required.delete(target);
    }
    if (Type === 'volume') {
      check(/^sabalanerp_(?:backend_(?:uploads|storage_[a-z_]+)|recovery_coordination)$/.test(Name) &&
        Source === '/var/lib/docker/volumes/' + Name + '/_data' &&
        (expected || target === '/app/uploads' && Name === 'sabalanerp_backend_uploads' ||
          /^\/app\/storage\/[a-z-]+$/.test(target) && target !== '/app/storage/recovery' &&
          Name === 'sabalanerp_backend_storage_' + target.slice('/app/storage/'.length).replaceAll('-','_')));
      volumes[Name] = {external:true,name:Name};
      return {type:'volume',source:Name,target,read_only:!RW,volume:{nocopy:true}};
    }
    check(Type === 'bind' && ['', 'ro', 'rw', 'ro,rprivate', 'rw,rprivate', 'rprivate'].includes(Mode) && Propagation === 'rprivate' && (expected ||
      !RW && /^\/run\/deployment-secrets\/(?:system-recovery-owner-public.pem|partner-release-trust-public.der)$/.test(target)));
    return {type:'bind',source:Source,target,read_only:!RW,bind:{create_host_path:false}};
  });
  const registry = {type:'bind',source:registrySource,target:registryTarget,read_only:true,
    bind:{create_host_path:false,propagation:'rprivate'}};
  check(required.size === 1 && required.has(registryTarget) && same(definition.staged,
    {image:api.image,restart:'no',status:'created',registry}));
  return [...mounts,registry];
}

function compose({plan, binding, claim, row, immutableImageInspect: image}) {
  const {Config:config, HostConfig:host, State:state} = row;
  const carrier = plan.predecessors.find(item => item.id === row.Id);
  const api = createdErpApiCarrierPlan({binding,claim,carrier,priorWorker:plan.priorWorker});
  const definition = plan.definitions.find(item => item.service === api.service);
  const {service,buildId} = api;
  check(typeof binding.browserManifestSha256 === 'string' && typeof plan.previousBackend === 'string' &&
    /^sha256:[a-f0-9]{64}$/.test(plan.previousBackend) && plan.worker.predecessor.image === plan.previousBackend);
  check(plan.worker.commit === workerCommit && plan.worker.image === plan.previousBackend &&
    plan.candidateBackend === plan.previousBackend && plan.worker.predecessor.activeClaimSha256 === plan.priorWorker &&
    claim.commit === apiCommit && api.image !== plan.previousBackend && /^[a-f0-9]{64}$/.test(binding.browserManifestSha256) &&
    same(plan.apiPlans.filter(item => item.service === service),[api]) &&
    same(plan.readers.filter(item => item.service === service),[{service,buildId,image:api.image}]) &&
    definition.name === row.Name && row.Name === api.name && row.Image === api.image &&
    image.Id === api.image && config.Image === api.image && definition.buildId === buildId &&
    definition.prior.image === api.image && definition.prior.id === row.Id &&
    definition.prior.terminalClaimSha256 === api.predecessor.terminalClaimSha256 &&
    definition.prior.activeClaimSha256 === carrier.activeClaimSha256 &&
    definition.prior.mountsSha256 === carrier.mountsSha256 && definition.prior.lifetimeSha256 === carrier.lifetimeSha256 &&
    hash([state.StartedAt,row.RestartCount]) === carrier.lifetimeSha256);
  check(state.Status === 'exited' && state.ExitCode === 0 && state.Pid === 0 && state.Error === '' &&
    [state.Running,state.Restarting,state.Paused,state.Dead,state.OOMKilled,host.Privileged,host.AutoRemove,
      host.PublishAllPorts].every(flag => flag === false) && !host.Init && !host.PidMode && !host.CapAdd?.length &&
    !Object.keys(host.PortBindings ?? {}).length && host.NetworkMode === api.networkMode &&
    definition.network === api.networkMode && host.RestartPolicy.Name === definition.prior.restart &&
    ['no','unless-stopped'].includes(definition.prior.restart) && host.RestartPolicy.MaximumRetryCount === 0 &&
    same(config.Cmd,api.command) && same(config.Cmd,definition.cmd) && same(config.Entrypoint,definition.entrypoint) &&
    (config.Entrypoint === null || same(config.Entrypoint,['docker-entrypoint.sh'])) &&
    config.StopTimeout === 300 && same(config.Entrypoint,image.Config.Entrypoint) && same(config.Cmd,image.Config.Cmd));
  assertServingContext(row);
  const env = Object.create(null);
  for (const line of config.Env) {
    const split = line.indexOf('='), key = line.slice(0,split);
    check(split > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && !Object.hasOwn(env,key) &&
      !/^(?:BACKEND_(?:ONLINE|NATIVE|CONTROL)|LOCAL_NATIVE_)/.test(key) &&
      !['DEPLOYMENT_LEASE_TOKEN','BIOMETRIC_WORKSTATION_REGISTRY_DIR'].includes(key) &&
      (!key.startsWith('ERP_API_') || Object.hasOwn(api.requiredEnvironment,key)));
    env[key] = line.slice(split+1);
  }
  for (const line of image.Config.Env ?? []) {
    const split = line.indexOf('=');
    check(split > 0 && Object.hasOwn(env,line.slice(0,split)));
  }
  check(Object.hasOwn(env,'BIOMETRIC_WORKSTATIONS_JSON') && env.PERFORMANCE_RELEASE_COMMIT === apiCommit &&
    env.DEPLOYMENT_BACKEND_IMAGE === api.image);
  env.BIOMETRIC_WORKSTATION_REGISTRY_DIR = registryTarget;
  for (const [key,value] of Object.entries(api.requiredEnvironment)) check(env[key] === value);
  for (const [key,value] of Object.entries(api.requiredLabels)) check(config.Labels[key] === value);
  // Compose regenerates its reserved labels. Never replay a stale config hash.
  const labels = Object.fromEntries(Object.entries(config.Labels).filter(([k]) => !k.startsWith('com.docker.compose.')));
  check(same(labels,{...image.Config.Labels,'io.sabalan.browser.build-id':buildId}) &&
    config.Labels['com.docker.compose.container-number'] === '1' &&
    config.Labels['com.docker.compose.image'] === api.image);
  const groups = host.GroupAdd ?? [];
  check(Array.isArray(groups) && groups.every(id => typeof id === 'string' && /^[1-9][0-9]*$/.test(id)));
  const volumes = {};
  const mounts = mountsFor(row,api,definition,volumes);
  return {name:'sabalanerp',networks:{app_network:{external:true,name:api.networkMode}},volumes,services:{
    [service]:{image:api.image,pull_policy:'never',restart:'no',stop_grace_period:'5m',
      group_add:[...groups],networks:['app_network'],volumes:mounts,
      labels:{'io.sabalan.browser.build-id':escape(buildId)},
      environment:Object.fromEntries(Object.entries(env).map(([k,v]) => [k,escape(v)])),
      healthcheck:healthcheck(config.Healthcheck)}
  }};
}

// For the private installation owner only. Supply the authenticated result of
// prepareInstallationReaders, the matching published binding and terminal
// claim, and the unchanged stopped inspect and immutable image metadata.
// The callback borrows private Compose JSON only until it settles. No CLI,
// launch, storage, admission or created-state verification is performed here.
export async function withRetainedApiStaging(input, consume) {
  try {
    const {assertOwnership} = input;
    check(typeof consume === 'function' && await assertOwnership() === true);
    const bytes = Buffer.from(JSON.stringify(compose(input)));
    try {
      check(await consume(bytes) === undefined);
    } finally {
      bytes.fill(0);
      check(await assertOwnership() === true);
    }
  } catch {
    throw failure();
  }
}
