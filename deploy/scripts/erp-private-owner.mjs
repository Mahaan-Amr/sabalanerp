import assert from 'node:assert/strict';
import {checkpointCanonicalBytes,checkpointSha} from './online-checkpoint-finalization.mjs';
import {createPrivateLeaseHost} from './erp-private-lease.mjs';
import {runNativePrivateExpansion} from './erp-private-transport.mjs';
import {validateGrants} from './erp-private-controller.mjs';

// Never adopt, reconnect, or replay a failed attempt on the holder's session.
const consumed=new WeakSet();

export async function runPrivateQualificationOwner({grantsSha256,session,advisory,ownership,readCheckpoint,probe,
  custody,business,repository,owner:original,postgres,servingCommit,candidateCommit,reviewFile,reviewSha256,
  grants,containers,network,coordination,selectorDirectory}) {
  const {providerCustody,...scenario}=business;
  const input=structuredClone({repository,owner:original,postgres,servingCommit,candidateCommit,reviewFile,reviewSha256,
    grants,containers,network,coordination,selectorDirectory,business:scenario});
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
  const evidence=await runNativePrivateExpansion({...input,host:{...lease,probe}});
  await lease.revalidate({...pins,phase:'ONLINE_ROLLBACK_PUBLISHING'});
  ownership.throwIfAborted();
  return {status:'HELD',reason:'ERP_PRIVATE_TERMINAL_RECONCILIATION_REQUIRED',productionAdmission:false,evidence};
}
