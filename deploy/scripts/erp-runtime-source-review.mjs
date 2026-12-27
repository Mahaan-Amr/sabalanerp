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
const main='1d4b28935b46602b371aebf5052606ee98c5f66b';
const base='d641446529dbdae284727b0f813492dc1ef17e1b';
const green='6a17504294512786b017ca017743cd3392e31051';
const installed='05343ff97d45230aba0289b8cb017f352935a4e3';
function review() {
  const git=candidateGit(root);
  const refs={'refs/heads/main':main,'refs/heads/ferpheri':main,
    'refs/heads/codex/bg-day-completion':base,'refs/heads/codex/bg-day-green':green};
  const published=execFileSync('git',['ls-remote','--heads','origin',...Object.keys(refs)],
    {cwd:root,encoding:'utf8',timeout:45000}).trim().split(/\r?\n/);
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
  assert.equal(migration.after.count,557);
  const ledger=migration.after.sha256;
  const [arm,worker,holds]=process.argv.slice(2);
  assert.equal(process.argv.length,5);
  for(const id of [arm,worker,holds]) assert.match(id,/^[a-f0-9]{64}$/);
  const live=armed(base,arm);
  assert.equal(live.activeSha256,worker);
  assert.deepEqual(live.release.heldBuyerSms,{count:3,sha256:holds});
  assert.equal(catalog(live,installed),ledger);
  assert.deepEqual(armed(base,arm),live);
  return {format:'sabalan-runtime-source-review/v1',productionAdmission:false,onlineDdl:false,
    serving:base,base,green,arm,worker,holds,ledger,migrations:557,inquiry:'absent',
    pairRoute:pair.route,backendTree:pair.source.backendTree,
    proposedReturn:pair.rollback,liveApiPair:false};
}

try { console.log(JSON.stringify(review())); }
catch(error) {
  const frame=error.stack?.match(/erp-(?:runtime-source-review|first-pair)\.mjs:\d+:\d+/);
  console.error('ERP_RUNTIME_REVIEW_INCONCLUSIVE',frame?.[0] ?? 'input');
  process.exitCode=1;
}
