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
const serving='f0957f6366df809c5e1ef52571d3385f98a383c9';
const base='878589cc63b03c5e58fa3f6915930824123fb244';
const green='8c6ce6496992fede2fdf7d58ec88a0a7c777f1c4';
const installed='7170ca3b62a0d2486d24186e66ead2da5bb05fce';
function review() {
  const git=candidateGit(root);
  const refs={'refs/heads/main':serving,'refs/heads/codex/bg-current-catalog-base':base,
    'refs/heads/codex/bg-current-catalog-green':green};
  const published=execFileSync('git',['ls-remote','--heads','origin',...Object.keys(refs)],
    {cwd:root,encoding:'utf8',timeout:45000}).trim().split(/\r?\n/);
  assert.deepEqual(published.sort(),Object.entries(refs).map(([k,v])=>v+'\t'+k).sort());
  for(const [from,to] of [[serving,base],[base,green]]) {
    git('merge-base','--is-ancestor',from,to);
    for(const dir of ['backend/prisma','deploy']) {
      assert.equal(git('rev-parse',from+':'+dir),git('rev-parse',to+':'+dir));
    }
    assert.equal(git('ls-tree',to,'--','apps/sabalan-inquiry'),'');
  }
  assert.equal(git('rev-parse',base+':backend'),git('rev-parse',green+':backend'));
  const check=(api,candidate)=>reviewErpFleet(root,{api,browser:api,worker:api,candidate,retainedApis:[]});
  const first=check(serving,base), second=check(base,green);
  assert.equal(first.route,'protected-maintenance');
  assert.equal(second.route,'private-qualification-only');
  assert.equal(second.source.reason,'same-runtime-first-pair');
  assert.ok([first,second].every(r=>!r.productionAdmission && r.schema.every(s=>s.classification==='unchanged')));
  const migration=reviewMigrationFleet(root,{api:base,worker:base,candidate:green,retainedApis:[]});
  assert.equal(migration.route,'no-migration');
  assert.equal(migration.onlineMutation,false);
  assert.equal(migration.after.count,556);
  const ledger=migration.after.sha256;
  const [arm,worker,holds]=process.argv.slice(2);
  assert.equal(process.argv.length,5);
  for(const id of [arm,worker,holds]) assert.match(id,/^[a-f0-9]{64}$/);
  const live=armed(serving,arm);
  assert.equal(live.activeSha256,worker);
  assert.deepEqual(live.release.heldBuyerSms,{count:3,sha256:holds});
  assert.equal(catalog(live,installed),ledger);
  assert.deepEqual(armed(serving,arm),live);
  return {format:'sabalan-runtime-source-review/v1',productionAdmission:false,onlineDdl:false,
    serving,base,green,arm,worker,holds,ledger,migrations:556,inquiry:'absent',
    baselineRoute:first.route,pairRoute:second.route,backendTree:second.source.backendTree,
    proposedReturn:second.rollback,liveApiPair:false};
}

try { console.log(JSON.stringify(review())); }
catch(error) {
  const frame=error.stack?.match(/erp-(?:runtime-source-review|first-pair)\.mjs:\d+:\d+/);
  console.error('ERP_RUNTIME_REVIEW_INCONCLUSIVE',frame?.[0] ?? 'input');
  process.exitCode=1;
}
