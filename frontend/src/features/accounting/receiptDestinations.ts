import type { CustomerAccount } from './customerAccountModel';

type Receipt = CustomerAccount['receipts'][number];
type Destination = {
  id: string;
  amount: bigint;
  entries: { id: string; voucher: string; date: string; amount: bigint }[];
};

export function receiptDestinations(receipt: Pick<Receipt, 'allocations'>) {
  const groups = new Map<string, Destination>();
  for (const allocation of receipt.allocations) {
    if (allocation.reversedAt) continue;
    for (const line of allocation.lines) {
      const id = line.openItemId;
      const group: Destination = groups.get(id) ?? { id, amount: BigInt(0), entries: [] };
      const amount = BigInt(line.amountRials);
      group.amount += amount;
      const last = group.entries[group.entries.length - 1];
      if (last?.id === allocation.id) last.amount += amount;
      else group.entries.push({id: allocation.id, date: allocation.createdAt, voucher: allocation.ledgerVoucherId, amount});
      groups.set(id, group);
    }
  }
  return Array.from(groups.values());
}

export function receiptAdvances(account: Pick<CustomerAccount, 'advanceMovements'>, receiptId: string) {
  const contracts = new Map<string, bigint>();
  for (const movement of account.advanceMovements ?? []) {
    if (movement.receiptId !== receiptId) continue;
    contracts.set(movement.contractId, (contracts.get(movement.contractId) ?? BigInt(0)) + BigInt(movement.deltaRials));
  }
  return Array.from(contracts).filter(([,amount]) => amount > BigInt(0));
}
