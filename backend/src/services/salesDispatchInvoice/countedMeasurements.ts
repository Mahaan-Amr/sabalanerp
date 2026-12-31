import { parsePrintNumber, shipmentUnitLabel } from '../../documents/dispatch/dispatchPrintLayout';
import type { DispatchProductPrintRow } from '../../utils/printTemplate';
import type { AllocationQuantityBasis } from '../allocationPricingReadModel';

export type CountedMeasurements = Pick<DispatchProductPrintRow, 'squareMeasurement' | 'linearMeasurement'>;
type PhysicalFacts = {
  quantity?: unknown; squareMeters?: unknown; areaSquareMeters?: unknown;
  dimensions?: unknown; pieces?: unknown; meta?: { isLayer?: boolean };
};
const positive = (value: unknown) => {
  const number = parsePrintNumber(String(value ?? ''));
  return number?.gt(0) ? number : undefined;
};

// Only the main finished product is projected here. Material and service rows
// have separate allocation rules and may already contain the shipment share.
export function countedMeasurements(
  line: { unit: string; quantity: string; length?: string; width?: string },
  rows: DispatchProductPrintRow[],
  product?: PhysicalFacts,
  basis?: AllocationQuantityBasis,
): CountedMeasurements | undefined {
  if (shipmentUnitLabel(line.unit) !== 'عدد') return undefined;
  const [main] = rows;
  const blank = { squareMeasurement: '', linearMeasurement: '' };
  const count = parsePrintNumber(line.quantity);
  if (!count?.isInteger()) return blank;
  const layer = product?.meta?.isLayer || main?.category === 'لایه' ||
    /^(?:↳\s*)?لایه(?:\s|$)/u.test(main?.description ?? '') || rows[1]?.category === 'ابعاد لایه';
  // A layer's count cell may refer to strips rather than loaded sets.
  const total = basis ? positive(basis.contractedQuantity)
    : positive(product?.quantity) ?? (layer ? undefined : positive(main?.count));
  const before = parsePrintNumber(basis?.beforeQuantity ?? '0');
  if (!before?.isInteger()) return blank;
  const after = before.plus(count);
  if (basis && (!total || !parsePrintNumber(basis.afterQuantity)?.eq(after))) return blank;
  if (total && (!total.isInteger() || after.gt(total))) return blank;
  const mixed = [product?.dimensions, product?.pieces].some(items => Array.isArray(items) && items.length > 0);
  if (mixed && !total?.eq(count)) return blank;

  // Difference of rounded cumulative shares preserves the last remainder.
  const display = (value: NonNullable<typeof count>) => value.toDecimalPlaces(4).toFixed().replace('.', '٫');
  const share = (value: ReturnType<typeof positive>) => {
    if (!value || !total) return '';
    const cumulative = (n: typeof count) => value.mul(n).div(total).toDecimalPlaces(4);
    return display(cumulative(after).minus(cumulative(before)));
  };
  const recordedArea = positive(main?.squareMeasurement);
  const physicalArea = positive(product?.areaSquareMeters) ?? positive(product?.squareMeters);
  const area = layer ? recordedArea ?? physicalArea : physicalArea ?? recordedArea;
  let squareMeasurement = share(area);
  if (!squareMeasurement && layer && !product && !basis) {
    // Older invoices froze the loaded strip areas but omitted the set count.
    const strips = rows.filter(row => row.category === 'ابعاد لایه').map(row => positive(row.squareMeasurement));
    if (strips.length && strips.every(value => value !== undefined))
      squareMeasurement = display(strips.reduce((sum, value) => sum.plus(value)));
  }
  if (!squareMeasurement && !layer && !mixed && (!area || !total)) {
    const length = positive(main?.length) ?? positive(line.length);
    const width = positive(main?.width) ?? positive(line.width);
    if (length && width) squareMeasurement = display(length.mul(width).mul(count));
  }
  let linearMeasurement = share(positive(main?.linearMeasurement));
  if (!linearMeasurement && !mixed && !layer && main?.productType === 'longitudinal') {
    const pieceLength = positive(main.length) ?? positive(line.length);
    const width = positive(main.width) ?? positive(line.width);
    const loadedArea = positive(squareMeasurement);
    if (pieceLength && (!loadedArea || !width || pieceLength.mul(count).mul(width).eq(loadedArea)))
      linearMeasurement = display(pieceLength.mul(count));
    else if (loadedArea && width) linearMeasurement = display(loadedArea.div(width));
  }
  return { squareMeasurement, linearMeasurement };
}
