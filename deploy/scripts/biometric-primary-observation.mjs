// Read-only administrator observer. The enclosing pinned SSH owner checks
// the systemd operation and deployment lock around this call. No signing,
// maintenance actions, client-selected paths or transfer-account inputs.
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {snapshot as registrySnapshot} from './biometric-registry-checkpoint.mjs';
import {workerStageLocator} from './erp-worker-recovery-index.mjs';
import {configurationState} from './biometric-registry-state.mjs';
import {registrySource,registryTarget,verifyBiometricFleet} from './biometric-registry-binding.mjs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual as same} from 'node:util';
import {BrowserRoutingStore} from './browser-routing-store.mjs';
import {compileBrowserApiBindings,erpApiService} from './browser-release-routing.mjs';
import {erpWorkerSha256,verifyErpApiCarrier,closedPredecessor,assertServingContext,verifyApiSlotInventory} from './erp-api-carrier.mjs';
import {readPinnedContent} from './prebuilt-release-plan.mjs';
import * as host from './biometric-registry-host.mjs';

const repository = '/opt/sabalanerp';
const reports = repository+'/reports/deploy';
const state = repository+'/.deploy-state';
const volume = 'sabalanerp_recovery_coordination';
const coordination = '/var/lib/docker/volumes/'+volume+'/_data';
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = value => sha(JSON.stringify(value));
const absent = path => !fs.lstatSync(path,{throwIfNoEntry:false});
const failure = () => new Error('BIOMETRIC_PRIMARY_OBSERVATION_UNPROVEN');
function check(ok) { if (!ok) throw failure(); }
function read(path,mode,maximum=65536) {
  check((fs.lstatSync(path).mode & 0o7777) === mode);
  return readPinnedContent(path,undefined,{maximum});
}
const doc = (...args) => JSON.parse(read(...args));

function run(program,args) {
  return execFileSync(program,args,{env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},cwd:'/',timeout:5000,
    stdio:['ignore','pipe','ignore'],encoding:'utf8',maxBuffer:16*1024**2}).trim();
}

// Match same-release-host.py probe_ingress(True) at both public origins,
// through loopback TLS and the fixed upstream socket. Never follow redirects.
export function checkIngress() {
  for (const [domain,health] of [['sabalanerp.com','200'],['inquiry.sabalanerp.com','410']]) {
    for (const route of [['--resolve',domain+':443:127.0.0.1'],
      ['--unix-socket','/run/sabalan-ingress/upstream.sock','-H','X-Real-IP: 127.0.0.1']]) {
      // Keep TLS and the upstream socket separate. Require all three status
      // codes in order, including both closures, on every route.
      const targets = ['/healthz','/','/api/ready'].flatMap(path =>
        ['-o','/dev/null','https://'+domain+path]);
      const codes = run('/usr/bin/curl',['-q','--noproxy','*','-sS','--fail-early','--max-time','4',
        ...route,'-w','%{http_code}\n',...targets]);
      check(codes === [health,'503','503'].join('\n'));
    }
  }
}

function snapshot(input) {
  const {deploymentId,releaseId,targetCommit,sessionPath,maintenanceSha256} = input;
  for (const directory of [reports,state,coordination,'/etc/sabalan-runtime']) {
    const stat = fs.lstatSync(directory);
    check(stat.uid === 0 && stat.isDirectory() && !(stat.mode & 0o022) && fs.realpathSync(directory) === directory);
  }
  const stages = ['MAINTENANCE_REQUESTED','TRAFFIC_BLOCKED'];
  const early = input.kind === 'early-return';
  const returning = input.kind === 'enrolled-return';
  const initializing = input.command === 'installation-initialize';
  const completing = input.kind === 'installation-completion';
  const staging = early || initializing || returning || input.command === 'installation-stage';
  const after = staging || input.command === 'installation-prepare';
  if (after) stages.push('SERVICES_DRAINED','LOCAL_CHECKPOINT_VERIFIED','REMOTE_CHECKPOINT_VERIFIED');
  if (staging) stages.push('MUTATION_STARTED');
  const session = doc(sessionPath,0o600,1024**2);
  if (returning) {
    check(['MUTATION_STARTED','MIGRATIONS_APPLIED','RELEASE_STARTED','GATES_PASSED'].includes(session.phase));
    if (session.phase !== 'MUTATION_STARTED') stages.push('MIGRATIONS_APPLIED');
    if (['RELEASE_STARTED','GATES_PASSED'].includes(session.phase)) stages.push('RELEASE_STARTED');
    if (session.phase === 'GATES_PASSED') stages.push('GATES_PASSED');
  }
  if (early || initializing || returning || input.kind === 'installation-staged') {
    const stat = fs.lstatSync(registrySource);
    check(stat.uid === 0 && stat.isDirectory() && (stat.mode & 0o7777) === 0o700 &&
      fs.realpathSync(registrySource) === registrySource &&
      same(fs.readdirSync(registrySource),returning || completing ? ['workstations.json'] : []));
  } else check(absent(registrySource));
  if (!returning && !completing) check(!fs.readdirSync(reports).some(name=>name.startsWith('protected-configuration.current.json') ||
      name.startsWith('biometric-registry.prepared.json')) &&
      (input.kind === 'initial' || absent(reports+'/biometric-registry/biometric-registry.jsonl')));
  const scope = doc('/etc/sabalan-runtime/biometric-reader-observation.json',0o400);
  const advisory = doc(state+'/edge-advisory-'+deploymentId+'.json',0o400,4096);
  check(scope.format === 'sabalan-biometric-reader-observation/v1' && digest(scope.rollbackInventory) &&
    scope.maintenanceSha256 === maintenanceSha256 && session.maintenanceImages.planSha256 === maintenanceSha256 &&
    ['deploymentId','releaseId','targetCommit'].every(k=>session[k] === input[k] && scope[k] === input[k]) &&
    session.bootstrap === false && session.phase === stages.at(-1) && digest(session.leaseToken) &&
    session.previousApplicationTopology === 'erp-only' && session.targetApplicationTopology === 'erp-only' &&
    session.maintenanceImages.content.applicationCommit === targetCommit &&
    session.maintenanceImages.content.images.backend.image === session.controlImage);
  const deployment = read(reports+'/active-deployment.jsonl',0o600,16*1024**2).toString('utf8');
  check(deployment.endsWith('\n') && !deployment.includes(session.leaseToken));
  let previous = null;
  const rows = deployment.slice(0,-1).split('\n').map((line,i)=>{
    const row = JSON.parse(line);
    const {hash:d,...body} = row;
    check(JSON.stringify(row) === line && row.deploymentId === deploymentId && row.sequence === i+1 &&
      row.previousHash === previous && hash(body) === d &&
      ['deployment-prepared','database-lease-acquired','phase-transition','lease-heartbeat',
        'maintenance-activated','biometric-reader-inventory','biometric-readers-drained','biometric-installation-prepared',
        ...(returning ? ['biometric-installation-completed'] : [])].includes(row.event));
    previous = d;
    return row;
  });
  const first = rows[0], beat = rows.at(-1);
  check(first.event === 'deployment-prepared' && same(first.details.maintenanceImages,session.maintenanceImages) &&
    !Object.hasOwn(first.details,'protectedConfiguration') && !Object.hasOwn(first.details,'protectedConfigurationRequired') &&
    same(rows.filter(row=>row.event==='phase-transition').map(row=>row.phase),stages) &&
    beat.event === 'lease-heartbeat' && beat.phase === session.phase);
  const marker = doc(coordination+'/deployment-maintenance.json',0o600,8192);
  const activated = rows.filter(row=>row.event === 'maintenance-activated');
  check(activated.length === 1 && activated[0].phase === 'MAINTENANCE_REQUESTED' &&
    marker.deploymentId === deploymentId && marker.releaseId === releaseId &&
    Date.parse(marker.activatedAt) >= Date.parse(rows[activated[0].sequence-2].at) &&
    Date.parse(marker.activatedAt) <= Date.parse(activated[0].at));
  const records = rows.filter(row=>row.event === 'biometric-reader-inventory');
  check(records.length === Number(input.command !== 'installation-inventory'));
  const drained = rows.filter(row=>row.event === 'biometric-readers-drained');
  const prepared = rows.filter(row=>row.event === 'biometric-installation-prepared');
  check(drained.length === Number(after) && prepared.length === Number(staging));
  if (staging) check(digest(prepared[0].details.legacyCheckpoint) && scope.legacyCheckpoint === null &&
    prepared[0].details.rollbackInventory === scope.rollbackInventory);
  let sealed;
  const local = '/var/lib/sabalanerp/biometric-checkpoints';
  if (initializing && !completing) {
    const operationId = input.operationId;
    const names = input.kind === 'installation-gate' ? [] : [operationId+'-installation.json'];
    sealed = {installation:{cut:prepared[0].hash,maintenance:'closed',registry:'empty',
      priorEnrollment:'absent',rollbackInventory:scope.rollbackInventory}};
    if (input.kind === 'initial') {
      const registryJournal = read(reports+'/biometric-registry/biometric-registry.jsonl',0o600).toString('utf8');
      const entries = registryJournal.trimEnd().split('\n').map(line=>JSON.parse(line));
      const reference = entries[2].details.reference;
      check(digest(reference) && entries.length === 3 && entries[2].event === 'prepared' &&
        entries[2].details.operationId === operationId);
      const preparation = {generation:1,previous:null,reference,journalAnchor:entries[2].hash,operationId};
      Object.assign(sealed,{registryJournal,preparation});
      names.push(operationId+'-initial.json',reference+'.sabrec');
    }
    check(same(fs.readdirSync(local).sort(),names.sort()));
    sealed.localFiles = Object.fromEntries(names.map(name=>[name,sha(read(local+'/'+name,0o600,600000))]));
  }
  if (returning || completing) {
    const receipt = rows.filter(row=>row.event === 'biometric-installation-completed');
    const config = configurationState(reports);
    const pointer = config.inspectGenerationOne();
    const preparation = doc(reports+'/biometric-registry.prepared.json',0o400,1024);
    const registryJournal = read(reports+'/biometric-registry/biometric-registry.jsonl',0o600).toString('utf8');
    check((completing ? !receipt.length : receipt.length === 1 && receipt[0].sequence < beat.sequence &&
      preparation.operationId === receipt[0].details.operationId &&
      pointer.value.recoveryReference === receipt[0].details.recoveryReference) &&
      pointer.pending === null && same(config.current(),pointer.value) &&
      preparation.reference === pointer.value.recoveryReference &&
      !fs.readdirSync(reports).some(name=>name.startsWith('biometric-registry.prepared.json.')));
    const identity = [pointer.dev,pointer.ino,pointer.ctime].map(String);
    const {operationId,reference} = preparation;
    check(digest(operationId) && digest(reference));
    const names = [reference+'.sabrec',...['-installation.json','-initial.json','-evidence.json'].map(s=>operationId+s)].sort();
    check(same(fs.readdirSync(local).sort(),names));
    const localFiles = Object.fromEntries(names.map(name=>[name,sha(read(local+'/'+name,0o600,600000))]));
    sealed = {current:pointer.value,preparation,registryJournal,identity,localFiles};
    if (completing) sealed.completed = {installation:prepared[0].hash,operationId,...pointer.value,
      journalAnchor:JSON.parse(registryJournal.trimEnd().split('\n').at(-1)).hash};
  }
  return {session,scope,advisory,deployment,beat,marker,prior:records[0]?.details,closure:drained[0]?.details,sealed};
}

function engine(session,created=false,partial=false) {
  const docker = args => run('/usr/bin/docker',['--host=unix:///var/run/docker.sock',...args]);
  const ids = docker(['ps','-aq','--no-trunc','--filter','label=com.docker.compose.project=sabalanerp']).split(/\s+/).sort();
  check(ids.length && ids.every(digest) && new Set(ids).size === ids.length);
  const all = JSON.parse(docker(['inspect','--type=container',...ids]));
  check(same(all.map(row=>row.Id).sort(),ids));
  const rows = new Map();
  for (const row of all) {
    const labels = row.Config.Labels;
    const service = labels['com.docker.compose.service'];
    check(labels['com.docker.compose.project'] === 'sabalanerp' && labels['com.docker.compose.oneoff'] === 'False' &&
      !rows.has(service));
    const reader = service === 'backend' || service.startsWith('backend-api-');
    const setting = 'BIOMETRIC_WORKSTATION_REGISTRY_DIR=';
    check(same(row.Config.Env.filter(line=>line.startsWith(setting)),reader && (created || partial && row.State.Status === 'created') ? [setting+registryTarget] : []));
    if (!reader && service !== 'nginx') {
      check(!row.Config.Env.some(line=>/^BACKEND_RUNTIME_ROLE=(standalone|erp-api)$/.test(line)));
      continue;
    }
    const mount = row.Mounts.filter(m=>m.Destination === '/app/recovery-coordination' || m.Name === volume);
    check(mount.length === 1 && mount[0].Name === volume && mount[0].Type === 'volume' &&
      mount[0].Destination === '/app/recovery-coordination' && mount[0].Source === coordination &&
      mount[0].RW === (service === 'backend') && row.Name === '/sabalanerp-'+service+'-1' &&
      row.State.Dead === false && row.State.Error === '' && !row.State.Restarting && !row.State.Paused &&
      !row.State.OOMKilled && !row.HostConfig.Privileged);
    if (reader && !created && !(partial && row.State.Status === 'created')) assertServingContext(row);
    rows.set(service,row);
  }
  const nginx = rows.get('nginx');
  check(nginx.Image === session.rollbackReleaseSet.nginx && nginx.State.Running && nginx.State.Pid > 1);
  rows.delete('nginx');
  return rows;
}

function readClaim(buildId,closed) {
  const dir = buildId ? coordination+'/erp-api/'+sha(buildId) : coordination;
  const bytes = read(dir+'/deployment-runtime-native.json',0o600,16384);
  const claim = JSON.parse(bytes);
  const encode = obj => JSON.stringify(obj,(_,item)=>item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])) : item)
    .replace(/[\u007f-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'))+'\n';
  check(bytes.equals(Buffer.from(encode(claim))) && claim.format === 'sabalan-runtime-native/v1' &&
    claim.role === (buildId?'erp-api':'standalone') && (!buildId || claim.buildId === buildId) &&
    claim.phase === (closed?'QUIESCENT':'ACTIVE') && /^[a-f0-9]{48}$/.test(claim.instanceId) &&
    claim.namespace === 'sabalan-rt-'+claim.instanceId);
  const active = {...claim,phase:'ACTIVE'};
  if (closed) {
    check(claim.nativeReaped && claim.databaseQuiet && claim.nativeStatus === 0);
    for (const key of ['nativeReaped','databaseQuiet','nativeStatus','stoppedBySignal','activeClaimSha256']) delete active[key];
    check(sha(encode(active)) === claim.activeClaimSha256);
  }
  return {claim,claimSha256:sha(bytes)};
}

export function census(head,session,prior,closed,recovering=false,heartbeat) {
  const closures = new Map();
  const {builds,apiBindings,current,legacy} = head.registry;
  const owners = compileBrowserApiBindings(Object.fromEntries(builds.map(build=>[build.id,build])),apiBindings);
  const blockedDeployment = session.phase === 'TRAFFIC_BLOCKED' ? session.deploymentId : undefined;
  const rows = engine(session);
  const backend = rows.get('backend');
  const priorWorker = closed || (recovering && backend.State.Status==='exited') ? prior.inventory.priorWorker : erpWorkerSha256(backend);
  const expected = new Set(['backend']);
  const readers = Object.values(owners).map(binding=>{
    const service = erpApiService(binding);
    const row = rows.get(service);
    check(row.Image === binding.image);
    if (service !== 'backend') {
      check(!expected.has(service));
      expected.add(service);
      const addresses = row.Config.Env.filter(line=>line.startsWith('ERP_API_EDGE_IPV4='));
      check(addresses.length === 1);
      if (!closed && !(recovering && row.State.Status==='exited')) {
        const recoveryScope=recovering && closedPredecessor(prior.inventory.carriers.find(c=>c.id===row.Id)) ? {
          heartbeat,inventorySha256:prior.inventorySha256,workerSha256:priorWorker,
          previousSha256:readClaim(binding.buildId,false).claim.previousSha256,
          recoveryIntentSha256:sha(read(reports+'/biometric-reader-recovery-'+session.deploymentId+'.json',0o400)),
        } : undefined;
        const result=verifyErpApiCarrier({row,binding,blockedDeployment,recoveryScope,
          workerSha256:priorWorker,edgeAddress:addresses[0].split('=')[1]});
        if (recoveryScope) closures.set(service,result.maintenanceClosure);
      }
    }
    return {service,buildId:binding.buildId,image:binding.image};
  });
  const slots = coordination+'/erp-api';
  check(same([...rows.keys()].sort(),[...expected].sort()) && backend.Image === session.rollbackReleaseSet.backend);
  if (absent(slots)) check(rows.size === 1);
  else verifyApiSlotInventory(slots,readers.filter(r=>r.service!=='backend').map(r=>sha(r.buildId)));
  const fleet = [...expected].sort().map(service=>{
    const row = rows.get(service), s = row.State;
    const stopped = closed || (recovering && s.Status==='exited');
    const linkedWorker = recovering && stopped ? prior.inventory.priorWorker : priorWorker;
    const {claim,claimSha256} = readClaim(service === 'backend' ? null : readers.find(r=>r.service===service).buildId,stopped);
    check((stopped ? s.Status === 'exited' && s.Pid === 0 && s.Running === false && s.ExitCode === 0 :
      s.Status === 'running' && s.Pid > 1 && s.Running && (s.Health.Status === 'healthy' ||
        (service !== 'backend' && blockedDeployment && (s.Health.Status === 'unhealthy' || closures.has(service))))) &&
      (service === 'backend' ? (stopped ? claim.activeClaimSha256 : claimSha256) === linkedWorker : claim.workerSha256 === linkedWorker));
    const mountHashes = row.Mounts.map(m=>hash([m.Type,m.Name??null,m.Source??null,m.Destination,m.RW,m.Mode??null,m.Propagation??null])).sort();
    return {service,container:row.Id,image:row.Image,project:'sabalanerp',oneoff:false,registry:'absent',
      role:claim.role,workerSha256:linkedWorker,paused:s.Paused,restarting:s.Restarting,privileged:row.HostConfig.Privileged,
      ...(recovering?{dead:s.Dead}:{}),oomKilled:s.OOMKilled,startedAt:s.StartedAt,restartCount:row.RestartCount,mountHashes,claim,claimSha256,
      ...(closures.has(service)?{maintenanceClosure:closures.get(service)}:{}),
      status:s.Status,pid:s.Pid,running:s.Running,health:!stopped && (s.Health.Status==='unhealthy'||closures.has(service))?'maintenance-closed':s.Health?.Status??null,exitCode:s.ExitCode,error:s.Error,
      finishedAt:s.FinishedAt,stopSignal:row.Config.StopSignal??'',autoRemove:row.HostConfig.AutoRemove,
      restartPolicy:{name:row.HostConfig.RestartPolicy.Name}};
  });
  return {publicationSha256:head.publicationSha256,rollbackBuildId:head.rollbackBuildId,priorWorker,readers,fleet,
    currentBuildId:current.erp,legacyBuildId:legacy.erp};
}

function inventoryHash(session,prior,beat,observed,maintenanceSha256,closed) {
  const {deploymentId,releaseId,targetCommit,rollbackReleaseSet,controlImage} = session;
  const {publicationSha256,rollbackBuildId,priorWorker,readers,fleet} = observed;
  const rollbackReleaseSetSha256 = hash(Object.keys(rollbackReleaseSet).sort().map(k=>[k,rollbackReleaseSet[k]]));
  const carriers = fleet.map(item=>{
    const {service,container:id,image,pid,startedAt,restartCount,mountHashes} = item;
    const before = closed ? prior.inventory.carriers.find(c=>c.id === id) : null;
    return {service,id,image,status:closed?before.status:item.status,health:closed?before.health:item.health,
      activeClaimSha256:closed?item.claim.activeClaimSha256:item.claimSha256,
      instanceSha256:closed?before.instanceSha256:hash([pid,startedAt,restartCount]),
      lifetimeSha256:hash([startedAt,restartCount]),mountsSha256:hash(mountHashes)};
  });
  const inventory = {format:'sabalan-biometric-reader-inventory/v1',deploymentId,releaseId,targetCommit,maintenanceSha256,
    heartbeat:prior?prior.inventory.heartbeat:beat.hash,rollbackReleaseSetSha256,publicationSha256,rollbackBuildId,priorWorker,
    previousBackend:rollbackReleaseSet.backend,candidateBackend:controlImage,readers,carriers};
  if (prior) check(same(prior.inventory,inventory) && prior.inventorySha256 === hash(inventory));
  return hash(inventory);
}

async function recoveryReaderFacts(input,observed,scope,session,lease,prior) {
  const {recovery,kind,deploymentId}=input;
  const step=kind==='reader-recovery-step';
  const position=step?recovery.position:0;
  check(prior && Number.isSafeInteger(position) && position>=0 && position<=5 &&
    step===(position>0) && observed.fleet.length===2);
  const [worker,api]=observed.fleet;
  check(worker.service==='backend' && api.service.startsWith('backend-api-'));
  const original=prior.inventory.priorWorker;
  const returning=step && recovery.worker.status==='exited';
  if (step) check(recovery.worker.container===worker.container && recovery.worker.workerSha256===original);
  const pending=[api,worker].filter(row=>row.status==='exited');
  check(position>=(returning?5:3) || pending.length);
  const descendants=[];
  for (const {service,container,claim:{namespace}} of pending) {
    check(same(await host.observeBiometricLease(session,namespace),lease));
    for (const pid of fs.readdirSync('/proc').filter(p=>/^\d+$/.test(p))) {
      try {check(!fs.readFileSync('/proc/'+pid+'/cgroup','utf8').includes(container));}
      catch (error) {if (!['ENOENT','ESRCH'].includes(error.code)) throw error;}
    }
    descendants.push({service,container,namespace,processes:[]});
  }
  const sqlQuiet={databaseOid:lease.databaseOid,systemIdentifier:lease.systemIdentifier,
    namespaces:descendants.map(d=>d.namespace),sessions:[],preparedTransactions:[]};
  const extra={};
  if (returning && position>=4) {
    const retired=recovery.worker.claim.namespace;
    check(recovery.worker.claim.phase==='QUIESCENT' && worker.claim.phase==='ACTIVE' &&
      worker.claim.previousSha256===recovery.worker.claimSha256 && worker.claimSha256!==original);
    const {lease:current,...stats}=await host.observeRebindLease(session,retired,worker.claim.namespace);
    check(same(lease,current));
    sqlQuiet.namespaces.push(retired);
    Object.assign(sqlQuiet,stats);
    const reader=observed.readers.find(r=>r.service===api.service);
    const grant='/var/lib/sabalan-blue-green/api-grants/'+sha(reader.buildId)+'/'+worker.claimSha256+'.json';
    if (position===4) check(absent(grant));
    else extra.rebindGrantSha256=sha(read(grant,0o600,16384));
  }
  const intent=reports+'/biometric-reader-drain-'+deploymentId+'.json';
  const file=reports+'/biometric-reader-recovery-'+deploymentId+'.json';
  const written=p=>Number(fs.lstatSync(p,{bigint:true}).ctimeNs/1000000n);
  const executorSha256=sha(readPinnedContent(fileURLToPath(new URL('./protected-configuration.mjs',import.meta.url))));
  if (position<2) check(absent(file));
  else extra.recoveryIntentWrittenAt=written(file);
  return {readerRecovery:scope.readerRecovery,recoveryReadySha256:hash(scope.readerRecovery),
    executorSha256,rebindWriterSha256:executorSha256,recoveryExecutorSha256:executorSha256,
    drainIntentSha256:sha(read(intent,0o400)),intentWrittenAt:written(intent),
    recoveryIntentSha256:position<2?null:sha(read(file,0o400)),unknownReaders:[],descendants,sqlQuiet,...extra};
}

async function drainFacts(input,observed,scope,session,lease,closed) {
  const {deploymentId,releaseId} = input;
  const {readerRecovery} = scope;
  const executorSha256 = sha(readPinnedContent(fileURLToPath(new URL('./protected-configuration.mjs',import.meta.url))));
  const facts = {readerRecovery,recoveryReadySha256:hash(readerRecovery),executorSha256};
  const intent = reports+'/biometric-reader-drain-'+deploymentId+'.json';
  if (!closed) {
    check(absent(intent));
    const plan = doc(state+'/legacy-backend-drain-'+deploymentId+'.json',0o400,1024**2);
    check(plan.deploymentId === deploymentId && plan.releaseId === releaseId);
    const {format,signalDelivered,productionMutation} = plan;
    const {kind,containerId,image} = plan.snapshot.container;
    return {...facts,unknownReaders:[],drainIntentSha256:null,drainPlan:{format,deploymentId,releaseId,
      signalDelivered,productionMutation,snapshot:{container:{kind,containerId,image}}}};
  }
  const order = ['backend',...observed.readers.filter(r=>r.service!=='backend').map(r=>r.service)];
  const descendants = [];
  for (const service of order) {
    const {container,claim:{namespace}} = observed.fleet.find(item=>item.service===service);
    check(same(await host.observeBiometricLease(session,namespace),lease));
    const processes = [];
    for (const pid of fs.readdirSync('/proc').filter(p=>/^\d+$/.test(p))) {
      try {
        if (fs.readFileSync('/proc/'+pid+'/cgroup','utf8').includes(container)) processes.push(pid);
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error;
      }
    }
    check(!processes.length);
    descendants.push({service,container,namespace,processes});
  }
  return {...facts,drainIntentSha256:sha(read(intent,0o400)),descendants,
    sqlQuiet:{databaseOid:lease.databaseOid,systemIdentifier:lease.systemIdentifier,
      namespaces:descendants.map(d=>d.namespace),sessions:[],preparedTransactions:[]}};
}

function measuredBase(enrolled) {
  const script = fileURLToPath(new URL('../../backend/dist/services/biometricWorkstationRegistry.js',import.meta.url));
  readPinnedContent(script,undefined,{maximum:1024**2});
  const registry = createRequire(import.meta.url)(script);
  const bytes = readPinnedContent(repository+'/deploy/.env.prod',undefined,{maximum:1024**2});
  let initial;
  try {
    const lines = bytes.toString().split(/\r?\n/);
    const key = 'BIOMETRIC_WORKSTATIONS_JSON';
    const entries = lines.filter(line=>/^\s*(?:export\s+)?BIOMETRIC_WORKSTATIONS_JSON\s*=/.test(line));
    check(entries.length === 1 && entries[0].startsWith(key+'=') &&
      !lines.some(line=>/^\s*(?:export\s+)?BIOMETRIC_WORKSTATION_REGISTRY_DIR\b/.test(line)));
    const raw = entries[0].slice(key.length+1);
    const value = raw.startsWith("'") && raw.endsWith("'") ? raw.slice(1,-1) : raw;
    const base = registry.parseRegistryBase(value);
    if (enrolled) check(same(registry.readRegistry(registrySource,base,true),{}));
    initial = registrySnapshot(base,{});
    return sha(initial);
  } finally { bytes.fill(0); initial?.fill(0); }
}

function stagedFleet(session,inventory,returning,late) {
  const rows = engine(session,true);
  check(rows.size === inventory.carriers.length);
  const worker = rows.get('backend');
  let workerChange = null;
  if (returning) {
    const {deploymentId,releaseId,targetCommit,controlImage} = session;
    const stem = 'release-worker-'+deploymentId+'-';
    const names = fs.readdirSync(reports).filter(name=>name.startsWith(stem)).sort();
    if (worker.Image === inventory.previousBackend) check(!names.length);
    else {
      const steps = ['intent','removed','created'];
      const configHash = worker.Config.Labels['com.docker.compose.config-hash'];
      check(['RELEASE_STARTED','GATES_PASSED'].includes(session.phase) && digest(configHash) && worker.Image === controlImage &&
        worker.Config.Labels['io.sabalan.performance.source-commit'] === targetCommit &&
        ['APP_COMMIT='+targetCommit,'PERFORMANCE_RELEASE_COMMIT='+targetCommit,'DEPLOYMENT_RELEASE_ID='+releaseId,
          'PERFORMANCE_RELEASE_BACKEND_IMAGE='+controlImage].every(value=>worker.Config.Env.includes(value)) &&
        same(names,steps.map(step=>stem+step+'.json').sort()));
      const records = steps.map(step=>{
        const bytes = read(reports+'/'+stem+step+'.json',0o400,4096);
        const record = JSON.parse(bytes);
        check(bytes.equals(Buffer.from(JSON.stringify(record)+'\n')) && record.step === step &&
          record.deploymentId === deploymentId && record.configHash === configHash && record.image === controlImage);
        return record;
      });
      check(records[2].id === worker.Id);
      workerChange = {configHash,records};
    }
  }
  const fleet = inventory.carriers.map(old=>{
    const {service} = old;
    const image = service === 'backend' && workerChange ? session.controlImage : old.image;
    const row = rows.get(service), h = row.HostConfig, s = row.State;
    const buildId = service === 'backend' ? null : inventory.readers.find(r=>r.service===service).buildId;
    const mounts = row.Mounts.filter(m=>[m.Source,m.Destination].some(path=>path && [registrySource,registryTarget]
      .some(root=>path === root || path.startsWith(root+'/') || root.startsWith(path+'/'))));
    check(row.Image === image && !inventory.carriers.some(c=>c.id === row.Id) && mounts.length === 1 &&
      mounts[0].Source === registrySource && mounts[0].Destination === registryTarget &&
      mounts[0].Type === 'bind' && mounts[0].RW === false && mounts[0].Propagation === 'rprivate' &&
      (late ? returning && workerChange && ['running','exited'].includes(s.Status) :
        s.Status === 'created' && s.StartedAt === '0001-01-01T00:00:00Z' && s.FinishedAt === s.StartedAt) &&
      (late || !s.Running && s.Pid === 0) && s.ExitCode === 0 && row.RestartCount === 0 &&
      h.RestartPolicy.Name === 'no' && !h.AutoRemove && !h.PublishAllPorts);
    if (returning) check(row.Config.Image === image && row.Config.Labels['com.docker.compose.image'] === image &&
      digest(row.Config.Labels['com.docker.compose.config-hash']) && !Object.hasOwn(row.Config.Labels,'com.docker.compose.replace') &&
      new Set(row.Config.Env.map(line=>line.split('=',1)[0])).size === row.Config.Env.length &&
      !row.Config.Env.some(line=>/^(DEPLOYMENT_SMS_|DEPLOYMENT_LEASE_TOKEN=|SABALAN_DIRECT_TARGET=|DEPLOYMENT_ACCOUNTING_GRANT_SHA256=)/.test(line)) &&
      row.Config.Env.includes('SABALAN_DATABASE_TRANSPORT=native-postgres-v1') && !h.Init && !h.PidMode &&
      !h.CapAdd?.length && !h.Devices?.length);
    if (buildId) check(row.Config.Labels['io.sabalan.browser.build-id'] === buildId &&
      same(row.Config.Env.filter(line=>line.startsWith('ERP_API_BUILD_ID=')),['ERP_API_BUILD_ID='+buildId]));
    return {container:row.Id,service,image,buildId,role:buildId?'erp-api':'standalone',project:'sabalanerp',oneoff:false,
      source:registrySource,target:registryTarget,type:'bind',readOnly:true,propagation:'rprivate',
      state:{status:s.Status,pid:s.Pid,running:s.Running,paused:s.Paused,restarting:s.Restarting,dead:s.Dead,
        oomKilled:s.OOMKilled,exitCode:s.ExitCode,error:s.Error,startedAt:s.StartedAt,finishedAt:s.FinishedAt},
      restartCount:row.RestartCount,restartPolicy:{name:h.RestartPolicy.Name,maximumRetryCount:h.RestartPolicy.MaximumRetryCount},
      autoRemove:h.AutoRemove,publishAllPorts:h.PublishAllPorts,networkMode:h.NetworkMode,
      portBindings:h.PortBindings,ports:row.NetworkSettings.Ports};
  });
  const closedPair = late ? late([...rows.values()]) : null;
  return {fleet,workerChange,closedPair};
}

function recoveryFacts(input,cut,head,late) {
  const {session,scope,prior,closure,beat} = cut;
  const {inventory,inventorySha256} = prior;
  const initialMemberSha256 = measuredBase(Boolean(cut.sealed?.current));
  const {legacyCheckpoint,readerRecovery} = scope;
  check(digest(legacyCheckpoint) && scope.initialMemberSha256 === initialMemberSha256 &&
    inventorySha256 === hash(inventory) && readerRecovery.inventorySha256 === inventorySha256 &&
    inventory.publicationSha256 === head.publicationSha256 && inventory.rollbackBuildId === head.rollbackBuildId &&
    inventorySha256 === closure.inventorySha256 && closure.rollbackInventory === scope.rollbackInventory);
  const result = {inventorySha256,initialMemberSha256,legacyCheckpoint,closureSha256:hash(closure),
    recoveryReadySha256:hash(readerRecovery)};
  if (input.kind === 'early-return') {
    const locator = workerStageLocator(inventorySha256);
    const rows = [...engine(session,false,true).values()].sort((a,b)=>a.Id.localeCompare(b.Id));
    const remaining = new Map(inventory.carriers.map(old=>[old.service,old]));
    check(remaining.size === 2 && [1,2].includes(rows.length));
    const facts = rows.map(row=>{
      const service = row.Config.Labels['com.docker.compose.service'];
      const old = remaining.get(service);
      const state = row.State;
      check(old && remaining.delete(service) && row.Image === old.image && !state.Running &&
        state.Pid === 0 && state.ExitCode === 0 && !row.HostConfig.AutoRemove);
      const created = row.Id !== old.id;
      const bind = row.Mounts.filter(m=>m.Destination === registryTarget);
      if (created) {
        const zero = '0001-01-01T00:00:00Z';
        check(inventory.carriers.every(c=>c.id !== row.Id) && state.Status === 'created' &&
          state.StartedAt === zero && state.FinishedAt === zero && row.RestartCount === 0 &&
          row.HostConfig.RestartPolicy.Name === 'no' && bind.length === 1 && bind[0].Source === registrySource &&
          bind[0].RW === false && bind[0].Type === 'bind' && bind[0].Propagation === 'rprivate');
      } else check(!bind.length && state.Status === 'exited' && hash([state.StartedAt,row.RestartCount]) === old.lifetimeSha256);
      return [service,row.Id,created,state.FinishedAt];
    });
    check(remaining.size === 1 || facts.some(f=>f[2]));
    locator.recheck();
    return {...result,workerReference:locator.reference,facts};
  }
  if (cut.sealed || input.command === 'installation-stage') {
    const locator = workerStageLocator(inventorySha256);
    locator.retainCopies()();
    result.workerReference = locator.reference;
  }
  if (cut.sealed || input.kind === 'installation-staged') {
    const {fleet,workerChange,closedPair} = stagedFleet(session,inventory,input.kind==='enrolled-return',late);
    if(closedPair?.format==='sabalan-candidate-stop/v1') result.stop=closedPair;
    else if (closedPair) result.closedPair = closedPair;
    if (cut.sealed) check(fleet.length === 2 && fleet[0].service === 'backend' && fleet[1].role === 'erp-api');
    return {...result,...cut.sealed,fleet,...(input.kind==='enrolled-return'?{workerChange}:{})};
  }
  const observed = census(head,session,prior,true);
  check(inventoryHash(session,prior,beat,observed,input.maintenanceSha256,true) === inventorySha256);
  const fleet = observed.fleet.map(({container,service,image,registry,role,status,pid,running})=>({
    container,service,image,registry,role,state:{status,pid,running},
    buildId:service==='backend'?null:inventory.readers.find(r=>r.service===service).buildId}));
  return {...result,fleet};
}

async function recoveryObservation(input,cut,preview) {
  const {prior,session,scope,deployment} = cut;
  if (!prior) return scope;
  const {inventory,inventorySha256} = prior;
  check(hash(inventory) === inventorySha256);
  const template = scope.readerRecovery;
  let readerRecovery;
  if (['installation-drain-check','installation-drain'].includes(input.command)) {
    const {bindReaderRecovery} = await import('./biometric-reader-recovery-pin.mjs');
    const lease = await host.observeBiometricLease(session);
    async function guard() {
      checkIngress();
      check(same(cut,snapshot(input)) && same(lease,await host.observeBiometricLease(session)) &&
        lease.expires > Date.now()+30000);
      return true;
    }
    const rows = deployment.trimEnd().split('\n').map(line=>JSON.parse(line));
    const definition = await host.previewAdministrativeWorker(session,inventory,rows,preview,guard);
    readerRecovery = bindReaderRecovery(template,inventorySha256,definition);
    if (input.command === 'installation-drain')
      check(same(readerRecovery,await host.observeArchivedReaderRecovery(template)));
  } else readerRecovery = await host.observeArchivedReaderRecovery(template);
  check(readerRecovery.inventorySha256 === inventorySha256);
  if (cut.closure && input.command !== 'installation-prepare') {
    const prepared = deployment.trimEnd().split('\n').map(line=>JSON.parse(line))
      .filter(row=>row.event === 'biometric-installation-prepared');
    check(prepared.length === 1 && digest(prepared[0].details.legacyCheckpoint));
    return {...scope,readerRecovery,legacyCheckpoint:prepared[0].details.legacyCheckpoint};
  }
  return {...scope,readerRecovery};
}

async function sample(input,cut,routing,scope) {
  const {session,advisory,beat,prior} = cut;
  const {deploymentId,releaseId,targetCommit,operationId,command,maintenanceSha256,recoveryHandoff,sessionPath} = input;
  const lease = await host.observeBiometricLease(session);
  const {databaseOid,systemIdentifier,holder:[pid,birth],expires} = lease;
  check(same(advisory.session,[pid,birth,'postgres',systemIdentifier]) &&
    expires === Date.parse(beat.details.leaseExpiresAt) && expires > Date.now()+30000);
  const closed = command === 'installation-drained';
  const head = await routing.readPublication();
  let facts;
  if (command === 'installation-prepare') {
    check(cut.closure && scope.legacyCheckpoint === null);
    const pins = await host.observeBiometricCheckpoint(session,lease);
    facts = {...recoveryFacts(input,{...cut,scope:{...scope,legacyCheckpoint:pins.checkpointSha256}},head),...pins};
  } else if (command==='installation-drain-recover') {
    check(prior && !cut.closure);
    const observed=census(head,session,prior,false,true,beat.hash);
    facts={inventorySha256:prior.inventorySha256,...observed,
      ...await recoveryReaderFacts(input,observed,scope,session,lease,prior)};
  } else if (cut.closure) {
    let late;
    if (input.kind==='enrolled-return' && [...engine(session,true).values()].some(row=>row.State.Running||row.State.Status==='exited')) {
      const {closedReleasePair,candidateStop,candidateBrowsers}=await import('./erp-enrolled-return.mjs');
      late=rows=>{
        const args={session,inventory:prior.inventory,terminals:cut.closure.terminalClaims,
          rows,read,systemIdentifier,databaseOid};
        return rows.some(row=>row.State.Running)?candidateStop(args,candidateBrowsers(run)):closedReleasePair(args);
      };
    }
    facts = recoveryFacts(input,{...cut,scope},head,late);
  }
  else {
    const observed = census(head,session,prior,closed);
    const inventorySha256 = inventoryHash(session,prior,beat,observed,maintenanceSha256,closed);
    const drain = prior ? await drainFacts(input,observed,scope,session,lease,closed) : {};
    facts = {inventorySha256,...observed,...drain};
  }
  check(same(await routing.readPublication(),head) && same(snapshot(input),cut));
  const {controlImage,rollbackReleaseSet,previousApplicationTopology,targetApplicationTopology,phase} = session;
  return {format:'sabalan-biometric-source-observation/v1',target:'production',repository,sessionPath,operationId,
    maintenanceSha256,recoveryHandoff,registry:cut.sealed?.current?'published-empty':cut.sealed || input.kind === 'early-return' || input.kind === 'installation-staged'?'empty':'absent',
    generation:cut.sealed?.current?1:0,priorEnrollment:'absent',recoveryReference:cut.sealed?.current?.recoveryReference??null,
    journalAnchor:cut.sealed?.current?JSON.parse(cut.sealed.registryJournal.trimEnd().split('\n').at(-1)).hash:null,cut:{deploymentId,releaseId,targetCommit,phase,databaseOid,systemIdentifier,leaseExpiresAt:expires},
    maintenance:'closed',holder:'sabalan-lock-'+deploymentId,advisoryId:741936425,pid,birth,heartbeat:beat.hash,
    controlImage,rollbackReleaseSet,previousApplicationTopology,targetApplicationTopology,
    rollbackInventory:scope.rollbackInventory,...facts};
}

export async function observeReaders(input,preview) {
  try {
    check(process.platform === 'linux' && process.geteuid() === 0 &&
      ((input.command === 'installation-initialize' &&
        ['installation-gate','installation','initial','installation-completion'].includes(input.kind)) ||
      (input.command==='installation-drain-recover' && ['installation-gate','reader-recovery-step'].includes(input.kind)) ||
      (input.kind === 'early-return' && input.command === 'early-rollback-carriers') ||
      (input.kind === 'enrolled-return' && input.command === 'enrolled-rollback-carriers') ||
      (input.kind === 'installation-gate' || (input.kind === 'installation-staged' && input.command === 'installation-stage')) &&
      ['installation-prepare','installation-stage','installation-inventory','installation-drain-check',
        'installation-drain','installation-drained'].includes(input.command)) &&
      input.sessionPath === reports+'/active-deployment-session.json' &&
      [input.operationId,input.maintenanceSha256,input.recoveryHandoff].every(digest) &&
      /^[a-zA-Z0-9_-]{1,43}$/.test(input.releaseId) && input.deploymentId === 'deploy-'+input.releaseId &&
      /^[a-f0-9]{40}$/.test(input.targetCommit));
    const routing = new BrowserRoutingStore({directory:state+'/erp-blue-green/publications'});
    const cut = snapshot(input);
    checkIngress();
    const scope = await recoveryObservation(input,cut,preview);
    const first = await sample(input,cut,routing,scope);
    const observedAt = Date.now();
    const second = await sample(input,cut,routing,scope);
    checkIngress();
    check(same(first,second) && same(cut,snapshot(input)) && Date.now() > observedAt);
    const result = {source:{...first,observedAt},deployment:cut.deployment,
      readback:cut.closure ? null : {...second,observedAt:Date.now()}};
    check(!JSON.stringify(result).includes(cut.session.leaseToken));
    return result;
  } catch { throw failure(); }
}

// Read a separate live PC03 cut under the administrator's original lock.
// No provisioning bytes, lease credentials or environment leave the process.
export async function observePc03(input,frame) {
  try {
    const {observedFleet} = await import('./biometric-enrollment-observation.mjs');
    const {consumePc03Frame,bindPc03Registration} = await import('./biometric-pc03.mjs');
    const {generationOneBoundary} = await import('./erp-generation-one-boundary.mjs');
    const session = doc(reports+'/active-deployment-session.json',0o600,1024**2);
    const {deploymentId,releaseId,targetCommit,phase,owner:actor} = session;
    check(input.command === 'register-pc03' && ['registration','registration-prepared'].includes(input.kind) &&
      digest(input.operationId) && /^deploy-pc03-[0-9a-f]{32}$/.test(deploymentId) &&
      /^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release$/.test(releaseId) && phase === 'LEASE_ACQUIRED' &&
      actor === 'biometric-pc03' && session.purpose === actor &&
      ['deploymentId','releaseId','targetCommit'].every(k=>input[k] === session[k]));
    const lease = await host.observeBiometricLease(session);
    const {databaseOid,systemIdentifier,holder:[pid,birth],expires:leaseExpiresAt} = lease;
    check(databaseOid === input.databaseOid && systemIdentifier === input.systemIdentifier &&
      leaseExpiresAt === input.leaseExpiresAt);
    const log = name => read(reports+'/'+name+'.jsonl',0o600,16*1024**2).toString('utf8');
    const parse = text => text.trimEnd().split('\n').map(line=>JSON.parse(line));
    const deployment = log('active-deployment'), registry = log('biometric-registry/biometric-registry');
    const archive = log('deploy-'+releaseId+'.journal');
    const rows = parse(deployment), prefix = parse(registry), terminal = parse(archive);
    const current = doc(reports+'/protected-configuration.current.json',0o400);
    const {bindingSha256,approvalSha256,archiveSha256} = rows[0].details;
    const maintenanceSha256 = session.maintenanceImages.planSha256;
    const heartbeat = rows.at(-1).hash, journalAnchor = prefix[6].hash;
    check(same(current,rows[0].details.protectedConfiguration) && current.generation === 1 &&
      archiveSha256 === sha(archive) && archiveSha256 === input.archiveSha256 &&
      approvalSha256 === input.approvalSha256 && maintenanceSha256 === input.maintenanceSha256 &&
      bindingSha256 === input.bindingSha256 && heartbeat === input.heartbeat &&
      terminal.at(-1).phase === 'COMPLETED' && terminal.every(r=>r.deploymentId === 'deploy-'+releaseId));
    const {inventory:recorded} = generationOneBoundary({rows:terminal.slice(0,-4),registry:prefix.slice(0,4),current});
    const {rows:live,expectedIds:containers,baseJson} = host.inventory();
    const fleet = observedFleet(live);
    const images = [...new Set(live.map(row=>row.Image))].sort();
    const readers = recorded.details.inventory.readers.filter(reader=>reader.service !== 'backend');
    const carriers = live.map(row=>({service:row.Config.Labels['com.docker.compose.service'],id:row.Id,
      image:row.Image,instanceSha256:hash([row.State.Pid,row.State.StartedAt,row.RestartCount])}));
    const inventory = {readers,carriers};
    const service = createRequire(import.meta.url)('../../backend/dist/services/biometricWorkstationRegistry.js');
    const base = service.parseRegistryBase(baseJson);
    verifyBiometricFleet(service,base,containers,live);
    const currentMemberSha256 = measuredBase(true);
    let proposedMemberSha256;
    consumePc03Frame(frame,provisioningJson=>{
      bindPc03Registration({baseJson,provisioningJson,bindingSha256,inventory});
      const bytes = registrySnapshot(base,service.parseRegistrySnapshot(provisioningJson,base));
      try { proposedMemberSha256 = sha(bytes); } finally { bytes.fill(0); }
    });
    const registration = {command:'register-pc03',action:'add',actor,workstationId:'SABALAN-ACCOUNTING-PC03',
      deploymentId,releaseId,targetCommit,phase,...current,leaseExpiresAt,heartbeat,journalAnchor,images,containers,
      databaseOid,systemIdentifier,maintenanceSha256,archiveSha256,inventory,bindingSha256,
      currentMemberSha256,proposedMemberSha256};
    const cut = {deploymentId,releaseId,targetCommit,phase,databaseOid,systemIdentifier,leaseExpiresAt};
    const source = {format:'sabalan-biometric-source-observation/v1',target:'production',purpose:actor,
      approvalSha256,registration,completedDeploymentId:'deploy-'+releaseId,latestCompletedCommit:targetCommit,
      cut,heartbeat,journalAnchor,...current,holder:'sabalan-lock-'+deploymentId,advisoryId:741936425,pid,birth,fleet};
    check(same(lease,await host.observeBiometricLease(session)));
    return {source,deployment,registry,archive};
  } catch { throw failure(); } finally { frame.fill(0); }
}
