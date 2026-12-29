import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {BrowserRoutingPublicationLock, BrowserRoutingStore} from './browser-routing-store.mjs';
import {assertDispatchActivation} from './erp-api-carrier.mjs';
import {candidateGit,inspectBlueGreenCandidate,inspectVersionedCandidate,inspectPairedUiCandidate} from './erp-blue-green-candidate.mjs';
import {readPinnedContent, validateInstalledApplicationGraph} from './prebuilt-release-plan.mjs';
import {assertProtectedErpRemoteMount,protectedQaSelectorEnvironment,verifyProtectedErpTarget} from './protected-erp-target.mjs';
import {productionImageStore} from './production-image-execution-binding.mjs';
import {validateMaintenanceBinding} from '../../backend/scripts/maintenance-image-binding.mjs';
import {loseErpQaAcknowledgement,readErpQaRehearsalAuthority,recordQaErpBootstrap,verifyErpBootstrapAuthority,
  verifyErpNativeQualification} from './erp-edge-native-qualification.mjs';
import {assertErpLoginBuild,erpReturnProbes,erpFrontendRotationPlan,erpFrontendService,verifyErpBrowserReadback,verifyErpRestore,verifyRetiredApi} from './erp-frontend-slots.mjs';
import {assertTerminalAcksIdle,openNativeErpRetirementChannel} from './erp-edge-retirement-channel.mjs';

const project = 'sabalanerp';
const directoryName = '.deploy-state/erp-blue-green';
const fields = /^[A-Za-z0-9_-]{1,160}$/;
const hash = /^[a-f0-9]{64}$/;
const id = /^[a-f0-9]{64}$/;
const image = /^sha256:[a-f0-9]{64}$/;
const here = path.dirname(fileURLToPath(import.meta.url));
const nativeEnvironment = {PATH:'/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL:'C'};

// The independently installed approval is outside the checkout, artifact and
// qualification. No digest from the candidate or preview can authorize itself.
export async function reviewedApiSource({repository, publicationSha256, workerSha256,
  candidate, worker, browser, blueId, carriers, artifactManifestSha256, qaPlanSha256}) {
  assert.match(candidate,/^[a-f0-9]{40}$/);
  assert.match(artifactManifestSha256,hash);
  if (qaPlanSha256 !== null) assert.match(qaPlanSha256,hash);
  const blue = carriers.get(blueId);
  assert.ok(blue?.paired && blue.commit===browser,'ERP_RELEASE_PRIOR_PAIR_REQUIRED');
  const retainedApis = [...carriers].filter(([key])=>key!==blueId).map(([,row])=>row.commit);
  const file = '/etc/sabalan-runtime/erp-api-reviews/'+candidate+'.json';
  const read = pin => {
    const directory = fs.lstatSync(path.dirname(file));
    assert.ok(directory.isDirectory() && directory.uid===0 && !(directory.mode & 0o022),
      'ERP_RELEASE_PRIVATE_APPROVAL_DIRECTORY_REQUIRED');
    return readPinnedContent(file,pin,{privatePlan:true,maximum:4096});
  };
  const bytes = read();
  const pin = createHash('sha256').update(bytes).digest('hex');
  const approval = JSON.parse(bytes);
  assert.match(approval.reviewSha256,hash);
  assert.deepEqual(approval,{format:'sabalan-independent-api-approval/v1',candidate,
    artifactManifestSha256,qaPlanSha256,reviewSha256:approval.reviewSha256,
    decision:'approve-private-qualification'});
  const {reviewErpApiFleet} = await import('./erp-fleet-review.mjs');
  const result = reviewErpApiFleet(repository,{publicationSha256,workerSha256,browser,
    api:blue.commit,worker,candidate,retainedApis},approval.reviewSha256);
  assert.equal(result.route,'private-qualification-only','ERP_RELEASE_API_REVIEW_REQUIRED');
  assert.equal(result.source.route,'paired-api-qualification');
  assert.equal(result.productionAdmission,false);
  assert.equal(result.onlineMutation,false);
  const recheck = () => { read(pin); };
  recheck();
  return {source:result.source,approvalSha256:pin,recheck};
}

function native(repository, program, args, input) {
  try {
    return execFileSync(program,args,{cwd:repository,input,encoding:'utf8',timeout:45000,maxBuffer:16 * 1024 ** 2,
      env:nativeEnvironment,stdio:[input?'pipe':'ignore','pipe','pipe']});
  } catch {
    throw new Error('ERP_ROUTING_NATIVE_OBSERVATION_FAILED:' + program);
  }
}

// The standalone recovery pin covers a direct four-service fleet. Changing that
// fleet must never implicitly retire an active or boot-enabled listener.
export function assertErpEdgeRecoveryHandoff(repository, mode='preview', qualification='-') {
  if (repository==='/opt/sabalanerp' && fs.existsSync('/etc/sabalan-postgres/pin.json')) {
    assertProtectedLock(repository);
    const result = execFileSync('/usr/bin/python3',['-IB',path.join(here,'erp_native_release.py'),
      ...(mode==='preview' ? ['check'] : ['enrollment',mode,qualification])], {cwd:repository,timeout:60000,encoding:'utf8',
      env:{...nativeEnvironment,SABALAN_EDGE_ADVISORY_PID:process.env.SABALAN_EDGE_ADVISORY_PID || ''},
      stdio:['ignore','pipe','inherit','ignore','ignore','ignore','ignore','ignore','ignore',9]});
    assertProtectedLock(repository);
    return result;
  }
  const stateRoot = path.join(repository,'.deploy-state');
  assert.ok(fs.realpathSync(stateRoot)===stateRoot && !fs.readdirSync(stateRoot)
    .some(name=>/^runtime-(?:pending-)?[a-f0-9]{64}\.json$/.test(name)),
    'ERP_EDGE_STANDALONE_RECOVERY_ACTIVE');
  const peer = path.join(repository,'deploy/runtime-peer');
  assert.ok(fs.lstatSync(peer).isDirectory() && fs.realpathSync(peer)===peer &&
    fs.readdirSync(peer).every(name=>name==='.gitignore'),'ERP_EDGE_STANDALONE_RECOVERY_ACTIVE');
  if (repository==='/opt/sabalanerp' && fs.lstatSync('/etc/systemd/system/sabalan-runtime.socket',{throwIfNoEntry:false})) {
    const state = native(repository,'/usr/bin/systemctl',['show','--property=ActiveState,UnitFileState','sabalan-runtime.socket']);
    assert.deepEqual(state.trim().split('\n').sort(),['ActiveState=inactive','UnitFileState=disabled'],
      'ERP_EDGE_STANDALONE_RECOVERY_ACTIVE');
  }
}

export function assertProtectedLock(repository) {
  const file = path.join(repository,'.deploy-state/deployment.lock');
  const bound = fs.fstatSync(9,{bigint:true});
  const named = fs.lstatSync(file,{bigint:true});
  assert.equal(fs.realpathSync(file),file);
  assert.ok(bound.isFile() && bound.uid === 0n && bound.nlink === 1n && !(bound.mode & 0o022n)
    && bound.dev === named.dev && bound.ino === named.ino, 'ERP_ROUTING_PROTECTED_LOCK_REQUIRED');
  const fdInfo = fs.readFileSync('/proc/self/fdinfo/9','utf8');
  assert.ok([...fdInfo.matchAll(/^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+[0-9a-f]+:[0-9a-f]+:(\d+)\s+0\s+EOF\s*$/gm)]
    .some(match => match[1] === String(bound.ino)), 'ERP_ROUTING_PROTECTED_LOCK_REQUIRED');
}

async function checksum(file) {
  const state = createHash('sha256');
  const stream = fs.createReadStream(file,{flags:fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW});
  for await (const bytes of stream) state.update(bytes);
  return state.digest('hex');
}

const advisoryMatch = holder => `SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON l.pid = a.pid WHERE l.locktype = 'advisory'
    AND l.granted AND l.mode = 'ExclusiveLock' AND l.classid = 0 AND l.objid = 741936425 AND l.objsubid = 1
    AND a.application_name = '${holder}' AND a.datname = 'postgres'`;

async function acquireOnlineAdvisory(repository,docker,postgres) {
  const holder = 'sabalan-edge-' + randomBytes(16).toString('hex');
  const child = spawn('docker',['--host','unix:///var/run/docker.sock','exec','-i','-e','PGAPPNAME='+holder,postgres,
    'sh','-ec','exec psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres'],
  {cwd:repository,env:nativeEnvironment,stdio:['pipe','ignore','ignore']});
  let processError;
  child.on('error', error => {processError=error;});
  child.stdin.on('error', error => {processError=error;});
  // The psql connection is kept open by its private input pipe. It terminates
  // on EOF or process loss, releasing exactly the canonical advisory lock.
  child.stdin.write('SELECT pg_try_advisory_lock(741936425);\n');
  const count = () => docker(['exec','-i',postgres,'sh','-ec',
    'exec psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres'],`SELECT count(*) FROM (${advisoryMatch(holder)}) owned;`).trim();
  const release = async () => {
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) await Promise.race([
      new Promise(resolve => child.once('close', resolve)),new Promise(resolve => setTimeout(resolve,3000)),
    ]);
    assert.equal(count(),'0','ERP_ROUTING_ADVISORY_RELEASE_UNPROVEN');
  };
  try {
    for (let attempt=0;attempt<10;attempt++) {
      if (processError || child.exitCode !== null || child.signalCode !== null) throw new Error('ERP_ROUTING_ADVISORY_OWNER_FAILED');
      if (count() === '1') return {holder,release};
      await new Promise(resolve => setTimeout(resolve,500));
    }
    throw new Error('ERP_ROUTING_ADVISORY_BUSY');
  } catch(error) {
    // Cancel a possibly waiting lock request before another deployment proceeds.
    child.kill('SIGTERM');
    await release();
    throw error;
  }
}


const checkpointTool = ['-IB',path.join(here,'erp_native_checkpoint.py')];
const protectedIO = ['pipe','pipe','ignore','ignore','ignore','ignore','ignore','ignore','ignore',9];
async function nativeLockChannel(child) {
  const closed = new Promise(resolve=>child.once('close',resolve));
  // One bounded response per request, including the initial hello. Never
  // buffer unsolicited output for a later observation on this lock channel.
  let pending, broken=false, releasing=false;
  function invalidate() {
    broken=true;
    pending?.finish(null);
  }
  child.on('error',invalidate);
  if (!child.stdin || !child.stdout) {
    child.kill();
    await closed;
    throw new Error('ERP_ROUTING_NATIVE_CHANNEL_UNAVAILABLE');
  }
  child.stdin.on('error',invalidate);
  child.stdout.on('error',invalidate);
  child.stdout.on('end',()=>{if (!releasing) invalidate();});
  child.stdout.on('data',part=>{
    if (!pending || pending.size+part.length>512) return invalidate();
    pending.size+=part.length;
    pending.parts.push(part);
    const lf=part.indexOf(10);
    if (lf<0) return;
    if (lf!==part.length-1) return invalidate();
    pending.finish(Buffer.concat(pending.parts).toString('utf8'));
  });
  closed.then(()=>{if (!releasing || pending) invalidate();});
  function readLine() {
    assert.ok(!broken && !pending && !releasing,'ERP_ROUTING_NATIVE_CHANNEL_UNAVAILABLE');
    return new Promise(resolve=>{
      const timer=setTimeout(invalidate,45000);
      pending={size:0,parts:[],finish(value){
        clearTimeout(timer);
        pending=undefined;
        resolve(value);
      }};
    });
  }
  async function abort() {
    invalidate();
    // EOF lets the Python context manager close its advisory client first.
    // Escalate only against this child if the owner stops responding.
    child.stdin.destroy();
    const terminate=setTimeout(()=>child.kill('SIGTERM'),5000);
    const force=setTimeout(()=>child.kill('SIGKILL'),10000);
    try {await closed;}
    finally {clearTimeout(terminate);clearTimeout(force);}
  }
  async function release() {
    assert.ok(!releasing,'ERP_ROUTING_NATIVE_RELEASE_REPEATED');
    releasing=true;
    let timer;
    try {
      child.stdin.end('release\n');
      const code=await Promise.race([closed,new Promise(resolve=>{
        timer=setTimeout(()=>resolve(null),45000);
      })]);
      assert.ok(code===0 && !broken,'ERP_ROUTING_NATIVE_LOCK_LOST');
    } catch (error) {
      await abort();
      throw error;
    } finally {clearTimeout(timer);}
  }
  try {
    const raw = await readLine();
    assert.ok(raw && !broken && raw.split(',').length===3,'ERP_ROUTING_NATIVE_LOCK_REQUIRED');
    const proof = JSON.parse(raw);
    assert.deepEqual(Object.keys(proof).sort(),['holder','lockBirth','lockPid']);
    assert.match(proof.holder,/^sabalan-lock-edge-[0-9a-f]{32}$/);
    assert.ok(Number.isSafeInteger(proof.lockPid) && proof.lockPid>0);
    assert.match(proof.lockBirth,/^\d+\.\d{6}$/);
    return {proof,readLine,release,abort};
  } catch(error) {
    await abort();
    throw error;
  }
}

async function acquireNativeAdvisory(repository) {
  const child = spawn('/usr/bin/python3',[...checkpointTool,'hold-online'],
    {cwd:repository,env:nativeEnvironment,stdio:protectedIO});
  const {proof:{holder,lockPid,lockBirth},release}=await nativeLockChannel(child);
  return {holder,lockPid,lockBirth,release};
}

// Private one-shot observation. Never return the holder to publication or
// retry through hold-online. Expose the negative result only after release.
async function inspectSmsReturn(repository) {
  assertProtectedLock(repository);
  const child=spawn('/usr/bin/python3',[...checkpointTool,'hold-sms-return'],
    {cwd:repository,env:nativeEnvironment,stdio:protectedIO});
  const channel=await nativeLockChannel(child);
  const expected={observation:'sms-return',productionAdmission:false,rollbackAllowed:false,workerStartAllowed:false};
  try {
    assertProtectedLock(repository);
    const line=channel.readLine();
    child.stdin.write('inspect-sms-return\n');
    const response=await line;
    // Four scalar values without commas. Reject duplicate keys too.
    assert.ok(response && child.exitCode===null && child.signalCode===null
      && !response.includes('\r') && response.split(',').length===4);
    assert.deepEqual(JSON.parse(response),expected);
    assertProtectedLock(repository);
  } catch {
    await channel.abort();
    throw new Error('ERP_ROUTING_SMS_OBSERVATION_UNPROVEN');
  }
  await channel.release();
  return Object.freeze(expected);
}

function nativeCheckpoint(repository,authority) {
  const result = spawnSync('/usr/bin/python3',checkpointTool,{cwd:repository,env:nativeEnvironment,
    input:JSON.stringify(authority),encoding:'utf8',stdio:protectedIO,timeout:60000,maxBuffer:16384});
  assert.equal(result.status,0,'ERP_ROUTING_NATIVE_CHECKPOINT_UNPROVEN');
  return JSON.parse(result.stdout);
}

/** Protected deployment integration point. This does not open maintenance or
 * expose the edge, and has no standalone writer CLI. The caller must retain the
 * canonical host FD, database lease, verified checkpoint and public boundary. */
export async function publishProtectedErpRouting({repository,envFile,operation,expectedPublicationSha256,artifactManifestFile,artifactManifestSha256,
  qualificationFile,qualificationSha256,retirementService,qaAuthority}) {
  assert.ok(process.platform === 'linux' && process.getuid() === 0 && fs.statSync('/var/run/docker.sock').isSocket(), 'ERP_ROUTING_NATIVE_OWNER_REQUIRED');
  assert.equal(fs.realpathSync(repository),repository);
  assert.ok(['bootstrap','promote','rollback','observe-rollback','observe','restore','observe-restore','retire-slot'].includes(operation), 'ERP_ROUTING_OPERATION_INVALID');
  const online = operation !== 'bootstrap';
  assertProtectedLock(repository);
  const target = verifyProtectedErpTarget(repository,envFile,online ? process.env : protectedQaSelectorEnvironment(process.env));
  const qa = target.qaPlanSha256 !== null;
  const environment = readPinnedContent(envFile,undefined,{maximum:1024 ** 2}).toString();
  const value = key => {
    const entries = [...environment.matchAll(new RegExp('^'+ key +'=([a-zA-Z0-9._/-]+)\\r?$', 'gm'))];
    assert.equal(entries.length,1,'ERP_ROUTING_PROTECTED_ENV_REQUIRED');
    return entries[0][1];
  };
  const reportDirectory = path.resolve(repository,value('DEPLOYMENT_REPORT_DIR_HOST'));
  const remoteRoot = path.resolve(repository,value('DEPLOYMENT_REMOTE_MOUNT_HOST'));
  const backupHost = value('DEPLOYMENT_BACKUP_HOST');
  const assertRemote = () => assertProtectedErpRemoteMount(remoteRoot,backupHost,qa);
  const domain = value('DOMAIN');
  const retiredDomain = value('INQUIRY_DOMAIN');
  const publicCurl = qa ? ['--disable','--resolve',domain+':443:127.0.0.1','--resolve',retiredDomain+':443:127.0.0.1'] : [];
  assert.match(domain,/^(?:[a-z0-9-]+\.)+[a-z0-9]+$/);
  assert.match(retiredDomain,/^(?:[a-z0-9-]+\.)+[a-z0-9]+$/);
  const sessionFile = path.join(reportDirectory,'active-deployment-session.json');
  const readSession = () => JSON.parse(readPinnedContent(sessionFile,undefined,{maximum:1024 ** 2}));
  const qualification = {file:qualificationFile,sha256:qualificationSha256,repository,envFile,operation:'promote'};
  if (qaAuthority) assert.ok(qa && ['promote','observe','rollback','observe-rollback'].includes(operation),'ERP_EDGE_QA_REHEARSAL_AUTHORITY_REQUIRED');
  const decision = qaAuthority
    ? readErpQaRehearsalAuthority(qaAuthority,{repository,envFile,artifactManifestFile,artifactManifestSha256,operation})
    : online ? verifyErpNativeQualification(qualification) : verifyErpBootstrapAuthority(qualification);
  const initialSession = online ? null : readSession();
  if (initialSession) {
    assert.match(initialSession.deploymentId,fields);
    assert.match(initialSession.releaseId,fields);
    assert.match(initialSession.targetCommit,/^[a-f0-9]{40}$/);
    assert.match(initialSession.leaseToken,fields);
    assert.equal(initialSession.phase,'GATES_PASSED','ERP_ROUTING_CANONICAL_GATES_REQUIRED');
    assert.ok(initialSession.bootstrap === false, 'ERP_ROUTING_ESTABLISHED_PROTECTED_STATE_REQUIRED');
    if (qa) assert.deepEqual(validateMaintenanceBinding(initialSession.maintenanceImages).content.target,target,
      'ERP_ROUTING_QA_SESSION_TARGET_CHANGED');
  }
  const docker = (args,input) => native(repository,'docker',['--host','unix:///var/run/docker.sock',...args],input);
  function service(service,allowStopped=false) {
    const container = docker(['ps',allowStopped?'-aq':'-q','--no-trunc','--filter','label=com.docker.compose.project='+project,
      '--filter','label=com.docker.compose.service='+service]).trim();
    if (!container && allowStopped) return null;
    assert.match(container,id,'ERP_ROUTING_SINGLE_SERVICE_REQUIRED:' + service);
    const [row] = JSON.parse(docker(['inspect',container]));
    assert.match(row.Image,image);
    assert.equal(row.Config.Labels['com.docker.compose.oneoff'],'False');
    assert.equal(row.Config.Labels['com.docker.compose.project'],project);
    assert.equal(row.Config.Labels['com.docker.compose.service'],service);
    if (!allowStopped || row.State.Running) {
      assert.equal(row.State.Status,'running');
      assert.ok(fs.readFileSync('/proc/'+row.State.Pid+'/cgroup','utf8').includes(row.Id),'ERP_ROUTING_NATIVE_INCARNATION_REQUIRED');
    } else assert.equal(row.State.Status,'exited','ERP_ROUTING_STOPPED_SLOT_UNPROVEN');
    return row;
  }
  const root = path.join(repository,directoryName);
  const routingDirectory = path.join(root,'publications');
  const confirmingRollback = operation === 'observe-rollback';
  const confirmingSwitch = confirmingRollback || operation==='observe-restore';
  const observation = confirmingSwitch ? {expectedRollbackFrom:expectedPublicationSha256} : {};
  if (confirmingSwitch) assert.match(expectedPublicationSha256,hash);
  const initialHead = online ? await new BrowserRoutingStore({directory:routingDirectory}).readPublication(observation) : null;
  if (online && !confirmingSwitch) assert.equal(initialHead.publicationSha256,expectedPublicationSha256,'ERP_ROUTING_PREDECESSOR_CHANGED');
  const physical = initialHead?.registry.builds.map(build=>erpFrontendService(build.slotId,build.id)) ?? ['frontend'];
  assert.equal(new Set(physical).size,physical.length,'ERP_ROUTING_PHYSICAL_SLOT_REUSED');
  const hostDatabase = Boolean(fs.lstatSync('/etc/sabalan-postgres/pin.json',{throwIfNoEntry:false}));
  if (hostDatabase) {
    assert.ok(!qa && repository==='/opt/sabalanerp' && envFile===repository+'/deploy/.env.prod',
      'ERP_ROUTING_NATIVE_TARGET_REQUIRED');
  }
  const baseline = Object.fromEntries(['backend',...(hostDatabase ? [] : ['postgres']),'nginx','erp-release-edge',...physical].map(role => [role,service(role)]));
  const edge = baseline['erp-release-edge'];
  if (qa) {
    assert.deepEqual(baseline.nginx.HostConfig.PortBindings, {
      '80/tcp': [{HostIp:'127.0.0.1',HostPort:'80'}], '443/tcp': [{HostIp:'127.0.0.1',HostPort:'443'}],
    }, 'ERP_ROUTING_QA_LOOPBACK_INGRESS_REQUIRED');
  }
  assert.equal(edge.Image,decision.edgeImage,'ERP_ROUTING_QUALIFIED_EDGE_CHANGED');
  assert.equal(baseline.backend.Image,decision.backendImage,'ERP_ROUTING_QUALIFIED_BACKEND_CHANGED');
  assert.equal(baseline.backend.Config.Labels['io.sabalan.performance.source-commit'],decision.backendCommit);
  if (!online) {
    assert.equal(baseline.frontend.Image,decision.blueImage,'ERP_ROUTING_QUALIFIED_BLUE_CHANGED');
    assert.equal(baseline.frontend.Config.Labels['io.sabalan.performance.source-commit'],decision.servingCommit);
  }
  for (const build of initialHead?.registry.builds ?? []) {
    const carrier = baseline[erpFrontendService(build.slotId,build.id)];
    assert.equal(carrier.Image,build.image,'ERP_ROUTING_RETAINED_IMAGE_CHANGED');
    assert.equal(carrier.Config.Labels['io.sabalan.browser.build-id'],build.id,'ERP_ROUTING_RETAINED_BROWSER_CHANGED');
  }
  assert.ok(!edge.HostConfig.PublishAllPorts && !Object.keys(edge.HostConfig.PortBindings ?? {}).length
    && !Object.values(edge.NetworkSettings.Ports).some(Boolean) && edge.HostConfig.ReadonlyRootfs,'ERP_ROUTING_EDGE_NOT_PRIVATE');
  const mount = destination => edge.Mounts.find(mount => mount.Destination === destination);
  assert.equal(mount('/run/sabalan-erp-publications')?.Source,path.join(root,'publications'));
  assert.equal(mount('/run/sabalan-erp-publications').RW,false);
  assert.equal(mount('/run/sabalan-erp-edge')?.Source,path.join(root,'configuration'));
  assert.equal(mount('/run/sabalan-erp-edge').RW,false);
  assert.equal(mount('/app/erp-edge-journals')?.Source,path.join(root,'journals'));
  if (decision.api) {
    const scripts=mount('/opt/sabalan-edge');
    assert.ok(scripts?.Type==='bind' && !scripts.RW,'ERP_ROUTING_EDGE_SCRIPTS_REQUIRED');
    for (const file of ['erp-blue-green-edge-service.mjs','browser-release-routing.mjs','api-release-routing.mjs',
      'browser-release-proxy.mjs','socket-release-proxy.mjs','release-endpoint-catalog.mjs',
      'common-release-edge.mjs','erp-edge-retirement-channel.mjs']) {
      const expected=createHash('sha256').update(fs.readFileSync(path.join(here,file))).digest('hex');
      readPinnedContent(path.join(scripts.Source,file),expected,{maximum:1024**2});
    }
  }
  const ingressConfiguration = JSON.parse(readPinnedContent(path.join(root,'configuration','ingress.json'),undefined,{privatePlan:true,maximum:4096}));
  const network = project+'_erp_edge_ingress';
  assert.deepEqual(ingressConfiguration,{domain,ingressAddress:baseline.nginx.NetworkSettings.Networks[network]?.IPAddress,
    listenAddress:edge.NetworkSettings.Networks[network]?.IPAddress});
  const [privateNetwork] = JSON.parse(docker(['network','inspect',network]));
  assert.equal(privateNetwork.Internal,true,'ERP_ROUTING_PRIVATE_NETWORK_REQUIRED');
  assert.deepEqual(Object.keys(privateNetwork.Containers).sort(),[baseline.nginx.Id,edge.Id].sort(),'ERP_ROUTING_PRIVATE_INGRESS_CENSUS_CHANGED');
  const baselineIdentity = nativeIdentity(baseline);
  function nativeIdentity(rows) {
    return Object.fromEntries(Object.entries(rows).map(([role,row]) => [role,[row.Id,row.Image,row.State.Pid,row.State.StartedAt]]));
  }

  const assertNoActiveSession = () => {
    for (const file of [sessionFile,path.join(root,'ingress-transition.json'),path.join(root,'protected-detach.json'),
      path.join(repository,'.deploy-state/system-recovery-backup-active.json')]) {
      assert.equal(fs.lstatSync(file,{throwIfNoEntry:false}),undefined,'ERP_ROUTING_ACTIVE_PROTECTED_OPERATION');
    }
  };
  let nativeRelease, refreshedChecksum;
  if (online) {
    assertNoActiveSession();
    const adoption = JSON.parse(readPinnedContent(path.join(root,'adopted.json'),undefined,{privatePlan:true,maximum:4096}));
    assert.equal(adoption.format,'sabalan-erp-edge-adoption/v1');
    assert.equal(adoption.commit,decision.backendCommit);
    assert.equal(adoption.edgeImage,edge.Image);
    assert.equal(adoption.backendImage,baseline.backend.Image);
    if (hostDatabase) {
      assert.match(adoption.deploymentId,/^deploy-[A-Za-z0-9_-]{1,43}$/);
      const releases=baseline.backend.Config.Env.filter(line=>line.startsWith('DEPLOYMENT_RELEASE_ID='));
      assert.equal(releases.length,1);
      const deploymentId='deploy-'+releases[0].slice('DEPLOYMENT_RELEASE_ID='.length);
      nativeRelease={deploymentId,releaseId:deploymentId.slice(7),targetCommit:adoption.commit};
      if (deploymentId!==adoption.deploymentId) {
        const {nativeEdgeRelease}=await import('./erp-edge-refresh.mjs');
        const policy=JSON.parse(readPinnedContent('/etc/sabalan-runtime/erp-edge.json',undefined,
          {privatePlan:true,maximum:16384}));
        const refreshed=nativeEdgeRelease(adoption,deploymentId,policy.mounted);
        assert.equal(policy.mountedSha256,refreshed.treeSha256);
        assert.equal(mount('/opt/sabalan-edge')?.Source,'/var/lib/sabalan-blue-green/'+policy.mounted+'/deploy/scripts');
        refreshedChecksum=refreshed.checkpoint;
      }
    }
  }
  let databaseProof;
  function verifyNativeFleet() {
    const socket = '/run/sabalan-postgres';
    const mounts = baseline.backend.Mounts.filter(m=>m.Destination===socket);
    assert.ok(mounts.length===1 && mounts[0].Type==='bind' && mounts[0].Source===socket
      && mounts[0].RW===false && mounts[0].Propagation==='rprivate','ERP_ROUTING_DATABASE_MOUNT');
    const binding = nativeRelease ?? initialSession;
    for (const [key,value] of Object.entries({APP_COMMIT:binding.targetCommit,
      DEPLOYMENT_RELEASE_ID:binding.releaseId,DEPLOYMENT_APPLICATION_TOPOLOGY:'erp-only'})) {
      assert.deepEqual(baseline.backend.Config.Env.filter(line=>line.startsWith(key+'=')),[key+'='+value],
        'ERP_ROUTING_BACKEND_RELEASE_CHANGED');
    }
    const retained = service('postgres',true);
    assert.ok(retained && retained.State.Status==='exited' && !retained.State.Running,
      'ERP_ROUTING_DATABASE_CONTAINER_CONFLICT');
    assert.equal(retained.Image,decision.postgresImage,'ERP_ROUTING_DATABASE_ROLLBACK_IMAGE_CHANGED');
    return [retained.Id,retained.Image,retained.State.FinishedAt];
  }
  const retainedDatabase = hostDatabase ? verifyNativeFleet() : null;
  const advisory = !online ? null : hostDatabase ? await acquireNativeAdvisory(repository)
    : await acquireOnlineAdvisory(repository,docker,baseline.postgres.Id);
  try {return await runPublication();} finally {await advisory?.release();}

  async function runPublication() {
  const {deploymentId,releaseId,targetCommit,leaseToken} = initialSession ?? {};
  function readyFor(registry,id=registry?.current.erp) {
    const binding = registry?.apiBindings.find(row=>row.buildId===id);
    assert.ok(!registry || binding,'ERP_ROUTING_BACKEND_BINDINGS_CHANGED');
    return {ready:true,runtimeRole:binding && binding.slotId!=='backend_single'?'erp-api':'standalone'};
  }
  // The head and all carriers stay pinned. Only the exact failed producer
  // may fail readiness, including during the store's rollback ownership check.
  let returnSource = operation==='rollback' ? initialHead.registry.current.erp
    : confirmingRollback ? initialHead.rollbackBuildId : undefined;
  async function assertOperationalAuthority() {
    assertProtectedLock(repository);
    await assertRemote();
    if (online) assertNoActiveSession();
    else {
      const currentSession = readSession();
      for (const key of ['phase','deploymentId','releaseId','targetCommit','leaseToken']) assert.equal(currentSession[key],initialSession[key], 'ERP_ROUTING_SESSION_CHANGED');
    }
    assert.deepEqual(nativeIdentity(Object.fromEntries(Object.keys(baseline).map(role => [role,service(role)]))),baselineIdentity,'ERP_ROUTING_BINDING_CHANGED');
    const active = online ? `d.phase IN ('COMPLETED','COMPLETED_WITH_NOTIFICATION_FAILURE','ABORTED') AND d."activeKey" IS NULL
      AND NOT EXISTS (SELECT 1 FROM deployment_operations running WHERE running."activeKey" IS NOT NULL)`
      : `d.id = '${deploymentId}' AND d."releaseId" = '${releaseId}' AND d."targetCommit" = '${targetCommit}'
      AND d."leaseToken" = '${leaseToken}' AND d.phase = 'GATES_PASSED' AND d."activeKey" IS NOT NULL AND d."leaseExpiresAt" > CURRENT_TIMESTAMP`;
    const holder = online ? advisory.holder : 'sabalan-lock-' + deploymentId;
    const sql = `SELECT json_build_object('id', d.id, 'releaseId', d."releaseId", 'checksum', d."checkpointJson"->>'checksum', 'size', d."checkpointJson"->>'size')
      FROM deployment_operations d WHERE ${active}
      AND d."checkpointJson" @> '{"localVerified":true,"remoteVerified":true,"restoreVerified":true,"manifestReadable":true}'::jsonb
      AND d."checkpointJson"->'sourceDatabase'->>'systemIdentifier' = (SELECT system_identifier::text FROM pg_control_system())
      AND EXISTS (${advisoryMatch(holder)})
      AND (${online ? "current_setting('max_connections')::integer - current_setting('superuser_reserved_connections')::integer - (SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'client backend') >= 10" : 'TRUE'})
      ORDER BY d."startedAt" DESC LIMIT 1;`;
    const proof = hostDatabase ? nativeCheckpoint(repository,online ? {holder,...nativeRelease} :
      {deploymentId,releaseId,targetCommit,leaseToken}) : null;
    if (hostDatabase) {
      assert.deepEqual(verifyNativeFleet(),retainedDatabase);
      assert.match(proof.checkpoint.readerReceipt,hash);
      assert.match(proof.checkpoint.paperReceipt,hash);
      assert.notEqual(proof.checkpoint.readerReceipt,proof.checkpoint.paperReceipt);
      assertDispatchActivation(baseline.backend,proof.checkpoint.dispatchEffectiveAt);
      if (online) {
        assert.equal(proof.checkpoint.lockPid,advisory.lockPid);
        assert.equal(proof.checkpoint.lockBirth,advisory.lockBirth);
      }
      databaseProof ??= proof;
      assert.deepEqual(proof,databaseProof,'ERP_ROUTING_NATIVE_OWNER_CHANGED');
    }
    const observed = hostDatabase ? null : docker(['exec','-i','-e','PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=5000',baseline.postgres.Id,
      'sh','-ec','exec psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],sql).trim();
    const checkpoint = hostDatabase ? proof.checkpoint : JSON.parse(observed);
    assert.match(checkpoint.id,fields);
    assert.match(checkpoint.releaseId,fields);
    assert.match(checkpoint.checksum,hash);
    if (refreshedChecksum) assert.equal(checkpoint.checksum,refreshedChecksum,'ERP_REFRESH_CHECKPOINT_CHANGED');
    assert.ok(Number.isSafeInteger(Number(checkpoint.size)) && Number(checkpoint.size) > 0);
    const rendered = docker(['exec',baseline.nginx.Id,'nginx','-T']);
    if (hostDatabase) {
      const nginx = baseline.nginx;
      const socket = '/run/sabalan-ingress';
      const mounts = nginx.Mounts.filter(m=>m.Destination===socket);
      assert.ok(mounts.length===1 && mounts[0].Type==='bind' && mounts[0].Source===socket
        && mounts[0].RW && fs.lstatSync(socket+'/upstream.sock').isSocket(),'ERP_ROUTING_PRIVATE_SOCKET_REQUIRED');
      assert.ok(!nginx.HostConfig.PublishAllPorts && !Object.keys(nginx.HostConfig.PortBindings ?? {}).length
        && !Object.values(nginx.NetworkSettings.Ports).some(Boolean),'ERP_ROUTING_PUBLIC_PORT_CONFLICT');
      const template = docker(['exec',nginx.Id,'cat','/etc/nginx/conf.d/erp-edge.conf.template']);
      assert.equal(createHash('sha256').update(template).digest('hex'),
        'ae1b27174a252ddf61472bb96154807db67035bfdd42c873e7765bb2df0d580a','ERP_ROUTING_PRIVATE_TEMPLATE_CHANGED');
      assert.equal(domain,'sabalanerp.com');
      assert.equal(retiredDomain,'inquiry.sabalanerp.com');
      const expected = template.replaceAll('${DOMAIN}',domain).replaceAll('${INQUIRY_DOMAIN}',retiredDomain);
      assert.equal(docker(['exec',nginx.Id,'cat','/etc/nginx/conf.d/default.conf']),expected);
      assert.ok(rendered.includes(expected),'ERP_ROUTING_PRIVATE_CONFIGURATION_NOT_LOADED');
    }
    assert.match(rendered,/proxy_pass\s+http:\/\/erp-routing-ingress:3199\/?;/,'ERP_ROUTING_CANONICAL_EDGE_INGRESS_REQUIRED');
    assert.doesNotMatch(rendered,/proxy_pass\s+http:\/\/(?:frontend(?:-green|-staging)?|backend)(?=[:/;])/,'ERP_ROUTING_ALTERNATE_INGRESS_PRESENT');
    assert.match(rendered,/include\s+\/etc\/nginx\/maintenance-check\.conf;/,'ERP_ROUTING_MAINTENANCE_FENCE_REQUIRED');
    if (online) {
      const info = JSON.parse(docker(['info','--format','{{json .}}']));
      const disk = fs.statfsSync(info.DockerRootDir,{bigint:true});
      const memory = /^MemAvailable:\s+(\d+) kB$/m.exec(fs.readFileSync('/proc/meminfo','utf8'));
      assert.ok(disk.bavail * disk.bsize >= 2n * 1024n ** 3n,'ERP_ROUTING_ONLINE_DISK_CAPACITY');
      assert.ok(Number(memory?.[1]) >= 512 * 1024,'ERP_ROUTING_ONLINE_MEMORY_CAPACITY');
    }
    const markerFile = '/app/recovery-coordination/deployment-maintenance.json';
    if (online) {
      docker(['exec',baseline.nginx.Id,'sh','-ec','test ! -e "$1" && test ! -L "$1"','erp-routing',markerFile]);
      const live = await new BrowserRoutingStore({directory:routingDirectory}).readPublication();
      if (live.registry.current.erp!==returnSource) {
        const ready = publicGet(domain,'/api/ready');
        assert.deepEqual(JSON.parse(ready),readyFor(live.registry),'ERP_ROUTING_PUBLIC_BACKEND_NOT_READY');
      }
    } else {
      const marker = JSON.parse(docker(['exec',baseline.nginx.Id,'cat',markerFile]));
      assert.equal(marker.deploymentId,deploymentId);
      assert.equal(marker.releaseId,releaseId);
      for (const [host,resource] of [[domain,'/api/ready'],[domain,'/login'],[domain,'/socket.io/?EIO=4&transport=polling'],[retiredDomain,'/']]) {
        const status = native(repository,'curl',[...publicCurl,'--noproxy','*','--max-time','10','--silent','--show-error','--output','/dev/null',
          '--write-out','%{http_code}','https://'+host+resource]).trim();
        assert.equal(status,'503','ERP_ROUTING_PUBLIC_MAINTENANCE_REQUIRED');
      }
    }
    return checkpoint;
  }

  const checkpoint = await assertOperationalAuthority();
  const localMount = baseline.backend.Mounts.find(mount => mount.Destination === '/app/storage/recovery');
  assert.ok(localMount && path.isAbsolute(localMount.Source),'ERP_ROUTING_CANONICAL_CHECKPOINT_ROOT_REQUIRED');
  const archiveName = checkpoint.id + '.sabrec';
  const archives = [path.join(localMount.Source,'packages',archiveName),path.join(remoteRoot,checkpoint.releaseId,archiveName)];
  assert.notEqual(fs.statSync(archives[0]).dev,fs.statSync(archives[1]).dev,'ERP_ROUTING_INDEPENDENT_CHECKPOINT_REQUIRED');
  await Promise.all(archives.map(async file => {
    const stat = fs.lstatSync(file,{bigint:true});
    assert.ok(stat.isFile() && stat.nlink === 1n && stat.size === BigInt(checkpoint.size) && fs.realpathSync(file) === file);
    assert.equal(await checksum(file),checkpoint.checksum,'ERP_ROUTING_CHECKPOINT_BYTES_CHANGED');
    const current = fs.lstatSync(file,{bigint:true});
    for (const key of ['dev','ino','size','mtimeNs','ctimeNs']) assert.equal(current[key],stat[key],'ERP_ROUTING_CHECKPOINT_BYTES_CHANGED');
  }));

  const observeCode = fs.readFileSync(path.join(here,'erp-frontend-observation.cjs'),'utf8')
    + '\nmodule.exports.observeErpFrontend().then(value=>console.log(JSON.stringify(value))).catch(()=>{process.exitCode=1;});\n';
  function observe(row,slotId) {
    const nativeBrowser = JSON.parse(docker(['exec','-i',row.Id,'node','-'],observeCode));
    assert.equal(nativeBrowser.id,row.Config.Labels['io.sabalan.browser.build-id']);
    return {browser:{id:nativeBrowser.id,application:'erp',image:row.Image,slotId,manifestSha256:nativeBrowser.manifestSha256,
      assets:nativeBrowser.assets,actionIds:[],retiredAt:null,supportUntil:null}, narrowManifestSha256:nativeBrowser.narrowManifestSha256};
  }
  function publicGet(host,resource) {
    return native(repository,'curl',[...publicCurl,'--noproxy','*','--fail','--max-time','10','--silent','--show-error','https://'+host+resource]);
  }
  function verifyReaderHealth(raw) {
    const health = JSON.parse(raw);
    assert.ok(health.status === 'OK' && health.database === 'OK','ERP_ROUTING_READER_HEALTH_UNPROVEN');
  }
  function verifyReturnDestination(head,id) {
    const build=head.registry.builds.find(item=>item.id===id);
    assert.ok(build && head.rollbackBuildId===id && id!==returnSource);
    const destination=service(erpFrontendService(build.slotId,id));
    assert.equal(destination.State.Health.Status,'healthy');
    assert.equal(destination.Image,build.image);
    assert.equal(observe(destination,build.slotId).browser.manifestSha256,build.manifestSha256);
    const probe=resource=>docker(['exec',baseline.nginx.Id,'wget','-q','-O','-',
      '--header','Host: '+domain,'--header','X-Forwarded-Proto: https','--header','X-Forwarded-For: 127.0.0.1',
      '--header','x-deployment-id: '+id,'http://erp-routing-ingress:3199'+resource]);
    assertErpLoginBuild(probe('/login'),id);
    assert.deepEqual(JSON.parse(probe('/api/ready')),readyFor(head.registry,id));
    verifyReaderHealth(probe('/api/health'));
  }
  const readBack = async (build,receipt) => {
    const publication = online ? await new BrowserRoutingStore({directory:routingDirectory}).readPublication() : null;
    if (online) assert.equal(publication.publicationSha256,receipt.publicationSha256,'ERP_ROUTING_PUBLISHED_HEAD_CHANGED');
    const probe = (resource,buildId) => docker(['exec',baseline.nginx.Id,'wget','-q','-O','-',
      '--header','Host: '+domain,'--header','X-Forwarded-Proto: https','--header','X-Forwarded-For: 127.0.0.1',
      ...(buildId?['--header','x-deployment-id: '+buildId]:[]),'http://erp-routing-ingress:3199'+resource]);
    const page = probe('/login');
    assertErpLoginBuild(page,build.id,'ERP_ROUTING_FIRST_BROWSER_NOT_OBSERVED');
    const probes = online ? erpReturnProbes(publication,returnSource) : null;
    for (const item of probes?.registry.builds ?? [build]) {
      if (item.supportUntil && Date.parse(item.supportUntil)<=Date.now()) continue;
      assert.deepEqual(JSON.parse(probe('/api/ready',item.id)),readyFor(publication?.registry,item.id),
        'ERP_ROUTING_BACKEND_NOT_OBSERVED');
    }
    if (online) {
      assert.equal(publication.registry.current.erp,build.id);
      // Exercise the same unversioned GET used by attendance terminals. A
      // health check must never submit a heartbeat or a punch on their behalf.
      verifyReaderHealth(publicGet(domain,'/api/health'));
      verifyErpBrowserReadback(probes,(resource,id)=>execFileSync('/usr/bin/curl',[
        '--disable',...publicCurl,'--noproxy','*','--globoff','--fail','--max-time','10','--silent','--show-error',
        ...(id?['--header','x-deployment-id: '+id]:[]),'https://'+domain+resource],
        {env:nativeEnvironment,encoding:resource==='/login'?'utf8':null,maxBuffer:2*1024**2,timeout:12000}));
    }
    await assertOperationalAuthority();
    if (online) assert.equal((await new BrowserRoutingStore({directory:routingDirectory}).readPublication()).publicationSha256,
      receipt.publicationSha256,'ERP_ROUTING_PUBLISHED_HEAD_CHANGED');
  };
  const backend = {slotId:'backend_single',image:baseline.backend.Image,manifestSha256:createHash('sha256')
    .update(baseline.backend.Image+':'+baseline.backend.Config.Labels['io.sabalan.performance.source-commit']).digest('hex')};

  async function retireSlot({store,lock,head,current,servingCommit}) {
    const plan = erpFrontendRotationPlan(head);
    assert.ok(plan,'ERP_ROUTING_SLOT_SUPPORT_PENDING');
    const target = retirementService ?? plan.service;
    assert.equal(target,plan.service,'ERP_ROUTING_RETIREMENT_SLOT_CHANGED');
    const servingEvidence = current.image===decision.greenImage && servingCommit===decision.candidateCommit;
    const nextEvidence = current.image===decision.blueImage && servingCommit===decision.servingCommit && target===decision.slotService;
    assert.ok(servingEvidence || nextEvidence,'ERP_ROUTING_RETIREMENT_QUALIFICATION_CHANGED');
    const carrier = service(target,true);
    if (!carrier) {
      assert.equal(plan.retire,null,'ERP_ROUTING_RETIREMENT_CARRIER_MISSING');
      return head;
    }
    if (!plan.retire && nextEvidence && carrier.Image===decision.greenImage) return head;
    const appNetwork = project+'_app_network';
    const validateOwnedNetwork = () => {
      const [network] = JSON.parse(docker(['network','inspect',appNetwork]));
      assert.equal(network.Labels['com.docker.compose.project'],project,'ERP_ROUTING_RETIREMENT_NETWORK_CHANGED');
      const containers = docker(['ps','-q','--no-trunc','--filter','label=com.docker.compose.project='+project]).trim().split(/\s+/);
      assert.ok(Object.keys(network.Containers).every(container=>containers.includes(container)),'ERP_ROUTING_RETIREMENT_FOREIGN_NETWORK_REFERENCE');
    };
    validateOwnedNetwork();
    assert.ok(!carrier.HostConfig.PublishAllPorts && !Object.keys(carrier.HostConfig.PortBindings ?? {}).length
      && carrier.Mounts.every(mount=>mount.Type==='tmpfs'),'ERP_ROUTING_RETIREMENT_CARRIER_NOT_PRIVATE');
    const receipt = path.join(root,'retiring-'+carrier.Id+'.json');
    const assertReceipt = record => {
      const observed = JSON.parse(readPinnedContent(receipt,undefined,{privatePlan:true,maximum:4096}));
      assert.deepEqual(observed,record,'ERP_ROUTING_RETIREMENT_RECEIPT_CHANGED');
    };
    const birth = row => {
      assert.ok(row,'ERP_ROUTING_RETIREMENT_CARRIER_CHANGED');
      return [row.Id,row.Image,row.State.StartedAt,row.Config.Labels['io.sabalan.browser.build-id']];
    };
    const apiReceipt = path.join(root,'retiring-api-'+carrier.Id+'.json');
    let remaining = head;
    if (plan.retire) {
      const build = plan.retire;
      const observed = observe(carrier,build.slotId).browser;
      assert.equal(observed.id,build.id,'ERP_ROUTING_RETIREMENT_CARRIER_CHANGED');
      assert.equal(observed.manifestSha256,build.manifestSha256,'ERP_ROUTING_RETIREMENT_CARRIER_CHANGED');
      assert.equal(observed.image,build.image,'ERP_ROUTING_RETIREMENT_CARRIER_CHANGED');
      const record = {format:'sabalan-erp-frontend-carrier-retirement/v1',service:target,slotId:build.slotId,
        buildId:build.id,predecessor:head.publicationSha256,carrier:birth(carrier)};
      try {
        const receiptFd = fs.openSync(receipt,'wx',0o400);
        try {fs.writeFileSync(receiptFd,JSON.stringify(record)+'\n');fs.fsyncSync(receiptFd);} finally {fs.closeSync(receiptFd);}
        const dirFd = fs.openSync(root,'r');
        try {fs.fsyncSync(dirFd);} finally {fs.closeSync(dirFd);}
      } catch(error) {if (error.code!=='EEXIST') throw error;}
      assertReceipt(record);
      const binding=head.registry.apiBindings.find(item=>item.buildId===build.id);
      if (binding.slotId!=='backend_single') {
        const {erpApiService}=await import('./browser-release-routing.mjs');
        const {installPrivate,syncDirectory}=await import('./qualified-erp-artifacts.mjs');
        const api=service(erpApiService(binding));
        const bytes=Buffer.from(JSON.stringify({binding,predecessor:head.publicationSha256,carrier:birth(api)})+'\n');
        installPrivate(apiReceipt,bytes,createHash('sha256').update(bytes).digest('hex'));
        syncDirectory(root);
      }
      const channel = openNativeErpRetirementChannel({journalDirectory:path.join(root,'journals'),
        edgePid:edge.State.Pid,edgeSocketPath:'/app/erp-edge-journals/retirement.sock'});
      remaining = await store.retireExpiredErpFrontends([build.id],head.publicationSha256,channel);
    }
    const retired = JSON.parse(readPinnedContent(receipt,undefined,{privatePlan:true,maximum:4096}));
    const proof = await store.readRetiredErpFrontend(retired.buildId);
    assert.ok(proof && proof.predecessor===retired.predecessor && proof.build.slotId===retired.slotId && proof.build.image===carrier.Image,
      'ERP_ROUTING_RETIREMENT_PUBLICATION_REQUIRED');
    assertReceipt({format:'sabalan-erp-frontend-carrier-retirement/v1',service:target,slotId:proof.build.slotId,
      buildId:proof.build.id,predecessor:proof.predecessor,carrier:birth(carrier)});
    const after = await store.readPublication();
    assert.equal(after.publicationSha256,remaining.publicationSha256,'ERP_ROUTING_RETIREMENT_PUBLICATION_CHANGED');
    assert.ok(after.registry.builds.every(build=>erpFrontendService(build.slotId,build.id)!==target),'ERP_ROUTING_SLOT_STILL_HELD');
    await readBack(current,after);
    validateOwnedNetwork();
    if (proof.binding.slotId!=='backend_single') {
      const {erpApiService}=await import('./browser-release-routing.mjs');
      const name=erpApiService(proof.binding);
      const record=JSON.parse(readPinnedContent(apiReceipt,undefined,{privatePlan:true,maximum:4096}));
      assert.deepEqual(record.binding,proof.binding);
      assert.equal(record.predecessor,proof.predecessor);
      const api=service(name,true);
      if (api) {
        assert.deepEqual(record.carrier,birth(api),'ERP_ROUTING_RETIREMENT_API_CHANGED');
        assertProtectedLock(repository);
        lock.assertOwned();
        // Keep the process alive until its guardian has reaped all descendants
        // and observed SQL quiet. A lost Docker response resumes from the receipt.
        assertTerminalAcksIdle(path.join(root,'journals'));
        if (api.State.Running) docker(['stop','--time','-1',api.Id]);
        const stopped=service(name,true);
        assert.deepEqual(record.carrier,birth(stopped),'ERP_ROUTING_RETIREMENT_API_CHANGED');
        const coordination=baseline.backend.Mounts.find(m=>m.Destination==='/app/recovery-coordination');
        const digest=createHash('sha256').update(proof.build.id).digest('hex');
        const file=path.join(coordination.Source,'erp-api',digest,'deployment-runtime-native.json');
        const claim=JSON.parse(readPinnedContent(file,undefined,{maximum:16384}));
        verifyRetiredApi(proof.binding,record.carrier[0],stopped,claim);
        assertProtectedLock(repository);
        lock.assertOwned();
        assert.equal((await store.readPublication()).publicationSha256,after.publicationSha256);
        assertTerminalAcksIdle(path.join(root,'journals'));
        docker(['rm',stopped.Id]);
        assert.equal(service(name,true),null,'ERP_ROUTING_RETIREMENT_API_STILL_PRESENT');
      }
    }
    const pinned = service(target,true);
    assert.deepEqual(birth(pinned),birth(carrier),'ERP_ROUTING_RETIREMENT_CARRIER_CHANGED');
    assertTerminalAcksIdle(path.join(root,'journals'));
    if (pinned.State.Running) docker(['stop','--time','30',pinned.Id]);
    assertProtectedLock(repository);
    lock.assertOwned();
    const stopped = service(target,true);
    assert.deepEqual(birth(stopped),birth(carrier),'ERP_ROUTING_RETIREMENT_CARRIER_CHANGED');
    assert.equal(stopped.State.Status,'exited','ERP_ROUTING_RETIREMENT_CARRIER_STILL_RUNNING');
    assertTerminalAcksIdle(path.join(root,'journals'));
    docker(['rm',stopped.Id]);
    assert.equal(service(target,true),null,'ERP_ROUTING_RETIREMENT_SLOT_STILL_OCCUPIED');
    return after;
  }
  const file = path.join(root,'publication.lock');
  const fd = fs.openSync(file,fs.constants.O_RDWR | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    assert.equal(spawnSync('/usr/bin/flock',['-nx','3'],{stdio:['ignore','ignore','ignore',fd]}).status,0,'ERP_ROUTING_PUBLICATION_BUSY');
    const state = fs.fstatSync(fd,{bigint:true});
    const lock = new BrowserRoutingPublicationLock({file,descriptor:fd,identity:{device:String(state.dev),inode:String(state.ino),ownerUid:0}});
    let assertCandidate = () => {};
    const store = new BrowserRoutingStore({directory:routingDirectory,publicationLock:lock,
      assertReleaseOwnership:async () => {assert.deepEqual(await assertOperationalAuthority(),checkpoint);assertCandidate();}});
    if (operation === 'bootstrap') {
      const blue = observe(baseline.frontend,'frontend_blue').browser;
      assert.equal(baseline.frontend.Config.Labels['io.sabalan.performance.source-commit'],targetCommit);
      let record;
      try {record = await store.readPublication();}
      catch(error) {if (error.code !== 'BROWSER_ROUTING_NOT_PUBLISHED') throw error;}
      if (record) {
        assert.equal(record.generation,1,'ERP_ROUTING_EXISTING_ADOPTION_CHANGED');
        const [published] = record.registry.builds;
        const [binding] = record.registry.apiBindings;
        assert.deepEqual(published,blue,'ERP_ROUTING_EXISTING_ADOPTION_CHANGED');
        assert.deepEqual(binding,{...backend,buildId:blue.id,browserManifestSha256:blue.manifestSha256},'ERP_ROUTING_EXISTING_ADOPTION_CHANGED');
      } else record = await store.bootstrapErpFrontend(blue,backend);
      await readBack(blue);
      recordQaErpBootstrap({repository,decision,session:initialSession,checkpoint,publication:record,qualificationSha256});
      return record;
    }
    const head = await store.readPublication(observation);
    assert.equal(head.publicationSha256,initialHead.publicationSha256,'ERP_ROUTING_PREDECESSOR_CHANGED');
    // read_checkpoint checks the exact 558 catalog in its lease-bound SELECT.
    // Its unversioned shape alone cannot identify the database epoch.
    async function assertApiReturnWorker(publication, confirming=false) {
      if (!publication.registry) {
        const live=await store.readPublication();
        assert.equal(live.publicationSha256,publication.publicationSha256,'ERP_ROUTING_PUBLISHED_HEAD_CHANGED');
        publication=live;
      }
      const {registry,rollbackBuildId}=publication;
      const binding=id=>registry.apiBindings.find(row=>row.buildId===id);
      const from=binding(confirming ? rollbackBuildId : registry.current.erp);
      const to=binding(confirming ? registry.current.erp : rollbackBuildId);
      assert.ok(from && to,'ERP_ROUTING_API_RETURN_BINDING_REQUIRED');
      const unchanged=from.slotId===to.slotId && from.image===to.image;
      if (!hostDatabase) {
        assert.ok(unchanged || (qa && qaAuthority),'ERP_ROUTING_API_RETURN_NATIVE_CHECKPOINT_REQUIRED');
        return;
      }
      const legacy=!Object.hasOwn(checkpoint,'ledger') && !Object.hasOwn(databaseProof,'smsWorkerReturn')
        && !Object.hasOwn(checkpoint,'smsActivationMicros');
      if (legacy) {
        assert.deepEqual(Object.keys(databaseProof).sort(),['checkpoint','identity']);
        assert.deepEqual(Object.keys(checkpoint).sort(),['checksum','dispatchEffectiveAt','id','lockBirth',
          'lockPid','paperReceipt','readerReceipt','releaseId','size']);
        if (unchanged) return;
      } else {
        const count=checkpoint.ledger?.count;
        assert.ok(count===559 || count===560,'ERP_ROUTING_API_RETURN_CATALOG_UNPROVEN');
        assert.deepEqual(checkpoint.ledger,{count,sha256:count===560
          ? '5535053d0dc2a441ef523e00abb8100cf9033eeec4ea56c193b1922af930a1a4'
          : '07f8c1c934499b78dd4b0bcd44ffe340af46ad9a158ddea52b87fe77a9cc2218'},
          'ERP_ROUTING_API_RETURN_CATALOG_UNPROVEN');
      }
      const {erpWorkerSha256}=await import('./erp-api-carrier.mjs');
      lock.assertOwned();
      const originalClaim=erpWorkerSha256(baseline.backend);
      assert.deepEqual(await assertOperationalAuthority(),checkpoint);
      lock.assertOwned();
      const worker=service('backend');
      const claim=erpWorkerSha256(worker);
      assert.equal(claim,originalClaim,'ERP_ROUTING_WORKER_CHANGED');
      if (legacy) return;
      const receipt=databaseProof.smsWorkerReturn;
      const evidence=receipt?.evidence;
      assert.ok(evidence?.native?.active && evidence.native.observation,'ERP_ROUTING_NATIVE_WORKER_EVIDENCE_REQUIRED');
      assert.deepEqual(receipt.scope,{
        publicationSha256:confirming ? expectedPublicationSha256 : publication.publicationSha256,
        from,to,workerSha256:claim,image:worker.Image,checkpointSha256:checkpoint.checksum,
        lockPid:checkpoint.lockPid,lockBirth:checkpoint.lockBirth,
      },'ERP_ROUTING_WORKER_RETURN_SCOPE_CHANGED');
      const {systemIdentifier:system,databaseOid:sourceOid}=databaseProof.identity;
      assert.deepEqual(evidence.native.active.database,{system,sourceOid},'ERP_ROUTING_WORKER_DATABASE_CHANGED');
      for (const observed of [evidence.native.active,evidence.native.observation]) {
        assert.equal(observed.claimSha256,claim,'ERP_ROUTING_WORKER_CHANGED');
        assert.equal(observed.commit,worker.Config.Labels['io.sabalan.performance.source-commit'],
          'ERP_ROUTING_WORKER_SOURCE_CHANGED');
      }
      assert.deepEqual(evidence.before?.ledger,checkpoint.ledger,'ERP_ROUTING_WORKER_LEDGER_CHANGED');
      assert.deepEqual(evidence.after?.ledger,checkpoint.ledger,'ERP_ROUTING_WORKER_LEDGER_CHANGED');
      assert.equal(evidence.after?.activationMicros,checkpoint.smsActivationMicros,
        'ERP_ROUTING_WORKER_ACTIVATION_CHANGED');
      const {assessSmsWorkerCompatibility}=await import('./erp-sms-worker-compatibility.mjs');
      const commit=decision.backendCommit;
      assert.ok(typeof commit==='string' && /^[a-f0-9]{40}$/.test(commit) &&
        commit===worker.Config.Labels['io.sabalan.performance.source-commit'],'ERP_ROUTING_WORKER_SOURCE_CHANGED');
      const git=candidateGit(repository);
      const source={commit,tree:git('rev-parse','--verify',commit+'^{tree}').trim(),
        backendTree:git('rev-parse','--verify',commit+':backend').trim()};
      lock.assertOwned();
      const review=assessSmsWorkerCompatibility({action:'rollback',image:worker.Image,source,
        cutSha256:receipt.cutSha256},evidence);
      assert.equal(review.status,'independent-admission-required','ERP_ROUTING_WORKER_RETURN_INCOMPATIBLE');
      // Never downgrade a 560 observation to the 559 worker qualification.
      // A consistent observation, including a private one, grants no switch.
      assert.fail('ERP_ROUTING_WORKER_RETURN_INDEPENDENT_ADMISSION_REQUIRED');
    }
    if (confirmingSwitch) await assertApiReturnWorker(head,true);
    const current = head.registry.builds.find(build=>build.id===head.registry.current.erp);
    const prior = head.registry.builds.find(build=>build.id===head.rollbackBuildId);
    const currentCarrier = baseline[erpFrontendService(current.slotId,current.id)];
    const servingCommit = currentCarrier.Config.Labels['io.sabalan.performance.source-commit'];
    let previousPaired = false;
    const carriers = new Map();
    const retainedChecks = [];
    for (const binding of head.registry.apiBindings) {
      assert.ok(!carriers.has(binding.buildId));
      if (binding.slotId!=='backend_single') {
        const owner = head.registry.builds.find(build=>build.id===binding.buildId);
        const {erpApiService}=await import('./browser-release-routing.mjs');
        const {verifyErpApiCarrier,erpWorkerSha256}=await import('./erp-api-carrier.mjs');
        const name = erpApiService(binding);
        const pinned = nativeIdentity({api:service(name)});
        const commit = baseline[erpFrontendService(owner.slotId,owner.id)].Config.Labels['io.sabalan.performance.source-commit'];
        carriers.set(binding.buildId,{commit,paired:true,service:name});
        const workerSha256 = erpWorkerSha256(baseline.backend);
        const edgeAddress = edge.NetworkSettings.Networks[project+'_app_network'].IPAddress;
        retainedChecks.push(()=>{
          const row = service(name);
          if (hostDatabase) assertDispatchActivation(row,checkpoint.dispatchEffectiveAt);
          assert.deepEqual(nativeIdentity({api:row}),pinned,'ERP_ROUTING_RETAINED_API_CHANGED');
          assert.equal(erpWorkerSha256(service('backend')),workerSha256,'ERP_ROUTING_WORKER_CHANGED');
          const verified=verifyErpApiCarrier({row,binding,workerSha256,edgeAddress,returnSource,
            qaPlanSha256:target.qaPlanSha256 ?? undefined});
          assert.equal(verified.commit,commit);
        });
        if (owner.image===decision.blueImage && commit===decision.servingCommit) previousPaired=true;
        continue;
      }
      assert.ok(binding.image===backend.image && binding.slotId===backend.slotId && binding.manifestSha256===backend.manifestSha256,
        'ERP_ROUTING_BACKEND_BINDINGS_CHANGED');
      carriers.set(binding.buildId,{commit:decision.backendCommit,paired:false});
    }
    assertCandidate = ()=>retainedChecks.forEach(check=>check());
    assertCandidate();
    if (operation === 'retire-slot') return retireSlot({store,lock,head,current,servingCommit});
    const row = service(decision.slotService);
    assert.equal(row.Image,decision.greenImage,'ERP_ROUTING_QUALIFIED_GREEN_CHANGED');
    const pinned = nativeIdentity({green:row});
    const checkRetained = assertCandidate;
    assertCandidate = () => {
      checkRetained();
      assert.deepEqual(nativeIdentity({green:service(decision.slotService)}),pinned,'ERP_ROUTING_CANDIDATE_CHANGED');
    };
    const rollback = operation === 'rollback' || confirmingRollback;
    assert.ok((rollback || row.State.Health?.Status === 'healthy') && !row.HostConfig.PublishAllPorts && !Object.values(row.NetworkSettings.Ports).some(Boolean),
      'ERP_ROUTING_CANDIDATE_NOT_PRIVATE');
    assert.equal(row.HostConfig.Memory,768 * 1024 ** 2,'ERP_ROUTING_CANDIDATE_MEMORY_BOUND_CHANGED');
    // A health regression in the current UI is a reason to roll back. Match
    // its installed slot to the already qualified durable producer in that case.
    const retainedGreen = head.registry.builds.find(build => build.slotId === decision.slotId && build.image === row.Image);
    const observed = rollback ? {browser:retainedGreen} : observe(row,decision.slotId);
    assert.ok(observed.browser,'ERP_ROUTING_RETAINED_GREEN_REQUIRED');
    const green = observed.browser;
    const stagedCommit = row.Config.Labels['io.sabalan.performance.source-commit'];
    assert.equal(stagedCommit,decision.candidateCommit);
    let nextBackend = backend, reviewed;
    if (decision.api) {
      let qualified = previousPaired ? inspectPairedUiCandidate(repository,decision.servingCommit,stagedCommit)
        : inspectVersionedCandidate(repository,decision.servingCommit,stagedCommit,decision.backendCommit);
      const {erpApiCarrierPlan,verifyErpApiCarrier,erpWorkerSha256} = await import('./erp-api-carrier.mjs');
      const workerSha256 = erpWorkerSha256(baseline.backend);
      const assertApiInventory = candidateService => {
        const actual = docker(['ps','-a','--filter','label=com.docker.compose.project='+project,
          '--format','{{.Label "com.docker.compose.service"}}']).trim().split(/\s+/)
          .filter(role=>role==='backend' || role.startsWith('backend-api-'));
        const retained = [...carriers.values()].filter(row=>row.paired).map(row=>row.service);
        assert.deepEqual(actual.sort(),['backend',...retained,candidateService].sort(),'ERP_ROUTING_API_CENSUS_CHANGED');
      };
      if (previousPaired && qualified.reason==='runtime-or-shared-input-changed') {
        if (hostDatabase && !qa && operation==='promote') {
          // Re-evaluate the exact physical candidate under the existing locks.
          // Never use the diagnostic result to authorize a publication.
          assert.equal(current.image,decision.blueImage);
          assert.equal(servingCommit,decision.servingCommit);
          const edgeAddress=edge.NetworkSettings.Networks[project+'_app_network'].IPAddress;
          const plan=erpApiCarrierPlan({buildId:green.id,image:decision.api.image,commit:stagedCommit,
            workerSha256,edgeAddress});
          const api=service(plan.service);
          assertApiInventory(plan.service);
          assertDispatchActivation(api,checkpoint.dispatchEffectiveAt);
          const verified=verifyErpApiCarrier({row:api,workerSha256,edgeAddress,
            binding:{...plan.binding,buildId:green.id,browserManifestSha256:green.manifestSha256}});
          assert.equal(verified.commit,stagedCommit);
          assert.equal(api.Config.Labels['io.sabalan.performance.source-hash'],decision.candidateSourceHash);
          const {assessApiReadiness}=await import('./erp-api-readiness.mjs');
          const report=assessApiReadiness({repository,publication:head,carriers,workerSha256,checkpoint,
            candidate:stagedCommit,worker:decision.backendCommit,browser:servingCommit,
            artifactManifestSha256:decision.artifactManifestSha256,
            images:{api:api.Image,worker:baseline.backend.Image,blue:current.image,green:row.Image,edge:edge.Image}});
          throw Error('ERP_ROUTING_PUBLIC_API_BLOCKED:'+report.blockers.join(','));
        }
        // Only the in-process rehearsal capability verified above can exercise
        // a private API review. Neither a digest nor a native decision grants it.
        assert.ok(qa && qaAuthority && !hostDatabase,'ERP_ROUTING_PRIVATE_API_REHEARSAL_ONLY');
        // On return the candidate is already registered. Reconstruct the
        // original inventory from validated history, never from operator input.
        const blue = current.id===green.id ? prior : current;
        assert.equal(blue.image,decision.blueImage);
        let publicationSha256=head.publicationSha256;
        if (operation==='promote') {
          assert.ok(!carriers.has(green.id));
        } else {
          const history=await store.readErpFrontendHistory();
          const promotion=history.promotedFrontends.get(green.id);
          assert.equal(promotion.previousImage,blue.image);
          publicationSha256=promotion.predecessor;
          assert.ok(carriers.delete(green.id));
        }
        reviewed=await reviewedApiSource({repository,publicationSha256,workerSha256,
          candidate:stagedCommit,worker:decision.backendCommit,browser:decision.servingCommit,
          blueId:blue.id,carriers,artifactManifestSha256:decision.artifactManifestSha256,
          qaPlanSha256:target.qaPlanSha256});
        qualified=reviewed.source;
      }
      const expectedRoute=reviewed?'paired-api-qualification':previousPaired?'paired-ui-qualification':'versioned-api-qualification';
      assert.equal(qualified.route,expectedRoute,'ERP_ROUTING_INCOMPATIBLE_SOURCE');
      assert.deepEqual(decision.api,{image:decision.api.image,operationsTree:qualified.operationsTree,backendTree:qualified.backendTree});
      const edgeAddress = edge.NetworkSettings.Networks[project+'_app_network'].IPAddress;
      const plan = erpApiCarrierPlan({buildId:green.id,image:decision.api.image,commit:stagedCommit,workerSha256,edgeAddress});
      nextBackend = plan.binding;
      const binding = {...nextBackend,buildId:green.id,browserManifestSha256:green.manifestSha256};
      if (operation!=='promote') assert.deepEqual(head.registry.apiBindings.find(b=>b.buildId===green.id),binding);
      const api = service(plan.service);
      const apiPin = nativeIdentity({api});
      const browserCheck = assertCandidate;
      assertCandidate = () => {
        browserCheck();
        if (reviewed) {
          reviewed.recheck();
          assertApiInventory(plan.service);
        }
        const api = service(plan.service);
        if (hostDatabase) assertDispatchActivation(api,checkpoint.dispatchEffectiveAt);
        assert.deepEqual(nativeIdentity({api}),apiPin,'ERP_ROUTING_API_CHANGED');
        assert.equal(erpWorkerSha256(service('backend')),workerSha256,'ERP_ROUTING_WORKER_CHANGED');
        const verified = verifyErpApiCarrier({row:api,binding,workerSha256,edgeAddress,returnSource,
          qaPlanSha256:target.qaPlanSha256 ?? undefined});
        assert.equal(verified.commit,stagedCommit);
        assert.equal(api.Config.Labels['io.sabalan.performance.source-hash'],decision.candidateSourceHash);
      };
      assertCandidate();
    } else {
      assert.ok(!previousPaired,'ERP_ROUTING_PAIRED_API_REQUIRED');
      assert.equal(inspectBlueGreenCandidate(repository,decision.servingCommit,stagedCommit).route,
        'blue-green-qualification','ERP_ROUTING_INCOMPATIBLE_SOURCE');
    }
    if (operation === 'promote') {
      assert.equal(servingCommit,decision.servingCommit,'ERP_ROUTING_QUALIFIED_BLUE_CHANGED');
      assert.equal(current.image,decision.blueImage,'ERP_ROUTING_QUALIFIED_BLUE_CHANGED');
      assert.ok(!physical.includes(decision.slotService),'ERP_ROUTING_CANDIDATE_SLOT_STILL_HELD');
      const original = observe(currentCarrier,current.slotId).browser;
      assert.equal(original.manifestSha256,current.manifestSha256,'ERP_ROUTING_RETAINED_BROWSER_CHANGED');
      await readBack(current,head);
      const {manifestFrom} = await import('./qualified-erp-artifacts.mjs');
      const artifact = manifestFrom(readPinnedContent(artifactManifestFile,artifactManifestSha256,{privatePlan:true,maximum:64 * 1024}),artifactManifestSha256);
      const [imageInspection] = JSON.parse(docker(['image','inspect',green.image]));
      const imageStore = productionImageStore(JSON.parse(docker(['info','--format','{{json .}}'])));
      assert.equal(artifactManifestSha256,decision.artifactManifestSha256,'ERP_ROUTING_CANDIDATE_HANDOFF_CHANGED');
      assert.equal(artifact.commit,stagedCommit,'ERP_ROUTING_CANDIDATE_COMMIT_CHANGED');
      assert.equal(artifact.sourceHash,row.Config.Labels['io.sabalan.performance.source-hash'],'ERP_ROUTING_CANDIDATE_SOURCE_CHANGED');
      assert.equal(artifact.images.frontend.browser.manifestSha256,observed.narrowManifestSha256,'ERP_ROUTING_CANDIDATE_BROWSER_CHANGED');
      assert.equal(artifact.images.frontend.browser.id,green.id,'ERP_ROUTING_CANDIDATE_BROWSER_CHANGED');
      assert.equal(imageStore === 'classic' ? artifact.images.frontend.archiveGraph.config : artifact.images.frontend.archiveGraph.index,
        green.image,'ERP_ROUTING_CANDIDATE_IMAGE_CHANGED');
      validateInstalledApplicationGraph({...artifact.images.frontend,image:green.image},imageInspection,imageStore);
      if (decision.api) {
        const [apiImage] = JSON.parse(docker(['image','inspect',nextBackend.image]));
        validateInstalledApplicationGraph({...artifact.images.backend,image:nextBackend.image},apiImage,imageStore);
      }
      let record;
      try {
        record = await store.promoteErpFrontend(green,nextBackend,expectedPublicationSha256);
        await readBack(green,record);
        assertCandidate();
      } catch(error) {
        // The store rechecks authority after rename. A failing read there
        // can leave an already-published head without returning a receipt.
        lock.assertOwned();
        const live=await store.readPublication();
        if (live.publicationSha256===expectedPublicationSha256) throw error;
        assert.equal(live.generation,head.generation+1);
        assert.equal(live.registry.current.erp,green.id);
        assert.deepEqual(live.registry.builds.find(build=>build.id===green.id),green);
        returnSource=green.id;
        verifyReturnDestination(live,current.id);
        await assertApiReturnWorker(live);
        const returned = await store.rollbackErpFrontend(live.publicationSha256);
        await readBack(current,returned);
        throw error;
      }
      loseErpQaAcknowledgement(qaAuthority,operation);
      return record;
    }
    if (operation==='restore') {
      const expected = verifyErpRestore(head,decision);
      assert.equal(servingCommit,decision.servingCommit);
      assert.deepEqual(observe(currentCarrier,current.slotId).browser,current);
      assert.deepEqual({...expected,retiredAt:null,supportUntil:null},green);
      const previous = 'published-'+String(head.generation-1).padStart(8,'0')+'.json';
      const expectedRollbackFrom = createHash('sha256').update(fs.readFileSync(path.join(routingDirectory,previous))).digest('hex');
      assert.equal((await store.readPublication({expectedRollbackFrom})).publicationSha256,head.publicationSha256);
      await readBack(current,head);
      await assertApiReturnWorker(head);
      const record = await store.rollbackErpFrontend(expectedPublicationSha256);
      try {await readBack(green,record);assertCandidate();}
      catch(error) {
        await assertApiReturnWorker(record);
        const returned = await store.rollbackErpFrontend(record.publicationSha256);
        await readBack(current,returned);
        throw error;
      }
      return record;
    }
    if (confirmingRollback) {
      assert.equal(head.rollbackBuildId,green.id,'ERP_ROUTING_ROLLBACK_GREEN_CHANGED');
      assert.equal(current.image,decision.blueImage,'ERP_ROUTING_ROLLBACK_FRONTEND_CHANGED');
      assert.equal(servingCommit,decision.servingCommit,'ERP_ROUTING_QUALIFIED_BLUE_CHANGED');
      assert.deepEqual(observe(currentCarrier,current.slotId).browser,current,'ERP_ROUTING_RETAINED_BROWSER_CHANGED');
      await readBack(current,head);
      if (reviewed) assertCandidate();
      lock.assertOwned();
      assert.equal((await store.readPublication(observation)).publicationSha256,head.publicationSha256);
      return head;
    }
    assert.equal(head.registry.current.erp,green.id,'ERP_ROUTING_CURRENT_GREEN_REQUIRED');
    if (operation === 'observe' || operation==='observe-restore') await readBack(green,head);
    assert.equal(prior?.image,decision.blueImage,'ERP_ROUTING_ROLLBACK_FRONTEND_CHANGED');
    const priorCarrier = baseline[erpFrontendService(prior.slotId,prior.id)];
    assert.equal(priorCarrier.Config.Labels['io.sabalan.performance.source-commit'],decision.servingCommit);
    const original = observe(priorCarrier,prior.slotId).browser;
    assert.equal(original.manifestSha256,prior.manifestSha256,'ERP_ROUTING_RETAINED_BROWSER_CHANGED');
    if (operation === 'observe' || operation==='observe-restore') {
      if (reviewed) assertCandidate();
      return head;
    }
    verifyReturnDestination(head,prior.id);
    await assertApiReturnWorker(head);
    const record = await store.rollbackErpFrontend(expectedPublicationSha256);
    await readBack(prior,record);
    if (reviewed) assertCandidate();
    loseErpQaAcknowledgement(qaAuthority,operation);
    return record;
  } finally {fs.closeSync(fd);}
  }
}
