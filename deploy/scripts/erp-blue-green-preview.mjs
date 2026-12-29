import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {BROWSER_SUPPORT_MS, ERP_ROUTING_FORMAT, compileBrowserRoutingRegistry} from './browser-release-routing.mjs';
import {servingApplicationTopology} from './serving-application-topology.mjs';
import {erpApiCarrierPlan,erpApiCompose,erpWorkerSha256,launchErpApiCarrier,verifyErpApiCarrier} from './erp-api-carrier.mjs';
import {isFirstErpBaseline,verifyErpNativeQualification} from './erp-edge-native-qualification.mjs';
import * as routing from './browser-release-routing.mjs';
import {inspectBlueGreenCandidate,inspectVersionedCandidate,inspectPairedUiCandidate} from './erp-blue-green-candidate.mjs';
import {readPinnedContent, validateInstalledApplicationGraph} from './prebuilt-release-plan.mjs';
import {verifyProtectedErpTarget} from './protected-erp-target.mjs';
import {productionImageStore} from './production-image-execution-binding.mjs';
import {assertErpEdgeRecoveryHandoff,assertProtectedLock,reviewedApiSource} from './erp-protected-routing-owner.mjs';
import {BrowserRoutingStore} from './browser-routing-store.mjs';
import {archiveDetachedErpEpoch} from './erp-edge-epochs.mjs';
import {erpFrontendRotationPlan,erpFrontendService,erpFrontendServices,erpFrontendSlotId} from './erp-frontend-slots.mjs';

import {previewManifestFrom} from './qualified-erp-artifacts.mjs';
import {assertPrivateReturnable,inspectPreviewCarrier,applicationProxyTargets,assertPrivatePreviewIngress,privateGreenIdentity,previewCarrierSpec,previewMemoryLimit as memoryLimit,previewOwnerLabel,previewTmpfs,reconcilePreviewCarrier} from './erp-preview-carriers.mjs';

const project = 'sabalanerp';
const hostMemoryReserve = 512 * 1024 ** 2;
const diskReserve = 2 * 1024 ** 3;
const connectionsReserve = 10;
const imageId = /^sha256:[a-f0-9]{64}$/;
const containerId = /^[a-f0-9]{64}$/;
const here = path.dirname(fileURLToPath(import.meta.url));
const activeServices = ['postgres','backend','nginx','redis','erp-release-edge',...erpFrontendServices];
const retainedServices = ['inquiry','clamav'];
const projectNetwork = project + '_app_network';

// An exited Compose container retains its network configuration and aliases.
// The live endpoint, sandbox and published port bindings must all be absent.
function assertRetainedLegacyContainer(row, service, network, detached = false) {
  const labels = row.Config.Labels;
  const {State:state, HostConfig:host, NetworkSettings:settings} = row;
  const endpoint = settings.Networks?.[projectNetwork];
  assert.ok(row.Name === '/' + project + '-' + service + '-1'
    && labels['com.docker.compose.container-number'] === '1'
    && state.Status === 'exited' && state.Pid === 0 && Date.parse(state.FinishedAt) > 0
    && state.Running === false && state.Paused === false && state.Restarting === false && state.Dead === false
    && ['no','unless-stopped'].includes(host.RestartPolicy?.Name) && host.RestartPolicy.MaximumRetryCount === 0
    && host.NetworkMode === projectNetwork && host.PublishAllPorts === false
    && !Object.keys(host.PortBindings ?? {}).length
    && Object.values(settings.Ports ?? {}).every(binding => binding === null)
    && settings.SandboxID === '' && settings.SandboxKey === ''
    && (detached ? state.ExitCode === 0 && Object.keys(settings.Networks ?? {}).length === 0
      : Object.keys(settings.Networks ?? {}).length === 1 && endpoint?.NetworkID === network.Id
        && ['EndpointID','IPAddress','GlobalIPv6Address','MacAddress','Gateway','IPv6Gateway'].every(key => endpoint[key] === '')),
    'ERP_PREVIEW_COMPOSE_GRAPH_CHANGED');
}

export function inspectPreviewProject(rows, ids, network, native = false, apiServices = new Set()) {
  assert.ok(Array.isArray(rows) && rows.length === ids.length && new Set(rows.map(row => row.Id)).size === rows.length
    && rows.every(row => ids.includes(row.Id)), 'ERP_PREVIEW_COMPOSE_GRAPH_CHANGED');
  assert.ok(containerId.test(network.Id) && network.Name === projectNetwork && network.Scope === 'local' && network.Driver === 'bridge'
    && network.Labels['com.docker.compose.project'] === project && network.Labels['com.docker.compose.network'] === 'app_network',
    'ERP_PREVIEW_PROJECT_NETWORK_CHANGED');
  const active = Object.create(null);
  const seen = new Set();
  for (const row of rows) {
    const labels = row.Config.Labels;
    const service = labels['com.docker.compose.service'];
    assert.ok(labels['com.docker.compose.project'] === project
      && !seen.has(service) && labels['com.docker.compose.oneoff'] === 'False', 'ERP_PREVIEW_COMPOSE_GRAPH_CHANGED');
    seen.add(service);
    if (native && service === 'postgres') {
      assertRetainedLegacyContainer(row, service, network, true);
    } else if (retainedServices.includes(service)) {
      assertRetainedLegacyContainer(row, service, network);
    } else {
      assert.ok(activeServices.includes(service) || apiServices.has(service), 'ERP_PREVIEW_COMPOSE_GRAPH_CHANGED');
      active[service] = row;
    }
  }
  assert.ok(Object.keys(active).length <= 8 + apiServices.size, 'ERP_PREVIEW_COMPOSE_PROJECT_REQUIRED');
  if (native) {
    assert.ok(seen.has('postgres'),'ERP_PREVIEW_RETAINED_POSTGRES_MISSING');
    const backend = active.backend;
    assert.equal(servingApplicationTopology([backend],backend?.Id,'1'),'erp-only');
    const socket = '/run/sabalan-postgres';
    const mounts = backend.Mounts.filter(m=>m.Destination===socket);
    assert.ok(mounts.length===1 && mounts[0].Type==='bind' && mounts[0].Source===socket
      && mounts[0].RW===false && mounts[0].Propagation==='rprivate','ERP_PREVIEW_DATABASE_MOUNT');
  }
  for (const service of native ? ['backend','nginx'] : ['postgres','backend','nginx']) {
    assert.ok(active[service]?.State.Health?.Status === 'healthy', 'ERP_PREVIEW_EXISTING_SERVICE_NOT_READY:' + service);
  }
  const expected = Object.values(active).filter(row => row.State.Running).map(row => row.Id).sort();
  assert.deepEqual(Object.keys(network.Containers).sort(), expected, 'ERP_PREVIEW_PROJECT_NETWORK_CHANGED');
  return {active, network, retained:retainedServices.filter(service => seen.has(service))};
}

export function assertRetiredLegacyIngress(backend, rendered, retained) {
  if (!retained.length) return;
  const topology = backend.Config.Env.filter(value => value.startsWith('DEPLOYMENT_APPLICATION_TOPOLOGY='));
  const config = rendered.replace(/^\s*#.*$/gm, '');
  const targets = applicationProxyTargets(rendered);
  assert.ok(topology.length === 1 && topology[0] === 'DEPLOYMENT_APPLICATION_TOPOLOGY=erp-only'
    && !backend.Mounts.some(mount => mount.Destination === '/app/recovery-sources/inquiry')
    && /\breturn\s+410\s*;/.test(config) && targets.length > 0
    && targets.every(target => /^http:\/\/(?:backend:5000|frontend:3000|erp-routing-ingress:3199)(?:\/[^\s;]*)?$/.test(target)),
    'ERP_PREVIEW_RETIRED_LEGACY_INGRESS_UNPROVEN');
  if (retained.includes('clamav')) {
    assert.equal(backend.Config.Labels['io.sabalan.release.upload-policy'], 'no-malware-scan',
      'ERP_PREVIEW_RETIRED_LEGACY_INGRESS_UNPROVEN');
  }
}

function nativeCommand(repository, program, args, input) {
  const child = spawnSync(program, args, {
    cwd:repository, input, encoding:'utf8', timeout:120000, maxBuffer:16 * 1024 ** 2,
    env:{PATH:'/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL:'C'},
    stdio:[input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
  });
  if (child.error || child.signal || child.status !== 0) {
    throw new Error('ERP_PREVIEW_NATIVE_COMMAND_FAILED:' + program + ':' + args.slice(0, program === 'docker' ? 3 : 1).join(':'), {cause:child.error});
  }
  return child.stdout;
}

async function withHostReleaseLock(repository, run) {
  const directory = path.join(repository, '.deploy-state');
  const file = path.join(directory, 'deployment.lock');
  const parent = fs.lstatSync(directory);
  assert.ok(parent.isDirectory() && parent.uid === 0 && !(parent.mode & 0o022), 'ERP_PREVIEW_PROTECTED_STATE_REQUIRED');
  let inherited = false;
  try {assertProtectedLock(repository); inherited = true;} catch { /* FD9 is optional for private staging. */ }
  if (inherited) return run(() => assertProtectedLock(repository));
  const fd = fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const processLock = spawnSync('/usr/bin/flock', ['-nx','3'], {stdio:['ignore','ignore','ignore',fd]});
    assert.equal(processLock.status, 0, 'ERP_PREVIEW_RELEASE_BUSY');
    const assertLock = () => {
      const actual = fs.fstatSync(fd,{bigint:true});
      const named = fs.lstatSync(file,{bigint:true});
      assert.equal(fs.realpathSync(file), file);
      assert.ok(actual.isFile() && actual.uid === 0n && actual.nlink === 1n && !(actual.mode & 0o022n)
        && actual.dev === named.dev && actual.ino === named.ino, 'ERP_PREVIEW_RELEASE_LOCK_CHANGED');
      const locks = fs.readFileSync('/proc/self/fdinfo/' + fd, 'utf8');
      assert.ok([...locks.matchAll(/^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+[0-9a-f]+:[0-9a-f]+:(\d+)\s+0\s+EOF\s*$/gm)]
        .some(row => row[1] === String(actual.ino)), 'ERP_PREVIEW_RELEASE_LOCK_REQUIRED');
    };
    assertLock();
    return await run(assertLock);
  } finally {
    fs.closeSync(fd);
  }
}

function ensureNoRecovery(repository, envFile) {
  const bytes = readPinnedContent(envFile, undefined, {maximum:1024 ** 2});
  assert.ok(fs.lstatSync(envFile).uid === 0 && !(fs.lstatSync(envFile).mode & 0o022), 'ERP_PREVIEW_PROTECTED_ENV_REQUIRED');
  const reports = [...bytes.toString().matchAll(/^DEPLOYMENT_REPORT_DIR_HOST=([a-zA-Z0-9._/-]+)\r?$/gm)];
  assert.equal(reports.length, 1, 'ERP_PREVIEW_REPORT_DIRECTORY_REQUIRED');
  const sessionFile = path.resolve(repository, reports[0][1], 'active-deployment-session.json');
  for (const file of [sessionFile,
    path.join(repository, '.deploy-state/system-recovery-backup-active.json')]) {
    assert.equal(fs.lstatSync(file, {throwIfNoEntry:false}), undefined, 'ERP_PREVIEW_PROTECTED_OPERATION_ACTIVE');
  }
  return sessionFile;
}

export function previewGraph(network, image, slotService, nonce) {
  return {
    name:project,
    services:{[slotService]:{
      image, pull_policy:'never', restart:'unless-stopped', mem_limit:memoryLimit,
      labels:{[previewOwnerLabel]:nonce},
      environment:{NODE_ENV:'production', PORT:'3000', NEXT_PUBLIC_API_URL:'/api'},
      read_only:true, cap_drop:['ALL'], security_opt:['no-new-privileges:true'],
      tmpfs:previewTmpfs.map(destination=>destination+':rw,noexec,nosuid,nodev,size=64m'),
      networks:['app_network'],
      healthcheck:{
        test:['CMD','node','-e',"fetch('http://127.0.0.1:3000/login',{signal:AbortSignal.timeout(2000),redirect:'error'}).then(r=>process.exit(r.ok?0:1))"],
        interval:'3s', timeout:'3s', retries:20,
      },
    }},
    networks:{app_network:{external:true,name:network.Name}},
  };
}

function stageCompose(repository, docker, network, image, slotService, nonce) {
  const compose = JSON.stringify(previewGraph(network,image,slotService,nonce));
  const base = ['compose', '--project-directory', repository, '--env-file', '/dev/null', '-p', project, '-f', '-'];
  const resolved = JSON.parse(docker([...base, 'config', '--format', 'json'], compose));
  assert.deepEqual(Object.keys(resolved.services), [slotService]);
  assert.equal(resolved.name, project);
  assert.equal(resolved.services[slotService].image, image);
  assert.equal(resolved.networks.app_network.name, network.Name);
  docker([...base, 'up', '--detach', '--no-deps', '--no-build', '--no-recreate', '--pull', 'never', '--wait', '--wait-timeout', '75', slotService], compose);
}

export function canonicalPreviewMounts(mounts) {
  assert.ok(Array.isArray(mounts), 'ERP_PREVIEW_MOUNT_IDENTITY_UNPROVEN');
  const destinations = new Set();
  for (const mount of mounts) {
    assert.ok(typeof mount?.Type === 'string' && mount.Type.length > 0
      && typeof mount.Destination === 'string' && path.posix.isAbsolute(mount.Destination)
      && typeof mount.RW === 'boolean' && !destinations.has(mount.Destination),
      'ERP_PREVIEW_MOUNT_IDENTITY_UNPROVEN');
    destinations.add(mount.Destination);
  }
  // Docker's mount array comes from a map; compare the complete records by destination.
  return [...mounts].sort((left,right) => {
    if (left.Destination === right.Destination) return 0;
    return left.Destination < right.Destination ? -1 : 1;
  });
}

export function previewIncarnationEvidence({mounts, ...identity}) {
  return {...identity, mounts:mounts.map(mount => ({type:mount.Type, name:mount.Name, destination:mount.Destination}))};
}

function inspectIncarnation(container) {
  const state = container.State;
  assert.match(container.Id, containerId);
  assert.match(container.Image, imageId);
  assert.equal(state.Status, 'running');
  assert.ok(Number.isInteger(state.Pid) && state.Pid > 1 && Date.parse(state.StartedAt) > 0);
  const proc = '/proc/' + state.Pid;
  assert.ok(fs.readFileSync(proc + '/cgroup','utf8').includes(container.Id), 'ERP_PREVIEW_NATIVE_INCARNATION_REQUIRED');
  const pidNamespace = fs.readlinkSync(proc + '/ns/pid');
  assert.notEqual(pidNamespace, fs.readlinkSync('/proc/self/ns/pid'), 'ERP_PREVIEW_PRIVATE_PID_NAMESPACE_REQUIRED');
  return {id:container.Id, image:container.Image, pid:state.Pid, pidNamespace, startedAt:state.StartedAt,
    restartCount:container.RestartCount, mounts:canonicalPreviewMounts(container.Mounts)};
}

function capacity(docker, root, database, withCandidate) {
  const sql = `SELECT current_setting('max_connections'), current_setting('superuser_reserved_connections'),
    (SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'client backend' AND pid <> pg_backend_pid()),
    (SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND classid = 0 AND objid = 741936425 AND objsubid = 1);`;
  const pg = docker(['exec', '-e', 'PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=5000', database,
    'sh', '-ec', 'exec psql -XAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -c "$1"', 'erp-preview', sql]).trim();
  assert.match(pg, /^\d+\|\d+\|\d+\|0$/, 'ERP_PREVIEW_DATABASE_LEASE_BUSY');
  const [max, reserved, clients] = pg.split('|').map(Number);
  return checkCapacity(root, withCandidate, {max,reserved,clients,locks:0});
}

function checkCapacity(root, withCandidate, {max,reserved,clients,locks}) {
  assert.ok([max,reserved,clients].every(n=>Number.isSafeInteger(n) && n>=0), 'ERP_PREVIEW_DATABASE_CAPACITY');
  assert.equal(locks,0,'ERP_PREVIEW_DATABASE_LEASE_BUSY');
  const stat = fs.statfsSync(root, {bigint:true});
  const diskBytes = Number(stat.bavail * stat.bsize);
  const memory = /^MemAvailable:\s+(\d+) kB$/m.exec(fs.readFileSync('/proc/meminfo','utf8'));
  const availableMemory = Number(memory?.[1]) * 1024;
  assert.ok(Number.isSafeInteger(diskBytes) && diskBytes >= diskReserve, 'ERP_PREVIEW_DISK_CAPACITY');
  assert.ok(Number.isSafeInteger(availableMemory) && availableMemory >= hostMemoryReserve + (withCandidate ? 0 : memoryLimit), 'ERP_PREVIEW_RAM_CAPACITY');
  assert.ok(max - reserved - clients >= connectionsReserve, 'ERP_PREVIEW_DATABASE_CAPACITY');
  return {diskBytes, availableMemory, maxConnections:max, reservedConnections:reserved, clientConnections:clients};
}

// A read-only capacity check can run while standalone recovery remains armed.
// It never creates a slot, acquires a release lease or changes public routing.
export function nativeCapacity(root, withCandidate) {
  assert.ok(process.platform==='linux' && process.getuid()===0,'ERP_PREVIEW_PROTECTED_OWNER_REQUIRED');
  const {identity,observation} = JSON.parse(nativeCommand(here,'/usr/bin/python3',
    ['-IB',path.join(here,'erp_preview_capacity.py')]));
  assert.ok(identity.unit==='sabalan-postgres.service' && identity.database==='sabalanerp'
    && identity.auth==='scram' && identity.peerRole===identity.operator, 'ERP_PREVIEW_DATABASE_IDENTITY');
  const capacity = checkCapacity(root,withCandidate,observation);
  return {format:'sabalan-erp-native-preview-capacity/v1',identity,capacity,releaseAdmission:false};
}

export function erpApiEnvironment({plan,backend,sourceHash,frontend,qaPlanSha256}) {
  assert.match(frontend,imageId);
  assert.match(sourceHash,containerId);
  const environment = {
    PERFORMANCE_RELEASE_COMMIT:plan.commit, PERFORMANCE_RELEASE_SOURCE_HASH:sourceHash,
    PERFORMANCE_RELEASE_BACKEND_IMAGE:plan.image, PERFORMANCE_RELEASE_FRONTEND_IMAGE:frontend,
    DEPLOYMENT_BACKEND_IMAGE:plan.image, DEPLOYMENT_FRONTEND_IMAGE:frontend,
    DEPLOYMENT_RELEASE_ID:'api-'+plan.commit,
  };
  // Schema and policy are unchanged in both admitted envelopes. Bind the new
  // infrastructure identity to this exact private graph without logging it.
  const graph = erpApiCompose({plan,backend,environment,qaPlanSha256});
  const env = graph.services[plan.service].environment;
  delete env.PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH;
  delete env.PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH;
  const canonical = value => Array.isArray(value) ? value.map(canonical) :
    value && typeof value==='object' ? Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])) : value;
  const digest = createHash('sha256').update(JSON.stringify(canonical(graph))).digest('hex');
  return {...environment,PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH:digest,PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH:digest};
}

// Only the checked systemd worker may borrow the direct arm for a private
// frontend. Neither the edge preview CLI nor a request file alone can do so.
function firstOwner(action, repository, envFile, manifestFile, pin, digest) {
  assertProtectedLock(repository);
  assert.match(digest,/^[a-f0-9]{64}$/);
  assert.match(pin,/^[a-f0-9]{64}$/);
  assert.equal(repository,'/opt/sabalanerp');
  assert.equal(envFile,repository+'/deploy/.env.prod');
  const state=repository+'/.deploy-state';
  const base='/var/lib/sabalan-blue-green';
  assert.equal(manifestFile,state+'/private-frontend-'+pin+'/preview.json');
  const read=(file,hash)=>JSON.parse(readPinnedContent(file,hash,{privatePlan:true,maximum:65536}));
  const request=read(base+'/first-'+digest+'.json',digest);
  assert.equal(request.format,'sabalan-first-private/v1');
  assert.equal(request.artifact,pin);
  assert.match(request.operations,/^[a-f0-9]{40}$/);
  assert.equal(here,base+'/operator-'+request.operations+'/deploy/scripts');
  const parentPid=process.ppid;
  const parent='/proc/'+parentPid;
  const unit='0::/system.slice/sabalan-erp-'+digest+'.service';
  const scope=fs.readFileSync(parent+'/cgroup','utf8').trim();
  assert.equal(scope,unit);
  assert.equal(fs.readFileSync('/proc/self/cgroup','utf8').trim(),unit);
  const argv=fs.readFileSync(parent+'/cmdline','utf8').split('\0');
  assert.ok(argv[4]==='private-pair' || (action==='close' && argv[4]==='private-close'));
  assert.deepEqual(argv,['/usr/bin/python3','-IB',here+'/erp_release_operator.py','check',argv[4],digest,'']);
  const anchor=read(base+'/first-run-'+digest+'/prior.json',request.arm);
  assert.equal(anchor.activeSha256,request.active);
  const manifest=previewManifestFrom(readPinnedContent(manifestFile,pin,{privatePlan:true,maximum:65536}),pin);
  assert.equal(manifest.format,'sabalan-erp-private-frontend/v1');
  assert.equal(manifest.servingCommit,anchor.release.commit);
  assert.equal(manifest.servingBackend,anchor.fleet.backend.image);
  assert.equal(manifest.servingFrontend,anchor.fleet.frontend.image);
  assert.equal(manifest.commit,request.candidate);
  assert.equal(manifest.images.frontend.archiveGraph.index,request.image);
  assert.equal(inspectBlueGreenCandidate(repository,manifest.servingCommit,manifest.commit).route,'blue-green-qualification');
  const docker=args=>nativeCommand(repository,'docker',['--host','unix:///var/run/docker.sock',...args]);
  const check=()=>{
    assertProtectedLock(repository);
    assert.ok(process.ppid===parentPid && parentPid>1);
    assert.deepEqual(read(base+'/first-active.json'),{review:digest});
    if (action==='open') assert.ok(Number.isSafeInteger(request.expires) && Date.now()<request.expires*1000);
    ensureNoRecovery(repository,envFile);
    for(const file of [state+'/engine.active','/etc/sabalan-runtime/erp-edge.json',
      base+'/first-run-'+digest+'/complete.json']) assert.equal(fs.lstatSync(file,{throwIfNoEntry:false}),undefined);
    const rows=JSON.parse(docker(['inspect','--type=container',...Object.values(anchor.fleet).map(r=>r.container)]));
    for (const [i,row] of rows.entries()) {
      const expected=Object.values(anchor.fleet)[i];
      assert.ok(row.Id===expected.container && row.Image===expected.image);
      // Withdrawal may remove only the private carrier. The direct health
      // and arm must still be proven by both observers before completion.
      if (action==='open') assert.ok(row.State.Running && row.State.Health.Status==='healthy');
    }
    assertPrivatePreviewIngress(docker,anchor.fleet.nginx.container,'direct');
  };
  check();
  return {check,docker,anchor};
}

async function closeFirst(repository,envFile,file,pin,digest) {
  const {check,docker}=firstOwner('close',repository,envFile,file,pin,digest);
  const root=repository+'/.deploy-state/erp-blue-green';
  const service='frontend-green';
  assert.deepEqual(fs.readdirSync(root),['preview-carriers']);
  const directory=root+'/preview-carriers';
  const owner=JSON.parse(readPinnedContent(directory+'/'+service+'.json',undefined,{privatePlan:true,maximum:4096}));
  assert.match(owner.nonce,/^[a-f0-9]{64}$/);
  assert.equal(owner.spec.pin,pin);
  assert.equal(owner.spec.predecessor,null);
  const allowed=[service+'.json',owner.nonce+'.artifact',owner.nonce+'.birth.json'];
  assert.ok(fs.readdirSync(directory).every(name=>allowed.includes(name)));
  const sessionFile=ensureNoRecovery(repository,envFile);
  await reconcilePreviewCarrier({repository,envFile,sessionFile,docker,assertIdle:check},service,{removeOnly:true});
  check();
  assert.equal(inspectPreviewCarrier(docker,service),null);
  assert.equal(fs.existsSync(directory+'/'+service+'.json'),false);
  return {closed:owner.nonce,releaseAdmission:false};
}

// Private Maintenance projection. The public readiness command keeps its
// original diagnostics and cannot request this projection via argv.
export async function _observeSmsFleet(manifestSha256) {
  const repository = '/opt/sabalanerp';
  assert.match(manifestSha256, /^[a-f0-9]{64}$/);
  assertProtectedLock(repository);
  const manifest = path.join(repository, '.deploy-state', 'qualified-erp-' + manifestSha256, 'release.json');
  const result = await preview('api-readiness', repository, repository + '/deploy/.env.prod',
    manifest, manifestSha256, undefined, undefined, true);
  assertProtectedLock(repository);
  return result;
}

async function preview(mode, repository, envFile, manifestFile, pin, selectedService, firstDigest, smsFleet = false) {
  // Remote Docker contexts and virtualized clients cannot attest these host counters.
  assert.ok(process.platform === 'linux', 'ERP_PREVIEW_NATIVE_LINUX_REQUIRED');
  assert.ok(process.getuid() === 0, 'ERP_PREVIEW_PROTECTED_OWNER_REQUIRED');
  assert.ok(fs.statSync('/var/run/docker.sock').isSocket(), 'ERP_PREVIEW_NATIVE_ENGINE_REQUIRED');
  assert.equal(fs.realpathSync(repository), repository);
  assert.equal(fs.realpathSync(envFile), envFile);
  assert.equal(fs.realpathSync(manifestFile), manifestFile);

  const manifest = previewManifestFrom(readPinnedContent(manifestFile, pin, {privatePlan:true,maximum:64 * 1024}), pin);
  const candidate = manifest.images.frontend;
  const observeCode = fs.readFileSync(path.join(here, 'erp-frontend-observation.cjs'), 'utf8')
    + '\nmodule.exports.observeErpFrontend().then(value => console.log(JSON.stringify(value))).catch(error => { console.error(error.message); process.exitCode = 1; });\n';
  const docker = (args, input) => nativeCommand(repository, 'docker', ['--host','unix:///var/run/docker.sock', ...args], input);
  const parse = args => JSON.parse(docker(args));
  const git = (...args) => nativeCommand(repository, 'git', ['--no-replace-objects', ...args]).trim();

  return withHostReleaseLock(repository, async assertLock => {
    const preflight = mode === 'native-preflight';
    const prepareApi = mode==='prepare-api';
    const readiness = mode==='api-readiness';
    const reviewOnly = readiness || mode==='review-api';
    if (prepareApi || reviewOnly) assertProtectedLock(repository);
    const first = mode==='private-first'
      ? firstOwner('open',repository,envFile,manifestFile,pin,firstDigest) : null;
    if (first) {
      assert.equal(fs.lstatSync(repository+'/.deploy-state/erp-blue-green',{throwIfNoEntry:false}),undefined);
      assert.equal(fs.lstatSync('/etc/sabalan-runtime/private-green.json',{throwIfNoEntry:false}),undefined);
    }
    if (preflight || first) assert.equal(manifest.format,'sabalan-erp-private-frontend/v1');
    else if (readiness && smsFleet) {
      // The pinned observer must verify its own enrollment from its installed
      // stage. The candidate checkout is a separate, unmounted controller.
      assertProtectedLock(repository);
      const handoff = spawnSync('/usr/bin/python3',
        ['-IB', path.join(here, 'erp_sms_plan.py'), 'check-enrolled-observer'],
        {cwd: repository, timeout: 75000, env:{PATH:'/usr/bin:/bin', LC_ALL:'C'},
          stdio:['ignore','pipe','pipe','ignore','ignore','ignore','ignore','ignore','ignore',9]});
      assert.ok(!handoff.error && !handoff.signal && handoff.status === 0 &&
        !handoff.stdout.length && !handoff.stderr.length, 'ERP_PREVIEW_SMS_HANDOFF_UNPROVEN');
      assertProtectedLock(repository);
    } else assertErpEdgeRecoveryHandoff(repository);
    const target = verifyProtectedErpTarget(repository, envFile);
    const native = Boolean(fs.lstatSync('/etc/sabalan-postgres/pin.json',{throwIfNoEntry:false}));
    if (native) {
      assert.ok(target.qaPlanSha256===null && repository==='/opt/sabalanerp'
        && envFile===repository+'/deploy/.env.prod','ERP_PREVIEW_NATIVE_TARGET_REQUIRED');
    }
    if (first) assert.ok(native && !target.qaPlanSha256);
    const sessionFile = ensureNoRecovery(repository, envFile);
    const info = parse(['info','--format','{{json .}}']);
    assert.equal(info.OSType, 'linux');
    assert.doesNotMatch(info.OperatingSystem, /Docker Desktop/i, 'ERP_PREVIEW_NATIVE_ENGINE_REQUIRED');
    assert.equal(fs.realpathSync(info.DockerRootDir), info.DockerRootDir);
    const store = productionImageStore(info);
    const image = store === 'containerd' ? candidate.archiveGraph.index : candidate.archiveGraph.config;
    const [imageInspection] = parse(['image','inspect',image]);
    validateInstalledApplicationGraph({...candidate,image}, imageInspection, store);
    assert.equal(imageInspection.Config.Labels['io.sabalan.performance.source-commit'], manifest.commit);
    assert.equal(imageInspection.Config.Labels['io.sabalan.performance.source-hash'], manifest.sourceHash);
    assert.equal(imageInspection.Config.Labels['io.sabalan.browser.build-id'], manifest.browserId);
    assert.ok(!Object.keys(imageInspection.Config.Volumes ?? {}).length, 'ERP_PREVIEW_CANDIDATE_VOLUME');

    const candidateApi = manifest.format==='sabalan-qualified-erp-artifacts/v1' && routing.erpApiSlot
      ? routing.erpApiService({slotId:routing.erpApiSlot(manifest.browserId),buildId:manifest.browserId}) : undefined;
    const publications=path.join(repository,'.deploy-state/erp-blue-green/publications');
    const apiServices = new Set();
    if (candidateApi) apiServices.add(candidateApi);
    if (fs.existsSync(path.join(publications,'published-00000001.json'))) {
      const first=await new BrowserRoutingStore({directory:publications}).readPublication();
      for (const binding of first.registry.apiBindings) {
        if (binding.slotId!=='backend_single') apiServices.add(routing.erpApiService(binding));
      }
    }
    assert.ok(apiServices.size<=3,'ERP_PREVIEW_API_CENSUS_CHANGED');
    let retainedPostgresId;
    function inspectProject() {
      const ids = docker(['ps','-aq','--no-trunc','--filter','label=com.docker.compose.project=' + project]).trim().split(/\s+/);
      assert.ok(ids.length <= 8 + retainedServices.length + apiServices.size && ids.every(id => containerId.test(id)),
        'ERP_PREVIEW_COMPOSE_PROJECT_REQUIRED');
      const [network] = parse(['network','inspect',projectNetwork]);
      const rows = parse(['inspect', ...ids]);
      if (native) {
        const old = rows.find(row=>row.Config.Labels['com.docker.compose.service']==='postgres');
        assert.equal(old?.Image,manifest.recoveryPostgres,'ERP_PREVIEW_RETAINED_POSTGRES_CHANGED');
        retainedPostgresId ??= old.Id;
        assert.equal(old.Id,retainedPostgresId,'ERP_PREVIEW_RETAINED_POSTGRES_CHANGED');
      }
      return inspectPreviewProject(rows, ids, network, native, apiServices);
    }

    let {active:current, network, retained} = inspectProject();
    const detached = Boolean(fs.lstatSync(path.join(repository, '.deploy-state/erp-blue-green/protected-detach.json'), {throwIfNoEntry:false}));
    if (detached) assert.equal(mode, 'prepare', 'ERP_PREVIEW_DETACHED_EPOCH_REQUIRES_PREPARE');
    const publication = !detached && current['erp-release-edge'] ? await new BrowserRoutingStore({
      directory:path.join(repository,'.deploy-state/erp-blue-green/publications'),
    }).readPublication() : null;
    const serving = publication?.registry.builds.find(build=>build.id===publication.registry.current.erp);
    const servingService = serving ? erpFrontendService(serving.slotId,serving.id) : 'frontend';
    const running = current[servingService];
    assert.ok(running?.State.Health?.Status === 'healthy' && (!serving || serving.image===running.Image),'ERP_PREVIEW_SERVING_SLOT_CHANGED');
    if (first) assert.ok(!publication && !detached && !current['erp-release-edge'] && !current['frontend-green']
      && !current['frontend-staging'] && !Object.keys(current).some(key=>key.startsWith('backend-api-')));
    const planned = erpFrontendRotationPlan(publication);
    assert.ok(planned && !planned.retire,'ERP_PREVIEW_SLOT_RETIREMENT_REQUIRED');
    const slotService = planned.service;
    if (selectedService!==undefined) assert.equal(slotService,selectedService,'ERP_PREVIEW_QUALIFIED_SLOT_CHANGED');
    const servingCommit = running.Config.Labels['io.sabalan.performance.source-commit'];
    const baselineCommit = current.backend.Config.Labels['io.sabalan.performance.source-commit'];
    if (target.qaPlanSha256 && (mode==='prepare' || prepareApi)) {
      assertLock();
      assert.ok(!publication?.registry.builds.some(build=>build.id===manifest.browserId),
        'ERP_PREVIEW_SUPPORTED_BROWSER_REQUIRES_NEW_GENERATION');
      if (isFirstErpBaseline(baselineCommit) && publication?.generation===1) {
        const scripts = current['erp-release-edge']?.Mounts.filter(row=>row.Destination==='/opt/sabalan-edge');
        assert.ok(scripts?.length===1 && scripts[0].Type==='bind' && !scripts[0].RW && scripts[0].Source===here,
          'ERP_PREVIEW_MOUNTED_OPERATOR_REQUIRED');
      }
    }
    if (manifest.format==='sabalan-erp-private-frontend/v1') {
      assert.ok(native && !publication && !detached && slotService==='frontend-green'
        && manifest.servingCommit===servingCommit && manifest.servingBackend===current.backend.Image
        && manifest.servingFrontend===running.Image, 'ERP_PREVIEW_SERVING_IDENTITY_CHANGED');
      const [recovery] = parse(['image','inspect',manifest.postgresRef]);
      assert.equal(recovery.Id,manifest.recoveryPostgres,'ERP_PREVIEW_RECOVERY_POSTGRES_CHANGED');
    }
    const route = inspectBlueGreenCandidate(repository, servingCommit, manifest.commit);
    const previousApi = publication?.registry.apiBindings.find(row=>row.buildId===serving?.id);
    const followup = previousApi && previousApi.slotId!=='backend_single';
    const inventory = rows => {
      const carriers = new Map(), services = [];
      for (const binding of publication?.registry.apiBindings ?? []) {
        assert.ok(!carriers.has(binding.buildId));
        const owner=publication.registry.builds.find(build=>build.id===binding.buildId);
        const frontend=rows[erpFrontendService(owner.slotId,owner.id)];
        assert.equal(frontend.Image,owner.image);
        assert.equal(frontend.Config.Labels['io.sabalan.browser.build-id'],owner.id);
        if (binding.slotId==='backend_single') {
          assert.equal(binding.image,rows.backend.Image,'ERP_PREVIEW_BACKEND_CHANGED');
          assert.equal(binding.manifestSha256,createHash('sha256').update(binding.image+':'+baselineCommit).digest('hex'));
          carriers.set(binding.buildId,{commit:baselineCommit,paired:false});
          continue;
        }
        const service=routing.erpApiService(binding);
        const api=verifyErpApiCarrier({row:rows[service],binding,workerSha256:erpWorkerSha256(rows.backend),
          edgeAddress:rows['erp-release-edge'].NetworkSettings.Networks[projectNetwork].IPAddress,
          qaPlanSha256:target.qaPlanSha256 ?? undefined});
        assert.equal(api.commit,frontend.Config.Labels['io.sabalan.performance.source-commit']);
        carriers.set(binding.buildId,{commit:api.commit,paired:true});
        services.push(service);
      }
      return {carriers,services};
    };
    const {carriers,services:retainedApis}=inventory(current);
    let versioned = followup ? inspectPairedUiCandidate(repository,servingCommit,manifest.commit)
      : prepareApi || (mode==='observe' && current[candidateApi]) || route.route!=='blue-green-qualification'
        ? inspectVersionedCandidate(repository,servingCommit,manifest.commit,baselineCommit) : null;
    let reviewed, reviewedWorker;
    if (readiness) {
      assert.ok(native && candidateApi && followup,'ERP_PREVIEW_PAIRED_BASELINE_REQUIRED');
      reviewedWorker=erpWorkerSha256(current.backend);
    } else if (followup && versioned.reason==='runtime-or-shared-input-changed') {
      assert.ok(candidateApi && (reviewOnly || prepareApi || mode==='observe'));
      assert.ok(reviewOnly || target.qaPlanSha256,'ERP_PREVIEW_PRIVATE_API_REHEARSAL_ONLY');
      reviewedWorker=erpWorkerSha256(current.backend);
      reviewed=await reviewedApiSource({repository,publicationSha256:publication.publicationSha256,
        workerSha256:reviewedWorker,candidate:manifest.commit,worker:baselineCommit,
        browser:servingCommit,blueId:serving.id,carriers,artifactManifestSha256:pin,qaPlanSha256:target.qaPlanSha256});
      versioned=reviewed.source;
    }
    if (versioned && !readiness) {
      const expectedRoute=reviewed?'paired-api-qualification':followup?'paired-ui-qualification':'versioned-api-qualification';
      assert.ok(publication && candidateApi && versioned.route===expectedRoute,
        'ERP_PREVIEW_PROTECTED_MAINTENANCE:' + versioned.reason);
    } else assert.ok(!current[candidateApi],'ERP_PREVIEW_API_UNEXPECTED');
    assert.equal(git('rev-parse', 'HEAD'), baselineCommit, 'ERP_PREVIEW_SERVING_CHECKOUT_CHANGED');
    assert.equal(git('status','--porcelain','--untracked-files=normal'), '', 'ERP_PREVIEW_SERVING_CHECKOUT_DIRTY');
    assert.equal(git('rev-parse', manifest.commit + '^{tree}'), manifest.tree, 'ERP_PREVIEW_CANDIDATE_TREE_CHANGED');
    if (!publication) assert.equal(baselineCommit, servingCommit);
    const recheckReview = async rows => {
      if (!reviewed && !readiness) return;
      reviewed?.recheck();
      assert.equal(erpWorkerSha256(rows.backend),reviewedWorker);
      assert.deepEqual(inventory(rows).carriers,carriers);
      assert.equal((await new BrowserRoutingStore({directory:publications}).readPublication()).publicationSha256,
        publication.publicationSha256,'ERP_PREVIEW_PUBLICATION_CHANGED');
    };
    assert.ok([...apiServices].every(role=>!current[role] || role===candidateApi || retainedApis.includes(role)),
      'ERP_PREVIEW_API_CENSUS_CHANGED');
    if (reviewOnly) {
      // This action can compare an installed artifact with the running fleet.
      // It cannot stage either carrier, enroll a qualification or publish.
      assert.ok(native && (readiness || reviewed) && !current[candidateApi] && !current[slotService]);
      assert.ok(!publication.registry.builds.some(build=>build.id===manifest.browserId));
      const backend=manifest.images.backend;
      const apiImage=backend.archiveGraph[store==='containerd'?'index':'config'];
      const [apiInspection]=parse(['image','inspect',apiImage]);
      validateInstalledApplicationGraph({...backend,image:apiImage},apiInspection,store);
      assert.equal(apiInspection.Config.Labels['io.sabalan.performance.source-commit'],manifest.commit);
      assert.equal(apiInspection.Config.Labels['io.sabalan.performance.source-hash'],manifest.sourceHash);
      let report;
      if (readiness) {
        const {assessApiReadiness}=await import('./erp-api-readiness.mjs');
        report=assessApiReadiness({repository,publication,carriers,workerSha256:reviewedWorker,
          candidate:manifest.commit,worker:baselineCommit,browser:servingCommit,artifactManifestSha256:pin,
          images:{api:apiImage,worker:current.backend.Image,blue:running.Image,green:image,edge:current['erp-release-edge'].Image},
          measureCapacity:()=>nativeCapacity(info.DockerRootDir,false)});
      }
      const fresh=inspectProject().active;
      assert.ok(!fresh[candidateApi] && !fresh[slotService]);
      for (const role of Object.keys(current)) assert.deepEqual(inspectIncarnation(fresh[role]),inspectIncarnation(current[role]));
      await recheckReview(fresh);
      assertLock();
      if (readiness && smsFleet) {
        const { _smsLiveFleet } = await import('./erp-sms-live-fleet.mjs');
        const result = _smsLiveFleet({publication, carriers, backend:fresh.backend,
          frontend:fresh[servingService], manifest, pin, reviewedWorker, report});
        assertLock();
        return result;
      }
      if (readiness) return report;
      return {format:'sabalan-private-api-source-review/v1',releaseAdmission:false,
        productionAdmission:false,onlineMutation:false,candidate:manifest.commit,
        publicationSha256:publication.publicationSha256,workerSha256:reviewedWorker,
        approvalSha256:reviewed.approvalSha256,reviewSha256:versioned.reviewSha256};
    }
    if (prepareApi || versioned) {
      assert.ok(versioned && (prepareApi || mode==='observe'),'ERP_PREVIEW_PAIRED_COMMAND_REQUIRED');
      if (native) {
        const policy = JSON.parse(readPinnedContent('/etc/sabalan-runtime/erp-edge.json',undefined,
          {privatePlan:true,maximum:16384}));
        assert.equal(policy.format,'sabalan-erp-edge-recovery/v2');
        const sha256 = policy.qualifications[manifest.commit];
        const file = path.join(repository,'.deploy-state/erp-blue-green/qualifications',manifest.commit+'.json');
        const proof = verifyErpNativeQualification({file,sha256,repository,operation:'promote'});
        assert.ok(proof.api && proof.candidateCommit===manifest.commit && proof.artifactManifestSha256===pin
          && proof.blueImage===running.Image && proof.greenImage===image && proof.servingCommit===servingCommit
          && proof.backendImage===current.backend.Image && proof.backendCommit===baselineCommit
          && proof.api.backendTree===versioned.backendTree && proof.api.operationsTree===versioned.operationsTree
          && proof.api.image===manifest.images.backend.archiveGraph[store==='containerd'?'index':'config']
          && proof.slotService===slotService,'ERP_PREVIEW_API_QUALIFICATION_REQUIRED');
      }
    }
    if (!native) assert.equal(current.postgres.Image, manifest.recoveryPostgres);
    const database = native ? nativeCapacity(info.DockerRootDir,Boolean(current[slotService])).identity : null;
    const measure = withCandidate => {
      if (!native) return capacity(docker,info.DockerRootDir,current.postgres.Id,withCandidate);
      const sample = nativeCapacity(info.DockerRootDir,withCandidate);
      assert.deepEqual(sample.identity,database,'ERP_PREVIEW_DATABASE_CHANGED');
      return sample.capacity;
    };

    const preserved = ['backend',...retainedApis,...(native ? [] : ['postgres']),'nginx',...(publication?.registry.builds.map(build=>erpFrontendService(build.slotId,build.id)) ?? ['frontend'])];
    const preservedIdentities = Object.fromEntries(preserved.map(role=>[role,inspectIncarnation(current[role])]));
    const baseline = {backend:previewIncarnationEvidence(preservedIdentities.backend),postgres:database ?? previewIncarnationEvidence(preservedIdentities.postgres),
      frontend:previewIncarnationEvidence(preservedIdentities[servingService]),nginx:previewIncarnationEvidence(preservedIdentities.nginx)};
    const ready = () => {
      const rendered = docker(['exec', current.nginx.Id, 'nginx','-T']);
      assertRetiredLegacyIngress(current.backend, rendered, retained);
      if (publication) {
        assert.match(rendered, /proxy_pass\s+http:\/\/erp-routing-ingress:3199\/?;/, 'ERP_PREVIEW_ADOPTED_INGRESS_REQUIRED');
        assert.doesNotMatch(rendered, /proxy_pass\s+http:\/\/(?:frontend(?:-green|-staging)?|backend)(?=[:/;])/, 'ERP_PREVIEW_ALTERNATE_INGRESS_PRESENT');
      } else {
        assert.match(rendered, /proxy_pass\s+http:\/\/frontend:3000\/?;/, 'ERP_PREVIEW_DIRECT_INGRESS_REQUIRED');
      }
      assert.doesNotMatch(rendered, /proxy_pass[^;]+frontend-green/, 'ERP_PREVIEW_PUBLIC_INGRESS_UNPROVEN');
      docker(['exec', current.nginx.Id, 'sh','-ec','test ! -e /app/recovery-coordination/deployment-maintenance.json && test ! -L /app/recovery-coordination/deployment-maintenance.json']);
      const result = JSON.parse(docker(['exec',current.backend.Id,'node','-e',
        "fetch('http://127.0.0.1:5000/api/ready',{signal:AbortSignal.timeout(5000)}).then(async r=>{if(!r.ok)process.exit(1);console.log(JSON.stringify(await r.json()))})"]));
      assert.deepEqual(result, {ready:true,runtimeRole:'standalone'}, 'ERP_PREVIEW_BACKEND_READY_UNPROVEN');
    };
    ready();
    if (preflight) {
      assert.ok(native && !detached && !publication && !current[slotService]);
      assertPrivatePreviewIngress(docker,current.nginx.Id,'direct');
      const capacity = measure(false);
      assertLock();
      return {format:'sabalan-erp-direct-preflight/v1',servingCommit,candidateCommit:manifest.commit,
        capacity,recoveryHandoff:false,releaseAdmission:false};
    }
    if (detached) {
      await archiveDetachedErpEpoch(repository, sessionFile, {assertLock,envFile});
      const observed = inspectProject();
      assert.equal(observed.network.Id, network.Id, 'ERP_PREVIEW_PROJECT_NETWORK_CHANGED');
      ({active:current, retained} = observed);
      ready();
      for (const role of preserved) assert.deepEqual(inspectIncarnation(current[role]), preservedIdentities[role],
        'ERP_PREVIEW_EXISTING_INCARNATION_CHANGED:' + role);
    }
    const observe = id => JSON.parse(docker(['exec','-i',id,'node','-'],observeCode));
    const blue = observe(running.Id);
    if (serving) assert.ok(blue.id===serving.id && blue.manifestSha256===serving.manifestSha256,'ERP_PREVIEW_SERVING_BROWSER_CHANGED');
    let before;
    if (first || mode === 'prepare' || prepareApi) {
      const artifact = readPinnedContent(manifestFile,pin,{privatePlan:true,maximum:64*1024});
      const desired = previewCarrierSpec(manifest,pin,image,slotService,network.Id,publication?.publicationSha256 ?? null);
      const assertIdle = () => {
        reviewed?.recheck();
        first?.check();
        assertLock();
        ensureNoRecovery(repository,envFile);
        assertPrivatePreviewIngress(docker,current.nginx.Id,publication ? 'edge' : 'direct');
      };
      if (first) {
        assert.equal(image,manifest.images.frontend.archiveGraph.index);
        await assertPrivateReturnable({repository,envFile,sessionFile,docker,assertIdle},desired);
      }
      if (reviewed) await recheckReview(inspectProject().active);
      await reconcilePreviewCarrier({repository,envFile,sessionFile,docker,assertIdle},slotService,{
        desired,artifact,create:nonce => {
          before = measure(false);
          first?.check();
          stageCompose(repository,docker,network,image,slotService,nonce);
        },
      });
    }
    const row = inspectProject().active[slotService];
    before ??= measure(Boolean(row));
    assert.ok(row, 'ERP_PREVIEW_SLOT_NOT_STAGED');
    const incarnation = inspectIncarnation(row);
    const hosts = Object.keys(row.NetworkSettings.Networks);
    assert.equal(row.Image, image, 'ERP_PREVIEW_SLOT_OCCUPIED');
    assert.deepEqual(hosts, [network.Name], 'ERP_PREVIEW_SLOT_NETWORK');
    assert.ok(row.NetworkSettings.Networks[network.Name].Aliases.includes(slotService), 'ERP_PREVIEW_SLOT_ALIAS');
    assert.ok(!row.HostConfig.PublishAllPorts && !Object.values(row.NetworkSettings.Ports).some(Boolean)
      && !Object.keys(row.HostConfig.PortBindings ?? {}).length && !row.HostConfig.Privileged
      && row.HostConfig.Memory === memoryLimit && row.HostConfig.ReadonlyRootfs
      && row.State.Health?.Status === 'healthy'
      && incarnation.mounts.every(mount => mount.Type === 'tmpfs' && ['/tmp','/app/.next-build/cache'].includes(mount.Destination)), 'ERP_PREVIEW_SLOT_NOT_PRIVATE');
    const observed = observe(row.Id);
    assert.equal(observed.id, candidate.browser.id, 'ERP_PREVIEW_BROWSER_ID_CHANGED');
    assert.equal(observed.narrowManifestSha256, candidate.browser.manifestSha256, 'ERP_PREVIEW_BROWSER_MANIFEST_CHANGED');
    const now = Date.now();
    const slotId = erpFrontendSlotId(slotService,observed.id);
    const currentBuild = serving ?? {id:blue.id,application:'erp',image:running.Image,slotId:'frontend_blue',
      manifestSha256:blue.manifestSha256,assets:blue.assets,actionIds:[]};
    const retired = {...currentBuild,retiredAt:new Date(now).toISOString(),supportUntil:new Date(now+BROWSER_SUPPORT_MS).toISOString()};
    const stagedBuild = {id:observed.id,application:'erp',image,slotId,manifestSha256:observed.manifestSha256,assets:observed.assets,
      actionIds:[],retiredAt:null,supportUntil:null};
    const builds = [...(publication?.registry.builds.filter(build=>build.id!==retired.id) ?? []),retired,stagedBuild];
    const apiImage = versioned && manifest.images.backend.archiveGraph[store==='containerd'?'index':'config'];
    const binding = versioned ? {slotId:routing.erpApiSlot(observed.id),image:apiImage,
      manifestSha256:createHash('sha256').update(apiImage+':'+manifest.commit).digest('hex')} : {slotId:'backend_single', image:current.backend.Image,
      manifestSha256:createHash('sha256').update(current.backend.Image + ':' + baselineCommit).digest('hex')};
    compileBrowserRoutingRegistry({format:ERP_ROUTING_FORMAT,generation:(publication?.generation ?? 1)+1,current:{erp:observed.id},
      legacy:publication?.registry.legacy ?? {erp:blue.id},builds,
      apiBindings:builds.map(build => publication?.registry.apiBindings.find(row=>row.buildId===build.id) ?? ({...binding,buildId:build.id,browserManifestSha256:build.manifestSha256}))});

    assertLock();
    ensureNoRecovery(repository, envFile);
    ready();
    if (prepareApi) {
      const backend=current.backend;
      const workerSha256=erpWorkerSha256(backend);
      const edge=current['erp-release-edge'];
      const edgeAddress=edge.NetworkSettings.Networks[projectNetwork].IPAddress;
      const plan=erpApiCarrierPlan({buildId:observed.id,image:apiImage,commit:manifest.commit,workerSha256,edgeAddress});
      const [apiInspection]=parse(['image','inspect',apiImage]);
      validateInstalledApplicationGraph({...manifest.images.backend,image:apiImage},apiInspection,store);
      const check=async()=>{
        assertLock();
        ensureNoRecovery(repository,envFile);
        assertPrivatePreviewIngress(docker,current.nginx.Id,'edge');
        const fresh=inspectProject().active;
        await recheckReview(fresh);
        assert.deepEqual(inspectIncarnation(fresh[slotService]),incarnation);
        for (const role of preserved) assert.deepEqual(inspectIncarnation(fresh[role]),preservedIdentities[role]);
        assert.deepEqual(inspectIncarnation(fresh['erp-release-edge']),inspectIncarnation(edge));
        assert.equal(erpWorkerSha256(fresh.backend),workerSha256);
        assert.equal((await new BrowserRoutingStore({directory:publications}).readPublication()).publicationSha256,
          publication.publicationSha256,'ERP_PREVIEW_PUBLICATION_CHANGED');
        measure(Boolean(fresh[plan.service]));
      };
      const environment=erpApiEnvironment({plan,backend,frontend:image,sourceHash:manifest.sourceHash,
        qaPlanSha256:target.qaPlanSha256});
      await launchErpApiCarrier({plan,backend,docker,environment,assertOwnership:check,repository,envFile});
    }
    const after = measure(true);
    const observedFinal = inspectProject();
    const final = observedFinal.active;
    await recheckReview(final);
    assert.equal(observedFinal.network.Id, network.Id, 'ERP_PREVIEW_PROJECT_NETWORK_CHANGED');
    assert.deepEqual(observedFinal.retained, retained, 'ERP_PREVIEW_COMPOSE_GRAPH_CHANGED');
    for (const role of preserved) assert.deepEqual(inspectIncarnation(final[role]), preservedIdentities[role], 'ERP_PREVIEW_EXISTING_INCARNATION_CHANGED:' + role);
    assert.deepEqual(inspectIncarnation(final[slotService]), incarnation, 'ERP_PREVIEW_SLOT_INCARNATION_CHANGED');
    const recovery = manifest.format==='sabalan-erp-private-frontend/v1'
      ? privateGreenIdentity(repository,docker,{commit:baselineCommit,frontend:running.Image,backend:current.backend.Image,
        frontendId:running.Id,backendId:current.backend.Id,nginx:current.nginx.Id})
      : null;
    first?.check();
    if (recovery) assert.equal(recovery.container,incarnation.id,'ERP_PREVIEW_SLOT_INCARNATION_CHANGED');
    assertLock();
    const api = versioned ? {image:apiImage,backendTree:versioned.backendTree,operationsTree:versioned.operationsTree} : null;
    if (api && (prepareApi || mode==='observe')) {
      const row = final[candidateApi];
      assert.ok(row && row.Image===api.image && row.State.Health?.Status==='healthy','ERP_PREVIEW_API_MISSING');
      assert.equal(row.Config.Labels['io.sabalan.performance.source-commit'],manifest.commit);
      verifyErpApiCarrier({row,binding:{...binding,buildId:observed.id},workerSha256:erpWorkerSha256(final.backend),
        edgeAddress:final['erp-release-edge'].NetworkSettings.Networks[projectNetwork].IPAddress,
        qaPlanSha256:target.qaPlanSha256});
      reviewed?.recheck();
    }
    return {...(api ? {api} : {}),...(recovery ? {recovery} : {}),format:native ? 'sabalan-erp-native-private-preview/v1' : 'sabalan-erp-private-preview-observation/v1', servingCommit, candidateCommit:manifest.commit,
      manifestSha256:pin, backendCommit:baselineCommit,edgeImage:current['erp-release-edge']?.Image ?? running.Image,
      publicationSha256:publication?.publicationSha256 ?? null,
      slot:{...previewIncarnationEvidence(incarnation), service:slotService,slotId, buildId:observed.id, browserManifestSha256:observed.manifestSha256,
        assets:observed.assets.length}, baseline, before, after, releaseAdmission:false};
  });
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const [mode, ...args] = process.argv.slice(2);
  Promise.resolve().then(async () => {
    if (['private-first','private-close'].includes(mode)) {
      assert.equal(args.length,5);
      const [repository,envFile,file,pin,digest]=args;
      const result=mode==='private-first'
        ? await preview(mode,repository,envFile,file,pin,'frontend-green',digest)
        : await closeFirst(repository,envFile,file,pin,digest);
      console.log(JSON.stringify(result));
      return;
    }
    if (mode==='native-capacity' && args.length===0) {
      const root = nativeCommand(here,'docker',['--host','unix:///var/run/docker.sock','info','--format','{{.DockerRootDir}}']).trim();
      assert.equal(fs.realpathSync(root),root);
      const {format,capacity,releaseAdmission} = nativeCapacity(root,false);
      console.log(JSON.stringify({format,capacity,releaseAdmission}));
      return;
    }
    assert.ok(['native-preflight','prepare','prepare-api','review-api','api-readiness','observe'].includes(mode) && [4,5].includes(args.length),
      'Usage: erp-blue-green-preview.mjs native-capacity | native-preflight|prepare|prepare-api|review-api|api-readiness|observe <repository> <absolute-env> <absolute-artifact-manifest> <sha256>');
    const result = await preview(mode, ...args);
    console.log(JSON.stringify(result));
  }).catch(error => {
    const firstLine = error.message.split('\n')[0];
    console.error(/^(?:ERP_PREVIEW|QUALIFIED|PREBUILT|ERP_RELEASE)_[A-Z_]+(?::[A-Za-z0-9:_-]+)*$/.test(firstLine) || firstLine.startsWith('Usage:')
      ? firstLine : 'ERP_PREVIEW_OBSERVATION_FAILED');
    process.exitCode = 1;
  });
}
