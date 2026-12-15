import React from 'react';
import { ErpInlineState, ErpSection, ErpSummaryGrid } from '@/components/erp';
import { accountMoney, type CustomerAccount } from './customerAccountModel';

const actions: Record<string, string> = {
  DEBT_TOTAL: 'جمع مانده ریز بدهی‌ها را با کل بدهی باز تطبیق دهید.',
  FREE_TOTAL: 'مانده دریافت‌ها و بستانکاری مستقل را با اعتبار قابل تخصیص مقایسه کنید.',
  LEDGER: 'سرفصل‌های مطالبات و پیش‌دریافت مشتری را با مانده خالص مقایسه کنید.',
  DEBT: 'تخصیص‌های فعال بدهی و برگشت‌های آن را بررسی کنید.',
  TARGET: 'بدهی مقصد این تخصیص در پرونده پیدا نشد. منبع تخصیص را بررسی کنید.',
  CREDIT_REFUND: 'استرداد از بستانکاری مستقل را با مصرف اعتبار مقایسه کنید.',
  FREE: 'اصلاحات، استردادها و تخصیص‌های دریافت را بررسی کنید.',
  OVERDRAWN: 'مصرف بیش از موجودی است. پیش از مصرف مجدد، تخصیص‌ها و استردادها را بررسی کنید.',
  CHECK: 'شماره و مبلغ چک مرتبط با دریافت را بررسی کنید.',
  CHECK_EFFECTIVE: 'مبلغ پرداخت‌نشده یا ابطال چک را با اصلاح دریافت تطبیق دهید.',
  REFUNDABLE: 'وصول چک و مصرف قبلی وجه را پیش از استرداد بررسی کنید.',
  COLLECTION: 'سند بانکی وصول را با رویدادهای چک تطبیق دهید.',
  BANK: 'حساب مالی و مبلغ سند دریافت یا استرداد را بررسی کنید.',
};

export default function CustomerReconciliation({ report }: { report: NonNullable<CustomerAccount['reconciliation']> }) {
  return <ErpSection title="تطبیق حساب با دفتر کل">
    <div className="space-y-3">
      <ErpSummaryGrid columns={2} items={[
        { label: 'مانده دفتر کل', value: accountMoney(report.ledgerRials) },
        { label: 'اعتبار قابل تخصیص', value: accountMoney(report.allocatableRials) },
        { label: 'تخصیص فعال', value: accountMoney(report.appliedRials) },
        { label: 'جمع استرداد', value: accountMoney(report.refundedRials) },
      ]} />
      {report.issues.length ? report.issues.map((issue, index) => <div key={index} className="space-y-1 break-words text-sm">
        <ErpInlineState kind="stale" title={actions[issue.code] ?? 'اسناد حساب را بررسی کنید.'} />
        {issue.recordId && <p>شناسه رکورد <bdi className="break-all">{issue.recordId}</bdi></p>}
        {issue.code !== 'TARGET' && <p>مبلغ مورد انتظار {accountMoney(issue.expectedRials)}، مبلغ ثبت‌شده {accountMoney(issue.actualRials)}</p>}
      </div>) : <p className="sds-text-secondary text-sm">در اقلام بررسی‌شده مغایرتی پیدا نشد.</p>}
    </div>
  </ErpSection>;
}
