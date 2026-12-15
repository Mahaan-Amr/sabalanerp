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
  const servingCommit = commit({[api]:'v1', [schema]:model,
    'backend/prisma/migrations/20260101000000_orders/migration.sql':'CREATE TABLE "Orders" (id INTEGER PRIMARY KEY);'});
  function plan(candidateCommit, changes={}, pin) {
    const raw = JSON.stringify({format:'erp-data-review/v1', servingCommit, candidateCommit, stage:'api',
      supportedClients:'all', writes:'bidirectional', worker:'serving-only', ...changes});
    const file = path.join(repo, 'review.json');
    writeFileSync(file, raw);
    return JSON.parse(execFileSync(process.execPath, [cli, repo, servingCommit, candidateCommit, file, pin ?? sha(raw)],
      {encoding:'utf8', stdio:'pipe'}));
  }
  return {repo, commit, plan, servingCommit};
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

async function privateFixture(t) {
  const {openPrivateExpansion} = await import('../../deploy/scripts/erp-private-expansion.mjs');
  const {repo, commit, plan, servingCommit} = fixture(t);
  const candidateCommit = commit({[schema]:expanded, [sqlFile]:sql});
  const {reviewSha256} = plan(candidateCommit, {stage:'expand'});
  const {checkpointCanonicalBytes} = await import('../../deploy/scripts/online-checkpoint-finalization.mjs');
  const checkpoint = {deploymentId:'private', releaseId:'green', localVerified:true, remoteVerified:true,
    targetCommit:candidateCommit,captureMethod:'ONLINE_COHERENT_WAL',independentRestoreVerified:true,
    sourceDatabase:{name:'sabalanerp_qa_road_legacy',systemIdentifier:'321',oid:'123'},
    restoreVerified:true, manifestReadable:true, compatibility:{local:{compatible:true}, remote:{compatible:true}}};
  const history = {migration_name:'20260101000000_orders',finished:true,rolled_back:false,
    checksum:sha('CREATE TABLE "Orders" (id INTEGER PRIMARY KEY);')};
  const state = {ledger:[history],columns:[],ddl:0,rows:[{id:'old'}],system:'321',checkpoint};
  const tx = {
    async $queryRaw(parts) {
      const statement = parts.join('?');
      if (statement.includes('deployment_operations')) return [{checkpointJson:state.checkpoint,
        database:'sabalanerp_qa_road_legacy', oid:'123', system:state.system}];
      if (statement.includes('_prisma_migrations')) return state.ledger;
      if (statement.includes('pg_attribute')) return state.columns;
      assert.fail(statement);
    },
    async $queryRawUnsafe(statement,id) {
      assert.match(statement,/FROM public\."Orders"/);
      return state.rows.filter(row=>row.id===id).map(row=>({value:row.externalId,digest:sha(JSON.stringify(row))}));
    },
    async $executeRawUnsafe(statement) {
      if (/^(SET LOCAL|LOCK TABLE)/.test(statement)) return 0;
      assert.equal(statement, 'ALTER TABLE ONLY public."Orders" ADD COLUMN "externalId" TEXT;');
      state.ddl++;
      state.columns.push({type:'text',nullable:true,plain:true});
      return 0;
    },
    async $executeRaw(parts, id, checksum, migration_name) {
      assert.match(parts.join('?'), /INSERT INTO public\._prisma_migrations/);
      state.ledger.push({migration_name,checksum,finished:true,rolled_back:false});
      return 1;
    },
  };
  const db = {$transaction:work=>work(tx)};
  const owner = {deploymentId:'private',releaseId:'green',leaseToken:'secret',systemIdentifier:'321',
    checkpointSha256:sha(checkpointCanonicalBytes(checkpoint))};
  const controller = {async revalidate() {return structuredClone(checkpoint);}};
  const runner = openPrivateExpansion({repository:repo,servingCommit,candidateCommit,
    reviewFile:path.join(repo,'review.json'),reviewSha256,db,owner,controller});
  return {state,runner,controller,servingCommit,candidateCommit};
}

test('private expansion resumes after lost confirmation without replaying ADD COLUMN', async t => {
  const {state, runner} = await privateFixture(t);
  assert.equal((await runner.expand()).applied,true);
  assert.equal((await runner.expand()).applied,false);
  assert.equal(state.ddl,1);
  assert.equal(state.ledger[1].checksum,sha(sql));
  assert.deepEqual(state.rows,[{id:'old'}]);
});

function candidateWrite(fixture) {
  const {state,controller,candidateCommit,servingCommit} = fixture;
  const receipt = {id:'new',value:'green-only',dataSha256:sha('new'),fileSha256:sha('file'),jobId:'job-1'};
  state.rows.push({id:receipt.id,externalId:receipt.value});
  state.active = candidateCommit;
  controller.observeWrite = async id => ({id,commit:state.active,dataSha256:receipt.dataSha256,
    fileSha256:receipt.fileSha256,jobId:receipt.jobId,effects:1});
  controller.drain = async commit => {
    assert.equal(commit,state.active);
    state.drained = true;
  };
  controller.publishPrivateCode = async (from,to) => {
    assert.equal(from,state.active);
    assert.equal(to,servingCommit);
    assert.equal(state.drained,true);
    state.active=to;
  };
  return receipt;
}

test('drained code rollback preserves a candidate write and verifies it through the predecessor',async t=>{
  const f = await privateFixture(t);
  await f.runner.expand();
  const receipt = candidateWrite(f);
  const result = await f.runner.rollback(receipt);
  assert.equal(result.code,f.servingCommit);
  assert.equal(result.productionAdmission,false);
  assert.deepEqual(f.state.rows,[{id:'old'},{id:'new',externalId:'green-only'}]);
  assert.equal(f.state.ledger.length,2);
  assert.equal(f.state.active,f.servingCommit);
});

test('ownership changes during drain block publication',async t=>{
  const f = await privateFixture(t);
  await f.runner.expand();
  const receipt = candidateWrite(f);
  f.controller.drain = async () => {f.state.drained=true; f.state.system='322';};
  await assert.rejects(f.runner.rollback(receipt),/ERP_PRIVATE_OWNERSHIP_CHANGED/);
  assert.equal(f.state.active,f.candidateCommit);
});

test('rejects a different checkpoint even if both controller and database report it', async t=>{
  const {runner,state} = await privateFixture(t);
  await runner.expand();
  state.checkpoint.captureId='replacement';
  await assert.rejects(runner.expand(),/ERP_PRIVATE_CHECKPOINT_CHANGED/);
});

test('missing independent recovery, untracked columns and partial migration history block DDL',async t=>{
  const {runner,state} = await privateFixture(t);
  state.checkpoint.remoteVerified=false;
  await assert.rejects(runner.expand(),/ERP_PRIVATE_CHECKPOINT_REQUIRED/);
  state.checkpoint.remoteVerified=true;
  state.columns.push({type:'text',nullable:true,plain:true});
  await assert.rejects(runner.expand(),/ERP_EXPANSION_LEDGER_SCHEMA_MISMATCH/);
  state.columns=[];
  const previous = state.ledger.pop();
  await assert.rejects(runner.expand(),/ERP_MIGRATION_HISTORY_INCOMPLETE/);
  state.ledger.push(previous,{migration_name:migration,checksum:sha(sql),finished:false,rolled_back:false});
  await assert.rejects(runner.expand(),/ERP_MIGRATION_HISTORY_CHANGED/);
  assert.equal(state.ddl,0);
});

test('a stale database restore behind the predecessor fails acknowledgement readback',async t=>{
  const f = await privateFixture(t);
  await f.runner.expand();
  const receipt = candidateWrite(f);
  const publish = f.controller.publishPrivateCode;
  f.controller.publishPrivateCode = async (...args) => {await publish(...args); f.state.rows.pop();};
  await assert.rejects(f.runner.rollback(receipt),/ERP_ACKNOWLEDGED_ROW_MISSING/);
});

test('changed files and duplicate effects prevent draining a candidate',async t=>{
  const f = await privateFixture(t);
  await f.runner.expand();
  const receipt = candidateWrite(f);
  const observe = f.controller.observeWrite;
  for (const mismatch of [{fileSha256:sha('old')},{effects:2}]) {
    f.controller.observeWrite = async id => ({...await observe(id),...mismatch});
    await assert.rejects(f.runner.rollback(receipt),/ERP_PRIVATE_READBACK_CHANGED/);
    assert.equal(f.state.drained,undefined);
    assert.equal(f.state.active,f.candidateCommit);
  }
});
