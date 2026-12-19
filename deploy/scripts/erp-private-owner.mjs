import assert from 'node:assert/strict';
import {checkpointCanonicalBytes,checkpointSha} from './online-checkpoint-finalization.mjs';
import {createPrivateLeaseHost} from './erp-private-lease.mjs';
import {runNativePrivateExpansion} from './erp-private-transport.mjs';
import {validateGrants} from './erp-private-controller.mjs';

// Never adopt, reconnect, or replay a failed attempt on the holder's session.
const consumed=new WeakSet();

// Accept only the in-process result from this attempt, never caller-supplied
// evidence or a saved report from a previous session.
function reconcile({owner,grants,servingCommit,custody,business,apiLedgerSha256},evidence) {
  const {blue,jobs,green,greenJobs,returnJobs}=grants;
  const {expansion,rollback,terminal,handoffs}=evidence;
  const {closures,readback}=terminal;
  const changed='ERP_PRIVATE_TERMINAL_CHANGED';
  const digest=/^[a-f0-9]{64}$/;
  assert.equal(evidence.productionAdmission,false);
  if (apiLedgerSha256!==undefined) {
    assert.match(apiLedgerSha256,digest);
    assert.deepEqual(expansion,{stage:'api',ledgerSha256:apiLedgerSha256,applied:false,productionAdmission:false},changed);
  } else {
    assert.equal(expansion.productionAdmission,false);
    assert.match(expansion.migration,/^\d{14}_[a-z0-9_]+$/);
    assert.equal(typeof expansion.applied,'boolean');
    assert.match(expansion.sqlSha256,digest);
  }
  for (const hash of [rollback.rowSha256,rollback.receiptSha256,
    readback.dataSha256,readback.fileSha256]) assert.match(hash,digest);
  assert.deepEqual(rollback,{code:servingCommit,database:'retain-current',files:'retain-current',
    rowSha256:rollback.rowSha256,receiptSha256:rollback.receiptSha256,productionAdmission:false},changed);
  assert.deepEqual(terminal.selector,{version:3,runtimeId:blue.scope.runtimeId},changed);
  assert.deepEqual(terminal.database,{name:owner.databaseName,oid:owner.databaseOid,
    systemIdentifier:owner.systemIdentifier},changed);
  assert.equal(readback.commit,servingCommit,changed);
  assert.equal(readback.effects,1,changed);
  for (const id of [readback.id,readback.jobId]) assert.match(id,/^[a-z0-9_-]{1,128}$/);
  assert.equal(custody.size,5,changed);
  assert.equal(business.providerCustody.size,0,changed);
  assert.equal(Object.keys(closures).length,5,changed);
  for (const {scope:{runtimeId}} of [blue,jobs,green,greenJobs,returnJobs]) {
    assert.ok(custody.has(runtimeId),changed);
    assert.match(closures[runtimeId],digest);
  }
  assert.equal(new Set(Object.values(closures)).size,5,changed);
  assert.equal(terminal.workerSha256,closures[returnJobs.scope.runtimeId],changed);
  assert.deepEqual(handoffs,[
    {runtimeId:greenJobs.scope.runtimeId,predecessor:closures[jobs.scope.runtimeId]},
    {runtimeId:returnJobs.scope.runtimeId,predecessor:closures[greenJobs.scope.runtimeId]},
  ],changed);
}

export async function runPrivateQualificationOwner({grantsSha256,session,advisory,ownership,readCheckpoint,probe,
  custody,business,repository,owner:original,postgres,servingCommit,candidateCommit,reviewFile,reviewSha256,
  apiLedgerSha256,grants,containers,network,coordination,selectorDirectory}) {
  const {providerCustody,...scenario}=business;
  const input=structuredClone({repository,owner:original,postgres,servingCommit,candidateCommit,reviewFile,reviewSha256,
    apiLedgerSha256,grants,containers,network,coordination,selectorDirectory,business:scenario});
  input.custody=custody;
  input.business.providerCustody=providerCustody;
  assert.equal(checkpointSha(checkpointCanonicalBytes(input.grants)),grantsSha256,'ERP_PRIVATE_GRANTS_CHANGED');
  assert.ok(ownership instanceof AbortSignal && typeof readCheckpoint==='function' && typeof probe==='function',
    'ERP_PRIVATE_AUTHORITY_REQUIRED');
  const {owner}=input;
  validateGrants(input.grants,owner,servingCommit,candidateCommit);
  const {deploymentId,releaseId,systemIdentifier,checkpointSha256}=owner;
  const pins={servingCommit,candidateCommit,reviewSha256,deploymentId,releaseId,systemIdentifier,checkpointSha256};
  assert.ok(!consumed.has(session),'ERP_PRIVATE_SESSION_CONSUMED');
  consumed.add(session);
  const lease=createPrivateLeaseHost({...input,session,advisory,ownership,readCheckpoint});
  await lease.revalidate({...pins,phase:'ONLINE_EXPANDING'});
  ownership.throwIfAborted();
  const evidence=await runNativePrivateExpansion({...input,ownership,host:{...lease,probe}});
  await lease.revalidate({...pins,phase:'ONLINE_ROLLBACK_PUBLISHING'});
  ownership.throwIfAborted();
  reconcile(input,evidence);
  return {status:'HELD',reason:'ERP_PRIVATE_ROLLBACK_RECONCILED',productionAdmission:false,evidence};
}
