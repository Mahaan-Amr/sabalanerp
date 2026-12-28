import { ExactQuantityDecimal } from '../exactQuantity';
import type { CutAreaShare } from '../partnerSales/fulfillment/cutArea';
import { parsePrintNumber, printDigits, shipmentUnitLabel, type ShipmentPrintRow } from '../../documents/dispatch/dispatchPrintLayout';

// Display only. A blanket decimal-place limit would truncate real measurements.
// Collapse a long tail only when it is within floating-point noise of a much
// shorter value. Bound the absolute difference even for large consignments.
export function invoiceMeasurement(text: string): string {
  if (!/[.٫]/.test(text)) return text;
  const value = parsePrintNumber(text);
  if (!value) return text;
  let display = value;
  if (value.sd() >= 15) {
    const short = value.toSignificantDigits(10);
    const delta = value.minus(short).abs();
    if (delta.lte('1e-12') && delta.lte(value.abs().times('1e-15'))) display = short;
  }
  const [whole, fraction] = display.toFixed().split('.');
  const integer = text.includes('٬') ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, '٬') : whole;
  const result = fraction ? integer + '٫' + fraction : integer;
  return /[۰-۹]/.test(text) ? printDigits(result) : result;
}

export function invoiceMeasurementRow(row: ShipmentPrintRow): ShipmentPrintRow {
  return {
    ...row,
    length: invoiceMeasurement(row.length),
    width: invoiceMeasurement(row.width),
    linearMeasurement: invoiceMeasurement(row.linearMeasurement),
    squareMeasurement: invoiceMeasurement(row.squareMeasurement),
  };
}

export function invoiceQuantity(text: string, unit: string) {
  const label = shipmentUnitLabel(unit);
  return label === 'متر طول' || label === 'متر مربع' ? invoiceMeasurement(text) : text;
}

// Keep short, terminating measurements in full. For recurring divisions,
// round cumulative endpoints so the printed shares close on the original area.
export function invoiceMaterialArea(area: CutAreaShare) {
  const before = new ExactQuantityDecimal(area.beforeMaterial);
  const digits = Math.max(8, new ExactQuantityDecimal(area.totalMaterial).decimalPlaces());
  const end = before.plus(area.material).toDecimalPlaces(digits);
  const displayed = end.minus(before.toDecimalPlaces(digits));
  return printDigits((displayed.isZero() ? area.material : displayed.toFixed()).replace('.', '٫'));
}
