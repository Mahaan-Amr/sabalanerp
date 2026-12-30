import { renderPreviousWorker } from './erp-worker-previous-release.mjs';
import { readPreviousWorkerIdentity } from './erp-worker-definition.mjs';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { registrySource, registryTarget } from './biometric-registry-binding.mjs';
import { withWorkerStagingCompose } from './erp-worker-staging-compose.mjs';

const setting = 'BIOMETRIC_WORKSTATION_REGISTRY_DIR';
const sha = data => createHash('sha256').update(data).digest('hex');
const failure = () => new Error('ERP_WORKER_ROLLBACK_COMPOSE_UNPROVEN');
function check(ok) {
  if (!ok) throw failure();
}

// Only the two additions made by withWorkerRestoration may be absent from
// the legacy document. Use the already escaped Compose values exactly once.
function originalDocument(input, original, staged) {
  const document = JSON.parse(input.toString('utf8'));
  const backend = document.services.backend;
  check(document.name === 'sabalanerp' && same(Object.keys(document.services), ['backend']) &&
    backend.image === original.identity.imageId && backend.restart === 'no' && backend.pull_policy === 'never' &&
    backend.environment[setting] === registryTarget && same(backend.volumes.at(-1), staged.registry));
  delete backend.environment[setting];
  backend.volumes.pop();

  const escaped = value => value.replaceAll('$', () => '$$');
  const env = original.config.Env.map(line => {
    const split = line.indexOf('=');
    check(split > 0 && line.slice(0, split) !== setting);
    return [line.slice(0, split), escaped(line.slice(split + 1))];
  });
  check(env.length === Object.keys(backend.environment).length &&
    same(backend.environment, Object.fromEntries(env)));

  // The shared renderer already checked propagation, named volumes, native
  // socket, modes and exact source paths. Reconcile the final legacy set.
  const remaining = new Map(original.mounts.map(tuple => [tuple[3], tuple]));
  check(remaining.size === original.mounts.length);
  for (const mount of backend.volumes) {
    const [type, name, source, target, rw] = remaining.get(mount.target);
    check(remaining.delete(target) && target !== registryTarget && source !== registrySource &&
      mount.type === type && mount.read_only === !rw);
    if (type === 'bind') {
      check(mount.source === escaped(source) && mount.bind.create_host_path === false);
    } else {
      check(type === 'volume' && same(document.volumes[mount.source], { external: true, name }));
    }
  }
  check(!remaining.size);
  return Buffer.from(JSON.stringify(document));
}

// Called only inside capturePreviousWorker.checkRestoration, before drain
// admission. The owner's live guard and pin reader own that boundary. This
// comparison cannot decide enrollment state or authorize a later rollback.
export async function withWorkerRollbackCompose(owner, bytes, canonicalService, staged, consume) {
  try {
    const { inventory, guard, readVerifiedDefinitionPin } = owner;
    check(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 525000 && typeof consume === 'function');
    const definitionSha256 = sha(bytes);
    const inventorySha256 = sha(JSON.stringify(inventory));
    async function verifyOwner() {
      check(await guard() === true);
      try {
        const pin = await readVerifiedDefinitionPin();
        check(pin.definitionSha256 === definitionSha256 && pin.inventorySha256 === inventorySha256);
      } finally {
        check(await guard() === true && sha(bytes) === definitionSha256 &&
          sha(JSON.stringify(inventory)) === inventorySha256);
      }
    }
    await verifyOwner();
    const original = JSON.parse(bytes.toString('utf8'));
    const workers = inventory.carriers.filter(item => item.service === 'backend');
    check(original.format === 'sabalan-erp-worker-definition/v1' && workers.length === 1 &&
      original.inventorySha256 === inventorySha256 && original.deploymentId === inventory.deploymentId &&
      original.identity.containerId === workers[0].id && original.identity.imageId === workers[0].image &&
      original.activeClaimSha256 === inventory.priorWorker && workers[0].activeClaimSha256 === inventory.priorWorker &&
      original.identity.imageId === inventory.previousBackend && staged.image === inventory.previousBackend &&
      original.config.Image === staged.image && original.config.Env.includes('APP_COMMIT=' + original.sourceCommit) &&
      original.config.Env.includes('DEPLOYMENT_RELEASE_ID=' + original.releaseId) &&
      original.config.Env.every(line => line.split('=', 1)[0] !== setting) &&
      same(staged.config, { ...original.config, Env: [...original.config.Env, setting + '=' + registryTarget] }) &&
      ['no', 'unless-stopped'].includes(original.hostConfig.RestartPolicy.Name) &&
      same(staged.hostConfig, { ...original.hostConfig,
        RestartPolicy: { ...original.hostConfig.RestartPolicy, Name: 'no' } }) &&
      same(staged.mounts, original.mounts));

    await withWorkerStagingCompose(canonicalService, staged, async input => {
      const rollback = originalDocument(input, original, staged);
      try {
        await verifyOwner();
        await consume(rollback);
      } finally {
        rollback.fill(0);
        await verifyOwner();
      }
    });
  } catch {
    throw failure();
  }
}

// Private pre-enrollment comparison only. The installation owner retains
// the lease, enrollment boundary and independent definition pin. Use the
// existing decrypted member during capture, before publishing its index.
// The original container is not an input to this reconstruction.
export async function verifyWorkerRollbackMember(owner, bytes, { reports, session, pin }, verifyRollbackInput, verifyStagingInput) {
  try {
    const { inventory, guard } = owner;
    const { socketGid } = pin;
    const { nginx: nginxImage, backend: backendImage } = session.rollbackReleaseSet;
    const checkOwner = async () => {
      check(await guard() === true);
      const images = session.rollbackReleaseSet;
      const roles = ['backend', 'frontend', 'nginx', 'postgres'];
      if (Object.hasOwn(images, 'clamav')) roles.push('clamav');
      check(Object.keys(images).length === roles.length &&
        roles.every(role => typeof images[role] === 'string' && /^sha256:[a-f0-9]{64}$/.test(images[role])) &&
        sha(JSON.stringify(roles.sort().map(role => [role, images[role]]))) === inventory.rollbackReleaseSetSha256 &&
        images.nginx === nginxImage && images.backend === backendImage && backendImage === inventory.previousBackend &&
        socketGid === pin.socketGid && session.deploymentId === inventory.deploymentId &&
        session.releaseId === inventory.releaseId && session.targetCommit === inventory.targetCommit &&
        session.controlImage === inventory.candidateBackend && session.maintenanceImages.planSha256 === inventory.maintenanceSha256);
    };
    check(typeof verifyRollbackInput === 'function');
    await checkOwner();
    const previous = readPreviousWorkerIdentity(bytes, inventory, await owner.readVerifiedDefinitionPin());
    await checkOwner();
    check(previous.backendImage === backendImage);
    const { releaseId, sourceCommit, environmentBindSha256 } = previous;
    const { canonicalService, configHash } = renderPreviousWorker({
      reports, releaseId, sourceCommit, backendImage, nginxImage, socketGid, environmentBindSha256,
    });
    check(configHash === previous.configHash);
    await checkOwner();

    // Reconstruct the intermediate projection on a private copy. The shared
    // renderer checks it against the original bytes and removes both registry
    // additions before exposing the legacy document to the comparison.
    const { config, hostConfig, mounts } = JSON.parse(bytes.toString('utf8'));
    const lines = config.Env.slice();
    config.Env.push('BIOMETRIC_WORKSTATION_REGISTRY_DIR=' + registryTarget);
    hostConfig.RestartPolicy.Name = 'no';
    const registry = { type: 'bind', source: registrySource, target: registryTarget, read_only: true,
      bind: { create_host_path: false, propagation: 'rprivate' } };
    const staged = { image: backendImage, config, hostConfig, mounts, registry };
    // A changed Worker needs two distinct recovery inputs. Compare the
    // stopped registry-bound projection as well as the pre-enrollment one.
    // Neither comparison permits starting it or rewinding the registry.
    if (inventory.previousBackend !== inventory.candidateBackend) {
      await checkOwner();
      await withWorkerStagingCompose(canonicalService, staged, async input => {
        const before = sha(input);
        const hash = await verifyStagingInput(input, 'backend', backendImage, config.Env);
        check(typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash) && sha(input) === before);
      });
      await checkOwner();
    }
    const originalMounts = mounts.map(([Type, Name, Source, Destination, RW, Mode, Propagation]) =>
      ({ Type, Name, Source, Destination, RW, Mode, Propagation }));
    await withWorkerRollbackCompose(owner, bytes, canonicalService, staged, async input => {
      await checkOwner();
      const before = sha(input);
      try {
        // restart=no changes the legacy render hash. Only the original
        // release render above must match the captured Compose label.
        const hash = await verifyRollbackInput(input, 'backend', backendImage, lines, originalMounts);
        check(typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash) && sha(input) === before);
      } finally {
        await checkOwner();
      }
    });
    await checkOwner();
    return previous;
  } catch {
    throw failure();
  }
}
