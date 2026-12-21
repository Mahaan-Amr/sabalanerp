import assert from 'node:assert/strict';
import {readPinnedContent} from './prebuilt-release-plan.mjs';

const root='/opt/sabalanerp/.deploy-state/erp-blue-green';
const readReceipt=id=>JSON.parse(readPinnedContent(root+'/refresh-'+id+'.json',undefined,
  {privatePlan:true,maximum:4096}));

// The original adoption remains immutable. A successor checkpoint is usable only
// with the same application and the reviewed mount. The routing owner separately
// verifies terminal SQL state, latest deployment, advisory holder and both archives.
export function nativeEdgeRelease(adoption,deploymentId,mounted,read=readReceipt) {
  assert.match(deploymentId,/^deploy-[A-Za-z0-9_-]{1,43}$/);
  const binding={deploymentId,releaseId:deploymentId.slice(7),targetCommit:adoption.commit};
  if (deploymentId===adoption.deploymentId) return binding;
  const receipt=read(deploymentId);
  assert.match(mounted,/^[a-f0-9]{40}$/);
  for (const key of ['predecessorHead','treeSha256','checkpoint']) assert.match(receipt[key],/^[a-f0-9]{64}$/);
  assert.deepEqual(receipt,{format:'sabalan-erp-edge-refresh/v1',adoptionId:adoption.deploymentId,
    deploymentId,originalCommit:adoption.commit,backendImage:adoption.backendImage,edgeImage:adoption.edgeImage,
    predecessorHead:receipt.predecessorHead,mounted,treeSha256:receipt.treeSha256,checkpoint:receipt.checkpoint});
  return {...binding,checkpoint:receipt.checkpoint,treeSha256:receipt.treeSha256};
}

export async function verifyRefreshQualification(plan,adoption) {
  const {verifyErpNativeQualification}=await import('./erp-edge-native-qualification.mjs');
  const decision=verifyErpNativeQualification({file:root+'/qualifications/'+plan.operations+'.json',
    sha256:plan.qualification,repository:'/opt/sabalanerp',operation:'promote'});
  assert.equal(decision.candidateCommit,plan.operations);
  assert.equal(decision.artifactManifestSha256,plan.manifest);
  assert.equal(decision.backendCommit,adoption.commit);
  for (const key of ['backendImage','edgeImage']) assert.equal(decision[key],adoption[key]);
  const {BrowserRoutingStore}=await import('./browser-routing-store.mjs');
  const head=await new BrowserRoutingStore({directory:root+'/publications'}).readPublication();
  assert.equal(head.publicationSha256,plan.head);
  assert.equal(head.registry.builds.find(b=>b.id===head.registry.current.erp).image,decision.blueImage);
}
