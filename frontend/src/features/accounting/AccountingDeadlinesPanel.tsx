'use client';

import React from 'react';
import Link from 'next/link';
import { FaCalendarAlt, FaMoneyCheckAlt, FaReceipt } from 'react-icons/fa';
import {
  ErpBadge,
  ErpButton,
  ErpDisclosure,
  ErpEmptyState,
  ErpSection,
  ErpSegmentedControl,
} from '@/components/erp';
import { dateFa, money, StatusBadge } from './accountingUi';
import {
  deadlineRegisterHref,
  deadlineRowHref,
  type DeadlineBucket,
  type DeadlineType,
} from './accountingDeadlines';

type DeadlineSelectionType = 'all' | DeadlineType;

type DeadlineItem = {
  id: string;
  type: DeadlineType;
  bucket: DeadlineBucket;
  status: string;
  dueDate: string;
  amount: string;
  currency?: string | null;
  contractId?: string | null;
  partnerContext?: { caseNumber: string; internalRecordNumber: string; debtor: { displayName: string } };
  contract?: {
    contractNumber?: string | null;
    title?: string | null;
    customer?: { displayName?: string | null } | null;
  } | null;
};

type DeadlineCounts = { all: number; receivable: number; check: number };

export type AccountingDeadlines = {
  selection: { due: '' | DeadlineBucket; deadlineType: DeadlineSelectionType };
  typeCounts: DeadlineCounts;
  bucketCounts: Record<DeadlineBucket, DeadlineCounts>;
  items: DeadlineItem[];
  total: number;
};

const bucketLabels: Record<DeadlineBucket, string> = {
  overdue: 'گذشته',
  next7: 'امروز تا ۷ روز آینده',
  days8to30: '۸ تا ۳۰ روز آینده',
  later30: 'از روز ۳۱ به بعد',
};

const typeLabels: Record<DeadlineSelectionType, string> = {
  all: 'همه',
  receivable: 'دریافتنی',
  check: 'چک',
};

const selectedCount = (counts: DeadlineCounts, type: DeadlineSelectionType) => counts[type];

export default function AccountingDeadlinesPanel({
  deadlines,
  dashboardHref,
  onTypeChange,
}: {
  deadlines: AccountingDeadlines;
  dashboardHref: (patch: { due?: DeadlineBucket | ''; deadlineType?: DeadlineSelectionType }) => string;
  onTypeChange: (value: DeadlineSelectionType) => void;
}) {
  const selectedType = deadlines.selection.deadlineType;
  const selectedDue = deadlines.selection.due;

  const maxCount = Math.max(1, ...Object.values(deadlines.bucketCounts).map(counts => counts[selectedType]));

  return (
    <ErpSection className="sds-compact-inset">
      <div className="space-y-3" aria-live="polite">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="sds-text-primary text-base font-semibold">سررسیدها</h2>
          <div role="group" aria-label="نوع سررسید" className="min-w-0 max-w-full">
            <ErpSegmentedControl appearance="toolbar" mobileDensity="compact"
              value={selectedType}
              onChange={onTypeChange}
              options={(['all', 'receivable', 'check'] as const).map(value => ({
                value,
                label: typeLabels[value],
              }))}
            />
          </div>
        </div>
        <p className="sds-text-muted text-xs">تعداد دریافتنی‌های باز و چک‌های تسویه‌نشده بر پایه روز تقویم تهران</p>

        <div className="sds-deadline-buckets" aria-label="تعداد اقلام به تفکیک سررسید">
          {(Object.keys(bucketLabels) as DeadlineBucket[]).map(bucket => {
            const count = selectedCount(deadlines.bucketCounts[bucket], selectedType);
            return (
              <Link key={bucket} href={dashboardHref({ due: bucket })} scroll={false}
                aria-current={selectedDue === bucket ? 'page' : undefined}
                className="sds-text-primary grid min-h-11 items-center gap-2 rounded-[var(--sds-radius-control)] px-2 text-sm aria-[current=page]:bg-[var(--sds-surface-subtle)] focus-visible:outline-[var(--sds-focus-ring)]">
                <span className="min-w-0 break-words">{bucketLabels[bucket]}</span>
                <span aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-[var(--sds-surface-subtle)]">
                  <span className="block h-full rounded-full" style={{
                    width: `${100 * count / maxCount}%`,
                    backgroundColor: bucket === 'overdue' ? 'var(--sds-warning)' : 'var(--sds-accent)',
                  }} />
                </span>
                <strong className="text-end">{count.toLocaleString('fa-IR')}</strong>
              </Link>
            );
          })}
        </div>
        <ErpDisclosure className="sds-deadline-details" key={selectedDue} expanded={Boolean(selectedDue)} density="compact" title="جزئیات سررسیدها">
          <div className="mb-3 flex flex-wrap gap-2">
            {selectedType !== 'check' && <ErpButton className="sds-multiline-action max-w-full" href={deadlineRegisterHref('receivable', selectedDue)} label="دفتر دریافتنی‌ها" />}
            {selectedType !== 'receivable' && <ErpButton className="sds-multiline-action max-w-full" href={deadlineRegisterHref('check', selectedDue)} label="دفتر چک‌ها" />}
          </div>
          {deadlines.items.length === 0 ? (
            <ErpEmptyState
              title="موردی در این فیلتر وجود ندارد"
              description={`${typeLabels[selectedType]} در ${selectedDue ? bucketLabels[selectedDue] : 'همه سررسیدها'} نتیجه‌ای ندارد.`}
              icon={FaCalendarAlt}
            />
          ) : (
            <ul className="divide-y divide-[var(--sds-border-subtle)] rounded-lg border border-[var(--sds-border-default)]">
              {deadlines.items.map((item) => {
                const Icon = item.type === 'receivable' ? FaReceipt : FaMoneyCheckAlt;
                const title = item.partnerContext ? `پرونده ${item.partnerContext.caseNumber}` : item.contract?.contractNumber
                  ? `قرارداد ${item.contract.contractNumber}`
                  : item.type === 'receivable' ? 'دریافتنی قدیمی' : 'چک قدیمی';
                return (
                  <li key={`${item.type}:${item.id}`}>
                    <Link
                      href={deadlineRowHref(item)}
                      className="flex min-h-14 items-center gap-3 px-3 py-3 transition hover:bg-[var(--sds-surface-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--sds-focus-ring)] sm:px-4"
                    >
                      <span className="sds-tone-neutral sds-tone-surface inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg">
                        <Icon className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="sds-text-primary block truncate text-sm font-semibold">{title}</span>
                        <span className="sds-text-muted mt-1 block truncate text-xs">
                          {item.partnerContext?.debtor.displayName || item.contract?.customer?.displayName || typeLabels[item.type]} · سررسید {dateFa(item.dueDate)}
                        </span>
                      </span>
                      <span className="hidden text-left sm:block">
                        <span className="sds-text-primary block text-sm font-semibold">{money(item.amount, item.currency || undefined)}</span>
                        <span className="mt-1 block"><StatusBadge status={item.status} /></span>
                      </span>
                      <ErpBadge tone={item.type === 'receivable' ? 'success' : 'warning'}>{typeLabels[item.type]}</ErpBadge>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
          {deadlines.total > deadlines.items.length && (
            <div className="flex flex-wrap items-center gap-2">
              <p className="sds-text-muted me-auto text-sm">
                {deadlines.items.length.toLocaleString('fa-IR')} مورد اول از {deadlines.total.toLocaleString('fa-IR')}
              </p>
              {selectedType !== 'check' && (
                <ErpButton className="sds-multiline-action max-w-full" href={deadlineRegisterHref('receivable', selectedDue)} label="همه دریافتنی‌ها" tone="success" />
              )}
              {selectedType !== 'receivable' && (
                <ErpButton className="sds-multiline-action max-w-full" href={deadlineRegisterHref('check', selectedDue)} label="همه چک‌ها" tone="warning" />
              )}
            </div>
          )}
        </ErpDisclosure>
      </div>
    </ErpSection>
  );
}
