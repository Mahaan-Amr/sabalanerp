import { ExactQuantityDecimal, exactQuantityText } from '../../exactQuantity';
import { Prisma } from '@prisma/client';
import { parseCanonicalProductGraph } from '@sabalanerp/contract-product-graph';
import { canonicalHash, canonicalJson, IdSchema, RevisionRefSchema, partnerError, type Result } from '@sabalanerp/partner-sales-contracts';
import { canonicalPartnerQuantity } from './lineage';
import type { PartnerLoadingSource } from './repository';
import type { createPartnerFulfillmentAdapter } from './adapter';

type AreaCalculation = { khatRas: string; pieceCount: string; plus: string; minus: string };
export type PartnerAllocationLineInput = {
  sourceKind: 'PARTNER_CASE'; productRowId: string; quantity: string; unit: string; pieceCount?: string;
  areaCalculation?: AreaCalculation;
};
const failure = (code: Parameters<typeof partnerError>[0]): Result<never> => ({ ok: false, error: partnerError(code) });

const isAreaUnit = (unit: string) => ['squareMeter', 'm2'].includes(unit);

export async function readPartnerLoadingWidths(tx: Prisma.TransactionClient, source: PartnerLoadingSource) {
  const rows = new Set(source.rows.filter(row => isAreaUnit(row.unit)).map(row => row.productRowId));
  if (!rows.size) return new Map<string, string>();
  const revision = await tx.partnerCaseRevision.findUnique({
    where: { caseId_revision: { caseId: source.owner.caseId, revision: source.owner.revision } },
    select: { graph: true, integrityHash: true },
  });
  if (!revision || revision.integrityHash !== source.owner.integrityHash) return new Map<string, string>();
  return new Map<string, string>(parseCanonicalProductGraph(revision.graph).rows.flatMap(row => {
    const width = row.commercial.requestedWidthMeters;
    return rows.has(row.productRowId) && width && new ExactQuantityDecimal(width).gt(0) ? [[row.productRowId, width]] : [];
  }));
}

function verifyAreaCalculation(value: unknown, width: string | undefined, quantity: string): AreaCalculation | undefined {
  if (!width || !value || typeof value !== 'object' || Array.isArray(value)) return;
  const { khatRas, pieceCount, plus, minus } = value as Record<string, unknown>;
  if (typeof pieceCount !== 'string' || !/^[1-9]\d{0,14}$/.test(pieceCount) ||
      typeof khatRas !== 'string' || typeof plus !== 'string' || typeof minus !== 'string') return;
  const decimal = /^\d{1,15}(?:\.\d{1,30})?$/;
  if (![khatRas, plus, minus].every(field => decimal.test(field))) return;
  const length = new ExactQuantityDecimal(khatRas);
  if (!length.gt(0) || !length.mul(pieceCount).plus(plus).minus(minus).mul(width).eq(quantity)) return;
  return { khatRas, pieceCount, plus, minus };
}

// Only carry counts consistent with the final allocation. For area orders
// the draft records (khatRas × pieces + plus − minus) × width.
export function partnerLoadedPieceCount(snapshot: Record<string, unknown>, line: { unit: string; quantity: string }, width?: string) {
  if (isAreaUnit(line.unit)) return verifyAreaCalculation(snapshot.areaCalculation, width, line.quantity)?.pieceCount;
  return typeof snapshot.loadedPieceCount === 'string' ? snapshot.loadedPieceCount : undefined;
}

/** Draft quantities are intent, not a stock reservation. The canonical
 * finalizer must recheck the selected delivery and the aggregate ledger. */
export async function buildPartnerAllocationDraftRows(tx: Prisma.TransactionClient, source: PartnerLoadingSource, lines: unknown):
Promise<Result<Array<Omit<Prisma.LogisticsAllocationDraftLineCreateManyInput, 'draftId'>>>> {
  if (!Array.isArray(lines) || !lines.length || lines.length > source.rows.length) return failure('INVALID_PAYLOAD');
  const seen = new Set<string>();
  const rows: Array<Omit<Prisma.LogisticsAllocationDraftLineCreateManyInput, 'draftId'>> = [];
  const sourceHash = await canonicalHash(source);
  let widths: Awaited<ReturnType<typeof readPartnerLoadingWidths>> | undefined;
  for (const line of lines) {
    if (!line || typeof line !== 'object' || Array.isArray(line) ||
        Object.keys(line).some(key => !['sourceKind', 'productRowId', 'quantity', 'unit', 'pieceCount', 'areaCalculation'].includes(key)) ||
        line.sourceKind !== 'PARTNER_CASE' || !IdSchema.safeParse(line.productRowId).success ||
        typeof line.quantity !== 'string' || seen.has(line.productRowId)) return failure('INVALID_PAYLOAD');
    const quantity = canonicalPartnerQuantity(line.quantity);
    const row = source.rows.find(row => row.productRowId === line.productRowId);
    if (!quantity || !row || line.unit !== row.unit) return failure('INVALID_PAYLOAD');
    if (line.pieceCount !== undefined && (typeof line.pieceCount !== 'string' ||
        !/^[1-9]\d{0,14}$/.test(line.pieceCount) || !['meter', 'm'].includes(row.unit))) return failure('INVALID_PAYLOAD');
    let areaCalculation: AreaCalculation | undefined;
    if (line.areaCalculation !== undefined) {
      if (!isAreaUnit(row.unit)) return failure('INVALID_PAYLOAD');
      widths ??= await readPartnerLoadingWidths(tx, source);
      areaCalculation = verifyAreaCalculation(line.areaCalculation, widths.get(row.productRowId), quantity);
      if (!areaCalculation) return failure('INVALID_PAYLOAD');
    }
    // The decimal storage boundary is explicit; no database rounding or overflow.
    if (quantity.split('.')[0].length > 15 || new Prisma.Decimal(quantity).gt(row.plannedQuantity)) return failure('STATE_CONFLICT');
    seen.add(line.productRowId);
    rows.push({ sourceKind: 'PARTNER_CASE', sourceContractId: null, sourceContractItemId: null, productId: null,
      partnerCaseId: source.owner.caseId, partnerCaseRevision: source.owner.revision,
      partnerIntegrityHash: source.owner.integrityHash, partnerDeliveryId: source.deliveryId,
      partnerLineageId: row.lineageId, productRowId: row.productRowId, quantity, unit: row.unit,
      snapshot: { schemaVersion: 1, sourceHash, row,
        ...(line.pieceCount === undefined ? {} : { loadedPieceCount: line.pieceCount }),
        ...(areaCalculation ? { areaCalculation } : {}) } });
  }
  return { ok: true, value: rows };
}

/** Current authority is established by the loading reader. Rebuild each
 * retained draft source before presenting a price-free, allowlisted view. */
export async function readPartnerAllocationDrafts(tx: Prisma.TransactionClient,
  adapter: Pick<ReturnType<typeof createPartnerFulfillmentAdapter>, 'readLoadingEvidence'>,
  loadingId: string, loadingSource: PartnerLoadingSource) {
  const drafts = await tx.logisticsAllocationDraft.findMany({ where: { loadingId },
    include: { lines: true, queueTurn: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  const result: Array<{ id: string; queueTurnId: string; queueStatus: string; reservationActive: boolean; lines: Array<{
    id: string; sourceKind: 'PARTNER_CASE'; productRowId: string; description: string; quantity: string; unit: string;
    areaCalculation?: AreaCalculation;
  }> }> = [];
  for (const draft of drafts) {
    const lines: typeof result[number]['lines'] = [];
    const seen = new Set<string>();
    for (const line of draft.lines) {
      const owner = RevisionRefSchema.safeParse({ caseId: line.partnerCaseId, revision: line.partnerCaseRevision,
        integrityHash: line.partnerIntegrityHash });
      if (line.sourceKind !== 'PARTNER_CASE' || !owner.success || owner.data.caseId !== loadingSource.owner.caseId ||
          line.partnerDeliveryId !== loadingSource.deliveryId || line.sourceContractId !== null ||
          line.sourceContractItemId !== null || line.productId !== null || seen.has(line.productRowId)) return failure('INTEGRITY_CONFLICT');
      const source = await adapter.readLoadingEvidence(owner.data, line.partnerDeliveryId);
      if (!source.ok) return source;
      if (canonicalJson({ ...source.value, owner: loadingSource.owner }) !== canonicalJson(loadingSource)) return failure('INTEGRITY_CONFLICT');
      const snapshot = line.snapshot as Prisma.JsonObject | null;
      const rebuilt = await buildPartnerAllocationDraftRows(tx, source.value, [{ sourceKind: 'PARTNER_CASE',
        productRowId: line.productRowId, quantity: exactQuantityText(line.quantity), unit: line.unit,
        ...(snapshot?.loadedPieceCount === undefined ? {} : { pieceCount: snapshot.loadedPieceCount }),
        ...(snapshot?.areaCalculation === undefined ? {} : { areaCalculation: snapshot.areaCalculation }) }]);
      if (!rebuilt.ok || rebuilt.value[0].partnerLineageId !== line.partnerLineageId ||
          canonicalJson(rebuilt.value[0].snapshot) !== canonicalJson(line.snapshot)) return failure('INTEGRITY_CONFLICT');
      seen.add(line.productRowId);
      lines.push({ id: line.id, sourceKind: 'PARTNER_CASE', productRowId: line.productRowId,
        description: source.value.rows.find(row => row.productRowId === line.productRowId)!.description,
        quantity: exactQuantityText(line.quantity), unit: line.unit,
        ...(snapshot?.areaCalculation ? { areaCalculation: snapshot.areaCalculation as AreaCalculation } : {}) });
    }
    result.push({ id: draft.id, queueTurnId: draft.queueTurnId, queueStatus: draft.queueTurn.status,
      reservationActive: draft.queueTurn.loadingId === loadingId && draft.queueTurn.status === 'RESERVED_FOR_LOADING', lines });
  }
  return { ok: true as const, value: result };
}
