import { createHash } from 'node:crypto';
import { posix as path } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { registrySource, registryTarget } from './biometric-registry-binding.mjs';
import { canonicalConfigurationSha256 } from './canonical-previous-release-configuration.mjs';
import { buildWorkerRecoveryDefinition } from './erp-worker-definition.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const failure = () => new Error('ERP_WORKER_RESTORATION_UNPROVEN');
function check(ok) {
  if (!ok) throw failure();
}

function preservedPaths(row) {
  const protectedPaths = [registryTarget, registrySource, '/run/sabalan-native-sms.json',
    '/run/sabalan-native-sms-drain.json', '/run/sabalan-buyer-sms-hold.json',
    '/run/sabalan-sms-installation.json', '/run/sabalan-native-accounting.json'];
  const safe = p => typeof p === 'string' && p !== '/' && path.isAbsolute(p) &&
    path.resolve(p) === p && protectedPaths.every(q =>
      p !== q && !p.startsWith(q + '/') && !q.startsWith(p + '/'));
  const mounts = new Map(row.Mounts.map(m => [m.Destination, m]));
  check(mounts.size === row.Mounts.length && row.Mounts.every(m =>
    safe(m.Source) && safe(m.Destination) && typeof m.Mode === 'string') &&
    Object.keys(row.Config.Volumes ?? {}).every(target => safe(target) && mounts.has(target)));
  const socket = mounts.get('/run/sabalan-postgres');
  const coordination = mounts.get('/app/recovery-coordination');
  check(socket?.Type === 'bind' && socket.Source === socket.Destination && socket.RW === false &&
    socket.Propagation === 'rprivate' && coordination?.Type === 'volume' && coordination.RW === true &&
    coordination.Name === 'sabalanerp_recovery_coordination' &&
    coordination.Source === '/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data');
}

// Private pre-drain consumer of readWorkerRecoveryMember's borrowed buffer.
// The original live owner supplies its own observation and pinned release inputs.
// Keep inspect data and the Compose addition separate. Neither is a create request.
export async function withWorkerRestoration(owner, bytes, observation, trusted, consume) {
  let rebuilt;
  try {
    const { inventory, guard, readVerifiedDefinitionPin } = owner;
    const serialized = JSON.stringify(inventory);
    const inventorySha256 = sha(serialized);
    check(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 525000 &&
      typeof consume === 'function' && trusted.inventorySha256 === inventorySha256 &&
      trusted.deploymentId === inventory.deploymentId);
    const definitionSha256 = sha(bytes);
    async function verifyOwner() {
      check(await guard() === true);
      try {
        const pin = await readVerifiedDefinitionPin();
        check(pin.inventorySha256 === inventorySha256 && pin.definitionSha256 === definitionSha256);
      } finally {
        check(await guard() === true && JSON.stringify(inventory) === serialized && sha(bytes) === definitionSha256);
      }
    }
    await verifyOwner();
    const row = observation.currentInspect;
    preservedPaths(row);
    rebuilt = buildWorkerRecoveryDefinition({ ...observation, inventory }, trusted);
    check(rebuilt.definitionSha256 === definitionSha256 && rebuilt.bytes.equals(bytes));
    const original = JSON.parse(bytes.toString('utf8'));
    const { config, hostConfig: host, identity, releaseId, sourceCommit, environmentBindSha256 } = original;
    const labels = config.Labels;
    check(original.snapshotSha256 === canonicalConfigurationSha256({ sourceCommit, releaseId,
      expectedIdentity: identity, configSha256: canonicalConfigurationSha256(config),
      hostConfigSha256: canonicalConfigurationSha256(host), environmentBindSha256 }));
    check(identity.imageId === inventory.previousBackend && config.Image === identity.imageId &&
      labels['com.docker.compose.image'] === identity.imageId &&
      labels['io.sabalan.performance.source-commit'] === sourceCommit &&
      !Object.hasOwn(labels, 'io.sabalan.browser.build-id') &&
      same(config.Cmd, ['sh', 'scripts/with-backend-control-ownership.sh', 'sh', 'scripts/start-backend.sh']) &&
      (config.Entrypoint === null || same(config.Entrypoint, ['docker-entrypoint.sh'])) &&
      ['none', 'sabalanerp_app_network'].includes(host.NetworkMode) &&
      !host.PidMode && !host.Init && host.Privileged === false && host.AutoRemove === false &&
      host.PublishAllPorts === false && (host.PortBindings === null || same(host.PortBindings, {})) &&
      ['no', 'unless-stopped'].includes(host.RestartPolicy.Name) && host.RestartPolicy.MaximumRetryCount === 0);

    // Only the private copy changes. Preserve all prior bind/volume options and
    // effective mount tuples without translating Docker inspect into Compose.
    config.Env.push('BIOMETRIC_WORKSTATION_REGISTRY_DIR=' + registryTarget);
    host.RestartPolicy.Name = 'no';
    const registry = { type: 'bind', source: registrySource, target: registryTarget, read_only: true,
      bind: { create_host_path: false, propagation: 'rprivate' } };
    try {
      await consume({ image: identity.imageId, config, hostConfig: host, mounts: original.mounts, registry });
    } finally {
      await verifyOwner();
    }
  } catch {
    throw failure();
  } finally {
    rebuilt?.bytes.fill(0);
  }
}
