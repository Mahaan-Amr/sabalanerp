import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nativeEdgeRelease,firstPairedRefresh} from '../../deploy/scripts/erp-edge-refresh.mjs';

const adoption={deploymentId:'deploy-adopt',commit:'a'.repeat(40),backendImage:'sha256:'+'1'.repeat(64),edgeImage:'sha256:'+'2'.repeat(64)};
const receipt={format:'sabalan-erp-edge-refresh/v1',adoptionId:'deploy-adopt',deploymentId:'deploy-refresh',
  originalCommit:adoption.commit,backendImage:adoption.backendImage,edgeImage:adoption.edgeImage,
  predecessorHead:'5'.repeat(64),mounted:'b'.repeat(40),treeSha256:'c'.repeat(64),checkpoint:'d'.repeat(64)};
const verify=overrides=>nativeEdgeRelease(adoption,'deploy-refresh',receipt.mounted,()=>({...receipt,...overrides}));
test('only the original single-owner publication may prepare the first paired Green',()=>{
  const original={...adoption,publicationSha256:'head',blueImage:'blue'};
  const head={generation:1,publicationSha256:'head',registry:{
    builds:[{id:'original',slotId:'frontend_blue',image:'blue'}],
    current:{erp:'original'},legacy:{erp:'original'},
    apiBindings:[{buildId:'original',slotId:'backend_single',image:adoption.backendImage}],
  }};
  const decision={servingCommit:adoption.commit,api:{image:'candidate'},slotService:'frontend-green'};
  assert.ok(firstPairedRefresh(original,head,decision));
  assert.equal(firstPairedRefresh(original,{...head,generation:2},decision),false);
  assert.throws(()=>firstPairedRefresh(original,{...head,publicationSha256:'changed'},decision));
  assert.throws(()=>firstPairedRefresh(original,head,{...decision,api:undefined}));
  head.registry.apiBindings[0].slotId='other';
  assert.throws(()=>firstPairedRefresh(original,head,decision));
});
test('refresh accepts only the completed successor binding to the original adoption',()=>{
  assert.equal(verify({}).releaseId,'refresh');
  assert.equal(nativeEdgeRelease(adoption,'deploy-adopt',null).releaseId,'adopt');
  for(const field of ['deploymentId','adoptionId','originalCommit','mounted','edgeImage','backendImage','checkpoint'])
    assert.throws(()=>verify({[field]:'x'}));
});
