import { previewRials } from './customerFinanceDraft';

export function transferPreview(value: string, available?: string) {
  const amount = previewRials(value);
  if (!available || !amount || amount <= BigInt(0) || amount > BigInt(available)) return null;
  return { amount: amount.toString(), remaining: (BigInt(available) - amount).toString() };
}

export function outgoingTransfers<T extends { sourceKind: string; transferReversed?: boolean; ledgerVoucherId: string }>(items: T[]) {
  return items.filter(row => row.sourceKind === 'TRANSFER_OUT' && !row.transferReversed && row.ledgerVoucherId);
}

export function availableCustomerCredit(row: {
  sourceKind: string; refundableRials?: string | null; freeRials?: string | null; remainingRials: string;
}, transfer: boolean) {
  if (row.sourceKind === 'DISCOUNT') return '0';
  if (transfer && !['CREDIT', 'SET_BALANCE', 'OPENING', 'TRANSFER_IN', 'PROJECT_RETURN'].includes(row.sourceKind)) return '0';
  const free = row.freeRials ?? row.remainingRials;
  const backed = row.refundableRials ?? (row.sourceKind === 'PROJECT_RETURN' ? '0' : free);
  return BigInt(backed) < BigInt(free) ? backed : free;
}
