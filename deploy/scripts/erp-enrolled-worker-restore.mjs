import { isDeepStrictEqual as same, types } from 'node:util';
import { registrySource, registryTarget } from './biometric-registry-binding.mjs';
import { legacyEngineStorage } from './biometric-legacy-engine-storage.mjs';
import { readPreviousWorkerIdentity } from './erp-worker-definition.mjs';

const service = 'backend';
const name = 'sabalanerp-backend-1';
const network = 'sabalanerp_app_network';
const setting = 'BIOMETRIC_WORKSTATION_REGISTRY_DIR';
const prefix = 'com.docker.compose.';
const escape = value => value.replaceAll('$', () => '$$');
const failure = () => new Error('ERP_ENROLLED_WORKER_RESTORE_UNPROVEN');
function check(ok) { if (!ok) throw failure(); }

// Inside the verified generation-one index read, after both renders have
// passed. The owner pins the original image, volumes and Compose version.
// staging is the owner's private copy from verifyStagingInput, never the
// legacy projection. Consume and erase it even when the comparison fails.
export function withEnrolledWorkerRestore({
  bytes, inventory, pin, previous, staging, configHash, image, volumes, composeVersion,
}, consume) {
  let body;
  const separate = Buffer.isBuffer(staging) && Buffer.isBuffer(bytes) &&
    (staging.buffer !== bytes.buffer || staging.byteOffset + staging.length <= bytes.byteOffset ||
      bytes.byteOffset + bytes.length <= staging.byteOffset);
  try {
    check(separate &&
      typeof consume === 'function' && !types.isProxy(consume) &&
      !types.isAsyncFunction(consume) && !types.isGeneratorFunction(consume));
    const prior = readPreviousWorkerIdentity(bytes, inventory, pin);
    check(same(previous, prior) && image.Id === prior.backendImage &&
      typeof configHash === 'string' && /^[a-f0-9]{64}$/.test(configHash) && configHash !== prior.configHash);
    const old = inventory.carriers.find(row => row.service === service);
    const { config, hostConfig, mounts } = JSON.parse(bytes.toString('utf8'));
    const graph = JSON.parse(staging.toString('utf8'));
    const spec = graph.services.backend;
    check(typeof composeVersion === 'string' && /^[0-9][0-9A-Za-z.+_-]*$/.test(composeVersion) &&
      composeVersion === config.Labels[prefix + 'version'] &&
      same(Object.fromEntries(Object.entries(config.Labels).filter(([key]) => !key.startsWith(prefix))),
        image.Config.Labels) && !Object.hasOwn(image.Config.Labels, 'io.sabalan.browser.build-id') &&
      same(config.Entrypoint, image.Config.Entrypoint) && same(spec.command, config.Cmd) &&
      same(spec.entrypoint ?? null, config.Entrypoint) && spec.labels === undefined &&
      same(spec.group_add, hostConfig.GroupAdd) && hostConfig.NetworkMode === network &&
      same(graph.networks, { app_network: { external: true, name: network } }) &&
      (same(spec.networks, { app_network: null }) || same(spec.networks, { app_network: {} })) &&
      config.StopTimeout === 300 && ['5m', '5m0s', '300s'].includes(spec.stop_grace_period));
    const h = config.Healthcheck;
    check(h.Interval === 15e9 && h.Timeout === 8e9 && h.Retries === 8 &&
      (h.StartPeriod ?? 0) === 0 && (h.StartInterval ?? 0) === 0 &&
      same(spec.healthcheck, { test: h.Test.map(escape), interval: '15s', timeout: '8s', retries: 8 }));
    const keys = new Set();
    for (const line of config.Env) {
      const split = line.indexOf('=');
      const key = line.slice(0, split);
      check(split > 0 && !line.includes('\0') && key !== setting && !keys.has(key) &&
        Object.hasOwn(spec.environment, key) && spec.environment[key] === escape(line.slice(split + 1)));
      keys.add(key);
    }
    check(image.Config.Env.every(line => line.includes('=') && keys.has(line.split('=', 1)[0])) &&
      Object.keys(spec.environment).length === keys.size + 1 && spec.environment[setting] === registryTarget &&
      Object.keys(image.Config.Volumes ?? {}).every(target => spec.volumes.some(m => m.target === target)));

    // Validate the archived storage tuples on the private parse only.
    delete spec.environment[setting];
    check(same(spec.volumes.pop(), { type: 'bind', source: registrySource, target: registryTarget,
      read_only: true, bind: { create_host_path: false, propagation: 'rprivate' } }));
    const { Binds, Mounts } = legacyEngineStorage(graph, service, old, { mounts, volumes });
    Mounts.push({ Type: 'bind', Source: registrySource, Target: registryTarget, ReadOnly: true,
      BindOptions: { CreateMountpoint: false, Propagation: 'rprivate' } });
    const Labels = Object.fromEntries(Object.entries({
      project: 'sabalanerp', service, image: image.Id, 'container-number': '1', oneoff: 'False',
      version: composeVersion, 'config-hash': configHash, 'project.config_files': '-',
      'project.environment_file': '/dev/null', 'project.working_dir': '/opt/sabalanerp', depends_on: '',
    }).map(([key, value]) => [prefix + key, value]));
    body = Buffer.from(JSON.stringify({
      Image: image.Id, Env: [...config.Env, setting + '=' + registryTarget], Labels,
      Cmd: config.Cmd, Entrypoint: config.Entrypoint, Healthcheck: h, StopTimeout: 300,
      HostConfig: { Binds, Mounts, GroupAdd: hostConfig.GroupAdd, NetworkMode: network,
        RestartPolicy: { Name: 'no', MaximumRetryCount: 0 }, Privileged: false, AutoRemove: false, PublishAllPorts: false },
      NetworkingConfig: { EndpointsConfig: { [network]: { Aliases: [name, service] } } },
    }));
    check(consume(body, Object.freeze({ name, service, image: image.Id, configHash })) === undefined);
  } catch {
    throw failure();
  } finally {
    body?.fill(0);
    if (separate) staging.fill(0);
  }
}
