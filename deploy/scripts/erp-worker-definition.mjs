import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import {
  canonicalConfigurationSha256,
  verifyCanonicalPreviousReleaseConfiguration,
} from './canonical-previous-release-configuration.mjs';
import {captureRetainedApis, withRecoveredApis} from './erp-retained-api-recovery.mjs';
import { assertServingContext } from './erp-api-carrier.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const inventoryHash = value => sha(JSON.stringify(value));
function requireMatch(ok) {
  if (!ok) throw new Error('ERP_WORKER_DEFINITION_UNPROVEN');
}

// Match canonicalConfigurationSha256, including array order and the final LF.
function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]));
  return value;
}

// readerMountsSha256 commits to these fields, not arbitrary inspect data.
function workerMounts(rows, expected) {
  const mounts = rows.map(({ Type, Name, Source, Destination, RW, Mode, Propagation }) => {
    requireMatch(['bind', 'volume'].includes(Type) && typeof Destination === 'string' &&
      typeof Source === 'string' && typeof RW === 'boolean');
    return [Type, Name ?? null, Source, Destination, RW, Mode ?? null, Propagation ?? null];
  });
  requireMatch(new Set(mounts.map(m => m[3])).size === mounts.length &&
    inventoryHash(mounts.map(inventoryHash).sort()) === expected);
  return mounts.sort((a, b) => a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0);
}

// Both owners run this comparison on their own measurements. Only the owner
// authenticates the independent inputs. This function issues no admission.
// releaseId and sourceCommit describe the old release. inventory.releaseId
// and inventory.targetCommit describe the installation, not that release.
export function buildWorkerRecoveryDefinition(observation, trusted) {
  let bytes;
  try {
    const { currentInspect: row, immutableImageInspect, canonicalService, inventory,
      environmentBytes } = observation;
    const { deploymentId, releaseId, sourceCommit, snapshotSha256, expectedIdentity,
      originalOverrides, expectedComposeLabels, configSha256, hostConfigProof,
      environmentBindProof, inventorySha256 } = trusted;
    const environmentBindSha256 = environmentBindProof.expectedSha256;
    requireMatch([snapshotSha256, configSha256, hostConfigProof.expectedSha256,
      environmentBindSha256, inventorySha256].every(digest) &&
      Buffer.isBuffer(environmentBytes) && environmentBytes.length > 0 &&
      inventory.format === 'sabalan-biometric-reader-inventory/v1' &&
      typeof deploymentId === 'string' && /^deploy-[a-zA-Z0-9_-]{1,153}$/.test(deploymentId) &&
      inventory.deploymentId === deploymentId && inventoryHash(inventory) === inventorySha256);

    const workers = inventory.carriers.filter(item => item.service === 'backend');
    const worker = workers[0];
    requireMatch(workers.length === 1 && worker.status === 'running' && worker.health === 'healthy' &&
      worker.id === expectedIdentity.containerId && worker.image === expectedIdentity.imageId &&
      worker.image === inventory.previousBackend && digest(inventory.priorWorker) &&
      worker.activeClaimSha256 === inventory.priorWorker && row.Name === '/sabalanerp-backend-1' &&
      row.State.Status === 'running' && row.State.Running === true && row.State.Health.Status === 'healthy' &&
      Number.isSafeInteger(row.State.Pid) && row.State.Pid > 1 &&
      worker.instanceSha256 === inventoryHash([row.State.Pid, row.State.StartedAt, row.RestartCount]) &&
      worker.lifetimeSha256 === inventoryHash([row.State.StartedAt, row.RestartCount]));
    const mounts = workerMounts(row.Mounts, worker.mountsSha256);
    assertServingContext(row);
    requireMatch(expectedComposeLabels['com.docker.compose.project'] === 'sabalanerp' &&
      expectedComposeLabels['com.docker.compose.service'] === 'backend' &&
      expectedComposeLabels['com.docker.compose.oneoff'] === 'False' &&
      row.Config.Env.includes('SABALAN_DATABASE_TRANSPORT=native-postgres-v1') &&
      !row.Config.Env.some(line => /^(?:ERP_API_|DEPLOYMENT_LEASE_TOKEN=|BIOMETRIC_WORKSTATION_REGISTRY_DIR=)/.test(line)) &&
      row.Config.Env.every(line => !line.startsWith('BACKEND_RUNTIME_ROLE=') || line === 'BACKEND_RUNTIME_ROLE=standalone'));

    // The canonical kernel covers GroupAdd through HostConfig. Check the
    // native Compose field against both sources before passing its projection.
    const { group_add, ...service } = canonicalService;
    requireMatch(Array.isArray(group_add) && group_add.length === 1 &&
      typeof group_add[0] === 'string' && /^[1-9][0-9]*$/.test(group_add[0]) &&
      same(group_add, hostConfigProof.expectedHostConfig.GroupAdd) && same(group_add, row.HostConfig.GroupAdd));
    requireMatch(environmentBindProof.verified === true &&
      environmentBindProof.actualSha256 === environmentBindSha256 &&
      sha(environmentBytes) === environmentBindSha256);
    const proof = verifyCanonicalPreviousReleaseConfiguration({
      format: 'sabalan-canonical-previous-release-config-input/v1', service: 'backend',
      deploymentId, releaseId, sourceCommit, snapshotSha256, expectedIdentity,
      currentInspect: row, immutableImageInspect, canonicalService: service,
      originalOverrides, expectedComposeLabels, hostConfigProof, environmentBindProof,
    });
    requireMatch(proof.configSha256 === configSha256 && same(proof.identity, expectedIdentity) &&
      proof.hostConfigSha256 === hostConfigProof.actualSha256);

    // Preserve effective Docker settings only. Compose build paths, arbitrary
    // input fields and the source environment file never enter the member.
    const definition = { format: 'sabalan-erp-worker-definition/v1', deploymentId, releaseId,
      sourceCommit, snapshotSha256, inventorySha256, environmentBindSha256,
      identity: proof.identity, activeClaimSha256: inventory.priorWorker,
      config: row.Config, hostConfig: row.HostConfig, mounts };
    const retainedApis = captureRetainedApis(inventory, row.Config, observation.apiRows);
    if (retainedApis.length) definition.retainedApis = retainedApis;
    withRecoveredApis(definition, inventory, () => {});
    bytes = Buffer.from(JSON.stringify(sorted(definition)) + '\n');
    requireMatch(bytes.length <= 525000 && same(JSON.parse(bytes.toString('utf8')), definition));
    const definitionSha256 = sha(bytes);
    requireMatch(definitionSha256 === canonicalConfigurationSha256(definition));
    return { bytes, definitionSha256 };
  } catch {
    bytes?.fill(0);
    throw new Error('ERP_WORKER_DEFINITION_UNPROVEN');
  }
}

// Inside readWorkerRecoveryIndex's private consumer only. The caller owns the
// borrowed bytes and supplies the original census and readVerifiedDefinitionPin()
// result. Never derive either pin from the index or the decrypted definition.
export function readPreviousWorkerIdentity(bytes, inventory, pin) {
  try {
    requireMatch(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 525000 &&
      digest(pin.definitionSha256) && sha(bytes) === pin.definitionSha256 &&
      digest(pin.inventorySha256) && sha(JSON.stringify(inventory)) === pin.inventorySha256 &&
      inventory.format === 'sabalan-biometric-reader-inventory/v1');
    const saved = JSON.parse(bytes.toString('utf8'));
    requireMatch(saved.format === 'sabalan-erp-worker-definition/v1' && canonicalConfigurationSha256(saved) === pin.definitionSha256 &&
      saved.inventorySha256 === pin.inventorySha256 && saved.deploymentId === inventory.deploymentId &&
      typeof saved.deploymentId === 'string' && /^deploy-[a-zA-Z0-9_-]{1,153}$/.test(saved.deploymentId));

    const workers = inventory.carriers.filter(item => item.service === 'backend');
    const [worker] = workers;
    const { identity, config, hostConfig, mounts, releaseId, sourceCommit, environmentBindSha256 } = saved;
    const { containerId, imageId, startedAt } = identity;
    requireMatch(workers.length === 1 && worker.status === 'running' && worker.health === 'healthy' &&
      digest(containerId) && containerId === worker.id && typeof imageId === 'string' &&
      /^sha256:[a-f0-9]{64}$/.test(imageId) && imageId === worker.image && imageId === inventory.previousBackend &&
      typeof startedAt === 'string' && Number.isFinite(Date.parse(startedAt)) &&
      digest(inventory.priorWorker) && saved.activeClaimSha256 === inventory.priorWorker &&
      worker.activeClaimSha256 === inventory.priorWorker && digest(environmentBindSha256) &&
      typeof sourceCommit === 'string' && /^[a-f0-9]{40}$/.test(sourceCommit) &&
      typeof releaseId === 'string' && /^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12,16}-release$/.test(releaseId));

    // observeWorkerInputs captured Config and HostConfig exactly, including
    // Binds order. The census uses a different, order-independent mount hash.
    requireMatch(canonicalConfigurationSha256({sourceCommit, releaseId, expectedIdentity: identity,
      configSha256: canonicalConfigurationSha256(config), hostConfigSha256: canonicalConfigurationSha256(hostConfig), environmentBindSha256
    }) === saved.snapshotSha256);
    requireMatch(Array.isArray(mounts) && mounts.every((tuple, index) =>
      Array.isArray(tuple) && tuple.length === 7 && typeof tuple[3] === 'string' &&
      (!index || mounts[index - 1][3] < tuple[3])) &&
      sha(JSON.stringify(mounts.map(tuple => sha(JSON.stringify(tuple))).sort())) === worker.mountsSha256);

    const label = key => config.Labels['com.docker.compose.' + key];
    const configHash = label('config-hash');
    requireMatch(config.Image === imageId && label('image') === imageId && label('project') === 'sabalanerp' &&
      label('service') === 'backend' && label('container-number') === '1' && label('oneoff') === 'False' &&
      digest(configHash) && config.Labels['io.sabalan.performance.source-commit'] === sourceCommit &&
      Array.isArray(config.Env));
    for (const [key, value] of Object.entries({APP_COMMIT: sourceCommit, DEPLOYMENT_RELEASE_ID: releaseId,
      DEPLOYMENT_BACKEND_IMAGE: imageId, SABALAN_DATABASE_TRANSPORT: 'native-postgres-v1'})) {
      const entries = config.Env.filter(line => line.startsWith(key + '='));
      requireMatch(entries.length === 1 && entries[0] === key + '=' + value);
    }
    withRecoveredApis(saved, inventory, () => {});
    // Only the previous release's render pins leave this function. The caller
    // must compare the rendered configHash and retain its own lease checks.
    return Object.freeze({containerId, startedAt, backendImage: imageId, releaseId, sourceCommit,
      environmentBindSha256, configHash});
  } catch {
    throw new Error('ERP_WORKER_DEFINITION_UNPROVEN');
  }
}
