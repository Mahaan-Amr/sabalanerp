import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {parseNullableAddition, plan} from './erp-data-qualification.mjs';
import {checkpointCanonicalBytes} from './online-checkpoint-finalization.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const directory = 'backend/prisma/migrations/';

// Hash Git blobs, never a working tree or a caller-provided migration catalog.
function catalog(repository, commit, expansion) {
  const git = (args, input) => execFileSync('git',['--no-replace-objects',...args],{
    cwd:repository, input, maxBuffer:64*1024*1024, stdio:'pipe',
  });
  const paths = git(['ls-tree','-rz',commit,'--',directory]).toString().split('\0').filter(Boolean);
  const blobs = paths.filter(path=>!path.endsWith('\t'+directory+'migration_lock.toml')).map(path=>{
    const match = /^100644 blob ([a-f0-9]{40})\tbackend\/prisma\/migrations\/(\d{14}_[a-z0-9_]+)\/migration\.sql$/.exec(path);
    assert.ok(match,'ERP_MIGRATION_CATALOG_UNSUPPORTED');
    return {oid:match[1],name:match[2]};
  });
  assert.equal(blobs.at(-1)?.name,expansion.migration,'ERP_MIGRATION_APPEND_REQUIRED');
  const batch = git(['cat-file','--batch'],blobs.map(row=>row.oid+'\n').join(''));
  let offset = 0;
  const checksums = new Map();
  let sql;
  for (const {oid,name} of blobs) {
    const end = batch.indexOf(10,offset);
    const [id,type,size] = batch.toString('ascii',offset,end).split(' ');
    assert.ok(end>=offset && id===oid && type==='blob' && /^\d+$/.test(size));
    const blob = batch.subarray(end+1,end+1+Number(size));
    offset = end+2+Number(size);
    assert.equal(batch[offset-1],10);
    checksums.set(name,sha(blob));
    if (name===expansion.migration) sql=blob.toString();
  }
  assert.equal(offset,batch.length);
  assert.equal(checksums.get(expansion.migration),expansion.sqlSha256);
  const [,table,column,type] = parseNullableAddition(sql);
  return {checksums,table,column,type};
}

export function assertPrivateCheckpoint(checkpoint,candidateCommit,
  {deploymentId,releaseId,systemIdentifier,checkpointSha256,databaseName,databaseOid}) {
  assert.ok(checkpoint.deploymentId===deploymentId && checkpoint.releaseId===releaseId &&
    checkpoint.localVerified===true && checkpoint.remoteVerified===true && checkpoint.restoreVerified===true &&
    checkpoint.manifestReadable===true && checkpoint.compatibility?.local?.compatible===true &&
    checkpoint.compatibility?.remote?.compatible===true,'ERP_PRIVATE_CHECKPOINT_REQUIRED');
  assert.equal(sha(checkpointCanonicalBytes(checkpoint)),checkpointSha256,'ERP_PRIVATE_CHECKPOINT_CHANGED');
  assert.ok(checkpoint.targetCommit===candidateCommit && checkpoint.captureMethod==='ONLINE_COHERENT_WAL' &&
    checkpoint.independentRestoreVerified===true && checkpoint.sourceDatabase?.name===databaseName &&
    checkpoint.sourceDatabase.oid===databaseOid && checkpoint.sourceDatabase.systemIdentifier===systemIdentifier,'ERP_PRIVATE_CHECKPOINT_SOURCE_CHANGED');
}

export function privateOperationTransaction({db,owner,candidateCommit,phase,checkpoint},work) {
  const {deploymentId,releaseId,leaseToken,databaseName,systemIdentifier}=owner;
  assertPrivateCheckpoint(checkpoint,candidateCommit,owner);
  return db.$transaction(async tx=>{
    await tx.$executeRawUnsafe("SET LOCAL search_path=pg_catalog");
    await tx.$executeRawUnsafe("SET LOCAL lock_timeout='1000ms'");
    await tx.$executeRawUnsafe("SET LOCAL statement_timeout='5000ms'");
    const rows = await tx.$queryRaw`SELECT "checkpointJson",current_database()::text AS database,
      (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid,
      (SELECT system_identifier::text FROM pg_control_system()) AS system FROM public.deployment_operations
      WHERE id=${deploymentId} AND "releaseId"=${releaseId} AND "targetCommit"=${candidateCommit}
      AND "leaseToken"=${leaseToken} AND phase=${phase} AND "activeKey"='production'
      AND "leaseExpiresAt">clock_timestamp()+interval '30 seconds' AND "completedAt" IS NULL FOR UPDATE`;
    assert.deepEqual(rows,[{checkpointJson:checkpoint,database:databaseName,system:systemIdentifier,oid:checkpoint.sourceDatabase.oid}],
      'ERP_PRIVATE_OWNERSHIP_CHANGED');
    return work(tx);
  },{maxWait:1000,timeout:12000});
}

// Controller-owned private qualification only. No connection factory, CLI,
// phase transitions, admission flags or production routing live here.
export function openPrivateExpansion({repository,servingCommit,candidateCommit,reviewFile,reviewSha256,
  db,owner,controller}) {
  owner=structuredClone(owner);
  const proposal = plan(repository,servingCommit,candidateCommit,reviewFile,reviewSha256);
  assert.ok(proposal.route==='private-data-qualification' && proposal.stage==='expand','ERP_EXPANSION_REFUSED');
  const {expansion} = proposal;
  const {migration,sqlSha256} = expansion;
  const {checksums,table,column,type} = catalog(repository,candidateCommit,expansion);
  const {deploymentId,releaseId,systemIdentifier,checkpointSha256} = owner;
  const {databaseName,databaseOid} = owner;
  assert.match(databaseName,/^qa_application_(?:native|restored)_[a-f0-9]{32}$/,'ERP_PRIVATE_DATABASE_REQUIRED');
  assert.match(databaseOid,/^[1-9]\d+$/);
  assert.match(checkpointSha256,/^[a-f0-9]{64}$/);
  assert.match(systemIdentifier,/^[1-9]\d+$/);

  async function inspect(tx) {
    const rows = await tx.$queryRaw`SELECT migration_name, checksum, finished_at IS NOT NULL AS finished,
      rolled_back_at IS NOT NULL AS rolled_back, applied_steps_count, logs FROM public._prisma_migrations`;
    const seen = new Set();
    for (const row of rows) {
      if (row.rolled_back && row.migration_name!==migration) continue;
      if (row.migration_name===migration) {
        assert.ok(row.applied_steps_count===1 && row.logs===null,'ERP_MIGRATION_HISTORY_CHANGED');
      }
      assert.ok(row.finished && !row.rolled_back && !seen.has(row.migration_name)
        && checksums.get(row.migration_name)===row.checksum,'ERP_MIGRATION_HISTORY_CHANGED');
      seen.add(row.migration_name);
    }
    const applied = seen.has(migration);
    assert.equal(seen.size,checksums.size-(applied?0:1),'ERP_MIGRATION_HISTORY_INCOMPLETE');
    const columns = await tx.$queryRaw`SELECT format_type(a.atttypid,a.atttypmod) AS type,
      NOT a.attnotnull AS nullable, NOT a.atthasdef AND a.attgenerated='' AND a.attidentity='' AS plain
      FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid
      WHERE c.relnamespace='public'::regnamespace AND c.relname=${table} AND c.relkind='r'
      AND a.attname=${column} AND NOT a.attisdropped`;
    assert.deepEqual(columns,applied?[{type:type.toLowerCase(),nullable:true,plain:true}]:[],
      'ERP_EXPANSION_LEDGER_SCHEMA_MISMATCH');
    return applied;
  }

  async function transaction(phase,work) {
    const checkpoint = structuredClone(await controller.revalidate({phase,servingCommit,candidateCommit,reviewSha256,
      deploymentId,releaseId,systemIdentifier,checkpointSha256}));
    return privateOperationTransaction({db,owner,candidateCommit,phase,checkpoint},async tx=>{
      await tx.$executeRawUnsafe('LOCK TABLE public._prisma_migrations IN SHARE ROW EXCLUSIVE MODE');
      return work(tx,await inspect(tx));
    });
  }

  async function expand() {
    return transaction('ONLINE_EXPANDING',async (tx,applied)=>{
      if (!applied) {
        await tx.$executeRawUnsafe(`ALTER TABLE ONLY public."${table}" ADD COLUMN "${column}" ${type};`);
        const count = await tx.$executeRaw`INSERT INTO public._prisma_migrations
          (id,checksum,migration_name,finished_at,applied_steps_count)
          VALUES (${randomUUID()},${sqlSha256},${migration},clock_timestamp(),1)`;
        assert.equal(count,1);
        assert.ok(await inspect(tx));
      }
      return {migration,sqlSha256,applied:!applied,productionAdmission:false};
    });
  }
  // A non-null destination is the durable completion marker. Lock each
  // source row, recheck the marker and never skip a locked row as "done".
  async function backfill() {
    assert.ok(proposal.backfill && type==='TEXT','ERP_BACKFILL_NOT_REVIEWED');
    assert.equal(await controller.verifyDualWrites?.({servingCommit,candidateCommit,reviewSha256,
      deploymentId,releaseId,systemIdentifier,checkpointSha256}),true,'ERP_DUAL_WRITES_UNPROVEN');
    return transaction('ONLINE_EXPANDING',async (tx,applied)=>{
      assert.ok(applied,'ERP_EXPANSION_MISSING');
      const rows=await tx.$queryRawUnsafe(`WITH pending AS (
          SELECT id FROM ONLY public."${table}" WHERE "${column}" IS NULL
          ORDER BY id LIMIT 200 FOR UPDATE
        ), changed AS (
          UPDATE ONLY public."${table}" AS r SET "${column}"=r.id::text
          FROM pending WHERE r.id=pending.id AND r."${column}" IS NULL
          RETURNING r.id::text AS source, r."${column}" AS value
        )
        SELECT pending.id::text AS source, changed.value FROM pending
        LEFT JOIN changed ON changed.source=pending.id::text`);
      assert.ok(rows.length<=200 && rows.every(row=>typeof row.value==='string' && row.value===row.source),
        'ERP_BACKFILL_WRITE_UNPROVEN');
      return {updated:rows.length,complete:rows.length===0};
    });
  }

  // The predecessor need not expose the new column. Compare its public view
  // separately from the entire stored row, including the candidate-only value.
  async function rollback({id,value,dataSha256,fileSha256,jobId}) {
    assert.match(id,/^[a-zA-Z0-9_-]{1,128}$/);
    assert.match(jobId,/^[a-zA-Z0-9_-]{1,128}$/);
    for (const digest of [dataSha256,fileSha256]) assert.match(digest,/^[a-f0-9]{64}$/);
    assert.ok(value!==null && value!==undefined,'ERP_NEW_WRITE_REQUIRED');
    async function verifyStoredWrite() {
      return transaction('ONLINE_ROLLBACK_PUBLISHING',async (tx,applied)=>{
        assert.ok(applied,'ERP_EXPANSION_MISSING');
        const rows = await tx.$queryRawUnsafe(`SELECT r."${column}" AS value,
          encode(sha256(convert_to(to_jsonb(r)::text,'UTF8')),'hex') AS digest
          FROM public."${table}" r WHERE r.id::text=$1 LIMIT 2`,id);
        assert.equal(rows.length,1,'ERP_ACKNOWLEDGED_ROW_MISSING');
        assert.equal(rows[0].value,value,'ERP_ACKNOWLEDGED_VALUE_CHANGED');
        assert.match(rows[0].digest,/^[a-f0-9]{64}$/);
        return rows[0].digest;
      });
    }
    async function verifyApi(commit) {
      const observed = await controller.observeWrite(id);
      assert.deepEqual(observed,{id,commit,dataSha256,fileSha256,jobId,effects:1},
        'ERP_PRIVATE_READBACK_CHANGED');
    }
    const before = await verifyStoredWrite();
    await verifyApi(candidateCommit);
    await controller.drain(candidateCommit);
    assert.equal(await verifyStoredWrite(),before,'ERP_DRAINED_ROW_CHANGED');
    await controller.publishPrivateCode(candidateCommit,servingCommit);
    await verifyApi(servingCommit);
    const after = await verifyStoredWrite();
    assert.equal(after,before,'ERP_ACKNOWLEDGED_ROW_CHANGED');
    if (controller.drainReturned) {
      await controller.drainReturned();
      await verifyApi(servingCommit);
      assert.equal(await verifyStoredWrite(),before,'ERP_ACKNOWLEDGED_ROW_CHANGED');
    }
    const receiptSha256=sha(checkpointCanonicalBytes({id,value,dataSha256,fileSha256,jobId}));
    return {...proposal.rollback,rowSha256:after,receiptSha256,productionAdmission:false};
  }
  return {expand,rollback,...(proposal.backfill ? {backfill} : {}),candidateWorkers:proposal.candidateWorkers};
}
