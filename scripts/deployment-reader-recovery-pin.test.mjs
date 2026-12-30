import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {bindReaderRecovery,archivedReaderRecovery} from '../deploy/scripts/biometric-reader-recovery-pin.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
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
