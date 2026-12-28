import { toPersianDigits as fa } from '@/lib/numberFormat';

// Display only. Never change document identifiers used for navigation, posting or reconciliation.
const internal = /\b(?:ACC-(?:\d{4}-)?[\da-f-]+|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}|c[a-z0-9]{24})\b/gi;
export function accountText(value?: string | null, fallback = '') {
  const clean = (value || '').replace(/\bTRIP-(\d+)-\d+\b/gi,'فاکتور خروج $1')
    .replace(/\bL-(\d{8}-\d+)\b/g,'$1').replace(/\bB-(\d+)\b/g,'$1')
    .replace(internal,'').replace(/(?:^|\s*·\s*)(?:سند|رسید)\s*(?=·|$)/g,'')
    .replace(/^[\s·،]+|[\s·،]+$/g,'').trim();
  return fa(clean || fallback);
}

type Movement = {label:string; dispatchNumber?:string; project?:string; contract?:string; cheque?:string; receipt?:string; voucher?:string};
export function movementCaption(row:Movement, waybill?:string) {
  const exit = accountText(row.dispatchNumber);
  const title = accountText(row.label.replace(/TRIP-\d+-\d+/gi, exit ? 'فاکتور خروج '+exit : '$&'), 'رویداد مالی');
  const bill = accountText(waybill);
  const references = [
    exit && !title.includes('فاکتور خروج '+exit) && !title.includes('فاکتور '+exit) && 'فاکتور خروج '+exit,
    row.project && 'پروژه '+accountText(row.project),
    row.contract && 'قرارداد '+accountText(row.contract),
    bill && 'بارنامه '+bill,
    row.receipt && accountText(row.receipt) && 'رسید '+accountText(row.receipt),
    row.cheque && 'چک '+accountText(row.cheque),
    row.voucher && row.voucher !== row.receipt && accountText(row.voucher) && 'سند '+accountText(row.voucher),
  ].filter(Boolean);
  return {title, detail:references.join(' · ')};
}

export function evidenceText(value: string, contracts: readonly {id:string;contractNumber:string}[] = []) {
  return accountText(String(value ?? '').replace(/\bc[a-z0-9]{24}\b/gi, id => contracts.find(row => row.id === id)?.contractNumber || id), 'سند مالی');
}
