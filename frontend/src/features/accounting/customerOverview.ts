import { freeReceiptRials, type CustomerAccount } from './customerAccountModel';

export type OverviewTab = 'items' | 'contracts' | 'receipts' | 'records';
export type OverviewLine = {
  id: string; label: string; at: string; amountRials: string;
  contractId?: string | null; voucherId?: string | null;
};
export type OverviewCard = {
  key: 'finalized' | 'netReceipts' | 'exited' | 'unassigned'; label: string; tab: OverviewTab; rows: OverviewLine[]; value: string;
};
const zero = BigInt(0);
export const rialText = (value: string) => BigInt(value).toLocaleString('fa-IR') + ' ریال';

export function customerOverview(account: CustomerAccount): OverviewCard[] {
  const metric = (key: string) => account.measures?.find(row => row.key === key);
  const receipts = metric('receipts');
  const net = [...(receipts?.rows ?? [])];
  for (const refund of account.refunds) {
    if (!refund.reversalVoucherId) net.push({ id: 'refund:' + refund.id, label: 'استرداد وجه',
      at: refund.occurredAt, amountRials: String(-BigInt(refund.amountRials)), voucherId: refund.postedVoucherId });
  }
  const eligible = account.contracts.filter(row => !row.isInactive && !['EXPIRED','CANCELLED'].includes(row.status)
    && (row.currentFinal ?? Boolean(row.advance)));
  const finalized = eligible.flatMap(row => row.advance?.grossRials != null ? [{
    id: row.id, contractId: row.id, at: row.createdAt, label: 'قرارداد ' + row.contractNumber + ' · ' + row.titlePersian,
    amountRials: row.advance.grossRials,
  }] : []);
  const unassigned: OverviewLine[] = [];
  const receiptLabels = new Map(receipts?.rows.map(row => [row.id, row.label]));
  for (const receipt of account.receipts) {
    const row = { id:receipt.id, label:receiptLabels.get(receipt.id) ?? 'دریافت', at:receipt.occurredAt,
      contractId:receipt.contractId, voucherId:receipt.postedVoucherId };
    const free = freeReceiptRials(receipt);
    if (BigInt(free) > zero) unassigned.push({ ...row, amountRials:free });
  }
  function card(key: OverviewCard['key'], label: string, tab: OverviewTab, rows: OverviewLine[], available = true): OverviewCard {
    const total = rows.reduce((sum, row) => sum + BigInt(row.amountRials), zero);
    return { key, label, tab, rows, value: available ? rialText(String(total)) : 'نیازمند بررسی' };
  }
  return [
    card('finalized', 'قراردادها', 'contracts', finalized,
      finalized.length === eligible.length && metric('finalized')?.amountRials !== null),
    card('netReceipts', 'دریافت‌ها', 'receipts', net, receipts?.amountRials != null),
    card('exited', 'فاکتورهای فروش', 'records', account.exitedSales ?? [], !!account.exitedSales),
    card('unassigned', 'پیش‌دریافت', 'items', unassigned),
  ];
}
