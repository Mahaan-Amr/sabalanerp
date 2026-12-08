import type { ReactNode } from 'react';
import { FaCreditCard, FaFileContract, FaFileDownload, FaUser } from 'react-icons/fa';
import { ErpButton, ErpCard, ErpDisclosure, type ErpAction } from '@/components/erp';

export function SalesContractOverview({ customer, amount, status }: {
  customer: string;
  amount: ReactNode;
  status: ReactNode;
}) {
  const values = [
    { label: 'مشتری', value: customer, icon: FaUser },
    { label: 'مبلغ کل', value: amount, icon: FaCreditCard },
    { label: 'وضعیت', value: status, icon: FaFileContract },
  ];
  return <ErpCard className="sds-record-overview px-4 py-1 sm:py-2">
    <dl aria-label="خلاصه قرارداد" className="grid grid-cols-1 divide-y divide-[var(--sds-border-subtle)] sm:grid-cols-3 sm:gap-3 sm:divide-y-0">
      {values.map(({ label, value, icon: Icon }) => (
        <div key={label} className="flex min-w-0 items-center gap-3 py-2 sm:pe-3 sm:[&:not(:last-child)]:border-e sm:[&:not(:last-child)]:border-[var(--sds-border-default)]">
          <dt className="flex shrink-0 items-center gap-2 text-sm sds-text-secondary">
            <Icon aria-hidden="true" className="sds-record-overview-icon" />
            <span>{label}</span>
          </dt>
          <dd className="min-w-0 flex-1 text-end text-base font-bold [overflow-wrap:anywhere] sds-text-primary">{value}</dd>
        </div>
      ))}
    </dl>
  </ErpCard>;
}

export function SalesContractDocumentOutput({ variantField, actions }: {
  variantField: ReactNode;
  actions: ErpAction[];
}) {
  if (!actions.length) return null;
  return <ErpDisclosure title={<span className="inline-flex items-center gap-2">
    <FaFileDownload aria-hidden="true" className="size-4 text-[var(--sds-accent)]" /> خروجی قرارداد
  </span>} density="compact">
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      {variantField}
      <div className="flex flex-wrap gap-2">
        {actions.map(action => <ErpButton {...action} key={action.label} tone="neutral" variant="outline" />)}
      </div>
    </div>
  </ErpDisclosure>;
}
