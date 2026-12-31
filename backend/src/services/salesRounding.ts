import { ExactQuantityDecimal as D } from './exactQuantity';
import { widthCutShare, type Interval, type WidthCut } from './widthCut';

export type SalesComponent = { quantity: string; amount: string; material: boolean };
export const rialScale = (currency: string) => ['IRT', 'TOMAN', 'تومان'].includes(currency.trim().toUpperCase()) ? 1 : 0;

// Only project independently priced quantities. Percentage charges and other
// unmeasured fees follow the delivered fraction of the approved row.
export function salesComponents(snapshot: any, operations: readonly {
  quantity: string; amountToman: string;
}[] = []): SalesComponent[] {
  const lines = Array.isArray(snapshot?.pricingLines) ? snapshot.pricingLines :
    [snapshot?.materialPricingLine, ...(snapshot?.cuttingPricingLines ?? []), snapshot?.verticalCutPricingLine];
  return [...lines, ...operations].flatMap((line: any) => {
    if (!line || typeof line.quantity !== 'string' || typeof line.amountToman !== 'string' ||
        (snapshot?.materialPricing?.reason === 'paid-in-source-product' &&
        ['base-material', 'slab-material'].includes(line.lineId)) || line.lineId === 'mandatory' || !new D(line.quantity).gt(0) || !new D(line.amountToman).gt(0)) return [];
    return [{ quantity: line.quantity, amount: line.amountToman, material: ['slab-material', 'base-material'].includes(line.lineId) }];
  });
}

// Only the approved services for this side of a partner sale enter its ledger.
export function partnerServiceComponents(services?: readonly Pick<SalesComponent, 'quantity' | 'amount'>[], factor = 1) {
  return services?.map(({ quantity, amount }) => ({ quantity, amount: new D(amount).mul(factor).toFixed(), material: false }));
}

export function runningAmount(total: string, currency: string, interval: Interval,
  components: SalesComponent[] = [], cut?: WidthCut) {
  const full = new D(total), contracted = new D(interval.contractedQuantity);
  const rest = components.reduce((value, part) => value.minus(part.amount), full);
  if (!contracted.gt(0) || rest.lt(0)) throw new Error('Invalid approved billing components');
  const scale = rialScale(currency);
  const at = (end: string) => {
    const n = new D(end);
    if (n.eq(contracted)) return full;
    const prorate = (value: InstanceType<typeof D>) => value.mul(n).div(contracted);
    const money = (value: InstanceType<typeof D>) => value.toDP(scale, D.ROUND_HALF_UP);
    return components.reduce((sum, part) => {
      const q = new D(part.quantity);
      const billed = part.material && cut
        ? widthCutShare(cut, { ...interval, beforeQuantity: '0', afterQuantity: end }).area
        : prorate(q).toDP(3, part.material ? D.ROUND_CEIL : D.ROUND_HALF_UP);
      return sum.plus(money(billed.mul(part.amount).div(q)));
    }, money(prorate(rest)));
  };
  return at(interval.afterQuantity).minus(at(interval.beforeQuantity));
}

// Freeze a single distribution for a whole contract, independent of truck order.
export function distributeSalesAmount(total: string, currency: string,
  rows: readonly { productRowId: string; basis: string }[]) {
  const basis = rows.reduce((sum, row) => sum.plus(row.basis), new D(0));
  if (new D(total).lt(0) || (!basis.gt(0) && !new D(total).isZero())) throw new Error('Invalid sales allocation basis');
  let prior = new D(0);
  const shares = new Map<string, string>();
  for (const row of rows) {
    if (shares.has(row.productRowId) || new D(row.basis).lt(0)) throw new Error('Invalid sales row');
    const end = prior.plus(row.basis);
    shares.set(row.productRowId, end.eq(prior) ? '0' : runningAmount(total, currency, {
      beforeQuantity: prior.toFixed(), afterQuantity: end.toFixed(), contractedQuantity: basis.toFixed(),
    }).toFixed());
    prior = end;
  }
  return shares;
}
