import { widthCut, widthCutDigits, widthCutShare, type WidthCut } from '../../widthCut';
import type { Prisma } from '@prisma/client';
import { parseCanonicalProductGraph } from '@sabalanerp/contract-product-graph';
import { EXACT_QUANTITY_SCALE, ExactQuantityDecimal as D } from '../../exactQuantity';
import type { PartnerLoadingSource } from './repository';

type Decimal = InstanceType<typeof D>;
type AreaBasis = {
  salesRounding?: boolean;
  widthCut?: WidthCut;
  finished: Decimal; material: Decimal; count?: Decimal; pieceArea?: Decimal;
  plannedFinished: Decimal; plannedMaterial: Decimal;
  usedFinished: Decimal; usedMaterial: Decimal; usedCount: Decimal;
  deliveryFinished: Decimal; deliveryMaterial: Decimal;
  conflict?: boolean; unknownCount?: boolean;
};

// Only this measurement evidence crosses the logistics boundary. No catalog
// price, retail amount, or inferred sales rate is needed to convert an area.
export type CutAreaShare = {
  version: 1;
  salesRounding?: boolean;
  widthCut?: WidthCut;
  finished: string; material: string;
  totalFinished: string; totalMaterial: string;
  beforeFinished: string; beforeMaterial: string;
  pieceCount?: string;
};

const share = (total: Decimal, part: Decimal, whole: Decimal) =>
  total.mul(part).div(whole).toDecimalPlaces(EXACT_QUANTITY_SCALE);

export function cutAreaShare(snapshot: unknown, quantity: Prisma.Decimal.Value): CutAreaShare | undefined {
  const saved = (snapshot as { cutArea?: CutAreaShare } | null)?.cutArea;
  if (saved === undefined) return;
  const { finished, material, totalFinished, totalMaterial, beforeFinished, beforeMaterial } = saved;
  if (saved.version !== 1 || ![finished, material, totalFinished, totalMaterial, beforeFinished, beforeMaterial]
    .every(value => typeof value === 'string' && /^\d+(?:\.\d{1,30})?$/.test(value)) ||
      !new D(material).eq(quantity) || !new D(material).gt(0) || !new D(finished).gt(0) ||
      new D(beforeFinished).plus(finished).gt(totalFinished) || new D(beforeMaterial).plus(material).gt(totalMaterial) ||
      (saved.pieceCount !== undefined && (typeof saved.pieceCount !== 'string' || !/^[1-9]\d*$/.test(saved.pieceCount)))) {
    throw new Error('Invalid sealed cut stone allocation');
  }
  return saved;
}

export function materialInterval(area: CutAreaShare) {
  return { contractedQuantity: area.totalMaterial, beforeQuantity: area.beforeMaterial,
    afterQuantity: new D(area.beforeMaterial).plus(area.material).toFixed() };
}

export const finishedQuantity = (line: { snapshot: unknown; quantity: Prisma.Decimal }) =>
  new D(cutAreaShare(line.snapshot, line.quantity)?.finished ?? line.quantity);

/** Resolve the same immutable row as Accounting. Delivery plans and the
 * shipment ledger are in billable m². Draft measurements are finished m².
 * Read active history again under the lineage locks at finalization. */
export async function readPartnerLoadingMeasures(tx: Prisma.TransactionClient, source: PartnerLoadingSource) {
  const widths = new Map<string, string>();
  const areas = new Map<string, AreaBasis>();
  const selected = new Map(source.rows.filter(row => ['squareMeter', 'm2'].includes(row.unit)).map(row => [row.productRowId, row]));
  if (!selected.size) return { widths, areas };
  const revision = await tx.partnerCaseRevision.findUnique({
    where: { caseId_revision: { caseId: source.owner.caseId, revision: source.owner.revision } },
    select: { graph: true, integrityHash: true, rowBindings: { select: {
      productRowId: true, quantity: true, unit: true,
      deliveryItems: { orderBy: [{ delivery: { date: 'asc' } }, { deliveryId: 'asc' }],
        select: { deliveryId: true, quantity: true } },
    } } },
  });
  if (!revision || revision.integrityHash !== source.owner.integrityHash) throw new Error('Invalid loading revision');
  const bindings = new Map(revision.rowBindings.map(row => [row.productRowId, row]));
  for (const row of parseCanonicalProductGraph(revision.graph).rows) {
    const plan = selected.get(row.productRowId);
    if (!plan) continue;
    const c = row.commercial;
    if (c.requestedWidthMeters && new D(c.requestedWidthMeters).gt(0)) widths.set(row.productRowId, c.requestedWidthMeters);
    if (c.calculationSnapshot?.partnerPricingBasis !== 'ordinary-sale-v1' ||
        !['longitudinal', 'stair', 'slab'].includes(row.productType)) continue;
    const binding = bindings.get(row.productRowId);
    if (!binding || binding.unit !== plan.unit || !binding.quantity.gt(0) || !c.requestedAreaSquareMeters ||
        !new D(c.requestedAreaSquareMeters).gt(0)) throw new Error('Missing cut stone area evidence');
    const material = new D(binding.quantity), finished = new D(c.requestedAreaSquareMeters);
    const plannedMaterial = new D(plan.plannedQuantity);
    const count = new D(c.requestedQuantity ?? 0);
    const pieceArea = new D(c.requestedWidthMeters ?? 0).mul(c.requestedLengthMeters ?? 0);
    // Difference of cumulative endpoints also makes several scheduled
    // deliveries add up exactly when a fraction has a recurring expansion.
    const index = binding.deliveryItems.findIndex(item => item.deliveryId === source.deliveryId);
    if (index < 0 || !plannedMaterial.eq(binding.deliveryItems[index].quantity)) throw new Error('Invalid delivery area');
    const before = binding.deliveryItems.slice(0, index).reduce((sum, item) => sum.plus(item.quantity), new D(0));
    const plannedFinished = share(finished, before.plus(plannedMaterial), material).minus(share(finished, before, material));
    const cut = widthCut(c.calculationSnapshot.widthCut);
    if ((cut && (!material.eq(cut.area) || plannedMaterial.decimalPlaces() > widthCutDigits(cut))) ||
        (c.calculationSnapshot.salesRounding === true && plannedMaterial.decimalPlaces() > 3))
      throw new Error('مقدار تحویل سنگ مصرفی باید با دقت اعشاری قرارداد مطابقت داشته باشد.');
    areas.set(row.productRowId, { finished, material, plannedMaterial, plannedFinished, widthCut: cut,
      salesRounding: c.calculationSnapshot.salesRounding === true,
      pieceArea: pieceArea.gt(0) && pieceArea.mul(count).eq(finished) ? pieceArea : undefined,
      count: count.isInteger() && count.gt(0) ? count : undefined,
      usedFinished: new D(0), usedMaterial: new D(0), usedCount: new D(0),
      deliveryFinished: new D(0), deliveryMaterial: new D(0) });
  }
  if (!areas.size) return { widths, areas };
  const prior = await tx.logisticsAllocationRevisionLine.findMany({
    where: { sourceKind: 'PARTNER_CASE', partnerCaseId: source.owner.caseId, productRowId: { in: [...areas.keys()] },
      revision: { candidate: { status: { in: ['PENDING', 'ACCEPTED'] } } } },
    select: { productRowId: true, partnerDeliveryId: true, quantity: true, snapshot: true },
  });
  for (const line of prior) {
    const row = areas.get(line.productRowId)!;
    const saved = cutAreaShare(line.snapshot, line.quantity);
    // An old reservation may already have billed finished area as material.
    // Never turn this disputed difference into another load of physical goods.
    if (saved ? !row.material.eq(saved.totalMaterial) || !row.finished.eq(saved.totalFinished)
      : !row.material.eq(row.finished)) row.conflict = true;
    const physical = new D(saved?.finished ?? line.quantity);
    row.usedFinished = row.usedFinished.plus(physical);
    row.usedMaterial = row.usedMaterial.plus(line.quantity);
    const oldCount = (line.snapshot as { areaCalculation?: { pieceCount?: string } } | null)?.areaCalculation?.pieceCount;
    const pieces = saved?.pieceCount ?? oldCount ?? inferPieces(row, physical);
    if (!pieces) row.unknownCount = true;
    row.usedCount = row.usedCount.plus(pieces ?? 0);
    if (line.partnerDeliveryId === source.deliveryId) {
      row.deliveryFinished = row.deliveryFinished.plus(physical);
      row.deliveryMaterial = row.deliveryMaterial.plus(line.quantity);
    }
  }
  return { widths, areas };
}

export type LoadingMeasures = Awaited<ReturnType<typeof readPartnerLoadingMeasures>>;

function inferPieces(row: AreaBasis, area: Decimal) {
  if (row.count && area.eq(row.finished)) return row.count.toFixed();
  if (!row.pieceArea) return;
  const count = area.div(row.pieceArea);
  if (count.isInteger() && count.gt(0) && count.mul(row.pieceArea).eq(area)) return count.toFixed();
}

export function remainingFinished(row: AreaBasis, availableMaterial: string) {
  if (row.conflict) return '0';
  const delivery = row.plannedFinished.minus(row.deliveryFinished);
  const overall = row.finished.minus(row.usedFinished);
  const available = new D(availableMaterial);
  const limit = available.eq(row.plannedMaterial.minus(row.deliveryMaterial)) ? delivery
    : available.eq(row.material.minus(row.usedMaterial)) ? overall : share(row.finished, available, row.material);
  return D.max(0, D.min(overall, delivery, limit)).toFixed();
}

/** One running interval per stable row, shared by every driver in this
 * transaction. Round endpoints, not each truck. The last share consumes the
 * exact outstanding delivery amount, including any earlier division residue. */
export function allocateCutArea(row: AreaBasis, quantity: Prisma.Decimal, inputCount?: string): CutAreaShare | undefined {
  const finished = new D(quantity);
  const end = row.usedFinished.plus(finished);
  const deliveryEnd = row.deliveryFinished.plus(finished);
  if (row.conflict || !finished.gt(0) || end.gt(row.finished) || deliveryEnd.gt(row.plannedFinished)) return;
  const materialEnd = deliveryEnd.eq(row.plannedFinished) ? row.plannedMaterial
    : row.widthCut ? D.min(row.plannedMaterial, widthCutShare(row.widthCut, {
        contractedQuantity: row.finished.toFixed(), beforeQuantity: '0', afterQuantity: deliveryEnd.toFixed(),
      }).area) : row.salesRounding
        ? row.plannedMaterial.mul(deliveryEnd).div(row.plannedFinished).toDP(3, D.ROUND_CEIL)
        : share(row.plannedMaterial, deliveryEnd, row.plannedFinished);
  const material = materialEnd.minus(row.deliveryMaterial);
  if (!material.gt(0) || row.usedMaterial.plus(material).gt(row.material) ||
      end.eq(row.finished) !== row.usedMaterial.plus(material).eq(row.material)) return;
  const pieceCount = inputCount ?? inferPieces(row, finished);
  const count = row.usedCount.plus(pieceCount ?? 0);
  if (row.count && (count.gt(row.count) || (count.eq(row.count) && end.lt(row.finished)) ||
      (pieceCount && !row.unknownCount && end.eq(row.finished) && !count.eq(row.count)))) return;
  if (!pieceCount) row.unknownCount = true;
  const result: CutAreaShare = { version: 1, ...(row.salesRounding ? { salesRounding: true } : {}), ...(row.widthCut ? { widthCut: row.widthCut } : {}), finished: finished.toFixed(), material: material.toFixed(),
    totalFinished: row.finished.toFixed(), totalMaterial: row.material.toFixed(),
    beforeFinished: row.usedFinished.toFixed(), beforeMaterial: row.usedMaterial.toFixed(),
    ...(pieceCount ? { pieceCount } : {}) };
  row.usedFinished = end;
  row.usedMaterial = row.usedMaterial.plus(material);
  row.usedCount = count;
  row.deliveryFinished = deliveryEnd;
  row.deliveryMaterial = materialEnd;
  return result;
}
