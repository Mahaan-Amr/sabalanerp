import { spawnSync } from 'node:child_process';
import { stagedPaths } from './staged-files.mjs';

const paths = stagedPaths(true);
function check(...args) {
  const result = spawnSync(process.execPath, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (paths.some(file =>
  /^frontend\/src\/.*\.(css|jsx?|tsx?)$/s.test(file) ||
  /^docs\/design-system\/(migration-manifest|adoption-baseline)\.json$/.test(file) ||
  file === 'scripts/design-system-adoption.mjs'
)) {
  check('scripts/design-system-adoption.mjs', 'check', '--staged');
}

if (paths.some(file =>
  /^backend\/(src|scripts)\/.*\.(ts|[cm]?js)$/s.test(file) ||
  /^docker-compose\.(local|prod)\.yml$/.test(file) ||
  file === 'scripts/check-database-client-ownership.mjs'
)) {
  check('scripts/check-database-client-ownership.mjs', '--staged');
}
