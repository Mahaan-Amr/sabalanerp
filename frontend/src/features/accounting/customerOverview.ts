import { accountMoney, freeReceiptRials, refundableReceiptRials, type CustomerAccount } from './customerAccountModel';

export type OverviewTab = 'items' | 'contracts' | 'receipts' | 'records';
export type OverviewLine = {
  id: string; label: string; at: string; amountRials: string;
  contractId?: string | null; voucherId?: string | null;
};
export type OverviewCard = {
  key: string; label: string; tab: OverviewTab; rows: OverviewLine[]; value: string;
  toman?: string; hint?: string;
};
const zero = BigInt(0);
export const rialText = (value: string) => BigInt(value).toLocaleString('fa-IR') + ' ریال';

export function customerOverview(account: CustomerAccount, currentContracts: string): OverviewCard[] {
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
  const standalone: OverviewLine[] = [];
  const refundable: OverviewLine[] = [];
  const unassigned: OverviewLine[] = [];
  const receiptLabels = new Map(receipts?.rows.map(row => [row.id, row.label]));
  for (const receipt of account.receipts) {
    const row = { id:receipt.id, label:receiptLabels.get(receipt.id) ?? 'دریافت', at:receipt.occurredAt,
      contractId:receipt.contractId, voucherId:receipt.postedVoucherId };
    const free = freeReceiptRials(receipt);
    const cash = refundableReceiptRials(receipt);
    if (BigInt(free) > zero) unassigned.push({ ...row, amountRials:free });
    if (BigInt(cash) > zero) refundable.push({ ...row, amountRials:cash });
  }
  for (const item of account.openItems) {
    if (item.kind !== 'CREDIT') continue;
    const row = { id:item.id, label:item.invoiceNumber || item.description || 'بستانکاری',
      at:item.postedAt, contractId:item.contractId, voucherId:item.ledgerVoucherId };
    const free = item.freeRials ?? item.remainingRials;
    if (BigInt(free) > zero) standalone.push({ ...row, amountRials:free });
    if (BigInt(item.refundableRials ?? '0') > zero) refundable.push({ ...row, amountRials:item.refundableRials! });
  }
  function card(key:string, label:string, tab:OverviewTab, rows:OverviewLine[], available = true, hint?:string): OverviewCard {
    const total = rows.reduce((sum,row) => sum + BigInt(row.amountRials), zero).toString();
    const primary = key === 'standalone' || key === 'refundable';
    return { key, label, tab, rows, hint, value: !available ? 'نیازمند بررسی' : primary ? accountMoney(total) : rialText(total),
      toman: available && !primary ? accountMoney(total) : undefined };
  }
  return [
    card('finalized', 'مجموع مالی کل قراردادها', 'contracts', finalized,
      finalized.length === eligible.length && metric('finalized')?.amountRials !== null, 'قراردادهای قطعی معتبر'),
    card('netReceipts', 'مجموع کل دریافتی‌ها', 'receipts', net, receipts?.amountRials != null,
      'پس از کسر استرداد و مبلغ برگشتی چک'),
    card('exited', 'خالص فاکتورهای فروش خارج‌شده', 'records', account.exitedSales ?? [], !!account.exitedSales,
      'پس از اصلاحات و برگشت از فروش'),
    card('unassigned', 'مجموع مبالغ اختصاص‌نیافته (پیش‌دریافت‌ها)', 'items', unassigned, true, 'فقط مانده آزاد دریافت‌ها'),
    card('standalone', 'بستانکاری مستقل آزاد', 'items', standalone),
    card('refundable', 'قابل استرداد نقدی', 'receipts', refundable, true, 'پس از وصول و کسر مصرف معتبر'),
    { key:'current', label:'مبلغ قراردادهای جاری', tab:'contracts', rows:[], value:currentContracts || 'بدون قرارداد جاری',
      hint:'مبلغ قرارداد، بدهی قطعی نیست' },
  ];
}
