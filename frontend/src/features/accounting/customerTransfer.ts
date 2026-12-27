import { previewRials } from './customerFinanceDraft';

export function transferPreview(value: string, available?: string) {
  const amount = previewRials(value);
  if (!available || !amount || amount <= BigInt(0) || amount > BigInt(available)) return null;
  return { amount: amount.toString(), remaining: (BigInt(available) - amount).toString() };
}

export function outgoingTransfers<T extends { sourceKind: string; transferReversed?: boolean; ledgerVoucherId: string }>(items: T[]) {
  return items.filter(row => row.sourceKind === 'TRANSFER_OUT' && !row.transferReversed && row.ledgerVoucherId);
}
