import { parseCanonicalProductGraph, type CanonicalProductGraph } from '@sabalanerp/contract-product-graph';
import { canonicalHash, InquiryIdentitySchema, PartnerTechnicalDraftSchema, PartnerTechnicalSavedViewSchema,
  type InquiryIdentity, type PartnerTechnicalDraft, type PartnerTechnicalSavedView } from '@sabalanerp/partner-sales-contracts';
import { technicalRecoveryJson } from './technicalRecovery';

import type { ResolvedTechnicalService } from './technicalServices';

export interface TechnicalSavedSnapshot {
  version: 1; sessionId: string; view: PartnerTechnicalSavedView; draft: PartnerTechnicalDraft;
  graph: CanonicalProductGraph; context: unknown;
  serviceRows?: ResolvedTechnicalService[];
  identities: { productRowId: string; identity: InquiryIdentity }[];
}

export function decodeTechnicalSaveOutcome(value: unknown): { version: 1; sessionId: string; recoveryRevision: number } | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(key => !['version', 'sessionId', 'recoveryRevision'].includes(key)) ||
      record.version !== 1 || typeof record.sessionId !== 'string' || !record.sessionId ||
      typeof record.recoveryRevision !== 'number' || !Number.isSafeInteger(record.recoveryRevision) || record.recoveryRevision < 1) return undefined;
  return { version: 1, sessionId: record.sessionId, recoveryRevision: record.recoveryRevision };
}

/** Private recovery evidence, not a public DTO. Hash is corruption detection;
 * authenticity still comes from the owning transaction and protected journal. */
export async function encodeTechnicalSavedSnapshot(value: TechnicalSavedSnapshot) {
  const payload = technicalRecoveryJson(value);
  return { payload, integrityHash: await canonicalHash(payload) };
}

export async function decodeTechnicalSavedSnapshot(value: unknown): Promise<TechnicalSavedSnapshot | undefined> {
  try {
    const envelope = value as { payload: TechnicalSavedSnapshot; integrityHash: string };
    if (!envelope || Object.keys(envelope).some(key => !['payload', 'integrityHash'].includes(key)) ||
        await canonicalHash(envelope.payload) !== envelope.integrityHash) return undefined;
    const payload = envelope.payload;
    if (payload.version !== 1 || typeof payload.sessionId !== 'string' || !payload.sessionId ||
        !Array.isArray(payload.identities)) return undefined;
    const draft = PartnerTechnicalDraftSchema.parse(payload.draft);
    const graph = parseCanonicalProductGraph(payload.graph);
    const graphHash = await canonicalHash({ purpose: 'PARTNER_CASE_GRAPH', schemaVersion: 1, graph });
    const rawView = payload.view as PartnerTechnicalSavedView & { graphHash?: string };
    // Pre-1.7 snapshots are retained immutable evidence. Their envelope hash is
    // verified above, then the newly public graph hash is deterministically
    // projected from the exact retained graph rather than rewriting history.
    const view = PartnerTechnicalSavedViewSchema.parse({ ...rawView, graphHash: rawView.graphHash ?? graphHash });
    if (view.graphHash !== graphHash) return undefined;
    const identities = payload.identities.map(item => ({ productRowId: item.productRowId, identity: InquiryIdentitySchema.parse(item.identity) }));
    const rowIds = new Set(view.rows.map(item => item.configurationRef.productRowId));
    const identityIds = new Set(identities.map(item => item.productRowId));
    if (draft.inputRevision !== view.inputRevision || graph.rows.length !== view.rows.length || identities.length < graph.rows.length ||
        identityIds.size !== identities.length ||
        graph.rows.some(row => !rowIds.has(row.productRowId) || !identityIds.has(row.productRowId)) ||
        (view.pricingSubjects ?? []).some(subject => !identityIds.has(subject.configurationRef.productRowId))) return undefined;
    if (JSON.stringify((payload.serviceRows ?? []).map(({serviceRowId, quantity, unit}) => ({serviceRowId, quantity, unit}))) !== JSON.stringify(view.serviceRows ?? [])) return undefined;
    return { version: 1, sessionId: payload.sessionId, view, draft, graph, context: payload.context, identities, ...(payload.serviceRows ? { serviceRows: payload.serviceRows } : {}) };
  } catch { return undefined; }
}

/** Presentation readers tolerate corrupt candidates; owning save/read gates
 * retain their separate, strict history validation. */
export async function latestTechnicalSavedSnapshot(records: readonly unknown[]) {
  // An untrusted hint only orders candidate work. Authority and all envelope,
  // graph, identity and view integrity checks remain in the full decoder.
  const candidates = records.map(record => ({ record, revision: savedRevisionHint(record) }))
    .filter((candidate): candidate is { record: unknown; revision: number } => candidate.revision !== undefined)
    .sort((a, b) => b.revision - a.revision);
  for (const { record } of candidates) {
    const candidate = await decodeTechnicalSavedSnapshot(record);
    if (candidate) return candidate;
  }
  return undefined;
}

export async function technicalSavedSnapshotAtRevision(records: readonly unknown[], revision: number) {
  // The existing approval matcher chooses the last valid matching candidate.
  for (let index = records.length - 1; index >= 0; index--) {
    if (savedRevisionHint(records[index]) !== revision) continue;
    const candidate = await decodeTechnicalSavedSnapshot(records[index]);
    if (candidate?.view.recoveryRevision === revision) return candidate;
  }
  return undefined;
}

function savedRevisionHint(value: unknown): number | undefined {
  try {
    const revision = (value as { payload?: { view?: { recoveryRevision?: unknown } } } | null)
      ?.payload?.view?.recoveryRevision;
    return typeof revision === 'number' && Number.isSafeInteger(revision) && revision > 0 ? revision : undefined;
  } catch { return undefined; }
}
