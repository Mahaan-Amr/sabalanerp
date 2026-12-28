// Offline only. Use the same inventory and optional pinned review as
// erp-migration-review.mjs, including the serving browser commit.
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {candidateGit} from './erp-blue-green-candidate.mjs';
import {reviewErpFleet} from './erp-fleet-review.mjs';
import {reviewMigrationFleet} from './erp-migration-review.mjs';

const diagnostic = {
  format:'sabalan-erp-next-release-plan/v1',
  productionAdmission:false, onlineMutation:false, imageReuseVerified:false,
  // The native operator checks the active rotation policy and exact pair.
  controllerPairVerified:false,
  route:'protected-maintenance',
};

export function nextReleasePlan(repository, inventory, ...review) {
  const fleet = reviewErpFleet(repository, inventory);
  const migration = reviewMigrationFleet(repository, inventory, ...review);
  const {browser, api, worker, candidate} = fleet;
  const git = candidateGit(repository);
  // Directory comparisons describe source only. Shared inputs and retained
  // producers remain subject to the full controller decisions below.
  const tree = (commit, dir) => git('rev-parse','--verify',commit+':'+dir).trim();
  const changed = (commit, dir) => tree(commit,dir) !== tree(candidate,dir);
  const sourceChanged = {
    frontend:changed(browser,'frontend'),
    api:changed(api,'backend'),
    worker:changed(worker,'backend'),
  };
  const route = migration.route === 'no-migration' && fleet.route === 'private-qualification-only'
    ? fleet.route : diagnostic.route;
  // Only identify the private preview check. The artifact owner must still
  // verify the pinned manifest, installed images and live serving topology.
  const preview = route === 'private-qualification-only' && fleet.source.reason === 'same-runtime-first-pair';
  return {...diagnostic, route, sourceChanged, fleet, migration,
    backendImageReuseCheck:preview ? 'private-preview-only' : null};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [repository,input,...review] = process.argv.slice(2);
    if (![0,2].includes(review.length)) throw Error('ERP_RELEASE_PLAN_ARGUMENTS_INVALID');
    console.log(JSON.stringify(nextReleasePlan(repository,JSON.parse(input),...review),null,2));
  } catch {
    console.log(JSON.stringify({...diagnostic, error:'ERP_NEXT_RELEASE_REVIEW_UNAVAILABLE'}));
    process.exitCode = 1;
  }
}
