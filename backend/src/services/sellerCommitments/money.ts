import { Prisma } from '@prisma/client';

// Dispatch amounts retain twelve fractional digits. Keep that precision when converting and summing a month.
export const CommitmentDecimal = Prisma.Decimal.clone({precision: 100});
export const rialUnits = ['RIAL', 'IRR', 'ریال'];
export const tomanUnits = ['TOMAN', 'IRT', 'تومان'];

export function amountInToman(value: string | Prisma.Decimal, currency: string) {
  const unit = currency.trim().toUpperCase();
  const amount = new CommitmentDecimal(value);
  if (rialUnits.includes(unit)) return amount.div(10);
  return tomanUnits.includes(unit) ? amount : null;
}
