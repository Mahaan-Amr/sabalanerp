import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {BrowserOperationJournal} from './browser-operation-journal.mjs';
import {BrowserRoutingStore} from './browser-routing-store.mjs';
import {erpFrontendServices,erpFrontendSlotId} from './erp-frontend-slots.mjs';
import {readPinnedContent} from './prebuilt-release-plan.mjs';
import {installPrivate,previewManifestFrom,syncDirectory} from './qualified-erp-artifacts.mjs';
import {readStorageProtection} from '../../scripts/deployment-storage.mjs';
import {assertProtectedErpRemoteMount,protectedQaSelectorEnvironment,verifyProtectedErpTarget} from './protected-erp-target.mjs';

export const previewOwnerLabel = 'io.sabalan.erp-preview.owner';
export const previewMemoryLimit = 768 * 1024 ** 2;
export const previewTmpfs = Object.freeze(['/tmp','/app/.next-build/cache']);
const format = 'sabalan-erp-private-carrier-owner/v1';
const digest = /^[a-f0-9]{64}$/;
const networkName = 'sabalanerp_app_network';
const present = file => Boolean(fs.lstatSync(file,{throwIfNoEntry:false}));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const read = file => JSON.parse(readPinnedContent(file,undefined,{privatePlan:true,maximum:4096}));
const rootFor = repository => path.join(repository,'.deploy-state/erp-blue-green');
const directoryFor = repository => path.join(rootFor(repository),'preview-carriers');

function assertPrivateDirectory(directory) {
  const stat = fs.lstatSync(directory);
  assert.ok(stat.isDirectory() && stat.uid === 0 && (stat.mode & 0o777) === 0o700
    && fs.realpathSync(directory) === directory,'ERP_PREVIEW_CARRIER_CUSTODY_UNPROVEN');
}

function persist(file,value) {
  const bytes = Buffer.from(JSON.stringify(value)+'\n');
  installPrivate(file,bytes,hash(bytes));
  syncDirectory(path.dirname(file));
}

export function previewCarrierSpec(manifest, pin, image, service, networkId, predecessor) {
  const {index,config} = manifest.images.frontend.archiveGraph;
  assert.ok([index,config].includes(image) && digest.test(pin) && digest.test(networkId)
    && (predecessor === null || digest.test(predecessor))
    && erpFrontendServices.includes(service),'ERP_PREVIEW_CARRIER_SPEC_UNPROVEN');
  return {pin,image,imageAliases:[index,config],service,networkId,predecessor,
    buildId:manifest.browserId,slotId:erpFrontendSlotId(service,manifest.browserId),
    commit:manifest.commit,sourceHash:manifest.sourceHash};
}

// The control network has a single fixed bodyless health relay. Match the
// complete server so a loopback proxy anywhere else remains a hard failure.
export function applicationProxyTargets(rendered) {
  const config = rendered.replace(/^\s*#.*$/gm,'').replace(/\s+/g,' ');
  const application = config.replace(/(?:^| )server \{ listen 172\.18\.0\.4:80; access_log off; location = \/healthz \{ limit_except GET \{ deny all; \} proxy_pass_request_body off; proxy_pass_request_headers off; proxy_set_header Host \$host; proxy_set_header Content-Length ""; proxy_pass http:\/\/127\.0\.0\.1:80\/healthz; \} location \/ \{ return 404; \} \}/,' ');
  return [...application.matchAll(/\bproxy_pass\s+([^;]+);/g)].map(match=>match[1].trim());
}

export function assertPrivatePreviewIngress(docker,nginxId,mode) {
  const targets = applicationProxyTargets(docker(['exec',nginxId,'nginx','-T']));
  const allowed = mode === 'edge' ? /^http:\/\/erp-routing-ingress:3199\/?$/
    : /^http:\/\/(?:frontend:3000|backend:5000)(?:\/[^\s;]*)?$/;
  assert.ok(targets.length > 0 && targets.every(target=>allowed.test(target)),'ERP_PREVIEW_CARRIER_PUBLIC_INGRESS_UNPROVEN');
}

export function validatePreviewCarrier(row, intent, docker, readProcess) {
  return verifyPreview(row,intent,docker,readProcess,'unless-stopped');
}

// A short-lived, never-routable observation must stay down after a host restart.
export function validateEphemeralPreview(row,intent,docker,readProcess) {
  assert.match(intent.nonce,digest);
  assert.equal(row.Config.Labels['io.sabalan.private-observation'],intent.nonce);
  return verifyPreview(row,intent,docker,readProcess,'no');
}

function verifyPreview(row,intent,docker,readProcess,restart) {
  const {service,image,commit,sourceHash,buildId,networkId} = intent.spec;
  const labels = row.Config.Labels;
  const host = row.HostConfig, state = row.State;
  assert.ok(digest.test(row.Id) && row.Image === image && row.Name === '/sabalanerp-'+service+'-1'
    && Date.parse(row.Created) >= Date.parse(intent.createdAt) && Date.parse(row.Created) <= Date.now()
    && labels['com.docker.compose.project'] === 'sabalanerp' && labels['com.docker.compose.service'] === service
    && labels['com.docker.compose.container-number'] === '1' && labels['com.docker.compose.oneoff'] === 'False'
    && labels[previewOwnerLabel] === intent.nonce && labels['io.sabalan.deployment.id'] === undefined
    && labels['io.sabalan.performance.source-commit'] === commit
    && labels['io.sabalan.performance.source-hash'] === sourceHash && labels['io.sabalan.browser.build-id'] === buildId
    && host.ReadonlyRootfs === true && host.Privileged === false && host.PublishAllPorts === false
    && host.Memory === previewMemoryLimit && host.NetworkMode === networkName
    && !Object.keys(host.PortBindings ?? {}).length && !Object.values(row.NetworkSettings.Ports ?? {}).some(Boolean)
    && !host.Binds?.length && !host.Mounts?.length && !host.CapAdd?.length
    && host.RestartPolicy?.Name === restart && host.RestartPolicy.MaximumRetryCount === 0
    && Object.keys(host.Tmpfs ?? {}).length === previewTmpfs.length
    && previewTmpfs.every(destination => host.Tmpfs[destination] === 'rw,noexec,nosuid,nodev,size=64m')
    && host.CapDrop?.length === 1 && host.CapDrop[0] === 'ALL'
    && host.SecurityOpt?.length === 1 && /^no-new-privileges[:=]true$/.test(host.SecurityOpt[0])
    && row.Mounts.every(mount => mount.Type === 'tmpfs' && previewTmpfs.includes(mount.Destination))
    && typeof state.Running === 'boolean' && state.Paused === false && state.Restarting === false && state.Dead === false,
    'ERP_PREVIEW_CARRIER_IDENTITY_UNPROVEN');
  const networks = row.NetworkSettings.Networks ?? {};
  const endpoint = networks[networkName];
  const [network] = JSON.parse(docker(['network','inspect',networkName]));
  assert.ok(network.Id === networkId && network.Name === networkName && network.Scope === 'local' && network.Driver === 'bridge'
    && network.Labels['com.docker.compose.project'] === 'sabalanerp' && network.Labels['com.docker.compose.network'] === 'app_network'
    && Object.keys(networks).every(name => name === networkName),'ERP_PREVIEW_CARRIER_NETWORK_UNPROVEN');
  const members = docker(['ps','-q','--no-trunc','--filter','label=com.docker.compose.project=sabalanerp']).trim().split(/\s+/);
  assert.ok(Object.keys(network.Containers ?? {}).every(id => members.includes(id)),'ERP_PREVIEW_CARRIER_NETWORK_UNPROVEN');
  if (state.Running) {
    assert.ok(state.Status === 'running' && state.Pid > 1 && endpoint?.NetworkID === networkId
      && endpoint.Aliases?.length === 2 && endpoint.Aliases.includes(service)
      && endpoint.Aliases.includes(row.Name.slice(1)) && Object.hasOwn(network.Containers,row.Id)
      && readProcess('/proc/'+state.Pid+'/cgroup').includes(row.Id),'ERP_PREVIEW_CARRIER_NETWORK_UNPROVEN');
  } else {
    assert.ok(['created','exited'].includes(state.Status) && state.Pid === 0 && !Object.hasOwn(network.Containers ?? {},row.Id)
      && (!endpoint || (endpoint.NetworkID === networkId && !endpoint.EndpointID && !endpoint.IPAddress && !endpoint.GlobalIPv6Address)),
      'ERP_PREVIEW_CARRIER_NETWORK_UNPROVEN');
  }
  return {id:row.Id,created:row.Created,image:row.Image};
}

export function inspectPreviewCarrier(docker, service) {
  const id = docker(['ps','-aq','--no-trunc','--filter','label=com.docker.compose.project=sabalanerp',
    '--filter','label=com.docker.compose.service='+service]).trim();
  if (!id) return null;
  assert.match(id,digest,'ERP_PREVIEW_CARRIER_CENSUS_UNPROVEN');
  const rows = JSON.parse(docker(['inspect',id]));
  assert.ok(rows.length === 1 && rows[0].Id === id,'ERP_PREVIEW_CARRIER_CENSUS_UNPROVEN');
  return rows[0];
}

function assertUnheldMarker(repository, spec, id) {
  if (id) assert.ok(!present(path.join(rootFor(repository),'retiring-'+id+'.json')),'ERP_PREVIEW_CARRIER_HELD');
  const state = path.join(repository,'.deploy-state');
  for (const name of fs.readdirSync(state).filter(name => /^qualified-erp-[a-f0-9]{64}$/.test(name))) {
    const directory = path.join(state,name);
    assertPrivateDirectory(directory);
    for (const file of fs.readdirSync(directory).filter(name => name.startsWith('online-publication-'))) {
      const intent = read(path.join(directory,file));
      assert.ok(intent.format === 'sabalan-qualified-erp-online-publication/v1'
        && intent.manifestSha256 === name.slice('qualified-erp-'.length) && digest.test(intent.predecessor)
        && file === 'online-publication-'+intent.predecessor+'.json'
        && /^sha256:[a-f0-9]{64}$/.test(intent.image) && /^erp_[a-f0-9]{32}$/.test(intent.buildId)
        && !spec.imageAliases.includes(intent.image) && intent.buildId !== spec.buildId,'ERP_PREVIEW_CARRIER_HELD');
    }
  }
}

async function assertUnheldStorage({repository,envFile,sessionFile,docker},spec) {
  const environment = readPinnedContent(envFile,undefined,{maximum:1024**2}).toString();
  const value = key => {
    const found = [...environment.matchAll(new RegExp('^'+key+'=([a-zA-Z0-9._@:/-]+)\\r?$','gm'))];
    assert.equal(found.length,1,'ERP_PREVIEW_CARRIER_STORAGE_UNPROVEN');
    return found[0][1];
  };
  const remote = path.resolve(repository,value('DEPLOYMENT_REMOTE_MOUNT_HOST'));
  const {qaPlanSha256} = verifyProtectedErpTarget(repository,envFile,protectedQaSelectorEnvironment(process.env));
  const assertRemote = () => assertProtectedErpRemoteMount(remote,value('DEPLOYMENT_BACKUP_HOST'),qaPlanSha256 !== null);
  await assertRemote();
  const volume = suffix => {
    const name = 'sabalanerp_'+suffix;
    const [row] = JSON.parse(docker(['volume','inspect',name]));
    assert.ok(row.Name === name && row.Labels['com.docker.compose.project'] === 'sabalanerp'
      && row.Labels['com.docker.compose.volume'] === suffix && path.isAbsolute(row.Mountpoint),'ERP_PREVIEW_CARRIER_STORAGE_UNPROVEN');
    return row.Mountpoint;
  };
  const coordination = volume('recovery_coordination');
  assert.ok(!present(path.join(coordination,'pending-restore.json')),'ERP_PREVIEW_CARRIER_HELD');
  const holds = await readStorageProtection([path.join(volume('backend_recovery'),'packages'),remote],[
    ...['deployment-checkpoint.json','pending-restore.json','customer-allocation-active-retention.json'].map(name=>path.join(coordination,name)),
    sessionFile,
  ]);
  await assertRemote();
  assert.ok(!spec.imageAliases.some(image=>holds.includes(image)),'ERP_PREVIEW_CARRIER_HELD');
}

async function assertUnpublished({repository,sessionFile},spec,{creating=false}={}) {
  const root = rootFor(repository);
  assert.ok(!present(path.join(root,'ingress-transition.json')),'ERP_PREVIEW_CARRIER_HELD');
  const routing = path.join(root,'publications');
  const published = present(routing) && fs.readdirSync(routing).length > 0;
  if (present(path.join(root,'adopted.json')) || present(path.join(root,'protected-detach.json'))) {
    assert.ok(published,'ERP_PREVIEW_CARRIER_CUSTODY_UNPROVEN');
  }
  if (published) {
    const store = new BrowserRoutingStore({directory:routing});
    const publication = await store.readPublication();
    const history = await store.readErpFrontendHistory();
    assertUnreferencedBuild(spec,[{builds:publication.registry.builds,history}]);
    if (creating) return;
    for (const kind of ['ui','api','socket']) {
      const journal = new BrowserOperationJournal({directory:path.join(root,'journals',kind),instanceId:'0'.repeat(64)});
      await journal.initialize();
      assert.ok(!(await journal.pending()).some(intent=>spec.imageAliases.includes(intent.image)
        || intent.buildId === spec.buildId || intent.slotId === spec.slotId),'ERP_PREVIEW_CARRIER_HELD');
    }
  }
  if (creating) return;
  const {readArchivedErpEpochs} = await import('./erp-edge-epochs.mjs');
  assertUnreferencedBuild(spec,await readArchivedErpEpochs(repository,[path.dirname(sessionFile)]));
}

// Before touching a direct host, establish that this unpublished image
// is not held by an archive, operation, routing history or recovery point.
// Removal rechecks the same constraints against the actual container.
export async function assertPrivateReturnable(context,spec) {
  context.assertIdle();
  assert.ok(spec.service==='frontend-green' && spec.predecessor===null);
  await assertUnpublished(context,spec);
  assertUnheldMarker(context.repository,spec);
  await assertUnheldStorage(context,spec);
  context.assertIdle();
}

export function assertUnreferencedBuild(spec, epochs) {
  for (const {builds,history} of epochs) {
    for (const build of [...builds,...[...history.promotedFrontends.values(),...history.retiredFrontends.values()].map(entry=>entry.build)]) {
      assert.ok(!spec.imageAliases.includes(build.image) && build.id !== spec.buildId && build.slotId !== spec.slotId,
        'ERP_PREVIEW_CARRIER_HELD');
    }
  }
}

function ensurePreviewDirectory(repository) {
  const root = rootFor(repository);
  const directory = directoryFor(repository);
  for (const target of [root,directory]) {
    if (!present(target)) {
      fs.mkdirSync(target,{mode:0o700});
      syncDirectory(path.dirname(target));
    }
    assertPrivateDirectory(target);
  }
  return directory;
}

// Recovery can cover a private Green only while the direct Blue ingress is
// unchanged. Any publication, transition, journal or extra owner needs its own
// recovery contract. The caller must compare the result with its reviewed pin.
export function privateGreenIdentity(repository,docker,baseline) {
  const root = rootFor(repository);
  const directory = directoryFor(repository);
  for (const dir of [root,directory]) assertPrivateDirectory(dir);
  assert.deepEqual(fs.readdirSync(root),['preview-carriers'],'ERP_PREVIEW_ROUTING_STATE_PRESENT');
  const service = 'frontend-green';
  const ownerFile = path.join(directory,service+'.json');
  const ownerBytes = readPinnedContent(ownerFile,undefined,{privatePlan:true,maximum:4096});
  const intent = JSON.parse(ownerBytes);
  assert.ok(intent.format===format && digest.test(intent.nonce) && intent.spec?.service===service
    && intent.spec.predecessor===null && digest.test(intent.spec.pin),'ERP_PREVIEW_CARRIER_CUSTODY_UNPROVEN');
  const artifactFile = intent.nonce+'.artifact';
  const birthFile = intent.nonce+'.birth.json';
  assert.deepEqual(fs.readdirSync(directory).sort(),[service+'.json',artifactFile,birthFile].sort(),
    'ERP_PREVIEW_UNEXPECTED_CARRIER_STATE');
  const raw = readPinnedContent(path.join(directory,artifactFile),intent.spec.pin,{privatePlan:true,maximum:64*1024});
  const manifest = previewManifestFrom(raw,intent.spec.pin);
  assert.ok(manifest.format==='sabalan-erp-private-frontend/v1' && manifest.servingCommit===baseline.commit
    && manifest.servingFrontend===baseline.frontend && manifest.servingBackend===baseline.backend,
    'ERP_PREVIEW_SERVING_IDENTITY_CHANGED');
  const spec = previewCarrierSpec(manifest,intent.spec.pin,intent.spec.image,service,intent.spec.networkId,null);
  assert.match(spec.networkId,digest);
  assert.deepEqual(intent.spec,spec,'ERP_PREVIEW_CARRIER_CUSTODY_UNPROVEN');
  const row = inspectPreviewCarrier(docker,service);
  assert.ok(row?.State.Running && row.State.Health?.Status==='healthy','ERP_PREVIEW_PRIVATE_HEALTH_REQUIRED');
  const birth = validatePreviewCarrier(row,intent,docker,file=>fs.readFileSync(file,'utf8'));
  assert.deepEqual(read(path.join(directory,birthFile)),birth,'ERP_PREVIEW_CARRIER_BIRTH_CHANGED');
  const allowed = [baseline.backendId,baseline.frontendId,baseline.nginx,row.Id];
  assert.ok(new Set(allowed).size===4 && allowed.every(id=>digest.test(id)),'ERP_PREVIEW_FLEET_INVALID');
  const [network] = JSON.parse(docker(['network','inspect',spec.networkId]));
  assert.equal(network.Id,spec.networkId);
  assert.deepEqual(Object.keys(network.Containers).sort(),allowed.sort(),'ERP_PREVIEW_FLEET_CHANGED');
  assertPrivatePreviewIngress(docker,baseline.nginx,'direct');
  return {format:'sabalan-erp-private-green-identity/v1',ownerSha256:hash(ownerBytes),
    artifactSha256:spec.pin,commit:spec.commit,container:birth.id,image:birth.image,buildId:spec.buildId,networkId:spec.networkId};
}

/** Recover a private preview slot under the caller's protected host lock. */
export async function reconcilePreviewCarrier(context,service,options={}) {
  const {repository,assertIdle} = context;
  assert.ok(erpFrontendServices.includes(service),'ERP_PREVIEW_CARRIER_SPEC_UNPROVEN');
  assertIdle();
  if (!present(directoryFor(repository)) && options.removeOnly) return null;
  const directory = ensurePreviewDirectory(repository);
  const ownerFile = path.join(directory,service+'.json');
  const relative = (nonce,suffix) => path.join(directory,nonce+suffix);
  const readIfPresent = file => present(file) ? read(file) : undefined;
  const custody = {
    readOwner:()=>readIfPresent(ownerFile),
    readArtifact:intent=>readPinnedContent(relative(intent.nonce,'.artifact'),intent.spec.pin,{privatePlan:true,maximum:64*1024}),
    readBirth:nonce=>readIfPresent(relative(nonce,'.birth.json')),
    writeBirth:(nonce,birth)=>persist(relative(nonce,'.birth.json'),birth),
    writeOwner:(intent,artifact)=>{
      installPrivate(relative(intent.nonce,'.artifact'),artifact,intent.spec.pin);
      persist(ownerFile,intent);
    },
    closeOwner:nonce=>{
      const closed = relative(nonce,'.closed.json');
      assert.ok(!present(closed),'ERP_PREVIEW_CARRIER_CUSTODY_UNPROVEN');
      fs.renameSync(ownerFile,closed);
      syncDirectory(directory);
    },
  };
  return reconcilePreviewCarrierSlot(context,service,custody,options);
}

export async function reconcilePreviewCarrierSlot(context,service,custody,{desired,artifact,create,removeOnly=false}={}) {
  const {repository,assertIdle,docker,readProcess=file=>fs.readFileSync(file,'utf8'),
    checkStorage=assertUnheldStorage,checkHistory=assertUnpublished,checkMarker=assertUnheldMarker} = context;
  assertIdle();
  let row = inspectPreviewCarrier(docker,service);
  const intent = custody.readOwner();
  if (intent) {
    assert.ok(intent.format === format && digest.test(intent.nonce) && intent.spec?.service === service
      && Date.parse(intent.createdAt)>0,'ERP_PREVIEW_CARRIER_CUSTODY_UNPROVEN');
    const original = custody.readArtifact(intent);
    assert.deepEqual(intent.spec,previewCarrierSpec(previewManifestFrom(original,intent.spec.pin),intent.spec.pin,
      intent.spec.image,service,intent.spec.networkId,intent.spec.predecessor),'ERP_PREVIEW_CARRIER_CUSTODY_UNPROVEN');
    if (row && row.Config.Labels[previewOwnerLabel] !== intent.nonce && removeOnly) return null;
    const readBirth = observed => {
      const actual = validatePreviewCarrier(observed,intent,docker,readProcess);
      const birth = custody.readBirth(intent.nonce);
      if (birth) assert.deepEqual(birth,actual,'ERP_PREVIEW_CARRIER_BIRTH_CHANGED');
      else custody.writeBirth(intent.nonce,actual);
      return actual;
    };
    if (row) {
      const birth = readBirth(row);
      if (desired && intent.spec.pin === desired.pin && intent.spec.image === desired.image
        && row.State.Running && row.State.Health?.Status === 'healthy') return row;
      const prove = async () => {
        assertIdle();
        await checkHistory(context,intent.spec);
        checkMarker(repository,intent.spec,birth.id);
        await checkStorage(context,intent.spec);
        assertIdle();
      };
      await prove();
      row = inspectPreviewCarrier(docker,service);
      assert.ok(row,'ERP_PREVIEW_CARRIER_CHANGED');
      assert.deepEqual(readBirth(row),birth,'ERP_PREVIEW_CARRIER_BIRTH_CHANGED');
      if (row.State.Running) docker(['stop','--time','30',birth.id]);
      await prove();
      row = inspectPreviewCarrier(docker,service);
      assert.ok(row && !row.State.Running,'ERP_PREVIEW_CARRIER_CHANGED');
      assert.deepEqual(readBirth(row),birth,'ERP_PREVIEW_CARRIER_BIRTH_CHANGED');
      docker(['rm',birth.id]);
      assert.equal(inspectPreviewCarrier(docker,service),null,'ERP_PREVIEW_CARRIER_CHANGED');
    }
    assertIdle();
    custody.closeOwner(intent.nonce);
  } else if (row) {
    if (removeOnly) return null;
    assert.fail('ERP_PREVIEW_CARRIER_NOT_OWNED');
  }
  if (removeOnly) return null;

  assert.ok(desired?.service === service && typeof create === 'function' && Buffer.isBuffer(artifact)
    && hash(artifact) === desired.pin,'ERP_PREVIEW_CARRIER_SPEC_UNPROVEN');
  assertIdle();
  assert.equal(inspectPreviewCarrier(docker,service),null,'ERP_PREVIEW_CARRIER_CHANGED');
  await checkHistory(context,desired,{creating:true});
  assertIdle();
  const nonce = randomBytes(32).toString('hex');
  const next = {format,nonce,createdAt:new Date().toISOString(),spec:desired};
  custody.writeOwner(next,artifact);
  assertIdle();
  create(nonce);
  row = inspectPreviewCarrier(docker,service);
  assert.ok(row,'ERP_PREVIEW_CARRIER_CHANGED');
  custody.writeBirth(nonce,validatePreviewCarrier(row,next,docker,readProcess));
  return row;
}
