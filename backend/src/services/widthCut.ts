import { ExactQuantityDecimal as D } from './exactQuantity';

export type WidthCut = { rounding?: 'width-ceil-v2'; lengthNumerator: string; divisor: string; width: string; area: string };
export type Interval = { contractedQuantity: string; beforeQuantity: string; afterQuantity: string };

// Original two-place snapshots have no rounding field, even when the total is integral.
export const widthCutDigits = (cut: WidthCut) => cut.rounding === 'width-ceil-v2' ? 3 : 2;

export function widthCut(value: unknown): WidthCut | undefined {
  if (value == null) return;
  const cut = value as WidthCut;
  if ((cut.rounding !== undefined && cut.rounding !== 'width-ceil-v2') ||
      typeof cut.divisor !== 'string' || !/^[1-9]\d*$/.test(cut.divisor) || !Number.isSafeInteger(Number(cut.divisor)) ||
      ![cut.lengthNumerator, cut.width, cut.area].every(n => typeof n === 'string' && /^\d+(?:\.\d+)?$/.test(n) && new D(n).gt(0)) ||
      !new D(cut.lengthNumerator).mul(cut.width).div(cut.divisor).toDP(widthCutDigits(cut), D.ROUND_CEIL).eq(cut.area))
    throw new Error('Invalid width-cut material evidence');
  return cut;
}

// Difference of cumulative ceilings. Never scale the already rounded area.
export function widthCutShare(cut: WidthCut, interval: Interval) {
  const total = new D(interval.contractedQuantity);
  const before = new D(interval.beforeQuantity), after = new D(interval.afterQuantity);
  if (!total.gt(0) || before.lt(0) || after.lt(before) || after.gt(total))
    throw new Error('Invalid width-cut interval');
  const endpoint = (q: InstanceType<typeof D>, factor: string) =>
    q.mul(cut.lengthNumerator).mul(factor).div(total.mul(cut.divisor)).toDP(widthCutDigits(cut), D.ROUND_CEIL);
  const delta = (factor: string) => endpoint(after, factor).minus(endpoint(before, factor));
  return { length: delta('1'), area: delta(cut.width) };
}

// Services follow the shipped product. Only the base material uses billed m².
export function widthCutGross(cut: WidthCut, interval: Interval, gross: string, base: string, currency: string) {
  const material = new D(base), other = new D(gross).minus(material);
  if (!material.gt(0) || other.lt(0)) throw new Error('Invalid width-cut material amount');
  const scale = ['IRT', 'TOMAN', 'تومان'].includes(currency.trim().toUpperCase()) ? 1 : 0;
  const digits = new D(gross).decimalPlaces() <= scale ? scale : 12;
  const cumulative = (end: string) => {
    const area = widthCutShare(cut, { ...interval, beforeQuantity: '0', afterQuantity: end }).area;
    return material.mul(area).div(cut.area).plus(other.mul(end).div(interval.contractedQuantity))
      .toDP(digits, D.ROUND_HALF_UP);
  };
  return cumulative(interval.afterQuantity).minus(cumulative(interval.beforeQuantity));
}
