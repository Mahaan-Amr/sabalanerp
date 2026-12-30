import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same, types } from 'node:util';
import { registrySource, registryTarget } from './biometric-registry-binding.mjs';
import { legacyEngineStorage } from './biometric-legacy-engine-storage.mjs';
import { apiRenderPin } from './erp-retained-api-recovery.mjs';

const network = 'sabalanerp_app_network';
const setting = 'BIOMETRIC_WORKSTATION_REGISTRY_DIR';
const prefix = 'com.docker.compose.';
const build = 'io.sabalan.browser.build-id';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const escape = value => value.replaceAll('$', () => '$$');
const failure = () => new Error('ERP_INSTALLATION_ENGINE_INPUT_UNPROVEN');
function check(ok) { if (!ok) throw failure(); }

function request(old, definition, input, comparison, pin, observation) {
  const { service, image, id } = old;
  const worker = service === 'backend';
  const { previous, bytes, configHash } = input;
  const { Config: config, State: state, HostConfig: host } = previous;
  const { image: inspected, volumes } = observation;
  const labels = comparison.labels;
  const name = 'sabalanerp-' + service + '-1';
  check(previous.Name === '/' + name && definition.name === previous.Name &&
    previous.Id === id && comparison.id === id && definition.prior.id === id &&
    previous.Image === image && config.Image === image && definition.prior.image === image &&
    inspected.Id === image && /^sha256:[a-f0-9]{64}$/.test(image) &&
    state.Status === 'exited' && state.ExitCode === 0 && state.Pid === 0 && state.Error === '' &&
    [state.Running, state.Restarting, state.Dead, state.Paused, state.OOMKilled].every(v => v === false) &&
    sha(JSON.stringify([state.StartedAt, previous.RestartCount])) === old.lifetimeSha256 &&
    host.NetworkMode === network && definition.network === network &&
    !host.Privileged && !host.AutoRemove && !host.PublishAllPorts && !host.PidMode && !host.Init &&
    !Object.keys(host.PortBindings ?? {}).length && Buffer.isBuffer(bytes) &&
    sha(bytes) === input.rawSha256 && apiRenderPin(bytes, service) === pin);
  check(labels[prefix + 'project'] === 'sabalanerp' && labels[prefix + 'service'] === service &&
    labels[prefix + 'container-number'] === '1' && labels[prefix + 'oneoff'] === 'False' &&
    labels[prefix + 'image'] === image && labels[prefix + 'version'] === config.Labels[prefix + 'version'] &&
    labels[prefix + 'config-hash'] === configHash && /^[a-f0-9]{64}$/.test(configHash) &&
    Object.keys(labels).every(key => key.startsWith(prefix)) &&
    !Object.keys(inspected.Config.Labels).some(key => key.startsWith(prefix)));
  const graph = JSON.parse(bytes.toString('utf8'));
  const spec = graph.services[service];
  const registry = { type: 'bind', source: registrySource, target: registryTarget, read_only: true,
    bind: { create_host_path: false, propagation: 'rprivate' } };
  check(same(definition.staged, { image, restart: 'no', status: 'created', registry }) &&
    same(graph.networks, { app_network: { external: true, name: network } }) &&
    (worker ? same(spec.networks, { app_network: null }) || same(spec.networks, { app_network: {} })
      : same(spec.networks, ['app_network'])) &&
    same(spec.group_add, host.GroupAdd ?? []) && config.StopTimeout === 300 &&
    ['5m', '5m0s', '300s'].includes(spec.stop_grace_period) &&
    same(config.Cmd, definition.cmd) && same(config.Entrypoint, definition.entrypoint) &&
    same(config.Entrypoint, inspected.Config.Entrypoint) &&
    Object.keys(inspected.Config.Volumes ?? {}).every(target => spec.volumes.some(m => m.target === target)) &&
    same(spec.volumes.pop(), registry) && spec.environment[setting] === registryTarget);
  const extra = worker ? {} : { [build]: definition.buildId };
  check(worker ? spec.labels === undefined && same(spec.command, config.Cmd) &&
    same(spec.entrypoint ?? null, config.Entrypoint) && !Object.hasOwn(inspected.Config.Labels, build)
    : same(spec.labels, extra) && spec.command === undefined && spec.entrypoint === undefined &&
      same(config.Cmd, inspected.Config.Cmd));
  check(same(Object.fromEntries(Object.entries(config.Labels).filter(([k]) => !k.startsWith(prefix))),
    { ...inspected.Config.Labels, ...extra }));
  const h = config.Healthcheck;
  const health = { test: h.Test.map(escape), interval: worker ? '15s' : '3s',
    timeout: worker ? '8s' : '3s', retries: worker ? 8 : 10 };
  check(h.Interval === (worker ? 15 : 3) * 1e9 && h.Timeout === (worker ? 8 : 3) * 1e9 &&
    h.Retries === health.retries && Object.keys(h).every(k =>
      ['Test', 'Interval', 'Timeout', 'Retries', 'StartPeriod', 'StartInterval'].includes(k)));
  for (const [field, key] of [['StartPeriod', 'start_period'], ['StartInterval', 'start_interval']]) {
    if (!Object.hasOwn(h, field)) continue;
    check(Number.isSafeInteger(h[field]) && h[field] >= 0);
    if (!h[field]) continue;
    check(!worker);
    health[key] = h[field] + 'ns';
  }
  check(same(spec.healthcheck, health));
  // Remove only the two enrollment additions from this private parse.
  // The original staged bytes and the stopped inspect stay untouched.
  delete spec.environment[setting];
  const keys = new Set();
  for (const line of config.Env) {
    const split = line.indexOf('=');
    const key = line.slice(0, split);
    check(split > 0 && !keys.has(key) && key !== setting && !line.includes('\0') &&
      Object.hasOwn(spec.environment, key) && spec.environment[key] === escape(line.slice(split + 1)));
    keys.add(key);
  }
  check(keys.size === Object.keys(spec.environment).length &&
    inspected.Config.Env.every(line => line.includes('=') && keys.has(line.split('=', 1)[0])));
  const mounts = previous.Mounts.map(m =>
    [m.Type, m.Name ?? null, m.Source, m.Destination, m.RW, m.Mode, m.Propagation ?? null]);
  const { Binds, Mounts } = legacyEngineStorage(graph, service, old, { mounts, volumes });
  Mounts.push({ Type: 'bind', Source: registrySource, Target: registryTarget, ReadOnly: true,
    BindOptions: { CreateMountpoint: false, Propagation: 'rprivate' } });
  return Buffer.from(JSON.stringify({
    Image: image, Env: [...config.Env, setting + '=' + registryTarget], Labels: { ...labels, ...extra },
    ...(worker ? { Cmd: spec.command, Entrypoint: spec.entrypoint } : {}),
    Healthcheck: h, StopTimeout: 300,
    HostConfig: { Binds, Mounts, GroupAdd: spec.group_add, NetworkMode: network,
      RestartPolicy: { Name: 'no', MaximumRetryCount: 0 }, Privileged: false, AutoRemove: false, PublishAllPorts: false },
    NetworkingConfig: { EndpointsConfig: { [network]: { Aliases: [name, service] } } },
  }));
}

// Synchronous borrow inside createInstallationReaders after its final census.
// The owner pins image and per-service volume observations across this call.
// No name reservation, replacement, submission or recovery decision.
export function withInstallationEngineRequests({ plan, comparisons, inputs, apiPins, observations }, consume) {
  const buffers = [];
  try {
    check(typeof consume === 'function' && !types.isAsyncFunction(consume) &&
      !types.isGeneratorFunction(consume) && !types.isProxy(consume) &&
      [comparisons, inputs, observations].every(m => types.isMap(m) && m.size === 2) &&
      types.isMap(apiPins) && apiPins.size === 3 && plan.predecessors.length === 2 &&
      plan.definitions.length === 2 && plan.apiPlans.length === 1);
    const [worker, api] = plan.predecessors;
    check(worker.service === 'backend' && worker.image === plan.previousBackend &&
      worker.image === plan.enrolledWorker.image && worker.id !== api.id &&
      /^backend-api-[a-f0-9]{48}$/.test(api.service) && api.service === plan.apiPlans[0].service &&
      api.image === plan.apiPlans[0].image && plan.definitions.find(d => d.service === api.service).buildId ===
        plan.apiPlans[0].buildId && apiPins.has(api.service + ':false'));
    const requests = new Map();
    for (const old of plan.predecessors) {
      const key = old.service;
      const definition = plan.definitions.find(item => item.service === key);
      const body = request(old, definition, inputs.get(key), comparisons.get(key),
        apiPins.get(key + ':true'), observations.get(key));
      buffers.push(body);
      requests.set(key, body);
    }
    check(consume(requests) === undefined);
  } catch {
    throw failure();
  } finally {
    for (const buffer of buffers) buffer.fill(0);
  }
}
