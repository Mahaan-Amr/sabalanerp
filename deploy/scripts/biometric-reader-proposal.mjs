import { createHash } from 'node:crypto';

const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const hash = text => createHash('sha256').update(text).digest('hex');
const fileHash = value => hash(JSON.stringify(value) + '\n');

function check(value) {
  if (!value) throw new Error('BIOMETRIC_INDEPENDENT_EVIDENCE_UNPROVEN');
}

// Internal projection only. The lock owner supplies the common frozen facts
// from inspectInstallationGate and the same documents checked by gateCut and
// readerObservations. Never use this projection to authenticate those inputs.
export function readerProposal({base, policy, source, second}) {
  const {operationId, kind, requestSha256, policySha256, sourceSha256, binding,
    manifest, recoveryHandoff, rollbackReleaseSetSha256, validFrom, expiresAt} = base;
  const drain = binding.command === 'installation-drain';
  const checking = binding.command === 'installation-drain-check';
  check(Object.isFrozen(base) && Object.isFrozen(binding) && Object.isFrozen(manifest) &&
    kind === 'installation-gate' && (checking || drain || binding.command === 'installation-inventory') &&
    binding.phase === 'TRAFFIC_BLOCKED' && binding.installation === null &&
    !Object.hasOwn(binding, 'closureSha256') && digest(binding.heartbeat));

  const {inventorySha256, rollbackInventory, independentReadback, observedAt, readBackAt} = policy;
  check([operationId, requestSha256, policySha256, sourceSha256, recoveryHandoff,
    rollbackReleaseSetSha256, inventorySha256, rollbackInventory, independentReadback].every(digest) &&
    requestSha256 === fileHash({format: 'sabalan-biometric-review/v1', kind, operationId, ...binding}) &&
    manifest === policy.manifest && policySha256 === fileHash(policy) && sourceSha256 === fileHash(source) &&
    independentReadback === fileHash(second) && independentReadback !== sourceSha256 &&
    policy.sourceSha256 === sourceSha256 && policy.requestSha256 === requestSha256 &&
    policy.operationId === operationId && policy.kind === kind && policy.command === binding.command &&
    policy.approvalSha256 === binding.approvalSha256 && policy.recoveryHandoff === recoveryHandoff &&
    policy.rollbackReleaseSetSha256 === rollbackReleaseSetSha256 &&
    binding.rollbackReleaseSetSha256 === rollbackReleaseSetSha256 &&
    source.operationId === operationId && second.operationId === operationId &&
    source.heartbeat === binding.heartbeat && second.heartbeat === binding.heartbeat);
  check([validFrom, observedAt, readBackAt, expiresAt, binding.reviewExpiresAt].every(Number.isSafeInteger) &&
    validFrom === policy.validFrom && expiresAt === policy.validUntil &&
    observedAt === source.observedAt && readBackAt === second.observedAt &&
    validFrom <= observedAt && observedAt < readBackAt && readBackAt + 30000 < expiresAt &&
    expiresAt <= binding.reviewExpiresAt);

  const proposal = {operationId, kind, requestSha256, policySha256, sourceSha256, binding,
    manifest, recoveryHandoff, rollbackReleaseSetSha256, validFrom, expiresAt,
    inventorySha256, rollbackInventory, independentReadback, observedAt, readBackAt};
  if (!drain && !checking) return Object.freeze(proposal);

  // An archived drain can lack a Worker definition. A new capture cannot.
  const {heartbeat, executorSha256, recoveryReadySha256, drainIntentSha256, unknownCount} = policy;
  const evidence = source.readerRecovery;
  check(heartbeat === binding.heartbeat && unknownCount === 0 && source.drainIntentSha256 === null &&
    (checking ? !Object.hasOwn(policy, 'drainIntentSha256') : digest(drainIntentSha256)) &&
    [executorSha256, recoveryReadySha256, policy.workerDefinitionSha256].every(digest) &&
    policy.readerRecoveryExecutorSha256 === manifest.earlyRecovery &&
    evidence?.workerDefinitionSha256 === policy.workerDefinitionSha256 &&
    evidence.inventorySha256 === inventorySha256 && evidence.rollbackInventory === rollbackInventory &&
    hash(JSON.stringify(evidence)) === recoveryReadySha256);
  return Object.freeze({...proposal, heartbeat, executorSha256, recoveryReadySha256,
    ...(drain ? {drainIntentSha256} : {}), unknownCount, readerRecovery: Object.freeze(structuredClone(evidence))});
}
