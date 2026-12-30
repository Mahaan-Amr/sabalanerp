import { lstatSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual as same } from 'node:util';
import { readMaintenanceRecord } from '../../backend/scripts/maintenance-image-binding.mjs';
import { assertLock } from './maintenance-image-selection.mjs';
import { readPinnedContent } from './prebuilt-release-plan.mjs';
import { candidateWorkerComposeInputs, releaseWorkerComposeInputs } from './biometric-worker-candidate-input.mjs';

const root = '/opt/sabalanerp';
const envFile = root + '/deploy/.env.prod';
const base = 'docker-compose.prod.yml';
const scripts = fileURLToPath(new URL('.', import.meta.url));
const pending = ['PERFORMANCE_RELEASE_SCHEMA_HASH', 'PERFORMANCE_RELEASE_POLICY_HASH',
  'PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH', 'PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH'];
const failure = () => new Error('BIOMETRIC_WORKER_CANDIDATE_RENDER_UNPROVEN');
function check(value) {
  if (!value) throw failure();
}

function execute(bin, args, extra = {}, input) {
  return execFileSync(bin, args, {cwd: root, env: {PATH: '/usr/bin:/bin', ...extra},
    input, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'ignore'], timeout: 30000, maxBuffer: 16 * 1024 ** 2});
}

function overlays() {
  const paths = JSON.parse(execute('/usr/bin/python3', ['-IB', '-c',
    'import sys,json;sys.path.insert(0,sys.argv[1]);from native_postgres_transport import pinned_overlays;print(json.dumps(pinned_overlays()))',
    scripts]));
  check(same(paths, ['/etc/sabalan-runtime/docker-compose.native-postgres.yml',
    '/etc/sabalan-runtime/docker-compose.host-ingress.yml']));
  return paths;
}

// Only the native identity fields consumed by inspect_transport are needed.
// The graph (including the control service) travels over stdin, never argv.
function validateNative(bytes, pin) {
  const {unit, database, auth, peerRole, operator, socketDirectory, socketGid} = pin;
  const identity = JSON.stringify({unit, database, auth, peerRole, operator, socketDirectory, socketGid});
  const program = [
    'import sys,json',
    'sys.path.insert(0,sys.argv[1])',
    'from native_postgres_transport import inspect_transport,verify_fleet_graph',
    'graph=json.load(sys.stdin)',
    'inspect_transport(graph,json.loads(sys.argv[2]))',
    'verify_fleet_graph(graph["services"])',
  ].join('\n');
  check(execute('/usr/bin/python3', ['-IB', '-c', program, scripts, identity], {}, bytes).length === 0);
}

// Private comparison with the authenticated metadata of the decrypted
// recovery member while the original owner still holds the lease. This is
// the base service only, before registry projection or final database binding.
export async function withCandidateWorkerRender(context, worker, image, previous, consume) {
  return renderWorker(context, worker, image, previous, consume, false);
}

// The owner must retain the four exports of refresh_performance_database_identity
// (including refresh_runtime_hash) from this post-migration release. The
// infrastructure hash covers the protected overlay, not this base graph.
export async function withReleaseWorkerRender(context, worker, image, previous, consume) {
  return renderWorker(context, worker, image, previous, consume, true);
}

function releasePerformance({session, rows, reports, readPerformance}) {
  const active = name => JSON.parse(readPinnedContent(reports + '/' + name, undefined, {maximum: 1024 ** 2}));
  check(same(active('active-deployment-session.json'), session));
  const history = readPinnedContent(reports + '/active-deployment.jsonl', undefined, {maximum: 16 * 1024 ** 2});
  const journal = rows.map(row => JSON.stringify(row) + '\n').join('');
  check(history.equals(Buffer.from(journal)));
  const start = rows.findLast(row => row.event === 'phase-transition');
  const file = reports + '/performance-database-' + session.deploymentId + '.json';
  const stamp = () => {
    const st = lstatSync(file, {bigint:true});
    check((st.mode & 0o7777n) === 0o600n && st.mtimeNs >= BigInt(Date.parse(start.at)) * 1000000n);
    return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs];
  };
  const pin = stamp();
  const raw = readPinnedContent(file, undefined, {maximum: 1024});
  const {schemaHash, policyHash} = JSON.parse(raw);
  check(raw.equals(Buffer.from(JSON.stringify({schemaHash, policyHash}))));
  const exports = readPerformance();
  check(same(Object.keys(exports).sort(), [...pending].sort()));
  const measured = Object.fromEntries(pending.map(key => [key, exports[key]]));
  check(
    pending.every(key => typeof measured[key] === 'string' && /^[a-f0-9]{64}$/.test(measured[key])) &&
    measured.PERFORMANCE_RELEASE_SCHEMA_HASH === schemaHash &&
    measured.PERFORMANCE_RELEASE_POLICY_HASH === policyHash &&
    measured.PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH === measured.PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH &&
    same(stamp(), pin));
  return {pin, values: measured};
}

async function renderWorker(context, worker, image, previous, consume, release) {
  let bytes;
  try {
    const {session, reports, pin, settings, assertOwnership} = context;
    check(typeof consume === 'function' && reports === root + '/reports/deploy' &&
      /^deploy-[a-zA-Z0-9_-]{1,153}$/.test(session.deploymentId) &&
      previous.containerId === worker.predecessor.id && previous.backendImage === worker.predecessor.image &&
      previous.backendImage !== worker.image && typeof previous.environmentBindSha256 === 'string' &&
      /^[a-f0-9]{64}$/.test(previous.environmentBindSha256));
    const envPin = previous.environmentBindSha256;
    const record = reports + '/maintenance-images-' + session.deploymentId + '.json';
    const derive = release ? releaseWorkerComposeInputs : candidateWorkerComposeInputs;
    const inputs = () => derive(context, readMaintenanceRecord(record, session.maintenanceImages), worker, image, previous);
    check(await assertOwnership() === true);
    assertLock(root);
    settings.check();
    const overrides = inputs();
    const performance = release ? releasePerformance(context) : null;
    const commit = overrides.APP_COMMIT;
    const tree = session.maintenanceImages.content.applicationTree;
    const git = (...args) => execute('/usr/bin/git', ['--no-replace-objects', ...args],
      {GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0'});
    const source = git('show', commit + ':' + base);
    check(source.length > 0 && source.length <= 1024 ** 2);
    // The checkout still serves the predecessor. The candidate must be
    // rendered from its own tree on stdin, not from the live Compose file.
    check(/^[0-9a-f]{40}$/.test(previous.sourceCommit));
    const priorBase = git('show', previous.sourceCommit + ':' + base);
    const liveBase = readPinnedContent(root + '/' + base, undefined, {maximum: 1024 ** 2});
    check(liveBase.equals(priorBase) || liveBase.equals(source));
    const livePin = createHash('sha256').update(liveBase).digest('hex');
    const paths = overlays();
    const guard = async () => {
      check(await assertOwnership() === true);
      assertLock(root);
      settings.check();
      check(same(inputs(), overrides) && session.maintenanceImages.content.applicationTree === tree &&
        git('rev-parse', commit + '^{tree}').toString().trim() === tree && same(paths, overlays()));
      if (release) {
        const observed = JSON.parse(execute('/usr/bin/docker', ['--host=unix:///var/run/docker.sock',
          'image', 'inspect', overrides.DEPLOYMENT_BACKEND_IMAGE]));
        check(observed.length === 1 && observed[0].Id === image.Id && same(observed[0].Config, image.Config) &&
          same(releasePerformance(context), performance));
      }
      check(git('show', commit + ':' + base).equals(source));
      readPinnedContent(root + '/' + base, livePin, {maximum: 1024 ** 2});
      readPinnedContent(envFile, envPin, {maximum: 1024 ** 2}).fill(0);
    };
    await guard();
    // Override stale values in the private env file without inventing post-
    // migration identities. No command for create, pull, build or up exists.
    const env = {...overrides, ...(release ? performance.values : Object.fromEntries(pending.map(key => [key, ''])))};
    bytes = execute('/usr/bin/docker', ['--host=unix:///var/run/docker.sock', 'compose',
      '--env-file', envFile, '--project-directory', root, '-p', 'sabalanerp', '-f', '-',
      '-f', paths[0], '-f', paths[1], '--profile', 'deployment', 'config', '--format', 'json'], env, source);
    await guard();
    validateNative(bytes, pin);
    const {services} = JSON.parse(bytes.toString('utf8'));
    bytes.fill(0);
    const service = services.backend;
    const values = service.environment;
    check(service.image === worker.image && services.frontend.image === overrides.DEPLOYMENT_FRONTEND_IMAGE &&
      services.nginx.image === overrides.DEPLOYMENT_NGINX_IMAGE && !services.inquiry && !services.clamav &&
      (service.command == null || same(service.command, worker.command)) &&
      (service.entrypoint == null || same(service.entrypoint, image.Config.Entrypoint)) &&
      service.restart === 'unless-stopped' && !service.ports?.length && !service.privileged &&
      !Object.hasOwn(values, 'BIOMETRIC_WORKSTATION_REGISTRY_DIR'));
    for (const key of ['APP_COMMIT', 'DEPLOYMENT_RELEASE_ID', 'DEPLOYMENT_APPLICATION_TOPOLOGY',
      'DEPLOYMENT_BACKEND_IMAGE', 'DEPLOYMENT_FRONTEND_IMAGE', 'DEPLOYMENT_INQUIRY_IMAGE',
      'PERFORMANCE_RELEASE_COMMIT', 'PERFORMANCE_RELEASE_SOURCE_HASH', 'PERFORMANCE_RELEASE_BACKEND_IMAGE',
      'PERFORMANCE_RELEASE_FRONTEND_IMAGE', 'PERFORMANCE_RELEASE_INQUIRY_IMAGE', ...pending]) {
      check(values[key] === env[key]);
    }
    if (release) check(values.BIOMETRIC_WORKSTATIONS_JSON === settings.composeBase());
    for (const name of [...Object.keys(values), ...image.Config.Env.map(line => line.split('=', 1)[0])]) {
      check(!/^(ERP_API_|DEPLOYMENT_SMS_)/.test(name) &&
        !['DEPLOYMENT_LEASE_TOKEN', 'DEPLOYMENT_ACCOUNTING_GRANT_SHA256', 'SABALAN_DIRECT_TARGET',
          'BIOMETRIC_WORKSTATION_REGISTRY_DIR'].includes(name));
    }
    await guard();
    try { check(await consume(service) === undefined); }
    finally { await guard(); }
  } catch {
    throw failure();
  } finally {
    bytes?.fill(0);
  }
}
