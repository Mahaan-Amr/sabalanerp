import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {BROWSER_SUPPORT_MS, ERP_ROUTING_FORMAT, compileBrowserRoutingRegistry} from './browser-release-routing.mjs';
import {inspectBlueGreenCandidate} from './erp-blue-green-candidate.mjs';
import {readPinnedContent, validateInstalledApplicationGraph} from './prebuilt-release-plan.mjs';
import {verifyProtectedErpTarget} from './protected-erp-target.mjs';
import {productionImageStore} from './production-image-execution-binding.mjs';
import {assertProtectedLock} from './erp-protected-routing-owner.mjs';
import {BrowserRoutingStore} from './browser-routing-store.mjs';
import {archiveDetachedErpEpoch} from './erp-edge-epochs.mjs';
import {erpFrontendRotationPlan,erpFrontendService,erpFrontendServices,erpFrontendSlotId} from './erp-frontend-slots.mjs';

const project = 'sabalanerp';
const memoryLimit = 768 * 1024 ** 2;
const hostMemoryReserve = 512 * 1024 ** 2;
const diskReserve = 2 * 1024 ** 3;
const connectionsReserve = 10;
const imageId = /^sha256:[a-f0-9]{64}$/;
const containerId = /^[a-f0-9]{64}$/;
const here = path.dirname(fileURLToPath(import.meta.url));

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

function stageCompose(repository, docker, network, image, slotService) {
  const compose = JSON.stringify({
    name:project,
    services:{[slotService]:{
      image, pull_policy:'never', restart:'unless-stopped', mem_limit:memoryLimit,
      environment:{NODE_ENV:'production', PORT:'3000', NEXT_PUBLIC_API_URL:'/api'},
      read_only:true, cap_drop:['ALL'], security_opt:['no-new-privileges:true'],
      tmpfs:['/tmp:rw,noexec,nosuid,nodev,size=64m', '/app/.next-build/cache:rw,noexec,nosuid,nodev,size=64m'],
      networks:['app_network'],
      healthcheck:{
        test:['CMD','node','-e',"fetch('http://127.0.0.1:3000/login',{signal:AbortSignal.timeout(2000),redirect:'error'}).then(r=>process.exit(r.ok?0:1))"],
        interval:'3s', timeout:'3s', retries:20,
      },
    }},
    networks:{app_network:{external:true,name:network.Name}},
  });
  const base = ['compose', '--project-directory', repository, '--env-file', '/dev/null', '-p', project, '-f', '-'];
  const resolved = JSON.parse(docker([...base, 'config', '--format', 'json'], compose));
  assert.deepEqual(Object.keys(resolved.services), [slotService]);
  assert.equal(resolved.name, project);
  assert.equal(resolved.services[slotService].image, image);
  assert.equal(resolved.networks.app_network.name, network.Name);
  docker([...base, 'up', '--detach', '--no-deps', '--no-build', '--no-recreate', '--pull', 'never', '--wait', '--wait-timeout', '75', slotService], compose);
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
    restartCount:container.RestartCount, mounts:container.Mounts.map(mount => ({type:mount.Type, name:mount.Name, destination:mount.Destination}))};
}

function capacity(docker, root, database, withCandidate) {
  const stat = fs.statfsSync(root, {bigint:true});
  const diskBytes = Number(stat.bavail * stat.bsize);
  const memory = /^MemAvailable:\s+(\d+) kB$/m.exec(fs.readFileSync('/proc/meminfo','utf8'));
  const availableMemory = Number(memory?.[1]) * 1024;
  const sql = `SELECT current_setting('max_connections'), current_setting('superuser_reserved_connections'),
    (SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'client backend' AND pid <> pg_backend_pid()),
    (SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND classid = 0 AND objid = 741936425 AND objsubid = 1);`;
  const pg = docker(['exec', '-e', 'PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=5000', database,
    'sh', '-ec', 'exec psql -XAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -c "$1"', 'erp-preview', sql]).trim();
  assert.match(pg, /^\d+\|\d+\|\d+\|0$/, 'ERP_PREVIEW_DATABASE_LEASE_BUSY');
  const [max, reserved, clients] = pg.split('|').map(Number);
  assert.ok(Number.isSafeInteger(diskBytes) && diskBytes >= diskReserve, 'ERP_PREVIEW_DISK_CAPACITY');
  assert.ok(Number.isSafeInteger(availableMemory) && availableMemory >= hostMemoryReserve + (withCandidate ? 0 : memoryLimit), 'ERP_PREVIEW_RAM_CAPACITY');
  assert.ok(max - reserved - clients >= connectionsReserve, 'ERP_PREVIEW_DATABASE_CAPACITY');
  return {diskBytes, availableMemory, maxConnections:max, reservedConnections:reserved, clientConnections:clients};
}

async function preview(mode, repository, envFile, manifestFile, pin, selectedService) {
  // Remote Docker contexts and virtualized clients cannot attest these host counters.
  assert.ok(process.platform === 'linux', 'ERP_PREVIEW_NATIVE_LINUX_REQUIRED');
  assert.ok(process.getuid() === 0, 'ERP_PREVIEW_PROTECTED_OWNER_REQUIRED');
  assert.ok(fs.statSync('/var/run/docker.sock').isSocket(), 'ERP_PREVIEW_NATIVE_ENGINE_REQUIRED');
  assert.equal(fs.realpathSync(repository), repository);
  assert.equal(fs.realpathSync(envFile), envFile);
  assert.equal(fs.realpathSync(manifestFile), manifestFile);

  const {manifestFrom} = await import('./qualified-erp-artifacts.mjs');
  const manifest = manifestFrom(readPinnedContent(manifestFile, pin, {privatePlan:true,maximum:64 * 1024}), pin);
  const candidate = manifest.images.frontend;
  const observeCode = fs.readFileSync(path.join(here, 'erp-frontend-observation.cjs'), 'utf8')
    + '\nmodule.exports.observeErpFrontend().then(value => console.log(JSON.stringify(value))).catch(error => { console.error(error.message); process.exitCode = 1; });\n';
  const docker = (args, input) => nativeCommand(repository, 'docker', ['--host','unix:///var/run/docker.sock', ...args], input);
  const parse = args => JSON.parse(docker(args));
  const git = (...args) => nativeCommand(repository, 'git', ['--no-replace-objects', ...args]).trim();

  return withHostReleaseLock(repository, async assertLock => {
    verifyProtectedErpTarget(repository, envFile);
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

    function inspectProject() {
      const ids = docker(['ps','-aq','--no-trunc','--filter','label=com.docker.compose.project=' + project]).trim().split(/\s+/);
      assert.ok(ids.length <= 8 && ids.every(id => containerId.test(id)), 'ERP_PREVIEW_COMPOSE_PROJECT_REQUIRED');
      const rows = parse(['inspect', ...ids]);
      const active = Object.create(null);
      for (const row of rows) {
        const labels = row.Config.Labels;
        const service = labels['com.docker.compose.service'];
        assert.ok(labels['com.docker.compose.project'] === project && ['postgres','backend','nginx','redis','erp-release-edge',...erpFrontendServices].includes(service)
          && !Object.hasOwn(active, service) && labels['com.docker.compose.oneoff'] === 'False', 'ERP_PREVIEW_COMPOSE_GRAPH_CHANGED');
        active[service] = row;
      }
      for (const service of ['postgres','backend','nginx']) {
        assert.ok(active[service]?.State.Health?.Status === 'healthy', 'ERP_PREVIEW_EXISTING_SERVICE_NOT_READY:' + service);
      }
      return active;
    }

    let current = inspectProject();
    const detached = Boolean(fs.lstatSync(path.join(repository, '.deploy-state/erp-blue-green/protected-detach.json'), {throwIfNoEntry:false}));
    if (detached) assert.equal(mode, 'prepare', 'ERP_PREVIEW_DETACHED_EPOCH_REQUIRES_PREPARE');
    const publication = !detached && current['erp-release-edge'] ? await new BrowserRoutingStore({
      directory:path.join(repository,'.deploy-state/erp-blue-green/publications'),
    }).readPublication() : null;
    const serving = publication?.registry.builds.find(build=>build.id===publication.registry.current.erp);
    const servingService = serving ? erpFrontendService(serving.slotId,serving.id) : 'frontend';
    const running = current[servingService];
    assert.ok(running?.State.Health?.Status === 'healthy' && (!serving || serving.image===running.Image),'ERP_PREVIEW_SERVING_SLOT_CHANGED');
    const planned = erpFrontendRotationPlan(publication);
    assert.ok(planned && !planned.retire,'ERP_PREVIEW_SLOT_RETIREMENT_REQUIRED');
    const slotService = planned.service;
    if (selectedService!==undefined) assert.equal(slotService,selectedService,'ERP_PREVIEW_QUALIFIED_SLOT_CHANGED');
    const servingCommit = running.Config.Labels['io.sabalan.performance.source-commit'];
    const baselineCommit = current.backend.Config.Labels['io.sabalan.performance.source-commit'];
    const route = inspectBlueGreenCandidate(repository, servingCommit, manifest.commit);
    assert.ok(route.route === 'blue-green-qualification', 'ERP_PREVIEW_PROTECTED_MAINTENANCE:' + route.reason);
    assert.equal(git('rev-parse', 'HEAD'), baselineCommit, 'ERP_PREVIEW_SERVING_CHECKOUT_CHANGED');
    assert.equal(git('status','--porcelain','--untracked-files=normal'), '', 'ERP_PREVIEW_SERVING_CHECKOUT_DIRTY');
    assert.equal(git('rev-parse', manifest.commit + '^{tree}'), manifest.tree, 'ERP_PREVIEW_CANDIDATE_TREE_CHANGED');
    if (publication) assert.ok(publication.registry.apiBindings.every(binding=>binding.image===current.backend.Image), 'ERP_PREVIEW_BACKEND_CHANGED');
    else assert.equal(baselineCommit, servingCommit);
    assert.equal(current.postgres.Image, manifest.recoveryPostgres);

    function inspectNetwork(rows) {
      const [network] = parse(['network','inspect',project + '_app_network']);
      assert.ok(network.Scope === 'local' && network.Driver === 'bridge' && network.Labels['com.docker.compose.project'] === project
        && network.Labels['com.docker.compose.network'] === 'app_network', 'ERP_PREVIEW_PROJECT_NETWORK_CHANGED');
      const expected = Object.values(rows).filter(row => row.State.Running).map(row => row.Id).sort();
      assert.deepEqual(Object.keys(network.Containers).sort(), expected, 'ERP_PREVIEW_PROJECT_NETWORK_CHANGED');
      return network;
    }
    const network = inspectNetwork(current);
    const preserved = ['backend','postgres','nginx',...(publication?.registry.builds.map(build=>erpFrontendService(build.slotId,build.id)) ?? ['frontend'])];
    const preservedIdentities = Object.fromEntries(preserved.map(role=>[role,inspectIncarnation(current[role])]));
    const baseline = {backend:preservedIdentities.backend,postgres:preservedIdentities.postgres,
      frontend:preservedIdentities[servingService],nginx:preservedIdentities.nginx};
    const ready = () => {
      const rendered = docker(['exec', current.nginx.Id, 'nginx','-T']);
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
    if (detached) {
      await archiveDetachedErpEpoch(repository, sessionFile, {assertLock});
      current = inspectProject();
      assert.equal(inspectNetwork(current).Id, network.Id, 'ERP_PREVIEW_PROJECT_NETWORK_CHANGED');
      for (const role of preserved) assert.deepEqual(inspectIncarnation(current[role]), preservedIdentities[role],
        'ERP_PREVIEW_EXISTING_INCARNATION_CHANGED:' + role);
    }
    const before = capacity(docker, info.DockerRootDir, current.postgres.Id, Boolean(current[slotService]));
    const observe = id => JSON.parse(docker(['exec','-i',id,'node','-'],observeCode));
    const blue = observe(running.Id);
    if (serving) assert.ok(blue.id===serving.id && blue.manifestSha256===serving.manifestSha256,'ERP_PREVIEW_SERVING_BROWSER_CHANGED');
    if (!current[slotService]) {
      assert.equal(mode, 'prepare', 'ERP_PREVIEW_SLOT_NOT_STAGED');
      assertLock();
      stageCompose(repository, docker, network, image,slotService);
    }

    const row = inspectProject()[slotService];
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
      && incarnation.mounts.every(mount => mount.type === 'tmpfs' && ['/tmp','/app/.next-build/cache'].includes(mount.destination)), 'ERP_PREVIEW_SLOT_NOT_PRIVATE');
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
    const binding = {slotId:'backend_single', image:current.backend.Image,
      manifestSha256:createHash('sha256').update(current.backend.Image + ':' + baselineCommit).digest('hex')};
    compileBrowserRoutingRegistry({format:ERP_ROUTING_FORMAT,generation:(publication?.generation ?? 1)+1,current:{erp:observed.id},
      legacy:publication?.registry.legacy ?? {erp:blue.id},builds,
      apiBindings:builds.map(build => ({...binding,buildId:build.id,browserManifestSha256:build.manifestSha256}))});

    assertLock();
    ensureNoRecovery(repository, envFile);
    ready();
    const after = capacity(docker, info.DockerRootDir, current.postgres.Id, true);
    const final = inspectProject();
    assert.equal(inspectNetwork(final).Id, network.Id, 'ERP_PREVIEW_PROJECT_NETWORK_CHANGED');
    for (const role of preserved) assert.deepEqual(inspectIncarnation(final[role]), preservedIdentities[role], 'ERP_PREVIEW_EXISTING_INCARNATION_CHANGED:' + role);
    assert.deepEqual(inspectIncarnation(final[slotService]), incarnation, 'ERP_PREVIEW_SLOT_INCARNATION_CHANGED');
    return {format:'sabalan-erp-private-preview-observation/v1', servingCommit, candidateCommit:manifest.commit,
      manifestSha256:pin, backendCommit:baselineCommit,edgeImage:current['erp-release-edge']?.Image ?? running.Image,
      publicationSha256:publication?.publicationSha256 ?? null,
      slot:{...incarnation, service:slotService,slotId, buildId:observed.id, browserManifestSha256:observed.manifestSha256,
        assets:observed.assets.length}, baseline, before, after, releaseAdmission:false};
  });
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const [mode, ...args] = process.argv.slice(2);
  Promise.resolve().then(async () => {
    assert.ok(['prepare','observe'].includes(mode) && [4,5].includes(args.length),
      'Usage: erp-blue-green-preview.mjs prepare|observe <repository> <absolute-env> <absolute-artifact-manifest> <sha256>');
    const result = await preview(mode, ...args);
    console.log(JSON.stringify(result));
  }).catch(error => {
    const firstLine = error.message.split('\n')[0];
    console.error(/^(?:ERP_PREVIEW|QUALIFIED|PREBUILT|ERP_RELEASE)_[A-Z_]+(?::[A-Za-z0-9:_-]+)*$/.test(firstLine) || firstLine.startsWith('Usage:')
      ? firstLine : 'ERP_PREVIEW_OBSERVATION_FAILED');
    process.exitCode = 1;
  });
}
