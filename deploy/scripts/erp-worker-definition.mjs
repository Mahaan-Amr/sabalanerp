import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import {
  canonicalConfigurationSha256,
  verifyCanonicalPreviousReleaseConfiguration,
} from './canonical-previous-release-configuration.mjs';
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
