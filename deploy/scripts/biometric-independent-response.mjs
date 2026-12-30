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
    const stage = binding.command === 'installation-stage';
    const drain = binding.command === 'installation-drain';
    const checking = binding.command === 'installation-drain-check';
    const reader = checking || drain || binding.command === 'installation-inventory';
    check(kind === 'installation-gate' && (stage || reader || binding.command === 'installation-preflight') &&
      binding.phase === (stage ? 'MUTATION_STARTED' : reader ? 'TRAFFIC_BLOCKED' : 'PREFLIGHT') &&
      [operationId, proposal.policySha256, proposal.sourceSha256, binding.approvalSha256,
        binding.maintenanceSha256, binding.installationRequestSha256, recoveryHandoff].every(digest) &&
      binding.rollbackReleaseSetSha256 === rollbackReleaseSetSha256 &&
      (stage || reader ? digest(rollbackReleaseSetSha256) : rollbackReleaseSetSha256 === null));
    const {format, kind: requestedKind, operationId: requestedId, ...fields} = document(request);
    check(format === 'sabalan-biometric-review/v1' && requestedKind === kind && requestedId === operationId &&
      same(fields, binding) && sha(request) === proposal.requestSha256 &&
      request.equals(Buffer.from(JSON.stringify({format, kind, operationId, ...binding}) + '\n')));

    const envelope = document(response);
    const payload = decode(envelope.payload, 45000);
    const signature = decode(envelope.signature, 64);
    check(signature.length === 64 && verify(null, Buffer.concat([domain, payload]), publicKey, signature));
    const signed = document(payload);
    const p = signed.proof;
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
      if (checking || drain) {
        if (checking) check(!Object.hasOwn(proposal, 'drainIntentSha256') && !Object.hasOwn(p, 'drainIntentSha256'));
        else check(digest(proposal.drainIntentSha256) && p.drainIntentSha256 === proposal.drainIntentSha256);
        for (const key of ['heartbeat', 'executorSha256', 'recoveryReadySha256'])
          check(digest(proposal[key]) && p[key] === proposal[key]);
        check(p.heartbeat === binding.heartbeat && p.unknownCount === 0 &&
          same(p.readerRecovery, proposal.readerRecovery) &&
          sha(JSON.stringify(p.readerRecovery)) === p.recoveryReadySha256);
      }
    }
    if (stage) {
      for (const key of ['initialMemberSha256', 'inventorySha256', 'closureSha256', 'recoveryReadySha256',
        'legacyCheckpoint', 'rollbackInventory', 'independentReadback']) {
        check(digest(proposal[key]) && p[key] === proposal[key]);
      }
      const evidence = p.readerRecovery;
      check(digest(binding.workerReference) && p.closureSha256 === binding.closureSha256 &&
        same(evidence, proposal.readerRecovery) && evidence.format === 'sabalan-biometric-reader-recovery/v1' &&
        digest(evidence.workerDefinitionSha256) && sha(JSON.stringify(evidence)) === p.recoveryReadySha256 &&
        evidence.inventorySha256 === p.inventorySha256 && evidence.rollbackInventory === p.rollbackInventory &&
        evidence.rollbackReleaseSetSha256 === rollbackReleaseSetSha256);
    }
  } catch {
    throw failure();
  }
}
