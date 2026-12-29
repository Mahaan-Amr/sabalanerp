import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {reviewErpFleet} from '../../deploy/scripts/erp-fleet-review.mjs';

test('a clean browser diff cannot hide drift from the worker or a retained API', t => {
  const repository = mkdtempSync(join(tmpdir(), 'erp-fleet-'));
  t.after(() => rmSync(repository, {recursive:true, force:true}));
  const git = (...args) => execFileSync('git', ['-c','user.name=Test','-c','user.email=test@example.com',
    '-c','core.autocrlf=false', ...args], {cwd:repository, encoding:'utf8'}).trim();
  const commit = files => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repository,file)), {recursive:true});
      writeFileSync(join(repository,file),text);
    }
    git('add','-A');
    git('commit','-qm','fixture');
    return git('rev-parse','HEAD');
  };
  git('init','-q');
  const schema = 'backend/prisma/schema.prisma';
  const old = commit({[schema]:'model Item { id Int @id }',
    'backend/prisma/migrations/20260101000000_base/migration.sql':'CREATE TABLE "Item" ("id" INTEGER PRIMARY KEY);',
    'backend/src/index.ts':'// worker', 'deploy/scripts/operator.mjs':'// controller', 'frontend/src/app/page.tsx':'// old'});
  const blue = commit({[schema]:'model Item { id Int @id \n note String? }'});
  const green = commit({'frontend/src/app/page.tsx':'// new'});
  const input = {browser:blue, api:blue, worker:blue, candidate:green, retainedApis:[]};
  const review = overrides => reviewErpFleet(repository,{...input,...overrides});
  const result = review({});
  assert.equal(result.route,'private-qualification-only');
  assert.equal(result.productionAdmission,false);
  assert.equal(result.rollback.api,blue);
  assert.equal(result.rollback.database,'retain-current');
  assert.equal(result.rollback.worker,blue);
  for (const delta of [{worker:old},{api:old},{retainedApis:[old]}]) {
    const blocked = review(delta);
    assert.equal(blocked.route,'protected-maintenance');
    assert.ok(blocked.schema.some(row=>row.servingCommit===old && row.classification!=='unchanged'));
    assert.equal(blocked.rollback,null);
  }
  // A later paired release must restore the prior API, not the standalone worker.
  const next = commit({'frontend/src/app/page.tsx':'// later'});
  const pair = {browser:green,api:green,worker:blue,candidate:next,retainedApis:[blue]};
  const paired = review(pair);
  assert.equal(paired.route,'private-qualification-only');
  assert.equal(paired.rollback.api,green);
  assert.equal(paired.rollback.worker,blue);
  assert.equal(review({...pair,retainedApis:[next]}).route,'protected-maintenance');
  const runtime = commit({'backend/src/index.ts':'// different worker semantics'});
  const last = commit({'frontend/src/app/page.tsx':'// latest'});
  const unsafe = review({browser:runtime,api:runtime,worker:blue,candidate:last,retainedApis:[blue]});
  assert.ok(unsafe.blockers.includes('worker-compatibility-review'));
  assert.ok(unsafe.blockers.includes('retained-api-review'));
  assert.equal(unsafe.rollback,null);
  assert.throws(()=>review({retainedApis:undefined}));
  assert.throws(()=>review({api:'HEAD'}));
});
