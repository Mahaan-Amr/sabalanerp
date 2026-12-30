import { createHash, KeyObject, verify } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';

const domain = Buffer.from('sabalan-biometric-independent/v1\n');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const failure = () => new Error('BIOMETRIC_INDEPENDENT_RESPONSE_UNPROVEN');
function check(value) { if (!value) throw failure(); }

function decode(text, limit) {
  check(typeof text === 'string');
  const raw = Buffer.from(text, 'base64');
  check(raw.length > 0 && raw.length <= limit && raw.toString('base64') === text);
  return raw;
}

function document(bytes) {
  const text = bytes.toString('utf8');
  check(Buffer.from(text).equals(bytes));
  const value = JSON.parse(text);
  check(value && typeof value === 'object' && !Array.isArray(value));
  return value;
}

// Synchronous comparison inside the independent validator's consume callback.
// The lock owner supplies its authenticated public key and current epoch ms.
// No file lookup, decision construction, publication or admission result.
export function verifyIndependentResponse({proposal, request, response, publicKey, now}) {
  try {
    check(Object.isFrozen(proposal) && Buffer.isBuffer(request) && Buffer.isBuffer(response) &&
      request.length > 0 && request.length <= 65536 && response.length > 0 && response.length <= 65536 &&
      publicKey instanceof KeyObject && publicKey.type === 'public' && publicKey.asymmetricKeyType === 'ed25519');
    const {operationId, kind, binding, manifest, recoveryHandoff, rollbackReleaseSetSha256} = proposal;
    const staged = kind === 'installation-staged';
    const stage = binding.command === 'installation-stage';
    const prepare = binding.command === 'installation-prepare';
    const closed = binding.command === 'installation-drained';
    const drain = binding.command === 'installation-drain';
    const checking = binding.command === 'installation-drain-check';
    const reader = closed || checking || drain || binding.command === 'installation-inventory';
    const registration = kind === 'registration' || kind === 'registration-prepared';
    const early = kind === 'early-return';
    const returning = early || kind === 'enrolled-return';
    const inner = kind === 'installation' || kind === 'initial';
    const completing = kind === 'installation-completion';
    const initializing = binding.command === 'installation-initialize';
    const enrollment = kind === 'carrier' || kind === 'deployment';
    if (!enrollment && !registration && !returning && !inner) check((staged ? stage : completing ? initializing : kind === 'installation-gate') &&
      (initializing || prepare || stage || reader || binding.command === 'installation-preflight') &&
      binding.phase === (stage || initializing ? 'MUTATION_STARTED' : prepare ? 'REMOTE_CHECKPOINT_VERIFIED' : reader ? 'TRAFFIC_BLOCKED' : 'PREFLIGHT') &&
      [operationId, proposal.policySha256, proposal.sourceSha256, binding.approvalSha256,
        binding.maintenanceSha256, binding.installationRequestSha256, recoveryHandoff].every(digest) &&
      binding.rollbackReleaseSetSha256 === rollbackReleaseSetSha256 &&
      (initializing || prepare || stage || reader ? digest(rollbackReleaseSetSha256) : rollbackReleaseSetSha256 === null));
    const {format, kind: requestedKind, operationId: requestedId, ...fields} = document(request);
    const requested = completing ? {...binding,completed:proposal.completed} : staged ? {...binding,stagedFleetSha256:proposal.stagedFleetSha256} : binding;
    check(format === 'sabalan-biometric-review/v1' && requestedKind === kind && requestedId === operationId &&
      same(fields, requested) && sha(request) === proposal.requestSha256 &&
      request.equals(Buffer.from(JSON.stringify({format, kind, operationId, ...requested}) + '\n')));

    const envelope = document(response);
    const payload = decode(envelope.payload, 45000);
    const signature = decode(envelope.signature, 64);
    check(signature.length === 64 && verify(null, Buffer.concat([domain, payload]), publicKey, signature));
    const signed = document(payload);
    const p = signed.proof;
    if (enrollment) {
      check(binding.command === 'verify-enrollment' && binding.phase === 'GATES_PASSED' &&
        signed.format === 'sabalan-biometric-independent/v1' && signed.approved === true &&
        signed.requestSha256 === proposal.requestSha256 && signed.kind === kind && same(p,proposal.proof) &&
        p.format === 'sabalan-biometric-carriers/v1' && p.target === 'production' &&
        p.operationId === operationId && p.releaseId === binding.releaseId && same(p.images,binding.images) &&
        p.recoveryReference === binding.recoveryReference && p.independentReadback === proposal.sourceSha256 &&
        [operationId,proposal.policySha256,p.independentReadback,p.independentAdmission,p.restore,
          p.recoveryReference,p.encryptedBackup].every(digest) &&
        (kind === 'carrier' ? !Object.hasOwn(p,'deployment') && p.encryptedBackup === p.recoveryReference
          : same(p.deployment,binding.deployment) && p.encryptedBackup === binding.deployment.checkpointReference) &&
        [now,p.validFrom,p.expiresAt,binding.leaseExpiresAt].every(Number.isSafeInteger) &&
        p.validFrom <= now && now + 30000 < p.expiresAt && p.expiresAt <= binding.leaseExpiresAt);
      return;
    }
    if (inner) {
      check(binding.command === 'initialize' && binding.action === 'initialize' && binding.generation === 0 &&
        binding.phase === 'MUTATION_STARTED' && binding.recoveryReference === null && binding.journalAnchor === null &&
        same(signed,{format:'sabalan-biometric-independent/v1',kind,approved:true,requestSha256:proposal.requestSha256,
          proof:proposal.proof}) && p.format === 'sabalan-biometric-carriers/v1' && p.target === 'production' &&
        p.operationId === operationId && p.releaseId === binding.releaseId && p.recoveryReference === null &&
        p.installation === binding.installation && p.closureSha256 === binding.closureSha256 && same(p.images,binding.images) &&
        [operationId,proposal.policySha256,proposal.sourceSha256,p.independentAdmission,p.restore,p.independentReadback,
          p.encryptedBackup,p.initialMemberSha256,p.installation,p.closureSha256,p.recoveryReadySha256].every(digest) &&
        [now,p.validFrom,p.expiresAt,binding.leaseExpiresAt].every(Number.isSafeInteger) &&
        p.validFrom <= now && p.expiresAt > now+30000 && p.expiresAt <= binding.leaseExpiresAt &&
        (kind === 'initial' ? same(p.preparation,binding.preparation) && p.preparation.generation === 1 &&
          p.preparation.previous === null && p.preparation.operationId === operationId && digest(p.preparation.journalAnchor) &&
          p.encryptedBackup === p.preparation.reference : !Object.hasOwn(p,'preparation') && !Object.hasOwn(binding,'preparation')));
      return;
    }
    if (returning) {
      check(binding.action === 'return' && (early ? binding.command === 'early-rollback-carriers' &&
        binding.phase === 'MUTATION_STARTED' && binding.generation === 0 && binding.journalAnchor === null &&
        binding.recoveryReference === null && Array.isArray(binding.facts) && [1,2].includes(binding.facts.length) :
        binding.command === 'enrolled-rollback-carriers' && binding.generation === 1 &&
        digest(binding.recoveryReference) && digest(binding.journalAnchor) && binding.stagedIds.length === 2 &&
        new Set(binding.stagedIds).size === 2 && binding.stagedIds.every(digest)) &&
        ['MUTATION_STARTED','MIGRATIONS_APPLIED','RELEASE_STARTED'].includes(binding.phase) &&
        same(signed,{format:'sabalan-biometric-independent/v1',kind,approved:true,requestSha256:proposal.requestSha256,
          proof:proposal.proof}) && p.format === 'sabalan-biometric-carriers/v1' && p.target === 'production' &&
        p.operationId === operationId && p.releaseId === binding.releaseId && p.recoveryReference === binding.recoveryReference &&
        p.encryptedBackup === binding.workerReference && p.encryptedBackup !== p.recoveryReference &&
        [operationId,proposal.policySha256,p.independentAdmission,p.restore,p.independentReadback,p.encryptedBackup,
          binding.stageDecisionSha256,binding.stageOperationId,binding.definitionSha256,
          binding.inventorySha256,binding.maintenanceSha256,binding.heartbeat].every(digest) &&
        p.independentReadback === proposal.sourceSha256 && same(p.images,binding.images) && same(p.rollback,binding) &&
        [now,p.validFrom,p.expiresAt,binding.leaseExpiresAt].every(Number.isSafeInteger) &&
        p.validFrom <= now && p.expiresAt > now+30000 && p.expiresAt <= binding.leaseExpiresAt);
      return;
    }
    if (registration) {
      const {preparation,currentBackup,...challenge} = binding;
      const prepared = kind === 'registration-prepared';
      check(binding.command === 'register-pc03' && binding.phase === 'LEASE_ACQUIRED' &&
        binding.action === 'add' && binding.workstationId === 'SABALAN-ACCOUNTING-PC03' &&
        [operationId,proposal.policySha256,proposal.sourceSha256,binding.bindingSha256,p.independentAdmission,
          p.registryMemberSha256,p.restore,p.encryptedBackup].every(digest) &&
        same(signed,{format:'sabalan-biometric-independent/v1',kind,approved:true,
          requestSha256:proposal.requestSha256,proof:proposal.proof}) &&
        p.operationId === operationId && p.format === 'sabalan-biometric-carriers/v1' && p.target === 'production' &&
        p.independentReadback === proposal.sourceSha256 && same(p.registration,challenge) &&
        p.releaseId === binding.releaseId && p.recoveryReference === binding.recoveryReference &&
        same(p.images,binding.images) && p.encryptedBackup === (prepared ? preparation.reference : binding.recoveryReference) &&
        p.registryMemberSha256 === (prepared ? binding.proposedMemberSha256 : binding.currentMemberSha256) &&
        (prepared ? digest(currentBackup) && p.currentBackup === currentBackup &&
          p.currentMemberSha256 === binding.currentMemberSha256 && same(p.preparation,preparation)
          : preparation === undefined && currentBackup === undefined && p.preparation === null) &&
        [now,p.validFrom,p.expiresAt,binding.leaseExpiresAt].every(Number.isSafeInteger) &&
        p.validFrom <= now && p.expiresAt > now + 30000 && p.expiresAt <= binding.leaseExpiresAt);
      return;
    }
    check(signed.format === 'sabalan-biometric-independent/v1' && signed.kind === kind &&
      signed.approved === true && signed.requestSha256 === proposal.requestSha256 &&
      p.format === 'sabalan-biometric-installation-gate/v1' && p.target === 'production' &&
      p.operationId === operationId && same(p.binding, binding) &&
      p.independentAdmission === binding.approvalSha256 && same(p.manifest, manifest) &&
      p.recoveryHandoff === recoveryHandoff && p.rollbackReleaseSetSha256 === rollbackReleaseSetSha256);
    check([now, p.validFrom, p.expiresAt, proposal.validFrom, proposal.expiresAt,
      binding.reviewExpiresAt].every(Number.isSafeInteger) &&
      proposal.validFrom <= p.validFrom && p.validFrom <= now && now + 30000 < p.expiresAt &&
      p.expiresAt <= proposal.expiresAt && proposal.expiresAt <= binding.reviewExpiresAt);
    for (const key of ['policySha256', 'sourceSha256']) {
      if (Object.hasOwn(p, key)) check(p[key] === proposal[key]);
    }

    if (reader) {
      for (const key of ['inventorySha256', 'rollbackInventory', 'independentReadback', 'sourceSha256'])
        check(digest(proposal[key]) && p[key] === proposal[key]);
      check(p.observedAt === proposal.observedAt && p.readBackAt === proposal.readBackAt &&
        p.validFrom <= p.observedAt && p.observedAt < p.readBackAt && p.readBackAt <= now &&
        p.sourceSha256 !== p.independentReadback);
      if (closed) {
        check(Array.isArray(p.terminalClaims) && p.terminalClaims.length > 0 && p.terminalClaims.every(digest) &&
          same(p.terminalClaims, proposal.terminalClaims) &&
          ['remainingDescendants','remainingSessions','preparedTransactions'].every(k=>p[k] === 0 && proposal[k] === 0) &&
          ['sqlQuietSha256','descendantClosureSha256'].every(k=>digest(p[k]) && p[k] === proposal[k]));
      }
      if (checking || drain || closed) {
        if (checking) check(!Object.hasOwn(proposal, 'drainIntentSha256') && !Object.hasOwn(p, 'drainIntentSha256'));
        else check(digest(proposal.drainIntentSha256) && p.drainIntentSha256 === proposal.drainIntentSha256);
        for (const key of ['heartbeat', 'executorSha256', 'recoveryReadySha256'])
          check(digest(proposal[key]) && p[key] === proposal[key]);
        check(p.heartbeat === binding.heartbeat && (closed || p.unknownCount === 0) &&
          same(p.readerRecovery, proposal.readerRecovery) &&
          sha(JSON.stringify(p.readerRecovery)) === p.recoveryReadySha256);
      }
    }
    if (initializing) {
      for (const key of ['stagedOperationId','stagedFleetSha256','inventorySha256','closureSha256','recoveryReadySha256',
        'legacyCheckpoint','rollbackInventory','independentReadback','initialMemberSha256'])
        check(digest(p[key]) && p[key] === proposal[key]);
      check(p.stagedOperationId !== operationId && p.closureSha256 === binding.closureSha256 &&
        !Object.hasOwn(binding,'completed') && (completing ? same(p.completed,proposal.completed) &&
          p.completed.generation === 1 && p.completed.installation === binding.installation &&
          p.completed.operationId !== operationId && p.completed.recoveryReference !== p.legacyCheckpoint &&
          [p.completed.operationId,p.completed.recoveryReference,p.completed.journalAnchor].every(digest)
          : !Object.hasOwn(p,'completed')));
    }
    if (staged) check(digest(p.stagedFleetSha256) && !Object.hasOwn(binding,'stagedFleetSha256') &&
      p.stagedFleetSha256 === proposal.stagedFleetSha256);
    if (prepare || stage) {
      for (const key of ['initialMemberSha256', 'inventorySha256', 'closureSha256', 'recoveryReadySha256',
        'legacyCheckpoint', 'rollbackInventory', 'independentReadback']) {
        check(digest(proposal[key]) && p[key] === proposal[key]);
      }
      const evidence = p.readerRecovery;
      check((prepare || digest(binding.workerReference)) && p.closureSha256 === binding.closureSha256 &&
        same(evidence, proposal.readerRecovery) && evidence.format === 'sabalan-biometric-reader-recovery/v1' &&
        digest(evidence.workerDefinitionSha256) && sha(JSON.stringify(evidence)) === p.recoveryReadySha256 &&
        evidence.inventorySha256 === p.inventorySha256 && evidence.rollbackInventory === p.rollbackInventory &&
        evidence.rollbackReleaseSetSha256 === rollbackReleaseSetSha256);
    }
  } catch {
    throw failure();
  }
}
