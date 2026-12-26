import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {parseNullableAddition, plan} from './erp-data-qualification.mjs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {inspectSchemaCompatibility} from './erp-schema-compatibility.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const directory = 'backend/prisma/migrations/';

// Hash Git blobs, never a working tree or a caller-provided migration catalog.
function catalog(repository, commit, migration) {
  const git = (args, input) => execFileSync('git',['--no-lazy-fetch','--no-replace-objects',...args],{
    cwd:repository, input, maxBuffer:64*1024*1024, stdio:'pipe',
  });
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
  return {...reviewMigration(repository,api,candidate,...review).report,...inventory};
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
