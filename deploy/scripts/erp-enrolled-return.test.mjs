import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, generateKeyPairSync, sign, verify} from 'node:crypto';
import path from 'node:path';
import {readEnrolledReturn} from './erp-enrolled-return.mjs';

const hold = /ERP_ENROLLED_RETURN_UNPROVEN/;
test('a late phase cannot open a return even with an active owner', async () => {
  for (const phase of ['GATES_PASSED','TRAFFIC_OPENED','ROLLBACK_STARTED','RECOVERY_REQUIRED']) {
    let calls = 0;
    await assert.rejects(readEnrolledReturn({context:{session:{phase}, rows:[], assertOwnership:async () => true},
      readerCensus() { calls++; }}), hold);
    assert.equal(calls, 0);
  }
});

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = value => sha(JSON.stringify(value));
const h = n => hash('fixture-' + n);
const bytes = value => Buffer.from(JSON.stringify(value) + '\n');

function fixture(phase = 'MUTATION_STARTED') {
  const repository = '/opt/sabalanerp', reports = repository + '/reports/deploy';
  const sessionPath = path.join(reports, 'active-deployment-session.json');
  const releaseId = '20261230T010200Z-abcdef1234567890-release', deploymentId = 'deploy-' + releaseId;
  const targetCommit = '98bb6b81524df5e8c6669f4b38100873f394fe51';
  const previousBackend = 'sha256:9ed2e17d514d544c2ee895d38f4020bf719766900b2340342032ffd1e1a9dfe9';
  const apiImage = 'sha256:1c079f5e0b3f12bd410ccb8b2dc267d19426b961394fddd911131497784d6f13';
  const controlImage = 'sha256:' + h(1), maintenanceSha256 = h(2);
  const apiBuild = 'erp_dbf58792210205f74ec668f4d7200245', api = 'backend-api-' + sha(apiBuild).slice(0,48);
  const rollbackBuildId = 'erp_ffbb7220f199f82a1f3058664160b554';
  const maintenanceImages = {planSha256:maintenanceSha256, content:{applicationCommit:targetCommit,
    images:{backend:{image:controlImage}}}};
  const session = {phase, deploymentId, releaseId, targetCommit, maintenanceImages, controlImage, bootstrap:false,
    rollbackReleaseSet:{backend:previousBackend}, owner:'fixture', previousApplicationTopology:'erp-only',
    targetApplicationTopology:'erp-only'};
  const rows = [], now = Date.now() - 3000, at = new Date(now).toISOString();
  const pin = {databaseOid:'456',systemIdentifier:'123'};
  const append = (phase,event='phase-transition',details) => {
    const row = {sequence:rows.length+1, previousHash:rows.at(-1)?.hash ?? null, deploymentId, phase, event, at};
    if (details) row.details = details;
    row.hash = hash(row);
    rows.push(row);
    return row.hash;
  };
  const beat = phase => append(phase, 'lease-heartbeat', {leaseExpiresAt:new Date(now+1200000).toISOString()});
  append('PREFLIGHT','deployment-prepared',{maintenanceImages});
  append('TRAFFIC_BLOCKED');
  const rollbackReleaseSetSha256 = h(3), rollbackInventory = h(4);
  const readers = [{service:'backend',buildId:rollbackBuildId,image:previousBackend},
    {service:api,buildId:apiBuild,image:apiImage}];
  const inventory = {format:'sabalan-biometric-reader-inventory/v1', deploymentId, releaseId, targetCommit,
    maintenanceSha256, previousBackend, candidateBackend:controlImage, priorWorker:h(5), rollbackBuildId, readers,
    publicationSha256:'636020c4bf71e243b4eb19ea3695fdf1d6855357d1d0089505a7f19ce921cb78',
    carriers:readers.map(({service,image},i) => ({service,image,id:h('old'+i)})),
    heartbeat:beat('TRAFFIC_BLOCKED'),rollbackReleaseSetSha256};
  const inventorySha256 = hash(inventory);
  append('TRAFFIC_BLOCKED','biometric-reader-inventory',{inventory,inventorySha256,rollbackInventory});
  const closure = {heartbeat:beat('TRAFFIC_BLOCKED'),inventorySha256,rollbackInventory};
  append('TRAFFIC_BLOCKED','biometric-readers-drained',closure);
  append('SERVICES_DRAINED');
  append('LOCAL_CHECKPOINT_VERIFIED');
  append('REMOTE_CHECKPOINT_VERIFIED');
  beat('REMOTE_CHECKPOINT_VERIFIED');
  const cut = {format:'sabalan-biometric-installation/v1',releaseId,targetCommit,legacyCheckpoint:h(6),
    rollbackInventory,independentReadback:h(7)};
  const installation = append('REMOTE_CHECKPOINT_VERIFIED','biometric-installation-prepared',cut);
  const mutation = 'MUTATION_STARTED';
  append(mutation);
  const heartbeat = beat(mutation), closureSha256 = hash(closure), workerReference = h(8);
  const operationId = h(9), reference = h(10);
  const journal = ['started','stored','prepared','completed'].map((event,i) => ({event,deploymentId,
    phase:'BIOMETRIC_REGISTRY',hash:h('journal'+i),details:{operationId,action:'initialize',actor:session.owner,
      releaseId,previous:null,phase:'initial',reference}}));
  const record = {operationId,reference,previous:null,generation:1,journalAnchor:journal[2].hash};
  const current = {generation:1,recoveryReference:reference};
  beat(mutation);
  append(mutation,'biometric-installation-completed',{format:'sabalan-biometric-installation-completed/v1',
    installation,operationId,releaseId,targetCommit,...current,journalAnchor:journal[3].hash,independentReadback:h(11)});
  beat(mutation);
  if (phase !== mutation) { append('MIGRATIONS_APPLIED'); beat('MIGRATIONS_APPLIED'); }
  if (phase === 'RELEASE_STARTED') { append(phase); beat(phase); }
  const enrolledId = 'f'.repeat(64), apiId = 'a'.repeat(64);
  const stagedFleetSha256 = hash([[apiId,api,apiImage,apiBuild],[enrolledId,'backend',previousBackend,null]]);
  const readerRecovery = {format:'sabalan-biometric-reader-recovery/v1',inventorySha256,priorWorker:inventory.priorWorker,
    previousBackend,rollbackInventory,rollbackReleaseSetSha256,readers,publicationSha256:inventory.publicationSha256,
    deploymentId,releaseId,targetCommit,maintenanceSha256,workerDefinitionSha256:h(12)};
  const staged = {operationId:h(13),stagedFleetSha256,recoveryReadySha256:hash(readerRecovery),recoveryHandoff:h(14)};
  const files = new Map(), keys = generateKeyPairSync('ed25519');
  function store(kind,id,body,proof) {
    const raw = bytes({format:'sabalan-biometric-review/v1',kind,operationId:id,...body});
    const payload = {format:'sabalan-biometric-independent/v1',kind,approved:true,requestSha256:sha(raw),proof};
    const signature = sign(null, bytes(payload), keys.privateKey).toString('base64');
    const envelope = bytes({payload,signature});
    files.set(id+'-'+kind+'.json',raw);
    files.set(id+'-'+kind+'.signed',envelope);
    return sha(envelope);
  }
  const images = [previousBackend,apiImage].sort();
  store('installation',operationId,{generation:0,recoveryReference:null,journalAnchor:null,phase:mutation,installation,
    command:'initialize',action:'initialize',deploymentId,releaseId,targetCommit,closureSha256,images,containers:[apiId,enrolledId]},
    {format:'sabalan-biometric-carriers/v1',target:'production',operationId,releaseId,installation,closureSha256,images,
      recoveryReadySha256:staged.recoveryReadySha256});
  const request = {repository,sessionPath,phase:mutation,command:'installation-stage',approvalSha256:h(15),
    maintenanceSha256,deploymentId,releaseId,targetCommit,heartbeat,installation};
  const binding = {...request,...pin,workerReference,closureSha256,rollbackReleaseSetSha256,reviewExpiresAt:now+1200000,
    installationRequestSha256:hash(Object.keys(request).sort().map(key => [key,request[key]]))};
  const proof = {format:'sabalan-biometric-installation-gate/v1',operationId:staged.operationId,target:'production',
    independentAdmission:request.approvalSha256,closureSha256,rollbackReleaseSetSha256,inventorySha256,
    recoveryReadySha256:staged.recoveryReadySha256,recoveryHandoff:staged.recoveryHandoff,readerRecovery,
    legacyCheckpoint:cut.legacyCheckpoint,rollbackInventory,independentReadback:cut.independentReadback,
    validFrom:now-50,expiresAt:now+30000,binding};
  store('installation-gate',staged.operationId,binding,proof);
  staged.decision = store('installation-staged',staged.operationId,{...binding,stagedFleetSha256},{...proof,stagedFleetSha256});
  const verifier = {current(){},verify({payload,signature}) {
    assert.ok(verify(null,bytes(payload),keys.publicKey,Buffer.from(signature,'base64')));
    return payload;
  }};
  const host = {pointer:{dev:1n,ino:2n,ctime:3n,pending:null,value:current},current,record,journal,
    journalBytes:Buffer.concat(journal.map(bytes)),reportNames:[],files:['workstations.json'],entries:{},base:{},
    initial:{staged},trust:verifier,sessionPath,localRoot:'local',remoteRoot:'remote'};
  const zero = '0001-01-01T00:00:00Z';
  const census = readers.map(({service,image},i) => {
    const commit = i ? 'e'.repeat(40) : 'c7cc8358d2a742f1d1623508d14060eabdbc0585';
    return {Id:i ? apiId : enrolledId,Image:image,Name:'/sabalanerp-'+service+'-1',
      State:{Status:'created',StartedAt:zero,FinishedAt:zero,Running:false,Pid:0},RestartCount:0,
      HostConfig:{Privileged:false,RestartPolicy:{Name:'no',MaximumRetryCount:0}},
      Mounts:[{Type:'bind',Source:'/var/lib/sabalanerp/biometric-registry',Destination:'/run/sabalan-biometric-registry',
        RW:false,Propagation:'rprivate'}],Config:{Image:image,Labels:{'com.docker.compose.service':service,
        'com.docker.compose.project':'sabalanerp','com.docker.compose.oneoff':'False','com.docker.compose.image':image,
        'com.docker.compose.config-hash':h('config'+i),'io.sabalan.performance.source-commit':commit,
        ...(i ? {'io.sabalan.browser.build-id':apiBuild} : {})},Env:['APP_COMMIT='+commit,
          'BIOMETRIC_WORKSTATION_REGISTRY_DIR=/run/sabalan-biometric-registry','BIOMETRIC_WORKSTATIONS_JSON={}',
          'SABALAN_DATABASE_TRANSPORT=native-postgres-v1',...(i ? ['ERP_API_WORKER_SHA256='+inventory.priorWorker,
            'ERP_API_BUILD_ID='+apiBuild,'ERP_API_IMAGE='+apiImage,'BACKEND_RUNTIME_ROLE=erp-api'] : [])]}};
  });
  const options = {context:{session,rows,reports,pin,assertOwnership:async () => true},readHost:async () => host,
    readerClosure:() => closureSha256,installationRollbackPin:() => rollbackReleaseSetSha256,
    installationHistory:() => ({installation:{requestSha256:sha(files.get(operationId+'-installation.json'))}}),
    pointerEvidence:({history}) => ({writer:operationId,requestSha256:history.installation.requestSha256,
      linkedTemporary:false,localSha256:h(16),remoteSha256:h(16),uploadSha256:null}),
    registry:{parseRegistryBase:JSON.parse},read:name => files.get(name),readInstallation:name => files.get(name),verifier,workerReference,
    readerCensus:() => structuredClone(census),requireNeverStartedReader(row) { assert.equal(row.State.Status,'created'); },
    preservedReaderMounts(){},checkCreatedIdentity(pair,expected) { assert.equal(expected,stagedFleetSha256); },
    readAcknowledgements:async () => null};
  return {options,files,census,host};
}

test('the original empty sealed registry and both archived roles survive a stopped return', async () => {
  for (const phase of ['MUTATION_STARTED','MIGRATIONS_APPLIED','RELEASE_STARTED']) {
    const {options,census} = fixture(phase);
    const cut = await readEnrolledReturn(options);
    assert.deepEqual(cut.stagedIds,census.map(row => row.Id));
    assert.equal(cut.definitionSha256,h(12));
    assert.equal(await cut.recheck(),true);
    census.length = 0;
    assert.equal(await cut.recheckArchive(),true);
    await assert.rejects(cut.recheck(),hold);
  }
});

function replacement() {
  const values = fixture('RELEASE_STARTED');
  const {options, census:[worker]} = values;
  const {context:{rows,session}} = options;
  worker.Image = worker.Config.Image = session.controlImage;
  worker.Id = h('returned-by-engine');
  worker.Config.Labels['com.docker.compose.image'] = worker.Image;
  worker.Config.Labels['io.sabalan.performance.source-commit'] = session.targetCommit;
  worker.Config.Env = worker.Config.Env.filter(line => !line.startsWith('APP_COMMIT='));
  worker.Config.Env.push('APP_COMMIT='+session.targetCommit, 'DEPLOYMENT_RELEASE_ID='+session.releaseId,
    'PERFORMANCE_RELEASE_COMMIT='+session.targetCommit,'PERFORMANCE_RELEASE_BACKEND_IMAGE='+session.controlImage);
  const ack = {step:'created', createdId:worker.Id, heartbeat:rows.at(-1).hash};
  options.readAcknowledgements = async ({identity,enrollment,workerReference}) => {
    assert.equal(identity.configHash,h('config0'));
    assert.equal(enrollment.enrolledId,'f'.repeat(64));
    assert.equal(workerReference,h(8));
    return ack;
  };
  return {...values,ack};
}

test('only the acknowledged replacement Worker may stand beside the archived API',async () => {
  const {options,census,ack} = replacement();
  const cut = await readEnrolledReturn(options);
  assert.deepEqual(cut.stagedIds,census.map(row => row.Id));
  assert.equal(cut.enrollment.enrolledId,'f'.repeat(64));
  census.length = 0;
  assert.equal(await cut.recheckArchive(),true);
  ack.step = 'removed';
  await assert.rejects(cut.recheckArchive(),hold);
  ack.step = 'created';
  await assert.rejects(cut.recheckArchive(),hold);
});

test('missing, partial, substituted or out-of-lease acknowledgement fails closed',async () => {
  for (const change of [({options})=>{options.readAcknowledgements=async()=>null;},
      ({ack})=>{ack.step='intent';}, ({ack})=>{ack.createdId=h(25);}, ({ack})=>{ack.heartbeat=h(26);},
      ({census})=>{census[1].Id=h(27);}, ({census})=>{census[0].State.Status='running';}]) {
    const data = replacement();
    change(data);
    await assert.rejects(readEnrolledReturn(data.options),hold);
  }
});

test('removing both readers does not excuse a changed generation, signature, owner or journal',async () => {
  for (const change of [
    ({host}) => { host.pointer.ino++; },
    ({host}) => { host.entries.pc03 = {}; },
    ({options}) => { options.context.rows.at(-1).hash = h('other'); },
    ({options}) => { options.context.assertOwnership = async () => true; },
    ({options}) => { options.workerReference = h('other'); },
    ({files}) => { files.get(h(13)+'-installation-staged.signed')[10] ^= 1; },
    ({files}) => { files.get(h(13)+'-installation-gate.signed')[10] ^= 1; },
    ({files}) => { files.get(h(9)+'-installation.signed')[10] ^= 1; },
  ]) {
    const data = fixture();
    const cut = await readEnrolledReturn(data.options);
    data.census.length = 0;
    change(data);
    await assert.rejects(cut.recheckArchive(),hold);
  }
});

test('refuse a once-started reader, duplicate API or altered registry bind',async () => {
  for (const change of [pair=>{pair[1].State.StartedAt='2026-12-29T15:00:00Z';},
      pair=>{pair[0].RestartCount=1;}, pair=>{pair.push(pair[1]);},
      pair=>{pair[1].Mounts[0].RW=true;}, pair=>{pair[0].Config.Env.push('DEPLOYMENT_LEASE_TOKEN=foreign');}]) {
    const data = fixture();
    change(data.census);
    await assert.rejects(readEnrolledReturn(data.options),hold);
  }
});
