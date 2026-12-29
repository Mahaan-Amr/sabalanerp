import { ExactQuantityDecimal as D } from '../../exactQuantity';
import type { CutAreaShare } from './cutArea';

// Round the running amount once at each boundary, so invoicing three
// one-third loads does not create or lose a rial. Preserve sub-rial source
// totals at the existing shipment-money precision, including the last share.
export function cutAreaAmount(total: string, currency: string, area: CutAreaShare) {
  const full = new D(total);
  const factor = currency === 'IRT' ? 10 : 1;
  const precision = full.mul(factor).isInteger() ? (factor === 10 ? 1 : 0) : 12;
  const before = new D(area.beforeMaterial);
  const cumulative = (q: InstanceType<typeof D>) =>
    full.mul(q).div(area.totalMaterial).toDecimalPlaces(precision, D.ROUND_HALF_UP);
  return cumulative(before.plus(area.material)).minus(cumulative(before));
}
