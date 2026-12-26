import {execFileSync} from 'node:child_process';
import {parseNullableAddition} from './erp-data-qualification.mjs';

const schema = 'backend/prisma/schema.prisma';
const migration = /^backend\/prisma\/migrations\/(\d{14})_[a-z0-9_]+\/migration\.sql$/;
const lock = 'backend/prisma/migrations/migration_lock.toml';

function catalog(tree) {
  const files = new Map();
  for (const entry of tree.split('\0').slice(0, -1)) {
    const match = /^100644 blob ([0-9a-f]{40})\t(.+)$/.exec(entry);
    if (!match || !(match[2] === schema || match[2] === lock || migration.test(match[2]))) return null;
    files.set(match[2], match[1]);
  }
  return files.has(schema) ? files : null;
}

function matchAddition(previous, current, sql) {
  const statement = parseNullableAddition(sql);
  if (!statement) return null;
  const [, table, column, type] = statement;
  const scalar = {TEXT:'String', BOOLEAN:'Boolean', INTEGER:'Int'}[type];
  const lines = current.split('\n');
  const old = previous.split('\n');
  const index = lines.findIndex((line, i) => line !== old[i]);
  if (index < 0 || !new RegExp('^ +'+column+' +'+scalar+'\\? *$').test(lines[index])) return null;
  lines.splice(index, 1);
  if (lines.join('\n') !== previous || previous.includes('/*')) return null;
  const start = lines.slice(0, index).findLastIndex(line => /[{}]/.test(line));
  const model = /^model (\w+) \{$/.exec(lines[start]);
  const end = lines.findIndex((line, i) => i >= index && /[{}]/.test(line));
  if (!model || lines[end] !== '}') return null;
  const body = lines.slice(start + 1, end);
  const mappings = body.filter(line => line.includes('@@map'));
  const name = mappings.length ? /^ +@@map\("(\w+)"\)$/.exec(mappings[0])?.[1] : model[1];
  if (mappings.length > 1 || name !== table || body.some(line =>
    line.includes('@@schema') || new RegExp('^\\s*'+column+'\\s').test(line) ||
    line.includes('@map("'+column+'")'))) return null;
  return {table, column, type};
}

export function inspectSchemaCompatibility(repository, servingCommit, candidateCommit) {
  const commits = [servingCommit, candidateCommit];
  if (!commits.every(id => typeof id === 'string' && /^[a-f0-9]{40}$/.test(id))) {
    throw Error('ERP_RELEASE_EXACT_COMMITS_REQUIRED');
  }
  const git = (...args) => execFileSync('git', ['--no-lazy-fetch', '--no-replace-objects', ...args], {
    cwd:repository, encoding:'utf8', stdio:'pipe', maxBuffer:8 * 1024 ** 2,
  });
  for (const id of commits) {
    if (git('cat-file', '-t', id).trim() !== 'commit') throw Error('ERP_RELEASE_COMMIT_INVALID');
  }
  const identity = {servingCommit, candidateCommit, productionAdmission:false};
  const maintenance = (classification, reason) => ({
    ...identity, classification, reason, route:'protected-maintenance',
    requiredEvidence:['serving-reader', 'candidate-reader', 'serving-writer', 'candidate-writer',
      'bounded-ddl-locks', 'rollback-preserves-acknowledged-writes'],
    rollback:{code:servingCommit, database:'retain-current'},
  });
  try {
    git('merge-base', '--is-ancestor', servingCommit, candidateCommit);
  } catch (error) {
    if (error.status !== 1) throw error;
    return maintenance('uncertain', 'different-lineage');
  }
  const [before, after] = commits.map(id => catalog(git('ls-tree', '--full-tree', '-rz', id, '--', 'backend/prisma')));
  if (!before || !after) return maintenance('uncertain', 'unsupported-catalog');
  const added = [...after.keys()].filter(file => !before.has(file));
  const changed = [...before.keys()].filter(file => before.get(file) !== after.get(file));
  const latest = [...before.keys()].filter(file => migration.test(file)).at(-1);
  if (changed.some(file => file !== schema) || added.includes(lock) ||
      (latest && added.some(file => migration.exec(file)[1] <= migration.exec(latest)[1]))) {
    return maintenance('history-changed', 'migration-history-not-append-only');
  }
  if (!added.length && !changed.length) return {...identity, classification:'unchanged'};
  if (added.length === 1) {
    const read = hash => git('cat-file', 'blob', hash);
    const sql = read(after.get(added[0]));
    // Positive hazard signals only. Absence of a match proves nothing.
    if (/\b(?:DROP\s+(?:TABLE|COLUMN|TYPE)|RENAME\s+(?:TO|COLUMN)|TRUNCATE|SET\s+NOT\s+NULL)\b/i.test(sql) ||
        /\bADD\s+COLUMN\b[^;]*\bNOT\s+NULL\b/i.test(sql)) {
      return maintenance('incompatible', 'breaking-ddl-indicator');
    }
    if (!changed.length) return maintenance('uncertain', 'migration-without-schema');
    const addition = matchAddition(read(before.get(schema)), read(after.get(schema)), sql);
    if (addition) return {...maintenance('nullable-addition', 'single-optional-field'), addition, migration:added[0]};
  }
  return maintenance('uncertain', 'unsupported-schema-change');
}
