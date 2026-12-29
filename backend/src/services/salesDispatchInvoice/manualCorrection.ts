import { AccountingCustomerTreasuryError } from '../accountingCustomerTreasury';
import { wholeRials } from '../parseCustomerAccountOperation';

export function parseManualCorrection(body: Record<string,unknown>) {
  const text = (value:unknown) => typeof value === 'string' ? value.trim() : '';
  const reason=text(body?.reason), commandId=text(body?.commandId), expectedVoucherId=text(body?.expectedVoucherId);
  const totalRials=wholeRials(text(body?.totalRials));
  if (!reason || reason.length>500 || !commandId || commandId.length>128 || !expectedVoucherId ||
      expectedVoucherId.length>128 || totalRials<=0n || totalRials>=10n**20n)
    throw new AccountingCustomerTreasuryError('INVALID_DISPATCH_CORRECTION','مبلغ مثبت، دلیل اصلاح، شناسه درخواست و آخرین سند فروش لازم است.',400);
  return {reason,commandId,expectedVoucherId,totalRials};
}

export function hasActiveReturn(returns:{id:string;status:string}[],withdrawn:{creditInvoiceId:string}[]) {
  const reversed=new Set(withdrawn.map(row=>row.creditInvoiceId));
  return returns.some(row=>(row.status==='POSTED' || row.status==='CREDIT_NOTE') && !reversed.has(row.id));
}

// Compare the portion's last automatic assessment, independent of other contracts and print metadata.
export function keepManualAmount(original:{netRials:string;taxRials:string},
  prior:readonly {sourcePayload:unknown}[], net:bigint, tax:bigint) {
  type Assessment=typeof original & {manual?:unknown};
  if (!(prior.at(-1)?.sourcePayload as Assessment|undefined)?.manual) return false;
  const basis=prior.map(row=>row.sourcePayload as Assessment).reverse().find(row=>!row.manual) ?? original;
  return BigInt(basis.netRials)===net && BigInt(basis.taxRials)===tax;
}

export type ManualCorrection=ReturnType<typeof parseManualCorrection>;
export function planManualCorrection(request:ManualCorrection, sale:{id:string;open:boolean;hasReturn:boolean;rateBasisPoints:number|null},
  prior:readonly {id:string;sourcePayload:unknown}[]) {
  for (const voucher of prior) {
    const {manual}=voucher.sourcePayload as {manual?:Omit<ManualCorrection,'totalRials'> & {totalRials:string}};
    if (manual?.commandId!==request.commandId) continue;
    if (manual.totalRials!==request.totalRials.toString() || manual.reason!==request.reason ||
        manual.expectedVoucherId!==request.expectedVoucherId)
      throw new AccountingCustomerTreasuryError('IDEMPOTENCY_KEY_REUSED','شناسه درخواست برای اصلاح دیگری استفاده شده است.');
    return {voucherId:voucher.id,replayed:true as const};
  }
  if ((prior.at(-1)?.id ?? sale.id)!==request.expectedVoucherId)
    throw new AccountingCustomerTreasuryError('DISPATCH_CORRECTION_STALE','مبلغ فاکتور تغییر کرده است. آخرین سند را بررسی کنید.');
  if (!sale.open || sale.hasReturn)
    throw new AccountingCustomerTreasuryError('DISPATCH_CORRECTION_BLOCKED','ابتدا دوره مالی یا برگشت فروش وابسته به فاکتور را تعیین تکلیف کنید.');
  if (sale.rateBasisPoints===null) return {net:request.totalRials,tax:0n};
  const rate=BigInt(sale.rateBasisPoints);
  const net=(request.totalRials*10000n+(10000n+rate)/2n)/(10000n+rate);
  return {net,tax:request.totalRials-net};
}
