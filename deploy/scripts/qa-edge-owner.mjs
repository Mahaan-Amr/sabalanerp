import assert from 'node:assert/strict';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {observeQaErpRuntime,qaPrivateFile} from './erp-edge-qa-runtime.mjs';
import {assertLock} from './maintenance-image-selection.mjs';

export function verifiedOwner(rows,ids) {
  assert.equal(ids.length,6);
  assert.equal(new Set(ids).size,6);
  assert.deepEqual(rows,ids.map((id,i)=>({
    id,owner:'synthetic-maintenance',closed:true,verified:true,
    phase:i===5?'SYNTHETIC_RUNTIME_VERIFIED':'SYNTHETIC_MIGRATIONS_VERIFIED',
  })));
  return rows[0].owner;
}

// This one frozen QA environment predates the mandatory DEPLOYMENT_OWNER
// entry. No runtime override, production fallback or new lease authority.
function identify(repository,envFile,root) {
  assert.equal(repository,'/opt/sabalanerp');
  assert.equal(envFile,'/srv/sabalanerp-qa/ui-558.env');
  assertLock(repository);
  const qa=observeQaErpRuntime(repository,envFile,{syntheticFixture:true});
  assert.equal(qa.target.qaPlanSha256,'6b84119c30900a817962e76c2623b6f6ad2eb8fe483f1a201e60c27ee9fbebae');
  assert.equal(qa.plan.applicationCommit,'c7cc8358d2a742f1d1623508d14060eabdbc0585');
  assert.doesNotMatch(fs.readFileSync(envFile,'utf8'),/^DEPLOYMENT_OWNER=/m);
  const handoff=JSON.parse(qaPrivateFile(root+'/synthetic-handoff/complete.json',
    'f80c2c80c6acace6c36f5b2bd3e368de720e14c3a0a7fe73ece99167ce6674cc',65536));
  const result=JSON.parse(qaPrivateFile(root+'/deploy-20261228T072525Z-c44f5180c5c67c29-release-terminal-readback.json',
    '960f8c7eacb596cae4748aaa13b2b95fc1355c74984129d7a46400516a7f6a8c',65536));
  assert.equal(result.phase,'SYNTHETIC_RUNTIME_VERIFIED');
  assert.ok(result.readback && !result.releaseAdmission && !handoff.releaseAdmission);
  const rows=JSON.parse(qa.sql(`BEGIN READ ONLY;
    SELECT json_agg(json_build_object('id',id,'owner',owner,'phase',phase,
      'closed',"activeKey" IS NULL AND "completedAt" IS NOT NULL,
      'verified',"checkpointJson"->>'remoteVerified'='true' AND "checkpointJson"->>'restoreVerified'='true')
      ORDER BY "startedAt") FROM deployment_operations;
    ROLLBACK;`));
  assertLock(repository);
  return verifiedOwner(rows,[...handoff.stages.map(s=>s.operation),result.operation]);
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {
    assert.equal(process.argv.length,5);
    process.stdout.write(identify(...process.argv.slice(2)));
  } catch {
    console.error('QA_EDGE_OWNER_UNPROVEN');
    process.exitCode=1;
  }
}
