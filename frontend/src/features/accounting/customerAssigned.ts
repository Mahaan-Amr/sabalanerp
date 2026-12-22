import type { CustomerAccount, AccountItem } from './customerAccountModel';
import { dateFa } from './accountingUi';
import { accountStatusLabels } from './customerAccountModel';
import { allocatableRials, allocationBalances, ZERO, type customerAllocationData } from './customerAllocationPlan';

const invoice = (item: AccountItem) => item.kind === 'RECEIVABLE' &&
  Boolean(item.invoiceId || item.correctionInvoiceId || ['SALE','DISPATCH_CORRECTION','DISPATCH_INVOICE'].includes(item.sourceKind));

export function allocationTotals(account: CustomerAccount, data: ReturnType<typeof customerAllocationData>) {
  const active = new Set(account.contracts.filter(row => !row.isInactive && !['EXPIRED','CANCELLED'].includes(row.status)
    && (row.currentFinal ?? Boolean(row.advance))).map(row => row.id));
  const contracts = data.debts.filter(row => row.advance && active.has(row.groupId));
  return {
    contracts: contracts.some(row => row.advance?.needsReview) ? null :
      contracts.reduce((sum,row) => sum + allocationBalances(row, ZERO).before, ZERO),
    invoices: account.openItems.filter(row => invoice(row) && row.contractId && active.has(row.contractId) && BigInt(row.remainingRials) > ZERO)
      .reduce((sum,row) => sum + BigInt(row.remainingRials), ZERO),
    receipts: allocatableRials(data.sources.filter(row => row.receiptId)),
  };
}

export type InvoiceRelease = { allocationId: string; openItemId: string; label: string; amount: string };
type Share = { key:string; at:string; label:string; source:string; amount:bigint; available:bigint;
  originId?:string; invoiceRelease?:InvoiceRelease; creditAllocationId?:string };

export function assignedShares(account: CustomerAccount) {
  const rows: Share[] = [];
  const contracts = new Map(account.contracts.map(row => [row.id, 'قرارداد ' + row.contractNumber]));
  const items = new Map(account.activityItems.map(row => [row.id,row]));
  const sources = new Map(account.receipts.map(row => [row.id, [accountStatusLabels[row.componentKind ?? 'BANK'] ?? 'دریافت', dateFa(row.occurredAt), row.payerName].filter(Boolean).join(' · ')]));
  const changes = new Map<string,bigint>();
  for (const row of account.advanceMovements ?? []) {
    if (row.originId && row.kind !== 'TRANSFER_IN') changes.set(row.originId, (changes.get(row.originId) ?? ZERO) + BigInt(row.deltaRials));
  }
  for (const row of account.advanceMovements ?? []) {
    if (row.originId && row.kind !== 'TRANSFER_IN') continue;
    const amount = BigInt(row.deltaRials) + (changes.get(row.id) ?? ZERO);
    if (amount <= ZERO) continue;
    rows.push({ key:row.id, at:row.createdAt || row.occurredAt, label:contracts.get(row.contractId) ?? 'قرارداد تاریخی',
      source:row.receiptId ? sources.get(row.receiptId) ?? 'دریافت' : 'بستانکاری', amount,
      available:BigInt(row.availableRials ?? '0'), originId:row.id });
  }
  const add = (allocation: CustomerAccount['receipts'][number]['allocations'][number], source:string, credit = false, reversible = false) => {
    if (allocation.reversedAt) return;
    for (const line of allocation.lines) {
      const item = items.get(line.openItemId);
      if (!item || !invoice(item)) continue;
      const label = [item.invoiceNumber, contracts.get(item.contractId ?? '')].filter(Boolean).join(' · ');
      const amount = BigInt(line.amountRials);
      rows.push({ key:allocation.id + ':' + item.id, at:allocation.createdAt, label, source, amount,
        available:credit && (!reversible || allocation.lines.length !== 1) ? ZERO : amount,
        creditAllocationId:credit ? allocation.id : undefined,
        invoiceRelease:credit ? undefined : {allocationId:allocation.id,openItemId:item.id,label:label + ' · ' + source,amount:line.amountRials} });
    }
  };
  for (const receipt of account.receipts) for (const allocation of receipt.allocations) add(allocation, sources.get(receipt.id) ?? 'دریافت');
  for (const allocation of account.creditAllocations ?? []) add({ ...allocation, createdAt:allocation.occurredAt,
    ledgerVoucherId:allocation.ledgerVoucherId ?? '' }, 'بستانکاری', true, allocation.reversalAvailable);
  return rows.sort((a,b) => Date.parse(b.at) - Date.parse(a.at) || b.key.localeCompare(a.key));
}
