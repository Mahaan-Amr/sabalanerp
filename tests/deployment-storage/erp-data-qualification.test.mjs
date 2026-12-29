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

function fixture(t, originalModel=model) {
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
  const servingCommit = commit({[api]:'v1', [schema]:originalModel,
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

test('migration review binds all producers and both ledger states to the reviewed Git blobs',async t=>{
  const {reviewMigrationFleet,reconcileMigrationLedger}=await import('../../deploy/scripts/erp-migration-review.mjs');
  const {repo,commit,servingCommit,plan}=fixture(t);
  const candidate=commit({[schema]:expanded,[sqlFile]:sql});
  const fleet={api:servingCommit,worker:servingCommit,retainedApis:[],candidate};
  const review=[path.join(repo,'review.json'),plan(candidate,{stage:'expand'}).reviewSha256];
  assert.equal(reviewMigrationFleet(repo,fleet).route,'protected-maintenance');
  assert.throws(()=>reviewMigrationFleet(repo,fleet,review[0],sha('other')));
  for (const change of [{worker:candidate},{retainedApis:[candidate]}]) {
    assert.equal(reviewMigrationFleet(repo,{...fleet,...change},...review).route,'protected-maintenance');
  }
  const report=reviewMigrationFleet(repo,fleet,...review);
  assert.equal(report.route,'private-expansion-only');
  assert.equal(report.productionAdmission,false);
  assert.equal(report.onlineMutation,false);
  const old={migration_name:'20260101000000_orders',finished:true,rolled_back:false,
    checksum:sha('CREATE TABLE "Orders" (id INTEGER PRIMARY KEY);')};
  const next={...old,migration_name:migration,checksum:sha(sql),applied_steps_count:1,logs:null};
  assert.deepEqual(report.before,{count:1,sha256:sha(old.migration_name+':'+old.checksum)});
  assert.deepEqual(report.after,{count:2,sha256:sha(old.migration_name+':'+old.checksum+'\n'+migration+':'+sha(sql))});
  assert.equal(reconcileMigrationLedger(report,[old]),'baseline');
  assert.equal(reconcileMigrationLedger(report,[next,old]),'expanded');
  for (const bad of [[old,old],[old,{...next,rolled_back:true}],[{...old,checksum:sha('other')}],[next]]) {
    assert.throws(()=>reconcileMigrationLedger(report,bad),/ERP_MIGRATION_HISTORY/);
  }
  const unchanged=reviewMigrationFleet(repo,{...fleet,candidate:commit({[api]:'v3'}),api:candidate,
    worker:candidate});
  assert.equal(unchanged.route,'no-migration');
  assert.deepEqual(unchanged.before,report.after);
  assert.throws(()=>reconcileMigrationLedger(unchanged,[old]),/ERP_MIGRATION_HISTORY/);
});
for (const timestamp of ['20251231000000', '20260101000000']) {
  test('private expansion refuses a migration at or before the latest serving timestamp ' + timestamp, t => {
    const {commit, plan} = fixture(t);
    const target = commit({[schema]:expanded, ['backend/prisma/migrations/' + timestamp + '_zexpand_orders/migration.sql']:sql});
    assert.equal(plan(target, {stage:'expand'}).route, 'protected-maintenance');
  });
}

for (const conflict of ['externalId String?', 'legacy String? @map("externalId")', '@@schema("other")',
  '@@map("Orders")\n  @@map("Other")']) {
  test('private expansion rejects ambiguous Prisma ownership ' + conflict, t => {
    const original = model.replace('}', '  ' + conflict + '\n}');
    const {commit, plan} = fixture(t, original);
    const target = commit({[schema]:original.replace('}', '  externalId String?\n}'), [sqlFile]:sql});
    assert.equal(plan(target, {stage:'expand'}).route, 'protected-maintenance');
  });
}

test('private expansion rejects a field inserted inside a block comment', t => {
  const original = model.replace('}', '  /*\n  */\n}');
  const {commit, plan} = fixture(t, original);
  const target = commit({[schema]:original.replace('  */', '  externalId String?\n  */'), [sqlFile]:sql});
  assert.equal(plan(target, {stage:'expand'}).route, 'protected-maintenance');
});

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

const databaseName = 'qa_application_native_'+'1'.repeat(32);
async function privateFixture(t, database=databaseName, review={}) {
  const {openPrivateExpansion} = await import('../../deploy/scripts/erp-private-expansion.mjs');
  const {repo, commit, plan, servingCommit} = fixture(t);
  const candidateCommit = commit({[schema]:expanded, [sqlFile]:sql});
  const {reviewSha256} = plan(candidateCommit, {stage:'expand', ...review});
  const {checkpointCanonicalBytes} = await import('../../deploy/scripts/online-checkpoint-finalization.mjs');
  const checkpoint = {deploymentId:'private', releaseId:'green', localVerified:true, remoteVerified:true,
    targetCommit:candidateCommit,captureMethod:'ONLINE_COHERENT_WAL',independentRestoreVerified:true,
    sourceDatabase:{name:databaseName,systemIdentifier:'321',oid:'123'},
    restoreVerified:true, manifestReadable:true, compatibility:{local:{compatible:true}, remote:{compatible:true}}};
  const history = {migration_name:'20260101000000_orders',finished:true,rolled_back:false,
    checksum:sha('CREATE TABLE "Orders" (id INTEGER PRIMARY KEY);')};
  const state = {ledger:[history],columns:[],ddl:0,rows:[{id:'old'}],system:'321',checkpoint};
  const tx = {
    async $queryRaw(parts) {
      const statement = parts.join('?');
      if (statement.includes('deployment_operations')) return [{checkpointJson:state.checkpoint,
        database:databaseName, oid:'123', system:state.system}];
      if (statement.includes('_prisma_migrations')) return state.ledger;
      if (statement.includes('pg_inherits')) return [{eligible:state.eligible ?? true}];
      if (statement.includes('pg_attribute')) return state.columns;
      assert.fail(statement);
    },
    async $queryRawUnsafe(statement,id) {
      if (statement.includes('WITH pending AS')) {
        const batch=state.rows.filter(row=>row.externalId==null).slice(0,200);
        for (const row of batch) row.externalId=String(row.id);
        return batch.map(row=>({value:row.externalId,source:String(row.id)}));
      }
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
      state.ledger.push({migration_name,checksum,finished:true,rolled_back:false,applied_steps_count:1,logs:null});
      return 1;
    },
  };
  const db = {$transaction:work=>work(tx)};
  const owner = {databaseName:database,databaseOid:'123',deploymentId:'private',releaseId:'green',leaseToken:'secret',systemIdentifier:'321',
    checkpointSha256:sha(checkpointCanonicalBytes(checkpoint))};
  const controller = {async revalidate() {return structuredClone(checkpoint);}};
  const input = {repository:repo,servingCommit,candidateCommit,
    reviewFile:path.join(repo,'review.json'),reviewSha256,db,owner,controller};
  const runner = openPrivateExpansion(input);
  return {state,runner,controller,servingCommit,candidateCommit,input};
}

test('expansion requires the exact disposable owner database',async t=>{
  await assert.rejects(privateFixture(t,'sabalanerp_qa_road_legacy'),/ERP_PRIVATE_DATABASE_REQUIRED/);
  const f = await privateFixture(t,'qa_application_restored_'+'2'.repeat(32));
  await assert.rejects(f.runner.expand(),/ERP_PRIVATE_CHECKPOINT_SOURCE_CHANGED/);
  assert.equal(f.state.ddl,0);
});

test('private expansion resumes after lost confirmation without replaying ADD COLUMN', async t => {
  const {state, runner} = await privateFixture(t);
  assert.equal((await runner.expand()).applied,true);
  assert.equal((await runner.expand()).applied,false);
  assert.equal(state.ddl,1);
  assert.equal(state.ledger[1].checksum,sha(sql));
  assert.deepEqual(state.rows,[{id:'old'}]);
  state.ledger[1].applied_steps_count=0;
  await assert.rejects(runner.expand(),/ERP_MIGRATION_HISTORY_CHANGED/);
  assert.equal(state.ddl,1);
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
  const {checkpointCanonicalBytes}=await import('../../deploy/scripts/online-checkpoint-finalization.mjs');
  assert.equal(result.receiptSha256,sha(checkpointCanonicalBytes(receipt)));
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

test('private migration refuses an unproven physical target before DDL',async t=>{
  const {runner,state}=await privateFixture(t);
  state.eligible=false;
  await assert.rejects(runner.expand(),/ERP_EXPANSION_TARGET_UNPROVEN/);
  assert.equal(state.ddl,0);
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

for (const outcome of ['confirmed','stale','active','lateDuplicate','lateMutation']) test(
  'private controller reconciles lost publication and requires terminal evidence: '+outcome,async t=>{
  const f = await privateFixture(t);
  const {runPrivateExpansion} = await import('../../deploy/scripts/erp-private-controller.mjs');
  const {PassThrough} = await import('node:stream');
  const {EventEmitter} = await import('node:events');
  const {checkpointCanonicalBytes} = await import('../../deploy/scripts/online-checkpoint-finalization.mjs');
  const grants = {};
  const launches = [], drains = [], writes = [];
  for (const key of ['blue','jobs','green','greenJobs','returnJobs']) {
    const green = key.startsWith('green'), jobs = key.toLowerCase().endsWith('jobs');
    const scope = {format:'sabalan-online-runtime-scope/v2',runtimeId:sha(key),
      sourceCommit:green?f.candidateCommit:f.servingCommit,releaseId:green?'green':'blue',
      image:'sha256:'+sha(green?'green':'blue'),manifestSha256:sha(green?'green':'blue'),
      purpose:jobs?'jobs':'http',role:jobs?'control':'serving',worker:jobs?{inode:'12'}:null,
      database:{name:databaseName,systemIdentifier:'321'},admission:{scopeSha256:sha('shared')},
      gate:{inode:'10'},interlock:{inode:'11'},coordinationDirectory:'/shared'};
    grants[key]={scope,generation:1,sha256:sha(Buffer.concat([checkpointCanonicalBytes(scope),Buffer.from('\n')]))};
  }
  let epoch={version:1,runtimeId:grants.blue.scope.runtimeId};
  let phase='ONLINE_EXPANDING';
  const host={
    async revalidate(pin) {assert.equal(pin.phase,phase); return f.state.checkpoint;},
    async transition(from,to) {assert.equal(phase,from);phase=to;},
    async readEpoch() {return structuredClone(epoch);},
    async compareAndSwap(from,to) {
      assert.deepEqual(from,epoch);
      assert.ok(!drains.includes(from.runtimeId) && !drains.includes(to.runtimeId));
      if (outcome!=='stale') epoch=structuredClone(to);
      if (epoch.version===2) throw Object.assign(Error('lost response'),{code:'PRIVATE_ACK_LOST'});
    },
    spawn(grant,argv) {
      const {scope,sha256} = grant;
      const {runtimeId,image,purpose} = scope;
      const previous=runtimeId===sha('greenJobs')?'jobs':runtimeId===sha('returnJobs')?'greenJobs':null;
      if (previous) assert.equal(epoch.version,previous==='jobs'?2:3);
      if (previous) assert.ok(drains.includes(sha(previous)));
      assert.deepEqual(argv.slice(-4),['/app/dist/privateRuntimeEntry.js',purpose,'1',
        previous?sha('closed-'+sha(previous)):'first']);
      const port=5000+launches.push(runtimeId);
      const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),
        exitCode:null,signalCode:null});
      const emit=event=>child.stdout.write('SABALAN_PRIVATE_RUNTIME '+JSON.stringify({
        event,runtimeId,image,purpose,scopeSha256:sha256,productionAdmission:false,
        address:purpose==='jobs'?null:{address:'127.0.0.1',family:'IPv4',port},
      })+'\n');
      emit('READY');
      child.stdin.once('finish',()=>{
        assert.equal(child.stdin.read().toString(),'DRAIN '+sha256+'\n');
        drains.push(runtimeId);
        if (outcome==='lateMutation' && runtimeId===sha('returnJobs')) f.state.rows.at(-1).hidden='changed';
        emit('DRAINED');
        child.stdout.end();
        child.exitCode=0;
        child.emit('close',0,null);
      });
      return child;
    },
    async verifyActive(grant,child) {
      assert.equal(child.exitCode,null);
      assert.ok(launches.includes(grant.scope.runtimeId));
    },
    async verifyQuiescence(grant) {
      assert.ok(drains.includes(grant.scope.runtimeId));
      if (outcome==='active') return false;
      return Buffer.from('closed-'+grant.scope.runtimeId);
    },
    async probe(slot) {return slot.address.port>5000;},
    async verifyBusiness(expected,workerId,running) {
      assert.deepEqual(expected,epoch);
      assert.equal(workerId,sha(epoch.version===2?'greenJobs':'returnJobs'));
      assert.equal(running,!drains.includes(workerId));
    },
    async acknowledge(slot,check) {
      await check('ONLINE_SERVING');
      assert.equal(epoch.runtimeId,grants.green.scope.runtimeId);
      writes.push(slot.runtimeId);
      return candidateWrite(f);
    },
    async observeWrite(slot,id,check) {
      await check('ONLINE_ROLLBACK_PUBLISHING');
      assert.equal(slot.runtimeId,epoch.runtimeId);
      const observed={...await f.controller.observeWrite(id),commit:slot.commit};
      if (outcome==='lateDuplicate' && drains.includes(sha('returnJobs'))) observed.effects=2;
      return observed;
    },
  };
  const input={...f.input,host,grants};
  const changed=structuredClone(grants);
  changed.jobs.scope.database.name='qa_application_restored_'+'3'.repeat(32);
  await assert.rejects(runPrivateExpansion({...input,grants:changed}),/ERP_PRIVATE_DATABASE_CHANGED/);
  await assert.rejects(runPrivateExpansion(input),/ERP_PRIVATE_HANDOFF_REVIEW_REQUIRED/);
  assert.deepEqual(launches,[]);
  const review=JSON.stringify({format:'erp-data-review/v2',servingCommit:f.servingCommit,
    candidateCommit:f.candidateCommit,stage:'expand',supportedClients:'all',writes:'bidirectional',
    worker:'exclusive-after-publication'});
  writeFileSync(input.reviewFile,review);
  input.reviewSha256=sha(review);
  const wrongOid={...input.owner,databaseOid:'444'};
  await assert.rejects(runPrivateExpansion({...input,owner:wrongOid}),/ERP_PRIVATE_CHECKPOINT_SOURCE_CHANGED/);
  assert.deepEqual(launches,[]);
  if (outcome==='stale') {
    await assert.rejects(runPrivateExpansion(input),/ERP_PRIVATE_EPOCH_UNPROVEN/);
    assert.deepEqual(writes,[]);
    assert.ok(!launches.includes(sha('greenJobs')));
    return;
  }
  if (outcome==='active') {
    await assert.rejects(runPrivateExpansion(input),/ERP_PRIVATE_DRAIN_UNPROVEN/);
    assert.equal(epoch.version,1);
    return;
  }
  if (outcome==='lateMutation') {
    await assert.rejects(runPrivateExpansion(input),/ERP_ACKNOWLEDGED_ROW_CHANGED/);
    assert.ok(!drains.includes(sha('blue')));
    return;
  }
  if (outcome==='lateDuplicate') {
    await assert.rejects(runPrivateExpansion(input),/ERP_PRIVATE_READBACK_CHANGED/);
    assert.ok(!drains.includes(sha('blue')));
    return;
  }
  const result=await runPrivateExpansion(input);
  const ids=['blue','jobs','green','greenJobs','returnJobs'].map(key=>sha(key));
  assert.deepEqual(launches,ids);
  assert.deepEqual(writes,[sha('green')]);
  assert.deepEqual(drains,['jobs','greenJobs','green','returnJobs','blue'].map(key=>sha(key)));
  assert.deepEqual(epoch,{version:3,runtimeId:sha('blue')});
  assert.equal(result.productionAdmission,false);
  assert.equal(result.rollback.code,f.servingCommit);
});

test('local PostgreSQL commits schema and ledger together, preserving candidate writes across code rollback',
  {skip:process.env.SABALAN_LOCAL_EXPANSION!=='1'}, async t=>{
    const {withLocalDatabase}=await import('./local-expansion-postgres.mjs');
    const {openPrivateExpansion}=await import('../../deploy/scripts/erp-private-expansion.mjs');
    const {checkpointCanonicalBytes}=await import('../../deploy/scripts/online-checkpoint-finalization.mjs');
    const {repository,servingCommit,candidateCommit,reviewFile,reviewSha256,controller,owner}=
      (await privateFixture(t,databaseName,backfillReview)).input;
    await withLocalDatabase(t,async ({client,db,identity})=>{
      Object.assign(owner,identity);
      const checkpoint=await controller.revalidate();
      checkpoint.sourceDatabase={name:identity.databaseName,oid:identity.databaseOid,
        systemIdentifier:identity.systemIdentifier};
      owner.checkpointSha256=sha(checkpointCanonicalBytes(checkpoint));
      controller.revalidate=async ()=>checkpoint;
      const runner=openPrivateExpansion({repository,servingCommit,candidateCommit,reviewFile,reviewSha256,
        controller,owner,db});
      const query=(...args)=>client.query(...args);
      await query(`CREATE TABLE "Orders" (id INTEGER PRIMARY KEY);
        INSERT INTO "Orders" VALUES (1);
        CREATE TABLE deployment_operations (id text, "releaseId" text, "targetCommit" text,
          "leaseToken" text, phase text, "activeKey" text, "leaseExpiresAt" timestamp,
          "completedAt" timestamp, "checkpointJson" jsonb);
        CREATE TABLE _prisma_migrations (id text PRIMARY KEY, checksum text, migration_name text,
          finished_at timestamptz, rolled_back_at timestamptz, logs text, applied_steps_count integer);`);
      await query(`INSERT INTO deployment_operations VALUES
        ($1,$2,$3,$4,'ONLINE_EXPANDING','production',now()+interval '5 minutes',null,$5)`,
        [owner.deploymentId,owner.releaseId,candidateCommit,owner.leaseToken,checkpoint]);
      await query(`INSERT INTO _prisma_migrations VALUES
        ('base',$1,'20260101000000_orders',now(),null,null,1)`,[sha('CREATE TABLE "Orders" (id INTEGER PRIMARY KEY);')]);
      const unchanged=async ()=>{
        assert.deepEqual((await query('SELECT * FROM "Orders"')).rows,[{id:1}]);
        assert.deepEqual((await query('SELECT id FROM _prisma_migrations')).rows,[{id:'base'}]);
      };
      await query('BEGIN');
      try {
        await query('LOCK TABLE "Orders" IN ACCESS SHARE MODE');
        await assert.rejects(runner.expand(),{code:'55P03',message:/lock timeout/});
      } finally {
        await query('ROLLBACK');
      }
      await unchanged();
      await query("ALTER TABLE _prisma_migrations ADD CONSTRAINT block_insert CHECK (id='base')");
      await assert.rejects(runner.expand(),{code:'23514',constraint:'block_insert'});
      await unchanged();
      await query('ALTER TABLE _prisma_migrations DROP CONSTRAINT block_insert');
      assert.equal((await runner.expand()).applied,true);
      assert.equal((await runner.expand()).applied,false);
      assert.deepEqual((await query('SELECT * FROM "Orders"')).rows,[{id:1,externalId:null}]);
      assert.deepEqual((await query('SELECT checksum FROM _prisma_migrations WHERE migration_name=$1',
        [migration])).rows,[{checksum:sha(sql)}]);
      const receipt={id:'2',value:'green-only',dataSha256:sha('2'),fileSha256:sha('file'),jobId:'job-1'};
      await query('INSERT INTO "Orders" (id,"externalId") VALUES ($1,$2)',[receipt.id,receipt.value]);
      controller.verifyDualWrites=async pins=>pins.reviewSha256===reviewSha256;
      await query('INSERT INTO "Orders" (id) SELECT generate_series(3,203)');
      assert.deepEqual(await runner.backfill(),{updated:200,complete:false});
      await query(`UPDATE "Orders" SET "externalId"='concurrent' WHERE id=202`);
      const resumed=openPrivateExpansion({repository,servingCommit,candidateCommit,reviewFile,reviewSha256,
        controller,owner,db});
      assert.deepEqual(await resumed.backfill(),{updated:1,complete:false});
      assert.deepEqual(await resumed.backfill(),{updated:0,complete:true});
      assert.deepEqual((await query('SELECT "externalId" FROM "Orders" WHERE id IN (202,203) ORDER BY id')).rows,
        [{externalId:'concurrent'},{externalId:'203'}]);
      await query("UPDATE deployment_operations SET phase='ONLINE_ROLLBACK_PUBLISHING'");
      let active=candidateCommit;
      controller.observeWrite=async id=>{
        const {rows}=await query('SELECT id::text FROM "Orders" WHERE id=$1',[id]);
        return {id:rows[0].id,commit:active,dataSha256:sha(rows[0].id),fileSha256:receipt.fileSha256,
          jobId:receipt.jobId,effects:1};
      };
      controller.drain=async commit=>assert.equal(commit,candidateCommit);
      controller.publishPrivateCode=async (from,to)=>{
        assert.equal(from,active);
        assert.equal(to,servingCommit);
        active=to;
      };
      assert.equal((await runner.rollback(receipt)).productionAdmission,false);
      assert.equal(active,servingCommit);
      assert.deepEqual((await query('SELECT * FROM "Orders" WHERE id=2')).rows,[{id:2,externalId:'green-only'}]);
      await query("UPDATE deployment_operations SET phase='ONLINE_EXPANDING'");
      await query('UPDATE _prisma_migrations SET checksum=$1 WHERE migration_name=$2',[sha('wrong'),migration]);
      const attempts=t.mock.method(db,'$transaction');
      await assert.rejects(runner.expand(),/ERP_MIGRATION_HISTORY_CHANGED/);
      assert.equal(attempts.mock.callCount(),1);
      assert.deepEqual((await query('SELECT checksum FROM _prisma_migrations WHERE migration_name=$1',
        [migration])).rows,[{checksum:sha('wrong')}]);
    });
  });

const backfillReview = {format:'erp-data-review/v3',worker:'exclusive-after-publication',backfill:'id-to-text-if-null'};

test('backfill resumes from committed rows and preserves intervening writes under the same pins', async t=>{
  const {runner,state,input,controller}=await privateFixture(t,databaseName,backfillReview);
  const {openPrivateExpansion}=await import('../../deploy/scripts/erp-private-expansion.mjs');
  await runner.expand();
  await assert.rejects(runner.backfill(),/DUAL_WRITES/);
  controller.verifyDualWrites=async pins=>pins.reviewSha256===input.reviewSha256;
  state.rows=Array.from({length:202},(_,i)=>({id:i+1}));
  assert.deepEqual(await runner.backfill(),{updated:200,complete:false});
  state.rows[200].externalId='recent';
  const resumed=openPrivateExpansion(input);
  assert.deepEqual(await resumed.backfill(),{updated:1,complete:false});
  assert.deepEqual(await resumed.backfill(),{updated:0,complete:true});
  assert.equal(state.rows[200].externalId,'recent');
  assert.equal(state.rows[201].externalId,'202');
  state.system='999';
  await assert.rejects(resumed.backfill(),/OWNERSHIP_CHANGED/);
});

test('offline review cannot fetch a missing commit or migration blob from a promisor', t => {
  const {repo, commit, servingCommit} = fixture(t);
  const target = commit({[schema]:expanded, [sqlFile]:sql});
  const partial = mkdtempSync(path.join(tmpdir(), 'erp-partial-'));
  t.after(() => rmSync(partial, {recursive:true, force:true}));
  // A local promisor makes any accidental fetch succeed without network access.
  execFileSync('git', ['config', 'uploadpack.allowFilter', 'true'], {cwd:repo});
  execFileSync('git', ['clone', '-q', '--no-local', '--no-checkout', '--filter=blob:none', repo, partial]);
  const later = commit({[api]:'v3'});
  for (const [candidateCommit, stage] of [[later, 'api'], [target, 'expand']]) {
    const raw = JSON.stringify({format:'erp-data-review/v1', servingCommit, candidateCommit, stage,
      supportedClients:'all', writes:'bidirectional', worker:'serving-only'});
    const file = path.join(partial, 'review.json');
    writeFileSync(file, raw);
    assert.throws(() => execFileSync(process.execPath, [cli, partial, servingCommit, candidateCommit, file, sha(raw)],
      {stdio:'pipe'}), /ERP_DATA_COMPARISON_UNAVAILABLE/);
  }
});
