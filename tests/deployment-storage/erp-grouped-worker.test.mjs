import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {reviewMigration} from '../../deploy/scripts/erp-migration-review.mjs';

import {assessSmsWorkerCompatibility} from '../../deploy/scripts/erp-sms-worker-compatibility.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const resolve=ref=>execFileSync('git',['rev-parse','--verify',ref],{cwd:root,encoding:'utf8'}).trim();
const baseline='c7cc8358d2a742f1d1623508d14060eabdbc0585';
const grouped={count:561,sha256:'9658ba17597e635e2648b6c81ce4185cf6513dbf10aeddde87b5cb77fdb0ff22'};
const paper={count:558,sha256:'10c11e96e950fe14640bbadd075ac51dfb1c261cf2bc2d4c01d74766df9b69d6'};

test('Paper to grouped departures requires three ordered steps and independent protected admission',()=>{
  const {report}=reviewMigration(root,baseline,resolve('HEAD'));
  assert.equal(report.route,'protected-maintenance');
  assert.equal(report.stopBeforeMutation,true);
  assert.equal(report.publicMigrationAuthorized,false);
  assert.equal(report.productionAdmission,false);
  assert.equal(report.onlineMutation,false);
  const {before,after,steps}=report.sourceTransition;
  assert.deepEqual(before,paper);
  assert.deepEqual(after,grouped);
  assert.deepEqual(steps.map(s=>s.migration),[
    '20261228131500_project_return_measurement_modes','20261228170000_sms_tracking',
    '20261230160000_multiple_loadings_per_admission',
  ]);
  assert.deepEqual(report.sourceTransition.privateExecutor,{
    backendTree:resolve('HEAD:backend'),pending:steps.map(step=>step.migration),
    releaseSetSha256:'f03a776e97d4275b5156e58a8ac71195a331ccb3312441a004d621cd620ea573',hostAdmission:false,
  });
  assert.deepEqual(steps[0].before,paper);
  assert.deepEqual(steps[0].after,steps[1].before);
  assert.deepEqual(steps[1].after,steps[2].before);
  assert.deepEqual(steps[2].after,grouped);
  assert.equal(steps[2].sqlSha256,'26447b978b3bde7c18a32882d07b2ca9feb54a240e10c23c66e97cae028c1213');
});

function cut(action) {
  const rollback=action==='rollback';
  const sha=n=>String(n).padStart(64,'0');
  const source={commit:resolve('HEAD'),tree:resolve('HEAD^{tree}'),backendTree:resolve('HEAD:backend')};
  const image='sha256:'+sha(40);
  const request={action,source,image,cutSha256:sha(20)};
  const database={system:'123',sourceOid:'456'};
  const active={format:'sabalan-sms-native-observation/v1',database,claimSha256:sha(11),processSha256:sha(12),
    commit:rollback?source.commit:baseline,terminalSha256:null,controlLock:{device:'102',inode:'99'}};
  const observation=rollback?{...active}:{...active,processSha256:sha(13),terminalSha256:sha(14)};
  const owner={...observation,image:rollback?image:'sha256:'+sha(41),listeningSha256:active.processSha256,
    role:'standalone',closedSequence:5,drainSha256:sha(15),descendantClosureSha256:sha(16),
    sqlQuietSha256:sha(17),lockReleaseSha256:sha(18)};
  const heldBuyerSms={count:3,sha256:sha(26)};
  const snapshot={count:4,sha256:sha(27)};
  const queues={database,preActivation:{buyer:snapshot,delivery:snapshot,cancellation:snapshot,hiring:snapshot},
    unknown:snapshot,effects:snapshot,heldBuyerSms,heldUnknown:heldBuyerSms,sending:0,submitting:0,
    eligiblePreActivation:0,eligibleUnknown:0,eligibleHeld:0,eligibleAtAttemptLimit:0};
  const activationMicros='1798000000000000';
  const manifest={image,source,artifactManifestSha256:sha(32)};
  const evidence={
    manifest,qualification:{...manifest,action,ledger:grouped,activationMicros,maxAttempts:5,
      queueIsolationSha256:sha(33),currentDataReturnSha256:sha(34)},incident:{heldBuyerSms},
    before:{...queues,sequence:3,ledger:rollback?grouped:paper,activationId:rollback?1:null,
      activationMicros:rollback?activationMicros:null,workerSha256:active.claimSha256},
    after:{...queues,sequence:7,activationSequence:6,activationMicros,activationId:1,ledger:grouped,
      workerSha256:rollback?active.claimSha256:null},
    native:{active,observation,activeSequence:1,drainedSequence:2,observedSequence:rollback?8:4},
    supervisor:{sequence:9,owners:rollback?[owner]:[],retired:rollback?undefined:owner,
      peakOwners:1,pendingStarts:0,startsDuringCut:0,ownershipChanges:rollback?0:1,
      controlLockSha256:sha(35),ownershipHistorySha256:sha(36)},
  };
  Object.values(evidence).forEach((row,i)=>Object.assign(row,{cutSha256:request.cutSha256,receiptSha256:sha(i+1)}));
  return {request,evidence};
}

for (const action of ['handoff','rollback']) {
  test('grouped '+action+' requires a reviewed source, exact ledger and undisturbed worker cut',()=>{
    const {request,evidence}=cut(action);
    const review=assessSmsWorkerCompatibility(request,evidence);
    assert.deepEqual(review.conflicts,[]);
    assert.equal(review.status,'independent-admission-required');
    assert.equal(review.productionAdmission,false);
    assert.equal(review.workerStartAllowed,false);
    assert.equal(review.onlineMutation,false);
    for (const change of [
      (r,e)=>{delete r.source;delete e.manifest.source;delete e.qualification.source;},
      r=>{r.source.backendTree='96042a381524654adaa19fd05b3b4653a8952421';},
      (r,e)=>{e.after.ledger.sha256='a'.repeat(64);},
      (r,e)=>{e.before.ledger={count:560,sha256:'5535053d0dc2a441ef523e00abb8100cf9033eeec4ea56c193b1922af930a1a4'};},
      (r,e)=>{e.supervisor.peakOwners=2;},
      (r,e)=>{e.after.eligibleHeld=1;},
      (r,e)=>{e.after.activationMicros='1798000000001000';},
      (r,e)=>{e.native.observedSequence=1;},
      (r,e)=>{e.qualification.receiptSha256=e.manifest.receiptSha256;},
    ]) {
      const {request:r,evidence:e}=structuredClone({request,evidence});
      change(r,e);
      assert.equal(assessSmsWorkerCompatibility(r,e).status,'blocked',String(change));
    }
  });
}
