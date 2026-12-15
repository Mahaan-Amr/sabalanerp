import { execFileSync } from 'node:child_process';
import { repositoryRoot } from '../tests/partner-sales/harness/safety.mjs';

const base = process.argv[2];
if (!/^[a-f0-9]{40}$/.test(base)) throw new Error('Expected the PR base commit SHA.');

const git = (...args) => execFileSync('git', args, { cwd: repositoryRoot, encoding: 'utf8' });
// Include both sides of renames and deletions. The partner workflow already
// handles conventional route files, but "use server" has no filename constraint.
const changes = git('diff', '--name-status', '--no-renames', '-z', base, 'HEAD', '--', 'frontend/src/app').split('\0');
const hasDirective = (ref, file) => /^\s*['"]use server['"];/.test(git('show', ref + ':' + file));

for (let i = 0; i + 1 < changes.length; i += 2) {
  const status = changes[i];
  const file = changes[i + 1];
  if (!/\.[jt]sx?$/.test(file)) continue;
  if ((status !== 'D' && hasDirective('HEAD', file)) || (status !== 'A' && hasDirective(base, file))) {
    execFileSync(process.execPath, ['scripts/run-partner-sales-tests.mjs', 'check-inventory'],
      { cwd: repositoryRoot, stdio: 'inherit' });
    break;
  }
}
