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
