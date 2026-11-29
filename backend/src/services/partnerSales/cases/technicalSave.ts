import { readContractEditSession } from '../../contractEditSessionRead';
import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { canonicalHash, InquiryIdentitySchema, PartnerTechnicalSaveSchema, PartnerTechnicalSavedReadSchema,
  PartnerTechnicalSavedViewSchema, partnerError,
  type PartnerTechnicalSavePort, type PartnerTechnicalSavedView, type PartnerTechnicalDraft, type InquiryIdentity, type Result } from '@sabalanerp/partner-sales-contracts';
import { PARTNER_TECHNICAL_RECOVERY_KIND } from '../../contractRecoveryProtection';
import { CONTRACT_EDIT_LEASE_TTL_MS, CONTRACT_CREATION_DRAFT_TTL_MS } from '../../contractEditSessionService';
import { type PartnerTechnicalGraphContext } from './technicalGraph';
import { compileOrReuseTechnicalSavedGraph } from './technicalSavedGraph';
import { technicalRecoveryLease, technicalRecoveryJson as json, technicalDraftContent,
  type PartnerTechnicalRecoveryDependencies } from './technicalRecovery';
import { encodeTechnicalSavedSnapshot, decodeTechnicalSavedSnapshot, decodeTechnicalSaveOutcome, type TechnicalSavedSnapshot } from './technicalSavedRecords';

import { resolvePartnerTechnicalServices } from './technicalServices';
import { lockPartnerOperationsControlForRead } from '../authorization/technicalRollout';

const SAVE_OPERATION = 'PARTNER_TECHNICAL_SAVE_V1';

export interface PartnerTechnicalSaveDependencies extends PartnerTechnicalRecoveryDependencies {
  /** Owner adapter must preserve frozen evidence for unchanged configuration;
   * it resolves current authorized catalog facts and exact private inquiry
   * identities. It is never supplied by transport or a Partner browser. */
  resolveEvidence(transaction: Prisma.TransactionClient, input: {
    actorId: string; recoveryId: string; draft: PartnerTechnicalDraft; previous: TechnicalSavedSnapshot | null;
  }): Promise<Result<{ context: PartnerTechnicalGraphContext; identities: { productRowId: string; identity: InquiryIdentity }[] }>>;
}

export function createPrismaPartnerTechnicalSaveService(input: {
  database: PrismaClient; actorId: string; authorize: PartnerTechnicalSaveDependencies['authorize'];
  resolveEvidence: PartnerTechnicalSaveDependencies['resolveEvidence'];
}): PartnerTechnicalSavePort {
  return createPartnerTechnicalSaveService({ ...input, transaction: work => input.database.$transaction(async tx => {
    await lockPartnerOperationsControlForRead(tx);
    return work(tx);
  }, { timeout: 20_000 }) });
}

export function createPartnerTechnicalSaveService(dependencies: PartnerTechnicalSaveDependencies): PartnerTechnicalSavePort {
  const underLease = technicalRecoveryLease(dependencies);
  return {
    async readSaved(input) {
      const parsed = PartnerTechnicalSavedReadSchema.safeParse(input);
      if (!parsed.success) return { ok: false, error: partnerError('INVALID_PAYLOAD') };
      return underLease(parsed.data, 'READ', async (_tx, session, recovery) => {
        const history = recovery?.validatedSnapshots;
        if (!Array.isArray(history)) return { ok: false, error: partnerError(history === undefined ? 'NOT_FOUND' : 'INTEGRITY_CONFLICT') };
        for (const record of history) {
          const snapshot = await decodeTechnicalSavedSnapshot(record);
          if (!snapshot || snapshot.sessionId !== session.id || snapshot.view.recoveryId !== session.draftId ||
              snapshot.view.recoveryRevision > recovery!.recoveryRevision) return { ok: false, error: partnerError('INTEGRITY_CONFLICT') };
          if (snapshot.view.recoveryRevision === parsed.data.recoveryRevision) return { ok: true, value: snapshot.view };
        }
        return { ok: false, error: partnerError('NOT_FOUND') };
      });
    },
    async save(input) {
      const parsed = PartnerTechnicalSaveSchema.safeParse(input);
      if (!parsed.success) return { ok: false, error: partnerError('INVALID_PAYLOAD') };
      const command = parsed.data;
      const payloadHash = await canonicalHash(json({ schemaVersion: 1, recoveryId: command.recoveryId,
        baseRevision: command.baseRevision, expectedRecoveryRevision: command.expectedRecoveryRevision, draft: command.draft }));
      return underLease(command, 'SAVE', async (tx, session, recovery, now) => {
        const history = recovery?.validatedSnapshots ?? [];
        if (!Array.isArray(history)) return { ok: false, error: partnerError('INTEGRITY_CONFLICT') };
        const snapshots = new Map<number, TechnicalSavedSnapshot>();
        let previous: TechnicalSavedSnapshot | null = null;
        for (const record of history) {
          const snapshot = await decodeTechnicalSavedSnapshot(record);
          if (!snapshot || snapshot.sessionId !== session.id || snapshot.view.recoveryId !== session.draftId ||
              snapshot.view.recoveryRevision > (recovery?.recoveryRevision ?? 0) ||
              snapshot.view.recoveryRevision <= (previous?.view.recoveryRevision ?? 0)) {
            return { ok: false, error: partnerError('INTEGRITY_CONFLICT') };
          }
          snapshots.set(snapshot.view.recoveryRevision, snapshot);
          previous = snapshot;
        }
        const identity = { actorId: dependencies.actorId, operation: SAVE_OPERATION,
          targetScope: session.draftId, key: command.idempotencyKey };
        const priorOutcome = await tx.partnerCommandOutcome.findUnique({ where: { actorId_operation_targetScope_key: identity } });
        if (priorOutcome) {
          if (priorOutcome.payloadHash !== payloadHash) return { ok: false, error: partnerError('IDEMPOTENCY_CONFLICT') };
          const outcome = decodeTechnicalSaveOutcome(priorOutcome.outcome);
          const snapshot = outcome && snapshots.get(outcome.recoveryRevision);
          if (outcome?.sessionId !== session.id || !snapshot) {
            return { ok: false, error: partnerError('INTEGRITY_CONFLICT') };
          }
          return { ok: true, value: { ...snapshot.view, replayed: true } };
        }
        const revision = recovery?.recoveryRevision ?? 0;
        if (revision !== command.expectedRecoveryRevision || revision === Number.MAX_SAFE_INTEGER) return { ok: false, error: partnerError('ROW_STALE') };
        // Public v1 refs have no session incarnation field. Reserve above all
        // prior validated revisions for this recovery ID, even after discard
        // and recreation by another actor. Permanent evidence contains no rows.
        const reserved = await tx.partnerCommandOutcome.findMany({ where: { operation: SAVE_OPERATION, targetScope: session.draftId }, select: { outcome: true } });
        let highestRevision = revision;
        for (const record of reserved) {
          const outcome = decodeTechnicalSaveOutcome(record.outcome);
          if (!outcome) return { ok: false, error: partnerError('INTEGRITY_CONFLICT') };
          highestRevision = Math.max(highestRevision, outcome.recoveryRevision);
        }
        if (highestRevision === Number.MAX_SAFE_INTEGER) return { ok: false, error: partnerError('ROW_STALE') };
        const savedRevision = highestRevision + 1;
        const evidence = await dependencies.resolveEvidence(tx, { actorId: dependencies.actorId, recoveryId: session.draftId,
          draft: command.draft, previous });
        if (!evidence.ok) return evidence;
        const services = await resolvePartnerTechnicalServices(tx, command.draft, previous);
        if (!services.ok) return services;
        const compiled = compileOrReuseTechnicalSavedGraph(command.draft, evidence.value.context, previous);
        if (!compiled.ok) return compiled;
        const graph = compiled.value.graph;
        const graphRows = new Map<string, typeof graph.rows[number]>(graph.rows.map(row => [row.productRowId, row]));
        if (services.value.some(service => graphRows.has(service.serviceRowId))) return { ok: false, error: partnerError('INVALID_PAYLOAD') };
        const graphHash = await canonicalHash({ purpose: 'PARTNER_CASE_GRAPH', schemaVersion: 1, graph });
        const identities = evidence.value.identities;
        const identityByRow = new Map(identities.map(item => [item.productRowId, item.identity]));
        if (identities.length < graph.rows.length || identityByRow.size !== identities.length ||
            graph.rows.some(row => !identityByRow.has(row.productRowId))) {
          return { ok: false, error: partnerError('INTEGRITY_CONFLICT') };
        }
        const previousRowIds = new Set(previous?.graph.rows.map(row => row.productRowId));
        for (const saved of snapshots.values()) {
          for (const original of saved.graph.rows) {
            const row = graphRows.get(original.productRowId);
            if (row && (!previousRowIds.has(row.productRowId) ||
                original.productType !== row.productType || original.catalogProductId !== row.catalogProductId ||
                original.parentProductRowId !== row.parentProductRowId || original.sourceProductRowId !== row.sourceProductRowId ||
                original.stairPart?.part !== row.stairPart?.part || original.stairPart?.stairSystemId !== row.stairPart?.stairSystemId)) {
              return { ok: false, error: partnerError('INTEGRITY_CONFLICT') };
            }
          }
        }
        const measures = new Map(compiled.value.measures.map(item => [item.productRowId, item]));
        const previousIdentities = new Map(previous?.identities.map(item => [item.productRowId, item.identity]));
        const rows: PartnerTechnicalSavedView['rows'] = [];
        for (const row of graph.rows) {
          const inquiry = InquiryIdentitySchema.safeParse(identityByRow.get(row.productRowId));
          const mainStoneRate = inquiry.success && inquiry.data.configuration.some(item => item.key === 'pricingSubjectHash') &&
            inquiry.data.calculationPolicyVersion === 'partner-main-stone-rate-v2' &&
            inquiry.data.roundingPolicyVersion === 'partner-main-stone-rate-v2';
          if (!inquiry.success || inquiry.data.partnerSellerId !== dependencies.actorId || inquiry.data.catalogProductId !== row.catalogProductId ||
              inquiry.data.family !== row.productType || (!mainStoneRate &&
                (inquiry.data.calculationPolicyVersion !== graph.calculationPolicy.calculation ||
                 inquiry.data.roundingPolicyVersion !== graph.calculationPolicy.rounding))) return { ok: false, error: partnerError('INTEGRITY_CONFLICT') };
          // Canonical compiler owns the quantity; the evidence producer cannot
          // replace it with a quantity inferred from a price or catalog match.
          const measure = measures.get(row.productRowId);
          if (!measure || (!mainStoneRate && measure.unit !== inquiry.data.unit)) {
            return { ok: false, error: partnerError('INTEGRITY_CONFLICT') };
          }
          const old = previousIdentities.get(row.productRowId);
          const configurationChange = !old ? 'NEW' : await canonicalHash(json(old)) === await canonicalHash(json(inquiry.data)) ? 'UNCHANGED' : 'CHANGED';
          rows.push({ configurationRef: { recoveryId: session.draftId, recoveryRevision: savedRevision, productRowId: row.productRowId },
            quantity: measure.quantity, unit: measure.unit, configurationChange });
        }
        const updatedAt = recovery && technicalDraftContent(recovery.draft) === technicalDraftContent(command.draft) ? recovery.updatedAt : now.getTime();
        const paidChildren = new Set((command.draft.dependents ?? []).flatMap(row => row.kind === 'remainder' ? [row.productRowId] : []));
        const pricingSubjects = identities.filter(identity => !paidChildren.has(identity.productRowId)).map(identity => ({ configurationRef: { recoveryId: session.draftId,
          recoveryRevision: savedRevision, productRowId: identity.productRowId },
          role: graphRows.has(identity.productRowId) ? 'PRIMARY' as const : 'ADDITIONAL_MATERIAL' as const }));
        const view = PartnerTechnicalSavedViewSchema.safeParse({ schemaVersion: 1, recoveryId: session.draftId,
          recoveryRevision: savedRevision, inputRevision: command.draft.inputRevision, graphHash,
          updatedAt: new Date(updatedAt).toISOString(), rows, pricingSubjects,
          ...(services.value.length ? { serviceRows: services.value.map(({serviceRowId, quantity, unit}) => ({serviceRowId, quantity, unit})) } : {}) });
        if (!view.success) return { ok: false, error: partnerError('INTEGRITY_CONFLICT') };
        const snapshot = await encodeTechnicalSavedSnapshot({ version: 1, sessionId: session.id, view: view.data, draft: command.draft,
          graph, context: evidence.value.context, identities, ...(services.value.length ? { serviceRows: services.value } : {}) });
        const stillAuthorized = await dependencies.authorize(tx, { actorId: dependencies.actorId, recoveryId: session.draftId, operation: 'SAVE' });
        if (!stillAuthorized.ok) return { ok: false, error: partnerError(stillAuthorized.error.code) };
        const current = await readContractEditSession(tx, session.draftId);
        const [commitClock] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
        if (!current || current.id !== session.id || current.ownerUserId !== dependencies.actorId ||
            current.browserSessionId !== command.browserSessionId || current.leaseToken !== command.leaseToken ||
            commitClock.now.getTime() - current.updatedAt.getTime() > CONTRACT_EDIT_LEASE_TTL_MS) {
          return { ok: false, error: partnerError('FORBIDDEN') };
        }
        if (recovery && commitClock.now.getTime() - recovery.updatedAt > CONTRACT_CREATION_DRAFT_TTL_MS) {
          return { ok: false, error: partnerError('STATE_CONFLICT') };
        }
        const next = { ...recovery, kind: PARTNER_TECHNICAL_RECOVERY_KIND, version: 1, recoveryRevision: savedRevision,
          updatedAt, draft: command.draft, validatedSnapshots: [...history, snapshot] };
        const expectedJson = session.recovery === null
          ? Prisma.sql`(recovery IS NULL OR recovery = 'null'::jsonb)`
          : Prisma.sql`recovery = ${JSON.stringify(session.recovery)}::jsonb`;
        const written = await tx.$executeRaw`
          UPDATE sales_contract_edit_sessions SET recovery = ${JSON.stringify(next)}::jsonb, "updatedAt" = ${commitClock.now}
          WHERE "draftId" = ${session.draftId} AND "leaseToken" = ${session.leaseToken}
            AND "baseRevision" = ${session.baseRevision} AND id = ${session.id}
            AND "contractId" IS NOT DISTINCT FROM ${session.contractId} AND ${expectedJson}
        `;
        if (written !== 1) return { ok: false, error: partnerError('ROW_STALE') };
        const receipt = { ...view.data, replayed: false };
        await tx.partnerCommandOutcome.create({ data: { id: randomUUID(), ...identity, payloadHash,
          outcome: json({ version: 1, sessionId: session.id, recoveryRevision: savedRevision }), recordedAt: commitClock.now } });
        return { ok: true, value: receipt };
      });
    },
  };
}
