import assert from 'node:assert/strict';
import {readPinnedContent} from './prebuilt-release-plan.mjs';
import {erpFrontendRotationPlan} from './erp-frontend-slots.mjs';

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

// A freshly adopted, unpublished Green must not already be running. Never
// interpret the disappearance of a retained carrier as a fresh adoption.
export function firstPairedRefresh(adoption,head,decision) {
  if (head.generation!==1) return false;
  const {builds,apiBindings,current,legacy}=head.registry;
  assert.equal(head.publicationSha256,adoption.publicationSha256);
  assert.equal(builds.length,1);
  assert.equal(apiBindings.length,1);
  const [blue]=builds, [binding]=apiBindings;
  assert.equal(blue.slotId,'frontend_blue');
  assert.equal(blue.id,current.erp);
  assert.equal(blue.id,legacy.erp);
  assert.equal(blue.image,adoption.blueImage);
  assert.equal(binding.buildId,blue.id);
  assert.equal(binding.slotId,'backend_single');
  assert.equal(binding.image,adoption.backendImage);
  assert.equal(decision.servingCommit,adoption.commit);
  assert.ok(decision.api && decision.slotService==='frontend-green');
  return true;
}

// Reopen the sealed epoch and independent API evidence from their native locations.
// The isolated recorder keeps its own path restrictions.
export async function verifyNativeFirstPair(plan,policy) {
  assert.equal(plan.format,'sabalan-erp-edge-refresh-review/v2');
  assert.equal(policy.format,'sabalan-erp-edge-recovery/v1');
  for (const hash of [policy.bootstrap,policy.promote,plan.qualification,plan.manifest])
    assert.match(hash,/^[a-f0-9]{64}$/);
  assert.match(plan.candidate,/^[a-f0-9]{40}$/);
  const {verifyErpNativeQualification:verify}=await import('./erp-edge-native-qualification.mjs');
  const repository='/opt/sabalanerp';
  const epoch='/var/lib/sabalan-blue-green/qualification-'+policy.bootstrap+'/';
  const apiFile=root+'/qualifications/'+plan.candidate+'.json';
  const ui=verify({file:epoch+'bootstrap.json',sha256:policy.bootstrap,repository,operation:'bootstrap'});
  const browser=verify({file:epoch+plan.candidate+'.json',sha256:policy.promote,repository,operation:'promote'});
  assert.deepEqual(browser,{...ui,operation:'promote'});
  const api=verify({file:apiFile,sha256:plan.qualification,repository,operation:'promote'});
  assert.ok(api.api);
  assert.equal(api.candidateCommit,plan.candidate);
  assert.equal(api.artifactManifestSha256,plan.manifest);
  for (const key of ['servingCommit','backendCommit','candidateCommit','candidateTree','candidateSourceHash',
    'backendImage','blueImage','greenImage','edgeImage','postgresImage','artifactManifestSha256','slotService','slotId'])
    assert.equal(api[key],ui[key]);
  const evidence=(file,pin)=>JSON.parse(readPinnedContent(file+'.run',pin,{privatePlan:true,maximum:32*1024**2}));
  const first=evidence(epoch+'bootstrap.json',ui.evidenceSha256);
  const second=evidence(apiFile,api.evidenceSha256);
  assert.deepEqual(second.qa.priorUi,{bootstrapSha256:policy.bootstrap,promoteSha256:policy.promote,
    evidenceSha256:ui.evidenceSha256});
  assert.notEqual(first.qa.planSha256,second.qa.planSha256);
  assert.notEqual(first.qa.database.systemIdentifier,second.qa.database.systemIdentifier);
  assert.notEqual(JSON.parse(first.qa.rawPlan).engineId,JSON.parse(second.qa.rawPlan).engineId);
  assert.notEqual(first.bootstrap.deploymentId,second.bootstrap.deploymentId);
  assert.notEqual(first.bootstrap.checkpointSha256,second.bootstrap.checkpointSha256);
}

export async function verifyRefreshQualification(plan,adoption) {
  const {verifyErpNativeQualification}=await import('./erp-edge-native-qualification.mjs');
  const candidate=plan.format==='sabalan-erp-edge-refresh-review/v2'?plan.candidate:plan.operations;
  assert.match(candidate,/^[a-f0-9]{40}$/);
  const decision=verifyErpNativeQualification({file:root+'/qualifications/'+candidate+'.json',
    sha256:plan.qualification,repository:'/opt/sabalanerp',operation:'promote'});
  assert.equal(decision.candidateCommit,candidate);
  assert.equal(decision.artifactManifestSha256,plan.manifest);
  assert.equal(decision.backendCommit,adoption.commit);
  for (const key of ['backendImage','edgeImage']) assert.equal(decision[key],adoption[key]);
  const {BrowserRoutingStore}=await import('./browser-routing-store.mjs');
  const store=new BrowserRoutingStore({directory:root+'/publications'});
  await store.readErpFrontendHistory();
  const head=await store.readPublication();
  assert.equal(head.publicationSha256,plan.head);
  assert.equal(head.registry.builds.find(b=>b.id===head.registry.current.erp).image,decision.blueImage);
  assert.deepEqual(erpFrontendRotationPlan(head),{service:decision.slotService,retire:null});
  return firstPairedRefresh(adoption,head,decision);
}
