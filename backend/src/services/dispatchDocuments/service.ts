import { createHash, randomUUID } from 'node:crypto';
import type { DispatchArtifactPublisher, DispatchDocumentKind, PublishedDispatchArtifact } from './contracts';
import type {
  CandidateDecisionResult,
  DispatchArtifactStorage,
  DispatchDocumentAccessPolicy,
  DispatchDocumentRepository,
  DispatchDocumentSourceReader,
  DispatchIntegrityIncidentReporter,
  IssuedWaybill,
  PrimaryBundleIdentity,
  PrimaryBundleSource,
} from './ports';
import { prepareDispatchArtifact, type PreparedDispatchArtifact } from './artifactPreparation';

export class DispatchDocumentValidationError extends Error {}
export class DispatchDocumentAuthorizationError extends Error {}
export class DispatchDocumentConflictError extends Error {}
export class DispatchDocumentEvidenceConflictError extends DispatchDocumentConflictError {}
export class DispatchDocumentIntegrityError extends Error {}
class DispatchWaybillReprintError extends DispatchDocumentConflictError {
  constructor(readonly cause: unknown) {
    super('نسخهٔ بازچاپ بارنامه آماده نشد.');
  }
}
export class DispatchDocumentNotAvailableError extends Error {
  constructor() { super('Dispatch document is not available.'); }
}

type Dependencies = {
  repository: DispatchDocumentRepository;
  storage: DispatchArtifactStorage;
  sourceReader: DispatchDocumentSourceReader;
  publisher: DispatchArtifactPublisher;
  access: DispatchDocumentAccessPolicy;
  incidents: DispatchIntegrityIncidentReporter;
  reprintWaybill?: (artifact: PublishedDispatchArtifact) => Promise<Uint8Array | undefined>;
  id?: () => string;
  now?: () => Date;
};

const required = (value: unknown, name: string) => {
  const normalized = String(value ?? '').trim();
  if (!normalized) throw new DispatchDocumentValidationError(`${name} is required.`);
  return normalized;
};
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, canonical(item)])) : value;
const intentFingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const ensureOpaqueStorageKey = (value: string) => {
  if (!/^dispatch-documents\/[A-Za-z0-9_-]+\.pdf$/.test(value)) {
    throw new DispatchDocumentValidationError('Artifact storage key must be opaque and relative.');
  }
};
const orderedKinds = (kinds: DispatchDocumentKind[]) => [...new Set(kinds)].sort((left, right) => {
  const order: Record<DispatchDocumentKind, number> = { WAYBILL: 0, STATEMENT: 1, STATEMENT_ADJUSTMENT: 2 };
  return order[left] - order[right];
});
const assertRenderSourceConsistency = (source: PrimaryBundleSource) => {
  const priced = source.pricedAllocation;
  const statement = source.statement.payload;
  if (priced.currency !== statement.currency
    || priced.totals.grossAmount !== statement.grossAmount
    || priced.totals.discountAmount !== statement.allocatedDiscount
    || priced.totals.netAmount !== statement.netAmount) {
    throw new DispatchDocumentConflictError('Statement totals do not match the bound priced-allocation ledger.');
  }
  if (priced.sourceKind === 'PARTNER_CASE') {
    if (!('sourceKind' in statement) || !('sourceKind' in source.waybill.payload)) {
      throw new DispatchDocumentConflictError('Partner dispatch documents require Partner-owned render sources.');
    }
    const sort = <T extends { productRowId: string }>(lines: T[]) => [...lines]
      .sort((left, right) => left.productRowId.localeCompare(right.productRowId));
    const pricedLines = sort(priced.lines).map(line => ({ productRowId: line.productRowId, unit: line.unit,
      quantity: line.quantity, grossAmount: line.grossAmount, allocatedDiscount: line.discountAmount, netAmount: line.netAmount }));
    const statementLines = sort(statement.lines).map(line => ({ productRowId: line.productRowId, unit: line.unit,
      quantity: line.quantity, grossAmount: line.grossAmount, allocatedDiscount: line.allocatedDiscount, netAmount: line.netAmount }));
    const waybillLines = sort(source.waybill.payload.lines).map(line => ({ productRowId: line.productRowId,
      unit: line.unit, quantity: line.quantity }));
    const quantities = pricedLines.map(({ grossAmount: _gross, allocatedDiscount: _discount, netAmount: _net, ...line }) => line);
    if (JSON.stringify(pricedLines) !== JSON.stringify(statementLines) || JSON.stringify(quantities) !== JSON.stringify(waybillLines)) {
      throw new DispatchDocumentConflictError('Rendered Partner bundle rows do not match the bound priced-allocation ledger.');
    }
    const leakedKeys = new Set(['grossAmount', 'allocatedDiscount', 'discountAmount', 'netAmount', 'currency',
      'wholesaleUnitPrice', 'financialApprovalEvidenceId', 'sourceFinancialRecordId', 'internalRecordId', 'contractItemId']);
    const containsLeak = (value: unknown): boolean => Array.isArray(value) ? value.some(containsLeak)
      : Boolean(value && typeof value === 'object' && Object.entries(value as Record<string, unknown>)
        .some(([key, child]) => leakedKeys.has(key) || containsLeak(child)));
    if (containsLeak(source.waybill.payload)) {
      throw new DispatchDocumentConflictError('Partner customer waybill contains internal wholesale evidence.');
    }
    return;
  }
  if ('sourceKind' in statement || 'sourceKind' in source.waybill.payload) {
    throw new DispatchDocumentConflictError('Ordinary dispatch documents cannot use a Partner render source.');
  }
  const pricedLines = [...priced.lines].sort((left, right) => `${left.contractId}:${left.contractItemId}:${left.productRowId}`.localeCompare(`${right.contractId}:${right.contractItemId}:${right.productRowId}`));
  const statementLines = statement.contracts.flatMap(group => group.lines.map(line => ({ contractId: group.contractId, ...line })))
    .sort((left, right) => `${left.contractId}:${left.contractItemId}:${left.productRowId}`.localeCompare(`${right.contractId}:${right.contractItemId}:${right.productRowId}`));
  const waybillLines = source.waybill.payload.contracts.flatMap(group => group.lines.map(line => ({ contractId: group.contractId, ...line })))
    .sort((left, right) => `${left.contractId}:${left.contractItemId}:${left.productRowId}`.localeCompare(`${right.contractId}:${right.contractItemId}:${right.productRowId}`));
  const normalizePriced = pricedLines.map(line => ({ contractId: line.contractId, contractItemId: line.contractItemId,
    productRowId: line.productRowId, unit: line.unit, quantity: line.quantity, grossAmount: line.grossAmount,
    allocatedDiscount: line.discountAmount, netAmount: line.netAmount }));
  const normalizeStatement = statementLines.map(line => ({ contractId: line.contractId, contractItemId: line.contractItemId,
    productRowId: line.productRowId, unit: line.unit, quantity: line.quantity, grossAmount: line.grossAmount,
    allocatedDiscount: line.allocatedDiscount, netAmount: line.netAmount }));
  const normalizeWaybill = waybillLines.map(line => ({ contractId: line.contractId, contractItemId: line.contractItemId,
    productRowId: line.productRowId, unit: line.unit, quantity: line.quantity }));
  const pricedQuantities = normalizePriced.map(({ grossAmount: _gross, allocatedDiscount: _discount, netAmount: _net, ...line }) => line);
  if (JSON.stringify(normalizePriced) !== JSON.stringify(normalizeStatement)
    || JSON.stringify(pricedQuantities) !== JSON.stringify(normalizeWaybill)) {
    throw new DispatchDocumentConflictError('Rendered bundle rows do not match the bound priced-allocation ledger.');
  }
};

export const createDispatchDocuments = (dependencies: Dependencies) => {
  const id = dependencies.id ?? randomUUID;
  const now = dependencies.now ?? (() => new Date());

  const identity = async (): Promise<PrimaryBundleIdentity> => ({
    waybillId: id(),
    waybillDocumentId: id(),
    statementDocumentId: id(),
    number: await dependencies.repository.allocateWaybillNumber(),
    issuedAt: now().toISOString(),
  });

  const publish = async (source: PrimaryBundleSource, root: PrimaryBundleIdentity, actorId: string) => {
    if (source.waybill.kind !== 'WAYBILL' || source.statement.kind !== 'STATEMENT'
      || source.waybill.waybillNumber !== root.number || source.statement.waybillNumber !== root.number) {
      throw new DispatchDocumentConflictError('Dispatch document source does not match the reserved waybill identity.');
    }
    assertRenderSourceConsistency(source);
    const prepared: PreparedDispatchArtifact[] = [];
    try {
      for (const renderInput of [source.waybill, source.statement]) {
        prepared.push(await prepareDispatchArtifact({ publisher: dependencies.publisher, storage: dependencies.storage,
          id, now: () => new Date(root.issuedAt) }, renderInput));
      }
    } catch (error) {
      await Promise.all(prepared.map(artifact => dependencies.storage.discard?.(artifact.storageKey)));
      throw error;
    }
    const artifacts: PublishedDispatchArtifact[] = prepared.map(artifact => ({ ...artifact, waybillId: root.waybillId,
      adjustmentSequence: null, generatorVersion: source.provenance.generatorVersion,
      sourceVersionIdentities: source.provenance.sourceVersionIdentities }));
    if (artifacts.length !== 2) throw new DispatchDocumentIntegrityError('Primary dispatch bundle is incomplete.');
    void actorId;
    return artifacts;
  };

  const discard = async (artifacts: PublishedDispatchArtifact[]) => {
    await Promise.all(artifacts.map(artifact => dependencies.storage.discard?.(artifact.storageKey)));
  };

  const decideCandidate = async (input: {
    candidateId: string;
    action: 'ACCEPT' | 'REJECT' | 'RETURN';
    reason?: string;
    idempotencyKey: string;
    actorId: string;
    correlationId?: string;
    authority?: unknown;
  }): Promise<CandidateDecisionResult> => {
    const candidateId = required(input.candidateId, 'candidateId');
    const idempotencyKey = required(input.idempotencyKey, 'idempotencyKey');
    const actorId = required(input.actorId, 'actorId');
    const command = input.action === 'ACCEPT' ? 'ACCEPT_AND_ISSUE' as const : 'REJECT' as const;
    const fingerprint = intentFingerprint({ command, candidateId, action: input.action, reason: input.reason?.trim() || null });
    const correlationId = input.correlationId?.trim() || id();
    const prior = await dependencies.repository.findCommandResult({ scope: 'CANDIDATE', scopeId: candidateId, idempotencyKey,
      command, intentFingerprint: fingerprint, actorId, correlationId,
      sellerDelegation: (input.authority as { sellerDelegation?: boolean } | undefined)?.sellerDelegation === true });
    if (prior) return prior as CandidateDecisionResult;
    if (input.action !== 'ACCEPT') {
      if (!['REJECT', 'RETURN'].includes(input.action)) throw new DispatchDocumentValidationError('Unsupported candidate action.');
      return dependencies.repository.rejectCandidate({ candidateId, action: input.action as 'REJECT' | 'RETURN',
        reason: required(input.reason, 'reason'), idempotencyKey, actorId, correlationId, intentFingerprint: fingerprint });
    }
    const root = await identity();
    let source;
    try {
      source = await dependencies.sourceReader.readPrimaryBundle({ candidateId, waybill: root });
    } catch (error) {
      if (!(error instanceof DispatchDocumentEvidenceConflictError)) throw error;
      if ((input.authority as { sellerDelegation?: boolean } | undefined)?.sellerDelegation) throw error;
      return dependencies.repository.recordEvidenceConflict({ candidateId, reason: error.message, idempotencyKey,
        actorId, correlationId, intentFingerprint: fingerprint });
    }
    if (source.candidateId !== candidateId) throw new DispatchDocumentConflictError('Dispatch source candidate changed.');
    const artifacts = await publish(source, root, actorId);
    const waybill: IssuedWaybill = { id: root.waybillId, number: root.number, status: 'ISSUED', issuedAt: root.issuedAt, replacesWaybillId: null };
    try {
      const result = await dependencies.repository.acceptAndIssue({ candidateId, allocationRevisionId: source.allocationRevisionId,
        expectedSourceIntegrityHash: source.sourceIntegrityHash, waybillSnapshot: source.waybillSnapshot,
        waybill, artifacts, idempotencyKey, actorId, correlationId, authority: input.authority, intentFingerprint: fingerprint });
      if (result.waybill?.id !== waybill.id) await discard(artifacts);
      return result;
    } catch (error) {
      // Unknown repository failures can be an acknowledgement loss after a
      // successful COMMIT. Keep those bytes for durable-command recovery and
      // reconciliation; only this typed denial proves artifact metadata did not
      // commit and permits immediate removal.
      if (error instanceof DispatchDocumentAuthorizationError) await discard(artifacts);
      throw error;
    }
  };

  const voidWaybill = async (input: { waybillId: string; expectedInvoiceId?: string | null; reason: string; idempotencyKey: string; actorId: string; correlationId?: string; authority?: unknown }) => {
    const waybillId = required(input.waybillId, 'waybillId');
    const idempotencyKey = required(input.idempotencyKey, 'idempotencyKey');
    const actorId = required(input.actorId, 'actorId');
    const correlationId = input.correlationId?.trim() || id();
    const fingerprint = intentFingerprint({ command: 'VOID', waybillId, ...(input.expectedInvoiceId === undefined ? {} : { expectedInvoiceId: input.expectedInvoiceId }), reason: input.reason?.trim() || null, authority: input.authority ?? {} });
    const prior = await dependencies.repository.findCommandResult({ scope: 'WAYBILL', scopeId: waybillId, idempotencyKey,
      command: 'VOID', intentFingerprint: fingerprint, actorId, correlationId });
    if (prior) return prior;
    return dependencies.repository.voidWaybill({ waybillId, expectedInvoiceId: input.expectedInvoiceId, reason: required(input.reason, 'reason'), idempotencyKey,
      actorId, correlationId, authority: input.authority ?? {},
      intentFingerprint: fingerprint });
  };

  const replaceWaybill = async (input: { waybillId: string; reason: string; idempotencyKey: string; actorId: string; correlationId?: string; authority?: unknown }) => {
    const waybillId = required(input.waybillId, 'waybillId');
    const idempotencyKey = required(input.idempotencyKey, 'idempotencyKey');
    const actorId = required(input.actorId, 'actorId');
    const correlationId = input.correlationId?.trim() || id();
    const fingerprint = intentFingerprint({ command: 'REPLACE', waybillId, reason: input.reason?.trim() || null, authority: input.authority ?? {} });
    const prior = await dependencies.repository.findCommandResult({ scope: 'WAYBILL', scopeId: waybillId, idempotencyKey,
      command: 'REPLACE', intentFingerprint: fingerprint, actorId, correlationId });
    if (prior) return prior;
    const root = await identity();
    const source = await dependencies.sourceReader.readReplacementBundle({ waybillId, replacement: root });
    if (source.predecessorWaybillId !== waybillId) throw new DispatchDocumentConflictError('Replacement source changed.');
    const artifacts = await publish(source, root, actorId);
    const replacement: IssuedWaybill = { id: root.waybillId, number: root.number, status: 'ISSUED', issuedAt: root.issuedAt, replacesWaybillId: waybillId };
    try {
      const result = await dependencies.repository.replaceWaybill({ waybillId, allocationRevisionId: source.allocationRevisionId,
        expectedSourceIntegrityHash: source.sourceIntegrityHash, waybillSnapshot: source.waybillSnapshot,
        replacement, artifacts, reason: required(input.reason, 'reason'), idempotencyKey,
        actorId, correlationId, authority: input.authority ?? {}, intentFingerprint: fingerprint }) as any;
      if (result?.replacement?.id !== replacement.id) await discard(artifacts);
      return result;
    } catch (error) {
      if (error instanceof DispatchDocumentAuthorizationError) await discard(artifacts);
      throw error;
    }
  };

  const assertAccess = async (actorId: string, waybillId: string) => {
    if (!await dependencies.access.canReadWaybill({ actorId, waybillId })) throw new DispatchDocumentNotAvailableError();
  };
  const verifiedBytes = async (artifact: PublishedDispatchArtifact) => {
    ensureOpaqueStorageKey(artifact.storageKey);
    const bytes = await dependencies.storage.read(artifact.storageKey);
    if (!bytes || bytes.byteLength !== artifact.byteLength || digest(bytes) !== artifact.sha256) {
      throw new DispatchDocumentIntegrityError('Dispatch artifact integrity verification failed.');
    }
    return bytes;
  };
  const handoffDocument = async (artifact: PublishedDispatchArtifact, original = false) => {
    const bytes = await verifiedBytes(artifact);
    if (original || artifact.kind !== 'WAYBILL' || !dependencies.reprintWaybill) return { artifact, bytes };
    try {
      const rendered = await dependencies.reprintWaybill(artifact);
      if (!rendered) return { artifact, bytes };
      return { artifact: { ...artifact, byteLength: rendered.byteLength, sha256: digest(rendered) }, bytes: rendered };
    } catch (error) {
      throw new DispatchWaybillReprintError(error);
    }
  };

  // Internal integrity checks do not represent a document handoff to a user.
  const verifyArtifactForIssuance = async (input: { artifactId: string; waybillId: string; actorId: string; correlationId: string }) => {
    const actorId = required(input.actorId, 'actorId');
    const waybillId = required(input.waybillId, 'waybillId');
    const artifactId = required(input.artifactId, 'artifactId');
    const correlationId = required(input.correlationId, 'correlationId');
    await assertAccess(actorId, waybillId);
    const artifact = await dependencies.repository.getArtifact({ artifactId, waybillId });
    if (!artifact || !await dependencies.access.canReadDocuments({ actorId, waybillId, kinds: [artifact.kind] })) {
      throw new DispatchDocumentNotAvailableError();
    }
    try {
      await verifiedBytes(artifact);
    } catch (error) {
      await dependencies.incidents.report({ waybillId, artifactId, actorId, correlationId,
        failureCode: 'ARTIFACT_INTEGRITY_FAILURE', evidence: { expectedSha256: artifact.sha256,
          expectedByteLength: artifact.byteLength, storageKey: artifact.storageKey } });
      throw error;
    }
  };

  const retrieveArtifact = async (input: { artifactId: string; waybillId: string; actorId: string; correlationId: string; original?: boolean }) => {
    await assertAccess(required(input.actorId, 'actorId'), required(input.waybillId, 'waybillId'));
    const retrievalFingerprint = intentFingerprint({ command: 'RETRIEVE', waybillId: input.waybillId,
      artifactId: input.artifactId, ...(input.original ? { original: true } : {}) });
    const attemptId = id();
    const stored = await dependencies.repository.getArtifact({ artifactId: required(input.artifactId, 'artifactId'), waybillId: input.waybillId });
    if (!stored) {
      await dependencies.repository.recordRetrieval({ waybillId: input.waybillId, artifact: null,
        requestedArtifactId: input.artifactId, attemptId,
        actorId: input.actorId, correlationId: input.correlationId, status: 'FAILED', failureCode: 'ARTIFACT_NOT_AVAILABLE',
        intentFingerprint: retrievalFingerprint });
      throw new DispatchDocumentNotAvailableError();
    }
    if (!await dependencies.access.canReadDocuments({ actorId: input.actorId, waybillId: input.waybillId,
      kinds: [stored.kind] })) throw new DispatchDocumentNotAvailableError();
    try {
      const { bytes, artifact } = await handoffDocument(stored, input.original);
      let completion: 'PENDING' | 'SUCCEEDED' | 'FAILED' = 'PENDING';
      return { artifact, bytes, complete: {
        succeeded: async () => { if (completion !== 'PENDING') return; completion = 'SUCCEEDED';
          await dependencies.repository.recordRetrieval({ waybillId: input.waybillId, artifact,
            requestedArtifactId: artifact.id, attemptId, actorId: input.actorId,
            correlationId: input.correlationId, status: 'SUCCEEDED', intentFingerprint: retrievalFingerprint }); },
        failed: async (failureCode = 'BYTE_HANDOFF_FAILED') => { if (completion !== 'PENDING') return; completion = 'FAILED';
          await dependencies.repository.recordRetrieval({ waybillId: input.waybillId, artifact,
            requestedArtifactId: artifact.id, attemptId, actorId: input.actorId,
            correlationId: input.correlationId, status: 'FAILED', failureCode, intentFingerprint: retrievalFingerprint }); },
      } };
    } catch (error) {
      const integrityFailure = !(error instanceof DispatchWaybillReprintError);
      await dependencies.repository.recordRetrieval({ waybillId: input.waybillId, artifact: stored, requestedArtifactId: stored.id,
        attemptId, actorId: input.actorId, correlationId: required(input.correlationId, 'correlationId'),
        status: 'FAILED', failureCode: integrityFailure ? 'ARTIFACT_INTEGRITY_FAILURE' : 'WAYBILL_REPRINT_FAILED', intentFingerprint: retrievalFingerprint });
      if (integrityFailure) await dependencies.incidents.report({ waybillId: input.waybillId, artifactId: stored.id, actorId: input.actorId,
        correlationId: input.correlationId, failureCode: 'ARTIFACT_INTEGRITY_FAILURE',
        evidence: { expectedSha256: stored.sha256, expectedByteLength: stored.byteLength, storageKey: stored.storageKey } });
      throw error;
    }
  };

  const printHandoff = async (input: { waybillId: string; kinds: DispatchDocumentKind[]; idempotencyKey: string; actorId: string; correlationId: string }) => {
    await assertAccess(required(input.actorId, 'actorId'), required(input.waybillId, 'waybillId'));
    const kinds = orderedKinds(input.kinds);
    if (!kinds.length) throw new DispatchDocumentValidationError('At least one document kind is required.');
    if (!await dependencies.access.canReadDocuments({ actorId: input.actorId, waybillId: input.waybillId, kinds })) {
      throw new DispatchDocumentNotAvailableError();
    }
    const operationIdempotencyKey = required(input.idempotencyKey, 'idempotencyKey');
    const attemptId = required(input.correlationId, 'correlationId');
    const fingerprint = intentFingerprint({ command: 'PRINT_HANDOFF', waybillId: input.waybillId, kinds });
    const prior = await dependencies.repository.findCommandResult({ scope: 'PRINT_HANDOFF', scopeId: input.waybillId,
      idempotencyKey: operationIdempotencyKey, command: 'PRINT_HANDOFF', intentFingerprint: fingerprint }) as { kinds?: DispatchDocumentKind[] } | null;
    if (prior?.kinds && JSON.stringify(orderedKinds(prior.kinds)) !== JSON.stringify(kinds)) {
      throw new DispatchDocumentConflictError('The print idempotency key was already used for another document set.');
    }
    const artifacts = await dependencies.repository.getPrintableArtifacts({ waybillId: input.waybillId, kinds });
    const availableKinds = new Set(artifacts.map(artifact => artifact.kind));
    if (kinds.some(kind => !availableKinds.has(kind)) || artifacts.some(artifact => !kinds.includes(artifact.kind))) {
      await dependencies.repository.recordPrintHandoff({ waybillId: input.waybillId, operationIdempotencyKey,
        attemptId, correlationId: input.correlationId, actorId: input.actorId, kinds, status: 'FAILED', artifacts,
        failureCode: 'ARTIFACT_METADATA_MISSING', intentFingerprint: fingerprint });
      if (await dependencies.repository.isRequiredArtifactMetadataMissing({ waybillId: input.waybillId, kinds })) {
        await dependencies.incidents.report({ waybillId: input.waybillId, artifactId: null, actorId: input.actorId,
          correlationId: input.correlationId, failureCode: 'ARTIFACT_METADATA_MISSING',
          evidence: { requestedKinds: kinds, availableKinds: [...availableKinds] } });
      }
      throw new DispatchDocumentIntegrityError('Requested dispatch bundle is incomplete.');
    }
    try {
      const documents: Array<{ artifact: PublishedDispatchArtifact; bytes: Uint8Array }> = [];
      for (const artifact of artifacts) documents.push(await handoffDocument(artifact));
      const deliveredArtifacts = documents.map(document => document.artifact);
      let completion: 'PENDING' | 'SUCCEEDED' | 'FAILED' = 'PENDING';
      return { documents, complete: {
        succeeded: async () => {
          if (completion !== 'PENDING') return;
          completion = 'SUCCEEDED';
          await dependencies.repository.recordPrintHandoff({ waybillId: input.waybillId, operationIdempotencyKey,
            attemptId, correlationId: input.correlationId, actorId: input.actorId, kinds, status: 'SUCCEEDED', artifacts: deliveredArtifacts,
            intentFingerprint: fingerprint });
        },
        failed: async (failureCode = 'BYTE_HANDOFF_FAILED') => {
          if (completion !== 'PENDING') return;
          completion = 'FAILED';
          await dependencies.repository.recordPrintHandoff({ waybillId: input.waybillId, operationIdempotencyKey,
            attemptId, correlationId: input.correlationId, actorId: input.actorId, kinds, status: 'FAILED', artifacts, failureCode,
            intentFingerprint: fingerprint });
        },
      } };
    } catch (error) {
      const integrityFailure = !(error instanceof DispatchWaybillReprintError);
      await dependencies.repository.recordPrintHandoff({ waybillId: input.waybillId, operationIdempotencyKey,
        attemptId, correlationId: input.correlationId, actorId: input.actorId, kinds, status: 'FAILED', artifacts,
        failureCode: integrityFailure ? 'ARTIFACT_INTEGRITY_FAILURE' : 'WAYBILL_REPRINT_FAILED', intentFingerprint: fingerprint });
      if (integrityFailure) for (const artifact of artifacts) await dependencies.incidents.report({ waybillId: input.waybillId,
        artifactId: artifact.id, actorId: input.actorId, correlationId: input.correlationId,
        failureCode: 'ARTIFACT_INTEGRITY_FAILURE', evidence: { expectedSha256: artifact.sha256,
          expectedByteLength: artifact.byteLength, storageKey: artifact.storageKey } });
      throw error;
    }
  };

  const getCombinedReadModel = async (input: { candidateId: string; waybillId?: string; actorId: string }) => {
    const actorId = required(input.actorId, 'actorId');
    const waybillId = input.waybillId?.trim() || undefined;
    if (waybillId) await assertAccess(actorId, waybillId);
    else if (!await dependencies.access.canReadCandidate({ actorId })) throw new DispatchDocumentNotAvailableError();
    if (!await dependencies.access.canReadDocuments({ actorId, waybillId, candidateId: input.candidateId,
      kinds: ['WAYBILL', 'STATEMENT', 'STATEMENT_ADJUSTMENT'] })) throw new DispatchDocumentNotAvailableError();
    const model = await dependencies.repository.getCombinedReadModel({ candidateId: required(input.candidateId, 'candidateId'),
      authorizedWaybillId: waybillId });
    if (!model) throw new DispatchDocumentNotAvailableError();
    return model;
  };

  return { decideCandidate, voidWaybill, replaceWaybill, retrieveArtifact, verifyArtifactForIssuance, printHandoff, getCombinedReadModel };
};
