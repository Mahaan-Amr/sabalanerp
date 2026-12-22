import { ErpSection } from '@/components/erp';
import { toPersianDigits } from '@/lib/numberFormat';
import { getContractPaymentMethodLabel } from '@/features/sales/contractPaymentPresentation';
import { contractLifecycleLabel } from '@/features/sales/contractLifecyclePresentation';
import { accountMoney, type CustomerAccount } from './customerAccountModel';

const tehran = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
  timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit',
});

function paymentDate(value: string) {
  if (/^1[34]\d{2}[-/]/.test(value)) return toPersianDigits(value.split('T')[0].replace(/-/g, '/'));
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'نامشخص' : tehran.format(date);
}

export default function CustomerContractTerms({ contracts }: { contracts: CustomerAccount['contracts'] }) {
  if (!contracts.length) return null;
  return <ErpSection title="روش پرداخت قراردادها">
    <p className="mb-3 text-xs sds-text-secondary">این مبالغ توافق فروش هستند و به‌عنوان دریافت در حساب ثبت نمی‌شوند.</p>
    <div className="space-y-4" role="region" aria-label="روش پرداخت قراردادها">
      {contracts.map(contract => {
        const terms = contract.salesTerms;
        return <article key={contract.id} className="min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--sds-surface-subtle)] px-3 py-2 text-sm">
            <h3 className="font-bold">قرارداد {toPersianDigits(contract.contractNumber)} · {contract.titlePersian}</h3>
            <span className="text-xs sds-text-secondary">{contractLifecycleLabel(contract)}{contract.isInactive && ' · غیرفعال'}{terms?.historical && ' · نسخه بایگانی'}</span>
            <strong>{accountMoney(contract.totalAmount, contract.currency)}</strong>
          </div>
          {!terms?.rows.length && <p className="p-3 text-sm sds-text-muted">جزئیات روش پرداخت در دسترس نیست.</p>}
          {terms?.rows.map((row, i) => <div key={i} className="border-b border-[var(--sds-border-subtle)] px-3 py-3 text-sm [overflow-wrap:anywhere]">
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <strong className="sds-text-primary">{getContractPaymentMethodLabel(row.paymentMethod, row.cashType)}</strong>
              <strong>{accountMoney(row.amount, row.currency)}</strong>
              {row.paymentDate && <span>{row.paymentMethod === 'CHECK' ? 'سررسید' : 'تاریخ پرداخت'} {paymentDate(row.paymentDate)}</span>}
              {row.handoverDate && <span>تحویل چک {paymentDate(row.handoverDate)}</span>}
            </div>
            <div className="flex flex-wrap gap-x-5 text-xs leading-6 sds-text-secondary">
              {row.checkNumber && <span>شماره چک {toPersianDigits(row.checkNumber)}</span>}
              {row.checkOwnerName && <span>صاحب چک {row.checkOwnerName}</span>}
              {row.notes && <span className="whitespace-pre-line">{row.notes}</span>}
            </div>
            {row.installments.map(part => <p key={part.installmentNumber} className="mt-1 text-xs sds-text-secondary">
              قسط {toPersianDigits(String(part.installmentNumber))} · {accountMoney(part.amount, row.currency)} · سررسید {paymentDate(part.dueDate)} {part.notes}
            </p>)}
          </div>)}
        </article>;
      })}
    </div>
  </ErpSection>;
}
