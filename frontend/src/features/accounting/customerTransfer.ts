import { previewRials } from './customerFinanceDraft';

export function transferPreview(value: string, available?: string) {
  const amount = previewRials(value);
  if (!available || !amount || amount <= BigInt(0) || amount > BigInt(available)) return null;
  return { amount: amount.toString(), remaining: (BigInt(available) - amount).toString() };
}
