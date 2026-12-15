import { dockerTestDatabases } from './local-test-databases.cjs';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, readlinkSync, statfsSync } from 'node:fs';
import { freemem, totalmem } from 'node:os';
import { join, posix } from 'node:path';
import { spawnSync } from 'node:child_process';
import { localCompose, assertStandardLocalStartup, startStandardLocal } from './standard-local-docker.mjs';

const project = 'sabalanerp-local';
const services = ['backend', 'frontend'];
const idPattern = /^sha256:[a-f0-9]{64}$/;
const inputsLabel = 'io.sabalanerp.local.inputs';
const watchMarker = 'watch-rebuild';

// Watch can rebuild many times after startup. Its inputs are no longer the
// ones measured by the launcher, even when the shell provides a fingerprint.
export function watchEnvironment(env) {
  return { ...env, SABALAN_LOCAL_INPUTS: watchMarker };
}

const localLabels = new Set([
  'com.docker.compose.project', 'com.docker.compose.service', 'com.docker.compose.version',
  'io.sabalanerp.local.build', inputsLabel,
  'io.sabalan.release.upload-policy', 'io.sabalan.release.application-topology',
  'io.sabalan.performance.source-commit', 'io.sabalan.performance.source-hash',
]);

function ownedService(image) {
  const labels = image.Config?.Labels ?? {};
  if (!idPattern.test(image.Id) ||
      labels['com.docker.compose.project'] !== project ||
      labels['io.sabalanerp.local.build'] !== project ||
      (labels[inputsLabel] !== watchMarker && !/^[a-f0-9]{64}$/.test(labels[inputsLabel])) ||
      Object.keys(labels).some(key => /hold|protect|retain|rollback|recovery/i.test(key)) ||
      labels['io.sabalan.browser.build-id'] ||
      ['source-hash', 'source-commit'].some(key =>
        ![undefined, 'unattested'].includes(labels['io.sabalan.performance.' + key]))) return;
  const service = labels['com.docker.compose.service'];
  if (services.includes(service)) return service;
}

function disposableService(image) {
  const service = ownedService(image);
  if (service && Number.isFinite(Date.parse(image.Created)) &&
      image.RepoTags?.length === 0 && image.RepoDigests?.length === 0 &&
      Object.keys(image.Config.Labels).every(key => localLabels.has(key))) return service;
}

export function obsoleteImages(inventory, references) {
  const keep = new Set(references);
  const fallback = new Set();
  const obsolete = [];
  for (const image of [...inventory].sort((a, b) => Date.parse(b.Created) - Date.parse(a.Created))) {
    const service = disposableService(image);
    if (!service || keep.has(image.Id)) continue;
    const family = image.Config.Labels[inputsLabel] === watchMarker ? service + '-watch' : service;
    if (fallback.has(family)) obsolete.push(image.Id);
    fallback.add(family);
  }
  return obsolete;
}

export function canReuse(inventory, hash) {
  if (!/^[a-f0-9]{64}$/.test(hash)) return false;
  return services.every(service => inventory.some(image =>
    ownedService(image) === service && image.Config.Labels[inputsLabel] === hash &&
    image.RepoTags?.includes(project + '-' + service + ':latest')));
}

// Only the repository's simple COPY syntax is supported. Unknown inputs force a build.
export function buildFingerprint(cwd, builds) {
  const hash = createHash('sha256').update(JSON.stringify(builds));
  const seen = new Set();
  function add(path) {
    if (seen.has(path)) return;
    seen.add(path);
    const file = join(cwd, path);
    const stat = lstatSync(file);
    hash.update(JSON.stringify([path, stat.mode, stat.size]));
    if (stat.isSymbolicLink()) hash.update(readlinkSync(file));
    else if (stat.isFile()) hash.update(readFileSync(file));
    else if (stat.isDirectory()) {
      for (const name of readdirSync(file).sort()) {
        if (!/^(node_modules|\.next(-.*)?|dist|build|\.env|\.env\.local|\.env\..*\.local|.*\.log)$/.test(name) &&
            path + '/' + name !== 'frontend/tsconfig.tsbuildinfo') add(path + '/' + name);
      }
    } else throw new Error('Unsupported file');
  }
  add('.dockerignore');
  for (const { dockerfile } of builds) {
    add(dockerfile);
    for (const line of readFileSync(join(cwd, dockerfile), 'utf8').split(/\r?\n/)) {
      if (!/^\s*(ADD|COPY)\s/i.test(line) || /^COPY --from=/.test(line)) continue;
      const fields = line.trim().split(/\s+/);
      if (fields[0] !== 'COPY' || fields.length < 3 || line.endsWith('\\')) throw new Error('Unsupported input');
      for (const source of fields.slice(1, -1)) {
        if (/^(package|tsconfig)\*\.json$/.test(posix.basename(source))) {
          const dir = posix.dirname(source);
          const prefix = posix.basename(source).split('*')[0];
          for (const name of readdirSync(join(cwd, dir)).sort()) {
            if (name.startsWith(prefix) && name.endsWith('.json')) add(dir + '/' + name);
          }
        } else if (/^[\w.][\w./-]*$/.test(source)) add(source);
        else throw new Error('Unsupported source');
      }
    }
  }
  return hash.digest('hex');
}

const gib = bytes => (bytes / (1024 ** 3)).toFixed(1) + ' GiB';

function printDisk(label, path) {
  try {
    const { bavail, blocks, bsize } = statfsSync(path);
    console.log(label + ' free: ' + gib(bavail * bsize) + ' / ' + gib(blocks * bsize));
  } catch {
    console.warn(label + ' free: unknown');
  }
}

function reportHost() {
  console.log('Host RAM free: ' + gib(freemem()) + ' / ' + gib(totalmem()));
  printDisk('Checkout disk', process.cwd());
  if (process.platform === 'win32' && process.env.APPDATA) {
    try {
      const file = join(process.env.APPDATA, 'Docker', 'settings-store.json');
      const { CustomWslDistroDir } = JSON.parse(readFileSync(file, 'utf8'));
      if (CustomWslDistroDir) printDisk('Docker Desktop WSL disk host volume', CustomWslDistroDir);
    } catch { /* Optional Docker Desktop settings. */ }
  }
}

function docker(...args) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8', timeout: 20_000, maxBuffer: 8 * 1024 * 1024,
  });
  // Compose config and image inspect may contain secrets.
  if (result.error || result.status !== 0) throw new Error('Docker ' + args[0] + ' failed.');
  return result.stdout.trim();
}

function checkTarget() {
  docker(...localCompose, 'ps');
  const endpoint = process.env.DOCKER_HOST ||
    docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}');
  if (!/^(unix|npipe):\/\//.test(endpoint) || (process.env.DOCKER_HOST && process.env.DOCKER_CONTEXT)) {
    throw new Error('Expected a local Docker socket.');
  }
}

function inspectImages() {
  const ids = docker('image', 'ls', '-aq', '--no-trunc', '--filter', 'label=io.sabalanerp.local.build=' + project);
  if (!ids) return [];
  const unique = [...new Set(ids.split(/\s+/))];
  if (!unique.every(id => idPattern.test(id))) throw new Error('Unknown image ID.');
  const images = [];
  while (unique.length) images.push(...JSON.parse(docker('image', 'inspect', ...unique.splice(0, 40))));
  return images;
}

function cleanupPlan() {
  const containers = docker('container', 'ls', '-aq', '--no-trunc').split(/\s+/).filter(Boolean);
  const references = [];
  while (containers.length) {
    const batch = containers.splice(0, 100);
    const refs = docker('container', 'inspect', '--format', '{{.Image}}', ...batch).split(/\s+/);
    if (refs.length !== batch.length || !refs.every(id => idPattern.test(id))) throw new Error('Incomplete references.');
    references.push(...refs);
  }
  return obsoleteImages(inspectImages(), references);
}

export function reportResources(databases) {
  reportHost();
  checkTarget();
  console.log('Docker RAM limit: ' + gib(Number(docker('info', '--format', '{{.MemTotal}}'))));
  console.log('Older unreferenced local builds eligible: ' + cleanupPlan().length);
  if (databases) {
    const sql = `WITH sizes AS (
      SELECT CASE
        WHEN d.datname = 'sabalanerp' THEN 'ERP'
        WHEN d.datname ~ '^qa_(old_restored_local|application_restored|application_native|full_recovery)_' THEN 'recovery / QA'
        WHEN d.datname ~ '^sabalanerp_((partner_browser|dispatchdocs|concurrency)_[a-f0-9]{16}|hr_e2e_[a-f0-9]{32})$' THEN 'test harness'
        ELSE 'other (includes system databases)' END AS category,
        pg_database_size(d.oid) AS bytes, s.numbackends AS sessions
      FROM pg_database d JOIN pg_stat_database s ON s.datid = d.oid
    ) SELECT category, count(*) AS databases, pg_size_pretty(sum(bytes)) AS size,
      sum(sessions) AS sessions FROM sizes GROUP BY category ORDER BY sum(bytes) DESC`;
    console.log(docker(...localCompose, 'exec', '-T', 'postgres', 'psql', '-X', '-U', 'postgres', '-d', 'postgres', '-c', sql));
  }
}

export function managedUpSteps(args, reuse, development) {
  const up = [reuse ? '--no-build' : '--build', ...args.filter(arg => arg !== '--build')];
  // Watch can leave deleted files (including migrations) in a writable layer.
  // Never run an old application container before replacing that layer.
  return development ? [
    ['--no-recreate', '--wait', 'postgres', 'redis'],
    [...up, '--no-deps', '--force-recreate', ...services],
  ] : [up];
}

export function startManagedLocal(compose, args, { development = false } = {}) {
  reportHost();
  checkTarget();
  assertStandardLocalStartup(compose);
  const config = JSON.parse(docker(...compose, 'config', '--format', 'json'));
  const builds = services.map(name => config.services[name].build);
  let hash = 'unknown';
  let reuse = false;
  try {
    hash = buildFingerprint(process.cwd(), builds);
    reuse = !args.includes('--build') && canReuse(inspectImages(), hash);
  } catch (error) {
    console.warn('Could not confirm matching local builds. Rebuilding.');
  }
  console.log(reuse ? 'Reusing matching local images.' : 'Building local images.');
  for (const upArgs of managedUpSteps(args, reuse, development)) {
    const status = startStandardLocal(compose, upArgs, {
      run: (command, argv, options) => spawnSync(command, argv, {
        ...options, env: { ...process.env, SABALAN_LOCAL_INPUTS: hash },
      }),
    });
    if (status !== 0) return status;
  }
  try {
    for (const name of dockerTestDatabases(process.cwd()).sweep()) {
      console.log('Removed interrupted local test database ' + name);
    }
  } catch (error) {
    console.warn('Local test database cleanup stopped: ' + error.message);
  }
  if (hash !== 'unknown') {
    try {
      checkTarget();
      for (const id of cleanupPlan()) {
        // Check for new tags and containers, then let Docker reject conflicts.
        const [current] = JSON.parse(docker('image', 'inspect', id));
        if (current.Id !== id || !disposableService(current) ||
            docker('container', 'ls', '-aq', '--filter', 'ancestor=' + id)) continue;
        docker('image', 'rm', '--no-prune', id);
        console.log('Removed previous local build ' + id);
      }
    } catch (error) {
      console.warn('Local image cleanup stopped: ' + error.message);
    }
  }
  return 0;
}
