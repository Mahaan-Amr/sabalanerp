import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {inspectVersionedCandidate, inspectPairedUiCandidate} from './erp-blue-green-candidate.mjs';
import {inspectSchemaCompatibility} from './erp-schema-compatibility.mjs';

// Offline source review only. The caller must inventory all retained API
// producers. Runtime identity, live bindings and complete inventory are
// established independently by the protected owner.
export function reviewErpFleet(repository, input) {
  const {browser, api, worker, candidate, retainedApis} = input;
  if (!Array.isArray(retainedApis) || retainedApis.length > 255) throw Error('ERP_FLEET_INVENTORY_REQUIRED');
  const predecessors = [...new Set([browser, api, worker, ...retainedApis])];
  if (![candidate,...predecessors].every(id => typeof id === 'string' && /^[a-f0-9]{40}$/.test(id))) {
    throw Error('ERP_RELEASE_EXACT_COMMITS_REQUIRED');
  }
  const schema = predecessors.map(id => inspectSchemaCompatibility(repository, id, candidate));
  const split = api !== worker;
  const source = split
    ? inspectPairedUiCandidate(repository, browser, candidate)
    : inspectVersionedCandidate(repository, browser, candidate, worker);
  const blockers = [];
  if (schema.some(row => row.classification !== 'unchanged')) blockers.push('schema-or-history-review');
  if (source.route !== (split ? 'paired-ui-qualification' : 'versioned-api-qualification')) {
    blockers.push(source.reason);
  }
  if (split && api !== browser) blockers.push('unproven-browser-api-pair');
  // A prior paired API may run newer code than the worker. Never silently
  // substitute the worker as the rollback API or assume its writes match.
  const backend = id => execFileSync('git', ['--no-lazy-fetch','--no-replace-objects',
    'rev-parse','--verify',id+':backend'], {cwd:repository, encoding:'utf8', stdio:'pipe'}).trim();
  const currentTree = backend(api);
  if (split && backend(worker) !== currentTree) blockers.push('worker-compatibility-review');
  if ([...new Set(retainedApis)].some(id => backend(id) !== currentTree)) blockers.push('retained-api-review');
  if (predecessors.includes(candidate)) blockers.push('candidate-already-in-inventory');
  return {
    format:'sabalan-erp-offline-fleet/v1', productionAdmission:false,
    browser, api, worker, retainedApis, candidate, schema, source, blockers,
    route:blockers.length ? 'protected-maintenance' : 'private-qualification-only',
    rollback:blockers.length ? null : {
      browser, api, worker, database:'retain-current', files:'retain-current', effects:'retain-current',
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 4) throw Error('ERP_FLEET_INVENTORY_REQUIRED');
    console.log(JSON.stringify(reviewErpFleet(process.argv[2], JSON.parse(process.argv[3])), null, 2));
  } catch {
    console.error('ERP_FLEET_REVIEW_UNAVAILABLE');
    process.exitCode = 1;
  }
}
