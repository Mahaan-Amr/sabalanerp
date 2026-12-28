import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {trackQaProvider} from '../../deploy/scripts/erp-edge-native-business.mjs';
import {ERP_ROUTING_FORMAT,browserRoutingIdentity} from '../../deploy/scripts/browser-release-routing.mjs';
import {readErpQaRehearsalAuthority,verifyErpNativeRehearsalEvidence} from '../../deploy/scripts/erp-edge-native-qualification.mjs';

test('a passed TAP run and staged preview cannot enroll an online candidate', () => {
  const legacy = {format:'sabalan-erp-native-edge-qualification/v1'};
  assert.throws(() => verifyErpNativeRehearsalEvidence(legacy, Buffer.from('# fail 0\n# skipped 0\n')),
    /ERP_EDGE_NATIVE_V2_REQUIRED/);
});

const hash = input => createHash('sha256').update(input).digest('hex');
const image = digit => 'sha256:'+digit.repeat(64);
const bytes = value => Buffer.from(JSON.stringify(value));

function rehearsal(rotating=false,versioned=false,serving='b'.repeat(40),candidate='e'.repeat(40)) {
  const blueBuild = 'erp_'+'b'.repeat(32);
  const greenBuild = 'erp_'+'e'.repeat(32);
  const artifact = {
    format:'sabalan-qualified-erp-artifacts/v1',commit:candidate,tree:'a'.repeat(40),sourceHash:'1'.repeat(64),
    operations:'2'.repeat(64),browserId:greenBuild,recoveryPostgres:image('a'),postgresRef:'postgres@'+image('e'),
    images:Object.fromEntries(['backend','frontend'].map((role,index)=>[role,{
      archiveGraph:{index:image('f'),platform:image('7'),config:image(index?'b':'c'),rootfsDiffIds:[image('d')],
        archiveSha256:'0'.repeat(64),archiveBytes:32768},
      browser:index?{id:greenBuild,nativeBuildId:greenBuild,manifestSha256:'3'.repeat(64)}:null,uncompressedBytes:50000,
    }])),
  };
  const decision = {
    format:'sabalan-erp-native-edge-qualification/v2',operation:'promote',repository:'/opt/sabalanerp',
    servingCommit:serving,backendCommit:serving,candidateCommit:artifact.commit,candidateTree:artifact.tree,
    candidateSourceHash:artifact.sourceHash,artifactManifestSha256:hash(bytes(artifact)),
    backendImage:image('6'),blueImage:image('8'),greenImage:image('b'),edgeImage:image('8'),postgresImage:image('a'),
    slotId:'frontend_green',
  };
  if (versioned) decision.api={image:image('c'),operationsTree:'a'.repeat(40),backendTree:'b'.repeat(40)};
  const service = rotating?'frontend-staging':'frontend-green';
  if (rotating) decision.slotId = 'frontend_staging_'+hash(greenBuild);
  const producer = (id,slotId,producerImage,manifestSha256) =>
    ({id,slotId,image:producerImage,manifestSha256,application:'erp',assets:[],actionIds:[],retiredAt:null,supportUntil:null});
  const blue = producer(blueBuild,'frontend_blue',decision.blueImage,'4'.repeat(64));
  const green = producer(greenBuild,decision.slotId,decision.greenImage,'5'.repeat(64));
  const retire = record => ({...record,retiredAt:'2026-12-14T11:00:00.000Z',supportUntil:'2026-12-15T11:00:00.000Z'});
  const publication = (generation,previousPublicationSha256,current,builds) => {
    const registry = {format:ERP_ROUTING_FORMAT,generation,current:{erp:current},legacy:{erp:blueBuild},builds,
      apiBindings:builds.map(build=>({buildId:build.id,browserManifestSha256:build.manifestSha256,
        ...(versioned && build.id===greenBuild
          ? {slotId:'backend_api_'+hash(build.id),image:image('c'),manifestSha256:hash(image('c')+':'+decision.candidateCommit)}
          : {slotId:'backend_single',image:decision.backendImage,manifestSha256:hash(decision.backendImage+':'+decision.backendCommit)})}))};
    const raw = JSON.stringify({format:'sabalan-browser-publication/v1',generation,previousPublicationSha256,
      registryIdentity:browserRoutingIdentity(registry),registry});
    return {raw,sha256:hash(raw)};
  };
  const older = rotating ? [retire(producer('erp_old_retained','frontend_green',image('a'),'7'.repeat(64)))] : [];
  const generation = rotating ? 2 : 1;
  const baseline = publication(generation,rotating?'8'.repeat(64):null,blueBuild,[...older,blue]);
  const promoted = publication(generation+1,baseline.sha256,greenBuild,[...older,retire(blue),green]);
  const rolledBack = publication(generation+2,promoted.sha256,blueBuild,[...older,blue,retire(green)]);
  const runtime = Object.fromEntries([
    ['backend',decision.backendImage,decision.backendCommit],['postgres',decision.postgresImage,null],['nginx',image('1'),null],
    ['edge',decision.edgeImage,decision.backendCommit],['blue',decision.blueImage,decision.servingCommit],
    ['green',decision.greenImage,decision.candidateCommit],
  ].map(([role,immutableImage,sourceCommit],index)=>[role,{id:String(index+1).repeat(64),image:immutableImage,
    sourceCommit,pid:1000+index,startedAt:'2026-12-14T10:00:00.000Z'}]));
  if (versioned) {
    runtime.api={...runtime.green,id:'b'.repeat(64),image:image('c')};
    runtime.backend.workerSha256='7'.repeat(64);
  }
  if (rotating) runtime['frontend-green'] = {...runtime.blue,id:'a'.repeat(64),image:image('a')};
  const plan = {format:'sabalan-qa-rehearsal-target/v2',domain:'erp.qa.test',qaRoot:'/srv/sabalanerp-qa',
    networkNamespace:'sabalanerp-qa',networkNamespaceIdentity:'net:[145]',backupHost:'qa-backup',productionBackupHost:'prod-backup',
    applicationCommit:decision.backendCommit,applicationTree:'7'.repeat(40),environmentSha256:'f'.repeat(64),
    machineId:'qa-machine',hostname:'qa',engineId:'qa-engine'};
  const database = {database:'sabalanerp_qa_road_legacy',systemIdentifier:'123456789012',
    syntheticActor:'erp_road_native_fixture_admin',syntheticCustomer:'erp_road_fixture_customer'};
  const runId = 'f79415d2-8eb9-40df-828c-e40af4bef714';
  const notes = 'erp-edge-qa:'+runId+':'+promoted.sha256;
  const contract = {notes,status:'DRAFT',id:'contract-a',customerId:database.syntheticCustomer,contractNumber:'100001',totalAmount:23071875};
  const provider = [{sequence:1,mobile:'09000000002',contractNumber:contract.contractNumber,providerMessageId:123456789,templateId:774074,
    remoteIp:'127.0.0.1',path:'/send/verify',workedAt:'2026-12-14T10:01:00.000Z'}];
  const attempt = {id:'first-attempt',sequence:1,status:'SENT',phone:'09000000002',providerMessageId:'123456789'};
  const notice = {id:'contract-a-notice',status:'SENT',attemptCount:1,attempts:[attempt]};
  const row = {notes,id:contract.id,number:contract.contractNumber,amount:String(contract.totalAmount),customerId:database.syntheticCustomer,
    database:database.database,systemIdentifier:database.systemIdentifier};
  const route = (buildId,resource,body,method='GET') =>
    ({method,resource,body,buildId,domain:plan.domain,status:200,remoteIp:'127.0.0.1',tlsVerifyResult:0,
      deploymentHeader:resource==='/login'?null:buildId});
  const api = (buildId,resource,data,method) => route(buildId,resource,{success:true,data},method);
  const realtime = buildId => ({buildId,upgrade:101,engineOpen:true,namespace:true,authorizedRead:200});
  const contractURL = '/api/sales/contracts/'+contract.id;
  const products = {source:'canonical',graph:{rows:[{productRowId:'row-1'}]}};
  const before = {...row,status:'DRAFT',notices:[]};
  const after = {...row,status:'CANCELLED',notices:[notice]};
  const run = {
    format:'sabalan-erp-native-rehearsal-evidence/v2',runId,repository:decision.repository,
    qa:{database,planSha256:hash(bytes(plan)),rawPlan:bytes(plan).toString()},
    ...(versioned ? {api:{...decision.api,workerSha256:'7'.repeat(64)}} : {}),
    preview:JSON.stringify({api:decision.api,format:'sabalan-erp-private-preview-observation/v1',servingCommit:decision.servingCommit,
      backendCommit:decision.backendCommit,candidateCommit:decision.candidateCommit,edgeImage:decision.edgeImage,
      manifestSha256:decision.artifactManifestSha256,publicationSha256:baseline.sha256,
      slot:{...runtime.green,service,slotId:decision.slotId,buildId:greenBuild,browserManifestSha256:green.manifestSha256},
      baseline:{backend:runtime.backend,postgres:runtime.postgres,nginx:runtime.nginx,frontend:runtime.blue}}),
    runtime:{before:runtime,promoted:runtime,rolledBack:runtime,completed:runtime},
    tls:{before:route(blueBuild,'/login','<body>?dpl='+blueBuild),promoted:route(greenBuild,'/login','<body>?dpl='+greenBuild),
      rolledBack:route(blueBuild,'/login','<body>?dpl='+blueBuild)},
    publications:{before:baseline,promoted,reconciled:promoted,rolledBack,completedSha256:rolledBack.sha256},
    invocations:[{operation:'promote',predecessor:baseline.sha256,result:'acknowledgement-lost'},
      {operation:'observe',predecessor:promoted.sha256,result:promoted.sha256},
      {operation:'rollback',predecessor:promoted.sha256,result:'acknowledgement-lost'},
      {operation:'observe-rollback',predecessor:promoted.sha256,result:rolledBack.sha256}],
    business:{green:{realtime:realtime(greenBuild),login:route(greenBuild,'/api/auth/login',{success:true,userId:database.syntheticActor},'POST'),
      write:{...api(greenBuild,'/api/sales/contracts',contract,'POST'),status:201},readback:api(greenBuild,contractURL,contract),
      graph:api(greenBuild,contractURL+'/product-graph',products),
      cancel:api(greenBuild,contractURL+'/cancel',{contractId:contract.id,status:'CANCELLED'},'POST'),
      before,after,provider},
    blue:{realtime:realtime(blueBuild),readback:api(blueBuild,contractURL,{...contract,status:'CANCELLED'}),
      graph:api(blueBuild,contractURL+'/product-graph',structuredClone(products)),
      notice:api(blueBuild,contractURL+'/cancellation-notice',{...notice,contractId:contract.id,
        attempts:[{...attempt,phoneNumber:attempt.phone}]}),after,provider,
      providerEnd:{status:'closed',receiptCount:1,stdoutDrained:true,exitCode:0},
      observedAt:'2026-12-14T10:01:05.000Z',completedAt:'2026-12-14T10:01:21.000Z'}},
  };
  return {decision,run,artifact};
}

function enroll({decision,run,artifact}) {
  const evidence = bytes(run);
  return verifyErpNativeRehearsalEvidence({...decision,evidenceSha256:hash(evidence)},evidence,bytes(artifact));
}

test('a completed native lifecycle only enrolls the reported immutable candidate', () => {
  const fixture = rehearsal();
  assert.equal(enroll(fixture).slotService,'frontend-green');
  const wrongCandidate = {...fixture,decision:{...fixture.decision,candidateCommit:'c'.repeat(40)}};
  assert.throws(() => enroll(wrongCandidate),/ERP_EDGE_QA_CANDIDATE_COMMIT_CHANGED/);
  const wrongImage = {...fixture,decision:{...fixture.decision,greenImage:image('2')}};
  assert.throws(() => enroll(wrongImage),/ERP_EDGE_QA_CANDIDATE_IMAGE_CHANGED/);
});

test('lost acknowledgement must reconcile the exact durable publication before rollback', () => {
  const fixture = rehearsal();
  fixture.run.publications.reconciled = fixture.run.publications.before;
  assert.throws(() => enroll(fixture),/ERP_EDGE_QA_LOST_ACK_REPLAY_CHANGED/);
});

const receipt = rehearsal().run.business.green.provider[0];
async function providerSession(timeout=1000,first=receipt) {
  const child = Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()});
  const session = trackQaProvider(child,timeout);
  child.stdout.write('123\n{"host":"127.0.0.1","port":9}\n');
  await session.ready();
  child.stdout.write(JSON.stringify(first)+'\n');
  return {child,session};
}

test('provider finish waits for the matching count, stdout EOF and successful close', async () => {
  const {child,session} = await providerSession();
  const result = session.finish();
  const {finish} = JSON.parse(child.stdin.read().toString());
  assert.match(finish,/^[a-f0-9-]{36}$/);
  child.stdout.end(JSON.stringify({closed:finish,receiptCount:1})+'\n');
  const pending = Symbol();
  assert.equal(await Promise.race([result,new Promise(resolve=>setImmediate(resolve,pending))]),pending);
  child.emit('close',0,null);
  assert.deepEqual(await result,{provider:[receipt],
    providerEnd:{status:'closed',receiptCount:1,stdoutDrained:true,exitCode:0}});
});

test('buffered duplicates, incorrect counts and trailing protocol data invalidate delivery', async () => {
  for (const output of [
    ack=>JSON.stringify({...receipt,sequence:2})+'\n'+ack,
    ack=>ack.replace('"receiptCount":1','"receiptCount":2'),
    ack=>ack.replace('"closed":"','"closed":"old-'),
    ack=>ack+'{"sequence":2}\n',
    ack=>ack+'partial',
    ack=>ack.trimEnd(),
    ack=>'not JSON\n'+ack,
  ]) {
    const {child,session} = await providerSession();
    assert.equal(session.snapshot().length,1);
    const result = session.finish();
    const {finish} = JSON.parse(child.stdin.read().toString());
    child.stdout.end(output(JSON.stringify({closed:finish,receiptCount:1})+'\n'));
    child.emit('close',0,null);
    await assert.rejects(result);
  }
});

test('early EOF and a failed observer exit cannot certify a receipt', async () => {
  const early = await providerSession();
  early.child.stdout.end();
  await new Promise(resolve=>early.child.stdout.once('end',resolve));
  await assert.rejects(early.session.finish(),/PROVIDER_EOF/);
  for (const [code,signal] of [[1,null],[null,'SIGTERM']]) {
    const {child,session} = await providerSession();
    const result = session.finish();
    const {finish} = JSON.parse(child.stdin.read().toString());
    child.stdout.end(JSON.stringify({closed:finish,receiptCount:1})+'\n');
    child.emit('close',code,signal);
    await assert.rejects(result,/PROVIDER_EXIT/);
  }
});

test('missing EOF or process close times out even with a valid final count', async () => {
  for (const missing of ['EOF','close']) {
    const {child,session} = await providerSession(25);
    const result = session.finish();
    const {finish} = JSON.parse(child.stdin.read().toString());
    child.stdout.write(JSON.stringify({closed:finish,receiptCount:1})+'\n');
    if (missing==='EOF') child.emit('close',0,null);
    else child.stdout.end();
    await assert.rejects(result,/PROVIDER_TIMEOUT/);
  }
});

test('a provider cannot send a malformed receipt as an apparent first delivery', async () => {
  const {session} = await providerSession(25,{sequence:1,unexpected:true});
  assert.throws(()=>session.snapshot(),/PROVIDER_RECEIPT_INVALID/);
});

test('Blue evidence requires a drained observer with one acknowledged receipt and clean exit', () => {
  for (const change of [null,{receiptCount:2},{exitCode:1},{stdoutDrained:false},{status:'open'}]) {
    const fixture = rehearsal();
    const blue = fixture.run.business.blue;
    blue.providerEnd = change && {...blue.providerEnd,...change};
    assert.throws(() => enroll(fixture),/ERP_EDGE_QA_PROVIDER_END_UNPROVEN/);
  }
});

test('a duplicated provider attempt or changed data after rollback refuses enrollment', () => {
  const duplicate = rehearsal();
  duplicate.run.business.blue.provider = [...duplicate.run.business.green.provider,{sequence:2}];
  assert.throws(() => enroll(duplicate),/ERP_EDGE_QA_ROLLBACK_PROVIDER_CHANGED/);
  const changed = rehearsal();
  changed.run.business.blue.after = {...changed.run.business.blue.after,systemIdentifier:'123456789099'};
  assert.throws(() => enroll(changed));
});

test('operator-supplied rehearsal-shaped objects never authorize the protected routing owner', () => {
  const args = {repository:'/opt/sabalanerp',envFile:'/srv/sabalanerp-qa/env',operation:'promote'};
  assert.throws(() => readErpQaRehearsalAuthority({...args,decision:rehearsal().decision},args),
    /ERP_EDGE_QA_REHEARSAL_AUTHORITY_REQUIRED/);
});

test('another run cannot reuse a Green contract and its matching rollback rows', () => {
  const fixture = rehearsal();
  fixture.run.runId = '713f7e14-3601-4f13-9036-710de17ae171';
  assert.throws(() => enroll(fixture),/ERP_EDGE_QA_WRITE_NOT_BOUND_TO_PROMOTION/);
});

test('the write and both API reads must identify the customer preserved in PostgreSQL', () => {
  for (const [phase,operation] of [['green','write'],['green','readback'],['blue','readback']]) {
    const fixture = rehearsal();
    const response = fixture.run.business[phase][operation].body;
    response.data = {...response.data,customerId:'another-customer'};
    assert.throws(() => enroll(fixture),/ERP_EDGE_QA_CONTRACT_CUSTOMER_CHANGED/);
  }
});

test('Blue must serve the committed cancellation even when the database rows survived', () => {
  const fixture = rehearsal();
  fixture.run.business.blue.readback.body.data.status = 'DRAFT';
  assert.throws(() => enroll(fixture),/ERP_EDGE_QA_ROLLBACK_STALE_CONTRACT/);
});

test('a provider receipt from before this worker started cannot prove this delivery', () => {
  const fixture = rehearsal(true,true);
  fixture.run.business.green.provider[0].workedAt='2026-12-14T09:59:59.999Z';
  assert.throws(() => enroll(fixture),/ERP_EDGE_QA_PROVIDER_TIME_CHANGED/);
});

test('the loopback receipt must match the synthetic mobile sent by the cancellation worker', () => {
  const fixture = rehearsal();
  fixture.run.business.green.provider[0].mobile = '989000000002';
  assert.throws(() => enroll(fixture),/ERP_EDGE_QA_PROVIDER_MOBILE_CHANGED/);
});

test('identical empty product graphs do not establish preservation of the write', () => {
  const fixture = rehearsal();
  for (const phase of Object.values(fixture.run.business)) phase.graph.body.data.graph.rows = [];
  assert.throws(() => enroll(fixture),/ERP_EDGE_QA_PRODUCT_ROWS_REQUIRED/);
});

test('Blue must show the same completed worker attempt as PostgreSQL', () => {
  const fixture = rehearsal();
  fixture.run.business.blue.notice.body.data.attempts[0].status = 'SENDING';
  assert.throws(() => enroll(fixture),/ERP_EDGE_QA_ROLLBACK_STALE_ATTEMPT/);
});

test('the original backend must survive through the final rollback readback', () => {
  const fixture = rehearsal();
  const completed = structuredClone(fixture.run.runtime.rolledBack);
  completed.backend.pid += 1;
  fixture.run.runtime.completed = completed;
  assert.throws(() => enroll(fixture),/ERP_EDGE_QA_READBACK_REPLACED_RUNTIME/);
});

test('rollback login assets identify only the exact Blue build', () => {
  const fixture = rehearsal();
  const {rolledBack,promoted} = fixture.run.tls;
  const asset = id => '<script src="/_next/static/main.js?dpl='+id+'"></script>';
  rolledBack.body = asset(rolledBack.buildId);
  assert.equal(enroll(fixture).slotService,'frontend-green');
  for (const body of [asset(rolledBack.buildId+'0'),asset(rolledBack.buildId)+asset(promoted.buildId)]) {
    rolledBack.body = body;
    assert.throws(() => enroll(fixture),/ERP_EDGE_QA_TLS_BROWSER_CHANGED/);
  }
});

test('a rollback must restore the exact Blue producer', () => {
  const fixture = rehearsal();
  const head = JSON.parse(fixture.run.publications.rolledBack.raw);
  head.registry.builds[0].manifestSha256 = '9'.repeat(64);
  head.registry.apiBindings[0].browserManifestSha256 = '9'.repeat(64);
  head.registryIdentity = browserRoutingIdentity(head.registry);
  const raw = JSON.stringify(head);
  fixture.run.publications.rolledBack = {raw,sha256:hash(raw)};
  fixture.run.publications.completedSha256 = hash(raw);
  fixture.run.invocations.at(-1).result = hash(raw);
  assert.throws(() => enroll(fixture),/ERP_EDGE_QA_ROLLBACK_PRODUCER_CHANGED/);
});

test('the reconciled rollback head must still be durable after Blue reads and the worker poll', () => {
  for (const versioned of [false,true]) {
    const fixture = rehearsal(true,versioned);
    const heads = fixture.run.publications;
    for (const stale of [undefined,heads.before.sha256,heads.promoted.sha256]) {
      heads.completedSha256 = stale;
      assert.throws(() => enroll(fixture),/ERP_EDGE_QA_ROLLBACK_HEAD_CHANGED/);
    }
  }
});

test('a lost rollback result needs a fresh protected observation of the exact Blue head', () => {
  const fixture = rehearsal();
  fixture.run.invocations = fixture.run.invocations.slice(0,3);
  assert.throws(() => enroll(fixture),/ERP_EDGE_QA_PROTECTED_INVOCATIONS_UNPROVEN/);
});

test('the qualified physical carrier must be the one rehearsed',()=>{
  const fixture = rehearsal();
  fixture.decision.slotService = 'frontend-staging';
  assert.throws(()=>enroll(fixture),/SLOT_CHANGED/);
});

test('the third carrier needs runtime proof of the older retained producer through return',()=>{
  const fixture = rehearsal(true);
  assert.equal(enroll(fixture).slotService,'frontend-staging');
  delete fixture.run.runtime.before['frontend-green'];
  assert.throws(()=>enroll(fixture),/RETAINED/);
});

test('the first 558 API rehearsal requires an independent UI witness',()=>{
  const fixture = rehearsal(true,true,'c7cc8358d2a742f1d1623508d14060eabdbc0585','0607764cfee13baed3ee7638acd966e5e711daaf');
  assert.throws(()=>enroll(fixture),/ERP_EDGE_QA_UI_LINK_REQUIRED/);
});

test('a shared backend rehearsal cannot certify a versioned API',()=>{
  const fixture = rehearsal(true);
  fixture.decision.api = {image:image('c'),backendTree:'a'.repeat(40),operationsTree:'b'.repeat(40)};
  assert.throws(()=>enroll(fixture),/API/);
});

test('paired API evidence must track the original worker claim even inside the same backend', () => {
  const mismatched = rehearsal(true,true);
  mismatched.run.api.workerSha256 = '8'.repeat(64);
  assert.throws(() => enroll(mismatched),/ERP_EDGE_QA_WORKER_CHANGED/);
  for (const phase of ['before','promoted','rolledBack','completed']) {
    const fixture = rehearsal(true,true);
    const snapshot = structuredClone(fixture.run.runtime[phase]);
    snapshot.backend.workerSha256 = '9'.repeat(64);
    fixture.run.runtime[phase] = snapshot;
    assert.throws(() => enroll(fixture),/ERP_EDGE_QA_WORKER_CHANGED/);
  }
});

test('the rehearsed API stays paired through rollback with one unchanged worker',()=>{
  const fixture = rehearsal(true,true);
  assert.equal(enroll(fixture).api.image,image('c'));
  const changed=structuredClone(fixture.run.runtime.before);
  changed.api.id=changed.backend.id;
  fixture.run.runtime.completed=changed;
  assert.throws(()=>enroll(fixture),/READBACK_REPLACED_RUNTIME/);
});

test('enrollment requires socket and authorized read evidence for each serving build through rollback', () => {
  for (const versioned of [false,true]) {
    const fixture = rehearsal(true,versioned);
    for (const phase of ['green','blue']) {
      const other = phase==='green'?'blue':'green';
      const proof = fixture.run.business[phase].realtime;
      for (const invalid of [undefined,fixture.run.business[other].realtime,
        {...proof,upgrade:200},{...proof,engineOpen:false},{...proof,namespace:false},{...proof,authorizedRead:403}]) {
        const changed = structuredClone(fixture);
        changed.run.business[phase].realtime = invalid;
        assert.throws(() => enroll(changed),/ERP_EDGE_QA_REALTIME_UNPROVEN/);
      }
    }
  }
});
