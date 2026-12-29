import {candidateGit, inspectPairedUiCandidate} from './erp-blue-green-candidate.mjs';
import {matchNullableAddition} from './erp-data-qualification.mjs';

const schema = 'backend/prisma/schema.prisma';
const migration = /^backend\/prisma\/migrations\/(\d{14})_[a-z0-9_]+\/migration\.sql$/;
const lock = 'backend/prisma/migrations/migration_lock.toml';

function catalog(tree) {
  const files = new Map();
  if (!tree.endsWith('\0')) return null;
  for (const entry of tree.split('\0').slice(0, -1)) {
    const match = /^100644 blob ([0-9a-f]{40})\t(.+)$/.exec(entry);
    if (!match || !(match[2] === schema || match[2] === lock || migration.test(match[2]))) return null;
    files.set(match[2], match[1]);
  }
  return files.has(schema) ? files : null;
}

export function inspectSchemaCompatibility(repository, servingCommit, candidateCommit) {
  const commits = [servingCommit, candidateCommit];
  if (!commits.every(id => typeof id === 'string' && /^[a-f0-9]{40}$/.test(id))) {
    throw Error('ERP_RELEASE_EXACT_COMMITS_REQUIRED');
  }
  const git = candidateGit(repository);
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
    // A replacement character from lossy decoding could hide a second
    // schema edit. Compare only committed, losslessly decoded inputs.
    const binary = candidateGit(repository,{binary:true});
    const decoder = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
    const read = hash => decoder.decode(binary(['cat-file','blob',hash]));
    const sql = read(after.get(added[0]));
    // Positive hazard signals only. Absence of a match proves nothing.
    if (/\b(?:DROP\s+(?:TABLE|COLUMN|TYPE)|RENAME\s+(?:TO|COLUMN)|TRUNCATE|SET\s+NOT\s+NULL)\b/i.test(sql) ||
        /\bADD\s+COLUMN\b[^;]*\bNOT\s+NULL\b/i.test(sql)) {
      return maintenance('incompatible', 'breaking-ddl-indicator');
    }
    if (!changed.length) return maintenance('uncertain', 'migration-without-schema');
    const addition = latest && matchNullableAddition(read(before.get(schema)), read(after.get(schema)), sql);
    if (addition) return {...maintenance('nullable-addition', 'single-optional-field'), addition, migration:added[0]};
  }
  return maintenance('uncertain', 'unsupported-schema-change');
}

// Equal Prisma trees alone do not prove that a retained producer runs
// the reviewed API code. Only reuse the existing UI-only source proof.
export function sharesExpansionRuntime(repository, producer, api) {
  return producer === api ||
    inspectPairedUiCandidate(repository,producer,api).route === 'paired-ui-qualification';
}
