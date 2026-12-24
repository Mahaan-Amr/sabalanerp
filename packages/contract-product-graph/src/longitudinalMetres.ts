import Decimal from 'decimal.js';

const Measure = Decimal.clone({ precision: 150 });
export const LONGITUDINAL_METRE_POLICY = 'longitudinal-metres-half-up-2-v1' as const;

// Round the whole row, never the length of one piece. Decimal strings avoid
// binary multiplication and double rounding at the accounting boundary.
export function longitudinalMetres(length: string | number, count: string | number = 1, unit: 'm' | 'cm' = 'm'): string {
  const total = new Measure(length).times(count).div(unit === 'cm' ? 100 : 1);
  if (!total.isFinite()) throw new RangeError('Invalid longitudinal measurement');
  return total.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed();
}
