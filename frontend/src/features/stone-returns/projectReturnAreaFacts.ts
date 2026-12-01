import type { ProjectReturnItem, ProjectReturnProduct } from './projectReturnReceiptApi';
import type { ProjectReturnLinearCalculation } from './projectReturnQuantity';
import { displayStoneReturnQuantity } from './stoneReturnApi';

export const healthyProjectReturnAreaLabel = 'مساحت سالم';
export const damagedProjectReturnAreaLabel = 'مساحت آسیب‌دیده';

export function projectReturnDetailsText(details: ProjectReturnProduct['productDetails']) {
  return [
    details?.tools.length ? `ابزار ${details.tools.join('، ')}` : '',
    details?.finishings.length ? `پرداخت ${details.finishings.join('، ')}` : '',
  ].filter(Boolean).join(' · ');
}

function lineFacts(label: string, includeLineSummary: boolean, calculation?: ProjectReturnLinearCalculation | null) {
  if (!calculation?.pieceCount) return [];
  return [{
    label: `قطعات ${label}`, value: displayStoneReturnQuantity(calculation.pieceCount, 'count'),
  }, ...(includeLineSummary && 'rows' in calculation && calculation.rows.length ? [{
    label: `خط رأس ${label}`, value: calculation.rows.map(row =>
      `${displayStoneReturnQuantity(row.length, 'متر')} × ${displayStoneReturnQuantity(row.pieceCount, 'count')}`).join('، '),
  }] : [])];
}

export function projectReturnQuantityFacts(item: Pick<ProjectReturnItem,
  'unit' | 'healthyQuantity' | 'damagedQuantity' | 'healthyAreaSquareMeters' | 'damagedAreaSquareMeters'
  | 'healthyCalculation' | 'damagedCalculation'>, { includeLineSummary = true } = {}) {
  const damaged = !/^0(?:\.0+)?$/.test(item.damagedQuantity);
  const areaValue = (value: string | null | undefined) => value == null ? '—' : displayStoneReturnQuantity(value, 'squareMeter');
  if (item.unit === 'squareMeter') return [
    { label: healthyProjectReturnAreaLabel, value: areaValue(item.healthyAreaSquareMeters ?? item.healthyQuantity) },
    ...(damaged ? [{ label: damagedProjectReturnAreaLabel, value: areaValue(item.damagedAreaSquareMeters ?? item.damagedQuantity) }] : []),
  ];
  return [
    { label: 'مقدار سالم', value: displayStoneReturnQuantity(item.healthyQuantity, item.unit) },
    ...(item.unit === 'meter' ? [{ label: healthyProjectReturnAreaLabel, value: areaValue(item.healthyAreaSquareMeters) }] : []),
    ...lineFacts('سالم', includeLineSummary, item.healthyCalculation),
    ...(damaged ? [
      { label: 'مقدار آسیب‌دیده', value: displayStoneReturnQuantity(item.damagedQuantity, item.unit) },
      ...(item.unit === 'meter' ? [{ label: damagedProjectReturnAreaLabel, value: areaValue(item.damagedAreaSquareMeters) }] : []),
      ...lineFacts('آسیب‌دیده', includeLineSummary, item.damagedCalculation),
    ] : []),
  ];
}
