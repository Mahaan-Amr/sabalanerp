import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {readPinnedContent} from './prebuilt-release-plan.mjs';
import {assertErpLoginBuild,erpFrontendService} from './erp-frontend-slots.mjs';
import * as routing from './browser-release-routing.mjs';
import {browserRoutingIdentity} from './browser-release-routing.mjs';
import {manifestFrom} from './qualified-erp-artifacts.mjs';
import {erpQaActor,erpQaCustomer,erpQaDatabase,erpQaPhone,observeQaErpRuntime,qaPrivateFile,qaRuntimeIdentity} from './erp-edge-qa-runtime.mjs';
import {erpQaWorkerPollMs,makeQaBusinessWitness,qaResponseStatus} from './erp-edge-native-business.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const digest = /^[a-f0-9]{64}$/;
const commit = /^[a-f0-9]{40}$/;
const image = /^sha256:[a-f0-9]{64}$/;
const build = /^erp_[a-z0-9_-]{8,90}$/;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const maxEvidence = 32 * 1024 ** 2;
const authorities = new WeakMap();
const firstCandidates = new Map([
  ['f0957f6366df809c5e1ef52571d3385f98a383c9','e18dd4579e0454de7827dcf6c210cc04d2129a76'],
  ['c7cc8358d2a742f1d1623508d14060eabdbc0585','0607764cfee13baed3ee7638acd966e5e711daaf'],
]);
export const isFirstErpBaseline = commit => firstCandidates.has(commit);
const lost = Symbol('ERP_EDGE_QA_PUBLICATION_ACK_LOST');
const evidenceFormat = 'sabalan-erp-native-rehearsal-evidence/v2';
const qualificationFormat = 'sabalan-erp-native-edge-qualification/v2';
const bootstrapFormat = 'sabalan-erp-qa-edge-bootstrap/v1';
const contracts = '/api/sales/contracts';

function publication(observed) {
  assert.equal(sha(observed.raw),observed.sha256,'ERP_EDGE_QA_PUBLICATION_BYTES_CHANGED');
  const record = JSON.parse(observed.raw);
  assert.ok(['sabalan-browser-publication/v1','sabalan-browser-publication/erp-retirement-v1'].includes(record.format));
  assert.ok(Number.isInteger(record.generation) && record.generation >= 1);
  assert.equal(record.registry.generation,record.generation);
  assert.equal(browserRoutingIdentity(record.registry),record.registryIdentity,'ERP_EDGE_QA_REGISTRY_CHANGED');
  return record;
}

function observation(row,method,resource,buildId,domain) {
  assert.deepEqual({method:row.method,resource:row.resource,buildId:row.buildId,domain:row.domain,
    status:row.status,remoteIp:row.remoteIp,tlsVerifyResult:row.tlsVerifyResult,deploymentHeader:row.deploymentHeader},
  {method,resource,buildId,domain,status:qaResponseStatus(method,resource),remoteIp:'127.0.0.1',tlsVerifyResult:0,
    deploymentHeader:resource === '/login' ? null : buildId},'ERP_EDGE_QA_TLS_INVOCATION_CHANGED');
  if (resource === '/login') {
    assertErpLoginBuild(row.body,buildId,'ERP_EDGE_QA_TLS_BROWSER_CHANGED');
  } else assert.equal(row.body.success,true,'ERP_EDGE_QA_HTTP_RESULT_FAILED');
}

function assertNativeIdentity(row,imageId,source) {
  assert.match(row.id,digest);
  assert.equal(row.image,imageId);
  assert.equal(row.sourceCommit,source);
  assert.ok(Number.isInteger(row.pid) && row.pid>1 && Date.parse(row.startedAt)>0);
}

function promotionMarker(run) {
  return 'erp-edge-qa:'+run.runId+':'+run.publications.promoted.sha256;
}

function assertRealtimeEvidence({green,blue},greenBuild,blueBuild) {
  for (const [result,buildId] of [[green,greenBuild],[blue,blueBuild]]) {
    assert.deepEqual(result.realtime,{buildId,upgrade:101,engineOpen:true,namespace:true,authorizedRead:200},
      'ERP_EDGE_QA_REALTIME_UNPROVEN');
  }
}

function assertBusinessEvidence(run,greenBuild,blueBuild,qa) {
  const {green,blue} = run.business;
  assertRealtimeEvidence(run.business,greenBuild,blueBuild);
  const marker = promotionMarker(run);
  for (const row of [green.write.body.data,green.readback.body.data,blue.readback.body.data,
    green.before,green.after,blue.after]) {
    assert.equal(row.notes,marker,'ERP_EDGE_QA_WRITE_NOT_BOUND_TO_PROMOTION');
    assert.equal(row.customerId,erpQaCustomer,'ERP_EDGE_QA_CONTRACT_CUSTOMER_CHANGED');
  }
  const domain = qa.plan.domain;
  observation(green.login,'POST','/api/auth/login',greenBuild,domain);
  assert.equal(green.login.body.userId,erpQaActor);
  observation(green.write,'POST',contracts,greenBuild,domain);
  const {id,contractNumber,totalAmount} = green.write.body.data;
  assert.match(id,/^[a-z0-9_-]{1,128}$/);
  assert.match(contractNumber,/^[1-9][0-9]{5,15}$/);
  assert.equal(Number(totalAmount),23071875);
  const resource = contracts+'/'+id;
  for (const [result,browser] of [[green,greenBuild],[blue,blueBuild]]) {
    observation(result.readback,'GET',resource,browser,domain);
    observation(result.graph,'GET',resource+'/product-graph',browser,domain);
    const data = result.readback.body.data;
    assert.equal(data.id,id);
    assert.equal(data.contractNumber,contractNumber);
    assert.equal(Number(data.totalAmount),23071875);
  }
  const products = green.graph.body.data;
  assert.ok(products?.source==='canonical' && Array.isArray(products.graph?.rows) && products.graph.rows.length>0 &&
    products.graph.rows.every(row=>typeof row?.productRowId==='string' && row.productRowId.length>0),
    'ERP_EDGE_QA_PRODUCT_ROWS_REQUIRED');
  assert.deepEqual(green.graph.body.data,blue.graph.body.data,'ERP_EDGE_QA_GRAPH_ROLLBACK_CHANGED');
  observation(green.cancel,'POST',resource+'/cancel',greenBuild,domain);
  observation(blue.notice,'GET',resource+'/cancellation-notice',blueBuild,domain);
  for (const row of [green.before,green.after,blue.after]) {
    assert.equal(row.id,id);
    assert.equal(row.number,contractNumber);
    assert.equal(Number(row.amount),23071875);
    assert.equal(row.systemIdentifier,qa.database.systemIdentifier);
    assert.equal(row.database,erpQaDatabase);
  }
  assert.deepEqual(green.before.notices,[]);
  assert.equal(green.before.status,'DRAFT');
  assert.equal(green.write.body.data.status,green.before.status);
  assert.equal(green.readback.body.data.status,green.before.status);
  assert.equal(green.cancel.body.data.contractId,id);
  assert.equal(green.cancel.body.data.status,'CANCELLED');
  assert.equal(blue.readback.body.data.status,green.after.status,'ERP_EDGE_QA_ROLLBACK_STALE_CONTRACT');
  assert.equal(green.after.status,'CANCELLED');
  assert.deepEqual(blue.after,green.after,'ERP_EDGE_QA_ROLLBACK_ROWS_CHANGED');
  assert.equal(green.after.notices.length,1);
  const [notice] = green.after.notices;
  assert.match(notice.id,/^[a-z0-9_-]{1,128}$/);
  assert.equal(notice.status,'SENT');
  assert.equal(notice.attemptCount,1);
  assert.equal(notice.attempts.length,1);
  const [attempt] = notice.attempts;
  assert.match(attempt.id,/^[a-z0-9_-]{1,128}$/);
  assert.equal(attempt.sequence,1);
  assert.equal(attempt.status,'SENT');
  assert.equal(attempt.phone,erpQaPhone);
  assert.match(attempt.providerMessageId,/^[1-9][0-9]{8}$/);
  const delivered = blue.notice.body.data;
  assert.equal(delivered.contractId,id);
  assert.equal(delivered.id,notice.id);
  assert.equal(delivered.status,notice.status);
  assert.equal(delivered.attemptCount,notice.attemptCount);
  assert.equal(delivered.attempts.length,1);
  const [reported] = delivered.attempts;
  assert.deepEqual({id:reported.id,sequence:reported.sequence,status:reported.status,
    phone:reported.phoneNumber,providerMessageId:reported.providerMessageId},attempt,
    'ERP_EDGE_QA_ROLLBACK_STALE_ATTEMPT');
  assert.equal(green.provider.length,1);
  assert.deepEqual(blue.provider,green.provider,'ERP_EDGE_QA_ROLLBACK_PROVIDER_CHANGED');
  assert.deepEqual(blue.providerEnd,{status:'closed',receiptCount:1,stdoutDrained:true,exitCode:0},
    'ERP_EDGE_QA_PROVIDER_END_UNPROVEN');
  const [provider] = green.provider;
  assert.equal(provider.sequence,1);
  assert.equal(provider.mobile,attempt.phone,'ERP_EDGE_QA_PROVIDER_MOBILE_CHANGED');
  assert.equal(provider.contractNumber,contractNumber);
  assert.equal(String(provider.providerMessageId),attempt.providerMessageId);
  assert.equal(provider.templateId,774074);
  assert.equal(provider.remoteIp,'127.0.0.1');
  assert.equal(provider.path,'/send/verify');
  const workedAt = Date.parse(provider.workedAt);
  assert.ok(workedAt>=Date.parse(run.runtime.before.backend.startedAt) && workedAt<=Date.parse(blue.observedAt),
    'ERP_EDGE_QA_PROVIDER_TIME_CHANGED');
  assert.ok(Date.parse(blue.completedAt)-Date.parse(blue.observedAt)>=erpQaWorkerPollMs,
    'ERP_EDGE_QA_POST_ROLLBACK_WORKER_CYCLE_UNPROVEN');
}

export function verifyErpNativeRehearsalEvidence(decision,raw,artifactRaw) {
  assert.equal(decision.format,qualificationFormat,'ERP_EDGE_NATIVE_V2_REQUIRED');
  for (const field of ['servingCommit','candidateCommit','backendCommit','candidateTree']) assert.match(decision[field],commit);
  for (const field of ['backendImage','blueImage','greenImage','edgeImage','postgresImage']) assert.match(decision[field],image);
  for (const field of ['evidenceSha256','artifactManifestSha256','candidateSourceHash']) assert.match(decision[field],digest);
  assert.equal(sha(raw),decision.evidenceSha256,'ERP_EDGE_QA_EVIDENCE_BYTES_CHANGED');
  const run = JSON.parse(raw);
  assert.equal(run.format,evidenceFormat);
  assert.match(run.runId,/^[a-f0-9-]{36}$/);
  assert.equal(run.repository,decision.repository);
  const artifact = manifestFrom(artifactRaw,decision.artifactManifestSha256);
  assert.equal(artifact.commit,decision.candidateCommit,'ERP_EDGE_QA_CANDIDATE_COMMIT_CHANGED');
  assert.equal(artifact.tree,decision.candidateTree,'ERP_EDGE_QA_CANDIDATE_TREE_CHANGED');
  assert.equal(artifact.sourceHash,decision.candidateSourceHash,'ERP_EDGE_QA_CANDIDATE_SOURCE_CHANGED');
  assert.equal(artifact.recoveryPostgres,decision.postgresImage,'ERP_EDGE_QA_CANDIDATE_POSTGRES_CHANGED');
  const graph = artifact.images.frontend.archiveGraph;
  assert.ok([graph.index,graph.config].includes(decision.greenImage),'ERP_EDGE_QA_CANDIDATE_IMAGE_CHANGED');
  if (decision.api!==undefined || run.api!==undefined) {
    assert.ok(decision.api && run.api && decision.operation==='promote','ERP_EDGE_QA_API_PROOF_REQUIRED');
    const api = decision.api;
    assert.match(api.backendTree,commit);
    assert.match(api.operationsTree,commit);
    assert.match(run.api.workerSha256,digest);
    for (const phase of ['before','promoted','rolledBack','completed']) {
      assert.equal(run.runtime[phase].backend.workerSha256,run.api.workerSha256,'ERP_EDGE_QA_WORKER_CHANGED');
    }
    const backend = artifact.images.backend.archiveGraph;
    assert.ok([backend.index,backend.config].includes(api.image) && api.image!==decision.backendImage,
      'ERP_EDGE_QA_API_IMAGE_CHANGED');
    assert.deepEqual(run.api,{...api,workerSha256:run.api.workerSha256});
    assertNativeIdentity(run.runtime.before.api,api.image,decision.candidateCommit);
    assert.notEqual(run.runtime.before.api.id,run.runtime.before.backend.id);
  }
  const qa = run.qa;
  assert.equal(sha(qa.rawPlan),qa.planSha256,'ERP_EDGE_QA_PLAN_BYTES_CHANGED');
  qa.plan = JSON.parse(qa.rawPlan);
  assert.equal(qa.plan.format,'sabalan-qa-rehearsal-target/v2');
  assert.equal(qa.plan.qaRoot,'/srv/sabalanerp-qa');
  assert.equal(qa.plan.networkNamespace,'sabalanerp-qa');
  assert.match(qa.plan.networkNamespaceIdentity,/^net:\[[1-9][0-9]*\]$/);
  assert.match(qa.plan.domain,/^[a-z0-9-]+\.qa\.test$/);
  assert.notEqual(qa.plan.backupHost,qa.plan.productionBackupHost);
  assert.equal(qa.plan.applicationCommit,decision.backendCommit);
  assert.match(qa.plan.applicationTree,commit);
  assert.match(qa.plan.environmentSha256,digest);
  assert.ok(qa.plan.machineId && qa.plan.hostname && qa.plan.engineId);
  assert.equal(qa.database.database,erpQaDatabase);
  assert.equal(qa.database.syntheticActor,erpQaActor);
  assert.equal(qa.database.syntheticCustomer,erpQaCustomer);
  assert.match(qa.database.systemIdentifier,/^[1-9][0-9]+$/);
  const preview = JSON.parse(run.preview);
  assert.equal(preview.format,'sabalan-erp-private-preview-observation/v1');
  assert.equal(preview.manifestSha256,decision.artifactManifestSha256);
  for (const field of ['servingCommit','candidateCommit','backendCommit','edgeImage']) assert.equal(preview[field],decision[field]);
  assert.deepEqual(preview.api,decision.api,'ERP_EDGE_QA_API_CHANGED');
  assert.equal(preview.slot.image,decision.greenImage);
  assert.equal(preview.baseline.frontend.image,decision.blueImage);
  assert.equal(preview.baseline.backend.image,decision.backendImage);
  assert.equal(preview.baseline.postgres.image,decision.postgresImage);
  assert.equal(preview.slot.buildId,artifact.browserId);
  assert.equal(preview.slot.slotId,decision.slotId);
  assert.match(preview.slot.buildId,build);
  const slotService = erpFrontendService(decision.slotId,artifact.browserId);
  assert.equal(slotService,preview.slot.service);
  if (decision.slotService!==undefined) assert.equal(slotService,decision.slotService,'ERP_EDGE_QA_SLOT_CHANGED');
  const {before,promoted,reconciled,rolledBack} = run.publications;
  assert.equal(before.sha256,preview.publicationSha256,'ERP_EDGE_QA_PREVIEW_PUBLICATION_CHANGED');
  assert.deepEqual(reconciled,promoted,'ERP_EDGE_QA_LOST_ACK_REPLAY_CHANGED');
  const [baseline,green,blue] = [before,promoted,rolledBack].map(publication);
  if (decision.api && firstCandidates.get(decision.servingCommit)===decision.candidateCommit) {
    assert.ok(qa.priorUi,'ERP_EDGE_QA_UI_LINK_REQUIRED');
  }
  assert.equal(green.generation,baseline.generation+1);
  assert.equal(blue.generation,green.generation+1);
  assert.equal(green.previousPublicationSha256,before.sha256);
  assert.equal(blue.previousPublicationSha256,promoted.sha256);
  const blueBuild = baseline.registry.current.erp;
  const greenBuild = green.registry.current.erp;
  const physical = new Set([slotService]);
  for (const retained of baseline.registry.builds) {
    const role = erpFrontendService(retained.slotId,retained.id);
    assert.ok(!physical.has(role),'ERP_EDGE_QA_SLOT_CHANGED');
    physical.add(role);
    if (retained.id===blueBuild) continue;
    const runtime = run.runtime.before[role];
    assert.ok(runtime,'ERP_EDGE_QA_RETAINED_RUNTIME_REQUIRED');
    assert.match(runtime.sourceCommit,commit);
    assertNativeIdentity(runtime,retained.image,runtime.sourceCommit);
  }
  assert.equal(greenBuild,artifact.browserId);
  assert.equal(blue.registry.current.erp,blueBuild);
  assert.notEqual(blueBuild,greenBuild);
  // A rollback changes only which build serves new tabs and Green's deadline.
  // Preserve every producer, including older supported builds, across both switches.
  const retired = (record,id) => {
    const {retiredAt,supportUntil} = record.registry.builds.find(build=>build.id===id);
    assert.ok(retiredAt && supportUntil,'ERP_EDGE_QA_RETIRED_BUILD_REQUIRED');
    return {retiredAt,supportUntil};
  };
  const candidate = green.registry.builds.find(build=>build.id===greenBuild);
  const promotedBuilds = baseline.registry.builds.map(build=>build.id===blueBuild
    ? {...build,...retired(green,blueBuild)} : build);
  assert.deepEqual(green.registry.builds,[...promotedBuilds,candidate],'ERP_EDGE_QA_PROMOTION_PRODUCER_CHANGED');
  assert.deepEqual(blue.registry.builds,[...baseline.registry.builds,{...candidate,...retired(blue,greenBuild)}],
    'ERP_EDGE_QA_ROLLBACK_PRODUCER_CHANGED');
  for (const record of [baseline,green,blue]) {
    assert.deepEqual(record.registry.legacy,baseline.registry.legacy,'ERP_EDGE_QA_LEGACY_OWNER_CHANGED');
    for (const carrier of record.registry.builds) {
      const binding = record.registry.apiBindings.find(row=>row.buildId===carrier.id);
      const previous = baseline.registry.apiBindings.find(row=>row.buildId===carrier.id);
      if (previous && previous.slotId!=='backend_single') {
        assert.deepEqual(binding,previous,'ERP_EDGE_QA_RETAINED_API_CHANGED');
        const role = routing.erpApiService(binding);
        const retained = run.runtime.before[role];
        const ui = carrier.id===blueBuild ? run.runtime.before.blue
          : run.runtime.before[erpFrontendService(carrier.slotId,carrier.id)];
        assertNativeIdentity(retained,binding.image,ui.sourceCommit);
        assert.equal(binding.manifestSha256,sha(binding.image+':'+ui.sourceCommit));
        continue;
      }
      const paired = carrier.id===greenBuild && decision.api;
      const expected = paired ? {slotId:routing.erpApiSlot(carrier.id),image:decision.api.image,
        manifestSha256:sha(decision.api.image+':'+decision.candidateCommit)}
        : {slotId:'backend_single',image:decision.backendImage,manifestSha256:sha(decision.backendImage+':'+decision.backendCommit)};
      assert.deepEqual(binding,{buildId:carrier.id,browserManifestSha256:carrier.manifestSha256,...expected},
        'ERP_EDGE_QA_API_BINDING_CHANGED');
      if (carrier.id===greenBuild) {
        assert.equal(carrier.image,decision.greenImage);
        assert.equal(carrier.slotId,decision.slotId);
        assert.equal(carrier.manifestSha256,preview.slot.browserManifestSha256);
      } else if (carrier.id===blueBuild) assert.equal(carrier.image,decision.blueImage);
    }
  }
  assert.ok(green.registry.builds.some(row=>row.id===blueBuild) && blue.registry.builds.some(row=>row.id===greenBuild));
  assert.deepEqual(run.invocations,[
    {operation:'promote',predecessor:before.sha256,result:'acknowledgement-lost'},
    {operation:'observe',predecessor:promoted.sha256,result:reconciled.sha256},
    {operation:'rollback',predecessor:reconciled.sha256,result:'acknowledgement-lost'},
    {operation:'observe-rollback',predecessor:reconciled.sha256,result:rolledBack.sha256},
  ],'ERP_EDGE_QA_PROTECTED_INVOCATIONS_UNPROVEN');
  assert.equal(run.publications.completedSha256,rolledBack.sha256,'ERP_EDGE_QA_ROLLBACK_HEAD_CHANGED');
  assertNativeIdentity(run.runtime.before.backend,decision.backendImage,decision.backendCommit);
  assertNativeIdentity(run.runtime.before.postgres,decision.postgresImage,null);
  assertNativeIdentity(run.runtime.before.edge,decision.edgeImage,decision.backendCommit);
  assertNativeIdentity(run.runtime.before.blue,decision.blueImage,decision.servingCommit);
  assertNativeIdentity(run.runtime.before.green,decision.greenImage,decision.candidateCommit);
  for (const [role,original] of Object.entries({backend:preview.baseline.backend,postgres:preview.baseline.postgres,
    nginx:preview.baseline.nginx,blue:preview.baseline.frontend,green:preview.slot})) {
    const row = run.runtime.before[role];
    for (const key of ['id','image','pid','startedAt']) assert.equal(row[key],original[key],'ERP_EDGE_QA_RUNTIME_CHANGED');
  }
  assert.deepEqual(run.runtime.promoted,run.runtime.before,'ERP_EDGE_QA_PROMOTION_REPLACED_RUNTIME');
  assert.deepEqual(run.runtime.rolledBack,run.runtime.before,'ERP_EDGE_QA_ROLLBACK_REPLACED_RUNTIME');
  assert.deepEqual(run.runtime.completed,run.runtime.before,'ERP_EDGE_QA_READBACK_REPLACED_RUNTIME');
  observation(run.tls.before,'GET','/login',blueBuild,qa.plan.domain);
  observation(run.tls.promoted,'GET','/login',greenBuild,qa.plan.domain);
  observation(run.tls.rolledBack,'GET','/login',blueBuild,qa.plan.domain);
  assertBusinessEvidence(run,greenBuild,blueBuild,qa);
  if (decision.operation==='bootstrap' || qa.priorUi) {
    if (qa.priorUi) {
      assert.ok(decision.operation==='promote' && decision.api,'ERP_EDGE_QA_API_PROOF_REQUIRED');
      for (const field of ['bootstrapSha256','promoteSha256','evidenceSha256']) assert.match(qa.priorUi[field],digest);
    } else assert.ok(!decision.api && !preview.api,'ERP_EDGE_QA_BOOTSTRAP_UI_ONLY');
    assert.equal(baseline.generation,1,'ERP_EDGE_QA_BOOTSTRAP_NOT_OBSERVED');
    assert.equal(baseline.previousPublicationSha256,null);
    assert.equal(decision.servingCommit,decision.backendCommit);
    assert.equal(run.bootstrap?.format,'sabalan-erp-qa-bootstrap-observation/v1');
    assert.equal(run.bootstrap.qaPlanSha256,qa.planSha256);
    assert.equal(run.bootstrap.publicationSha256,before.sha256);
    assert.equal(run.bootstrap.targetCommit,decision.servingCommit);
    assert.match(run.bootstrap.deploymentId,/^deploy-[a-zA-Z0-9_-]+$/);
    assert.match(run.bootstrap.checkpointSha256,digest);
    assert.match(run.bootstrap.intentSha256,digest);
    assert.match(run.bootstrap.maintenancePlanSha256,digest);
  } else assert.equal(decision.operation,'promote');
  return {...decision,slotService};
}

/** Production admits only the pinned v2 decision and the same original artifacts. */
export function verifyErpNativeQualification({file,sha256,repository,operation}) {
  assert.match(sha256,digest);
  const decision = JSON.parse(readPinnedContent(file,sha256,{privatePlan:true,maximum:64 * 1024}));
  assert.equal(decision.format,qualificationFormat,'ERP_EDGE_NATIVE_V2_REQUIRED');
  assert.equal(decision.operation,operation);
  assert.equal(decision.repository,repository);
  return verifyErpNativeRehearsalEvidence(decision,
    readPinnedContent(file+'.run',decision.evidenceSha256,{privatePlan:true,maximum:maxEvidence}),
    readPinnedContent(file+'.artifact',decision.artifactManifestSha256,{privatePlan:true,maximum:64 * 1024}));
}

export function verifyErpBootstrapAuthority({file,sha256,repository,envFile}) {
  assert.match(sha256,digest);
  const decision = JSON.parse(readPinnedContent(file,sha256,{privatePlan:true,maximum:64 * 1024}));
  if (decision.format !== bootstrapFormat) return verifyErpNativeQualification({file,sha256,repository,operation:'bootstrap'});
  const qa = observeQaErpRuntime(repository,envFile);
  qaPrivateFile(file,sha256,64 * 1024);
  assert.equal(decision.repository,repository);
  assert.equal(decision.qaPlanSha256,qa.target.qaPlanSha256);
  assert.equal(decision.servingCommit,qa.plan.applicationCommit);
  assert.equal(decision.backendImage,qa.backend.Image);
  assert.equal(decision.blueImage,qa.service('frontend').Image);
  assert.equal(decision.edgeImage,decision.blueImage);
  return {...decision,backendCommit:decision.servingCommit};
}

function persist(file,bytes) {
  const fd = fs.openSync(file,'wx',0o400);
  try {fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
  const directory = fs.openSync(path.dirname(file),'r');
  try {fs.fsyncSync(directory);} finally {fs.closeSync(directory);}
}

export function recordQaErpBootstrap({repository,decision,session,checkpoint,publication,qualificationSha256}) {
  if (decision.format !== bootstrapFormat) return;
  const file = path.join(repository,'.deploy-state/erp-blue-green/qa-bootstrap-observation.json');
  const bytes = JSON.stringify({format:'sabalan-erp-qa-bootstrap-observation/v1',
    qaPlanSha256:decision.qaPlanSha256,publicationSha256:publication.publicationSha256,
    targetCommit:session.targetCommit,deploymentId:session.deploymentId,checkpointSha256:checkpoint.checksum,
    intentSha256:qualificationSha256,maintenancePlanSha256:session.maintenanceImages.planSha256})+'\n';
  try {persist(file,bytes);}
  catch(error) {
    if (error.code !== 'EEXIST') throw error;
    assert.equal(readPinnedContent(file,undefined,{privatePlan:true,maximum:4096}).toString(),bytes,
      'ERP_EDGE_QA_BOOTSTRAP_INVOCATION_CHANGED');
  }
}

export function readErpQaRehearsalAuthority(authority,{repository,envFile,artifactManifestFile,artifactManifestSha256,operation}) {
  const rehearsal = authorities.get(authority);
  assert.ok(rehearsal && rehearsal.repository===repository && rehearsal.envFile===envFile &&
    rehearsal.operation===operation,'ERP_EDGE_QA_REHEARSAL_AUTHORITY_REQUIRED');
  if (operation === 'promote') {
    assert.equal(rehearsal.artifactManifestFile,artifactManifestFile);
    assert.equal(rehearsal.decision.artifactManifestSha256,artifactManifestSha256);
  }
  return rehearsal.decision;
}

export function loseErpQaAcknowledgement(authority,operation) {
  if (!authority) return;
  assert.equal(authorities.get(authority)?.operation,operation,'ERP_EDGE_QA_REHEARSAL_AUTHORITY_REQUIRED');
  throw lost;
}

function independentUiProof(ui,qa,selected) {
  const [file,sha256,promoteSha] = ui;
  assert.equal(path.basename(file),'bootstrap.json');
  qaPrivateFile(file,sha256,64*1024);
  const repository = selected.repository;
  const bootstrap = verifyErpNativeQualification({file,sha256,repository,operation:'bootstrap'});
  const promotion = path.join(path.dirname(file),selected.candidateCommit+'.json');
  qaPrivateFile(promotion,promoteSha,64*1024);
  assert.deepEqual(verifyErpNativeQualification({file:promotion,sha256:promoteSha,repository,operation:'promote'}),
    {...bootstrap,operation:'promote'});
  for (const field of ['servingCommit','backendCommit','candidateCommit','candidateTree','candidateSourceHash',
    'backendImage','blueImage','greenImage','edgeImage','postgresImage','artifactManifestSha256']) {
    assert.equal(bootstrap[field],selected[field],'ERP_EDGE_QA_PAIR_CHANGED:'+field);
  }
  const prior = JSON.parse(qaPrivateFile(file+'.run',bootstrap.evidenceSha256,maxEvidence));
  assert.notEqual(prior.qa.planSha256,qa.target.qaPlanSha256);
  assert.notEqual(prior.qa.database.systemIdentifier,qa.identity.systemIdentifier);
  assert.notEqual(JSON.parse(prior.qa.rawPlan).engineId,qa.plan.engineId);
  assert.notEqual(prior.bootstrap.deploymentId,qa.bootstrap.deploymentId);
  assert.notEqual(prior.bootstrap.checkpointSha256,qa.bootstrap.checkpointSha256);
  return {bootstrapSha256:sha256,promoteSha256:promoteSha,evidenceSha256:bootstrap.evidenceSha256};
}

function verifyPair(repository,file,sha256,...ui) {
  assert.equal(ui.length,3);
  qaPrivateFile(file,sha256,64*1024);
  const selected = verifyErpNativeQualification({file,sha256,repository,operation:'promote'});
  assert.ok(selected.api);
  const run = JSON.parse(qaPrivateFile(file+'.run',selected.evidenceSha256,maxEvidence));
  const observed = independentUiProof(ui,{
    target:{qaPlanSha256:run.qa.planSha256},identity:run.qa.database,plan:JSON.parse(run.qa.rawPlan),bootstrap:run.bootstrap,
  },selected);
  assert.deepEqual(run.qa.priorUi,observed,'ERP_EDGE_QA_UI_LINK_CHANGED');
}

async function qualify(mode,args) {
  const [repository,envFile,artifactManifestFile,artifactManifestSha256,destination,output,fixtureFile,fixtureSha,passwordFile] = args;
  assert.equal(args.length,mode==='record-api'?12:9,'ERP_EDGE_QA_RECORDER_ARGUMENTS_REQUIRED');
  assert.ok(path.isAbsolute(destination) && path.normalize(destination)===destination);
  assert.ok(path.isAbsolute(output) && output.startsWith('/srv/sabalanerp-qa/') && path.normalize(output)===output);
  assert.equal(fs.realpathSync(path.dirname(output)),path.dirname(output),'ERP_EDGE_QA_CUSTODY_REQUIRED');
  assert.equal(fs.lstatSync(output,{throwIfNoEntry:false}),undefined,'ERP_EDGE_QA_OUTPUT_EXISTS');
  const [{assertProtectedLock,publishProtectedErpRouting},{BrowserRoutingStore}] = await Promise.all([
    import('./erp-protected-routing-owner.mjs'),import('./browser-routing-store.mjs'),
  ]);
  assertProtectedLock(repository);
  const qa = observeQaErpRuntime(repository,envFile,{syntheticFixture:true});
  const firstPair = isFirstErpBaseline(qa.plan.applicationCommit);
  if (firstPair || mode!=='record') {
    const scripts = qa.service('erp-release-edge').Mounts.filter(row=>row.Destination==='/opt/sabalan-edge');
    assert.equal(scripts.length,1);
    assert.ok(scripts[0].Type==='bind' && !scripts[0].RW && scripts[0].Source===here,
      'ERP_EDGE_QA_MOUNTED_OPERATOR_REQUIRED');
  }
  const artifactRaw = qaPrivateFile(artifactManifestFile,artifactManifestSha256,64 * 1024);
  const artifact = manifestFrom(artifactRaw,artifactManifestSha256);
  assert.match(fixtureSha,digest);
  const fixture = qaPrivateFile(fixtureFile,fixtureSha,128 * 1024).toString();
  const password = qaPrivateFile(passwordFile,undefined,4096).toString().trim();
  assert.ok(password.length>=16);
  const witness = await makeQaBusinessWitness({repository,qa,fixture,password,passwordFile});
  const state = path.join(repository,'.deploy-state/erp-blue-green');
  const directory = path.join(state,'publications');
  const store = new BrowserRoutingStore({directory});
  async function durableHead() {
    const observed = await store.readPublication();
    const name = 'published-'+String(observed.generation).padStart(8,'0')+'.json';
    const raw = readPinnedContent(path.join(directory,name),observed.publicationSha256,{maximum:8 * 1024 ** 2});
    return {sha256:observed.publicationSha256,raw:raw.toString()};
  }
  // Keep the host lock active during the preview. The CLI has its own lock
  // verification and inherits the same descriptor.
  const previewRaw = execFileSync(process.execPath,[path.join(here,'erp-blue-green-preview.mjs'),'observe',
    repository,envFile,artifactManifestFile,artifactManifestSha256],{cwd:repository,encoding:'utf8',timeout:120000,
    stdio:['ignore','pipe','inherit','ignore','ignore','ignore','ignore','ignore','ignore',9]});
  const preview = JSON.parse(previewRaw);
  const before = await durableHead();
  const baseline = publication(before);
  const bootstrap = path.join(state,'qa-bootstrap-observation.json');
  let initialBootstrap;
  if (mode!=='record' || (firstPair && (baseline.generation===1 ||
    artifact.commit===firstCandidates.get(qa.plan.applicationCommit)))) {
    assert.ok(mode==='record-ui' || mode==='record-api','ERP_EDGE_QA_EXPLICIT_WITNESS_REQUIRED');
    assert.equal(Boolean(preview.api),mode==='record-api','ERP_EDGE_QA_WRONG_PREVIEW');
    assert.equal(baseline.generation,1,'ERP_EDGE_QA_FRESH_GENERATION_REQUIRED');
    assert.equal(baseline.previousPublicationSha256,null);
    initialBootstrap = JSON.parse(readPinnedContent(bootstrap,undefined,{privatePlan:true,maximum:4096}));
    assert.equal(initialBootstrap.format,'sabalan-erp-qa-bootstrap-observation/v1');
    assert.equal(initialBootstrap.qaPlanSha256,qa.target.qaPlanSha256);
    assert.equal(initialBootstrap.publicationSha256,before.sha256);
    assert.equal(initialBootstrap.targetCommit,preview.servingCommit);
    assert.match(initialBootstrap.deploymentId,/^deploy-[a-zA-Z0-9_-]+$/);
    for (const key of ['checkpointSha256','intentSha256','maintenancePlanSha256']) assert.match(initialBootstrap[key],digest);
  }
  assert.equal(before.sha256,preview.publicationSha256,'ERP_EDGE_QA_ADOPTED_BASELINE_REQUIRED');
  assert.equal(preview.candidateCommit,artifact.commit);
  const blueBuild = baseline.registry.builds.find(row=>row.id===baseline.registry.current.erp);
  const blueService = erpFrontendService(blueBuild.slotId,blueBuild.id);
  const ingress = JSON.parse(readPinnedContent(path.join(state,'configuration','ingress.json'),undefined,{privatePlan:true,maximum:4096}));
  const [network] = JSON.parse(qa.docker(['network','inspect','sabalanerp_erp_edge_ingress']));
  assert.equal(network.IPAM.Config.length,1);
  const selected = {
    format:qualificationFormat,repository:destination,servingCommit:preview.servingCommit,backendCommit:preview.backendCommit,
    candidateCommit:artifact.commit,candidateTree:artifact.tree,candidateSourceHash:artifact.sourceHash,
    backendImage:preview.baseline.backend.image,blueImage:preview.baseline.frontend.image,greenImage:preview.slot.image,
    edgeImage:preview.edgeImage,postgresImage:preview.baseline.postgres.image,slotId:preview.slot.slotId,
    slotService:preview.slot.service,artifactManifestSha256,edgeAddress:ingress.listenAddress,nginxAddress:ingress.ingressAddress,
    ingressSubnet:network.IPAM.Config[0].Subnet,
  };
  const originalServices = {backend:'backend',postgres:'postgres',nginx:'nginx',edge:'erp-release-edge',
    blue:blueService,green:preview.slot.service};
  if (preview.api) {
    selected.api=preview.api;
    originalServices.api=routing.erpApiService({slotId:routing.erpApiSlot(artifact.browserId),buildId:artifact.browserId});
  }
  const priorUi = mode==='record-api' ? independentUiProof(args.slice(9),{...qa,bootstrap:initialBootstrap},selected) : undefined;
  for (const build of baseline.registry.builds) {
    const role = erpFrontendService(build.slotId,build.id);
    if (role!==blueService) originalServices[role]=role;
  }
  for (const binding of baseline.registry.apiBindings) {
    if (binding.slotId==='backend_single') continue;
    const name = routing.erpApiService(binding);
    originalServices[name]=name;
  }
  const workerClaim = preview.api ? (await import('./erp-api-carrier.mjs')).erpWorkerSha256 : null;
  const runtime = () => Object.fromEntries(Object.entries(originalServices).map(([role,service])=>{
    const row = qa.service(service);
    const identity = qaRuntimeIdentity(row);
    if (role==='backend' && workerClaim) identity.workerSha256=workerClaim(row);
    return [role,identity];
  }));
  const trace = {format:evidenceFormat,runId:randomUUID(),repository:destination,preview:previewRaw,
    qa:{rawPlan:qa.rawPlan,planSha256:qa.target.qaPlanSha256,database:qa.identity,priorUi},
    runtime:{before:runtime()},tls:{before:witness.browser(blueBuild.id)},publications:{before},invocations:[],business:{}};
  if (preview.api) {
    trace.api={...preview.api,workerSha256:workerClaim(qa.backend)};
  }
  const invoke = async (operation,predecessor) => {
    const authority = {};
    authorities.set(authority,{repository,envFile,artifactManifestFile,decision:Object.freeze(selected),operation});
    try {
      const observed = await publishProtectedErpRouting({repository,envFile,operation,artifactManifestFile,artifactManifestSha256,
        expectedPublicationSha256:predecessor,qaAuthority:authority});
      assert.ok(operation==='observe' || operation==='observe-rollback','ERP_EDGE_QA_ACKNOWLEDGEMENT_WAS_NOT_LOST');
      trace.invocations.push({operation,predecessor,result:observed.publicationSha256});
      return observed;
    } catch (error) {
      if (!['promote','rollback'].includes(operation) || error!==lost) throw error;
      trace.invocations.push({operation,predecessor,result:'acknowledgement-lost'});
    } finally {authorities.delete(authority);}
  };
  let promoted;
  let rolledBack;
  try {
    await invoke('promote',before.sha256);
    promoted = trace.publications.promoted = await durableHead();
    const observed = await invoke('observe',promoted.sha256);
    trace.publications.reconciled = await durableHead();
    assert.equal(observed.publicationSha256,promoted.sha256);
    trace.runtime.promoted = runtime();
    trace.tls.promoted = witness.browser(artifact.browserId);
    trace.business.green = await witness.write(artifact.browserId,promotionMarker(trace));
    await invoke('rollback',promoted.sha256);
    rolledBack = trace.publications.rolledBack = await durableHead();
    const confirmed = await invoke('observe-rollback',promoted.sha256);
    assert.equal(confirmed.publicationSha256,rolledBack.sha256,'ERP_EDGE_QA_ROLLBACK_HEAD_CHANGED');
    trace.runtime.rolledBack = runtime();
    trace.tls.rolledBack = witness.browser(blueBuild.id);
    trace.business.blue = await witness.readAfterRollback(blueBuild.id);
    assertRealtimeEvidence(trace.business,artifact.browserId,blueBuild.id);
    trace.runtime.completed = runtime();
    const completed = await durableHead();
    assert.deepEqual(completed,rolledBack,'ERP_EDGE_QA_ROLLBACK_HEAD_CHANGED');
    trace.publications.completedSha256=completed.sha256;
  } finally {
    try {
      if (!rolledBack) {
        const head = await durableHead();
        if (publication(head).registry.current.erp===artifact.browserId) await invoke('rollback',head.sha256);
      }
    } finally {await witness.closeProvider();}
  }
  if (baseline.generation===1 && fs.lstatSync(bootstrap,{throwIfNoEntry:false})) {
    trace.bootstrap = JSON.parse(readPinnedContent(bootstrap,undefined,{privatePlan:true,maximum:4096}));
  }
  if (initialBootstrap) assert.deepEqual(trace.bootstrap,initialBootstrap,'ERP_EDGE_QA_BOOTSTRAP_CHANGED');
  const raw = Buffer.from(JSON.stringify(trace)+'\n');
  assert.ok(raw.length<=maxEvidence,'ERP_EDGE_QA_EVIDENCE_OVERSIZE');
  // An API preview may follow a fresh same-image adoption. Its evidence
  // authorizes only the pair, never the independent bootstrap decision.
  const decisions = (trace.bootstrap && !preview.api ? ['bootstrap','promote'] : ['promote']).map(operation => {
    const decision = {...selected,operation,evidenceSha256:sha(raw)};
    verifyErpNativeRehearsalEvidence(decision,raw,artifactRaw);
    return decision;
  });
  fs.mkdirSync(output,{mode:0o700});
  for (const decision of decisions) {
    const file = path.join(output,decision.operation === 'bootstrap' ? 'bootstrap.json' : decision.candidateCommit+'.json');
    const bytes = Buffer.from(JSON.stringify(decision)+'\n');
    persist(file+'.run',raw);
    persist(file+'.artifact',artifactRaw);
    persist(file,bytes);
    persist(file+'.sha256',sha(bytes)+'\n');
    verifyErpNativeQualification({file,sha256:sha(bytes),repository:destination,operation:decision.operation});
    if (priorUi) verifyPair(destination,file,sha(bytes),...args.slice(9));
    console.log(JSON.stringify({operation:decision.operation,file,sha256:sha(bytes)}));
  }
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  Promise.resolve().then(() => {
    if (process.argv[2]==='verify-pair') {
      verifyPair(...process.argv.slice(3));
      console.log('ERP_EDGE_QA_INDEPENDENT_PAIR_VERIFIED');
      return;
    }
    assert.ok(['record','record-ui','record-api'].includes(process.argv[2]));
    return qualify(process.argv[2],process.argv.slice(3));
  }).catch(error => {
    console.error(String(error?.message ?? error).split('\n')[0]);
    process.exitCode = 1;
  });
}
