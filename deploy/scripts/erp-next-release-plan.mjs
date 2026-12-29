// Offline planning is the default. Use the same inventory and optional pinned review as
// erp-migration-review.mjs, adding browser and the reviewed operations commit.
// node deploy/scripts/erp-next-release-plan.mjs . "$inventory" [review sha256]
// Explicit on-host diagnostic only: --operator <operations> <candidate> api-readiness <request-sha256>
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {lstatSync} from 'node:fs';
import {execFileSync,spawnSync} from 'node:child_process';
import {readPinnedContent} from './prebuilt-release-plan.mjs';
import {fileURLToPath} from 'node:url';
import {candidateGit} from './erp-blue-green-candidate.mjs';
import * as fleetReview from './erp-fleet-review.mjs';
import {reviewMigrationFleet} from './erp-migration-review.mjs';

const diagnostic = {
  format:'sabalan-erp-next-release-plan/v1',
  productionAdmission:false, onlineMutation:false, imageReuseVerified:false,
  // The native operator checks the active rotation policy and exact pair.
  controllerPairVerified:false,
  route:'protected-maintenance',
  stopBeforeMutation:true, publicMigrationAuthorized:false,
  maintenanceReviewRequired:true, migrationStatus:'uncertain',
  reason:'review-unavailable',
};

// Describe the migration review separately from the release route. A
// private expansion never supplies an operator command for a public change.
function migrationStatus(migration) {
  if (migration.route==='no-migration' || migration.route==='private-expansion-only') return migration.route;
  return migration.classification ?? 'uncertain';
}

export function nextReleasePlan(repository, inventory, ...review) {
  const fleet = fleetReview.reviewErpFleet(repository, inventory);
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
  const {operations} = inventory;
  const apiChange = browser === api && api !== worker && sourceChanged.api;
  const pairing = fleet.source.route === 'paired-ui-qualification' ? 'paired-ui-qualification'
    : preview ? 'same-runtime-first-pair' : fleet.source.route;
  const rotation = route === 'private-qualification-only' && pairing === 'paired-ui-qualification'
    && api === browser && api !== worker && fleet.blockers.length === 0
    && fleet.schema.every(row => row.classification === 'unchanged')
    && fleet.source.backendTree === tree(api,'backend') && fleet.source.operationsTree === tree(api,'deploy')
    && !sourceChanged.api && !sourceChanged.worker;
  let blocker = null;
  if (migration.route === 'private-expansion-only') blocker = 'private-expansion-not-publicly-authorized';
  else if (migration.route !== 'no-migration') blocker = migration.reason || 'migration-review-unproven';
  else if (route !== 'private-qualification-only') blocker = fleet.blockers[0] || 'fleet-review-unproven';
  else if (apiChange) blocker = 'independent-api-review-required';
  else if (typeof operations !== 'string' || !/^[a-f0-9]{40}$/.test(operations)) {
    blocker = 'exact-operations-commit-required';
  } else if (operations !== candidate && !preview && !rotation) {
    blocker = 'separate-controller-unsupported-pair';
  } else if (git('cat-file','-t',operations).trim() !== 'commit' ||
      !/^100(?:644|755) blob /.test(git('ls-tree',operations,'--','deploy/scripts/erp_release_operator.py'))) {
    blocker = 'operator-source-unavailable';
  } else if (operations !== candidate && rotation && !supportsPairedRotation(repository,operations)) {
    blocker = 'paired-rotation-operator-unproven';
  }
  // The offline result is never an input to the supervised operator.
  const operator = blocker ? null : {
    prefix:['--operator',operations,candidate],
    release:['release','<reviewed-request-digest>'],
    observe:['observe','<reviewed-request-digest>','<current-head>'],
    return:['return','<reviewed-request-digest>','<promoted-head>'],
  };
  return {...diagnostic, route:blocker ? diagnostic.route : route,
    migrationStatus:migrationStatus(migration), maintenanceReviewRequired:blocker !== null,
    reason:blocker ?? 'private-qualification-only', sourceChanged, fleet, migration,
    controller:{candidate,operations:operations ?? null,pairing,blocker,operator},
    ...(apiChange && {apiReadiness:readinessGuidance(repository,fleet,migration,inventory)}),
    backendImageReuseCheck:!blocker && preview ? 'private-preview-only' : null};
}

// One reviewed set. All four Git blobs from b118d00b46f7933932e73686519972c372006912.
// The installed operations checkout may differ from both this planner and
// the application. Do not infer support from a filename or run a help probe.
const readinessFiles = {
  'erp_release_operator.py':'2d6a6cef469d955a116133f9496ccc99d52cfe41190feefc94455fb6f205018a',
  'erp-blue-green-preview.mjs':'60468cd5568d08e14d129f1109d94da371be8fd32026d8580a8a4c030987955d',
  'erp-api-readiness.mjs':'96e86a55d3ea5780b24c74e4b4e29c8396282be789a94d29d7ea9c8ca8cef1c0',
  'prebuilt-release-plan.mjs':'2f980d4dfd6a9bef9f5b053a99f924937a901fb4deeaf51a5ee24b4c189afa0e',
};

// Enroll the reviewed refresh companion together with the rotation-capable
// operator above. Until both are reviewed the split follow-up stays closed.
const rotationRefreshSha256 = 'd15e9f49f2e5c1d6f8422276bd53882c6686494b4d2dd8e0e71364181e510364';

function supportsPairedRotation(repository,operations) {
  if (!rotationRefreshSha256) return false;
  return matchesOperationsFiles(repository,operations,[['erp_release_operator.py',readinessFiles['erp_release_operator.py']],
    ['erp_edge_refresh.py',rotationRefreshSha256]]);
}

function matchesOperationsFiles(repository,operations,files) {
  const git = candidateGit(repository,{binary:true});
  return files.every(([file,expected]) => {
    const relative = 'deploy/scripts/'+file;
    const entry = git(['ls-tree',operations,'--',relative]).toString();
    if (!/^100(?:644|755) blob /.test(entry)) return false;
    return createHash('sha256').update(git(['cat-file','blob',operations+':'+relative])).digest('hex') === expected;
  });
}

function readinessGuidance(repository,fleet,migration,{operations,publicationSha256,workerSha256}) {
  const unavailable = reason => ({reason,command:null});
  if (migration.route !== 'no-migration' || fleet.schema.some(row => row.classification !== 'unchanged')) {
    return unavailable(migration.reason || 'schema-or-history-review');
  }
  if (typeof fleetReview.reviewErpApiFleet !== 'function') return unavailable('api-fleet-review-unavailable');
  const {browser,api,worker,candidate,retainedApis} = fleet;
  let proposal;
  try {
    // Only observed identities enter the proposal. No approval is supplied.
    proposal = fleetReview.reviewErpApiFleet(repository,{browser,api,worker,candidate,retainedApis,
      publicationSha256,workerSha256});
  } catch {
    return unavailable('api-fleet-review-unavailable');
  }
  const [reason] = proposal.blockers;
  if (reason !== 'independent-api-review-required') return unavailable(reason || 'api-proposal-unproven');
  if (proposal.blockers.length !== 1 || proposal.route !== 'protected-maintenance' ||
      proposal.review?.format !== 'sabalan-erp-api-read-review/v1' || proposal.productionAdmission !== false ||
      proposal.onlineMutation !== false || proposal.review.candidate !== candidate ||
      proposal.review.publicationSha256 !== publicationSha256 || proposal.review.workerSha256 !== workerSha256 ||
      !proposal.review.comparisons.some(row => row.from === api && row.changes.length > 0)) {
    return unavailable('api-proposal-unproven');
  }
  if (typeof operations !== 'string' || !/^[a-f0-9]{40}$/.test(operations)) {
    return unavailable('exact-operations-commit-required');
  }
  try {
    if (candidateGit(repository)('cat-file','-t',operations).trim() !== 'commit') {
      return unavailable('exact-operations-commit-required');
    }
    if (!matchesOperationsFiles(repository,operations,Object.entries(readinessFiles))) {
      return unavailable('api-readiness-files-mismatch');
    }
  } catch {
    return unavailable('api-readiness-operations-unavailable');
  }
  return {reason,command:['--operator',operations,candidate,'api-readiness','<request-sha256>']};
}

function verifyReadiness(operations,candidate,digest,pinned) {
  const request = pinned('api-readiness',digest);
  assert.deepEqual(Object.keys(request).sort(),['arm','candidate','format','manifest','operations','treeSha256']);
  assert.equal(request.format,'sabalan-api-readiness-request/v1');
  assert.equal(request.operations,operations);
  assert.equal(request.candidate,candidate);
  for (const hash of [request.arm,request.treeSha256,request.manifest]) assert.match(hash,/^[a-f0-9]{64}$/);
  const artifact = pinned('api-artifact',request.manifest);
  assert.equal(artifact.format,'sabalan-qualified-erp-artifacts/v1');
  assert.equal(artifact.commit,candidate);
}

function verifyOperatorFiles(base,operations,readiness) {
  const checkout = base+'/operator-'+operations;
  const git = (...args) => execFileSync('/usr/bin/git',['--no-replace-objects',...args],{
    cwd:checkout,stdio:['ignore','pipe','pipe'],timeout:10000,
    env:{PATH:'/usr/bin:/bin',GIT_ALLOW_PROTOCOL:'',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'},
  });
  assert.equal(git('rev-parse','--show-toplevel').toString(),checkout+'\n');
  assert.equal(git('rev-parse','--verify','HEAD').toString().trim(),operations);
  assert.equal(git('cat-file','-t',operations).toString().trim(),'commit');
  const files = readiness ? Object.keys(readinessFiles) : ['erp_release_operator.py','erp_edge_refresh.py'];
  for (const file of files) {
    const relative = 'deploy/scripts/'+file;
    const entry = git('ls-tree','-z',operations,'--',relative).toString();
    assert.match(entry,/^100(?:644|755) blob [a-f0-9]{40}\t/);
    assert.equal(entry.slice(entry.indexOf('\t')+1),relative+'\0');
    const hash = readiness ? readinessFiles[file] : undefined;
    const installed = readPinnedContent(checkout+'/'+relative,hash,{maximum:1024*1024});
    assert.ok(installed.equals(git('cat-file','blob',operations+':'+relative)));
    if (readiness && file !== 'erp_release_operator.py') {
      readPinnedContent(base+'/'+operations+'/'+relative,hash,{maximum:1024*1024});
    }
  }
  // The supervised operator owns FD9, the complete observer tree, ARMED
  // state and before/after observations. Its report remains in the private log.
}

// Explicit on-host forwarding only. A successful exit means the supervisor
// accepted the launch. Its journal and observer own the actual outcome.
function forward([operations,candidate,action,digest,...heads]) {
  assert.ok(process.platform === 'linux' && process.getuid() === 0 && process.getgid() === 0);
  for (const id of [operations,candidate]) assert.match(id,/^[a-f0-9]{40}$/);
  assert.ok(['api-readiness','release','observe','return'].includes(action));
  assert.equal(heads.length,action === 'observe' || action === 'return' ? 1 : 0);
  for (const head of heads) assert.match(head,/^[a-f0-9]{64}$/);
  const base = '/var/lib/sabalan-blue-green';
  const script = base+'/operator-'+operations+'/deploy/scripts/erp_release_operator.py';
  for (let dir = path.dirname(script); dir !== '/'; dir = path.dirname(dir)) {
    const stat = lstatSync(dir);
    assert.ok(stat.isDirectory() && stat.uid === 0 && !(stat.mode & 0o022));
  }
  const pinned = (name,pin) => {
    assert.match(pin,/^[a-f0-9]{64}$/);
    return JSON.parse(readPinnedContent(base+'/'+name+'-'+pin+'.json',pin,{privatePlan:true,maximum:65536}));
  };
  if (action === 'api-readiness') {
    verifyReadiness(operations,candidate,digest,pinned);
  } else {
    const request = pinned('release',digest);
    const plan = pinned('refresh',request.refresh);
    assert.equal(plan.operations,operations);
    assert.equal(Object.hasOwn(plan,'candidate') ? plan.candidate : operations,candidate);
  }
  verifyOperatorFiles(base,operations,action === 'api-readiness');
  const child = spawnSync('/usr/bin/python3',['-IB',script,action,digest,...heads],{
    cwd:'/opt/sabalanerp',stdio:['ignore','inherit','inherit'],
    env:{PATH:'/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',HOME:'/root',LC_ALL:'C'},
  });
  assert.ifError(child.error);
  return child.status ?? 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--operator') {
    try {
      process.exitCode = forward(process.argv.slice(3));
    } catch {
      console.error(process.argv[5] === 'api-readiness' ? 'ERP_API_READINESS_UNAVAILABLE' : 'ERP_OPERATOR_FORWARDING_FAILED');
      process.exitCode = 1;
    }
  } else {
    try {
      const [repository,input,...review] = process.argv.slice(2);
      if (![0,2].includes(review.length)) throw Error('ERP_RELEASE_PLAN_ARGUMENTS_INVALID');
      console.log(JSON.stringify(nextReleasePlan(repository,JSON.parse(input),...review),null,2));
    } catch {
      console.log(JSON.stringify({...diagnostic, error:'ERP_NEXT_RELEASE_REVIEW_UNAVAILABLE'}));
      process.exitCode = 1;
    }
  }
}
