import { ExactQuantityDecimal as D } from '../exactQuantity';
import type { CutAreaShare } from '../partnerSales/fulfillment/cutArea';
import type { PartnerProductPrintDetails } from '../../utils/partnerProductPrint';
import { cutAreaAmount } from '../partnerSales/fulfillment/cutAreaAmount';

export type RetailCharge = {
  category: string; description: string; code: string;
  quantity: string; unit: string; rate: string; total: string;
};

// The customer print projection already checks the revision's prices against
// the signed retail total. Never use the accompanying wholesale invoice rates.
export function partnerRetailCharges(details: PartnerProductPrintDetails | undefined,
  cut: CutAreaShare, currency: string, material: string, fullRials: string, grossRials: string): RetailCharge[] | undefined {
  if (!details?.materialAmount || !new D(details.materialAmount).eq(material) || !new D(material).gt(0)) return;
  const rials = (value: string) => new D(value).mul(currency === 'IRT' ? 10 : 1);
  const base = rials(material);
  const approvedStone = cutAreaAmount(base.toFixed(), 'IRR', cut);
  const materialRate = details.materialRate ? rials(details.materialRate) : base.div(cut.totalMaterial);
  if (!materialRate.mul(cut.totalMaterial).toDP(0, D.ROUND_HALF_UP).eq(base)) return;
  const materialTotal = materialRate.mul(cut.material).toDP(0, D.ROUND_HALF_UP);
  const result: RetailCharge[] = [{ category: 'سنگ مصرفی', description: 'سهم سنگ مصرفی بارگیری',
    code: details.code ?? '', quantity: cut.material, unit: 'squareMeter',
    rate: materialRate.toFixed(), total: materialTotal.toFixed() }];
  const serviceTotal = new D(fullRials).minus(base);
  const loadedServices = new D(grossRials).minus(approvedStone);
  if (serviceTotal.lt(0) || loadedServices.lt(0)) return;
  const charges = [...details.operations.filter(op => op.amount && new D(op.amount).gt(0)),
    ...details.mandatory.map(op => ({ ...op, code: '', quantity: undefined, unit: '', rate: undefined,
      name: op.name + ' ' + op.percentage + '٪' }))];
  const before = new D(cut.beforeFinished), after = before.plus(cut.finished);
  const at = (quantity: string, end: InstanceType<typeof D>) =>
    new D(quantity).mul(end).div(cut.totalFinished).toDP(3, D.ROUND_HALF_UP);
  let subtotal = new D(0), allocated = new D(0);
  for (const op of charges) {
    subtotal = subtotal.plus(rials(op.amount!));
    if (subtotal.gt(serviceTotal) || serviceTotal.isZero()) return;
    const quantity = op.quantity ? at(op.quantity, after).minus(at(op.quantity, before)) : undefined;
    const rate = op.rate ? rials(op.rate) : undefined;
    const amount = rials(op.amount!);
    if (rate && op.quantity && !rate.mul(op.quantity).toDP(0, D.ROUND_HALF_UP).eq(amount)) return;
    const share = (end: InstanceType<typeof D>) => amount.mul(end).div(cut.totalFinished).toDP(0, D.ROUND_HALF_UP);
    const total = quantity && rate ? quantity.mul(rate).toDP(0, D.ROUND_HALF_UP) : share(after).minus(share(before));
    result.push({ category: 'category' in op ? op.category : 'حکمی', description: op.name,
      code: op.code ?? '', unit: op.unit ?? '', rate: op.rate ? rials(op.rate).toFixed() : '',
      quantity: quantity?.toFixed() ?? '', total: total.toFixed() });
    allocated = allocated.plus(total);
  }
  if (!subtotal.eq(serviceTotal)) return;
  const adjustment = new D(grossRials).minus(allocated).minus(materialTotal);
  if (!adjustment.isZero()) result.push({ category: 'تعدیل', description: 'تعدیل گرد کردن',
    code: '', unit: '', quantity: '', rate: '', total: adjustment.toFixed() });
  return result;
}
