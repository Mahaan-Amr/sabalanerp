import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// The native host ships Git 2.43 without --no-lazy-fetch. Never retry
// a failed object lookup. Restrict this compatibility path to a full clone
// and deny every transport even if configuration changes during inspection.
export function candidateGit(repository, {binary=false}={}) {
  const options = {
    cwd: repository, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {...process.env, GIT_ALLOW_PROTOCOL:'', GIT_NO_LAZY_FETCH:'1', GIT_TERMINAL_PROMPT:'0'},
  };
  const run = (...args) => execFileSync('git', args, options);
  const client = flags => binary
    ? (args,input) => execFileSync('git',[...flags,...args],{...options,stdio:'pipe',input,encoding:null,maxBuffer:64*1024**2})
    : (...args) => run(...flags,...args);
  if (!/^git version 2\.43\.\d+$/.test(run('--version').trim())) {
    return client(['--no-lazy-fetch','--no-replace-objects']);
  }
  const local = (...args) => run('--no-replace-objects', ...args);
  const keys = local('config', '--includes', '--null', '--name-only', '--list').split('\0');
  if (keys.some(key => /^(extensions\.partialclone|remote\..*\.(promisor|partialclonefilter))$/is.test(key))
      || local('rev-parse', '--is-shallow-repository').trim() !== 'false') {
    throw new Error('ERP_RELEASE_FULL_CLONE_REQUIRED');
  }
  return client(['--no-replace-objects']);
}

// This decision routes a candidate to private qualification. Actual installed
// image identities, browser compatibility, runtime ownership and recovery are
// observed by the release controller before any traffic change.
export function inspectBlueGreenCandidate(repository, servingCommit, candidateCommit) {
  const sha = /^[a-f0-9]{40}$/;
  if (![servingCommit, candidateCommit].every(value => typeof value === 'string' && sha.test(value))) {
    throw new Error('ERP_RELEASE_EXACT_COMMITS_REQUIRED');
  }
  const git = candidateGit(repository);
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
  let sourceChanged = false;
  for (let i = 0; i < entries.length; i += 2) {
    const header = /^:(000000|100644) (000000|100644) [0-9a-f]+ [0-9a-f]+ [AMD]$/.exec(entries[i]);
    const file = entries[i+1];
    if (!header || !/^frontend\/(src\/|public\/)/.test(file)) return maintenance('runtime-or-shared-input-changed');
    const metadata = file.startsWith('frontend/src/app/')
      && /\/(?:sitemap|robots|manifest|(?:icon|apple-icon|opengraph-image|twitter-image)\d*)\.[cm]?[jt]sx?$/.test(file);
    if (metadata || /^frontend\/src\/(?:app\/api\/|pages\/api(?:\/|\.)|instrumentation\.)|\/(?:route|middleware|proxy)\.[cm]?[jt]sx?$/.test(file)) {
      return maintenance('server-handler-changed');
    }
    if (file.startsWith('frontend/src/') && /\.[cm]?[jt]sx?$/.test(file)) sourceChanged = true;
  }
  // A changed helper may feed an unchanged server action. Conservatively
  // scan both source trees for directives without inferring an import graph.
  if (sourceChanged) {
    try {
      git('grep', '-q', '-F', '-e', '"use server"', '-e', "'use server'",
        servingCommit, candidateCommit, '--', ':(literal)frontend/src');
      return maintenance('server-handler-changed');
    } catch (error) {
      if (error.status !== 1) throw error;
    }
  }
  return result('blue-green-qualification', 'frontend-only-source-change');
}

// Only for an already qualified, physically observed versioned predecessor.
// A fresh browser receives its own API carrier with identical runtime sources.
export function inspectPairedUiCandidate(repository,servingCommit,candidateCommit) {
  const ui=inspectBlueGreenCandidate(repository,servingCommit,candidateCommit);
  if (ui.route!=='blue-green-qualification') return ui;
  const git = candidateGit(repository);
  const tree=(commit,dir)=>git('rev-parse','--verify',commit+':'+dir).trim();
  const backendTree=tree(servingCommit,'backend'),operationsTree=tree(servingCommit,'deploy');
  if (backendTree!==tree(candidateCommit,'backend') || operationsTree!==tree(candidateCommit,'deploy')) {
    return {...ui,route:'protected-maintenance',reason:'paired-runtime-changed'};
  }
  return {...ui,route:'paired-ui-qualification',backendTree,operationsTree,productionAdmission:false};
}

// An API carrier needs separate approval of the exact operations and runtime
// trees. Never promote this result through the existing frontend-only lane.
export function inspectVersionedCandidate(repository, servingCommit, candidateCommit, backendCommit) {
  const identity = {servingCommit, candidateCommit, backendCommit, productionAdmission:false};
  const maintenance = reason => ({...identity, route:'protected-maintenance', reason});
  const browser = inspectBlueGreenCandidate(repository, servingCommit, candidateCommit);
  // The first paired slot after same-release adoption can reuse the reviewed
  // standalone runtime sources. A split predecessor must use its own proof.
  if (servingCommit === backendCommit && browser.route === 'blue-green-qualification') {
    const pair = inspectPairedUiCandidate(repository, servingCommit, candidateCommit);
    if (pair.route !== 'paired-ui-qualification') return maintenance(pair.reason);
    return versioned('same-runtime-first-pair', pair.backendTree, pair.operationsTree);
  }
  const api = inspectBlueGreenCandidate(repository, backendCommit, candidateCommit);
  if (browser.reason !== 'runtime-or-shared-input-changed' || api.reason !== browser.reason) {
    return maintenance('unsupported-version-pair');
  }
  const git = candidateGit(repository);
  const tree = (commit, name) => /^040000 tree ([a-f0-9]{40})\t/.exec(git('ls-tree',commit,'--',name))?.[1];
  // Pins cover all browser source and the actual standalone API predecessor.
  // Changes to API write semantics, file paths, schema, shared packages,
  // dependencies, or non-guardian code require a new compatibility review.
  if (tree(backendCommit,'backend') !== '017918450ca3e21329c8b95a24a5bf802de5ff67' ||
      tree(servingCommit,'frontend') !== '8397a29a0c9384501a28593e885464087f4be1e8' ||
      tree(candidateCommit,'frontend') !== '35296fb24e5ec61686ce354a932763d36974a03f') {
    return maintenance('unreviewed-application-pair');
  }
  const reads = new Map([
    ['backend/src/routes/logistics.ts','12f610dd237bb334ebc2796738507ebb8afdd9af'],
    ['backend/src/services/dispatchAllocation.ts','101d0c70996c8e828e2a55e9a1d8d217d65e7444'],
    ['backend/src/services/logisticsLoadingPage.ts','a12b9ca6ccfda7328810a32057a7e1d946bd679e'],
  ]);
  const changes = git('diff','--raw','--no-abbrev','-z','--no-renames','--no-ext-diff','--ignore-submodules=none',
    backendCommit,candidateCommit,'--').split('\0');
  if (changes.pop() !== '' || changes.length % 2) throw Error('ERP_RELEASE_DIFF_INVALID');
  for (let i=0; i<changes.length; i+=2) {
    const file = changes[i+1];
    const match = /^:(?:000000|100644|100755) (100644|100755) [a-f0-9]{40} ([a-f0-9]{40}) [AM]$/.exec(changes[i]);
    if (!match) return maintenance('unsupported-source-mode-or-deletion');
    if (/^(?:frontend|docs|deploy|tests)\//.test(file)) continue;
    if (file === 'scripts/deployment-capacity.mjs' && match[1] === '100644' &&
        match[2] === '8395edccd9a789d3fc56b166a66d0be83f35389c') continue;
    if (file === 'scripts/qa/export-current-production-images-439.py' && match[1] === '100644' &&
        match[2] === '39c3f76b121421e3032340422f91bf8315272939') continue;
    if (/^backend\/(?:scripts\/start-backend\.sh|src\/(?:(?:application|index)|services\/(?:runtimeStartup|runtimeNativeAuthority|erpApiAdmission|__tests__\/[\w.-]+))\.ts)$/.test(file)) continue;
    if (match[1] !== '100644' || reads.get(file) !== match[2]) return maintenance('unreviewed-runtime-change');
    reads.delete(file);
  }
  if (reads.size) return maintenance('incomplete-api-pair');
  return versioned('logistics-read-compatibility',tree(candidateCommit,'backend'),tree(candidateCommit,'deploy'));

  function versioned(reason,backendTree,operationsTree) {
    return {...identity,route:'versioned-api-qualification',reason,backendTree,operationsTree,
    schema:'unchanged',files:'unchanged',writes:'unchanged',workerOwner:backendCommit,
    rollback:{code:backendCommit,browser:servingCommit,database:'retain-current',files:'retain-current',effects:'retain-current'},
    requiredEvidence:['review-exact-operations-and-runtime-trees','prove-supported-browser-api-and-socket-pairings',
      'prove-one-fenced-owner-and-inert-candidate','verify-checkpoint-ledger-and-current-write-return']};
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (![5,6].includes(process.argv.length)) throw new Error('Usage: erp-blue-green-candidate.mjs <repository> <serving-commit> <candidate-commit> [backend-commit]');
    const inspect = process.argv.length === 6 ? inspectVersionedCandidate : inspectBlueGreenCandidate;
    console.log(JSON.stringify(inspect(...process.argv.slice(2))));
  } catch {
    console.error('ERP_RELEASE_COMPARISON_UNAVAILABLE');
    process.exitCode = 1;
  }
}
