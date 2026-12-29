import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {inspectSchemaCompatibility} from '../../deploy/scripts/erp-schema-compatibility.mjs';

const schema = 'backend/prisma/schema.prisma';
const initial = 'model Item {\n  id Int @id\n  @@map("items")\n}\n';
const history = 'backend/prisma/migrations/20260101000000_base/migration.sql';
const migration = 'backend/prisma/migrations/20260201000000_note/migration.sql';
const expanded = initial.replace('  @@', '  note String?\n  @@');
const sql = 'ALTER TABLE "items" ADD COLUMN "note" TEXT;\n';

function fixture(t) {
  const repository = mkdtempSync(join(tmpdir(), 'erp-schema-'));
  t.after(() => rmSync(repository, {recursive:true, force:true}));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Codex', '-c', 'user.email=codex@localhost',
    '-c', 'core.autocrlf=false', ...args], {cwd:repository, encoding:'utf8'}).trim();
  function commit(files) {
    for (const [file, contents] of Object.entries(files)) {
      const target = join(repository, file);
      mkdirSync(dirname(target), {recursive:true});
      if (contents === null) rmSync(target);
      else writeFileSync(target, contents);
    }
    git('add', '-A');
    git('commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  }
  git('init', '-q');
  const base = commit({[schema]:initial, [history]:'CREATE TABLE "items" ("id" INTEGER PRIMARY KEY);'});
  const inspect = candidate => inspectSchemaCompatibility(repository, base, candidate);
  return {repository, base, commit, inspect, git};
}

test('reads exact committed schema and history independently of checkout edits', t => {
  const {repository, base, commit, inspect, git} = fixture(t);
  const next = commit({'backend/src/index.ts':'// API only'});
  writeFileSync(join(repository, schema), 'dirty');
  assert.throws(() => inspect('HEAD'), /EXACT_COMMITS_REQUIRED/);
  assert.throws(() => inspect(git('rev-parse', 'HEAD^{tree}')), /COMMIT_INVALID/);
  const report = inspect(next);
  assert.equal(report.servingCommit, base);
  assert.equal(report.candidateCommit, next);
  assert.equal(report.classification, 'unchanged');
  assert.equal(report.productionAdmission, false);
});

test('nullable addition requires independent proof and stays in protected maintenance', t => {
  const {commit, inspect, base} = fixture(t);
  const report = inspect(commit({[schema]:expanded, [migration]:sql}));
  assert.equal(report.classification, 'nullable-addition');
  assert.equal(report.route, 'protected-maintenance');
  assert.equal(report.productionAdmission, false);
  assert.deepEqual(report.addition, {table:'items', column:'note', type:'TEXT'});
  assert.deepEqual(report.requiredEvidence, [
    'serving-reader', 'candidate-reader', 'serving-writer', 'candidate-writer',
    'bounded-ddl-locks', 'rollback-preserves-acknowledged-writes',
  ]);
  assert.deepEqual(report.rollback, {code:base, database:'retain-current'});
});

test('history edits, removal and out-of-order inserts override nullable classification', t => {
  const {commit, inspect} = fixture(t);
  const old = migration.replace('202602', '202501');
  const inserted = commit({[schema]:expanded, [old]:sql});
  const edited = commit({[old]:null, [migration]:sql, [history]:'-- edited'});
  const deleted = commit({[history]:null});
  for (const id of [inserted, edited, deleted]) {
    const report = inspect(id);
    assert.equal(report.classification, 'history-changed');
    assert.equal(report.route, 'protected-maintenance');
  }
});

test('incompatible DDL is distinct from incomplete or ambiguous evidence', t => {
  const {commit, inspect} = fixture(t);
  for (const [statement, expected] of [
    ['ALTER TABLE "items" DROP COLUMN "id";', 'incompatible'],
    [sql.replace('TEXT;', 'TEXT NOT NULL;'), 'incompatible'],
    [sql.replace('TEXT;', "TEXT DEFAULT 'x';"), 'uncertain'],
    [sql.replace('items', 'Item'), 'uncertain'],
    [sql.replace('TEXT', 'BOOLEAN'), 'uncertain'],
    [sql + 'SELECT 1;', 'uncertain'],
    [null, 'uncertain'],
  ]) {
    const report = inspect(commit({[schema]:expanded, [migration]:statement}));
    assert.equal(report.classification, expected, statement);
    assert.equal(report.route, 'protected-maintenance');
    assert.equal(report.productionAdmission, false);
  }
  assert.equal(inspect(commit({[migration]:sql, [schema]:initial})).classification, 'uncertain');
  assert.equal(inspect(commit({[schema]:expanded + '// extra\n'})).classification, 'uncertain');
});

test('unproven lineage, missing schema and unsupported modes cannot prove compatibility', t => {
  const {repository, commit, base, inspect, git} = fixture(t);
  const next = commit({'api.ts':'// change'});
  const reverse = inspectSchemaCompatibility(repository, next, base);
  assert.equal(reverse.reason, 'different-lineage');
  assert.equal(reverse.route, 'protected-maintenance');
  git('update-index', '--chmod=+x', schema);
  git('commit', '-qm', 'change mode');
  assert.equal(inspect(git('rev-parse', 'HEAD')).classification, 'uncertain');
  assert.equal(inspect(commit({[schema]:null})).classification, 'uncertain');
});

for (const [caseName, extra] of [
  ['ignored model', '  @@ignore'],
  ['spaced column mapping', '  legacy String? @map( "note" )'],
  ['unsupported table mapping', '  @@schema("archive")'],
  ['missing migration history', null],
]) {
  test('nullable classification excludes ' + caseName, t => {
    const {repository, commit} = fixture(t);
    const previous = extra ? initial.replace('  @@', extra + '\n  @@') : initial;
    const before = commit(extra ? {[schema]:previous} : {[history]:null});
    const after = commit({[schema]:previous.replace('  id', '  note String?\n  id'), [migration]:sql});
    const report = inspectSchemaCompatibility(repository, before, after);
    assert.equal(report.classification, 'uncertain');
    assert.equal(report.route, 'protected-maintenance');
    assert.equal(report.productionAdmission, false);
  });
}
