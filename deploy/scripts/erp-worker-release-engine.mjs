import { isDeepStrictEqual as same } from 'node:util';
import { registrySource, registryTarget } from './biometric-registry-binding.mjs';
import { legacyEngineStorage } from './biometric-legacy-engine-storage.mjs';
import { withReleaseWorkerStaging } from './erp-worker-release-staging.mjs';

const network = 'sabalanerp_app_network';
const name = 'sabalanerp-backend-1';
const prefix = 'com.docker.compose.';
const failure = () => new Error('ERP_RELEASE_WORKER_ENGINE_UNPROVEN');
function check(ok) { if (!ok) throw failure(); }

// Values in the staging document have exactly one Compose escape pass.
function literal(value) {
  check(typeof value === 'string' && !value.includes('\0'));
  const raw = value.replaceAll('$$', () => '$');
  check(raw.replaceAll('$', () => '$$') === value);
  return raw;
}

// Use the owner's already verified, never-started enrolled Worker and
// current volume/version observations. No discovery, transport or create.
export async function withReleaseWorkerEngine(options, consume) {
  let storage, original;
  try {
    const { previous, volumes, composeVersion, verifyRollbackInput, image } = options;
    check(typeof consume === 'function');
    await withReleaseWorkerStaging({
      ...options,
      async verifyRollbackInput(input, service, id, lines, rows) {
        const hash = await verifyRollbackInput(input, service, id, lines, rows);
        const old = options.member.inventory.carriers.filter(item => item.service === 'backend');
        check(!storage && service === 'backend' && old.length === 1 && old[0].image === id &&
          previous.Image === id && previous.Config.Image === id && previous.Config.Labels[prefix + 'image'] === id &&
          typeof previous.Id === 'string' && /^[a-f0-9]{64}$/.test(previous.Id) && previous.Id !== old[0].id && previous.Name === '/' + name &&
          previous.State.Status === 'created' && previous.State.Running === false && previous.State.Pid === 0 &&
          previous.State.FinishedAt === previous.State.StartedAt && previous.HostConfig.RestartPolicy.Name === 'no' &&
          previous.State.StartedAt === '0001-01-01T00:00:00Z' && previous.RestartCount === 0 &&
          previous.Config.Labels[prefix + 'service'] === service &&
          previous.Config.Labels[prefix + 'project'] === 'sabalanerp' &&
          previous.Config.Labels[prefix + 'version'] === composeVersion &&
          typeof composeVersion === 'string' && /^[0-9][0-9A-Za-z.+_-]*$/.test(composeVersion));
        const graph = JSON.parse(input.toString('utf8'));
        const mounts = rows.map(m => [m.Type, m.Name, m.Source, m.Destination, m.RW, m.Mode, m.Propagation]);
        storage = legacyEngineStorage(graph, service, old[0], { mounts, volumes });
        original = { volumes: graph.volumes, mounts: graph.services.backend.volumes };
        return hash;
      },
    }, async (input, { service, image: id, configHash }, archive) => {
      const graph = JSON.parse(input.toString('utf8'));
      const spec = graph.services.backend;
      check(service === 'backend' && graph.name === 'sabalanerp' && same(Object.keys(graph.services), [service]) &&
        id === image.Id && spec.image === id && spec.restart === 'no' && spec.pull_policy === 'never' &&
        same(graph.networks, { app_network: { external: true, name: network } }) &&
        same(graph.volumes, original.volumes) && same(spec.volumes.at(-1), {
          type: 'bind', source: registrySource, target: registryTarget, read_only: true,
          bind: { create_host_path: false, propagation: 'rprivate' },
        }) && spec.volumes.length === original.mounts.length + 1 &&
        same(spec.command, image.Config.Cmd) && same(spec.entrypoint ?? null, image.Config.Entrypoint) &&
        Object.keys(image.Config.Volumes ?? {}).every(target => spec.volumes.some(m => m.target === target)));
      const remaining = new Map(original.mounts.map(m => [m.target, m]));
      for (const mount of spec.volumes.slice(0, -1)) {
        const prior = remaining.get(mount.target);
        check(remaining.delete(mount.target) && same(mount, prior));
      }
      check(!remaining.size && spec.environment.BIOMETRIC_WORKSTATION_REGISTRY_DIR === registryTarget);
      const Env = Object.entries(spec.environment).map(([key, value]) => key + '=' + literal(value));
      const Labels = Object.fromEntries(Object.entries({
        project: graph.name, service, image: id, 'container-number': '1', oneoff: 'False', version: composeVersion,
        'config-hash': configHash, 'project.config_files': '-', 'project.environment_file': '/dev/null',
        'project.working_dir': '/opt/sabalanerp', depends_on: '',
      }).map(([key, value]) => [prefix + key, value]));
      const { Binds, Mounts } = storage;
      Mounts.push({ Type: 'bind', Source: registrySource, Target: registryTarget, ReadOnly: true,
        BindOptions: { CreateMountpoint: false, Propagation: 'rprivate' } });
      const health = spec.healthcheck;
      check(health.interval === '15s' && health.timeout === '8s' && health.retries === 8 &&
        health.test.length === 2 && health.test[0] === 'CMD-SHELL');
      const body = Buffer.from(JSON.stringify({
        Image: id, Env, Labels, Cmd: spec.command, Entrypoint: spec.entrypoint,
        Healthcheck: { Test: health.test.map(literal), Interval: 15_000_000_000, Timeout: 8_000_000_000, Retries: 8 },
        StopTimeout: 300,
        HostConfig: { Binds, Mounts, GroupAdd: spec.group_add, NetworkMode: network,
          RestartPolicy: { Name: 'no', MaximumRetryCount: 0 }, Privileged: false, AutoRemove: false, PublishAllPorts: false },
        NetworkingConfig: { EndpointsConfig: { [network]: { Aliases: [name, service] } } },
      }));
      try {
        check(await consume(body, Object.freeze({ name, service, image: id, configHash }), archive) === undefined);
      } finally {
        body.fill(0);
      }
    });
  } catch {
    throw failure();
  }
}
