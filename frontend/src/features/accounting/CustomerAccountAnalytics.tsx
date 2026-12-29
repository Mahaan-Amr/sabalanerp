'use client';
import { CustomerReferences } from './CustomerReferences';
import { accountText } from './customerDisplay';
import { useState } from 'react';
import { dateFa } from './accountingUi';
import { ErpButton, ErpCard, ErpEmptyState, ErpSection } from '@/components/erp';
import { accountMoney, type CustomerAccount } from './customerAccountModel';
import { customerAccountInsights } from './customerAccountInsights';
import CustomerReconciliation from './CustomerReconciliation';
import styles from './customerAccountWorkspace.module.css';

export default function CustomerAccountAnalytics({ account, openEvidence, evidenceLoading }: {
  account: CustomerAccount; openEvidence:(id:string)=>void; evidenceLoading:boolean;
}) {
  return <div className="space-y-4">
    <AccountMeasures measures={account.measures} openEvidence={openEvidence} evidenceLoading={evidenceLoading} />
    {account.reconciliation && <CustomerReconciliation report={account.reconciliation} />}
    <DebtAnalysis account={account} />
  </div>;
}

export function AccountMeasures({measures,openEvidence,evidenceLoading}:{
  measures:CustomerAccount['measures']; openEvidence:(id:string)=>void; evidenceLoading:boolean;
}) {
  const [selected,setSelected] = useState('net');
  const current = measures?.find(row=>row.key===selected);
  if (!current) return null;
  return <ErpSection title="شاخص‌های حساب" description="رزرو بخشی از پیش‌دریافت است. مانده خالص فقط از دفتر به دست می‌آید.">
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {measures?.map(metric=><div key={metric.key} data-measure={metric.key}>
          <ErpButton className="w-full whitespace-normal" label={metric.label+' · '+(metric.amountRials===null?'نیازمند بررسی':accountMoney(metric.amountRials))}
            onClick={()=>setSelected(metric.key)} tone={metric.key===selected?'primary':'neutral'} />
        </div>)}
      </div>
      <h3 aria-live="polite" className="my-4 font-semibold">گردش {current.label}</h3>
      {!current.rows.length && <ErpEmptyState title={current.amountRials===null?'مبلغ قابل تأیید نیست':'گردشی ثبت نشده است'} />}
      <div className="space-y-2" data-measure-detail={current.key}>
        {current.rows.map(row=>{
          const voucher = row.voucherId;
          const references = { 'رسید':row.groupId, 'جزء دریافت':row.receiptId, 'اعتبار':row.creditItemId,
            'قرارداد':row.contractId, 'فاکتور':row.invoiceId, 'منشأ تخصیص':row.originId, 'چک':row.checkInstrumentId };
          return <ErpCard key={row.id} className="space-y-2 p-4 text-sm">
            <div className="flex flex-wrap justify-between gap-2"><strong className="break-all">{accountText(row.label, "گردش مالی")}</strong><strong>{accountMoney(row.amountRials)}</strong></div>
            <p>{dateFa(row.at)}</p>
            <CustomerReferences values={references} />
            {voucher &&
              <ErpButton label="مشاهده سند" tone="neutral" disabled={evidenceLoading} onClick={()=>openEvidence(voucher)} />}
          </ErpCard>;
        })}
      </div>
    </ErpSection>;
}

function DebtAnalysis({ account }: { account: CustomerAccount }) {
  const insight = customerAccountInsights(account);
  if (insight.original === BigInt(0)) return <ErpEmptyState title="بدهی قطعی ثبت نشده است" />;
  return <div className={styles.analytics}>
    <ErpSection title="تسویه بدهی‌های قطعی"><div className={styles.chart}>
      <svg viewBox="0 0 120 120" className={styles.donut} role="img" aria-label={`${insight.percent.toLocaleString('fa-IR')} درصد تسویه یا مصرف`}>
        <circle cx="60" cy="60" r="48" fill="none" stroke="var(--sds-surface-subtle)" strokeWidth="12" />
        <circle cx="60" cy="60" r="48" fill="none" stroke="var(--sds-success)" strokeWidth="12" pathLength="100" strokeDasharray={`${insight.percent} 100`} transform="rotate(-90 60 60)" />
        <text x="60" y="65" textAnchor="middle" fill="var(--sds-text-primary)" fontSize="22">{insight.percent.toLocaleString('fa-IR')}٪</text>
      </svg>
      <div className="space-y-3 text-sm"><p className={styles.success}>✓ تسویه / مصرف: {accountMoney(insight.consumed.toString())}</p><p>مانده: {accountMoney(insight.remaining.toString())}</p></div>
    </div><p className="mt-3 text-xs sds-text-secondary">بر مبنای اقلام قطعی؛ مبلغ قرارداد در این نمودار محاسبه نمی‌شود.</p></ErpSection>
    <ErpSection title="سن بدهی"><div className="space-y-4">{insight.buckets.map((bucket, index) => <div key={bucket.label}>
      <div className="mb-2 flex flex-wrap justify-between gap-2 text-sm"><span>{bucket.label}</span><strong>{accountMoney(bucket.amountRials)}</strong></div>
      <div className={styles.track}><div style={{ width: `${bucket.percent}%`, background: index === 0 ? 'var(--sds-accent)' : 'var(--sds-danger)' }} /></div>
    </div>)}</div></ErpSection>
  </div>;
}
