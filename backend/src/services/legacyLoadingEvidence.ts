import { Prisma } from '@prisma/client';
import type { ApprovedPricingSource } from './approvedPricing/types';

type Row = Record<string, any>;
const decimal = (n: unknown) => new Prisma.Decimal(String(n));

// Dependent rows consume an already identified allocation or a layer area, not
// a second independent base stone. All component and invoice checks still run.
export function dependentStairWitness(number: string, rows: Row[], product: Row, rowId: string) {
  if (product.productType !== 'stair' || product.rowId !== rowId || product.meta?.stair?.baseStoneQuantity != null) return;
  const meta = product.meta;
  if (number === '100156' && meta?.isLayer === true) {
    const layer = meta.layerInfo;
    const parents = rows.filter(p => p.stairPartType === 'tread' && p.meta?.isLayer !== true);
    const count = parents.reduce((sum, p) => sum + Number(p.quantity), 0);
    if (layer?.parentPartType === 'tread' && count === 72 && count === layer.parentQuantity
      && layer.numberOfLayersPerStair === 1 && meta.layerEdges?.left && meta.layerEdges?.front
      && !meta.layerEdges.right && !meta.layerEdges.back && !meta.layerEdges.perimeter
      && layer.layersFromNewStones === 2 * count && layer.layersFromRemainingStones === 0
      && product.quantity === layer.layersFromNewStones && decimal(meta.stoneAreaUsedSqm).gt(0)
      && decimal(meta.stoneAreaUsedSqm).mul(product.pricePerSquareMeter).eq(product.totalPrice)
      && decimal(product.totalPrice).eq(product.originalTotalPrice)) {
      return { rule: 'DEPENDENT_TREAD_LAYER', rowId, parentRows: parents.map(p => p.rowId),
        count: product.quantity, area: meta.stoneAreaUsedSqm };
    }
  }
  const link = meta?.remainingSource;
  if (!['100168', '100181'].includes(number) || !link?.sourceProductRowId || !link.allocationId) return;
  const parent = rows[link.sourceProductIndex];
  const pieces: Row[] = link.physicalPieces;
  if (!parent || parent === product || parent.rowId !== link.sourceProductRowId
    || !link.sourceRemainingStoneId || link.sourceRemainingStoneId !== link.sourceRemainingStone?.id
    || rows.filter(p => p.meta?.remainingSource?.allocationId === link.allocationId).length !== 1
    || !Array.isArray(pieces) || !pieces.length || new Set(pieces.map(p => p.id)).size !== pieces.length
    || pieces.some(p => !p.id || !Number.isInteger(p.quantity) || p.quantity <= 0 ||
      !decimal(p.width).eq(product.width) || !decimal(p.length).eq(product.length))
    || pieces.reduce((n, p) => n + p.quantity, 0) !== link.allocatedQuantity || product.quantity !== link.allocatedQuantity
    || !decimal(product.originalTotalPrice).isZero() || !decimal(product.pricePerSquareMeter).isZero()
    || !decimal(product.cuttingCost).eq(product.totalPrice)) return;
  return { rule: 'REMAINDER_PIECES', rowId, parentRow: parent.rowId, allocationId: link.allocationId,
    pieces: pieces.map(p => p.id), count: product.quantity };
}

// No persisted delivery line distinguishes the equal quantities. Verify the entire
// multiset, then use a group reference instead of attributing a physical id to a row.
export function groupedDeliveryEvidence(number: string, products: Row[], scheduled: Row[], persisted: Row[], deliveryId: string) {
  if (!['100153', '100190'].includes(number)) return;
  if (products.length !== 3 || scheduled.length !== products.length || persisted.length !== products.length
    || new Set(products.map(p => p.rowId)).size !== products.length
    || new Set(persisted.map(p => p.id)).size !== persisted.length
    || persisted.some(p => !p.id || p.deliveryId !== deliveryId || p.productRowId != null || p.deliveredQuantity != null)) {
    throw new Error('Legacy delivery group has changed');
  }
  const groups = new Map<string, { productRowIds: string[]; deliveryProductIds: string[]; metres: string }>();
  for (const [index, product] of products.entries()) {
    const line = scheduled.filter(p => p.productIndex === index);
    const metres = decimal(product.length);
    const width = decimal(product.width).div(product.widthUnit === 'cm' ? 100 : 1);
    if (!product.rowId || product.productType !== 'longitudinal' || product.lengthUnit !== 'm'
      || !['cm','m'].includes(product.widthUnit) || !width.gt(0) || !metres.gt(0)
      || !metres.mul(width).toDecimalPlaces(10).eq(decimal(product.squareMeters).toDecimalPlaces(10))
      || (product.smartCutDerivedQuantity === true
        ? !decimal(product.smartCutPlan.totalRequestedLengthM).eq(metres) : !decimal(product.quantity).eq(1))
      || line.length !== 1 || line[0].productId !== product.productId || line[0].unit !== 'meter'
      || !metres.eq(line[0].quantity) || !metres.eq(line[0].amount)
      || (line[0].productRowId != null && line[0].productRowId !== product.rowId)) throw new Error('Delivery schedule conflicts with product');
    const key = JSON.stringify([product.productId, metres.toString()]);
    const members = persisted.filter(p => p.productId === product.productId && metres.eq(p.quantity));
    const group = groups.get(key) ?? { productRowIds: [] as string[], deliveryProductIds: members.map(p => p.id).sort(), metres: metres.toString() };
    group.productRowIds.push(product.rowId);
    groups.set(key, group);
    line[0].productRowId = product.rowId;
  }
  const evidence = [...groups.values()];
  if (evidence.some(g => g.productRowIds.length !== g.deliveryProductIds.length)) throw new Error('Delivery counts disagree');
  return evidence;
}

export function reconcileAreaLength(source: ApprovedPricingSource, graph: Row) {
  const data = source.contract.contractData as Row;
  const frozen = source.leaf.sourceSnapshot as Row;
  const product = data.products[0];
  const canonical = graph.rows.find((row: Row) => row.productRowId === product.rowId)?.commercial;
  const projected = source.contract.productGraph!.rows.find(r => r.productRowId === product.rowId);
  const delivery = frozen.deliveries.flatMap((d: Row) => d.products).filter((p: Row) => p.productRowId === product.rowId);
  const schedule = data.deliveries.flatMap((d: Row) => d.products).filter((p: Row) => p.productRowId === product.rowId);
  const area = decimal(canonical.requestedAreaSquareMeters);
  const width = decimal(canonical.requestedWidthMeters);
  const exact = area.div(width);
  if (!area.eq(70) || !width.eq('0.6') || !decimal(canonical.requestedLengthMeters).eq(exact)
    || !width.mul(100).eq(product.width) || product.widthUnit !== 'cm' || product.lengthUnit !== 'm'
    || product.quantity !== 1 || !decimal(projected?.requestedQuantity).eq(1)
    || !area.mul(product.pricePerSquareMeter).eq(product.originalTotalPrice)
    || !decimal(product.length).eq(exact.toDecimalPlaces(13))
    || delivery.length !== 1 || schedule.length !== 1 || schedule[0].unit !== 'meter'
    || schedule[0].productId !== product.productId || delivery[0].productId !== product.productId
    || !decimal(product.length).eq(schedule[0].quantity) || !exact.toDecimalPlaces(2).eq(delivery[0].quantity)
    || !exact.toDecimalPlaces(3).eq(projected!.requestedLengthMeters!)) throw new Error('Historical length witnesses disagree');
  const witness = { rule: 'AREA_DIVIDED_BY_WIDTH', area: area.toString(), width: width.toString(),
    rowId: product.rowId, original: String(product.length), delivery: String(delivery[0].quantity),
    projected: projected!.requestedLengthMeters, graphLength: exact.toString() };
  // Preserve the approved contract precision in the operational quantity.
  projected!.requestedLengthMeters = String(product.length);
  return witness;
}
