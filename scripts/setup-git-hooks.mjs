import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const gitDirectory = path.join(repositoryRoot, '.git');

if (!fs.existsSync(gitDirectory)) {
  process.stdout.write('No Git worktree detected; repository safety hooks were not configured.\n');
  process.exit(0);
}

const current = spawnSync('git', ['config', '--get', 'core.hooksPath'],
  { cwd: repositoryRoot, encoding: 'utf8' });
if (current.status === 0) {
  if (current.stdout.trimEnd() !== '.githooks') {
    console.warn('Preserved custom core.hooksPath. Run .githooks/pre-commit from your existing pre-commit hook to enable repository checks.');
  }
  process.exit(0);
}
if (current.status !== 1) {
  console.error(current.stderr || 'Unable to inspect Git hook configuration.');
  process.exit(current.status ?? 1);
}

const result = spawnSync(
  'git',
  ['config', '--local', 'core.hooksPath', '.githooks'],
  { cwd: repositoryRoot, encoding: 'utf8' }
);

if (result.status !== 0) {
  process.stderr.write(result.stderr || 'Unable to configure repository Git hooks.\n');
  process.exit(result.status ?? 1);
}

process.stdout.write('Configured design-system and database-ownership pre-commit gates.\n');
