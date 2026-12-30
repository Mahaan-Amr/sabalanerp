import { isDeepStrictEqual as same } from 'node:util';
import { returnedId } from './erp-installation-prefix.mjs';
import { digest } from './biometric-registry-state.mjs';

const failure = () => new Error('ERP_RELEASE_WORKER_CENSUS_UNPROVEN');
function check(ok) { if (!ok) throw failure(); }

// first is renderReleaseWorker's authenticated observed.readers. removedId
// is the full ID acknowledged by the owner, never a set difference.
// For the gap pass current and response both null. For the final comparison
// retain that gap snapshot and supply a fresh census and the create response.
// The host separately verifies the candidate body with verifyCreatedCandidateWorker.
export function verifyReleaseWorkerCensus({
  session, enrollment, identity, first, removedId, vacant, current, response,
  checkCreatedIdentity, requireNeverStartedReader,
}) {
  try {
    const {enrolledId, stagedFleetSha256, enrolledCutSha256} = enrollment;
    check(session.phase === 'RELEASE_STARTED' && session.bootstrap === false &&
      [enrolledId, stagedFleetSha256, enrolledCutSha256, identity.configHash].every(digest) &&
      removedId === enrolledId && identity.service === 'backend' && identity.name === 'sabalanerp-backend-1' &&
      identity.image === session.controlImage && /^sha256:[a-f0-9]{64}$/.test(identity.image) &&
      identity.image !== session.rollbackReleaseSet.backend &&
      Array.isArray(first) && first.length === 2 && checkCreatedIdentity(first, stagedFleetSha256) === undefined);
    const role = row => row.Config.Labels['com.docker.compose.service'];
    const worker = first.find(row => row.Id === enrolledId);
    const api = first.find(row => /^backend-api-[a-f0-9]{48}$/.test(role(row)));
    check(worker && api && role(worker) === identity.service && worker.Name === '/' + identity.name &&
      worker.Image === session.rollbackReleaseSet.backend && api.Id !== enrolledId &&
      api.Name === '/sabalanerp-' + role(api) + '-1');
    check(Array.isArray(vacant) && vacant.length === 1 && vacant[0] !== api && same(vacant[0], api));
    if (response === null) {
      check(current === null);
      return;
    }

    const id = returnedId(response, identity.service);
    check(id !== removedId && id !== api.Id && Array.isArray(current) && current.length === 2);
    const retained = current.find(row => row.Id === api.Id);
    const created = current.find(row => row.Id === id);
    check(retained && retained !== api && retained !== vacant[0] && same(retained, api) &&
      created && role(created) === identity.service && created.Name === worker.Name &&
      created.Image === identity.image && requireNeverStartedReader(created) === undefined);
    const labels = created.Config.Labels;
    check(labels['com.docker.compose.project'] === 'sabalanerp' &&
      labels['com.docker.compose.oneoff'] === 'False' &&
      labels['com.docker.compose.image'] === identity.image &&
      labels['com.docker.compose.config-hash'] === identity.configHash);
    return id;
  } catch {
    throw failure();
  }
}
