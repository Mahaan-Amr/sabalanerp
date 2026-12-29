import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {apiReviewDiff, candidateGit, inspectVersionedCandidate, inspectPairedUiCandidate} from './erp-blue-green-candidate.mjs';
import {inspectSchemaCompatibility} from './erp-schema-compatibility.mjs';

// Offline source review only. The caller must inventory all retained API
// producers. Runtime identity, live bindings and complete inventory are
// established independently by the protected owner.
function inventory(repository, input) {
  const {browser, api, worker, candidate, retainedApis} = input;
  if (!Array.isArray(retainedApis) || retainedApis.length > 255) throw Error('ERP_FLEET_INVENTORY_REQUIRED');
  const predecessors = [...new Set([browser, api, worker, ...retainedApis])];
  if (![candidate,...predecessors].every(id => typeof id === 'string' && /^[a-f0-9]{40}$/.test(id))) {
    throw Error('ERP_RELEASE_EXACT_COMMITS_REQUIRED');
  }
  const schema = predecessors.map(id => inspectSchemaCompatibility(repository, id, candidate));
  return {predecessors, schema};
}

export function reviewErpFleet(repository, input) {
  const {browser, api, worker, candidate, retainedApis} = input;
  const {predecessors, schema} = inventory(repository, input);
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
  const git = candidateGit(repository);
  const backend = id => git('rev-parse','--verify',id+':backend').trim();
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

// Separate from the UI path. The protected caller must verify the independent
// review and its evidence, then supply its pinned digest OUTSIDE candidate
// input. A computed proposal alone cannot authorize even private qualification.
export function reviewErpApiFleet(repository, input, approvedReviewSha256) {
  const {browser, api, worker, candidate, retainedApis, publicationSha256, workerSha256} = input;
  const {predecessors, schema} = inventory(repository, input);
  const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  const base = {format:'sabalan-erp-api-fleet/v1', productionAdmission:false, onlineMutation:false,
    browser, api, worker, candidate, retainedApis, schema};
  const refuse = reason => ({...base, route:'protected-maintenance', blockers:[reason], rollback:null});
  if (browser !== api || api === worker) return refuse('paired-api-predecessor-required');
  if (predecessors.includes(candidate)) return refuse('candidate-already-in-inventory');
  if (schema.some(row => row.classification !== 'unchanged')) return refuse('schema-or-history-review');
  if (!digest(publicationSha256) || !digest(workerSha256)) return refuse('fleet-identity-required');
  const git = candidateGit(repository);
  if (git('ls-tree',candidate,'--','apps/sabalan-inquiry')) return refuse('legacy-inquiry-graph');
  const comparisons = [];
  for (const id of [...predecessors].sort()) {
    const diff = apiReviewDiff(git, id, candidate);
    if (diff.blocker) return refuse(diff.blocker);
    if (id === api && !diff.changes.length &&
        git('rev-parse',api+'^{tree}').trim() === git('rev-parse',candidate+'^{tree}').trim()) {
      return refuse('same-tree');
    }
    comparisons.push(diff);
  }
  if (!comparisons.some(row => row.changes.length)) return refuse('use-paired-ui-review');
  const tree = name => git('rev-parse','--verify',candidate+':'+name).trim();
  const backendTree = tree('backend'), operationsTree = tree('deploy');
  const rollback = {browser, api, worker, database:'retain-current', files:'retain-current', effects:'retain-current'};
  const review = {
    format:'sabalan-erp-api-read-review/v1', publicationSha256, workerSha256,
    browser, api, worker, retainedApis:[...retainedApis].sort(), candidate, backendTree, operationsTree,
    comparisons, rollback,
    requiredEvidence:['read-only-delta-with-unchanged-authorization-and-audit',
      'unchanged-writes-files-jobs-and-external-effects','single-unchanged-worker-and-inert-api',
      'preserve-all-published-browser-api-and-socket-bindings',
      'prior-api-return-with-current-writes-and-retained-candidate-bindings'],
  };
  const reviewSha256 = createHash('sha256').update(JSON.stringify(review)).digest('hex');
  if (approvedReviewSha256 !== reviewSha256) {
    return {...refuse('independent-api-review-required'), review, reviewSha256};
  }
  return {...base, route:'private-qualification-only', blockers:[], rollback, review, reviewSha256,
    source:{route:'paired-api-qualification', reason:'reviewed-api-read-change', productionAdmission:false,
      servingCommit:browser, candidateCommit:candidate, backendCommit:worker, workerOwner:worker,
      backendTree, operationsTree, reviewSha256, rollback}};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const proposal = process.argv.length === 5 && process.argv[4] === '--api-proposal';
    if (!proposal && process.argv.length !== 4) throw Error('ERP_FLEET_INVENTORY_REQUIRED');
    const inspect = proposal ? reviewErpApiFleet : reviewErpFleet;
    console.log(JSON.stringify(inspect(process.argv[2], JSON.parse(process.argv[3])), null, 2));
  } catch {
    console.error('ERP_FLEET_REVIEW_UNAVAILABLE');
    process.exitCode = 1;
  }
}
