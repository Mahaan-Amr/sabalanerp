import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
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

const rollbackId='deploy-20261228T075426Z-caca19d07bd868e8-release';
export function verifiedRestoredOwner(rows,ids,oid) {
  assert.equal(oid,'154723');
  const owner=verifiedOwner(rows.slice(0,-1),ids);
  // The restored operation has no checkpoint JSON. Verify its actual
  // archived rollback report, journal and retained pair separately.
  assert.deepEqual(rows.at(-1),{id:rollbackId,phase:'ROLLED_BACK',closed:true,owner,verified:null});
  return owner;
}

function archive(file,digest) {
  assert.equal(fs.realpathSync(file),file);
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try {
    const st=fs.fstatSync(fd);
    assert.ok(st.isFile() && st.uid===0 && st.nlink===1 && (st.mode&0o777)===0o600 && st.size<8388608);
    const data=fs.readFileSync(fd);
    assert.equal(createHash('sha256').update(data).digest('hex'),digest);
    return data.toString('utf8');
  } finally {fs.closeSync(fd);}
}

// This one frozen QA environment predates the mandatory DEPLOYMENT_OWNER
// entry. No runtime override, production fallback or new lease authority.
async function identify(repository,envFile,root) {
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
  const report=JSON.parse(archive(root+'/'+rollbackId+'.rollback.json',
    'f248f6ad92006ae0bf98b0acfe5014c6de98b2b176b1733d2b8684c0ae326caf'));
  assert.equal(report.deploymentId,rollbackId);
  assert.equal(report.mode,'ROLLBACK');
  assert.equal(report.targetCommit,qa.plan.applicationCommit);
  assert.ok(report.gates.length && report.gates.every(g=>g.passed===true));
  const last=JSON.parse(archive(root+'/'+rollbackId+'.journal.jsonl',
    '0c5bf17790e4ab34422d0a0e793d45483a5da4b1fb8781f063aae3dfa0591863').trim().split('\n').at(-1));
  assert.equal(last.deploymentId,rollbackId);
  assert.equal(last.phase,'ROLLED_BACK');
  assert.equal(last.event,'deployment-finished');
  const {assertRetainedCheckpointPairs}=await import('../../scripts/deployment-storage.mjs');
  await assertRetainedCheckpointPairs('/var/lib/docker/volumes/sabalanerp_backend_recovery/_data/packages',
    '/srv/sabalanerp-qa/remote',{minimum:2});
  for(const directory of ['/var/lib/docker/volumes/sabalanerp_backend_recovery/_data/packages',
    '/srv/sabalanerp-qa/readback/'+report.releaseId]) {
    const file=directory+'/'+rollbackId+'.sabrec';
    const st=fs.lstatSync(file);
    assert.ok(st.isFile() && st.size===496535 && fs.realpathSync(file)===file);
    assert.equal(createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
      'b52980bb0511fd880e4936726f09176be2f5b38c224f415809dbfd21d51cc2d1');
  }
  const oid=qa.sql('BEGIN READ ONLY;SELECT oid FROM pg_database WHERE datname=current_database();ROLLBACK;');
  assertLock(repository);
  return verifiedRestoredOwner(rows,[...handoff.stages.map(s=>s.operation),result.operation],oid);
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {
    assert.equal(process.argv.length,5);
    process.stdout.write(await identify(...process.argv.slice(2)));
  } catch {
    console.error('QA_EDGE_OWNER_UNPROVEN');
    process.exitCode=1;
  }
}
