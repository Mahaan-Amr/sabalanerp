import assert from 'node:assert/strict';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {reviewErpApiFleet} from './erp-fleet-review.mjs';
import {verifyErpNativeQualification} from './erp-edge-native-qualification.mjs';
import {readPinnedContent} from './prebuilt-release-plan.mjs';

const digest=/^[a-f0-9]{64}$/;
const isDigest=value=>typeof value==='string' && digest.test(value);

// The locked owner invokes erpWorkerSha256 on the live standalone guardian.
// Its digest identifies that observation, not the lifetime of the next slot.
function currentEvidence({workerSha256,worker,images,measureCapacity,checkpoint},result,record) {
  if (!workerSha256) record('unknown','worker-claim-unobserved');
  else if (!isDigest(workerSha256) || !/^[a-f0-9]{40}$/.test(worker) ||
      !/^sha256:[a-f0-9]{64}$/.test(images.worker)) record('rejected','worker-identity-invalid');
  else record('observed','observed-worker-claim');

  // Only the routing owner passes a checkpoint, after native SQL verification
  // and byte readback from two distinct filesystems. This is the serving
  // release's checkpoint. It carries no freshness proof for this candidate.
  if (checkpoint==null) record('unknown','independent-checkpoint-readback-unobserved');
  else {
    const {id,releaseId,checksum,size,readerReceipt,paperReceipt}=checkpoint;
    const validId=value=>typeof value==='string' && /^[a-zA-Z0-9_-]{1,160}$/.test(value);
    if (!validId(id) || !validId(releaseId) || !isDigest(checksum) ||
        ![readerReceipt,paperReceipt].every(isDigest) || readerReceipt===paperReceipt ||
        !['number','string'].includes(typeof size) || !/^[1-9][0-9]*$/.test(String(size)) ||
        !Number.isSafeInteger(Number(size))) {
      record('rejected','serving-checkpoint-receipt-invalid');
    } else {
      result.checkpointId=id;
      result.servingCheckpoint={releaseId,checksum,bytes:Number(size)};
      record('observed','existing-checkpoint-readback');
    }
  }

  if (!measureCapacity) record('unknown','local-preview-capacity-unobserved');
  else {
    try {
      // nativeCapacity applies the existing disk, RAM, connection and lease
      // limits. Never treat a missing sample or a subprocess error as a pass.
      const sample=measureCapacity();
      const data=sample?.capacity;
      const fields=['diskBytes','availableMemory','maxConnections','reservedConnections','clientConnections'];
      if (sample?.format!=='sabalan-erp-native-preview-capacity/v1' || sample.releaseAdmission!==false ||
          !fields.every(key=>Number.isSafeInteger(data?.[key]) && data[key]>=0)) {
        record('rejected','local-capacity-receipt-invalid');
      } else {
        result.localCapacity=Object.fromEntries(fields.map(key=>[key,data[key]]));
        record('observed','local-preview-capacity');
      }
    } catch (error) {
      const gate=error?.message;
      if (error?.code==='ERR_ASSERTION' && /^ERP_PREVIEW_(?:DISK_CAPACITY|RAM_CAPACITY|DATABASE_CAPACITY|DATABASE_IDENTITY|DATABASE_LEASE_BUSY)$/.test(gate)) {
        record('rejected',gate);
      } else record('unknown','local-capacity-unverified');
    }
  }
  // Only the locked operator can replace the missing backup measurement
  // with a fresh two-host forecast. Its transfer estimate uses serving images,
  // not the candidate archive graph. Keep overlap and retention unproven.
  record('unknown','backup-host-capacity-unobserved');
  record('unknown','two-host-release-overlap-budget-unobserved');
  record('unknown','retained-recovery-pairs-and-holds-unobserved');
}

// Only observations made by the locked preview or routing owner enter here.
// No CLI, caller-supplied verdict, review digest or approval is accepted.
// These diagnostics must never become an admission token.
export function assessApiReadiness({repository, publication, carriers, workerSha256,
  candidate, worker, browser, artifactManifestSha256, images, measureCapacity, checkpoint}) {
  const {registry,publicationSha256}=publication;
  const blue=registry.current.erp;
  const retainedApis=[...carriers].filter(([id])=>id!==blue).map(([,row])=>row.commit);
  const blockers=[], observations=[], unknown=[], rejected=[];
  const evidence={observed:observations,unknown,rejected};
  const record=(status,reason)=>{
    evidence[status].push(reason);
    if (status!=='observed') blockers.push(reason);
  };
  const readers=registry.builds.map(build=>({buildId:build.id,api:carriers.get(build.id)?.commit,
    rehearsalBinding:'unobserved'}));
  const result={format:'sabalan-api-readiness/v1',candidate,browser,worker,artifactManifestSha256,workerSha256,
    publicationSha256,images,readers,observations,unknown,rejected,blockers,releaseAdmission:false,
    productionAdmission:false,onlineMutation:false};
  assert.ok(carriers.get(blue)?.paired && readers.length===carriers.size && readers.every(row=>row.api));
  currentEvidence({workerSha256,worker,images,measureCapacity,checkpoint},result,record);
  // No approved issuer or validity window exists for this public transition.
  record('unknown','evidence-freshness-policy-missing');
  record('unknown','public-api-admission-authority-missing');
  const fleet=reviewErpApiFleet(repository,{candidate,worker,browser,api:carriers.get(blue).commit,
    retainedApis,workerSha256,publicationSha256});
  const incompatible=fleet.schema.filter(row=>row.classification!=='unchanged');
  if (incompatible.length) {
    result.schema=incompatible.map(({servingCommit,classification,reason})=>({servingCommit,classification,reason}));
    record(incompatible.every(row=>row.classification==='uncertain')?'unknown':'rejected',
      'schema-or-migration-history-requires-separate-review');
    return {...result,route:'protected-maintenance'};
  }
  record('observed','unchanged-schema-and-migration-catalog');
  // Absence of private approval is expected. It cannot satisfy a public gate.
  if (!fleet.review) {
    for (const reason of fleet.blockers) record(reason==='fleet-identity-required'?'unknown':'rejected',reason);
    return {...result,route:'blocked'};
  }

  // Only the protected host policy may select the pinned rehearsal. Re-read
  // the original run and artifact through the existing native verifier.
  let failure='native-qualification-policy-invalid';
  try {
    const policyFile='/etc/sabalan-runtime/erp-edge.json';
    const options={privatePlan:true,maximum:16384};
    const policyBytes=readPinnedContent(policyFile,undefined,options);
    const policy=JSON.parse(policyBytes);
    assert.equal(policy.format,'sabalan-erp-edge-recovery/v2');
    const sha256=policy.qualifications?.[candidate];
    failure=sha256===undefined?'candidate-qualification-not-enrolled':'candidate-qualification-pin-invalid';
    assert.ok(isDigest(sha256));
    failure='qualification-or-sidecars-invalid';
    const file=path.join(repository,'.deploy-state/erp-blue-green/qualifications',candidate+'.json');
    const proof=verifyErpNativeQualification({file,sha256,repository,operation:'promote'});
    failure='qualification-source-pair-unproven';
    assert.ok(proof.candidateCommit===candidate && proof.servingCommit===browser
      && proof.backendCommit===worker && proof.artifactManifestSha256===artifactManifestSha256
      && proof.api?.backendTree===fleet.review.backendTree && proof.api.operationsTree===fleet.review.operationsTree);
    failure='qualification-image-mismatch';
    assert.ok(proof.api.image===images.api && proof.backendImage===images.worker && proof.blueImage===images.blue
      && proof.greenImage===images.green && proof.edgeImage===images.edge);
    failure='rehearsal-evidence-changed';
    const run=JSON.parse(readPinnedContent(file+'.run',proof.evidenceSha256,{privatePlan:true,maximum:32*1024**2}));
    failure='isolated-worker-identity-mismatch';
    // The isolated guardian has its own claim. Match the source and image
    // to the live worker, and the claim only across the isolated phases.
    assert.ok(isDigest(run.api.workerSha256) && ['before','promoted','rolledBack','completed'].every(phase=>{
      const owner=run.runtime[phase].backend;
      return owner.sourceCommit===worker && owner.image===images.worker && owner.workerSha256===run.api.workerSha256;
    }));
    failure='rehearsal-reader-inventory-mismatch';
    const prior=JSON.parse(run.publications.before.raw).registry;
    for (const reader of readers) {
      const build=rows=>rows.builds.find(row=>row.id===reader.buildId);
      const binding=rows=>rows.apiBindings.find(row=>row.buildId===reader.buildId);
      if (!build(prior) || !binding(prior)) reader.rehearsalBinding='missing';
      else reader.rehearsalBinding=build(prior).image===build(registry).image
        && build(prior).manifestSha256===build(registry).manifestSha256
        && isDeepStrictEqual(binding(prior),binding(registry))?'matched':'changed';
    }
    const inventoryMatches=prior.current.erp===blue && prior.builds.length===readers.length
      && readers.every(row=>row.rehearsalBinding==='matched');
    failure='qualification-policy-changed';
    assert.ok(policyBytes.equals(readPinnedContent(policyFile,undefined,options)));
    result.rehearsal={qualificationSha256:sha256,evidenceSha256:proof.evidenceSha256,
      workerSha256:run.api.workerSha256,inventoryMatches};
    record('observed','isolated-worker-stable-across-four-phases');
    record('observed','isolated-contract-return-and-single-delivery');
    if (inventoryMatches) {
      record('observed','isolated-reader-bindings-matched');
      record('observed','matching-isolated-promotion-return-and-single-delivery');
    } else record('rejected','rehearsal-reader-inventory-mismatch');
  } catch (error) {
    if (failure==='candidate-qualification-not-enrolled') record('unknown',failure);
    else if (error?.code==='ENOENT') {
      const policyMissing=failure==='native-qualification-policy-invalid' || failure==='qualification-policy-changed';
      record('unknown',policyMissing?'native-qualification-policy-unavailable':'qualification-or-sidecars-missing');
    }
    else if (error instanceof SyntaxError || error?.code==='ERR_ASSERTION') record('rejected',failure);
    else record('unknown','qualification-verification-incomplete');
  }

  // Existing v2 evidence covers a specific business write and rollback. It
  // neither certifies every reader nor sets a public freshness policy.
  record('unknown','all-reader-write-and-socket-compatibility-unproven');
  record('unknown','unchanged-permissions-audit-and-effects-unproven');
  record('unknown','live-worker-continuity-unproven');
  record('unknown',result.rehearsal?.inventoryMatches
    ? 'return-beyond-isolated-contract-and-delivery-unproven':'current-fleet-data-return-unproven');
  record('unknown',result.servingCheckpoint
    ? 'serving-checkpoint-freshness-for-candidate-unproven':'candidate-backup-unobserved');
  return {...result,route:'blocked'};
}
