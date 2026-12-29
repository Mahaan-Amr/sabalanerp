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

export function projectReturnQuantityFacts(item: Pick<ProjectReturnItem,
  'unit' | 'healthyQuantity' | 'damagedQuantity' | 'healthyAreaSquareMeters' | 'damagedAreaSquareMeters'
  | 'healthyCalculation' | 'damagedCalculation'>, { includeLineSummary = true } = {}) {
  const facts: Array<{ label: string; value: string }> = [];
  function add(label: string, areaLabel: string, quantity: string, area?: string | null, calculation?: ProjectReturnLinearCalculation | null) {
    if (item.unit !== 'squareMeter') facts.push({ label: `مقدار ${label}`, value: displayStoneReturnQuantity(quantity, item.unit) });
    if (item.unit === 'meter' || item.unit === 'squareMeter') {
      const squareMeters = area ?? (item.unit === 'squareMeter' ? quantity : null);
      facts.push({ label: areaLabel, value: squareMeters == null ? '—' : displayStoneReturnQuantity(squareMeters, 'squareMeter') });
    }
    if (!calculation?.pieceCount) return;
    if ('rows' in calculation && calculation.lengthMeters) {
      facts.push({ label: `طول ${label}`, value: displayStoneReturnQuantity(calculation.lengthMeters, 'meter') });
    }
    if (item.unit !== 'count') facts.push({ label: `قطعات ${label}`, value: displayStoneReturnQuantity(calculation.pieceCount, 'count') });
    if (includeLineSummary && 'rows' in calculation && calculation.rows.length) {
      facts.push({ label: `خط رأس ${label}`, value: calculation.rows.map(row =>
        `${displayStoneReturnQuantity(row.length, 'متر')} × ${displayStoneReturnQuantity(row.pieceCount, 'count')}`).join('، ') });
    }
  }
  add('سالم', healthyProjectReturnAreaLabel, item.healthyQuantity, item.healthyAreaSquareMeters, item.healthyCalculation);
  if (!/^0(?:\.0+)?$/.test(item.damagedQuantity)) {
    add('آسیب‌دیده', damagedProjectReturnAreaLabel, item.damagedQuantity, item.damagedAreaSquareMeters, item.damagedCalculation);
  }
  return facts;
}
