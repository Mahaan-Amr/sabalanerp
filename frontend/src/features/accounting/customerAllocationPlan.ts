import { accountText } from './customerDisplay';
import { accountStatusLabels, normalizeAccountAmount, receiptIsCheck, receiptRemainingRials, type AccountItem, type CustomerAccount } from './customerAccountModel';
import { dateFa } from './accountingUi';

export const shareKey = (destination: string, source: string) => `share:${destination}:${source}`;
export const ZERO = BigInt(0);
export function parseRials(text: string): bigint | null {
  const value = normalizeAccountAmount(text);
  if (!value) return ZERO;
  return /^\d+$/.test(value) ? BigInt(value) : null;
}
export const rialNumber = (rials: bigint) => rials < ZERO ? '−' + (-rials).toLocaleString('fa-IR') : rials.toLocaleString('fa-IR');
export const rialMoney = (rials: bigint) => rialNumber(rials) + ' ریال';

// Treasury, trip reservations and project returns still use toman drafts.
const TEN = BigInt(10);
export function tomanRials(text: string): bigint | null {
  const value = normalizeAccountAmount(text).replace(/٫/g, '.');
  if (!value) return ZERO;
  if (!/^\d+(?:\.\d)?$/.test(value)) return null;
  const [whole, fraction = '0'] = value.split('.');
  return BigInt(whole) * TEN + BigInt(fraction);
}
export function tomanInput(rials: bigint) {
  return `${rials / TEN}${rials % TEN ? `.${rials % TEN}` : ''}`;
}
export function tomanNumber(rials: bigint): string {
  if (rials < ZERO) return `−${tomanNumber(-rials)}`;
  return `${(rials / TEN).toLocaleString('fa-IR')}${rials % TEN ? `٫${(rials % TEN).toLocaleString('fa-IR')}` : ''}`;
}
export const tomanMoney = (rials: bigint) => `${tomanNumber(rials)} تومان`;
export const allocationSearch = (value: string) => normalizeAccountAmount(value).trim().toLocaleLowerCase('fa-IR');

export type AllocationDebt = { sale?: boolean; partnerCheck?: CustomerAccount['treasuryChecks'][number]; item: Pick<AccountItem, 'id' | 'dueAt' | 'agingDays' | 'checkInstrumentId'>; advance?: CustomerAccount['contracts'][number]['advance']; groupId: string; label: string; remaining: bigint; original: bigint };
export function allocationBalances(debt: Pick<AllocationDebt, 'advance' | 'remaining' | 'original'>, amount: bigint) {
  const balance = debt.advance ? debt.remaining - debt.original : debt.remaining;
  const projected = balance - amount;
  return {
    before: balance < ZERO ? ZERO : balance,
    after: debt.advance && projected < ZERO ? ZERO : projected,
    excess: debt.advance && projected < ZERO ? -projected : ZERO,
  };
}

export type AllocationGroup = { id: string; label: string; debts: AllocationDebt[] };
export type AllocationSource = { discount?: boolean; total?: bigint; date?: string; typeLabel?: string; key: string; receiptId?: string; creditItemId?: string; label: string; note: string; remaining: bigint; unavailable?: string };
export type AllocationDraft = { selected: string[]; enabled: string[]; amounts: Record<string, string>; budgets: Record<string, string> };
export const emptyAllocationDraft = (): AllocationDraft => ({ selected: [], enabled: [], amounts: {}, budgets: {} });

export function customerAllocationData(account: CustomerAccount) {
  const groups: AllocationGroup[] = account.contracts.map(row => ({ id: row.id, label: `قرارداد ${row.contractNumber} · ${row.titlePersian}`, debts: [] }));
  const debts: AllocationDebt[] = [];
  for (const item of account.openItems) {
    if (item.kind !== 'RECEIVABLE' || BigInt(item.remainingRials) <= ZERO) continue;
    const debt = { item, sale: item.sourceKind === 'SALE' && Boolean(item.invoiceId),
      partnerCheck: account.sourceKind === 'PARTNER' && item.checkInstrumentId
        ? account.treasuryChecks.find(row => row.id === item.checkInstrumentId) : undefined,
      groupId: ['OPENING', 'CHECK_OBLIGATION', 'BOUNCED_CHECK'].includes(item.sourceKind)
      ? 'standalone' : item.contractId || (['SALE', 'DISPATCH_INVOICE'].includes(item.sourceKind) ? 'invoices' : 'standalone'),
      label: accountText(item.invoiceNumber || item.description, 'قلم بدهی'), remaining: BigInt(item.remainingRials), original: BigInt(item.originalRials) };
    debts.push(debt);
    let group = groups.find(row => row.id === debt.groupId);
    if (!group) {
      group = { id: debt.groupId, label: debt.groupId === 'standalone' ? 'تعهدات مالی قبلی' : debt.groupId === 'invoices' ? 'فاکتورهای بدهکار' : 'قرارداد تاریخی', debts: [] };
      groups.push(group);
    }
    group.debts.push(debt);
  }
  for (const contract of account.contracts) {
    if (!contract.advance) continue;
    const advance = contract.advance;
    const debt = { item: { id: 'advance:' + contract.id, dueAt: '', agingDays: 0 }, groupId: contract.id,
      advance, label: 'پیش‌دریافت قرارداد ' + contract.contractNumber,
      remaining: BigInt(advance.awaitingExitRials), original: BigInt(advance.designatedRials) };
    debts.push(debt);
    groups.find(group => group.id === contract.id)!.debts.push(debt);
  }
  const sources: AllocationSource[] = account.receipts.filter(row => BigInt(row.freeRials ?? receiptRemainingRials(row)) > ZERO).map(row => {
    const isCheck = receiptIsCheck(row);
    const check = account.treasuryChecks.find(check => check.id === (row.checkInstrumentId || row.source?.id));
    const unavailable = isCheck && !row.checkInstrumentId ? 'ابزار دریافت قدیمی باید تطبیق داده شود.'
      : isCheck && (!check || ['BOUNCED', 'RETURNED', 'CANCELLED', 'REPLACED'].includes(check.status)) ? 'اعتبار این چک برای تخصیص معتبر نیست.' : undefined;
    const typeLabel = (accountStatusLabels[row.componentKind || (isCheck ? 'CHECK' : 'BANK')] || 'دریافت') + (check ? ' ' + check.serialNumber : '');
    return { total: row.amountRials == null ? undefined : BigInt(row.amountRials), date: dateFa(row.occurredAt), typeLabel, key: `receipt:${row.id}`, receiptId: row.id, remaining: BigInt(row.freeRials ?? receiptRemainingRials(row)), unavailable,
      label: typeLabel + ' · ' + dateFa(row.occurredAt),
      note: check ? `${check.bankName} · ${accountStatusLabels[check.status] || 'وضعیت نیازمند بررسی'} · سررسید ${dateFa(check.dueAt)}` : '' };
  });
  const returnIds = new Set<string>();
  for (const row of account.openItems) {
    if (row.kind !== 'CREDIT') continue;
    const remaining = BigInt(row.freeRials ?? row.remainingRials);
    if (remaining <= ZERO) continue;
    const discount = row.sourceKind === 'DISCOUNT';
    const returned = row.sourceKind === 'PROJECT_RETURN';
    if (returned) returnIds.add(row.id);
    const label = returned ? ['مرجوعی پروژه', row.invoiceId && accountText(row.invoiceNumber, '')].filter(Boolean).join(' · ')
      : discount ? `تخفیف مشتری · ${row.description}` : `بستانکاری · ${accountText(row.invoiceNumber,'اعتبار مستقل')}`;
    sources.push({ total: row.originalRials == null ? undefined : BigInt(row.originalRials), date: dateFa(row.postedAt),
      key: `credit:${row.id}`, creditItemId: row.id, discount, remaining, label,
      note: returned ? '' : discount ? 'فقط برای فاکتور فروش همین مشتری' : 'اعتبار مستقل؛ بدون دریافت نقدی' });
  }
  const labels = new Map<string, number>();
  for (const source of sources) labels.set(source.label, (labels.get(source.label) || 0) + 1);
  const positions = new Map<string, number>();
  for (const source of sources) {
    if ((labels.get(source.label) || 0) <= 1) continue;
    if (!source.creditItemId || !returnIds.has(source.creditItemId)) {
      source.label += ` · مرجع ${source.receiptId || source.creditItemId}`;
      continue;
    }
    const index = (positions.get(source.label) || 0) + 1;
    positions.set(source.label, index);
    source.label += ' · ' + index.toLocaleString('fa-IR');
  }
  return { groups, debts, sources };
}

export function allocatableRials(sources: AllocationSource[]) {
  return sources.reduce((sum, source) => source.unavailable ? sum : sum + source.remaining, ZERO);
}

export function visibleAllocationGroups(groups: AllocationGroup[], search: string): AllocationGroup[] {
  const query = allocationSearch(search);
  if (!query) return groups;
  return groups.flatMap(group => {
    if (allocationSearch(group.label).includes(query)) return [group];
    const debts = group.debts.filter(debt => allocationSearch(debt.label).includes(query));
    return debts.length ? [{ ...group, debts }] : [];
  });
}

/** A draft is only a proposal. The existing atomic settlement command owns all financial checks. */
export function customerAllocationPlan(data: ReturnType<typeof customerAllocationData>, draft: AllocationDraft) {
  const debtErrors: Record<string, string> = {};
  const sourceErrors: Record<string, string> = {};
  const selectedDebts = data.debts.filter(row => draft.selected.includes(row.item.id));
  const enabledSources = data.sources.filter(row => draft.enabled.includes(row.key));
  if (draft.selected.some(id => !data.debts.some(row => row.item.id === id))) debtErrors.missing = 'بعضی بدهی‌های انتخاب‌شده دیگر مانده باز ندارند؛ انتخاب‌ها را بررسی کنید.';
  if (draft.enabled.some(key => !data.sources.some(row => row.key === key))) sourceErrors.missing = 'بعضی منابع انتخاب‌شده دیگر مانده آزاد ندارند؛ منابع را بررسی کنید.';
  let total = ZERO;
  for (const debt of selectedDebts) {
    const amount = parseRials(draft.amounts[debt.item.id] || '');
    if (amount === null) debtErrors[debt.item.id] = 'مبلغ ریالی باید نامنفی و بدون اعشار باشد.';
    else if (!debt.advance && amount > debt.remaining) debtErrors[debt.item.id] = 'مبلغ از مانده بدهی بیشتر است.';
    if (amount !== null) total += amount;
  }
  let capacity = ZERO;
  const remainingBySource = new Map<string, bigint>();
  for (const source of enabledSources) {
    const amount = parseRials(draft.budgets[source.key] ?? String(source.remaining));
    if (source.unavailable) sourceErrors[source.key] = source.unavailable;
    else if (amount === null) sourceErrors[source.key] = 'سقف مصرف باید نامنفی و بدون اعشار باشد.';
    else if (amount > source.remaining) sourceErrors[source.key] = 'سقف مصرف از مانده منبع بیشتر است.';
    const usable = sourceErrors[source.key] ? ZERO : amount ?? ZERO;
    capacity += usable;
    remainingBySource.set(source.key, usable);
  }
  const shares: Array<{ sourceKey: string; debtId: string; amountRials: bigint }> = [];
  // Reserve edited shares first so an earlier automatic suggestion cannot take them.
  const unmet = new Map<string, bigint>();
  for (const debt of selectedDebts) {
    const id = debt.item.id;
    let needed = parseRials(draft.amounts[id] || '') ?? ZERO;
    for (const source of enabledSources) {
      const value = draft.amounts[shareKey(id, source.key)];
      if (!value) continue;
      const share = parseRials(value);
      const free = remainingBySource.get(source.key) ?? ZERO;
      if (source.discount && !debt.sale && share !== ZERO) {
        debtErrors[id] = 'تخفیف مشتری فقط برای فاکتور فروش است.';
        continue;
      }
      if (share === null || share > free || share > needed) {
        debtErrors[id] = 'سهم واردشده با مبلغ مقصد یا مانده منبع سازگار نیست.';
        continue;
      }
      if (share > ZERO) shares.push({ sourceKey: source.key, debtId: id, amountRials: share });
      remainingBySource.set(source.key, free - share);
      needed -= share;
    }
    unmet.set(id, needed);
  }
  for (const debt of selectedDebts) {
    const id = debt.item.id;
    let needed = unmet.get(id)!;
    for (const source of enabledSources) {
      if (source.discount && !debt.sale) continue;
      if (draft.amounts[shareKey(id, source.key)]) continue;
      const free = remainingBySource.get(source.key) ?? ZERO;
      const share = needed < free ? needed : free;
      if (share > ZERO) shares.push({ sourceKey: source.key, debtId: id, amountRials: share });
      remainingBySource.set(source.key, free - share);
      needed -= share;
    }
    if (needed && total <= capacity && !debtErrors[id]) debtErrors[id] = 'جمع سهم منابع باید با مبلغ مقصد برابر باشد.';
  }
  const error = Object.values(debtErrors)[0] || Object.values(sourceErrors)[0] || (total > capacity ? 'جمع تخصیص از سقف منابع منتخب بیشتر است.' : undefined);
  const excess: Record<string, bigint> = {};
  const designations = selectedDebts.flatMap(debt => {
    const advance = debt.advance;
    if (!advance) return [];
    const amount = parseRials(draft.amounts[debt.item.id] || '') ?? ZERO;
    const balances = allocationBalances(debt, amount);
    if (amount > ZERO && balances.excess > ZERO) excess[debt.item.id] = balances.excess;
    return shares.filter(row => row.debtId === debt.item.id).map(row => {
      const source = enabledSources.find(s => s.key === row.sourceKey)!;
      return { receiptId: source.receiptId, creditItemId: source.creditItemId, contractId: debt.groupId,
        version: advance.version, amountRials: row.amountRials.toString() };
    });
  });
  const sourceAllocations = enabledSources.flatMap(source => {
    const allocations = shares.filter(row => row.sourceKey === source.key && !selectedDebts.some(d => d.advance && d.item.id === row.debtId)).map(row => ({ openItemId: row.debtId, amountRials: row.amountRials.toString() }));
    return allocations.length ? [{ receiptId: source.receiptId, creditItemId: source.creditItemId, allocations }] : [];
  });
  return { designations, excess, total, capacity, selectedDebts, enabledSources, debtErrors, sourceErrors, shares, sourceAllocations, error, valid: total > ZERO && !error };
}

export function fillCustomerAllocation(data: ReturnType<typeof customerAllocationData>, draft: AllocationDraft): AllocationDraft {
  const plan = customerAllocationPlan(data, draft);
  if (Object.keys(plan.sourceErrors).length) return draft;
  let remaining = plan.capacity;
  const amounts = { ...draft.amounts };
  for (const debt of plan.selectedDebts) {
    const suggested = allocationBalances(debt, ZERO).before;
    const amount = suggested < remaining ? suggested : remaining;
    amounts[debt.item.id] = String(amount);
    remaining -= amount;
  }
  return { ...draft, amounts };
}

export type RedirectDraft = { originId: string; destination: string; amount: string };
export function redirectPlan(account: CustomerAccount, draft: RedirectDraft) {
  const origin = account.advanceMovements?.find(row => row.id === draft.originId);
  const target = account.contracts.find(row => row.id === draft.destination)?.advance;
  const amount = parseRials(draft.amount);
  if (!origin || !amount || amount > BigInt(origin.availableRials ?? '0') || !account.allocationVersion
    || (draft.destination && (!target || draft.destination === origin.contractId))) return;
  const after = target ? BigInt(target.designatedRials) + amount : amount;
  const excess = target ? after - BigInt(target.awaitingExitRials) : ZERO;
  return { amount, after, excess, designation: {
    originId: origin.id, receiptId: origin.receiptId ?? undefined, creditItemId: origin.creditItemId ?? undefined,
    contractId: draft.destination || origin.contractId, version: target?.version ?? account.allocationVersion,
    release: draft.destination ? undefined : true, amountRials: amount.toString(),
  } };
}
