import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';

const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const command = createHash('sha256').update('["sh","scripts/start-backend.sh"]\n').digest('hex');
const failure = () => new Error('BIOMETRIC_REBIND_EVIDENCE_UNPROVEN');
function check(ok) { if (!ok) throw failure(); }

function carrier(fleet, id) {
  const rows = fleet.filter(item => item.container === id);
  check(rows.length === 1);
  return rows[0];
}

// Compare the native fields used by verify_standalone. A recorded guardian
// cannot by itself establish the live process, lock holder or socket.
function standalone(claim) {
  const birth = claim.guardian;
  check(claim.format === 'sabalan-runtime-native/v1' && claim.role === 'standalone' &&
    !['onlineScope', 'onlineLocks', 'captureGate'].some(key => Object.hasOwn(claim, key)) &&
    claim.commandSha256 === command && same(claim.connection, {
      host: '/run/sabalan-postgres', port: 5432, user: 'sabalan_application_runtime',
    }) && birth.pid === 1 && typeof birth.startTicks === 'string' && /^[1-9][0-9]*$/.test(birth.startTicks) &&
    typeof birth.pidNamespace === 'string' && /^pid:\[[1-9][0-9]*\]$/.test(birth.pidNamespace) &&
    typeof birth.bootId === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(birth.bootId));
}

// Only inside verifyRecoveryCensus, after readerObservations has verified
// both native claim digests and the ordered history has pinned the grant.
// gateFleet is the original recovery gate's authenticated source.fleet.
// No history mutation, decision, grant bytes or authority leave this check.
export function verifyRebindEvidence({ r, policy, source, second, inventory, state, quiet, gateFleet }) {
  try {
    const { worker, predecessor, order, grants } = state;
    const id = order[r.index];
    const before = r.stage === 'before';
    const active = inventory.priorWorker;
    const grant = grants.get(id);
    check(r.kind === 'reader-recovery-step' && r.command === 'installation-drain-recover' &&
      r.phase === 'TRAFFIC_BLOCKED' && (before || r.stage === 'after') &&
      digest(id) && id !== worker.id && digest(grant) && digest(active) &&
      active !== worker.activeClaimSha256 && !state.pending.has(worker.id) &&
      state.pending.has(id) === before && policy.workerSha256 === active);
    const retired = carrier(gateFleet, worker.id);
    const original = carrier(gateFleet, id);
    check(retired.claim.phase === 'QUIESCENT' && retired.claimSha256 === predecessor.pin &&
      digest(predecessor.pin) && retired.claim.namespace === predecessor.namespace &&
      /^sabalan-rt-[a-f0-9]{48}$/.test(predecessor.namespace) &&
      original.claim.phase === 'QUIESCENT' && original.claim.role === 'erp-api' &&
      original.claim.workerSha256 === worker.activeClaimSha256 && digest(original.claimSha256) &&
      typeof original.claim.commit === 'string' && /^[a-f0-9]{40}$/.test(original.claim.commit) &&
      typeof original.claim.edgeAddress === 'string' && original.claim.edgeAddress.length > 0);
    const namespaces = [...quiet.namespaces, predecessor.namespace];
    for (const observation of [source, second]) {
      const current = carrier(observation.fleet, worker.id);
      const api = carrier(observation.fleet, id);
      const claim = current.claim;
      standalone(claim);
      check(current.claimSha256 === active && claim.phase === 'ACTIVE' &&
        claim.previousSha256 === predecessor.pin && claim.guardian.bootId === retired.claim.guardian.bootId &&
        observation.fleet.every(row => row.claim.namespace !== predecessor.namespace) &&
        api.service === original.service && api.image === original.image &&
        api.claim.buildId === original.claim.buildId);
      if (before) {
        check(r.rebindWorkerSha256 === active && policy.rebindGrantSha256 === grant &&
          !Object.hasOwn(observation, 'rebindGrantSha256') && api.claimSha256 === original.claimSha256);
      } else {
        check(observation.rebindGrantSha256 === grant && api.claim.phase === 'ACTIVE' &&
          api.claim.workerSha256 === active && api.claim.previousSha256 === original.claimSha256 &&
          api.claim.namespace !== original.claim.namespace && api.claim.guardian.bootId === claim.guardian.bootId &&
          api.claim.commit === original.claim.commit && api.claim.edgeAddress === original.claim.edgeAddress);
      }
      const { rolsuper, pgReadAllStatsUsage } = observation.sqlQuiet;
      check(typeof rolsuper === 'boolean' && typeof pgReadAllStatsUsage === 'boolean' &&
        (rolsuper || pgReadAllStatsUsage) &&
        same(observation.sqlQuiet, { ...quiet, namespaces, track_activities: 'on', rolsuper, pgReadAllStatsUsage,
          workerSession: { datid: r.databaseOid, backend_type: 'client backend', application_name: claim.namespace } }));
    }
  } catch {
    throw failure();
  }
}
