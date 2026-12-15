export const inventoryMeasurementUnits: Readonly<Record<string, string>> = {
  mm: 'میلی‌متر',
  cm: 'سانتی‌متر',
  m: 'متر',
};

export function formatInventoryMeasurement(value: number | string, unit?: string) {
  const numericValue = Number(value);
  const amount = Number.isFinite(numericValue) ? numericValue.toLocaleString('fa-IR') : String(value);
  return unit ? `${amount} ${inventoryMeasurementUnits[unit] ?? unit}` : amount;
}
