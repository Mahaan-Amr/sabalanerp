import assert from 'node:assert/strict';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {reviewErpApiFleet} from './erp-fleet-review.mjs';
import {verifyErpNativeQualification} from './erp-edge-native-qualification.mjs';
import {readPinnedContent} from './prebuilt-release-plan.mjs';

// Only observations made by the locked preview or routing owner enter here.
// No CLI, caller-supplied verdict, review digest or approval is accepted.
// These diagnostics must never become an admission token.
export function assessApiReadiness({repository, publication, carriers, workerSha256,
  candidate, worker, browser, artifactManifestSha256, images, measureCapacity, checkpoint}) {
  const {registry,publicationSha256}=publication;
  const blue=registry.current.erp;
  const retainedApis=[...carriers].filter(([id])=>id!==blue).map(([,row])=>row.commit);
  const blockers=[], observations=[];
  const readers=registry.builds.map(build=>({buildId:build.id,api:carriers.get(build.id)?.commit,
    rehearsalBinding:'unobserved'}));
  const result={format:'sabalan-api-readiness/v1',candidate,browser,worker,artifactManifestSha256,workerSha256,
    publicationSha256,images,readers,observations,blockers,releaseAdmission:false,
    productionAdmission:false,onlineMutation:false};
  assert.ok(carriers.get(blue)?.paired && readers.length===carriers.size && readers.every(row=>row.api));
  const fleet=reviewErpApiFleet(repository,{candidate,worker,browser,api:carriers.get(blue).commit,
    retainedApis,workerSha256,publicationSha256});
  const incompatible=fleet.schema.filter(row=>row.classification!=='unchanged');
  if (incompatible.length) {
    result.schema=incompatible.map(({servingCommit,classification,reason})=>({servingCommit,classification,reason}));
    blockers.push('schema-or-migration-history-requires-separate-review');
    return {...result,route:'protected-maintenance'};
  }
  observations.push('unchanged-schema-and-migration-catalog','observed-worker-claim');
  // Absence of private approval is expected. It cannot satisfy a public gate.
  if (!fleet.review) blockers.push(...fleet.blockers);
  if (measureCapacity) {
    try {
      result.localCapacity=measureCapacity().capacity;
      observations.push('local-preview-capacity');
    } catch (error) {
      blockers.push(/^ERP_PREVIEW_[A-Z_]+$/.test(error.message) ? error.message : 'local-capacity-unverified');
    }
  } else blockers.push('local-preview-capacity-unobserved');
  if (checkpoint) {
    // The routing owner already compared the local and independent bytes.
    result.checkpointId=checkpoint.id;
    observations.push('existing-checkpoint-readback');
  } else blockers.push('independent-checkpoint-readback-unobserved');

  // Only the protected host policy may select the pinned rehearsal. Re-read
  // the original run and artifact through the existing native verifier.
  let failure='native-qualification-policy-unavailable';
  try {
    const policyFile='/etc/sabalan-runtime/erp-edge.json';
    const options={privatePlan:true,maximum:16384};
    const policyBytes=readPinnedContent(policyFile,undefined,options);
    const policy=JSON.parse(policyBytes);
    assert.equal(policy.format,'sabalan-erp-edge-recovery/v2');
    failure='candidate-qualification-not-enrolled';
    const sha256=policy.qualifications[candidate];
    assert.match(sha256,/^[a-f0-9]{64}$/);
    failure='qualification-or-sidecars-invalid';
    const file=path.join(repository,'.deploy-state/erp-blue-green/qualifications',candidate+'.json');
    const proof=verifyErpNativeQualification({file,sha256,repository,operation:'promote'});
    failure='qualification-source-pair-unproven';
    assert.ok(fleet.review && proof.candidateCommit===candidate && proof.servingCommit===browser
      && proof.backendCommit===worker && proof.artifactManifestSha256===artifactManifestSha256
      && proof.api?.backendTree===fleet.review.backendTree && proof.api.operationsTree===fleet.review.operationsTree);
    failure='qualification-image-mismatch';
    assert.ok(proof.api.image===images.api && proof.backendImage===images.worker && proof.blueImage===images.blue
      && proof.greenImage===images.green && proof.edgeImage===images.edge);
    failure='rehearsal-reader-inventory-mismatch';
    const run=JSON.parse(readPinnedContent(file+'.run',proof.evidenceSha256,{privatePlan:true,maximum:32*1024**2}));
    const prior=JSON.parse(run.publications.before.raw).registry;
    for (const reader of readers) {
      const build=rows=>rows.builds.find(row=>row.id===reader.buildId);
      const binding=rows=>rows.apiBindings.find(row=>row.buildId===reader.buildId);
      const matched=!!build(prior) && !!binding(prior)
        && build(prior).image===build(registry).image
        && build(prior).manifestSha256===build(registry).manifestSha256
        && isDeepStrictEqual(binding(prior),binding(registry));
      reader.rehearsalBinding=matched?'matched':'missing-or-changed';
    }
    assert.ok(prior.current.erp===blue && prior.builds.length===readers.length
      && readers.every(row=>row.rehearsalBinding==='matched'));
    failure='qualification-policy-changed';
    assert.ok(policyBytes.equals(readPinnedContent(policyFile,undefined,options)));
    result.rehearsal={qualificationSha256:sha256,evidenceSha256:proof.evidenceSha256};
    observations.push('matching-isolated-promotion-return-and-single-delivery');
  } catch (error) {
    blockers.push(failure==='qualification-or-sidecars-invalid' && error.code==='ENOENT'
      ? 'qualification-or-sidecars-missing' : failure);
  }

  // Existing v2 evidence covers a specific business write and rollback. It
  // neither certifies every reader nor sets a public freshness policy.
  blockers.push('all-reader-write-and-socket-compatibility-unproven',
    'unchanged-permissions-audit-and-effects-unproven','single-worker-through-live-transition-unproven',
    'current-data-files-and-effects-return-unproven','fresh-independent-backup-for-this-release-unproven',
    'dual-host-overlap-capacity-and-retention-unproven','evidence-freshness-policy-missing',
    'public-api-admission-authority-missing');
  return {...result,route:'blocked'};
}
