import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const cli = fileURLToPath(new URL('../../deploy/scripts/erp-data-qualification.mjs', import.meta.url));
const sha = value => createHash('sha256').update(value).digest('hex');
const schema = 'backend/prisma/schema.prisma';
const model = 'model Orders {\n  id Int @id\n}\n';
const api = 'backend/src/routes/orders.ts';

function fixture(t) {
  const repo = mkdtempSync(path.join(tmpdir(), 'erp-data-'));
  t.after(() => rmSync(repo, {recursive:true, force:true}));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com',
    '-c', 'core.autocrlf=false', ...args], {cwd:repo, encoding:'utf8'}).trim();
  git('init', '-q');
  function commit(files) {
    for (const [file, value] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(repo, file)), {recursive:true});
      writeFileSync(path.join(repo, file), value);
      git('add', '--', file);
    }
    git('commit', '-qm', 'change');
    return git('rev-parse', 'HEAD');
  }
  const servingCommit = commit({[api]:'v1', [schema]:model});
  function plan(candidateCommit, changes={}, pin) {
    const raw = JSON.stringify({format:'erp-data-review/v1', servingCommit, candidateCommit, stage:'api',
      supportedClients:'all', writes:'bidirectional', worker:'serving-only', ...changes});
    const file = path.join(repo, 'review.json');
    writeFileSync(file, raw);
    return JSON.parse(execFileSync(process.execPath, [cli, repo, servingCommit, candidateCommit, file, pin ?? sha(raw)],
      {encoding:'utf8', stdio:'pipe'}));
  }
  return {commit, plan, servingCommit};
}

test('private API plan pins both commits, keeps one owner and preserves acknowledged writes on rollback', t => {
  const {commit, plan, servingCommit} = fixture(t);
  const target = commit({[api]:'v2'});
  const result = plan(target);
  assert.equal(result.route, 'private-data-qualification');
  assert.equal(result.productionAdmission, false);
  assert.equal(result.workerOwner, servingCommit);
  assert.deepEqual(result.rollback, {code:servingCommit, database:'retain-current', files:'retain-current'});
  assert.equal(plan(target, {worker:'both'}).route, 'protected-maintenance');
  assert.equal(plan(target, {writes:'forward'}).route, 'protected-maintenance');
  assert.equal(plan(target, {servingCommit:target}).route, 'protected-maintenance');
  assert.throws(() => plan(target, {}, '0'.repeat(64)));
});

const migration = '20261215000000_expand_orders';
const sqlFile = 'backend/prisma/migrations/' + migration + '/migration.sql';
const sql = 'ALTER TABLE "Orders" ADD COLUMN "externalId" TEXT;\n';
const expanded = model.replace('}', '  externalId String?\n}');
test('expansion pairs one nullable Prisma field with exact new DDL and defers contract', t => {
  const {commit, plan} = fixture(t);
  const target = commit({[schema]:expanded, [sqlFile]:sql});
  const review = {stage:'expand'};
  const result = plan(target, review);
  assert.equal(result.route, 'private-data-qualification');
  assert.deepEqual(result.expansion, {migration, sqlSha256:sha(sql), lockTimeoutMs:1000, statementTimeoutMs:5000});
  assert.equal(plan(target, {stage:'contract'}).route, 'protected-maintenance');
  assert.equal(plan(target).route, 'protected-maintenance');
  const mismatch = commit({[schema]:expanded.replace('String?', 'String')});
  assert.equal(plan(mismatch, review).route, 'protected-maintenance');
  const unsafe = commit({[schema]:expanded, [sqlFile]:sql+'DROP TABLE "Orders";'});
  assert.equal(plan(unsafe, review).route, 'protected-maintenance');
});

test('backfill precedes activation and physical contraction requires a separate maintenance release', t => {
  const {commit, plan} = fixture(t);
  const target = commit({[schema]:expanded, [sqlFile]:sql});
  const result = plan(target, {stage:'expand'});
  assert.deepEqual(result.stages.map(step => step.phase), ['expand', 'backfill', 'activate', 'contract']);
  assert.equal(result.stages[1].maxRowsPerTransaction, 200);
  assert.equal(result.stages[2].requires, 'reconciled-backfill-and-bidirectional-writes');
  assert.equal(result.stages[3].route, 'protected-maintenance');
  const unrelated = commit({'backend/src/index.ts':'start worker'});
  assert.equal(plan(unrelated, {stage:'expand'}).route, 'protected-maintenance');
});
