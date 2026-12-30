import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {createHash} from 'node:crypto';

const sha = data => createHash('sha256').update(data).digest('hex');
const hash = data => sha(JSON.stringify(data));
const image = 'sha256:'+sha('previous');
const api = 'backend-api-'+sha('build').slice(0,48);
const reports = '/opt/sabalanerp/reports/deploy';
const failure = /^Error: ERP_WORKER_PREVIEW_UNPROVEN$/;
const hooks = registerHooks({resolve(name,context,next) {
  if (!context.parentURL?.endsWith('?fixture')) return next(name,context);
  const names = new Map([
    ['node:child_process',['execFileSync']],
    ['./erp-worker-independent-observation.mjs',['measureIndependentWorkerDefinition']],
    ['./erp-worker-definition.mjs',['buildWorkerRecoveryDefinition','readPreviousWorkerIdentity']],
    ['./erp-worker-previous-release.mjs',['observeWorkerInputs','renderPreviousWorker']],
    ['./erp-api-carrier.mjs',['erpWorkerSha256','blockedApiHealth','closedPredecessor']],
    ['./prebuilt-release-plan.mjs',['readPinnedContent']],
    ['./maintenance-image-selection.mjs',['assertLock']],
  ]).get(name);
  if (!names) return next(name,context);
  const code = names.map(k=>'export const '+k+'=(...a)=>globalThis.previewMocks.'+k+'(...a);').join('\n');
  return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(code)};
}});
const {previewWorkerRecovery:preview} = await import('./erp-worker-recovery-preview.mjs?fixture');
hooks.deregister();

function fixture(t, blocked=false) {
  const identity = {deploymentId:'deploy-live',releaseId:'live',targetCommit:'a'.repeat(40)};
  const maintenanceImages = {planSha256:sha('plan')};
  const session = {...identity,phase:'TRAFFIC_BLOCKED',bootstrap:false,previousApplicationTopology:'erp-only',
    targetApplicationTopology:'erp-only',maintenanceImages,rollbackReleaseSet:{backend:image,nginx:'sha256:'+sha('nginx')}};
  const rows = [];
  function append(event,details) {
    const row = {sequence:rows.length+1,at:new Date().toISOString(),deploymentId:identity.deploymentId,
      phase:session.phase,event,previousHash:rows.at(-1)?.hash??null,details};
    rows.push({...row,hash:hash(row)});
  }
  append('deployment-prepared',{maintenanceImages});
  append('lease-heartbeat',{leaseExpiresAt:new Date(Date.now()+120000).toISOString()});
  const carriers = ['backend',api].map(service=>({service,id:sha(service),image:service==='backend'?image:'sha256:'+sha(api)}));
  if (blocked) carriers[1].health='maintenance-closed';
  const inventory = {...identity,format:'sabalan-biometric-reader-inventory/v1',priorWorker:sha('active'),
    previousBackend:image,heartbeat:rows.at(-1).hash,maintenanceSha256:maintenanceImages.planSha256,carriers};
  append('biometric-reader-inventory',{inventory,inventorySha256:hash(inventory)});
  append('lease-heartbeat',{leaseExpiresAt:new Date(Date.now()+120000).toISOString()});
  const readers = carriers.map(({id,service,image})=>({Id:id,Image:image,Name:'/sabalanerp-'+service+'-1',
    Config:{Env:['BIOMETRIC_WORKSTATIONS_JSON={}'],Labels:{'com.docker.compose.project':'sabalanerp',
      'com.docker.compose.oneoff':'False','com.docker.compose.service':service}},HostConfig:{Privileged:false},
    State:{Status:'running',Running:true,Health:{Status:'healthy'},Paused:false,Restarting:false,Dead:false,OOMKilled:false,Error:''}}));
  if (blocked) readers[1].State.Health.Status='unhealthy';
  const settings = {reports,composeBase:()=>'{}',assertRegistryDisabled(){},check(){}};
  const pin = {socketGid:222,socketDirectory:'/run/sabalan-postgres'};
  const source = {session,inventory,rows,pin,settings,reports,guard:async()=>true};
  const secret = Buffer.from('private-environment');
  const bytes = Buffer.from('private-definition');
  const configHash = sha('config');
  const inputs = {sourceCommit:'a'.repeat(40),releaseId:'prior',expectedComposeLabels:{'com.docker.compose.config-hash':configHash},
    environmentBindProof:{expectedSha256:sha(secret)}};
  let calls = 0;
  const mocks = globalThis.previewMocks = {
    assertLock(){}, erpWorkerSha256:()=>inventory.priorWorker,
    execFileSync(program,[host,action,...args]) {
      assert.equal(program,'/usr/bin/docker');
      assert.equal(host,'--host=unix:///var/run/docker.sock');
      if (action === 'ps') return Buffer.from(carriers.map(x=>x.id).join('\n'));
      if (action === 'image') return Buffer.from(JSON.stringify([{Id:image}]));
      assert.equal(action,'inspect');
      return Buffer.from(JSON.stringify(readers));
    },
    observeWorkerInputs:()=>({inputs,recheck(){}}),
    renderPreviousWorker:()=>({configHash,originalOverrides:{},canonicalService:{}}),
    readPinnedContent:()=>secret,
    measureIndependentWorkerDefinition(observation,installation) {
      calls++;
      assert.equal(installation.inventorySha256, hash(inventory));
      assert.equal(observation.apiRows[0].Id, carriers[1].id);
      assert.equal(observation.environmentBytes.toString(),'private-environment');
      observation.environmentBytes.fill(0);
      return {workerDefinitionSha256:sha(bytes)};
    },
    buildWorkerRecoveryDefinition:()=>({bytes,definitionSha256:sha(bytes)}),
    readPreviousWorkerIdentity:()=>({containerId:carriers[0].id,backendImage:image,configHash,
      releaseId:inputs.releaseId,sourceCommit:inputs.sourceCommit,environmentBindSha256:inputs.environmentBindProof.expectedSha256}),
  };
  t.after(()=>delete globalThis.previewMocks);
  return {mocks,readers,source,secret,bytes,calls:()=>calls};
}

test('the blocked API needs both the exact predecessor and a fresh closure probe on every census',async t=>{
  const {mocks,source,calls} = fixture(t,true);
  mocks.closedPredecessor = () => false;
  mocks.blockedApiHealth = () => 'maintenance-closed';
  await assert.rejects(preview(source),failure);
  assert.equal(calls(),0);
  mocks.closedPredecessor = c => c.id === source.inventory.carriers[1].id;
  let probes = 0;
  mocks.blockedApiHealth = (row,op) => {
    assert.equal(op,source.session.deploymentId);
    assert.equal(row.State.Health.Status,'unhealthy');
    probes++;
    return 'maintenance-closed';
  };
  await preview(source);
  assert.equal(probes,2);
  assert.equal(calls(),1);
});

test('the private preview returns only the digest and clears disposable inputs',async t=>{
  const {source,secret,bytes,calls} = fixture(t);
  const expected = sha(bytes);
  const result = await preview(source);
  assert.deepEqual(result,{workerDefinitionSha256:expected});
  assert.ok(Object.isFrozen(result) && calls() === 1 && secret.every(x=>!x) && bytes.every(x=>!x));
});

test('wrong phase, missing lease, altered inventory or unapproved fleet cannot reach measurement',async t=>{
  for (const change of [x=>x.source.session.phase='MUTATION_STARTED',x=>x.source.guard=async()=>false,
    x=>x.source.inventory.heartbeat=sha('other'), x=>x.readers[0].State.Paused=true,
    x=>x.readers[1].Id=sha('foreign'),x=>x.mocks.erpWorkerSha256=()=>sha('foreign')]) {
    const x = fixture(t);
    change(x);
    await assert.rejects(preview(x.source), failure);
    assert.equal(x.calls(),0);
  }
});

test('an uncertain measurement or changed predecessor discloses no inputs',async t=>{
  for (const change of [x=>x.mocks.measureIndependentWorkerDefinition=()=>{throw new Error('private-environment');},
    x=>x.mocks.readPreviousWorkerIdentity=()=>{throw new Error('private-definition');},
    x=>x.mocks.measureIndependentWorkerDefinition=()=>({workerDefinitionSha256:sha('different')}),
    x=>x.source.guard=async()=>x.calls()===0]) {
    const x = fixture(t);
    change(x);
    await assert.rejects(preview(x.source),failure);
    assert.ok(x.secret.every(v=>!v));
  }
});
