import { ExactQuantityDecimal as D } from '../../exactQuantity';
import { runningAmount, type SalesComponent } from '../../salesRounding';
import type { CutAreaShare } from './cutArea';

// Round the running amount once at each boundary, so invoicing three
// one-third loads does not create or lose a rial. Preserve sub-rial source
// totals at the existing shipment-money precision, including the last share.
export function cutAreaAmount(total: string, currency: string, area: CutAreaShare, materialTotal?: string, services?: SalesComponent[]) {
  const full = new D(total);
  const factor = currency === 'IRT' ? 10 : 1;
  const precision = full.mul(factor).isInteger() ? (factor === 10 ? 1 : 0) : 12;
  if (area.salesRounding && materialTotal !== undefined) {
    const stone = new D(materialTotal), remainder = full.minus(stone);
    if (stone.lt(0) || remainder.lt(0)) throw new Error('Invalid approved cut stone price');
    const share = (amount: InstanceType<typeof D>, start: string, increment: string, basis: string) => {
      const at = (q: InstanceType<typeof D>) => amount.mul(q).div(basis).toDP(precision, D.ROUND_HALF_UP);
      return at(new D(start).plus(increment)).minus(at(new D(start)));
    };
    const serviceAmount = services?.length ? runningAmount(remainder.toFixed(), currency, {
      beforeQuantity: area.beforeFinished, afterQuantity: new D(area.beforeFinished).plus(area.finished).toFixed(),
      contractedQuantity: area.totalFinished,
    }, services) : share(remainder, area.beforeFinished, area.finished, area.totalFinished);
    return share(stone, area.beforeMaterial, area.material, area.totalMaterial).plus(serviceAmount);
  }
  const before = new D(area.beforeMaterial);
  const cumulative = (q: InstanceType<typeof D>) =>
    full.mul(q).div(area.totalMaterial).toDecimalPlaces(precision, D.ROUND_HALF_UP);
  return cumulative(before.plus(area.material)).minus(cumulative(before));
}
