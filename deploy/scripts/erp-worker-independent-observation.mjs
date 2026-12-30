import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {canonicalConfigurationSha256 as canonical} from './canonical-previous-release-configuration.mjs';
import {buildWorkerRecoveryDefinition} from './erp-worker-definition.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const image = value => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
const commit = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
function check(ok) {
  if (!ok) throw new Error('ERP_WORKER_INDEPENDENT_OBSERVATION_UNPROVEN');
}

// Private measurement only. The independent custodian authenticates its own
// installation pins, persisted Docker inputs and prior release render, and
// rechecks their sources around this call. Never accept the applicant's render
// or definition. Ownership of the disposable environment buffer transfers here.
export function measureIndependentWorkerDefinition(observation, installation, inputs, render) {
  let environmentBytes, definition;
  try {
    environmentBytes = observation.environmentBytes;
    const {inventory, currentInspect: row, immutableImageInspect} = observation;
    const {deploymentId, releaseId: installationRelease, targetCommit, inventorySha256,
      maintenanceImages, rollbackReleaseSet: images, controlImage} = installation;
    const roles = ['backend', 'frontend', 'nginx', 'postgres'];
    if (Object.hasOwn(images, 'clamav')) roles.push('clamav');
    roles.sort();
    check(same(Object.keys(images).sort(), roles) && roles.every(role => image(images[role])) &&
      inventory.rollbackReleaseSetSha256 === sha(JSON.stringify(roles.map(role => [role, images[role]]))));
    check(digest(inventorySha256) && sha(JSON.stringify(inventory)) === inventorySha256 &&
      deploymentId === inventory.deploymentId && typeof installationRelease === 'string' &&
      /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(installationRelease) &&
      inventory.releaseId === installationRelease && commit(targetCommit) &&
      inventory.targetCommit === targetCommit && digest(maintenanceImages.planSha256) &&
      maintenanceImages.planSha256 === inventory.maintenanceSha256 &&
      maintenanceImages.content.applicationCommit === targetCommit &&
      same(maintenanceImages.content.target, {composeFile:'docker-compose.prod.yml', qaPlanSha256:null}) &&
      image(controlImage) && maintenanceImages.content.images.backend.image === controlImage &&
      inventory.candidateBackend === controlImage && inventory.previousBackend === images.backend &&
      row.Image === images.backend && immutableImageInspect.Id === images.backend);

    // Mirror observeWorkerInputs. The old release need not be the installation.
    function single(name) {
      const values = row.Config.Env.filter(line => line.startsWith(name + '='));
      check(values.length === 1);
      return values[0].slice(name.length + 1);
    }
    const sourceCommit = single('APP_COMMIT');
    const releaseId = single('DEPLOYMENT_RELEASE_ID');
    const expectedIdentity = {containerId:row.Id, imageId:row.Image, startedAt:row.State.StartedAt};
    const {canonicalService, originalOverrides, configHash} = render;
    check(commit(sourceCommit) && sourceCommit === inputs.sourceCommit &&
      /^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12,16}-release$/.test(releaseId) && releaseId === inputs.releaseId &&
      same(expectedIdentity, inputs.expectedIdentity) && canonicalService.image === images.backend &&
      originalOverrides.APP_COMMIT === sourceCommit && originalOverrides.PERFORMANCE_RELEASE_COMMIT === sourceCommit &&
      originalOverrides.DEPLOYMENT_RELEASE_ID === releaseId &&
      originalOverrides.DEPLOYMENT_BACKEND_IMAGE === images.backend &&
      originalOverrides.PERFORMANCE_RELEASE_BACKEND_IMAGE === images.backend &&
      image(originalOverrides.DEPLOYMENT_FRONTEND_IMAGE) &&
      originalOverrides.PERFORMANCE_RELEASE_FRONTEND_IMAGE === originalOverrides.DEPLOYMENT_FRONTEND_IMAGE &&
      originalOverrides.DEPLOYMENT_INQUIRY_IMAGE === '' && originalOverrides.PERFORMANCE_RELEASE_INQUIRY_IMAGE === '');
    const expectedComposeLabels = Object.fromEntries(Object.entries(row.Config.Labels)
      .filter(([name]) => name.startsWith('com.docker.compose.')));
    const label = key => expectedComposeLabels['com.docker.compose.' + key];
    check(same(expectedComposeLabels, inputs.expectedComposeLabels) &&
      digest(configHash) && label('config-hash') === configHash && label('container-number') === '1' &&
      label('image') === images.backend && label('project.environment_file') === '/opt/sabalanerp/deploy/.env.prod' &&
      label('project.working_dir') === '/opt/sabalanerp' &&
      label('project.config_files') === ['/opt/sabalanerp/docker-compose.prod.yml',
        '/etc/sabalan-runtime/docker-compose.native-postgres.yml',
        '/etc/sabalan-runtime/docker-compose.host-ingress.yml'].join(','));

    check(Buffer.isBuffer(environmentBytes) && environmentBytes.length > 0 && environmentBytes.length <= 1024 ** 2);
    const configSha256 = canonical(row.Config);
    const hostConfigSha256 = canonical(row.HostConfig);
    const environmentBindSha256 = sha(environmentBytes);
    const snapshotSha256 = canonical({sourceCommit, releaseId, expectedIdentity, configSha256,
      hostConfigSha256, environmentBindSha256});
    const {hostConfigProof, environmentBindProof} = inputs;
    check(configSha256 === inputs.configSha256 && snapshotSha256 === inputs.snapshotSha256 &&
      !row.HostConfig.Privileged && !row.HostConfig.AutoRemove &&
      same(row.HostConfig, hostConfigProof.expectedHostConfig) &&
      hostConfigSha256 === hostConfigProof.expectedSha256 && hostConfigSha256 === hostConfigProof.actualSha256 &&
      environmentBindSha256 === environmentBindProof.expectedSha256 &&
      environmentBindSha256 === environmentBindProof.actualSha256);
    definition = buildWorkerRecoveryDefinition({inventory, currentInspect:row, immutableImageInspect,
      canonicalService, environmentBytes, apiRows:observation.apiRows}, {deploymentId, inventorySha256, sourceCommit, releaseId,
      expectedIdentity, expectedComposeLabels, originalOverrides, configSha256, snapshotSha256,
      hostConfigProof, environmentBindProof});
    check(sha(definition.bytes) === definition.definitionSha256);
    return Object.freeze({workerDefinitionSha256:definition.definitionSha256});
  } catch {
    throw new Error('ERP_WORKER_INDEPENDENT_OBSERVATION_UNPROVEN');
  } finally {
    definition?.bytes.fill(0);
    if (Buffer.isBuffer(environmentBytes)) environmentBytes.fill(0);
  }
}
