'use client';
import type { ContractBalanceRow } from './customerAssigned';
import { Fragment, useRef } from 'react';
import { accountStatusLabels } from './customerAccountModel';
import { ErpDisclosure, ErpBadge, ErpButton, ErpCard, ErpCheckboxControl, ErpField, ErpInput } from '@/components/erp';
import { dateFa } from './accountingUi';
import { allocationBalances, rialNumber, parseRials, visibleAllocationGroups, ZERO, type AllocationDraft, type AllocationGroup, type customerAllocationPlan } from './customerAllocationPlan';
import styles from './customerAllocation.module.css';

export default function CustomerAllocationTable({ balances, groups, draft, plan, search, onSearch, onChange, disabled, footer }: {
  balances: Map<string,ContractBalanceRow>; groups: AllocationGroup[]; draft: AllocationDraft; plan: ReturnType<typeof customerAllocationPlan>; search: string;
  onSearch: (value: string) => void; onChange: (draft: AllocationDraft) => void; disabled: boolean; footer: React.ReactNode;
}) {
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});
  const visible = visibleAllocationGroups(groups, search);
  const sections = [true, false].map(advance => ({
    advance,
    groups: visible.flatMap(group => {
      const debts = group.debts.filter(row => Boolean(row.advance) === advance);
      return debts.length || (!advance && !group.debts.length) ? [{ ...group, debts }] : [];
    }),
  })).filter(section => section.groups.length);
  const toggle = (id: string, checked: boolean) => onChange({ ...draft, selected: checked ? Array.from(new Set([...draft.selected, id])) : draft.selected.filter(row => row !== id) });
  const hiddenSelected = draft.selected.filter(id => !visible.some(group => group.debts.some(debt => debt.item.id === id))).length;
  return <ErpCard>
    <div className={styles.toolbar}><ErpField label="جستجوی قرارداد یا مدرک"><ErpInput type="search" value={search} onChange={event => onSearch(event.target.value)} placeholder="شماره یا عنوان" /></ErpField>
      <div className="flex flex-wrap gap-2"><ErpButton label="انتخاب همه بدهی‌ها" tone="neutral" disabled={disabled} onClick={() => onChange({ ...draft, selected: Array.from(new Set([...draft.selected, ...visible.flatMap(group => group.debts.filter(debt => !debt.advance).map(debt => debt.item.id))])) })} />
        <ErpButton label="پاک‌کردن انتخاب" variant="ghost" disabled={disabled} onClick={() => onChange({ ...draft, selected: [], amounts: {} })} /></div>
      {hiddenSelected > 0 && <p className={styles.hint}>{hiddenSelected.toLocaleString('fa-IR')} بدهی منتخب خارج از نتیجه جستجو نیز در جمع تخصیص منظور می‌شود.</p>}
    </div>
    {!sections.length && <p className="p-4">موردی پیدا نشد</p>}
    {sections.map(({ advance, groups: rows }) => <div key={advance ? 'advances' : 'debts'} className={styles.tableWrap}><table className={styles.table}>
      {advance && <caption className={styles.hint}>هنگام ثبت خروج، پیش‌دریافت هر قرارداد به‌طور خودکار فقط برای سهم همان قرارداد در فاکتور و با رعایت رزرو دستی مصرف می‌شود.</caption>}
      {!advance && <caption className="sr-only">بدهی‌ها (ریال)</caption>}
      <thead><tr>{['انتخاب', 'مقصد / مدرک', 'سررسید', ...(advance ? ['مبلغ کلی پیش‌دریافت‌ها'] : ['اصل بدهی', 'تخصیص قبلی']), 'مانده فعلی', 'تخصیص این‌بار (ریال)', 'مانده پس از تخصیص', 'عملیات'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
      <tbody>{rows.map(group => <Fragment key={group.id}>
        <tr className={styles.group}><th colSpan={advance ? 8 : 9} scope="rowgroup">{group.label}
          {balances.has(group.id) && <span className="ms-3 inline-block">مانده مالی قرارداد · {rialNumber(balances.get(group.id)!.balance)} ریال</span>}
          {advance && <span className="ms-3 inline-block">ارزش در انتظار خروج · {rialNumber(group.debts[0].remaining)} ریال</span>}</th></tr>
        {!group.debts.length && <tr><td colSpan={advance ? 8 : 9}><span className="sds-text-muted">بدهی قطعی قابل تخصیص ندارد</span></td></tr>}
        {group.debts.map(debt => {
          const selected = draft.selected.includes(debt.item.id);
          const amount = selected ? parseRials(draft.amounts[debt.item.id] || '') : ZERO;
          const { before, after, excess } = allocationBalances(debt, amount ?? ZERO);
          const error = plan.debtErrors[debt.item.id];
          const errorId = `allocation-debt-${debt.item.id}`;
          return <tr key={debt.item.id} className={selected ? styles.selected : undefined}>
            <td><label className="inline-flex min-h-11 min-w-11 items-center justify-center"><ErpCheckboxControl aria-label={`انتخاب ${debt.label}`} checked={selected} disabled={disabled} onChange={event => toggle(debt.item.id, event.target.checked)} /></label></td>
            <td><strong>{debt.label}</strong>{debt.partnerCheck ? <ErpDisclosure title="چک مرجع">
              {debt.partnerCheck.bankName} · {debt.partnerCheck.serialNumber} · {dateFa(debt.partnerCheck.dueAt)} · {accountStatusLabels[debt.partnerCheck.status]}
            </ErpDisclosure> : debt.item.checkInstrumentId &&
              <ErpButton label="چک مرجع" tone="neutral" href={`/dashboard/accounting/treasury?checkId=${encodeURIComponent(debt.item.checkInstrumentId)}`} />}
              {debt.advance?.needsReview && <ErpBadge tone="warning">مانده خروج نیازمند تطبیق است</ErpBadge>}</td>
            <td data-label="سررسید:">{debt.advance ? '—' : dateFa(debt.item.dueAt)} {debt.item.agingDays > 0 && <ErpBadge tone="warning">معوق</ErpBadge>}</td>
            <td data-label={advance ? 'مبلغ کلی پیش‌دریافت‌ها:' : 'اصل بدهی:'} className={styles.money}>{rialNumber(debt.original)}</td>
            {!advance && <td data-label="تخصیص قبلی:" className={styles.money}>{rialNumber(debt.original - debt.remaining)}</td>}
            <td data-label="مانده فعلی:" className={styles.money}>{rialNumber(before)}</td>
            <td className={styles.amount}><ErpInput ref={element => { inputs.current[debt.item.id] = element; }} numberFormat="persian-money" aria-label={`تخصیص ${debt.label}`} aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined}
              disabled={disabled || !selected} value={draft.amounts[debt.item.id] || ''} placeholder="ریال" onChange={event => onChange({ ...draft, amounts: { ...draft.amounts, [debt.item.id]: event.target.value } })} />
              {error && <p id={errorId} className={styles.error}>{error}</p>}</td>
            <td data-label="مانده پس از تخصیص:" className={styles.money}>{amount === null ? 'مبلغ نامعتبر' : after < ZERO ? 'بیش از مانده' : rialNumber(after)}
              {amount !== null && excess > ZERO && <ErpBadge tone="warning">مازاد {rialNumber(excess)} ریال</ErpBadge>}</td>
            <td><ErpButton label="تخصیص" variant="ghost" disabled={disabled} onClick={() => { if (!selected) toggle(debt.item.id, true); requestAnimationFrame(() => inputs.current[debt.item.id]?.focus()); }} /></td>
          </tr>;
        })}
      </Fragment>)}</tbody>
    </table></div>)}
    {footer}
  </ErpCard>;
}
