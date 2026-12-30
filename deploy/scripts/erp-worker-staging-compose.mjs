import { posix as path } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { registrySource, registryTarget } from './biometric-registry-binding.mjs';

const setting = 'BIOMETRIC_WORKSTATION_REGISTRY_DIR';
const network = 'sabalanerp_app_network';
const command = ['sh', 'scripts/with-backend-control-ownership.sh', 'sh', 'scripts/start-backend.sh'];
const failure = () => new Error('ERP_WORKER_STAGING_COMPOSE_UNPROVEN');
function check(ok) {
  if (!ok) throw failure();
}
function keysOnly(value, allowed) {
  check(value && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).every(key => allowed.includes(key)));
}

function environmentOf(config, service) {
  const env = Object.create(null);
  for (const line of config.Env) {
    const split = line.indexOf('=');
    const key = line.slice(0, split);
    check(split > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && !line.includes('\0') &&
      !Object.hasOwn(env, key) && !/^(?:DEPLOYMENT_SMS_|ERP_API_)/.test(key) &&
      !['SABALAN_DIRECT_TARGET', 'DEPLOYMENT_ACCOUNTING_GRANT_SHA256', 'DEPLOYMENT_LEASE_TOKEN'].includes(key));
    env[key] = line.slice(split + 1);
  }
  check(!Object.hasOwn(service.environment, setting) && env[setting] === registryTarget &&
    env.DEPLOYMENT_BACKEND_IMAGE === service.image && env.APP_COMMIT === config.Labels['io.sabalan.performance.source-commit'] &&
    /^[a-f0-9]{40}$/.test(env.APP_COMMIT) && env.PERFORMANCE_RELEASE_COMMIT === env.APP_COMMIT &&
    env.SABALAN_DATABASE_TRANSPORT === 'native-postgres-v1' &&
    (env.BACKEND_RUNTIME_ROLE ?? 'standalone') === 'standalone');
  for (const [key, value] of Object.entries(service.environment)) {
    check(typeof value === 'string' && Object.hasOwn(env, key) && env[key] === value);
  }
  // Keep the entire effective environment, including defaults inherited from the image.
  return env;
}

function storageOf(service, staged) {
  const volumes = {};
  const expected = new Map([
    ['/app/uploads', 'backend_uploads'], ['/app/storage/recovery', 'backend_recovery'],
    ['/app/recovery-coordination', 'recovery_coordination'],
    ...['contracts', 'hr-hiring', 'accounting-contracts', 'dispatch-documents', 'support-tickets', 'performance-exports']
      .map(folder => ['/app/storage/' + folder, 'backend_storage_' + folder.replaceAll('-', '_')]),
  ]);
  const socket = '/run/sabalan-postgres';
  const binds = new Set([socket, '/run/sabalan-runtime', '/run/deployment-secrets/system-recovery-owner-public.pem',
    '/run/deployment-secrets/partner-release-trust-public.der']);
  const rows = new Map(staged.mounts.map(tuple => {
    check(Array.isArray(tuple) && tuple.length === 7);
    return [tuple[3], tuple];
  }));
  check(rows.size === staged.mounts.length && rows.size === expected.size + binds.size);
  const mounts = service.volumes.map(item => {
    const { type, source, target } = item;
    const [kind, name, actual, , rw, mode, propagation] = rows.get(target);
    check(rows.delete(target) && type === kind && typeof mode === 'string');
    if (type === 'volume') {
      keysOnly(item, ['type', 'source', 'target', 'read_only', 'volume']);
      check(expected.get(target) === source && expected.delete(target) && name === 'sabalanerp_' + source &&
        actual === '/var/lib/docker/volumes/' + name + '/_data' && rw === true && ['', 'rw'].includes(mode) &&
        propagation === '' && (item.read_only ?? false) === false && same(item.volume ?? {}, {}));
      volumes[source] = { external: true, name };
      return { type, source, target, read_only: false };
    }
    keysOnly(item, ['type', 'source', 'target', 'read_only', 'bind']);
    keysOnly(item.bind ?? {}, ['create_host_path', 'propagation']);
    check(type === 'bind' && binds.delete(target) && name === null && actual === source &&
      path.isAbsolute(source) && path.resolve(source) === source && source !== '/' &&
      source !== registrySource && !registrySource.startsWith(source + '/') && !source.startsWith(registrySource + '/') &&
      item.read_only === true && rw === false && ['', 'ro', 'ro,rprivate', 'rprivate,ro'].includes(mode) &&
      propagation === 'rprivate' && (item.bind?.propagation ?? 'rprivate') === 'rprivate' &&
      (target !== socket || (source === socket && !(item.bind?.create_host_path))));
    return { type, source, target, read_only: true, bind: { ...item.bind, create_host_path: false } };
  });
  check(!rows.size && !expected.size && !binds.size && same(staged.registry, {
    type: 'bind', source: registrySource, target: registryTarget, read_only: true,
    bind: { create_host_path: false, propagation: 'rprivate' },
  }));
  mounts.push(staged.registry);
  return { volumes, mounts };
}

// Only inside the original owner's withWorkerRestoration callback. Input is
// the archived render, never a candidate service or a public Compose overlay.
// The private JSON buffer is borrowed for one Compose interpolation pass.
export async function withWorkerStagingCompose(canonicalService, staged, consume) {
  try {
    const { image, config, hostConfig: host } = staged;
    check(image === config.Image && config.Labels['com.docker.compose.image'] === image &&
      config.Labels['com.docker.compose.service'] === 'backend' &&
      config.Labels['com.docker.compose.project'] === 'sabalanerp' &&
      same(host.RestartPolicy, { Name: 'no', MaximumRetryCount: 0 }));
    await renderStaging(canonicalService, staged, consume);
  } catch {
    throw failure();
  }
}

// Compare only. The new image owns its command, labels and default environment.
// The archived definition supplies the mount and isolation constraints. Never
// project the previous image's effective environment onto the candidate.
export async function compareCandidateStaging(service, image, original, registry, verify) {
  try {
    const { config: prior, hostConfig, mounts } = original;
    check(image.Id === service.image && image.Id !== prior.Image &&
      ['no', 'unless-stopped'].includes(hostConfig.RestartPolicy.Name) &&
      hostConfig.RestartPolicy.MaximumRetryCount === 0 &&
      same(service.healthcheck.test, prior.Healthcheck.Test) &&
      !Object.keys(image.Config.Labels).some(key => key.startsWith('com.docker.compose.')) &&
      !Object.hasOwn(service.environment, setting));
    const env = new Map();
    for (const line of image.Config.Env) {
      const i = line.indexOf('=');
      const key = line.slice(0, i);
      check(i > 0 && key !== setting && !env.has(key));
      env.set(key, line.slice(i + 1));
    }
    for (const [key, value] of Object.entries(service.environment)) {
      check(typeof value === 'string');
      env.set(key, value);
    }
    env.set(setting, registryTarget);
    const lines = [...env].map(([key, value]) => key + '=' + value);
    const config = { ...image.Config, Env: lines, StopTimeout: prior.StopTimeout, Healthcheck: prior.Healthcheck };
    await renderStaging(service, { image: image.Id, config, hostConfig, mounts, registry }, bytes => {
      const hash = verify(bytes, 'backend', image.Id, lines);
      check(typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash));
    });
  } catch {
    throw failure();
  }
}

async function renderStaging(service, staged, consume) {
  let bytes;
  try {
    const { image, config, hostConfig: host } = staged;
    keysOnly(service, ['build', 'depends_on', 'image', 'restart', 'stop_grace_period', 'environment',
      'volumes', 'networks', 'healthcheck', 'group_add', 'command', 'entrypoint']);
    check(typeof consume === 'function' && /^sha256:[0-9a-f]{64}$/.test(image) &&
      image === service.image &&
      !Object.hasOwn(config.Labels, 'io.sabalan.browser.build-id') &&
      same(config.Cmd, command) && (service.command == null || same(service.command, command)) &&
      (config.Entrypoint === null || same(config.Entrypoint, ['docker-entrypoint.sh'])) &&
      (service.entrypoint == null || same(service.entrypoint, config.Entrypoint)) &&
      service.restart === 'unless-stopped' &&
      config.StopTimeout === 300 && ['5m', '5m0s', '300s'].includes(service.stop_grace_period) &&
      host.NetworkMode === network && (same(service.networks, { app_network: null }) ||
        same(service.networks, { app_network: {} })) && host.PublishAllPorts === false &&
      (host.PortBindings === null || same(host.PortBindings, {})) && host.Privileged === false &&
      host.AutoRemove === false && !host.PidMode && !host.Init &&
      Array.isArray(service.group_add) && service.group_add.length === 1 &&
      typeof service.group_add[0] === 'string' && /^[1-9][0-9]*$/.test(service.group_add[0]) &&
      same(service.group_add, host.GroupAdd));
    const { volumes, mounts } = storageOf(service, staged);
    const health = service.healthcheck;
    keysOnly(health, ['test', 'interval', 'timeout', 'retries']);
    check(Array.isArray(health.test) && health.test[0] === 'CMD-SHELL' &&
      same(health.test, config.Healthcheck.Test) && health.interval === '15s' &&
      config.Healthcheck.Interval === 15_000_000_000 && health.timeout === '8s' &&
      config.Healthcheck.Timeout === 8_000_000_000 && health.retries === 8 && config.Healthcheck.Retries === 8);
    const backend = {
      image, pull_policy: 'never', restart: 'no', stop_grace_period: service.stop_grace_period,
      command: config.Cmd, ...(config.Entrypoint === null ? {} : { entrypoint: config.Entrypoint }),
      healthcheck: service.healthcheck, group_add: service.group_add, networks: service.networks,
      environment: environmentOf(config, service), volumes: mounts,
    };
    const document = { name: 'sabalanerp', services: { backend }, volumes,
      networks: { app_network: { external: true, name: network } } };
    bytes = Buffer.from(JSON.stringify(document, (_, value) =>
      typeof value === 'string' ? value.replaceAll('$', () => '$$') : value));
    await consume(bytes);
  } catch {
    throw failure();
  } finally {
    bytes?.fill(0);
  }
}
