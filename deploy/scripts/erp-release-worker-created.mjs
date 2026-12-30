import { isDeepStrictEqual as same } from 'node:util';
import { verifyCreatedCandidateWorker } from './erp-worker-created.mjs';
import { registrySource, registryTarget } from './biometric-registry-binding.mjs';

const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const failure = () => new Error('ERP_RELEASE_WORKER_CREATED_UNPROVEN');
function check(ok) { if (!ok) throw failure(); }

// Shared by the candidate and the reconstruction of the enrolled Worker.
export function verifyWorkerRequestStorage(request, row, identity, hostConfig) {
  const host = request.HostConfig;
  const network = 'sabalanerp_app_network';
  check(host.NetworkMode === network && host.NetworkMode === hostConfig.NetworkMode &&
    same(host.GroupAdd, hostConfig.GroupAdd) && host.AutoRemove === false && host.Privileged === false &&
    host.PublishAllPorts === false &&
    same(host.RestartPolicy, { Name: 'no', MaximumRetryCount: 0 }) &&
    same(request.NetworkingConfig, { EndpointsConfig: { [network]: { Aliases: [identity.name, 'backend'] } } }) &&
    same(host.Mounts.filter(m => m.Target === registryTarget), [{
      Type: 'bind', Source: registrySource, Target: registryTarget, ReadOnly: true,
      BindOptions: { CreateMountpoint: false, Propagation: 'rprivate' },
    }]));
  // Docker may omit a false CreateMountpoint on inspect. Check the actual
  // requested sources and modes as well as the archived short-bind tuples.
  check(same([...host.Binds].sort(), [...row.HostConfig.Binds].sort()) &&
    host.Mounts.length === row.HostConfig.Mounts.length &&
    new Set(host.Mounts.map(m => m.Target)).size === host.Mounts.length);
  for (const mount of host.Mounts) {
    const matches = row.HostConfig.Mounts.filter(m => m.Target === mount.Target);
    check(matches.length === 1 && mount.Type === 'bind' && mount.ReadOnly === true &&
      same(mount.BindOptions, { CreateMountpoint: false, Propagation: 'rprivate' }));
    const { BindOptions = {}, ...actual } = matches[0];
    check(BindOptions !== null && same({ ...actual, BindOptions: {
      CreateMountpoint: false, Propagation: 'rprivate', ...BindOptions,
    } }, mount));
  }
}

// Private, synchronous comparison inside the release owner's borrow. archive
// is the original member projection, not the enrolled container's inspect.
// request is the parsed, label-checked Engine body. createdId must come from
// the independently checked Engine response, never from row.
export function verifyReleaseWorkerCreated({
  session, archive, image, request, identity, enrolledId, createdId, row,
}) {
  try {
    const { config, hostConfig, mounts, registry } = archive;
    const { containerId, imageId } = archive.identity;
    const { Image, Env, Labels } = request;
    check(session.phase === 'RELEASE_STARTED' && session.bootstrap === false &&
      [containerId, enrolledId, createdId].every(digest) &&
      new Set([containerId, enrolledId, createdId]).size === 3 && row.Id === createdId &&
      imageId === session.rollbackReleaseSet.backend && config.Image === imageId &&
      Image === session.controlImage && Image === image.Id && Image !== imageId &&
      identity.service === 'backend' && identity.name === 'sabalanerp-backend-1' &&
      row.Name === '/' + identity.name && identity.image === Image && digest(identity.configHash) &&
      Labels['com.docker.compose.config-hash'] === identity.configHash &&
      Labels['com.docker.compose.image'] === Image && !Object.hasOwn(Labels, 'com.docker.compose.replace'));
    check(image.Config.Labels['io.sabalan.performance.source-commit'] === session.targetCommit &&
      Env.includes('APP_COMMIT=' + session.targetCommit) &&
      Env.includes('DEPLOYMENT_RELEASE_ID=' + session.releaseId) &&
      Env.includes('PERFORMANCE_RELEASE_COMMIT=' + session.targetCommit) &&
      Env.includes('PERFORMANCE_RELEASE_BACKEND_IMAGE=' + Image) &&
      same(request.Cmd, config.Cmd) && same(request.Entrypoint ?? null, config.Entrypoint) &&
      request.StopTimeout === config.StopTimeout && request.StopTimeout === 300 &&
      same(request.Healthcheck.Test, config.Healthcheck.Test) &&
      ['Interval', 'Timeout', 'Retries'].every(key => request.Healthcheck[key] === config.Healthcheck[key]));

    verifyWorkerRequestStorage(request, row, identity, hostConfig);

    // The original Hostname belongs to containerId. Only the image identity
    // in the expected pair changes. The shared verifier adds the registry once.
    verifyCreatedCandidateWorker({
      row, staged: { image: Image, config, hostConfig, mounts, registry },
      candidate: { priorImage: imageId, config: image.Config, lines: Env },
      expectedIdentity: { containerId, imageId: Image }, expectedComposeLabels: Labels,
    });
  } catch {
    throw failure();
  }
}
