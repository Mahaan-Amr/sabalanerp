import { execFileSync, spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import {
  buildInventory, renderInventory, isRouteFile, isActionSource, hasServerDirective,
} from '../tests/partner-sales/harness/inventory.mjs';
import { repositoryRoot } from '../tests/partner-sales/harness/safety.mjs';

const options = { cwd: repositoryRoot, encoding: 'utf8' };
const git = (...args) => execFileSync('git', args, options);
const inventory = 'docs/qa/partner-sales/inventory.md';

function needsDiscovery(base) {
  // Dispatch, new branches and multi-commit pushes can lack a shallow base.
  if (!base) return true;
  if (!/^[a-f0-9]{40}$/.test(base)) throw new Error('Expected a base commit SHA.');
  if (spawnSync('git', ['cat-file', '-e', base + '^{commit}'], options).status !== 0) return true;

  const changes = git('diff', '--name-status', '--no-renames', '-z', base, 'HEAD', '--',
    'frontend/src/app', 'backend/src/middleware/featureCatalog.ts',
    'backend/src/services/hrActionPermissionCatalog.ts', 'backend/prisma/schema.prisma',
    inventory, 'tests/partner-sales/harness/inventory.mjs', 'tests/partner-sales/harness/safety.mjs',
    'scripts/check-partner-inventory.mjs', 'scripts/design-system-e2e-preflight.mjs',
    '.github/workflows/partner-sales.yml').split('\0');
  for (let i = 0; i + 1 < changes.length; i += 2) {
    const status = changes[i];
    const file = changes[i + 1];
    if (!file.startsWith('frontend/src/app/')) return true;
    if (status !== 'M' && isRouteFile(file)) return true;
    if (!isActionSource(file)) continue;
    // Either side may declare an action, including a deletion or rename.
    if (status !== 'D' && hasServerDirective(git('show', 'HEAD:' + file))) return true;
    if (status !== 'A' && hasServerDirective(git('show', base + ':' + file))) return true;
  }
  return false;
}

if (needsDiscovery(process.argv[2])) {
  const expected = await readFile(new URL('../' + inventory, import.meta.url), 'utf8');
  if (expected.replaceAll('\r\n', '\n') !== renderInventory(await buildInventory())) {
    throw new Error('Route/action inventory drift. Regenerate and review the changed coverage rows.');
  }
}
