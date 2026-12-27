// Compare the published runtime transition to the serving native database.
// This can reject a proposed release. It never grants release or DDL admission.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {reviewMigrationFleet} from './erp-migration-review.mjs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {armed,catalog} from './erp-first-pair.mjs';
import {candidateGit} from './erp-blue-green-candidate.mjs';
import {reviewErpFleet} from './erp-fleet-review.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const main='bee8652d8626c5e7c2613133c3c828ac7624edd4';
const base='c7cc8358d2a742f1d1623508d14060eabdbc0585';
const green='0607764cfee13baed3ee7638acd966e5e711daaf';
const installed='b06c61cdbe56848e02badf431878686dd5a68ebf';
function review() {
  const git=candidateGit(root);
  const refs={'refs/heads/main':main,'refs/heads/ferpheri':main,
    'refs/heads/codex/bg-558-paper-base':base,'refs/heads/codex/bg-558-paper-green':green};
  const names=Object.keys(refs);
  const remote=execFileSync('git',['remote','get-url','origin'],{cwd:root,encoding:'utf8'}).trim();
  assert.equal(remote,'https://github.com/Mahaan-Amr/sabalanerp.git');
  // One read of all four refs. Reject API errors, missing branches and non-commit targets.
  const aliases=names.map((name,i)=>'r'+i+':ref(qualifiedName:'+JSON.stringify(name)+'){name prefix target{ __typename oid }}');
  const query='query { repository(owner:"Mahaan-Amr",name:"sabalanerp"){nameWithOwner '+aliases.join(' ')+' } }';
  const reply=JSON.parse(execFileSync('gh',['api','--hostname','github.com','graphql','-F','query=@-'],
    {cwd:root,encoding:'utf8',timeout:45000,input:query}));
  assert.equal(reply.errors,undefined);
  const repo=reply.data.repository;
  assert.equal(repo.nameWithOwner,'Mahaan-Amr/sabalanerp');
  const published=names.map((name,i)=>{
    const row=repo['r'+i];
    assert.equal(row.prefix+row.name,name);
    assert.equal(row.target.__typename,'Commit');
    return row.target.oid+'\t'+name;
  });
  assert.deepEqual(published.sort(),Object.entries(refs).map(([k,v])=>v+'\t'+k).sort());
  git('merge-base','--is-ancestor',main,base);
  git('merge-base','--is-ancestor',base,green);
  for(const commit of [base,green]) {
    assert.equal(git('ls-tree',commit,'--','apps/sabalan-inquiry'),'');
  }
  for(const dir of ['backend','backend/prisma','deploy']) {
    assert.equal(git('rev-parse',base+':'+dir),git('rev-parse',green+':'+dir));
  }
  const fleet={api:base,browser:base,worker:base,candidate:green,retainedApis:[]};
  const pair=reviewErpFleet(root,fleet);
  assert.equal(pair.route,'private-qualification-only');
  assert.equal(pair.source.reason,'same-runtime-first-pair');
  assert.ok(!pair.productionAdmission && pair.schema.every(s=>s.classification==='unchanged'));
  const migration=reviewMigrationFleet(root,{api:base,worker:base,candidate:green,retainedApis:[]});
  assert.equal(migration.route,'no-migration');
  assert.equal(migration.onlineMutation,false);
  assert.equal(migration.after.count,558);
  const ledger=migration.after.sha256;
  assert.equal(ledger,'10c11e96e950fe14640bbadd075ac51dfb1c261cf2bc2d4c01d74766df9b69d6');
  const predecessor='d641446529dbdae284727b0f813492dc1ef17e1b';
  const step=reviewMigrationFleet(root,{api:predecessor,worker:predecessor,candidate:base,retainedApis:[]});
  assert.equal(step.route,'protected-maintenance');
  assert.equal(step.onlineMutation,false);
  assert.equal(step.productionAdmission,false);
  if(process.argv.length===3 && process.argv[2]==='--published-only') {
    return {format:'sabalan-published-paper-comparison/v1',productionAdmission:false,
      onlineDdl:false,observedHost:false,predecessor,base,green,ledger,
      toBase:step.route,toGreen:migration.route,pairRoute:pair.route};
  }
  assert.equal(process.argv.length,5);
  const [arm,worker,holds]=process.argv.slice(2);
  assert.equal(process.argv.length,5);
  for(const id of [arm,worker,holds]) assert.match(id,/^[a-f0-9]{64}$/);
  const live=armed(base,arm);
  assert.equal(live.activeSha256,worker);
  assert.deepEqual(live.release.heldBuyerSms,{count:3,sha256:holds});
  assert.equal(catalog(live,installed),ledger);
  assert.deepEqual(armed(base,arm),live);
  return {format:'sabalan-runtime-source-review/v1',productionAdmission:false,onlineDdl:false,
    serving:base,base,green,arm,worker,holds,ledger,migrations:558,inquiry:'absent',
    pairRoute:pair.route,backendTree:pair.source.backendTree,
    proposedReturn:pair.rollback,liveApiPair:false};
}

try { console.log(JSON.stringify(review())); }
catch(error) {
  const frame=error.stack?.match(/erp-(?:runtime-source-review|first-pair)\.mjs:\d+:\d+/);
  console.error('ERP_RUNTIME_REVIEW_INCONCLUSIVE',frame?.[0] ?? 'input');
  process.exitCode=1;
}
