import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { performanceSourceHash } from '../../scripts/performance-source-identity.mjs';
import { assertLock, operations, source } from './maintenance-image-selection.mjs';
import { validateInstalledApplicationGraph, readPinnedContent } from './prebuilt-release-plan.mjs';
import { productionErpTarget, verifyProtectedErpTarget } from './protected-erp-target.mjs';
import { productionImageStore } from './production-image-execution-binding.mjs';
import { readMaintenanceRecord, validateMaintenanceBinding } from '../../backend/scripts/maintenance-image-binding.mjs';

const roles = ['backend', 'frontend'];
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = /^[a-f0-9]{64}$/;
const image = /^sha256:[a-f0-9]{64}$/;
const postgresReference = /^[a-zA-Z0-9_][a-zA-Z0-9_./:-]*@sha256:[a-f0-9]{64}$/;
const lockStdio = ['ignore', 'pipe', 'inherit', 'ignore', 'ignore', 'ignore', 'ignore', 'ignore', 'ignore', 9];
const archiveFile = (directory, role) => path.join(directory, role + '.tar');
const fields = (value, names) => assert.deepEqual(Object.keys(value).sort(), [...names].sort());

// Only the builder supplies the reviewed pack reference. Host markers can
// require a receipt, but can never provide its expected digest.
function checkReceipt(reference) {
  if (reference === undefined) return;
  fields(reference, ['file', 'sha256']);
  assert.match(reference.sha256, digest);
  assert.match(reference.file, /^\/(?!\/)[^\0\r\n]+$/);
  assert.equal(path.posix.normalize(reference.file), reference.file);
  assert.equal(path.posix.basename(reference.file), 'host-pack-receipt.json');
}

function requireHostReceipt(sessionFile, reference) {
  checkReceipt(reference);
  if (reference !== undefined) return;
  for (const file of ['/var/lib/sabalanerp/biometric-registry',
    path.join(path.dirname(sessionFile), 'protected-configuration.current.json')]) {
    assert.ok(!fs.lstatSync(file, { throwIfNoEntry: false }), 'MAINTENANCE_REGISTRY_RECEIPT_REQUIRED');
  }
}

function recordDuration(stage, started) {
  console.error(JSON.stringify({ event: 'QUALIFIED_STAGE_DURATION', stage, elapsedMs: Math.round(performance.now() - started) }));
}

export async function sendQualifiedArchives(transport) {
  const started = performance.now();
  const requested = await transport.admit();
  recordDuration('transfer-preflight', started);
  assert.ok(Array.isArray(requested) && requested.every(role => roles.includes(role)));
  assert.deepEqual(requested, roles.filter(role => requested.includes(role)));
  for (const role of requested) {
    const started = performance.now();
    try { await transport.send(role); }
    finally { recordDuration('transfer-' + role, started); }
  }
}

function command(binary, args, { cwd = root, log = false, ...options } = {}) {
  const result = spawnSync(binary, args, {
    cwd, encoding: 'utf8', maxBuffer: 16 * 1024 ** 2,
    stdio: ['ignore', log ? 'inherit' : 'pipe', 'inherit'], ...options,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, 'Command failed: ' + binary + ' ' + args[0]);
  return result.stdout;
}

export function manifestFrom(raw, pin) {
  return parseManifest(raw, pin, false);
}

// Private staging may reuse a pinned backend. Publication and maintenance
// continue to require their own complete, independently qualified manifest.
export function previewManifestFrom(raw, pin) {
  return parseManifest(raw, pin, true);
}

function parseManifest(raw, pin, preview) {
  assert.match(pin, digest);
  assert.ok(raw.length > 0 && raw.length <= 64 * 1024);
  assert.equal(sha(raw), pin, 'QUALIFIED_MANIFEST_CHANGED');
  const value = JSON.parse(raw);
  const reuse = preview && value.format === 'sabalan-erp-private-frontend/v1';
  const expected = ['format', 'commit', 'tree', 'sourceHash', 'operations', 'browserId', 'recoveryPostgres', 'postgresRef', 'images'];
  if (reuse) {
    expected.push('servingCommit', 'servingBackend', 'servingFrontend');
    assert.match(value.servingCommit, /^[a-f0-9]{40}$/);
    assert.notEqual(value.servingCommit, value.commit);
    assert.match(value.servingBackend, image);
    assert.match(value.servingFrontend, image);
    assert.notEqual(value.servingBackend, value.servingFrontend);
  } else assert.equal(value.format, 'sabalan-qualified-erp-artifacts/v1');
  if (!reuse && Object.hasOwn(value, 'registryReceipt')) {
    expected.push('registryReceipt');
    checkReceipt(value.registryReceipt);
  }
  fields(value, expected);
  for (const key of ['commit', 'tree']) assert.match(value[key], /^[a-f0-9]{40}$/);
  assert.match(value.sourceHash, digest);
  assert.match(value.operations, digest);
  assert.match(value.browserId, /^erp_[a-f0-9]{32}$/);
  assert.match(value.recoveryPostgres, image);
  assert.match(value.postgresRef, postgresReference);
  const required = reuse ? ['frontend'] : roles;
  fields(value.images, required);
  for (const role of required) {
    const selected = value.images[role];
    fields(selected, ['archiveGraph', 'browser', 'uncompressedBytes']);
    const graph = selected.archiveGraph;
    fields(graph, ['index', 'platform', 'config', 'rootfsDiffIds', 'archiveSha256', 'archiveBytes']);
    for (const name of ['index', 'platform', 'config']) assert.match(graph[name], image);
    assert.match(graph.archiveSha256, digest);
    assert.ok(Array.isArray(graph.rootfsDiffIds) && graph.rootfsDiffIds.length > 0 && graph.rootfsDiffIds.length <= 128);
    for (const layer of graph.rootfsDiffIds) assert.match(layer, image);
    assert.ok(Number.isSafeInteger(graph.archiveBytes) && graph.archiveBytes > 1024 && graph.archiveBytes < 2 * 1024 ** 3);
    assert.ok(Number.isSafeInteger(selected.uncompressedBytes) && selected.uncompressedBytes > 0 &&
      selected.uncompressedBytes < 32 * 1024 ** 3);
    if (role === 'backend') assert.equal(selected.browser, null);
    else {
      fields(selected.browser, ['id', 'nativeBuildId', 'manifestSha256']);
      assert.equal(selected.browser.id, value.browserId);
      assert.equal(selected.browser.nativeBuildId, value.browserId);
      assert.match(selected.browser.manifestSha256, digest);
    }
  }
  if (reuse) {
    const {index,config} = value.images.frontend.archiveGraph;
    assert.ok([value.servingFrontend,value.servingBackend].every(id => id !== index && id !== config));
  } else assert.notEqual(value.images.backend.archiveGraph.config, value.images.frontend.archiveGraph.config);
  return value;
}

function checkout(repository) {
  const identity = source(repository);
  assert.equal(identity.status, '', 'QUALIFIED_SOURCE_CHECKOUT_DIRTY');
  assert.equal(identity.inquiryGitlink, null, 'QUALIFIED_ERP_ONLY_SOURCE_REQUIRED');
  return identity;
}

export async function withQualifiedFallbackCheckout(repository, servingCommit, candidateCommit, verify) {
  const git = (...args) => command('git', ['--no-replace-objects', ...args], {cwd: repository}).trim();
  assert.equal(checkout(repository).head, servingCommit, 'QUALIFIED_SERVING_CHECKOUT_CHANGED');
  const symbolic = spawnSync('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], {cwd: repository, encoding: 'utf8'});
  assert.ifError(symbolic.error);
  assert.ok([0,1].includes(symbolic.status), 'QUALIFIED_SERVING_REF_UNAVAILABLE');
  git('checkout', '--no-overwrite-ignore', '--detach', candidateCommit);
  try {
    await verify();
  } catch (error) {
    if (checkout(repository).head === candidateCommit) {
      git('checkout', '--no-overwrite-ignore', ...(symbolic.status === 0 ? [symbolic.stdout.trim()] : ['--detach', servingCommit]));
    }
    throw error;
  }
}

function qaFallbackEnvironment(repository, value) {
  const [servingFile, servingPin, candidateFile, candidatePin] = [
    process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_FILE, process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256,
    process.env.QUALIFIED_QA_FALLBACK_PLAN_FILE, process.env.QUALIFIED_QA_FALLBACK_PLAN_SHA256,
  ];
  if (!candidateFile && !candidatePin) return null;
  assert.ok(servingFile && servingPin && candidateFile && candidatePin, 'QUALIFIED_QA_FALLBACK_PLAN_REQUIRED');
  const readPlan = (file, pin) => JSON.parse(readPinnedContent(file, pin, {privatePlan:true,maximum:64 * 1024}));
  const {applicationCommit, applicationTree, ...serving} = readPlan(servingFile, servingPin);
  const {applicationCommit: candidateCommit, applicationTree: candidateTree, ...candidate} = readPlan(candidateFile, candidatePin);
  assert.equal(candidateCommit, value.commit, 'QUALIFIED_QA_FALLBACK_COMMIT_CHANGED');
  assert.equal(candidateTree, value.tree, 'QUALIFIED_QA_FALLBACK_TREE_CHANGED');
  assert.deepEqual(candidate, serving, 'QUALIFIED_QA_FALLBACK_CUSTODY_CHANGED');
  const actual = checkout(repository);
  if (actual.head !== value.commit) {
    assert.equal(actual.head, applicationCommit, 'QUALIFIED_QA_SERVING_COMMIT_CHANGED');
    assert.equal(actual.tree, applicationTree, 'QUALIFIED_QA_SERVING_TREE_CHANGED');
  }
  return {...process.env, DEPLOYMENT_QA_REHEARSAL_PLAN_FILE: candidateFile, DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256: candidatePin};
}

function remoteCommand(host, repository, envFile, lane, ...args) {
  assert.match(host, /^[a-zA-Z0-9_][a-zA-Z0-9_.@-]*$/);
  for (const value of [repository, envFile]) assert.match(value, /^\/[a-zA-Z0-9_./-]+$/);
  for (const value of args) assert.match(value, /^[a-zA-Z0-9_./:@-]+$/);
  return [
    '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
    host, 'sh ' + repository + '/deploy/scripts/qualified-erp-artifact-host.sh ' + [repository, envFile, ...lane, ...args].join(' '),
  ];
}

async function observeArtifact(file, role, value, index, measurements) {
  const proof = JSON.parse(command('python3', [
    '-I', path.join(here, 'qualified-erp-archive.py'), measurements ? 'measure-install' : 'qualified',
    file, index, role, value.browserId,
  ]));
  const observed = measurements ? proof.observed : proof;
  if (measurements) measurements[role] = proof.layers;
  const { labels, recoveryPostgres, ...result } = observed;
  assert.equal(labels['io.sabalan.performance.source-commit'], value.commit);
  assert.equal(labels['io.sabalan.performance.source-hash'], value.sourceHash);
  if (role === 'backend') {
    assert.equal(labels['io.sabalan.release.upload-policy'], 'no-malware-scan');
    assert.equal(labels['io.sabalan.release.application-topology'], 'erp-only');
    assert.equal(recoveryPostgres, value.recoveryPostgres);
  } else assert.equal(labels['io.sabalan.browser.build-id'], value.browserId);
  return result;
}

export function debianBuildMirrorArgs(environment) {
  const args = [];
  for (const name of ['DEBIAN_MIRROR','DEBIAN_SECURITY_MIRROR']) {
    const value = environment['SABALAN_BUILD_' + name];
    if (value === undefined) continue;
    assert.match(value, /^https?:\/\/[a-zA-Z0-9.-]+(?::[0-9]+)?\/[a-zA-Z0-9._/-]+$/, 'QUALIFIED_BUILD_MIRROR_INVALID');
    args.push('--build-arg',name + '=' + value);
  }
  return args;
}

async function build([directory, ref, builder, postgresRef, postgresId, host, repository, envFile, ...lane], nativeBudget,
  registryReceipt = nativeBudget?.registryReceipt) {
  checkReceipt(registryReceipt);
  assert.match(ref, /^refs\/(heads|tags)\/[a-zA-Z0-9_./-]+$/);
  assert.match(builder, /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/);
  assert.match(postgresRef, postgresReference);
  assert.match(postgresId, image);
  const identity = checkout(root);
  const published = command('git', ['ls-remote', '--exit-code', 'origin', ref]).trim();
  assert.equal(published, identity.head + '\t' + ref, 'QUALIFIED_SOURCE_MUST_BE_PUBLISHED');
  const preflight = nativeBudget && JSON.parse(command('ssh',nativeArtifactCommand(host,identity.head,'native-preflight',
    [postgresId,postgresRef,encodeBudget(nativeBudget)])));
  const value = {
    format: 'sabalan-qualified-erp-artifacts/v1',
    commit: identity.head, tree: identity.tree, sourceHash: await performanceSourceHash(),
    operations: preflight ? preflight.operations : sha(JSON.stringify(operations(root, registryReceipt))),
    registryReceipt, browserId: 'erp_' + randomBytes(16).toString('hex'),
    recoveryPostgres: postgresId, postgresRef, images: {},
  };
  let dependencies;
  if (nativeBudget?.baseManifest) {
    const base=await readQualifiedBundle(process.env.SABALAN_ERP_DEPENDENCY_DIRECTORY, nativeBudget.baseManifest);
    assert.deepEqual(dependencyInputs(base.value,identity.head,postgresId),preflight.dependencies);
    dependencies=base;
  }
  if (nativeBudget) {
    assert.equal(preflight.commit,value.commit);
    assert.equal(preflight.tree,value.tree);
    assert.equal(preflight.sourceHash,value.sourceHash);
    assert.match(preflight.operations,digest);
    assert.deepEqual(preflight.registryReceipt, registryReceipt, 'QUALIFIED_REGISTRY_RECEIPT_CHANGED');
  } else {
    const proof = registryReceipt ? [Buffer.from(JSON.stringify({registryReceipt, tree:value.tree,
      operations:value.operations})).toString('base64url')] : [];
    command('ssh', remoteCommand(host, repository, envFile, lane, 'preflight', value.commit, postgresId, postgresRef, ...proof), { log: true });
  }
  directory = path.resolve(directory);
  assert.ok(!directory.startsWith(root + path.sep) && directory !== root, 'ARTIFACT_DIRECTORY_MUST_BE_OUTSIDE_SOURCE');
  assert.ok(!directory.includes(','), 'ARTIFACT_DIRECTORY_MUST_NOT_CONTAIN_COMMAS');
  fs.mkdirSync(directory, { mode: 0o700 });
  for (const role of roles) {
    const started = performance.now();
    const raw = path.join(directory, role + '.buildx.tar');
    const context = spawn('git', ['archive', 'HEAD'], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
    const contextDone = completion(context);
    const args = [
      'buildx', 'build', '--builder', builder, '--platform', 'linux/amd64', '--provenance=false', '--sbom=false',
      '--file', role + '/Dockerfile', '--output', 'type=oci,dest=' + raw + ',compression=gzip',
      '--build-arg', 'PERFORMANCE_SOURCE_COMMIT=' + value.commit,
      '--build-arg', 'PERFORMANCE_SOURCE_HASH=' + value.sourceHash,
    ];
    let recoveryImage = postgresRef;
    // The Paper builder used these immutable Node manifests. Resolve the
    // enrolled PostgreSQL index locally on Docker Desktop, which otherwise
    // looks up the private recovery name on the public registry.
    if (dependencies?.value.commit === 'c7cc8358d2a742f1d1623508d14060eabdbc0585') {
      const [tag, manifest] = role === 'backend'
        ? ['node:22-bookworm-slim','be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb']
        : ['node:20-alpine','fb4cd12c85ee03686f6af5362a0b0d56d50c58a04632e6c0fb8363f609372293'];
      args.push('--build-context', tag + '=docker-image://' + tag + '@sha256:' + manifest);
      if (role === 'backend' && process.env.SABALAN_DIRECT_POSTGRES_OCI !== undefined) {
        assert.equal(postgresRef, 'sabalanerp-recovery-postgres@' + postgresId);
        assert.equal(dependencies.value.postgresRef, postgresRef);
        const store = fs.realpathSync(process.env.SABALAN_DIRECT_POSTGRES_OCI);
        assert.ok(!/[,\r\n@]/.test(store));
        const blob = path.join(store, 'blobs', 'sha256', postgresId.slice(7));
        assert.ok(fs.realpathSync(blob) === blob && fs.lstatSync(blob).isFile());
        assert.equal('sha256:' + sha(fs.readFileSync(blob)), postgresId);
        args.push('--build-context', 'pgimmutable=oci-layout://' + store + '@' + postgresId);
        recoveryImage = 'pgimmutable';
      }
    }
    if (role === 'backend') args.push(...debianBuildMirrorArgs(process.env), '--build-arg', 'RECOVERY_POSTGRES_IMAGE=' + recoveryImage,
      '--build-arg', 'RECOVERY_POSTGRES_IMAGE_ID=' + postgresId);
    else args.push('--build-arg', 'SABALAN_BROWSER_BUILD_ID=' + value.browserId, '--build-arg', 'NEXT_PUBLIC_API_URL=/api');
    const build = spawn('docker', [...args, '-'], { cwd: root, stdio: ['pipe', 'inherit', 'inherit'] });
    const buildDone = completion(build);
    context.stdout.pipe(build.stdin);
    build.stdin.on('error', () => context.kill());
    await Promise.all([contextDone, buildDone]);
    const file = archiveFile(directory, role);
    const index = command('python3', ['-I', path.join(here, 'qualified-erp-archive.py'), 'package',
      raw, file, role, value.browserId, ...(dependencies
        ? [archiveFile(dependencies.directory,role),dependencies.value.images[role].archiveGraph.archiveSha256] : [])]).trim();
    value.images[role] = await observeArtifact(file, role, value, index);
    fs.unlinkSync(raw);
    recordDuration('build-and-verify-' + role, started);
  }
  assert.deepEqual(checkout(root), identity, 'QUALIFIED_SOURCE_CHANGED_DURING_BUILD');
  assert.equal(await performanceSourceHash(), value.sourceHash, 'QUALIFIED_SOURCE_CHANGED_DURING_BUILD');
  const raw = Buffer.from(JSON.stringify(value) + '\n');
  const pin = sha(raw);
  manifestFrom(raw, pin);
  writePrivate(path.join(directory, 'release.json'), raw);
  if (process.platform==='win32' && nativeBudget) {
    await readQualifiedBundle(directory,pin);
  } else syncDirectory(directory);
  console.log(JSON.stringify({ manifest: path.join(directory, 'release.json'), sha256: pin, commit: value.commit }));
}

function completion(child) {
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (status, signal) => status === 0 ? resolve() : reject(new Error(
      'Child failed: ' + child.spawnfile + ' ' + (signal ?? status))));
  });
}

function writePrivate(file, bytes) {
  const fd = fs.openSync(file, 'wx', 0o400);
  try {
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
}

function abandonPartial(partial) {
  const stat = fs.lstatSync(partial, { throwIfNoEntry: false });
  if (!stat) return;
  assert.ok(stat.isFile() && stat.nlink === 1 && stat.uid === 0 && (stat.mode & 0o777) === 0o400);
  fs.unlinkSync(partial);
}

export function installPrivate(file, bytes, pin) {
  if (fs.existsSync(file)) {
    readPinnedContent(file, pin, { privatePlan: true });
    return;
  }
  const partial = file + '.partial';
  abandonPartial(partial);
  writePrivate(partial, bytes);
  fs.renameSync(partial, file);
}

export function syncDirectory(directory) {
  const fd = fs.openSync(directory, 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

export async function verifyArchiveBytes(file, graph) {
  const stat = fs.lstatSync(file, { bigint: true });
  assert.equal(fs.realpathSync(file), file);
  assert.ok(stat.isFile() && stat.nlink === 1n && stat.size === BigInt(graph.archiveBytes));
  const signature = row => [row.dev, row.ino, row.uid, row.mode, row.nlink, row.size, row.mtimeNs, row.ctimeNs];
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    assert.deepEqual(signature(fs.fstatSync(fd, { bigint: true })), signature(stat));
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(file, { fd, autoClose: false })) hash.update(chunk);
    assert.deepEqual(signature(fs.fstatSync(fd, { bigint: true })), signature(stat));
    assert.deepEqual(signature(fs.lstatSync(file, { bigint: true })), signature(stat));
    assert.equal(hash.digest('hex'), graph.archiveSha256, 'QUALIFIED_ARCHIVE_CHANGED');
  } finally { fs.closeSync(fd); }
}

export async function readQualifiedBundle(directory, pin) {
  directory = fs.realpathSync(directory);
  const manifest = path.join(directory, 'release.json');
  const stat = fs.lstatSync(manifest);
  assert.ok(stat.isFile() && stat.nlink === 1 && stat.size <= 64 * 1024);
  const raw = fs.readFileSync(manifest);
  const value = manifestFrom(raw, pin);
  for (const role of roles) await verifyArchiveBytes(archiveFile(directory, role), value.images[role].archiveGraph);
  return { directory, raw, value };
}

async function update([input, pin, host, repository, envFile, ...lane], nativeBudget) {
  const { directory, raw, value } = await readQualifiedBundle(input, pin);
  if (nativeBudget) assert.deepEqual(nativeBudget.registryReceipt, value.registryReceipt, 'QUALIFIED_REGISTRY_RECEIPT_CHANGED');
  const args = nativeBudget ? nativeArtifactCommand(host,value.commit,'native-stage',
    [pin,raw.toString('base64url'),Buffer.from(JSON.stringify(await measureNativeBundle(directory,pin))).toString('base64url'),
      encodeBudget(nativeBudget)]) : remoteCommand(host, repository, envFile, lane, 'receive', pin, raw.toString('base64url'));
  const ssh = spawn('ssh', args, {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const done = completion(ssh);
  // Keep the rejection observable while a failed preflight is closing stdout.
  done.catch(() => {});
  ssh.stdin.on('error', () => {});
  const lines = createInterface({ input: ssh.stdout })[Symbol.asyncIterator]();
  try {
    await sendQualifiedArchives({
      admit: async () => {
        const line = await lines.next();
        assert.ok(!line.done && line.value.startsWith('QUALIFIED_ARCHIVES '), 'CAPACITY_OR_SOURCE_PREFLIGHT_REFUSED');
        return JSON.parse(line.value.slice('QUALIFIED_ARCHIVES '.length));
      },
      send: async role => {
        const source = fs.createReadStream(archiveFile(directory, role));
        for await (const chunk of source) {
          await new Promise((resolve, reject) => ssh.stdin.write(chunk, error => error ? reject(error) : resolve()));
        }
      },
    });
    ssh.stdin.end();
    for await (const line of lines) process.stdout.write(line + '\n');
    await done;
  } finally { if (ssh.exitCode === null) ssh.kill(); }
}

async function receiveArchives(directory, value, requested, stream) {
  const iterator = stream[Symbol.asyncIterator]();
  let chunk = Buffer.alloc(0);
  for (const role of requested) {
    const graph = value.images[role].archiveGraph;
    const target = archiveFile(directory, role);
    const partial = target + '.partial';
    const fd = fs.openSync(partial, 'wx', 0o400);
    const hash = createHash('sha256');
    try {
      let remaining = graph.archiveBytes;
      while (remaining > 0) {
        if (!chunk.length) {
          const next = await iterator.next();
          assert.ok(!next.done, 'QUALIFIED_TRANSFER_TRUNCATED');
          chunk = next.value;
        }
        const bytes = chunk.subarray(0, remaining);
        fs.writeFileSync(fd, bytes);
        hash.update(bytes);
        remaining -= bytes.length;
        chunk = chunk.subarray(bytes.length);
      }
      assert.equal(hash.digest('hex'), graph.archiveSha256, 'QUALIFIED_TRANSFER_HASH_MISMATCH');
      fs.fsyncSync(fd);
      fs.renameSync(partial, target);
      syncDirectory(directory);
    } finally { fs.closeSync(fd); fs.rmSync(partial, { force: true }); }
  }
  assert.ok(!chunk.length && (await iterator.next()).done, 'QUALIFIED_TRANSFER_EXCESS_BYTES');
}

function validateHost(repository, envFile, environment = process.env) {
  assert.equal(process.platform, 'linux');
  assert.equal(process.getuid(), 0);
  assert.equal(fs.realpathSync(repository), repository);
  assert.equal(repository, root);
  assert.equal(fs.realpathSync(envFile), envFile);
  assertLock(repository);
  for (const key of ['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DEPLOYMENT_ONLINE_BOOTSTRAP_REQUEST_FD',
    'DEPLOYMENT_ONLINE_BOOTSTRAP_RESPONSE_FD', 'DEPLOYMENT_CLAMAV_TARGET_IMAGE']) {
    assert.ok(!process.env[key], 'QUALIFIED_HOST_ENVIRONMENT_MIXED');
  }
  assert.equal(process.env.DEPLOYMENT_MODE ?? 'release', 'release');
  const target = verifyProtectedErpTarget(repository, envFile, environment);
  const runtimeComposeFile = command('sh', [path.join(here, 'release-compose-file.sh'), target.composeFile, '0', 'no-malware-scan']).trim();
  const project = JSON.parse(command('docker', [...composeArgs(envFile, runtimeComposeFile), 'config', '--format', 'json']));
  assert.equal(project.name, 'sabalanerp');
  assert.ok(project.services.backend && project.services.frontend && !project.services.inquiry && !project.services.clamav);
  return { target, runtimeComposeFile };
}

function composeArgs(envFile, composeFile) {
  return ['compose', '--env-file', envFile, '-f', composeFile, '-p', 'sabalanerp'];
}

function inspect(imageId) {
  const result = spawnSync('docker', ['image', 'inspect', imageId], { cwd: root, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  if (result.status !== 0) {
    assert.match(result.stderr, /No such image|No such object/i, 'NATIVE_IMAGE_INSPECTION_FAILED');
    return null;
  }
  const rows = JSON.parse(result.stdout);
  assert.equal(rows.length, 1);
  return rows[0];
}

function verifyPostgres(envFile, runtimeComposeFile, postgresId, postgresRef) {
  assert.match(postgresId, image);
  assert.match(postgresRef, postgresReference);
  const args = composeArgs(envFile, runtimeComposeFile);
  const [container] = JSON.parse(command('docker', ['inspect', command('docker', [...args, 'ps', '-q', 'postgres']).trim()]));
  assert.equal(container.Config.Labels['com.docker.compose.project'], 'sabalanerp');
  assert.equal(container.Config.Labels['com.docker.compose.service'], 'postgres');
  assert.equal(container.State.Health.Status, 'healthy');
  assert.equal(container.Image, postgresId, 'QUALIFIED_POSTGRES_IDENTITY_CHANGED');
  assert.equal(inspect(postgresRef)?.Id, postgresId, 'QUALIFIED_POSTGRES_REFERENCE_CHANGED');
}

function activeSessionFile(repository, envFile) {
  const report = /^DEPLOYMENT_REPORT_DIR_HOST=(.+)$/m.exec(fs.readFileSync(envFile, 'utf8'))?.[1].trim();
  assert.ok(report && !report.includes("'") && !report.includes('"'), 'QUALIFIED_REPORT_PATH_UNAVAILABLE');
  return path.resolve(repository, report, 'active-deployment-session.json');
}

function capacity(repository, envFile, target, plan, selections = {}, privateFrontend = false, nativeBudget = null) {
  const args = [path.join(here, 'storage-preflight.sh'), envFile, repository, privateFrontend ? root : repository, '0', '0', target.composeFile];
  if (selections.backend) args.push(selections.backend.image, selections.frontend.image, '');
  const env = {
    ...process.env,
    ...(target.qaPlanSha256 ? {} : { COMPOSE_PROJECT_NAME: 'sabalanerp' }),
    DEPLOYMENT_APPLICATION_TOPOLOGY: 'erp-only',
    DEPLOYMENT_PREBUILT_BACKEND_EXECUTION_IMAGE: selections.backend?.image ?? '',
    DEPLOYMENT_PREBUILT_FRONTEND_EXECUTION_IMAGE: selections.frontend?.image ?? '',
    DEPLOYMENT_PREBUILT_INQUIRY_EXECUTION_IMAGE: '',
    DEPLOYMENT_STORAGE_STAGE: nativeBudget ? 'private-erp-transfer' : privateFrontend ? 'private-frontend-transfer' : plan ? 'transfer' : '',
    DEPLOYMENT_STORAGE_TRANSFER_PLAN: plan ? '/proc/self/fd/8' : '',
  };
  const stdio = [...lockStdio];
  stdio[1] = privateFrontend ? 'pipe' : 2;
  if (plan) {
    // The small reserve request travels over FD8 without staging any archive
    // or sidecar on either host. Drain its subprocess before receiving bytes.
    const receipts = command('python3', ['-I', '-c', [
      'import os, sys',
      'fd = os.memfd_create("sabalan-transfer-reserve")',
      'os.write(fd, sys.argv[1].encode())',
      'os.lseek(fd, 0, os.SEEK_SET)',
      'os.fchmod(fd, 0o400)',
      'os.dup2(fd, 8, inheritable=True)',
      'os.execvp("sh", ["sh", *sys.argv[2:]])',
    ].join('\n'), JSON.stringify(plan), ...args], { stdio, env, cwd:repository });
    if (privateFrontend) {
      if (nativeBudget) verifyNativeBudget(receipts,nativeBudget);
      const rows = receipts.trim().split('\n').map(line=>JSON.parse(line));
      assert.equal(rows.length,3,'ERP_PREVIEW_STORAGE_RECEIPTS_REQUIRED');
      const [local,remote] = rows.slice(1);
      assert.ok(local.project==='sabalanerp' && local.stage==='transfer' && local.mode==='plan'
        && remote.project==='sabalanerp-backup' && remote.mode==='forecast'
        && remote.requiredBytes===local.remoteRequiredBytes && remote.requiredBytes>0
        && [local,remote].every(r=>r.sufficient && r.ok && r.availableBytes>=r.requiredBytes),
        'ERP_PREVIEW_STORAGE_INSUFFICIENT');
      console.error(JSON.stringify({event:'ERP_PREVIEW_STORAGE',required:local.requiredBytes,available:local.availableBytes,
        backupRequired:remote.requiredBytes,backupAvailable:remote.availableBytes}));
    }
  } else command('sh', args, { stdio, env });
}

// Interrupted private transfers keep only a non-executable prefix in the
// root-owned directory. A sender must verify it before sending the suffix.
async function resumePrivateArchive(file, graph) {
  const part = file+'.partial';
  const previous = fs.lstatSync(part,{throwIfNoEntry:false});
  if (previous) assert.ok(previous.isFile() && previous.uid===0 && previous.nlink===1
    && (previous.mode&0o777)===0o400 && previous.size<=graph.archiveBytes,'ERP_PREVIEW_PARTIAL_UNSAFE');
  const fd = fs.openSync(part,fs.constants.O_RDWR | fs.constants.O_NOFOLLOW
    | (previous ? 0 : fs.constants.O_CREAT | fs.constants.O_EXCL),0o400);
  try {
    const stat = fs.fstatSync(fd,{bigint:true});
    const bound = () => {
      const current = fs.lstatSync(part,{bigint:true});
      assert.ok(current.dev===stat.dev && current.ino===stat.ino && current.uid===0n
        && current.nlink===1n && (current.mode&0o777n)===0o400n,'ERP_PREVIEW_PARTIAL_CHANGED');
    };
    bound();
    const prefix = createHash('sha256');
    let offset = Number(stat.size);
    if (offset) {
      for await (const chunk of fs.createReadStream(part,{fd,autoClose:false,start:0,end:offset-1})) prefix.update(chunk);
    }
    const prefixSha256 = prefix.copy().digest('hex');
    console.log('PRIVATE_FRONTEND_RESUME '+JSON.stringify({offset,prefixSha256}));
    for await (const chunk of process.stdin) {
      assert.ok(offset+chunk.length<=graph.archiveBytes,'QUALIFIED_TRANSFER_EXCESS_BYTES');
      let n=0;
      while (n<chunk.length) {
        const written=fs.writeSync(fd,chunk,n,chunk.length-n,offset+n);
        assert.ok(written>0,'QUALIFIED_TRANSFER_WRITE_FAILED');
        n+=written;
      }
      prefix.update(chunk);
      offset+=chunk.length;
    }
    fs.fsyncSync(fd);
    bound();
    assert.equal(offset,graph.archiveBytes,'QUALIFIED_TRANSFER_TRUNCATED');
    assert.equal(prefix.digest('hex'),graph.archiveSha256,'QUALIFIED_TRANSFER_HASH_MISMATCH');
    await verifyArchiveBytes(part,graph);
    bound();
    assert.equal(fs.lstatSync(file,{throwIfNoEntry:false}),undefined);
    fs.renameSync(part,file);
    syncDirectory(path.dirname(file));
  } finally { fs.closeSync(fd); }
}

// A private archive has no deployment authority. Keep it outside the routing
// state. Loading requires an already verified local archive and fresh sizing.
async function receivePrivateFrontend(pin, encoded, loadImage = false) {
  const repository = '/opt/sabalanerp';
  const envFile = repository + '/deploy/.env.prod';
  assert.ok(process.platform==='linux' && process.getuid()===0 && fs.realpathSync(repository)===repository);
  assertLock(repository);
  assert.deepEqual(verifyProtectedErpTarget(repository,envFile),productionErpTarget);
  for (const key of ['DOCKER_HOST','DOCKER_CONTEXT','DOCKER_CONFIG','SABALAN_STORAGE_MANAGE']) assert.ok(!process.env[key]);
  const raw = Buffer.from(encoded,'base64url');
  const value = previewManifestFrom(raw,pin);
  assert.equal(value.format,'sabalan-erp-private-frontend/v1');
  const state = path.join(repository,'.deploy-state');
  const directory = path.join(state,'private-frontend-'+pin);
  const manifest = path.join(directory,'preview.json');
  const file = archiveFile(directory,'frontend');
  const {inspectBlueGreenCandidate} = await import('./erp-blue-green-candidate.mjs');
  const assertCurrent = () => {
    assertLock(repository);
    for (const name of [activeSessionFile(repository,envFile),path.join(state,'system-recovery-backup-active.json'),
      path.join(state,'erp-blue-green'),path.join(state,'engine.active')]) assert.ok(!fs.lstatSync(name,{throwIfNoEntry:false}));
    assert.equal(checkout(repository).head,value.servingCommit);
    assert.equal(inspectBlueGreenCandidate(repository,value.servingCommit,value.commit).route,'blue-green-qualification');
    assert.equal(command('git',['--no-replace-objects','rev-parse',value.commit+'^{tree}'],{cwd:repository}).trim(),value.tree);
    for (const [service,id] of [['backend',value.servingBackend],['frontend',value.servingFrontend]]) {
      const [row] = JSON.parse(command('docker',['inspect','--type=container','sabalanerp-'+service+'-1']));
      const labels=row.Config.Labels;
      assert.ok(row.Image===id && row.State.Running && row.State.Health?.Status==='healthy'
        && labels['com.docker.compose.project']==='sabalanerp' && labels['com.docker.compose.service']===service
        && labels['io.sabalan.performance.source-commit']===value.servingCommit,'ERP_PREVIEW_SERVING_IDENTITY_CHANGED');
    }
    assert.equal(inspect(value.postgresRef)?.Id,value.recoveryPostgres);
  };
  assertCurrent();
  const expected = value.images.frontend;
  const graph = expected.archiveGraph;
  const present = name => Boolean(fs.lstatSync(name,{throwIfNoEntry:false}));
  if (present(directory)) privateDirectory(directory);
  const requested = present(file) ? [] : ['frontend'];
  if (loadImage) {
    assert.ok(!requested.length && present(manifest),'ERP_PREVIEW_ARCHIVE_NOT_STAGED');
  }
  if (present(manifest)) readPinnedContent(manifest,pin,{privatePlan:true,maximum:65536});
  capacity(repository,envFile,productionErpTarget,{format:'sabalan-storage-transfer/v1',directory,
    archiveBytes:(requested.length ? graph.archiveBytes : 0)+raw.length,
    installArchiveBytes:graph.archiveBytes,uncompressedBytes:expected.uncompressedBytes},{},true);
  assertCurrent();
  if (!present(directory)) fs.mkdirSync(directory,{mode:0o700});
  privateDirectory(directory);
  installPrivate(manifest,raw,pin);
  if (requested.length) await resumePrivateArchive(file,graph);
  else {
    console.log('QUALIFIED_ARCHIVES []');
    await receiveArchives(directory,value,[],process.stdin);
  }
  const stat=fs.lstatSync(file);
  assert.ok(stat.uid===0 && (stat.mode&0o777)===0o400);
  await verifyArchiveBytes(file,graph);
  assert.deepEqual(await observeArtifact(file,'frontend',value,graph.index),expected,'QUALIFIED_IMPORTED_ARCHIVE_CHANGED');
  assertCurrent();
  syncDirectory(directory);
  console.log(JSON.stringify({event:'PRIVATE_FRONTEND_ARCHIVE_VERIFIED',pin,releaseAdmission:false}));
  if (loadImage) {
    const store = productionImageStore(JSON.parse(command('docker',['info','--format','{{json .}}'])));
    const id = store==='containerd' ? graph.index : graph.config;
    const tag = 'sabalanerp-frontend:qualified-'+value.browserId;
    const prior = inspect(tag);
    assert.ok(!prior || prior.Id===id,'ERP_PREVIEW_IMAGE_TAG_ALREADY_OWNED');
    if (!inspect(id)) {
      command('docker',['image','load','--input',file],{stdio:['ignore',2,'inherit']});
    }
    const installed = inspect(id);
    validateInstalledApplicationGraph({...expected,image:id},installed,store);
    assert.equal(installed.Config.Labels['io.sabalan.performance.source-commit'],value.commit);
    assert.equal(installed.Config.Labels['io.sabalan.performance.source-hash'],value.sourceHash);
    assert.equal(installed.Config.Labels['io.sabalan.browser.build-id'],value.browserId);
    assertCurrent();
    console.log(JSON.stringify({event:'PRIVATE_FRONTEND_IMAGE_VERIFIED',image:id,releaseAdmission:false}));
  }
}

async function reconcileQualifiedIngress(repository, sessionFile) {
  const pending = path.join(repository,'.deploy-state/erp-blue-green/ingress-transition.json');
  if (fs.lstatSync(pending, {throwIfNoEntry:false})) {
    const {transitionIngress} = await import('./erp-edge-transition.mjs');
    assert.equal(await transitionIngress('reconcile',repository,sessionFile),'NONE','QUALIFIED_INGRESS_TRANSITION_UNRESOLVED');
  }
}

async function preflight(repository, envFile, commit, postgresId, postgresRef, encodedProof) {
  const { target, runtimeComposeFile } = validateHost(repository, envFile);
  const sessionFile = activeSessionFile(repository, envFile);
  assert.ok(!fs.lstatSync(sessionFile, { throwIfNoEntry: false }), 'ORIGINAL_DEPLOYMENT_REQUIRES_RECOVERY');
  const proof = encodedProof === undefined ? undefined : JSON.parse(Buffer.from(encodedProof, 'base64url'));
  requireHostReceipt(sessionFile, proof?.registryReceipt);
  if (encodedProof !== undefined) {
    fields(proof, ['registryReceipt', 'tree', 'operations']);
    assert.match(proof.tree, /^[a-f0-9]{40}$/);
    checkCandidateOperations(operations(repository, proof.registryReceipt), commit, proof);
  }
  await reconcileQualifiedIngress(repository, sessionFile);
  const {head} = checkout(repository);
  if (head !== commit) {
    const [{inspectBlueGreenCandidate}, {servingApplicationTopology}] = await Promise.all([
      import('./erp-blue-green-candidate.mjs'), import('./serving-application-topology.mjs'),
    ]);
    assert.equal(inspectBlueGreenCandidate(repository, head, commit).route, 'blue-green-qualification',
      'QUALIFIED_TARGET_CHECKOUT_CHANGED');
    function servingContainer(role) {
      const id = command('docker', ['ps', '-q', '--no-trunc', '--filter', 'label=com.docker.compose.project=sabalanerp',
        '--filter', 'label=com.docker.compose.service=' + role]).trim();
      assert.match(id, digest, 'QUALIFIED_SERVING_CONTAINER_UNPROVEN');
      const rows = JSON.parse(command('docker', ['inspect', id]));
      assert.equal(rows.length, 1, 'QUALIFIED_SERVING_CONTAINER_UNPROVEN');
      const [container] = rows;
      const labels = container.Config.Labels;
      assert.ok(container.Id === id && container.State.Running === true && container.State.Health?.Status === 'healthy'
        && labels['com.docker.compose.project'] === 'sabalanerp' && labels['com.docker.compose.service'] === role
        && labels['com.docker.compose.oneoff'] === 'False' && image.test(container.Image), 'QUALIFIED_SERVING_CONTAINER_UNPROVEN');
      return container;
    }
    const backend = servingContainer('backend');
    const sourceLabel = 'io.sabalan.performance.source-commit';
    assert.equal(backend.Config.Labels[sourceLabel], head, 'QUALIFIED_SERVING_CONTAINER_UNPROVEN');
    assert.equal(servingApplicationTopology([backend], backend.Id), 'erp-only', 'QUALIFIED_SERVING_TOPOLOGY_CHANGED');

    const state = path.join(repository, '.deploy-state/erp-blue-green');
    const adoptionFile = path.join(state, 'adopted.json');
    if (!fs.lstatSync(adoptionFile, {throwIfNoEntry:false})
      || fs.lstatSync(path.join(state, 'protected-detach.json'), {throwIfNoEntry:false})) {
      assert.equal(servingContainer('frontend').Config.Labels[sourceLabel], head, 'QUALIFIED_SERVING_CONTAINER_UNPROVEN');
    } else {
      const adoption = JSON.parse(readPinnedContent(adoptionFile, undefined, {privatePlan:true,maximum:4096}));
      assert.ok(adoption.format === 'sabalan-erp-edge-adoption/v1' && adoption.commit === head
        && adoption.backendImage === backend.Image, 'QUALIFIED_SERVING_EDGE_UNPROVEN');
      const [{BrowserRoutingStore}, {erpFrontendService}, {ERP_ROUTING_FORMAT}] = await Promise.all([
        import('./browser-routing-store.mjs'), import('./erp-frontend-slots.mjs'), import('./browser-release-routing.mjs'),
      ]);
      const registry = await new BrowserRoutingStore({directory:path.join(state, 'publications')}).read();
      assert.equal(registry.format, ERP_ROUTING_FORMAT, 'QUALIFIED_SERVING_EDGE_UNPROVEN');
      const serving = registry.builds.find(build => build.id === registry.current.erp);
      const binding = registry.apiBindings.find(item => item.buildId === serving.id);
      const frontend = servingContainer(erpFrontendService(serving.slotId, serving.id));
      assert.ok(binding?.image === backend.Image && frontend.Image === serving.image
        && frontend.Config.Labels['io.sabalan.browser.build-id'] === serving.id, 'QUALIFIED_SERVING_EDGE_UNPROVEN');
      const servingCommit = frontend.Config.Labels[sourceLabel];
      assert.ok(servingCommit === head || inspectBlueGreenCandidate(repository, head, servingCommit).route === 'blue-green-qualification',
        'QUALIFIED_SERVING_CONTAINER_UNPROVEN');
      assert.equal(inspectBlueGreenCandidate(repository, servingCommit, commit).route, 'blue-green-qualification',
        'QUALIFIED_TARGET_CHECKOUT_CHANGED');
    }
  }
  verifyPostgres(envFile, runtimeComposeFile, postgresId, postgresRef);
  capacity(repository, envFile, target, null);
}

function reportCandidateStrategy(envFile, runtimeComposeFile, targetCommit) {
  const project = composeArgs(envFile, runtimeComposeFile);
  const containerId = command('docker', [...project, 'ps', '-q', 'backend']).trim();
  const [container] = JSON.parse(command('docker', ['inspect', containerId]));
  const servingCommit = container?.Config?.Env?.find(entry => entry.startsWith('APP_COMMIT='))?.slice(11);
  const healthy = container?.State?.Health?.Status === 'healthy';
  const pinned = image.test(container?.Image ?? '') && inspect(container.Image);
  const classifier = path.join(here, 'erp-blue-green-candidate.mjs');
  if (!healthy || !/^[a-f0-9]{40}$/.test(servingCommit ?? '') ||
      pinned?.Config?.Labels?.['io.sabalan.performance.source-commit'] !== servingCommit ||
      !fs.existsSync(classifier)) return;
  const result = spawnSync(process.execPath, [classifier, root, servingCommit, targetCommit], { encoding: 'utf8' });
  if (result.status === 0) process.stderr.write('Candidate strategy: ' + result.stdout.trim() + '\n');
}

function privateDirectory(directory) {
  const stat = fs.lstatSync(directory);
  assert.equal(fs.realpathSync(directory), directory);
  assert.ok(stat.isDirectory() && stat.uid === 0 && !(stat.mode & 0o077), 'QUALIFIED_STAGING_PATH_UNSAFE');
}

function runProtectedUpdate(repository, target, args, environment = process.env) {
  fs.closeSync(9);
  command('sh', [path.join(here, 'deploy.sh'), ...args], {
    cwd: repository, log: true, env: { ...environment, DEPLOYMENT_REPO_ROOT: repository,
      ...(target.qaPlanSha256 ? {} : { COMPOSE_PROJECT_NAME: 'sabalanerp' }) },
  });
}

export function qualifiedRecoveryDeployment(session, value, target = productionErpTarget) {
  assert.match(session.deploymentId, /^deploy-[A-Za-z0-9_-]{1,160}$/);
  const { content, format, planSha256 } = validateMaintenanceBinding(session.maintenanceImages);
  assert.equal(format, 'sabalan-maintenance-image-binding/v2', 'QUALIFIED_RECOVERY_TOPOLOGY_CHANGED');
  assert.deepEqual(content.target, target, 'QUALIFIED_RECOVERY_TARGET_CHANGED');
  assert.equal(content.uploadPolicy, 'no-malware-scan', 'QUALIFIED_RECOVERY_SCANNER_POLICY_CHANGED');
  assert.equal(session.targetCommit, value.commit, 'QUALIFIED_RECOVERY_COMMIT_CHANGED');
  assert.equal(content.applicationCommit, value.commit, 'QUALIFIED_RECOVERY_COMMIT_CHANGED');
  assert.equal(content.applicationTree, value.tree, 'QUALIFIED_RECOVERY_TREE_CHANGED');
  assert.equal(content.applicationSourceHash, value.sourceHash, 'QUALIFIED_RECOVERY_SOURCE_CHANGED');
  assert.equal(session.controlImage, content.images.backend.image, 'QUALIFIED_RECOVERY_CONTROL_IMAGE_CHANGED');
  for (const role of roles) {
    assert.deepEqual(content.images[role].archiveGraph, value.images[role].archiveGraph, 'QUALIFIED_RECOVERY_ARCHIVE_CHANGED');
    assert.deepEqual(content.images[role].browser, value.images[role].browser, 'QUALIFIED_RECOVERY_BROWSER_CHANGED');
  }
  return { deploymentId: session.deploymentId, planSha256 };
}

// A frontend-only checkout can still be on the serving commit. The candidate
// checks below establish the tree independently before any switch.
function checkCandidateOperations(identity, commit, {tree, operations: expected}) {
  assert.equal(sha(JSON.stringify({...identity, commit, tree})), expected, 'QUALIFIED_OPERATIONS_CHANGED');
}

async function receive([repository, envFile, pin, encoded]) {
  const raw = Buffer.from(encoded, 'base64url');
  const value = manifestFrom(raw, pin);
  assertLock(repository);
  const fallbackEnvironment = qaFallbackEnvironment(repository, value);
  const checkedOutCandidate = checkout(repository).head === value.commit;
  const environment = checkedOutCandidate && fallbackEnvironment ? fallbackEnvironment : process.env;
  const { target, runtimeComposeFile } = validateHost(repository, envFile, environment);
  const state = path.join(repository, '.deploy-state');
  const stateStat = fs.lstatSync(state);
  assert.equal(fs.realpathSync(state), state);
  assert.ok(stateStat.isDirectory() && stateStat.uid === 0 && !(stateStat.mode & 0o022), 'QUALIFIED_STAGING_PATH_UNSAFE');
  const directory = path.join(state, 'qualified-erp-' + pin);
  const planFile = path.join(directory, 'maintenance-images.json');
  // The canonical controller owns an interrupted deployment. Leave its
  // artifacts and original journal untouched and send no new image bytes.
  const sessionFile = activeSessionFile(repository, envFile);
  requireHostReceipt(sessionFile, value.registryReceipt);
  if (fs.lstatSync(sessionFile, { throwIfNoEntry: false })) {
    privateDirectory(directory);
    readPinnedContent(path.join(directory, 'release.json'), pin, { privatePlan: true });
    const session = JSON.parse(readPinnedContent(sessionFile));
    const { deploymentId, planSha256 } = qualifiedRecoveryDeployment(session, value, target);
    const record = readMaintenanceRecord(path.join(path.dirname(sessionFile), 'maintenance-images-' + deploymentId + '.json'),
      session.maintenanceImages);
    const saved = JSON.parse(Buffer.from(record.planRawBase64, 'base64')).operations;
    assert.deepEqual(saved.registryReceipt, value.registryReceipt, 'QUALIFIED_REGISTRY_RECEIPT_CHANGED');
    if (value.registryReceipt) assert.equal(sha(JSON.stringify(saved)), value.operations, 'QUALIFIED_OPERATIONS_CHANGED');
    console.log('QUALIFIED_ARCHIVES []');
    await receiveArchives(directory, value, [], process.stdin);
    runProtectedUpdate(repository, target, ['--resume-maintenance-images', envFile, deploymentId, planSha256], environment);
    return;
  }
  const reviewed = value.registryReceipt && operations(repository, value.registryReceipt);
  if (reviewed) checkCandidateOperations(reviewed, value.commit, value);
  await reconcileQualifiedIngress(repository, sessionFile);
  const online = await eligibleFrontendRelease(repository,value,pin);
  if (online?.alreadyServing) {
    console.log('QUALIFIED_ARCHIVES []');
    await receiveArchives(directory,value,[],process.stdin);
    const {publishProtectedErpRouting} = await import('./erp-protected-routing-owner.mjs');
    const record = await publishProtectedErpRouting({repository,envFile,operation:'observe',
      qualificationFile:online.qualificationFile,qualificationSha256:online.qualificationSha256,
      expectedPublicationSha256:online.expectedPublicationSha256});
    console.log(JSON.stringify({alreadyServing:true,publicationSha256:record.publicationSha256}));
    return;
  }
  const actual = checkout(repository);
  let operationIdentity = reviewed ?? operations(repository, value.registryReceipt);
  let protectedTarget = target;
  let protectedEnvironment = environment;
  let switchCheckout = false;
  if (online) {
    assert.equal(actual.head,online.backendCommit,'QUALIFIED_SERVING_CHECKOUT_CHANGED');
    assert.equal(command('git',['--no-replace-objects','rev-parse',value.commit+'^{tree}']).trim(),value.tree,'QUALIFIED_TARGET_TREE_CHANGED');
  } else {
    if (fs.lstatSync(path.join(state,'erp-blue-green','adopted.json'),{throwIfNoEntry:false})) {
      const {inspectProtectedErpFallback} = await import('./erp-edge-fallback.mjs');
      await inspectProtectedErpFallback(repository);
    }
    if (actual.head !== value.commit) {
      const {inspectBlueGreenCandidate} = await import('./erp-blue-green-candidate.mjs');
      assert.equal(inspectBlueGreenCandidate(repository, actual.head, value.commit).route, 'blue-green-qualification',
        'QUALIFIED_TARGET_CHECKOUT_CHANGED');
      assert.equal(command('git',['--no-replace-objects','rev-parse',value.commit+'^{tree}']).trim(),value.tree,'QUALIFIED_TARGET_TREE_CHANGED');
      // The exact source comparison established that only frontend application
      // paths changed. Recompute the full operations identity after checkout.
      operationIdentity = {...operationIdentity,commit:value.commit,tree:value.tree};
      if (target.qaPlanSha256) {
        assert.ok(fallbackEnvironment, 'QUALIFIED_QA_FALLBACK_PLAN_REQUIRED');
        protectedEnvironment = fallbackEnvironment;
        protectedTarget = {...target,qaPlanSha256:fallbackEnvironment.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256};
      }
      switchCheckout = true;
    } else {
      assert.equal(actual.tree, value.tree, 'QUALIFIED_TARGET_TREE_CHANGED');
      assert.equal(await performanceSourceHash(), value.sourceHash, 'QUALIFIED_SOURCE_BYTES_CHANGED');
    }
    assert.equal(sha(JSON.stringify(operationIdentity)), value.operations, 'QUALIFIED_OPERATIONS_CHANGED');
  }
  verifyPostgres(envFile, runtimeComposeFile, value.recoveryPostgres, value.postgresRef);
  reportCandidateStrategy(envFile, runtimeComposeFile, value.commit);
  const store = productionImageStore(JSON.parse(command('docker', ['info', '--format', '{{json .}}'])));
  const savedManifest = path.join(directory, 'release.json');
  const present = file => Boolean(fs.lstatSync(file, { throwIfNoEntry: false }));
  const staged = present(directory);
  if (staged) {
    privateDirectory(directory);
    // Reclaim only incomplete files created by this immutable bundle's
    // receiver. Capacity must observe the space before the reservation.
    for (const file of [savedManifest, planFile, ...roles.map(role => archiveFile(directory, role))]) {
      abandonPartial(file + '.partial');
    }
    syncDirectory(directory);
  }
  const requested = [];
  const selections = online ? {backend:{image:online.backendImage}} : {};
  const installed = {};
  const selectedRoles = online ? ['frontend'] : roles;
  for (const role of selectedRoles) {
    const { archiveGraph, browser } = value.images[role];
    const file = archiveFile(directory, role);
    const id = store === 'containerd' ? archiveGraph.index : archiveGraph.config;
    selections[role] = { image: id, archiveFile: file, archiveGraph, browser };
    if (!staged || !present(file)) requested.push(role);
    else {
      const owned = fs.lstatSync(file);
      assert.ok(owned.uid === 0 && (owned.mode & 0o777) === 0o400, 'QUALIFIED_STAGING_PATH_UNSAFE');
      await verifyArchiveBytes(file, archiveGraph);
    }
    const observed = inspect(id);
    if (observed) {
      validateInstalledApplicationGraph(selections[role], observed, store);
      installed[role] = selections[role];
    }
  }
  const plan = online ? null : Buffer.from(JSON.stringify({
    format: 'sabalan-maintenance-image-selection/v2', applicationCommit: value.commit, applicationTree: value.tree,
    applicationSourceHash: value.sourceHash, inquirySourceCommit: null, imageStore: store,
    target: protectedTarget, operations: operationIdentity,
    uploadPolicy: 'no-malware-scan', images: selections,
  }) + '\n');
  const planPin = plan ? sha(plan) : null;
  const needed = (file, bytes, expected, maximum) => {
    if (!staged || !present(file)) return bytes.length;
    readPinnedContent(file, expected, { privatePlan: true, maximum });
    return 0;
  };
  const metadataBytes = needed(savedManifest, raw, pin, 64 * 1024) + (plan ? needed(planFile, plan, planPin, 8 * 1024 ** 2) : 0);
  const uncompressedBytes = selectedRoles.filter(role => !installed[role]).reduce(
    (total, role) => total + value.images[role].uncompressedBytes, 0,
  );
  const installArchiveBytes = selectedRoles.filter(role => !installed[role]).reduce(
    (total, role) => total + value.images[role].archiveGraph.archiveBytes, 0,
  );
  const archiveBytes = requested.reduce((total, role) => total + value.images[role].archiveGraph.archiveBytes, 0);
  capacity(repository, envFile, target, archiveBytes || metadataBytes || uncompressedBytes
    ? { format: 'sabalan-storage-transfer/v1', directory, archiveBytes: archiveBytes + metadataBytes, uncompressedBytes, installArchiveBytes }
    : null, selections);
  if (!staged) fs.mkdirSync(directory, { mode: 0o700 });
  privateDirectory(directory);
  console.log('QUALIFIED_ARCHIVES ' + JSON.stringify(requested));
  await receiveArchives(directory, value, requested, process.stdin);
  for (const role of selectedRoles) {
    const expected = value.images[role];
    assert.deepEqual(await observeArtifact(selections[role].archiveFile, role, value, expected.archiveGraph.index), expected,
      'QUALIFIED_IMPORTED_ARCHIVE_CHANGED');
    if (!installed[role]) {
      command('docker', ['image', 'load', '--input', selections[role].archiveFile], { stdio: ['ignore', 2, 'inherit'] });
      validateInstalledApplicationGraph(selections[role], inspect(selections[role].image), store);
    }
  }
  installPrivate(savedManifest, raw, pin);
  if (online) {
    const {publishProtectedErpRouting} = await import('./erp-protected-routing-owner.mjs');
    const qualification = {repository,envFile,qualificationFile:online.qualificationFile,qualificationSha256:online.qualificationSha256,
      expectedPublicationSha256:online.expectedPublicationSha256};
    if (online.reclaimSlot) {
      const retirement = await publishProtectedErpRouting({...qualification,operation:'retire-slot',retirementService:online.slotService});
      if (fs.existsSync('/etc/sabalan-postgres/pin.json')) {
        // Removing the expired carrier changes the armed fleet. Stop before preview
        // until the protected operator enrolls and arms the observed successor.
        console.log(JSON.stringify({retired:true,rearmRequired:true,publicationSha256:retirement.publicationSha256}));
        throw Error('ERP_ROUTING_REARM_AFTER_RETIREMENT');
      }
      qualification.expectedPublicationSha256 = retirement.publicationSha256;
    }
    command('node',[path.join(here,'erp-blue-green-preview.mjs'),'prepare',repository,envFile,savedManifest,pin,online.slotService],
      {stdio:lockStdio});
    const intent = Buffer.from(JSON.stringify({format:'sabalan-qualified-erp-online-publication/v1',
      manifestSha256:pin, predecessor:qualification.expectedPublicationSha256, imageStore:store,
      image:selections.frontend.image, buildId:value.browserId}) + '\n');
    installPrivate(path.join(directory,'online-publication-'+qualification.expectedPublicationSha256+'.json'), intent, sha(intent));
    syncDirectory(directory);
    const publication = await publishProtectedErpRouting({...qualification,operation:'promote',
      artifactManifestFile:savedManifest,artifactManifestSha256:pin});
    console.log(JSON.stringify({publicationSha256:publication.publicationSha256,generation:publication.generation}));
    return;
  }
  installPrivate(planFile, plan, planPin);
  syncDirectory(directory);
  const verify = async () => {
    assert.equal(checkout(repository).tree, value.tree, 'QUALIFIED_TARGET_TREE_CHANGED');
    assert.equal(await performanceSourceHash(), value.sourceHash, 'QUALIFIED_SOURCE_BYTES_CHANGED');
    requireHostReceipt(sessionFile, value.registryReceipt);
    assert.deepEqual(operations(repository, value.registryReceipt), operationIdentity, 'QUALIFIED_OPERATIONS_CHANGED');
    assert.deepEqual(verifyProtectedErpTarget(repository,envFile,protectedEnvironment),protectedTarget);
    const selected = command('node', [path.join(here, 'maintenance-image-selection.mjs'),
      'verify', planFile, planPin, repository, repository, protectedTarget.composeFile, protectedTarget.qaPlanSha256 ?? 'production'], {
      stdio: lockStdio, env: { ...protectedEnvironment, DEPLOYMENT_PREBUILT_ENV_FILE: envFile },
    });
    assert.ok(selected.includes("export DEPLOYMENT_APPLICATION_TOPOLOGY='erp-only'"));
  };
  if (switchCheckout) await withQualifiedFallbackCheckout(repository, actual.head, value.commit, verify);
  else await verify();
  runProtectedUpdate(repository, protectedTarget, ['--maintenance-images', envFile, planFile, planPin], protectedEnvironment);
}

async function eligibleFrontendRelease(repository,value,pin) {
  const state = path.join(repository,'.deploy-state/erp-blue-green');
  if (!fs.lstatSync(path.join(state,'adopted.json'),{throwIfNoEntry:false})) return null;
  if (fs.lstatSync(path.join(state,'protected-detach.json'),{throwIfNoEntry:false})) return null;
  const qualificationFile = path.join(state,'qualifications',value.commit+'.json');
  const pinFile = qualificationFile+'.sha256';
  if (!fs.lstatSync(pinFile,{throwIfNoEntry:false})) return null;
  const [{BrowserRoutingStore},{inspectBlueGreenCandidate},{verifyErpNativeQualification},{erpFrontendRotationPlan,erpPromotionAction}] = await Promise.all([
    import('./browser-routing-store.mjs'),import('./erp-blue-green-candidate.mjs'),import('./erp-edge-native-qualification.mjs'),
    import('./erp-frontend-slots.mjs'),
  ]);
  let qualificationSha256, decision;
  try {
    qualificationSha256 = readPinnedContent(pinFile,undefined,{privatePlan:true,maximum:128}).toString().trim();
    decision = verifyErpNativeQualification({file:qualificationFile,sha256:qualificationSha256,repository,operation:'promote'});
  } catch {
    return null;
  }
  if (value.commit !== decision.candidateCommit || pin !== decision.artifactManifestSha256) return null;
  // A UI-only diff can still have a qualified, distinct API owner. Never
  // transfer only its browser or bypass the supervised return policy.
  assert.ok(!decision.api,'QUALIFIED_ERP_PAIRED_OPERATOR_REQUIRED');
  const store = new BrowserRoutingStore({directory:path.join(state,'publications')});
  const publication = await store.readPublication();
  const serving = publication.registry.builds.find(build => build.id === publication.registry.current.erp);
  if (inspectBlueGreenCandidate(repository,decision.servingCommit,value.commit).route !== 'blue-green-qualification') return null;
  const history = await store.readErpFrontendHistory();
  const alreadyServing = erpPromotionAction(publication,history,decision,value.browserId)==='observe';
  let reclaimSlot = false;
  if (!alreadyServing) {
    if (serving.image !== decision.blueImage || publication.registry.builds.some(build => build.image === decision.greenImage)) return null;
    const plan = erpFrontendRotationPlan(publication);
    if (!plan || plan.service!==decision.slotService) return null;
    const container = command('docker',['ps','-aq','--no-trunc','--filter','label=com.docker.compose.project=sabalanerp',
      '--filter','label=com.docker.compose.service='+plan.service]).trim();
    if (container) assert.match(container,/^[a-f0-9]{64}$/,'QUALIFIED_ERP_CANDIDATE_SLOT_AMBIGUOUS');
    const occupied = container ? JSON.parse(command('docker',['inspect',container]))[0] : null;
    const candidateRunning = occupied?.Image===decision.greenImage && occupied.State.Running;
    const memory = /^MemAvailable:\s+(\d+) kB$/m.exec(fs.readFileSync('/proc/meminfo','utf8'));
    if (Number(memory?.[1] ?? 0)<(candidateRunning?512:1280)*1024) return null;
    const dockerInfo = JSON.parse(command('docker',['info','--format','{{json .}}']));
    const selection = value.images.frontend;
    const remaining = inspect(decision.greenImage) ? 0 : selection.uncompressedBytes + selection.archiveGraph.archiveBytes;
    const disk = fs.statfsSync(dockerInfo.DockerRootDir,{bigint:true});
    if (disk.bavail * disk.bsize < 2n * 1024n ** 3n + BigInt(remaining)) return null;
    const previewOwned = occupied?.Config?.Labels?.['io.sabalan.erp-preview.owner'];
    const retired = previewOwned && await store.readRetiredErpFrontend(occupied.Config.Labels['io.sabalan.browser.build-id']);
    reclaimSlot = Boolean(plan.retire || occupied && !candidateRunning && (!previewOwned || retired));
  }
  return {qualificationFile,qualificationSha256,servingCommit:decision.servingCommit,backendCommit:decision.backendCommit,
    backendImage:decision.backendImage,alreadyServing,slotService:decision.slotService,reclaimSlot,
    expectedPublicationSha256:publication.publicationSha256};
}

async function main() {
  const [mode, ...args] = process.argv.slice(2);
  if (mode==='build-native' && args.length===7) return build(args.slice(0,6),budgetFromFile(args[6]));
  if (mode==='send-native' && args.length===4) return update(args.slice(0,3),budgetFromFile(args[3]));
  if (mode==='native-preflight' && args.length===4) return nativeBuildPreflight(...args);
  if (mode==='native-stage' && args.length===5) {
    const [expectedCommit,pin,manifest,measurements,policy] = args;
    const result = await stageNativeBundle({expectedCommit,pin,raw:Buffer.from(manifest,'base64url'),
      layers:JSON.parse(Buffer.from(measurements,'base64url')),budget:decodeBudget(policy),stream:process.stdin});
    console.log(JSON.stringify(result));
    return;
  }
  if (mode === 'build' || mode === 'update') {
    const required = mode === 'build' ? 8 : 5;
    let registryReceipt;
    if (mode === 'build' && args.length >= required + 3 && args.at(-3) === '--registry-receipt') {
      const [, file, sha256] = args.splice(-3);
      registryReceipt = {file, sha256};
    }
    if (args.length === required + 3 || mode === 'update' && args.length === required + 6) {
      const [selector, planFile, pin] = args.slice(required);
      assert.equal(selector, '--qa', 'QUALIFIED_QA_ARGUMENT_INVALID');
      assert.match(planFile, /^\/srv\/sabalanerp-qa\/[a-zA-Z0-9._/-]+$/, 'QUALIFIED_QA_ARGUMENT_INVALID');
      assert.equal(path.posix.normalize(planFile), planFile, 'QUALIFIED_QA_ARGUMENT_INVALID');
      assert.match(pin, digest, 'QUALIFIED_QA_ARGUMENT_INVALID');
    }
    if (mode === 'update' && args.length === required + 6) {
      const [selector, planFile, pin] = args.slice(required + 3);
      assert.equal(selector, '--qa-fallback', 'QUALIFIED_QA_ARGUMENT_INVALID');
      assert.match(planFile, /^\/srv\/sabalanerp-qa\/[a-zA-Z0-9._/-]+$/, 'QUALIFIED_QA_ARGUMENT_INVALID');
      assert.equal(path.posix.normalize(planFile), planFile, 'QUALIFIED_QA_ARGUMENT_INVALID');
      assert.match(pin, digest, 'QUALIFIED_QA_ARGUMENT_INVALID');
      return update(args);
    }
    if (args.length === required || args.length === required + 3) return mode === 'build' ? build(args, undefined, registryReceipt) : update(args);
  }
  if (mode === 'load-private-frontend' && args.length === 2) return receivePrivateFrontend(...args,true);
  if (mode === 'receive-private-frontend' && args.length === 2) return receivePrivateFrontend(...args);
  if (mode === 'receive' && args.length === 4) return receive(args);
  if (mode === 'preflight' && [5, 6].includes(args.length)) return preflight(...args);
  throw new Error('Usage: qualified-erp-artifacts.mjs build <new-dir> <published-ref> <builder> <postgres-ref@sha256> <postgres-id> <ssh-host> <repo> <env> [--qa <remote-plan-file> <sha256>] [--registry-receipt <absolute-host-pack-receipt.json> <sha256>] | update <dir> <manifest-sha256> <ssh-host> <repo> <env> [--qa <remote-plan-file> <sha256>]');
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}

// The builder and the locked host independently derive these measurements. The
// transfer estimate alone never permits loading an image or starting a carrier.
export async function measureNativeBundle(directory, pin) {
  const {raw} = await readQualifiedBundle(directory,pin);
  const value = manifestFrom(raw,pin);
  const layers = {};
  for (const role of roles) {
    const expected = value.images[role];
    assert.deepEqual(await observeArtifact(archiveFile(directory,role),role,value,expected.archiveGraph.index,layers),expected);
  }
  return layers;
}

function runningSnapshotChains() {
  const ids = command('docker',['ps','--no-trunc','-q','--filter','label=com.docker.compose.project=sabalanerp']).trim().split('\n');
  assert.ok(ids.every(id=>/^[a-f0-9]{64}$/.test(id)));
  const fleet = JSON.parse(command('docker',['inspect','--type=container',...ids]));
  return fleet.filter(row=>['backend','frontend','frontend-green','frontend-staging'].includes(
    row.Config.Labels['com.docker.compose.service'])).map(row=>{
    assert.ok(row.State.Running && row.State.Health.Status==='healthy' && row.State.Pid>1);
    const image = inspect(row.Image);
    assert.equal(image.Id,row.Image);
    assert.equal(image.RootFS.Type,'layers');
    assert.equal(image.Descriptor.digest,row.Image);
    return {chain:image.RootFS.Layers,index:image.Descriptor,container:row.Id};
  });
}

// Invoked by the protected operator in its clean candidate checkout. No ingress,
// checkout, service, worker, or recovery authority changes are made here.
export async function stageNativeBundle({raw,pin,layers,budget,stream,expectedCommit}) {
  const repository = '/opt/sabalanerp';
  const envFile = repository + '/deploy/.env.prod';
  const state = path.join(repository,'.deploy-state');
  assert.ok(process.platform==='linux' && process.getuid()===0 && process.cwd()===root);
  assert.deepEqual(verifyProtectedErpTarget(repository,envFile),productionErpTarget);
  for (const key of ['DOCKER_HOST','DOCKER_CONTEXT','DOCKER_CONFIG','SABALAN_STORAGE_MANAGE']) assert.ok(!process.env[key]);
  const {mountedContent,reserveForQualifiedInstall} = await import('./erp-layer-reserve.mjs');
  const value = manifestFrom(raw,pin);
  const directory = path.join(state,'qualified-erp-'+pin);
  const manifest = path.join(directory,'release.json');
  const present = name=>Boolean(fs.lstatSync(name,{throwIfNoEntry:false}));
  const current = ()=>{
    assertLock(repository);
    const sessionFile = activeSessionFile(repository,envFile);
    requireHostReceipt(sessionFile, value.registryReceipt);
    assert.deepEqual(budget.registryReceipt, value.registryReceipt, 'QUALIFIED_REGISTRY_RECEIPT_CHANGED');
    for (const file of [sessionFile,path.join(state,'system-recovery-backup-active.json'),
      path.join(state,'engine.active'),path.join(state,'erp-blue-green/ingress-transition.json'),
      path.join(state,'erp-blue-green/protected-detach.json')]) assert.ok(!present(file));
    assert.ok(present(path.join(state,'erp-blue-green/adopted.json')));
    const identity = checkout(root);
    assert.equal(identity.head,expectedCommit);
    assert.equal(value.commit,expectedCommit);
    assert.equal(identity.tree,value.tree);
    assert.equal(sha(JSON.stringify(operations(root, value.registryReceipt))),value.operations);
    assert.equal(inspect(value.postgresRef)?.Id,value.recoveryPostgres);
    assert.equal(productionImageStore(JSON.parse(command('docker',['info','--format','{{json .}}']))),'containerd');
  };
  current();
  assert.equal(await performanceSourceHash(),value.sourceHash);
  if (present(directory)) privateDirectory(directory);
  const requested = roles.filter(role=>!present(archiveFile(directory,role)));
  const reserve = async (pending,proof)=>{
    current();
    const chains = runningSnapshotChains();
    const content = await mountedContent(chains.map(row=>row.index),
      new Set(roles.flatMap(role=>proof[role].map(layer=>layer.digest))));
    const plan = {format:'sabalan-storage-transfer/v2',directory,archiveBytes:raw.length,loadWorkspaceBytes:0,
      uncompressedBytes:0,installArchiveBytes:0};
    for (const role of roles) {
      const expected = value.images[role];
      if (pending.includes(role)) plan.archiveBytes+=expected.archiveGraph.archiveBytes;
      const costs = reserveForQualifiedInstall(expected,proof[role],chains.map(row=>row.chain),content);
      if (!inspect(expected.archiveGraph.index)) {
        plan.uncompressedBytes+=costs.uncompressedBytes;
        plan.installArchiveBytes+=costs.installArchiveBytes;
        plan.loadWorkspaceBytes+=costs.loadWorkspaceBytes;
      }
    }
    capacity(repository,envFile,productionErpTarget,plan,{},true,budget);
    assert.deepEqual(runningSnapshotChains(),chains);
    current();
  };
  assert.ok(budget);
  await reserve(requested,layers);
  if (!present(directory)) fs.mkdirSync(directory,{mode:0o700});
  privateDirectory(directory);
  installPrivate(manifest,raw,pin);
  console.log('QUALIFIED_ARCHIVES '+JSON.stringify(requested));
  await receiveArchives(directory,value,requested,stream);
  const observed = await measureNativeBundle(directory,pin);
  assert.deepEqual(observed,layers);
  await reserve([],observed);
  for (const role of roles) {
    const expected = value.images[role];
    const id = expected.archiveGraph.index;
    const tag = 'sabalanerp-'+role+':qualified-'+value.browserId;
    const prior = inspect(tag);
    assert.ok(!prior || prior.Id===id,'ERP_PREVIEW_IMAGE_TAG_ALREADY_OWNED');
    if (!inspect(id)) {
      await verifyArchiveBytes(archiveFile(directory,role),expected.archiveGraph);
      command('docker',['image','load','--input',archiveFile(directory,role)],{stdio:['ignore',2,'inherit']});
    }
    validateInstalledApplicationGraph({...expected,image:id},inspect(id),'containerd');
  }
  current();
  syncDirectory(directory);
  return {directory,commit:value.commit,pin,releaseAdmission:false};
}

export function nativeArtifactCommand(host,commit,action,args) {
  assert.match(host,/^[a-zA-Z0-9_][a-zA-Z0-9_.@-]*$/);
  assert.match(commit,/^[0-9a-f]{40}$/);
  assert.ok(['native-preflight','native-stage'].includes(action));
  for (const arg of args) assert.match(arg,/^[A-Za-z0-9_./:@-]+$/);
  const operator='/var/lib/sabalan-blue-green/operator-'+commit;
  const script='set -eu; umask 077; cd '+operator+'; exec 9</opt/sabalanerp/.deploy-state/deployment.lock; '+
    'flock -xn 9; exec node deploy/scripts/qualified-erp-artifacts.mjs '+[action,commit,...args].join(' ');
  return ['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=15',
    '-o','ServerAliveInterval=15','-o','ServerAliveCountMax=3',host,script];
}

function budgetFromFile(file) {
  const budget=JSON.parse(fs.readFileSync(file,'utf8'));
  assert.ok(Number.isSafeInteger(budget.buildBytes) && budget.buildBytes>0);
  assert.ok(Number.isSafeInteger(budget.readbacks) && budget.readbacks>0);
  assert.ok(Number.isSafeInteger(budget.retainedReadBytes) && budget.retainedReadBytes>=0);
  return budget;
}
function encodeBudget(value) { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
function decodeBudget(encoded) { return JSON.parse(Buffer.from(encoded,'base64url')); }

// The installed standalone pair is the only permitted source of immutable
// runtime dependencies. The normal builder still compiles both new applications.
function dependencyInputs(base,commit,postgresId) {
  assert.equal(base.recoveryPostgres,postgresId);
  command('git',['merge-base','--is-ancestor',base.commit,commit]);
  // dependency_prefix ends before backend package.json, node_modules (including
  // the generated client), schema and migration copies. This permits
  // dependency reuse only. It never grants migration or release admission.
  const prismaTree = rev => command('git',['rev-parse',rev+':backend/prisma']).trim();
  const prior = prismaTree(base.commit), next = prismaTree(commit);
  const grouped = base.commit==='c7cc8358d2a742f1d1623508d14060eabdbc0585' &&
    next==='2a0a822364fcae0ab438dd0ee9561e989501cd55';
  if (grouped) {
    // Only these two reviewed source trees differ. Both packages are built
    // again and copied after dependency_prefix in both application images.
    assert.equal(prior,'90e3f7c69d4cd7884ee15c9df0dbb974f18a803d');
    assert.equal(command('git',['rev-parse',base.commit+':packages']).trim(),'55c2b93b529f4d189f291701164bdb0375473cbd');
    assert.equal(command('git',['rev-parse',commit+':packages']).trim(),'e898c0ee5cf51f61cf290aebde7c3bb5693b2ac1');
  } else if (prior !== next) {
    if (base.commit === 'c7cc8358d2a742f1d1623508d14060eabdbc0585') {
      // Paper 558 to the reviewed measurement + SMS 560 tree. Both images
      // still build from the candidate and the backend regenerates Prisma.
      assert.equal(prior,'90e3f7c69d4cd7884ee15c9df0dbb974f18a803d');
      assert.equal(next,'4ca337c46dddc7cf2ea9dc96a346ae812563148f');
    } else {
      assert.equal(base.commit,'7178a06c8110b85ffebbff21f2bc7f311a344405');
      assert.equal(prior,'b174eed535abc79ca59501ee833689285bbf1812');
      assert.equal(next,'58e9334f77d6f18b3f9d6825ccc586ea954cb72f');
    }
  }
  command('git',['diff','--exit-code','--no-ext-diff',base.commit,commit,'--',...(grouped ? [] : ['packages']),
    'backend/Dockerfile','frontend/Dockerfile','backend/package*.json','frontend/package*.json',
    'backend/scripts/build-recovery-postgres-root.sh','backend/scripts/recovery-postgres-sandbox.c']);
  return Object.fromEntries(roles.map(role=>[role,base.images[role].archiveGraph.index]));
}

async function nativeBuildPreflight(commit,postgresId,postgresRef,encoded) {
  const repository='/opt/sabalanerp';
  const envFile=repository+'/deploy/.env.prod';
  const budget=decodeBudget(encoded);
  assert.match(commit,/^[0-9a-f]{40}$/);
  assert.equal(root,'/var/lib/sabalan-blue-green/operator-'+commit);
  assert.equal(process.cwd(),root);
  assert.equal(process.getuid(),0);
  assertLock(repository);
  assert.deepEqual(verifyProtectedErpTarget(repository,envFile),productionErpTarget);
  for (const key of ['DOCKER_HOST','DOCKER_CONTEXT','DOCKER_CONFIG','SABALAN_STORAGE_MANAGE']) assert.ok(!process.env[key]);
  const identity=checkout(root);
  assert.equal(identity.head,commit);
  requireHostReceipt(activeSessionFile(repository,envFile), budget.registryReceipt);
  assert.match(postgresId,image);
  assert.match(postgresRef,postgresReference);
  assert.equal(inspect(postgresRef)?.Id,postgresId);
  const [retired]=JSON.parse(command('docker',['inspect','--type=container','sabalanerp-postgres-1']));
  assert.equal(retired.State.Status,'exited');
  assert.equal(retired.Image,postgresId);
  assert.equal(retired.Config.Labels['com.docker.compose.project'],'sabalanerp');
  assert.equal(retired.Config.Labels['com.docker.compose.service'],'postgres');
  let dependencies;
  if (budget.baseManifest) {
    assert.match(budget.baseManifest,digest);
    const file=path.join(repository,'.deploy-state','qualified-erp-'+budget.baseManifest,'release.json');
    const base=manifestFrom(readPinnedContent(file,budget.baseManifest,{privatePlan:true,maximum:65536}),budget.baseManifest);
    dependencies=dependencyInputs(base,commit,postgresId);
    for (const role of roles) {
      const [row]=JSON.parse(command('docker',['inspect','--type=container','sabalanerp-'+role+'-1']));
      assert.ok(row.State.Running && row.State.Health.Status==='healthy' && row.Image===dependencies[role]
        && row.Config.Labels['com.docker.compose.service']===role
        && row.Config.Labels['com.docker.compose.project']==='sabalanerp');
    }
  }
  assert.ok(Number.isSafeInteger(budget.buildBytes) && budget.buildBytes>0);
  const receipts=command('sh',[path.join(here,'storage-preflight.sh'),envFile,repository,root,
    String(budget.buildBytes),'0','docker-compose.prod.yml'],{cwd:repository,stdio:lockStdio,
    env:{...process.env,DEPLOYMENT_APPLICATION_TOPOLOGY:'erp-only',DEPLOYMENT_STORAGE_STAGE:'native-build'}});
  verifyNativeBudget(receipts,budget);
  assertLock(repository);
  requireHostReceipt(activeSessionFile(repository,envFile), budget.registryReceipt);
  const operationIdentity = operations(root, budget.registryReceipt);
  console.log(JSON.stringify({commit,tree:identity.tree,dependencies,registryReceipt:budget.registryReceipt,
    operations:sha(JSON.stringify(operationIdentity)),
    sourceHash:await performanceSourceHash()}));
}

function verifyNativeBudget(receipts,nativeBudget) {
  const {readbacks, retainedReadBytes, quota, history} = nativeBudget;
  assert.ok(Number.isSafeInteger(readbacks) && readbacks > 0 &&
    Number.isSafeInteger(retainedReadBytes) && retainedReadBytes >= 0);
  const args = ['-IB',path.join(here,'erp_release_budget.py'),'--readbacks',String(readbacks),
    '--retained-read-bytes',String(retainedReadBytes)];
  if (quota || history) args.push('--quota',quota,'--history',history);
  const decision = JSON.parse(command('python3',args,{input:receipts,stdio:['pipe','pipe','inherit']}));
  assert.equal(decision.decision,'within-plan');
  console.error(JSON.stringify(decision));
}
