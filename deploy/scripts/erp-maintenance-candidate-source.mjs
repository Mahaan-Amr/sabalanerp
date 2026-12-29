import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { assertLock, operations, validateMaintenanceSelection } from './maintenance-image-selection.mjs';
import { readPinnedContent, contentCommand } from './prebuilt-release-plan.mjs';
import { readQualifiedBundle, sha } from './qualified-erp-artifacts.mjs';

// Observe the frozen ERP images while the serving checkout stays in place.
// No exports to a release shell, checkout, journal writes or admission.
import {fileURLToPath} from 'node:url';
import {productionImageStore} from './production-image-execution-binding.mjs';
import {productionErpTarget, verifyProtectedErpTarget} from './protected-erp-target.mjs';
import {maintenanceImageBinding} from '../../backend/scripts/maintenance-image-binding.mjs';

const serving = '/opt/sabalanerp';
const base = '/var/lib/sabalan-blue-green';

function trustedDirectory(directory, privateRoot = false) {
  assert.equal(fs.realpathSync(directory), directory);
  const identity = [];
  for (let name = directory; ; name = path.dirname(name)) {
    const stat = fs.lstatSync(name, { bigint: true });
    assert.ok(stat.isDirectory() && stat.uid === 0n && !(stat.mode & 0o022n));
    if (name === base || (name === directory && privateRoot)) {
      assert.equal(stat.mode & 0o077n, 0n);
    }
    identity.push([stat.dev, stat.ino]);
    if (name === '/') break;
  }
  return identity;
}

// The source hash uses cwd. Run only the reviewed operator's modules in the
// candidate directory, without changing the parent's cwd or inheriting FD9.
function candidateSource(directory) {
  const moduleUrl = name => JSON.stringify(new URL(name, import.meta.url).href);
  const input = `
    import assert from 'node:assert/strict';
    import { source } from ${moduleUrl('./maintenance-image-selection.mjs')};
    import { candidateGit } from ${moduleUrl('./erp-blue-green-candidate.mjs')};
    import { performanceSourceHash } from ${moduleUrl('../../scripts/performance-source-identity.mjs')};
    const root = process.cwd();
    const git = candidateGit(root);
    assert.equal(git('rev-parse', '--show-toplevel').trim(), root);
    assert.equal(git('ls-tree', 'HEAD', '--', 'apps/sabalan-inquiry'), '');
    assert.ok(!git('status', '--porcelain', '--ignored', '--untracked-files=all'), 'ERP_CANDIDATE_DIRTY');
    const observed = source(root);
    const applicationSourceHash = await performanceSourceHash();
    assert.deepEqual(source(root), observed);
    process.stdout.write(JSON.stringify({ ...observed, applicationSourceHash }));
  `;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module'], {
    cwd: directory, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: '/usr/bin:/bin', GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1',
      GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'false' },
  }));
}

// Both pins come from the caller's independently authenticated candidate.
// This observation is for initial plan construction only, never release admission.
export async function reviewMaintenanceCandidate({ applicationCommit, manifestSha256, registryReceipt, operatorCommit }, onVerifiedPlan) {
  assert.ok(onVerifiedPlan === undefined || typeof onVerifiedPlan === 'function');
  assert.ok(process.platform === 'linux' && process.getuid() === 0);
  assert.match(operatorCommit, /^[a-f0-9]{40}$/);
  assert.match(applicationCommit, /^[a-f0-9]{40}$/);
  assert.match(manifestSha256, /^[a-f0-9]{64}$/);
  const directory = path.join(base, 'operator-' + applicationCommit);
  const bundle = path.join(serving, '.deploy-state', 'qualified-erp-' + manifestSha256);
  const inspect = () => {
    assertLock(serving);
    const roots = [trustedDirectory(serving), trustedDirectory(directory, true), trustedDirectory(bundle, true)];
    const git = fs.lstatSync(path.join(directory, '.git'), { bigint: true });
    assert.ok((git.isDirectory() || (git.isFile() && git.nlink === 1n)) &&
      git.uid === 0n && !(git.mode & 0o022n));
    roots.push([git.dev, git.ino, git.ctimeNs]);
    const manifest = readPinnedContent(path.join(bundle, 'release.json'), manifestSha256,
      { privatePlan: true, maximum: 64 * 1024 });
    const files = ['backend.tar', 'frontend.tar'].map(name => {
      const file = fs.lstatSync(path.join(bundle, name), { bigint: true });
      assert.ok(file.isFile() && file.uid === 0n && file.nlink === 1n && !(file.mode & 0o077n));
      return [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs];
    });
    return { roots, manifest, files };
  };
  const initial = inspect();
  const before = candidateSource(directory);
  assert.equal(before.head, applicationCommit);
  const { raw, value } = await readQualifiedBundle(bundle, manifestSha256);
  assert.ok(raw.equals(initial.manifest));
  assert.equal(value.commit, applicationCommit);
  assert.deepEqual(before, { head: applicationCommit, tree: value.tree, status: '',
    inquiryGitlink: null, inquiryHead: null, inquiryStatus: '', applicationSourceHash: value.sourceHash });
  assert.deepEqual(inspect(), initial);
  const {review, bytes} = observe({root:directory, identity:before, directory:bundle, value, registryReceipt, operatorCommit});
  assert.deepEqual(candidateSource(directory), before);
  assert.deepEqual(inspect(), initial);
  assertLock(serving);
  if (onVerifiedPlan) onVerifiedPlan(Buffer.from(bytes));
  return Object.freeze(review);
}

const repository = serving;
const envFile = path.join(repository, 'deploy/.env.prod');
const operator = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
function render(root) {
  const config = JSON.parse(contentCommand('docker', ['compose', '--profile', 'deployment',
    '--env-file', envFile, '-f', path.join(root, productionErpTarget.composeFile),
    '-p', 'sabalanerp', 'config', '--format', 'json'], root));
  assert.equal(config.name, 'sabalanerp');
  return {scanner:Object.hasOwn(config.services, 'clamav'), inquiry:Object.hasOwn(config.services, 'inquiry')};
}

function observe({root, identity, directory, value, registryReceipt, operatorCommit}) {
  assertLock(repository);
  const target = verifyProtectedErpTarget(repository, envFile);
  assert.deepEqual(target, productionErpTarget);
  assert.equal(value.format, 'sabalan-qualified-erp-artifacts/v1');
  assert.equal(sha(JSON.stringify(operations(root, value.registryReceipt))), value.operations);
  assert.match(registryReceipt?.sha256, /^[a-f0-9]{64}$/);
  assert.equal(operator, path.join(base, 'operator-' + operatorCommit));
  const owner = trustedDirectory(operator, true);
  const current = operations(operator, registryReceipt);
  assert.equal(current.commit, operatorCommit);
  // A receipt already frozen at build time must never be substituted.
  if (value.registryReceipt) {
    assert.deepEqual(value.registryReceipt, registryReceipt);
    assert.equal(sha(JSON.stringify(current)), value.operations);
  }
  const docker = args => JSON.parse(contentCommand('docker', args, repository));
  const imageStore = productionImageStore(docker(['info', '--format', '{{json .}}']));
  const application = render(root), controller = render(operator);
  const actual = {...identity, operations:current, target, imageStore, images:{}, archiveReceipts:{}, browsers:{},
    scannerRetained:application.scanner, operationsScannerRetained:controller.scanner,
    inquiryRetained:application.inquiry || controller.inquiry};
  const images = {};
  for (const role of ['backend', 'frontend']) {
    const {archiveGraph, browser} = value.images[role];
    const image = imageStore === 'containerd' ? archiveGraph.index : archiveGraph.config, archiveFile = path.join(directory, role + '.tar');
    const inspected = docker(['image', 'inspect', image]);
    assert.equal(inspected.length, 1);
    actual.images[role] = inspected[0];
    const observed = JSON.parse(contentCommand('python3', ['-I', path.join(operator,
      'deploy/scripts/maintenance-image-archive.py'), archiveFile, image, role], repository));
    actual.archiveReceipts[role] = observed.graph;
    actual.browsers[role] = observed.browser;
    images[role] = {image, archiveFile, archiveGraph, browser};
  }
  const uploadPolicy = actual.images.backend.Config.Labels['io.sabalan.release.upload-policy'] || 'legacy-scanner';
  actual.uploadPolicy = uploadPolicy;
  const plan = {format:'sabalan-maintenance-image-selection/v2', applicationCommit:value.commit,
    applicationTree:value.tree, applicationSourceHash:value.sourceHash, inquirySourceCommit:null,
    imageStore, target, operations:current, uploadPolicy, images};
  const selected = validateMaintenanceSelection(plan, actual);
  assert.equal(selected.releaseAdmission, false);
  assert.equal(selected.frontendBuildId, value.browserId);
  const bytes = Buffer.from(JSON.stringify(plan) + '\n');
  const planSha256 = sha(bytes);
  maintenanceImageBinding(plan, planSha256);
  assert.deepEqual(trustedDirectory(operator, true), owner);
  assert.deepEqual(operations(operator, registryReceipt), current);
  assert.deepEqual(verifyProtectedErpTarget(repository, envFile), target);
  assertLock(repository);
  return {review:{...selected, operatorCommit, planSha256}, bytes};
}
