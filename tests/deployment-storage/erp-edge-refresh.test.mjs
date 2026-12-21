import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nativeEdgeRelease} from '../../deploy/scripts/erp-edge-refresh.mjs';

const adoption={deploymentId:'deploy-adopt',commit:'a'.repeat(40),backendImage:'sha256:'+'1'.repeat(64),edgeImage:'sha256:'+'2'.repeat(64)};
const receipt={format:'sabalan-erp-edge-refresh/v1',adoptionId:'deploy-adopt',deploymentId:'deploy-refresh',
  originalCommit:adoption.commit,backendImage:adoption.backendImage,edgeImage:adoption.edgeImage,
  predecessorHead:'5'.repeat(64),mounted:'b'.repeat(40),treeSha256:'c'.repeat(64),checkpoint:'d'.repeat(64)};
const verify=overrides=>nativeEdgeRelease(adoption,'deploy-refresh',receipt.mounted,()=>({...receipt,...overrides}));
test('refresh accepts only the completed successor binding to the original adoption',()=>{
  assert.equal(verify({}).releaseId,'refresh');
  assert.equal(nativeEdgeRelease(adoption,'deploy-adopt',null).releaseId,'adopt');
  for(const field of ['deploymentId','adoptionId','originalCommit','mounted','edgeImage','backendImage','checkpoint'])
    assert.throws(()=>verify({[field]:'x'}));
});
