import test from 'node:test';
import assert from 'node:assert/strict';
import {checkEnrollmentScope, checkEnrollmentContinuity, collectEnrollmentReview} from '../deploy/scripts/biometric-enrollment-review.mjs';

const h = n=>String(n).repeat(64);
function scope(kind) {
  const identity = {deploymentId:'deploy-live',releaseId:'live',targetCommit:'a'.repeat(40),
    databaseOid:'1234',systemIdentifier:'123456789'};
  const m = {...identity,format:'sabalan-biometric-installation-mandate/v1',target:'production',
    commands:['verify-enrollment'],approved:true,validFrom:100,validUntil:90000,approvalSha256:h(1),
    maintenanceSha256:h(2),rollbackReleaseSetSha256:h(3),rollbackInventory:h(4),
    enrollmentAuthorization:{approved:true,admissions:{carrier:h(5),deployment:h(6)}}};
  const r = {...identity,format:'sabalan-biometric-review/v1',kind,operationId:h(7),
    command:'verify-enrollment',phase:'GATES_PASSED',action:'checkpoint',generation:1,
    leaseExpiresAt:81000,recoveryReference:h(8),journalAnchor:h(9),heartbeat:h(0)};
  return {r,m};
}

test('the two GATES_PASSED decisions need separate fresh root authorization',()=>{
  for (const kind of ['carrier','deployment']) {
    const {m,r} = scope(kind);
    assert.deepEqual(checkEnrollmentScope(m,r,200),{validUntil:81000,independentAdmission:m.enrollmentAuthorization.admissions[kind]});
    for (const changed of [{generation:2},{phase:'TRAFFIC_OPENED'},{command:'verify'},{kind:'compose'},
      {databaseOid:'987'},{leaseExpiresAt:30200},{action:'add'},{deploymentId:'deploy-other'}])
      assert.throws(()=>checkEnrollmentScope(m,{...r,...changed},200));
    assert.throws(()=>checkEnrollmentScope({...m,commands:[]},r,200));
    m.enrollmentAuthorization.admissions.carrier=h(6);
    assert.throws(()=>checkEnrollmentScope(m,r,200));
  }
});

test('enrollment preserves original holder and staged API but replaces the staged Worker',()=>{
  const before = {pid:33,birth:'1.000000',fleet:[{service:'backend',container:h(4)},{service:'api',container:h(5)}]};
  const live = structuredClone(before);
  live.fleet[0].container=h(6);
  live.fleet.reverse();
  checkEnrollmentContinuity(before,live);
  for (const edit of [v=>v.pid++,v=>v.birth='1.000001',v=>v.fleet[1].container=h(4),
    v=>v.fleet[0].container=h(7),v=>v.fleet.push(v.fleet[0])]) {
    const current=structuredClone(live);
    edit(current);
    assert.throws(()=>checkEnrollmentContinuity(before,current));
  }
});

test('rejects untrusted selectors before opening custody',async()=>{
  for(const [id,kind] of [['../','carrier'],[h(1),'registration'],[h(1),'initial']])
    await assert.rejects(collectEnrollmentReview(id,kind),/ENROLLMENT_REVIEW_UNPROVEN/);
});

test('the admin observation only projects healthy reader facts, excluding private fields',async()=>{
  const {enrollmentReader,observeEnrollment}=await import('../deploy/scripts/biometric-enrollment-observation.mjs');
  const row={Id:h(3),Image:'sha256:'+h(4),Config:{Env:['PRIVATE=sentinel'],Labels:{
    'com.docker.compose.service':'backend','com.docker.compose.project':'sabalanerp',
    'com.docker.compose.oneoff':'False',private:'sentinel'}},State:{Status:'running',Error:'',
    Health:{Status:'healthy',Log:['sentinel']}},Mounts:[{Type:'bind',Source:'/var/lib/sabalanerp/biometric-registry',
    Destination:'/run/sabalan-biometric-registry',RW:false,Propagation:'rprivate'}]};
  const facts=enrollmentReader(row);
  assert.equal(facts.readOnly,true);
  assert.equal(facts.role,'standalone');
  assert.equal(JSON.stringify(facts).includes('sentinel'),false);
  row.Mounts[0].RW=true;
  assert.throws(()=>enrollmentReader(row));
  await assert.rejects(observeEnrollment({command:'verify'}),/ENROLLMENT_OBSERVATION_UNPROVEN/);
});
