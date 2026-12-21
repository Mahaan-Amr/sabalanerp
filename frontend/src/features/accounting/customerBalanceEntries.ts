import type { AccountItem, CustomerAccount } from './customerAccountModel';
import { allocationSearch, customerAllocationData, ZERO } from './customerAllocationPlan';
import { recordForPostedItem } from './customerPostedLinks';

export const balanceFilters = [
  { value: 'all', label: 'همه' }, { value: 'open', label: 'بدهی‌های باز' },
  { value: 'settled', label: 'بدهی‌های تسویه‌شده' }, { value: 'free', label: 'اعتبار آزاد' },
  { value: 'designated', label: 'پیش‌دریافت‌های تخصیص‌یافته' },
  { value: 'reserved', label: 'مبالغ رزروشده' }, { value: 'overdue', label: 'معوق' },
] as const;
export type BalanceFilter = typeof balanceFilters[number]['value'];
type Entry = {
  key: string; category: Exclude<BalanceFilter, 'all' | 'overdue'> | 'credit';
  title: string; label: string; at: string; amount: string; item?: AccountItem;
  voucher?: string | null; overdue?: boolean; detail?: string;
};

export function customerBalanceEntries(account: CustomerAccount, filter: BalanceFilter, search: string) {
  const contracts = new Map(account.contracts.map(row => [row.id, 'قرارداد ' + row.contractNumber]));
  const contract = (id?: string | null) => id ? contracts.get(id) || 'قرارداد تاریخی' : 'مستقل از قرارداد';
  const entries: Entry[] = [];
  const query = allocationSearch(search);
  const add = (entry: Entry, ...terms: (string | null | undefined)[]) => {
    if (filter !== 'all' && filter !== entry.category && !(filter === 'overdue' && entry.overdue)) return;
    if (query && !allocationSearch([entry.title, entry.label, entry.detail, ...terms].join(' ')).includes(query)) return;
    entries.push(entry);
  };
  const sources = customerAllocationData(account).sources;
  const available = new Map(sources.filter(row => !row.unavailable).map(row => [row.key, row.remaining]));
  for (const item of account.activityItems) {
    const isCredit = item.kind === 'CREDIT';
    const free = available.get('credit:' + item.id);
    const open = BigInt(item.remainingRials) > ZERO;
    const overdue = !isCredit && open && (item.agingDays > 0 || item.sourceKind === 'BOUNCED_CHECK');
    const label = isCredit ? (free ? 'اعتبار آزاد' : 'سابقه بستانکاری') :
      !open ? 'بدهی تسویه‌شده' : overdue ? 'بدهی معوق' : 'بدهی باز';
    add({ key: 'item:' + item.id, category: isCredit ? (free ? 'free' : 'credit') : open ? 'open' : 'settled',
      title: item.invoiceNumber || item.description || label, label: label + ' · ' + contract(item.contractId),
      at: item.dueAt, amount: free?.toString() ?? item.remainingRials, overdue, item },
      item.description, recordForPostedItem(account, item)?.systemInvoiceNumber);
  }
  const receipts = new Map(account.receipts.map(row => [row.id, row]));
  for (const source of sources) {
    if (!source.receiptId || source.unavailable) continue;
    const receipt = receipts.get(source.receiptId)!;
    add({ key: source.key, category: 'free', title: source.label, label: 'اعتبار آزاد',
      at: receipt.occurredAt, amount: source.remaining.toString(), voucher: receipt.postedVoucherId,
      detail: source.note || receipt.payerName }, receipt.id);
  }
  for (const measure of account.measures ?? []) {
    if (measure.key !== 'designated' && measure.key !== 'reserved') continue;
    const reserved = measure.key === 'reserved';
    for (const row of measure.rows) {
      const positive = BigInt(row.amountRials) > ZERO;
      add({ key: measure.key + ':' + row.id, category: measure.key,
        title: contract(row.contractId), at: row.at, amount: row.amountRials,
        label: reserved ? (positive ? 'رزرو از پیش‌دریافت' : 'کاهش رزرو') :
          (positive ? 'تخصیص پیش‌دریافت' : 'کاهش پیش‌دریافت'),
        voucher: row.voucherId, detail: row.label }, row.invoiceId, row.receiptId, row.creditItemId);
    }
  }
  return entries.sort((a,b) => Date.parse(b.at) - Date.parse(a.at));
}
