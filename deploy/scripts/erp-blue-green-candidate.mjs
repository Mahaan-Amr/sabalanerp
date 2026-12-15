import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// This decision routes a candidate to private qualification. Actual installed
// image identities, browser compatibility, runtime ownership and recovery are
// observed by the release controller before any traffic change.
export function inspectBlueGreenCandidate(repository, servingCommit, candidateCommit) {
  const sha = /^[a-f0-9]{40}$/;
  if (![servingCommit, candidateCommit].every(value => typeof value === 'string' && sha.test(value))) {
    throw new Error('ERP_RELEASE_EXACT_COMMITS_REQUIRED');
  }
  const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args], {
    cwd: repository, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const result = (route, reason) => ({servingCommit, candidateCommit, route, reason});
  const maintenance = reason => result('protected-maintenance', reason);
  for (const id of [servingCommit, candidateCommit]) {
    if (git('cat-file', '-t', id).trim() !== 'commit') throw new Error('ERP_RELEASE_COMMIT_INVALID');
    if (git('ls-tree', id, '--', 'apps/sabalan-inquiry').length) return maintenance('legacy-inquiry-graph');
  }
  if (servingCommit === candidateCommit) return maintenance('same-version');
  if (git('merge-base', servingCommit, candidateCommit).trim() !== servingCommit) return maintenance('different-lineage');

  // Inspect deleted and renamed paths too. Neither a changed symlink nor a
  // submodule under frontend/src proves that all effective bytes are UI-only.
  const entries = git('diff', '--raw', '-z', '--no-renames', '--no-ext-diff', '--ignore-submodules=none',
    servingCommit, candidateCommit, '--').split('\0');
  if (entries.pop() !== '' || entries.length % 2 !== 0) throw new Error('ERP_RELEASE_DIFF_INVALID');
  if (!entries.length) return maintenance('same-tree');
  for (let i = 0; i < entries.length; i += 2) {
    const header = /^:(000000|100644) (000000|100644) [0-9a-f]+ [0-9a-f]+ [AMD]$/.exec(entries[i]);
    const file = entries[i+1];
    if (!header || !/^frontend\/(src\/|public\/)/.test(file)) return maintenance('runtime-or-shared-input-changed');
    if (/^frontend\/src\/(?:app\/api\/|pages\/api\/)|\/(?:route|middleware|proxy)\.[jt]sx?$/.test(file)) {
      return maintenance('server-handler-changed');
    }
  }
  return result('blue-green-qualification', 'frontend-only-source-change');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 5) throw new Error('Usage: erp-blue-green-candidate.mjs <repository> <serving-commit> <candidate-commit>');
    console.log(JSON.stringify(inspectBlueGreenCandidate(...process.argv.slice(2))));
  } catch {
    console.error('ERP_RELEASE_COMPARISON_UNAVAILABLE');
    process.exitCode = 1;
  }
}

