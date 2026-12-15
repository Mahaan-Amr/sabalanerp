import { execFileSync } from 'node:child_process';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

// Disabling rename detection exposes both paths, including moves out of scope.
export const stagedPaths = (includeDeleted = false) => git(
  'diff', '--cached', '--no-renames', '--name-only', '-z',
  ...(includeDeleted ? [] : ['--diff-filter=ACMT'])
).split('\0').filter(Boolean);

export const indexedPaths = root => git('ls-files', '-z', '--', root).split('\0').filter(Boolean);
export const readIndex = file => git('show', ':' + file);
