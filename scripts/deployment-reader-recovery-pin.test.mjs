import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {bindReaderRecovery,archivedReaderRecovery,nativeReaderBytes,verifyApiReturn} from '../deploy/scripts/biometric-reader-recovery-pin.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');

test('native receipt preserves Python key order, ASCII escaping and final LF',()=>{
  assert.equal(nativeReaderBytes({b:2,a:{z:'ب',a:1}}),'{"a":{"a":1,"z":"\\u0628"},"b":2}\n');
  assert.throws(()=>nativeReaderBytes({pid:1.1}));
});

test('API-only recovery ties the new active owner to the exact archived terminal and unchanged Worker',()=>{
  const worker=hash('worker');
  const oldId='1'.repeat(48), newId='2'.repeat(48);
  const terminal={buildId:'build',clusterIdentifier:'123',commandSha256:hash('start'),commit:'a'.repeat(40),
    connection:{port:5432},databaseQuiet:true,edgeAddress:'127.0.0.1',format:'sabalan-runtime-native/v1',
    initialDatabase:{name:'sabalanerp',oid:42},instanceId:oldId,namespace:'sabalan-rt-'+oldId,
    nativeReaped:true,nativeStatus:0,phase:'QUIESCENT',role:'erp-api',workerSha256:worker};
  const pin=hash(JSON.stringify(terminal));
  const {databaseQuiet,nativeStatus,nativeReaped,...fields}=terminal;
  const active={...fields,instanceId:newId,namespace:'sabalan-rt-'+newId,phase:'ACTIVE',
    previousSha256:hash(JSON.stringify(terminal)+'\n')};
  verifyApiReturn(terminal,pin,active,worker);
  for(const change of [{previousSha256:pin},{workerSha256:hash('other')},{instanceId:oldId,namespace:terminal.namespace},
    {edgeAddress:'127.0.0.2'},{buildId:'other'},{phase:'QUIESCENT'},{initialDatabase:{name:'sabalanerp',oid:43}}])
    assert.throws(()=>verifyApiReturn(terminal,pin,{...active,...change},worker));
  assert.throws(()=>verifyApiReturn(terminal,hash('other terminal'),active,worker));
  assert.throws(()=>verifyApiReturn(terminal,pin,active,hash('other worker')));
});
const template = {format:'sabalan-biometric-reader-recovery/v1',deploymentId:'deploy-live',
  releaseId:'live',targetCommit:'a'.repeat(40),maintenanceSha256:hash('m'),rollbackReleaseSetSha256:hash('set'),
  executorSha256:hash('executor'),readbackSha256:hash('read'),restoreSha256:hash('restore'),
  rollbackInventory:hash('inventory'),inventorySha256:null,workerDefinitionSha256:null};
const id = hash('operation'), inventory = hash('live'), definition = hash('definition');
const evidence = bindReaderRecovery(template,inventory,definition);

test('only two dynamic fields, no override of pre-measured custody',()=>{
  assert.deepEqual(evidence,{...template,inventorySha256:inventory,workerDefinitionSha256:definition});
  assert.ok(Object.isFrozen(evidence));
  for (const change of [{restoreSha256:template.readbackSha256},{inventorySha256:inventory},
    {workerDefinitionSha256:definition},{executorSha256:undefined}])
    assert.throws(()=>bindReaderRecovery({...template,...change},inventory,definition));
});

test('historical identity needs one authenticated check matching custody and request bytes',()=>{
  const {deploymentId,releaseId,targetCommit,maintenanceSha256,rollbackReleaseSetSha256} = template;
  const binding = {deploymentId,releaseId,targetCommit,maintenanceSha256,rollbackReleaseSetSha256,
    approvalSha256:hash('approval'),phase:'TRAFFIC_BLOCKED',command:'installation-drain-check'};
  const key = id+'-installation-gate.json';
  const kind = 'installation-gate';
  const raw = Buffer.from(JSON.stringify({format:'sabalan-biometric-review/v1',kind,operationId:id,...binding})+'\n');
  const proof = {binding,format:'sabalan-biometric-installation-gate/v1',operationId:id,target:'production',
    independentAdmission:binding.approvalSha256,inventorySha256:inventory,unknownCount:0,
    readerRecovery:evidence,recoveryReadySha256:hash(JSON.stringify(evidence))};
  const decision = {format:'sabalan-biometric-independent/v1',approved:true,kind,requestSha256:hash(raw),proof};
  const read = name=>name === key ? raw : '{}';
  const load = (change={},names=[key],pin=template)=>archivedReaderRecovery(pin,names,read,
    {verify:()=>({...decision,...change}),current(){}});
  assert.deepEqual(load(),evidence);
  for (const args of [[{},[]],[{},[key,key]],[{approved:false}],[{requestSha256:hash('other')}],
    [{proof:{...proof,drainIntentSha256:hash('intent')}}],[{},[key],{...template,restoreSha256:hash('other')} ]])
    assert.throws(()=>load(...args));
});
