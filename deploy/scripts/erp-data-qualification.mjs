import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {inspectBlueGreenCandidate} from './erp-blue-green-candidate.mjs';
import {BROWSER_SUPPORT_MS} from './browser-release-routing.mjs';

const schema = 'backend/prisma/schema.prisma';
const migrationPath = /^backend\/prisma\/migrations\/(\d{14}_[a-z0-9_]+)\/migration\.sql$/;

export function parseNullableAddition(sql) {
  return /^ALTER TABLE "([A-Za-z_]\w{0,62})" ADD COLUMN "([A-Za-z_]\w{0,62})" (TEXT|BOOLEAN|INTEGER);\n?$/.exec(sql);
}

export function matchNullableAddition(previous, current, sql, backfill = false) {
  const match = parseNullableAddition(sql);
  if (!match) return null;
  const [, table, field, type] = match;
  const scalar = {TEXT:'String', BOOLEAN:'Boolean', INTEGER:'Int'}[type];
  const lines = current.split('\n');
  const oldLines = previous.split('\n');
  const index = lines.findIndex((line, i) => line !== oldLines[i]);
  if (index < 0 || !new RegExp('^ +'+field+' +'+scalar+'\\? *$').test(lines[index])) return null;
  lines.splice(index, 1);
  if (lines.join('\n') !== previous || previous.includes('/*')) return null;
  const start = lines.slice(0, index).findLastIndex(line => /[{}]/.test(line));
  const model = /^model (\w+) \{$/.exec(lines[start]);
  const end = lines.findIndex((line, i) => i >= index && /[{}]/.test(line));
  if (!model || lines[end] !== '}') return null;
  const body = lines.slice(start+1, end).join('\n');
  const mapped = /^ +@@map\("(\w+)"\)$/m.exec(body);
  if ((mapped?.[1] ?? model[1]) !== table) return null;
  if (new RegExp('^[ \\t]*' + field + '\\b', 'm').test(body)) return null;
  // Only an unambiguous table mapping and literal column names are supported.
  const fields = mapped ? body.replace(mapped[0], '') : body;
  if (/@@(?:map|schema|ignore)\b/.test(fields)) return null;
  for (const line of fields.split('\n')) {
    if (!line.includes('@map')) continue;
    const column = /@map\("(\w+)"\)/.exec(line);
    if (!column || column[1] === field || line.replace(column[0], '').includes('@map')) return null;
  }
  if (backfill && (type !== 'TEXT' || field === 'id' || !/^ +id +(Int|String) +@id *$/m.test(body))) return null;
  return {table, column:field, type};
}

// Limit expansion to a single nullable field in one existing model. Compare
// complete committed blobs so unrelated edits or appended SQL cannot ride along.
function expansionFor(git, before, after, migration, backfill) {
  // A suffix can sort after an existing migration with the same timestamp.
  const history = git('ls-tree', '-rz', before, '--', 'backend/prisma/migrations/').split('\0');
  if (history.pop() !== '') return null;
  let hasMigration = false;
  for (const entry of history) {
    const blob = /^100644 blob [a-f0-9]{40}\t(.+)$/.exec(entry);
    if (!blob) return null;
    if (blob[1] === 'backend/prisma/migrations/migration_lock.toml') continue;
    const prior = migrationPath.exec(blob[1]);
    if (!prior || prior[1].slice(0, 14) >= migration.slice(0, 14)) return null;
    hasMigration = true;
  }
  if (!hasMigration) return null;
  const sql = git('cat-file', 'blob', after + ':backend/prisma/migrations/' + migration + '/migration.sql');
  const previous = git('cat-file', 'blob', before + ':' + schema);
  const current = git('cat-file', 'blob', after + ':' + schema);
  if (!matchNullableAddition(previous, current, sql, backfill)) return null;
  return {migration, sqlSha256:createHash('sha256').update(sql).digest('hex'),
    lockTimeoutMs:1000, statementTimeoutMs:5000};
}

// This CLI has no mutation or admission interface. The digest identifies a
// reviewed proposal. Actual runtime evidence is still required independently.
export function plan(repository, servingCommit, candidateCommit, file, reviewSha256) {
  const raw = readFileSync(file);
  if (createHash('sha256').update(raw).digest('hex') !== reviewSha256) throw Error('review changed');
  const review = JSON.parse(raw);
  const identity = {servingCommit, candidateCommit, reviewSha256, productionAdmission:false};
  const maintenance = reason => ({...identity, route:'protected-maintenance', reason});
  const base = inspectBlueGreenCandidate(repository, servingCommit, candidateCommit);
  if (base.route !== 'protected-maintenance' || base.reason !== 'runtime-or-shared-input-changed') {
    return maintenance(base.reason);
  }
  const git = (...args) => execFileSync('git', ['--no-lazy-fetch', '--no-replace-objects', ...args], {
    cwd:repository, encoding:'utf8', stdio:'pipe', maxBuffer:8 * 1024 ** 2,
  });
  const diff = git('diff', '--raw', '-z', '--no-renames', '--no-ext-diff', '--ignore-submodules=none',
    servingCommit, candidateCommit, '--').split('\0');
  if (diff.pop() !== '' || !diff.length || diff.length % 2) throw Error('invalid diff');
  let migration;
  let schemaChanged = false;
  for (let i = 0; i < diff.length; i += 2) {
    const file = diff[i+1];
    if (file === schema && diff[i].startsWith(':100644 100644 ') && diff[i].endsWith(' M')) {
      schemaChanged = true;
      continue;
    }
    const match = migrationPath.exec(file);
    if (!migration && match && diff[i].startsWith(':000000 100644 ') && diff[i].endsWith(' A')) {
      migration = match[1];
      continue;
    }
    if (!/^:(000000|100644) 100644 [a-f0-9]+ [a-f0-9]+ [AM]$/.test(diff[i])
      || !/^backend\/src\/(routes|controllers)\/[a-zA-Z0-9_/-]+\.ts$/.test(diff[i+1])) {
      return maintenance('unsupported-change');
    }
  }
  const expansion = migration && schemaChanged && expansionFor(git, servingCommit, candidateCommit, migration, review.backfill);
  if ((migration || schemaChanged) && !expansion) return maintenance('unsupported-schema-change');
  const expected = {format:'erp-data-review/v1', servingCommit, candidateCommit, stage:expansion ? 'expand' : 'api',
    supportedClients:'all', writes:'bidirectional', worker:'serving-only'};
  const backfill = Boolean(expansion) && isDeepStrictEqual(review,
    {...expected,format:'erp-data-review/v3',worker:'exclusive-after-publication',backfill:'id-to-text-if-null'});
  const candidateWorkers = backfill || Boolean(expansion) && isDeepStrictEqual(review,
    {...expected,format:'erp-data-review/v2',worker:'exclusive-after-publication'});
  if (!candidateWorkers && !isDeepStrictEqual(review, expected)) return maintenance('compatibility-unproven');
  return {...identity, route:'private-data-qualification', stage:review.stage,
    expansion, ...(backfill ? {backfill:review.backfill} : {}), database:'shared', workerOwner:candidateWorkers?'published-epoch':servingCommit, candidateWorkers, candidateStartupMutations:false,
    stages:expansion ? [
      {phase:'expand', requires:'verified-checkpoint-independent-readback-and-matching-ledger'},
      {phase:'backfill', requires:'verified-expansion-and-dual-writes', maxRowsPerTransaction:200,
        progress:backfill ? 'atomic-null-marker' : 'atomic-durable-cursor', conflict:'recheck-source-and-skip-newer-writes'},
      {phase:'activate', requires:'reconciled-backfill-and-bidirectional-writes'},
      {phase:'contract', route:'protected-maintenance', requires:'separate-release-after-dependents-retire'},
    ] : [{phase:'activate', requires:'bidirectional-writes'}],
    rollback:{code:servingCommit, database:'retain-current', files:'retain-current'},
    requiredEvidence:[
      'verify-immutable-pair-lease-and-independent-recovery',
      'prove-serving-worker-fence-and-inert-candidate',
      ...(expansion ? ['bound-ddl-and-reconcile-interrupted-ledger', 'verify-both-writers-on-expanded-schema'] : []),
      'exercise-both-apis-with-all-supported-clients',
      'interrupt-publication-and-reconcile-one-serving-epoch',
      'acknowledge-candidate-write-file-and-job',
      'drain-inflight-and-return-to-serving-code',
      'read-current-write-and-file-and-count-one-job-effect',
    ], browserSupportAfterLastServeMs:BROWSER_SUPPORT_MS};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 7) throw Error('arguments');
    console.log(JSON.stringify(plan(...process.argv.slice(2))));
  } catch {
    console.error('ERP_DATA_COMPARISON_UNAVAILABLE');
    process.exitCode = 1;
  }
}
