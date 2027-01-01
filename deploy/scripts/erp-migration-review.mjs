import assert from 'node:assert/strict';
import {candidateGit} from './erp-blue-green-candidate.mjs';
import {createHash} from 'node:crypto';
import {parseNullableAddition, plan} from './erp-data-qualification.mjs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {inspectSchemaCompatibility, sharesExpansionRuntime} from './erp-schema-compatibility.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const directory = 'backend/prisma/migrations/';

// Hash Git blobs, never a working tree or a caller-provided migration catalog.
function catalog(repository, commit, migration) {
  const git = candidateGit(repository,{binary:true});
  const paths = git(['ls-tree','--full-tree','-rz',commit,'--',directory]).toString().split('\0').filter(Boolean);
  const blobs = paths.filter(path=>!path.endsWith('\t'+directory+'migration_lock.toml')).map(path=>{
    const match = /^100644 blob ([a-f0-9]{40})\tbackend\/prisma\/migrations\/(\d{14}_[a-z0-9_]+)\/migration\.sql$/.exec(path);
    assert.ok(match,'ERP_MIGRATION_CATALOG_UNSUPPORTED');
    return {oid:match[1],name:match[2]};
  });
  assert.ok(blobs.length,'ERP_MIGRATION_HISTORY_EMPTY');
  if (migration) assert.equal(blobs.at(-1).name,migration,'ERP_MIGRATION_APPEND_REQUIRED');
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
    if (name===migration) sql=blob.toString();
  }
  assert.equal(offset,batch.length);
  return {checksums,sql};
}

// Match the native edge's C-order name:checksum lines, without a trailing LF.
function ledger(checksums) {
  const lines = [...checksums.keys()].sort().map(name => name+':'+checksums.get(name));
  return {count:lines.length,sha256:sha(lines.join('\n'))};
}

// Diagnostic only. Match the complete Prisma trees of 0607764c -> 0804b08c or f70593ac
// or the exact grouped departures Prisma tree
// (including schema and lock), even when a later commit only changes tooling.
// These are source expectations, never observations of the live database.
function smsMaintenanceBlocker(repository, api, candidate) {
  const git = candidateGit(repository);
  const tree = id => git('rev-parse','--verify',id+':backend/prisma').trim();
  if (tree(api)!=='90e3f7c69d4cd7884ee15c9df0dbb974f18a803d') return;
  const target = tree(candidate);
  const grouped = target==='2a0a822364fcae0ab438dd0ee9561e989501cd55';
  const combined = grouped || target==='4ca337c46dddc7cf2ea9dc96a346ae812563148f';
  if (!combined && target!=='a4284473b38bb927f66c49c1a2008a1354a8a858') return;
  const migration = '20261228170000_sms_tracking';
  const before = ledger(catalog(repository,api).checksums);
  const departures = '20261230160000_multiple_loadings_per_admission';
  const {checksums} = catalog(repository,candidate,grouped ? departures : migration);
  const after = ledger(checksums);
  const departuresSha256 = checksums.get(departures);
  if (grouped) {
    if (departuresSha256!=='26447b978b3bde7c18a32882d07b2ca9feb54a240e10c23c66e97cae028c1213' ||
        after.count!==561 || after.sha256!=='9658ba17597e635e2648b6c81ce4185cf6513dbf10aeddde87b5cb77fdb0ff22') return;
    checksums.delete(departures);
    if ([...checksums.keys()].at(-1)!==migration) return;
  }
  const tracking = grouped ? ledger(checksums) : after;
  const sqlSha256 = checksums.get(migration);
  checksums.delete(migration);
  if (before.count!==558 || before.sha256!=='10c11e96e950fe14640bbadd075ac51dfb1c261cf2bc2d4c01d74766df9b69d6' ||
      sqlSha256!=='67eb830d856e7bd55345c758eb631970d611086a93bbabe7d0663f47e5a49dfa') return;
  let sourceTransition = {migration,sqlSha256,before,after};
  if (combined) {
    const measurement = '20261228131500_project_return_measurement_modes';
    const measurementSha256 = checksums.get(measurement);
    const intermediate = ledger(checksums);
    if ([...checksums.keys()].at(-1)!==measurement ||
        measurementSha256!=='0fff1b8c2b4ce3cfdf2fec88d90d49c93cef4687dae5031859be65f7cc75950a' ||
        intermediate.count!==559 || intermediate.sha256!=='e527e8a317109fe677bac6fcaa13b6be69307fa0576296a00b50671bfb24fa68' ||
        tracking.count!==560 || tracking.sha256!=='5535053d0dc2a441ef523e00abb8100cf9033eeec4ea56c193b1922af930a1a4') return;
    checksums.delete(measurement);
    sourceTransition = {before,steps:[
      {migration:measurement,sqlSha256:measurementSha256,before,after:intermediate},
      {migration,sqlSha256,before:intermediate,after:tracking},
      ...(grouped ? [{migration:departures,sqlSha256:departuresSha256,before:tracking,after}] : []),
    ],after};
  } else if (after.count!==559 || after.sha256!=='07f8c1c934499b78dd4b0bcd44ffe340af46ad9a158ddea52b87fe77a9cc2218') return;
  if (checksums.size!==before.count || ledger(checksums).sha256!==before.sha256) return;
  // The Prisma tree identifies the transition, not the capabilities of the
  // application CLI. Only the original Paper-only CLI warrants that diagnosis.
  // No source comparison proves that the host can execute a migration.
  const cli = 'backend/src/scripts/deployment-owned-migrations.ts';
  const paperOnly = git('ls-tree',candidate,'--',cli).trim() ===
    '100644 blob e250855ffe23c34bdd647f03a4da81430b57523a\t'+cli;
  // The private transaction, command and mounted-grant verifier were
  // reviewed together. Source identity cannot establish a live host grant.
  const backendTree = git('rev-parse','--verify',candidate+':backend').trim();
  const privateExecutor = grouped ? backendTree==='125e0630afcab34dba3a39da5776c22083667a88'
    : combined && backendTree==='96042a381524654adaa19fd05b3b4653a8952421';
  if (privateExecutor) {
    sourceTransition.privateExecutor = {
      backendTree,
      pending:sourceTransition.steps.map(step=>step.migration),
      releaseSetSha256:sha(sourceTransition.steps.map(step=>step.sqlSha256).join('\n')),
      hostAdmission:false,
    };
  }
  return {
    reason:grouped ? 'measurement-sms-then-grouped-departures-requires-protected-maintenance-and-worker-replacement'
      : combined ? 'measurement-constraint-then-sms-requires-protected-maintenance-dedicated-executor-and-worker-replacement'
      : 'sms-tracking-requires-protected-maintenance-dedicated-executor-and-worker-replacement',
    stopBeforeMutation:true, maintenanceReviewRequired:true, publicMigrationAuthorized:false,
    sourceTransition,
    blockers:[...(paperOnly ? ['protected-plan-ends-at-paper-receipt'] : []),
      ...(grouped ? ['grouped-departures-uniqueness-and-return-compatibility-required'] : []),
      ...(combined ? ['measurement-constraint-replacement-requires-protected-review'] : []),
      ...(privateExecutor ? ['native-sms-host-grant-and-drain-required','private-sms-executor-host-binding-required']
        : ['sms-tracking-executor-unavailable']),
      'native-refresh-requires-unchanged-worker-image','independent-sms-installation-readback-required','post-migration-catalog-verification-required'],
    requiredEvidence:[...(grouped ? ['verified-baseline-and-only-measurement-sms-then-grouped-departures-pending',
      'sms-activation-and-grants-verified-before-and-after-grouped-departures','grouped-departures-indexes-and-retained-writers-compatible']
      : combined ? ['verified-baseline-and-only-measurement-then-sms-pending'] : []),
      ...(combined ? ['existing-project-return-rows-and-rollback-writers-compatible-with-new-constraint',
      'basis-check-validated-before-unit-check-removal','measurement-ledger-verified-before-sms']
      : ['verified-baseline-and-only-sms-pending']),'public-writes-blocked',
      'worker-drained-and-database-quiet','existing-sms-holds-preserved',
      'fresh-checkpoint-and-independent-readback','leased-bounded-ddl-and-atomic-ledger-receipt',
      'post-migration-ledger-schema-runtime-grants-and-single-activation',
      'safe-worker-replacement-before-reopening','rollback-preserves-acknowledged-writes-and-sms-effects'],
  };
}

// Evaluate the API pair used by the private controller. The offline fleet
// wrapper below also checks every additional producer against this baseline.
export function reviewMigration(repository, api, candidate, reviewFile, reviewSha256) {
  const comparison = inspectSchemaCompatibility(repository,api,candidate);
  const identity = {format:'sabalan-erp-migration-review/v1',api,candidate,
    productionAdmission:false,onlineMutation:false,classification:comparison.classification};
  const refuse = reason => ({report:{...identity,route:'protected-maintenance',reason}});
  if (comparison.classification==='unchanged') {
    const current = ledger(catalog(repository,candidate).checksums);
    return {report:{...identity,route:'no-migration',before:current,after:current}};
  }
  if (comparison.reason==='unsupported-schema-change') {
    const blocker = smsMaintenanceBlocker(repository,api,candidate);
    if (blocker) return {report:{...identity,route:'protected-maintenance',...blocker}};
  }
  if (comparison.classification!=='nullable-addition') return refuse(comparison.reason);
  if (!reviewFile || !reviewSha256) return refuse('pinned-expansion-review-required');
  const proposal = plan(repository,api,candidate,reviewFile,reviewSha256);
  if (proposal.route!=='private-data-qualification' || proposal.stage!=='expand') {
    return refuse(proposal.reason ?? 'expansion-unproven');
  }
  const {migration,sqlSha256} = proposal.expansion;
  assert.equal(comparison.migration,directory+migration+'/migration.sql');
  const {checksums,sql} = catalog(repository,candidate,migration);
  assert.equal(checksums.get(migration),sqlSha256);
  const [,table,column,type] = parseNullableAddition(sql);
  assert.deepEqual(comparison.addition,{table,column,type});
  if (table === '_prisma_migrations' || table === 'deployment_operations') {
    return refuse('protected-migration-control-table');
  }
  const after = ledger(checksums);
  checksums.delete(migration);
  const before = ledger(checksums);
  assert.deepEqual(before,ledger(catalog(repository,api).checksums));
  return {proposal,report:{...identity,route:'private-expansion-only',reviewSha256,
    addition:comparison.addition,expansion:proposal.expansion,before,after,
    rollback:proposal.rollback,requiredEvidence:proposal.requiredEvidence}};
}

export function reviewMigrationFleet(repository, {api,worker,retainedApis,candidate}, ...review) {
  assert.ok(Array.isArray(retainedApis) && retainedApis.length<=255,'ERP_FLEET_INVENTORY_REQUIRED');
  const inventory = {api,worker,retainedApis,candidate};
  assert.ok([api,worker,...retainedApis,candidate].every(id =>
    typeof id==='string' && /^[a-f0-9]{40}$/.test(id)),'ERP_RELEASE_EXACT_COMMITS_REQUIRED');
  for (const id of new Set([worker,...retainedApis])) {
    if (id===api) continue;
    const comparison = inspectSchemaCompatibility(repository,id,api);
    if (comparison.classification!=='unchanged') {
      return {format:'sabalan-erp-migration-review/v1',...inventory,productionAdmission:false,
        onlineMutation:false,route:'protected-maintenance',reason:'producer-baseline-unproven',producer:id};
    }
  }
  const {report,proposal} = reviewMigration(repository,api,candidate,...review);
  if (report.route !== 'private-expansion-only') return {...report,...inventory};
  const producers = [...new Set([api,worker,...retainedApis])];
  for (const producer of producers) {
    if (!sharesExpansionRuntime(repository,producer,api)) {
      return {format:report.format,...inventory,productionAdmission:false,onlineMutation:false,
        route:'protected-maintenance',reason:'producer-runtime-unproven',producer};
    }
  }
  return {...report,...inventory, producers, candidateWorkers:proposal.candidateWorkers,
    retainedReadersVerified:false,
    stages:proposal.stages, rollback:{...report.rollback,worker,retainedApis,effects:'retain-current'}};
}

// The pair runner already verifies the serving and candidate APIs and the
// complete stored row. Read every additional supported API through its own
// host-bound slot on both sides of that same private code return.
export async function verifyRetainedExpansionReturn(report,receipt,observeRetained,rollback) {
  assert.equal(report.route,'private-expansion-only');
  assert.ok(Array.isArray(report.retainedApis));
  const readers = new Set(report.retainedApis);
  readers.delete(report.api);
  const {id,dataSha256,fileSha256,jobId} = receipt;
  const readAll = async () => {
    for (const commit of readers) {
      const observed = await observeRetained(commit,id);
      assert.deepEqual(observed,{id,commit,dataSha256,fileSha256,jobId,effects:1},
        'ERP_RETAINED_READER_CHANGED');
    }
  };
  // An extra probe failure must fail qualification without suppressing the
  // owner's already scheduled return. All original return gates still run.
  let priorFailure;
  try {
    await readAll();
  } catch (error) {
    priorFailure = new Error('ERP_RETAINED_PRE_RETURN_READ_FAILED',{cause:error});
  }
  const result = await rollback(receipt);
  assert.equal(result.productionAdmission,false);
  assert.equal(result.code,report.api);
  assert.equal(result.database,'retain-current');
  assert.equal(result.files,'retain-current');
  await readAll();
  if (priorFailure) throw priorFailure;
  return result;
}

// Call inside the private owner's transaction, after both LOCK statements
// and before inspecting the ledger. Read actual session settings and locks,
// never a caller's assertion that a timeout or relation lock was installed.
export async function assertExpansionLocks(tx,report) {
  assert.equal(report.route,'private-expansion-only');
  const {lockTimeoutMs,statementTimeoutMs} = report.expansion;
  assert.ok(Number.isSafeInteger(lockTimeoutMs) && lockTimeoutMs > 0 &&
    Number.isSafeInteger(statementTimeoutMs) && statementTimeoutMs > lockTimeoutMs);
  const rows = await tx.$queryRaw`
    SELECT (SELECT setting::int FROM pg_catalog.pg_settings WHERE name='lock_timeout') AS lock_ms,
           (SELECT setting::int FROM pg_catalog.pg_settings WHERE name='statement_timeout') AS statement_ms,
           bool_or(c.relname='_prisma_migrations' AND l.mode='ShareRowExclusiveLock') AS ledger,
           bool_or(c.relname=${report.addition.table} AND l.mode='ShareUpdateExclusiveLock') AS target
    FROM pg_catalog.pg_locks l
    JOIN pg_catalog.pg_class c ON c.oid=l.relation
    WHERE l.pid=pg_catalog.pg_backend_pid() AND l.granted AND l.locktype='relation'
      AND l.database=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database())
      AND c.relnamespace='public'::regnamespace`;
  assert.deepEqual(rows,[{lock_ms:lockTimeoutMs,statement_ms:statementTimeoutMs,ledger:true,target:true}],
    'ERP_EXPANSION_LOCKS_UNPROVEN');
}

// Consume a freshly computed report within the owner transaction. Never
// accept a serialized plan as authority to run SQL.
export function reconcileMigrationLedger(report,rows) {
  assert.ok(['no-migration','private-expansion-only'].includes(report.route),'ERP_MIGRATION_REVIEW_REQUIRED');
  const migration = report.expansion?.migration;
  const seen = new Map();
  for (const row of rows) {
    if (row.rolled_back===true && row.migration_name!==migration) continue;
    assert.ok(row.finished===true && row.rolled_back===false &&
      typeof row.migration_name==='string' && /^\d{14}_[a-z0-9_]+$/.test(row.migration_name) &&
      typeof row.checksum==='string' && /^[a-f0-9]{64}$/.test(row.checksum) &&
      !seen.has(row.migration_name),'ERP_MIGRATION_HISTORY_CHANGED');
    if (row.migration_name===migration) {
      assert.ok(row.applied_steps_count===1 && row.logs===null,'ERP_MIGRATION_HISTORY_CHANGED');
    }
    seen.set(row.migration_name,row.checksum);
  }
  const applied = seen.has(migration);
  const expected = applied ? report.after : report.before;
  assert.equal(seen.size,expected.count,'ERP_MIGRATION_HISTORY_INCOMPLETE');
  assert.equal(ledger(seen).sha256,expected.sha256,'ERP_MIGRATION_HISTORY_CHANGED');
  return applied ? 'expanded' : 'baseline';
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    assert.ok([4,6].includes(process.argv.length));
    const [repository,input,...review] = process.argv.slice(2);
    console.log(JSON.stringify(reviewMigrationFleet(repository,JSON.parse(input),...review),null,2));
  } catch {
    console.error('ERP_MIGRATION_REVIEW_UNAVAILABLE');
    process.exitCode = 1;
  }
}
