import { ExactQuantityDecimal, exactQuantityText } from './exactQuantity';

export function calculateLogisticsLinearQuantity(
  khatRas: InstanceType<typeof ExactQuantityDecimal>,
  pieceCount: InstanceType<typeof ExactQuantityDecimal>,
  plus: InstanceType<typeof ExactQuantityDecimal>,
  minus: InstanceType<typeof ExactQuantityDecimal>,
) {
  return new ExactQuantityDecimal(exactQuantityText(khatRas.mul(pieceCount).plus(plus).minus(minus)));
}

// Apply once per driver after arithmetic. Signed pricing and historical evidence retain their scale.
export const normalizeLoadingQuantity = (value: string | InstanceType<typeof ExactQuantityDecimal>, unit: string) => {
  const amount = new ExactQuantityDecimal(value);
  return unit === 'meter' || unit === 'm'
    ? amount.toDecimalPlaces(2, ExactQuantityDecimal.ROUND_HALF_UP)
    : amount;
};
