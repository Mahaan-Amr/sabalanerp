import { accountMoney, accountStatusLabels, type CustomerAccount } from './customerAccountModel';

type Event = { id: string; at: string; title: string; detail?: string; amount?: string; voucher?: string | null };
const advances: Record<string,string> = {
  DESIGNATE:'تخصیص پیش‌دریافت', RELEASE:'آزادسازی پیش‌دریافت', RESERVE:'رزرو پیش‌دریافت',
  UNRESERVE:'آزادسازی رزرو', CONSUME:'مصرف پیش‌دریافت',
};
const chequeLabels: Record<string,string> = { ...accountStatusLabels, RECIPIENT_RETURNED:'بازگشت از گیرنده',
  ENDORSED:'واگذاری به گیرنده', DELIVERED:'تحویل', REPLACED:'جایگزینی', CANCELLED:'لغو' };

export function customerAccountHistory(account: CustomerAccount) {
  const events: Event[] = [];
  const contracts = new Map(account.contracts.map(row => [row.id, 'قرارداد ' + row.contractNumber]));
  const contract = (id?: string | null) => id ? contracts.get(id) : undefined;
  const vouchers = new Set<string>();
  for (const row of account.movements) {
    if (row.voucherId) vouchers.add(row.voucherId);
    events.push({ id:'entry:' + row.id, at:row.recordedAt || row.at, title:row.label, detail:contract(row.contractId),
      amount:accountMoney(row.debit !== '0' ? row.debit : row.credit), voucher:row.voucherId });
  }
  // Returns with no customer credit have no statement line.
  for (const row of account.exitedSales ?? []) {
    if (row.voucherId && vouchers.has(row.voucherId)) continue;
    events.push({ id:'sale:' + row.id, at:row.at, title:row.label, detail:contract(row.contractId),
      amount:accountMoney(row.amountRials), voucher:row.voucherId });
  }
  for (const row of account.advanceMovements ?? []) {
    const delta = BigInt(row.deltaRials || '0');
    const reserved = BigInt(row.reservedDeltaRials || '0');
    const value = delta || reserved;
    events.push({ id:'advance:' + row.id, at:row.createdAt || row.occurredAt,
      title:advances[row.kind ?? ''] ?? (delta < BigInt(0) ? 'کاهش پیش‌دریافت' : 'تغییر پیش‌دریافت'),
      detail:[contract(row.contractId), row.reason].filter(Boolean).join(' · '),
      amount:accountMoney(String(value < BigInt(0) ? -value : value)) });
  }
  const checks = new Set<string>();
  for (const cheque of [...account.treasuryChecks, ...(account.openingChequeHistory ?? [])]) {
    const history = 'basis' in cheque ? cheque.events : cheque.history;
    for (const event of history ?? []) {
      const id = 'check:' + cheque.id + ':' + event.sequence;
      if (checks.has(id)) continue;
      checks.add(id);
      events.push({ id, at:'createdAt' in event ? String(event.createdAt) : event.occurredAt,
        title:'چک ' + cheque.serialNumber + ' · ' + (chequeLabels[event.eventType] ?? event.eventType),
        voucher:event.ledgerVoucherId });
    }
  }
  for (const row of account.collections ?? []) events.push({ id:'collection:' + row.id, at:row.createdAt,
    title:'پیگیری وصول', detail:[row.ownerName,row.note].filter(Boolean).join(' · '),
    amount:row.amountRials ? accountMoney(row.amountRials) : undefined });
  const opening = account.openingReview;
  if (opening) events.push({ id:'opening:' + opening.id, at:opening.createdAt || opening.basisAt,
    title:'بررسی افتتاحیه', amount:accountMoney(opening.totalRials) });
  for (const row of account.openingAttributions ?? []) events.push({ id:'link:' + row.id, at:row.createdAt,
    title:'تطبیق انتساب افتتاحیه', detail:[contract(row.contractId),row.reference,row.reason].filter(Boolean).join(' · ') });
  for (const row of account.contracts) events.push({ id:'contract:' + row.id, at:row.createdAt,
    title:'ثبت قرارداد ' + row.contractNumber, detail:row.titlePersian, amount:accountMoney(row.totalAmount,row.currency) });
  for (const row of account.financialRecords) {
    const detail = [contract(row.contractId),row.systemInvoiceNumber].filter(Boolean).join(' · ');
    const amount = accountMoney(row.amount,row.currency);
    events.push({ id:'record:' + row.id, at:row.createdAt, title:'ثبت ' + (accountStatusLabels[row.kind] ?? 'رکورد مالی'), detail, amount });
    if (row.financiallyApprovedAt) events.push({ id:'approval:' + row.id, at:row.financiallyApprovedAt, title:'تأیید مالی', detail, amount });
  }
  for (const row of account.receivables) if (row.createdAt) events.push({ id:'receivable:' + row.id,
    at:row.createdAt, title:'ثبت دریافتنی', detail:contract(row.contractId), amount:accountMoney(row.originalAmount,row.currency) });
  for (const row of account.payments) {
    const at = row.createdAt || row.occurredAt;
    if (at) events.push({ id:'payment:' + row.id, at, title:'ثبت پرداخت قرارداد',
      detail:[contract(row.contractId),accountStatusLabels[row.method],row.checkNumber].filter(Boolean).join(' · '),
      amount:accountMoney(row.amount,row.currency) });
  }
  return events.sort((a,b) => Date.parse(b.at) - Date.parse(a.at) || b.id.localeCompare(a.id));
}
