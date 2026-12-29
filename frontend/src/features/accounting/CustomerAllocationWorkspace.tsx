'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { ErpBadge, ErpButton, ErpCard, ErpCheckbox, ErpDisclosure, ErpEmptyState, ErpField, ErpInlineState, ErpInput, ErpPersianDateField, ErpSearchableSelect, ErpSheet, ErpSummaryGrid, ErpTextarea } from '@/components/erp';
import { accountingAPI, browserSessionContinuation } from '@/lib/api';
import { useUnarchivedDraftGuard } from '@/lib/useUnarchivedDraftGuard';
import { accountingFailureMessage, dateFa } from './accountingUi';
import { accountMoney, type CustomerAccount } from './customerAccountModel';
import { toPersianDigits } from '@/lib/numberFormat';
import type { CustomerFinanceContext } from './CustomerReceiptPartsFields';
import CustomerAllocationTable from './CustomerAllocationTable';
import CustomerAccountOperationFlow from './CustomerAccountOperationFlow';
import { freeReceiptOffer, contractBalances, allocationTotals, assignedShares, type InvoiceRelease } from './customerAssigned';
import { allocationBalances, redirectPlan, type RedirectDraft, customerAllocationData, customerAllocationPlan, emptyAllocationDraft, fillCustomerAllocation, shareKey, rialMoney, parseRials, ZERO, type AllocationDraft } from './customerAllocationPlan';
import { recoveredAllocationDraft, readPendingAllocation, reservePendingAllocation, retirePendingAllocation, type PendingAllocation } from './customerAllocationPending';
import { allocationCommandTotal, pendingAllocationSummary } from './pendingAllocationSummary';
import styles from './customerAllocation.module.css';

const todayTehran = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran' }).format(new Date());
type AllocationCommand = {
  allocationVersion?: string; designations?: Array<ReturnType<typeof customerAllocationPlan>['designations'][number] & { originId?: string; release?: boolean }>;
  kind: 'ALLOCATION'; amountRials: string; allocations: never[]; sourceAllocations: ReturnType<typeof customerAllocationPlan>['sourceAllocations'];
  occurredAt: string; periodId: string; postingRuleId: string; reason: string; reference: string; confirmed: boolean; idempotencyKey: string;
};
function verifyAllocationResult(result: { id?: unknown; allocationIds?: unknown; movementIds?: unknown } | undefined, command: AllocationCommand) {
  const ids = result?.allocationIds;
  const movements = result?.movementIds;
  if (command.designations && (!Array.isArray(movements) || movements.length !== command.designations.reduce((n, row) => n + (row.originId && !row.release ? 2 : 1), 0)
    || new Set(movements).size !== movements.length || movements.some(id => typeof id !== 'string' || !id.trim())))
    throw new Error('ALLOCATION_RESULT_UNVERIFIED');
  if (typeof result?.id !== 'string' || !result.id.trim() || !Array.isArray(ids)
    || ids.length !== command.sourceAllocations.length || new Set(ids).size !== ids.length
    || ids.some(id => typeof id !== 'string' || !id.trim())) throw new Error('ALLOCATION_RESULT_UNVERIFIED');
}
function responseCode(error: unknown) {
  return (error as { response?: { data?: { code?: string } } })?.response?.data?.code;
}
function matchesAllocationAccount(savedId: string, routeId: string, customerId: string, profileId?: string) {
  return savedId === routeId || savedId === profileId || savedId === `customer:${customerId}`;
}
function accountingContextAt(context: CustomerFinanceContext | undefined, date: string) {
  const at = new Date(`${date}T00:00:00.000Z`).getTime();
  return {
    periods: context?.periods.filter(row => new Date(row.startsAt).getTime() <= at && new Date(row.endsAt).getTime() >= at) || [],
    rules: context?.rules.filter(row => new Date(row.effectiveFrom).getTime() <= at && (!row.effectiveTo || new Date(row.effectiveTo).getTime() >= at)) || [],
  };
}
function preferredContextId(current: string, choices: { id: string }[]) {
  return choices.some(row => row.id === current) ? current : choices.length === 1 ? choices[0].id : '';
}

export default function CustomerAllocationWorkspace({ accountId, account, onRefresh, onReviewExits, onReviewAllocation, sourceSelection }: {
  accountId: string; account: CustomerAccount; onRefresh: () => Promise<void>; onReviewExits: (exitId?: string) => void; onReviewAllocation?: () => void; sourceSelection?: { keys: string[]; targets?:string[]; exclusive?: boolean; revision: number };
}) {
  const { user } = useAuth();
  const ownerRef = useRef(user?.id);
  ownerRef.current = user?.id;
  const scopeRef = useRef({ accountId, bookId: account.bookId, customerId: account.customerId });
  scopeRef.current = { accountId, bookId: account.bookId, customerId: account.customerId };
  const data = useMemo(() => customerAllocationData(account), [account]);
  const [draft, setDraft] = useState<AllocationDraft>(emptyAllocationDraft);
  const [search, setSearch] = useState('');
  const [review, setReview] = useState(false);
  const [context, setContext] = useState<CustomerFinanceContext>();
  const [contextError, setContextError] = useState<string>();
  const [date, setDate] = useState(todayTehran);
  const [periodId, setPeriodId] = useState('');
  const [ruleId, setRuleId] = useState('');
  const [reasonInput, setReason] = useState<string>();
  const [referenceInput, setReference] = useState<string>();
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [posted, setPosted] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [storageState, setStorageState] = useState<'checking' | 'ready' | 'blocked' | 'closed'>('checking');
  const [recovered, setRecovered] = useState(false);
  const [reconciliationId, setReconciliationId] = useState<string>();
  const [reconciliationOpen, setReconciliationOpen] = useState(false);
  const [reconciliationReason, setReconciliationReason] = useState('');
  const [intentTime, setIntentTime] = useState<{ key: string; createdAt: string }>();
  const [discoveryRevision, setDiscoveryRevision] = useState(0);
  const durableRequest = useRef<PendingAllocation>();
  const request = useRef<{ fingerprint: string; command: AllocationCommand }>();
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const contextSequence = useRef(0);
  const consumedSelection = useRef<number>();
  const pendingTrips=(account.dispatchTrips ?? []).filter(trip=>!trip.postings.length);
  const financial = useMemo(() => contractBalances(account), [account]);
  const totals = useMemo(() => allocationTotals(account, data), [account, data]);
  const assigned = useMemo(() => assignedShares(account), [account]);
  const [release, setRelease] = useState<{ allocationId:string; invoice?:InvoiceRelease }>();
  const [refreshFailed, setRefreshFailed] = useState(false);
  async function refreshRelease() {
    try {
      await onRefresh();
      setRefreshFailed(false);
      setDraft(emptyAllocationDraft());
      setNotice('آزادسازی ثبت شد و مانده‌ها به‌روز شدند.');
    } catch { setRefreshFailed(true); }
  }
  const plan = useMemo(() => customerAllocationPlan(data, draft), [data, draft]);
  const [redirect, setRedirect] = useState<RedirectDraft>();
  const move = redirect && redirectPlan(account, redirect);
  const origin = account.advanceMovements?.find(row => row.id === redirect?.originId);
  const sourceKeys = Array.from(new Set(plan.shares.filter(row => row.amountRials > ZERO).map(row => row.sourceKey)));
  const reason = reasonInput ?? (redirect ? '' : 'تخصیص اعتبار مشتری به مقاصد انتخاب‌شده');
  const reference = referenceInput ?? (redirect ? '' : sourceKeys.join('، '));
  const validPlan = redirect ? Boolean(move) : plan.valid;
  const retainedCommand = uncertain || posted ? request.current?.command : undefined;
  const hasSource = plan.enabledSources.some(source => !source.unavailable && source.remaining > ZERO);
  const predatesMovement = (command: Omit<AllocationCommand, 'idempotencyKey'>) => {
    const sources = [...command.sourceAllocations, ...(command.designations ?? [])];
    return account.advanceMovements?.some(row => Date.parse(row.occurredAt) > Date.parse(command.occurredAt)
      && sources.some(source => (source.receiptId && source.receiptId === row.receiptId)
        || (source.creditItemId && source.creditItemId === row.creditItemId)));
  };
  const staleTime = uncertain && retainedCommand && predatesMovement(retainedCommand);
  const timeWarning = 'زمان درخواست از آخرین گردش منبع قدیمی‌تر است. ابتدا وضعیت را بررسی کنید. اگر درخواست معلق است، آن را لغو کنید و با تاریخ امروز دوباره ثبت کنید.';
  const remoteOnly = recovered && draft.selected.length === 0 && !retainedCommand?.designations?.[0]?.originId;
  const locked = refreshFailed || pending || uncertain || posted || storageState !== 'ready';
  const canAllocate = account.capabilities.canManageTreasury;
  const offer = canAllocate && !locked && !draft.enabled.length && !redirect
    ? freeReceiptOffer(account, data.sources) : undefined;
  useUnarchivedDraftGuard('customer-allocation', review || locked || draft.selected.length > 0 || draft.enabled.length > 0 || Object.keys(draft.amounts).length > 0 || Object.keys(draft.budgets).length > 0 || Boolean(reasonInput || referenceInput) || date !== todayTehran());
  const { periods: matchingPeriods, rules: matchingRules } = accountingContextAt(context, date);
  const validContext = matchingPeriods.some(row => row.id === periodId) && matchingRules.some(row => row.id === ruleId) && date <= todayTehran();
  const validEvidence = reason.trim().length >= 8 && Boolean(reference.trim()) && reference.trim().length <= 4096 && validContext;
  const unusableSelectedSource = draft.enabled.some(key => !data.sources.some(row => row.key === key && !row.unavailable));

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let cancelled = false;
    setStorageState('checking');
    setIntentTime(undefined);
    setReconciliationId(undefined);
    setReconciliationOpen(false); setReconciliationReason('');
    durableRequest.current = undefined; request.current = undefined;
    setUncertain(false); setRecovered(false); setPosted(false);
    if (!canAllocate) { setStorageState('ready'); return; }
    if (!user?.id || !account.bookId || !account.customerId) { setStorageState('blocked'); return; }
    const owner = user.id, bookId = account.bookId, customerId = account.customerId;
    void (async () => {
      try {
        const lease = await browserSessionContinuation.acquire();
        const assertOwner = () => {
          if (cancelled || ownerRef.current !== owner || lease.userId !== owner || scopeRef.current.accountId !== accountId
            || scopeRef.current.bookId !== bookId || scopeRef.current.customerId !== customerId) throw new Error('ALLOCATION_OWNER_CHANGED');
          browserSessionContinuation.assertCurrent(lease);
        };
        assertOwner();
        let saved = await readPendingAllocation(bookId, customerId, assertOwner);
        assertOwner();
        if (!saved || saved.owner !== owner) {
          const response = await accountingAPI.discoverCustomerAllocationIntent(accountId, lease);
          assertOwner();
          const intent = response.data?.data;
          if (intent?.status === 'BLOCKED') {
            if (typeof intent.reconciliationId === 'string' && intent.reconciliationId) setReconciliationId(intent.reconciliationId);
            setStorageState('blocked');
            setError('درخواست تخصیص کاربر دیگری برای این مشتری معلق است.');
            return;
          }
          if (intent?.status === 'CLOSED') {
            setStorageState('closed');
            return;
          }
          if (!saved && intent?.status === 'PENDING' && intent.accountId === account.profile?.id &&
            intent.command?.idempotencyKey === intent.idempotencyKey && intent.command?.kind === 'ALLOCATION') {
            saved = await reservePendingAllocation({ owner, bookId, customerId, accountId: intent.accountId,
              command: intent.command, draft: emptyAllocationDraft() }, assertOwner);
            if (typeof intent.createdAt === 'string') setIntentTime({ key: intent.idempotencyKey, createdAt: intent.createdAt });
          } else if (intent?.status !== 'UNKNOWN') {
            throw new Error('ALLOCATION_INTENT_UNAVAILABLE');
          }
        }
        assertOwner();
        if (saved) {
          setNotice(undefined);
          if (saved.owner !== owner || !matchesAllocationAccount(saved.accountId, accountId, customerId, account.profile?.id)) throw new Error('ALLOCATION_OWNER_CHANGED');
          const command = saved.command as unknown as AllocationCommand;
          durableRequest.current = saved;
          request.current = { fingerprint: JSON.stringify(command), command };
          setDraft(recoveredAllocationDraft(saved)); setDate(command.occurredAt.slice(0, 10)); setPeriodId(command.periodId); setRuleId(command.postingRuleId);
          setReason(command.reason); setReference(command.reference); setConfirmed(false); setUncertain(true); setRecovered(true);
          setError('نتیجهٔ درخواست قبلی هنوز روشن نیست؛ ابتدا وضعیت همان درخواست را بررسی کنید.');
        }
        if (!cancelled) setStorageState('ready');
      } catch {
        if (!cancelled) { setStorageState('blocked'); setError('حفظ یا بازیابی درخواست تأیید نشد؛ امکان ثبت جدید وجود ندارد.'); }
      }
    })();
    return () => { cancelled = true; };
  }, [user?.id, accountId, account.bookId, account.customerId, account.profile?.id, canAllocate, discoveryRevision]);
  // The local command predates server acknowledgment. Only enrich it from the exact owner's pending intent.
  const pendingKey = uncertain && canAllocate && durableRequest.current?.owner === user?.id ? retainedCommand?.idempotencyKey : undefined;
  const createdAt = intentTime && intentTime.key === pendingKey ? intentTime.createdAt : undefined;
  useEffect(() => {
    if (!pendingKey || createdAt || !user?.id || !account.profile?.id) return;
    let cancelled = false;
    void (async () => {
      const lease = await browserSessionContinuation.acquire();
      if (cancelled || lease.userId !== user.id) return;
      const response = await accountingAPI.discoverCustomerAllocationIntent(accountId, lease);
      browserSessionContinuation.assertCurrent(lease);
      const intent = response.data?.data;
      if (!cancelled && intent?.status === 'PENDING' && intent.accountId === account.profile?.id &&
        intent.idempotencyKey === pendingKey && typeof intent.createdAt === 'string') {
        setIntentTime({ key: pendingKey, createdAt: intent.createdAt });
      }
    })().catch(() => { /* An unavailable timestamp must never block status recovery or cancellation. */ });
    return () => { cancelled = true; };
  }, [pendingKey, createdAt, user?.id, accountId, account.profile?.id]);
  useEffect(() => { setConfirmed(false); }, [draft, date, periodId, ruleId, reason, reference, account]);
  useEffect(() => {
    if (!sourceSelection || !canAllocate || consumedSelection.current === sourceSelection.revision) return;
    if (locked) return;
    consumedSelection.current = sourceSelection.revision;
    if (sourceSelection.targets && (draft.selected.length || draft.enabled.length)) {
      setError('پیش‌نویس تخصیص قبلی حفظ شد. ابتدا انتخاب‌های قبلی را تکمیل یا پاک کنید.');
      return;
    }
    setDraft(current => ({
      ...current, selected:sourceSelection.targets ?? current.selected,
      enabled: sourceSelection.exclusive ? sourceSelection.keys : Array.from(new Set([...current.enabled, ...sourceSelection.keys])),
    }));
    setNotice(undefined);
  }, [sourceSelection, canAllocate, locked, draft.selected.length, draft.enabled.length]);
  useEffect(() => {
    if (!context) return;
    const { periods, rules } = accountingContextAt(context, date);
    setPeriodId(current => preferredContextId(current, periods));
    setRuleId(current => preferredContextId(current, rules));
  }, [context, date]);

  const loadContext = useCallback(async () => {
    const sequence = ++contextSequence.current;
    setContext(undefined); setContextError(undefined); setConfirmed(false);
    try {
      const response = await accountingAPI.getCustomerWorkspaceContext(accountId, { operation: 'ALLOCATION' });
      if (mounted.current && sequence === contextSequence.current) {
        const next: CustomerFinanceContext = response.data.data;
        const { periods, rules } = accountingContextAt(next, date);
        setPeriodId(current => preferredContextId(current, periods));
        setRuleId(current => preferredContextId(current, rules));
        setContext(next);
      }
    } catch (failure) {
      if (mounted.current && sequence === contextSequence.current) setContextError(accountingFailureMessage(failure, 'اطلاعات ثبت مالی بارگیری نشد.'));
    }
  }, [accountId, date]);

  function changeDraft(next: AllocationDraft) {
    if (locked || !canAllocate) return;
    if (!next.enabled.length && draft.enabled.length) {
      next = emptyAllocationDraft();
      setSearch('');
      setReason(undefined); setReference(undefined);
    }
    setDraft(next); setConfirmed(false); setError(undefined); setNotice(undefined);
  }
  const needsContext = canAllocate && draft.selected.length > 0 && !locked && !redirect;
  useEffect(() => {
    if (needsContext && !context && !contextError) void loadContext();
  }, [needsContext, context, contextError, loadContext]);

  function closeReview() {
    setReview(false);
    if (!uncertain && !posted && redirect) {
      setRedirect(undefined); setReason(undefined); setReference(undefined); setConfirmed(false);
    }
  }
  async function refreshPosted() {
    if (inFlight.current) return;
    inFlight.current = true; setPending(true);
    try {
      await onRefresh();
      if (!mounted.current) return;
      if (!durableRequest.current || !ownerRef.current || durableRequest.current.owner !== ownerRef.current
        || !matchesAllocationAccount(durableRequest.current.accountId, accountId, account.customerId, account.profile?.id)) throw new Error('ALLOCATION_PENDING_UNVERIFIED');
      const owner = ownerRef.current, lease = await browserSessionContinuation.acquire();
      const assertOwner = () => { if (!mounted.current || ownerRef.current !== owner || lease.userId !== owner || scopeRef.current.accountId !== accountId
        || scopeRef.current.bookId !== durableRequest.current?.bookId || scopeRef.current.customerId !== durableRequest.current?.customerId) throw new Error('ALLOCATION_OWNER_CHANGED'); browserSessionContinuation.assertCurrent(lease); };
      await retirePendingAllocation(durableRequest.current, assertOwner);
      durableRequest.current = undefined;
      setRedirect(undefined); setDraft(emptyAllocationDraft()); setPosted(false); setUncertain(false); setReview(false); setConfirmed(false);
      setRecovered(false);
      setReason(undefined); setReference(undefined); setContext(undefined); setPeriodId(''); setRuleId(''); setDate(todayTehran()); setError(undefined); request.current = undefined;
    } catch (failure) {
      if (mounted.current) { setReview(true); setError(accountingFailureMessage(failure, 'تخصیص ثبت شده است؛ برای دیدن مانده تازه، به‌روزرسانی را دوباره انجام دهید.')); }
    } finally {
      inFlight.current = false;
      if (mounted.current) setPending(false);
    }
  }
  async function save() {
    if (inFlight.current || !canAllocate || posted || remoteOnly || storageState !== 'ready') return;
    if (!uncertain) {
      if (!validPlan || !validEvidence || (redirect && !confirmed)) return;
      // Persist the same JSON shape sent over HTTP; optional source IDs may be undefined in the view model.
      const sourceAllocations = JSON.parse(JSON.stringify(move ? [] : plan.sourceAllocations)) as AllocationCommand['sourceAllocations'];
      const designations = move ? [move.designation] : plan.designations;
      const payload = { kind: 'ALLOCATION' as const, amountRials: '0', allocations: [] as never[], sourceAllocations,
        ...(account.allocationVersion ? { allocationVersion: account.allocationVersion } : {}),
        ...(designations.length ? { designations: JSON.parse(JSON.stringify(designations)) as AllocationCommand['designations'] } : {}),
        // A receipt may have been released or partially consumed earlier today.
        occurredAt: date === todayTehran() ? new Date().toISOString() : new Date(`${date}T00:00:00.000Z`).toISOString(),
        periodId, postingRuleId: ruleId, reason: reason.trim(), reference: reference.trim(), confirmed: true };
      if (predatesMovement(payload)) {
        setNotice(undefined); setError('تاریخ تخصیص پیش از آخرین گردش منبع است. تاریخ عملیات را اصلاح کنید.');
        return;
      }
      const fingerprint = JSON.stringify(payload);
      if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, command: { ...payload, idempotencyKey: crypto.randomUUID() } };
    }
    if (!request.current) return;
    inFlight.current = true; setPending(true); setError(undefined); setNotice(undefined);
    let saved = false;
    try {
      const owner = ownerRef.current, bookId = account.bookId, customerId = account.customerId;
      if (!owner || !bookId || !customerId) throw new Error('ALLOCATION_OWNER_UNPROVEN');
      const lease = await browserSessionContinuation.acquire();
      const assertOwner = () => { if (!mounted.current || ownerRef.current !== owner || lease.userId !== owner || scopeRef.current.accountId !== accountId
        || scopeRef.current.bookId !== bookId || scopeRef.current.customerId !== customerId) throw new Error('ALLOCATION_OWNER_CHANGED'); browserSessionContinuation.assertCurrent(lease); };
      assertOwner();
      if (!durableRequest.current) {
        durableRequest.current = await reservePendingAllocation({ owner, bookId, customerId, accountId: account.profile?.id ?? accountId, command: request.current.command, draft }, assertOwner);
      }
      if (durableRequest.current.owner !== owner || !matchesAllocationAccount(durableRequest.current.accountId, accountId, customerId, account.profile?.id)) throw new Error('ALLOCATION_OWNER_CHANGED');
      assertOwner();
      const command = request.current.command;
      const reservation = await accountingAPI.customerAllocationIntent(accountId, 'prepare', command, lease);
      assertOwner();
      if (reservation.data?.data?.idempotencyKey !== command.idempotencyKey) throw new Error('ALLOCATION_INTENT_UNVERIFIED');
      const state = reservation.data?.data?.status;
      if (state === 'PENDING') {
        const response = await accountingAPI.recordCustomerWorkspaceTreasury(accountId, command, lease);
        verifyAllocationResult(response.data?.data, command);
        if (response.data.data.id !== command.idempotencyKey) throw new Error('ALLOCATION_RESULT_MISMATCH');
      }
      else if (state !== 'COMMITTED') throw new Error('ALLOCATION_INTENT_UNAVAILABLE');
      assertOwner();
      if (!mounted.current) return;
      setUncertain(false); setPosted(true); setNotice(`${command.designations?.[0]?.release ? 'آزادسازی' : command.designations?.[0]?.originId ? 'انتقال' : 'تخصیص'} ${rialMoney(allocationCommandTotal(command))} ثبت شد.`);
      saved = true;
    } catch (failure) {
      if (!mounted.current) return;
      if (!durableRequest.current) {
        setStorageState('blocked'); setUncertain(true); setReview(true);
        setError('حفظ درخواست تأیید نشد؛ برای جلوگیری از ثبت تکراری، این صفحه را بازبینی کنید.');
        return;
      }
      // HTTP status alone cannot prove that a forwarded request did not commit.
      // Keep the exact durable request until an authoritative outcome is proven.
      setUncertain(true); setReview(true);
      setError(responseCode(failure) === 'CUSTOMER_SOURCE_SHARES_CLOSED'
        ? 'ثبت جدید بسته است. وضعیت درخواست قبلی را بررسی کنید.'
        : 'نتیجه ثبت مشخص نیست؛ «بررسی وضعیت درخواست» را بزنید. اطلاعات درخواست تا روشن‌شدن نتیجه حفظ می‌شود.');
    } finally {
      inFlight.current = false;
      if (mounted.current) setPending(false);
    }
    if (saved) await refreshPosted();
  }

  async function checkRecoveredStatus(action: 'status' | 'cancel' = 'status') {
    if (inFlight.current || !request.current || !durableRequest.current || !canAllocate) return;
    inFlight.current = true; setPending(true); setError(undefined);
    let committed = false;
    try {
      const owner = ownerRef.current, saved = durableRequest.current;
      if (!owner || !saved || saved.owner !== owner || !matchesAllocationAccount(saved.accountId, accountId, account.customerId, account.profile?.id)) throw new Error('ALLOCATION_OWNER_UNPROVEN');
      const lease = await browserSessionContinuation.acquire();
      if (!mounted.current || ownerRef.current !== owner || lease.userId !== owner || scopeRef.current.accountId !== accountId
        || scopeRef.current.bookId !== saved.bookId || scopeRef.current.customerId !== saved.customerId) throw new Error('ALLOCATION_OWNER_CHANGED');
      browserSessionContinuation.assertCurrent(lease);
      const command = request.current.command;
      let status: string | undefined;
      try {
        const response = await accountingAPI.customerAllocationIntent(accountId, action, command, lease);
        status = response.data?.data?.status;
        if (status === 'COMMITTED') verifyAllocationResult(response.data?.data?.result, command);
      } catch (failure) {
        if (action !== 'status' || (failure as { response?: { status?: number } })?.response?.status !== 404) throw failure;
        status = 'UNKNOWN';
      }
      if (action === 'status' && status === 'UNKNOWN') {
        browserSessionContinuation.assertCurrent(lease);
        const legacy = await accountingAPI.getCustomerAllocationCommandStatus(accountId, command, lease);
        status = legacy.data?.data?.status;
        if (status === 'COMMITTED') verifyAllocationResult(legacy.data?.data?.result, command);
      }
      if (!mounted.current) return;
      if (ownerRef.current !== owner || scopeRef.current.accountId !== accountId || scopeRef.current.bookId !== saved.bookId
        || scopeRef.current.customerId !== saved.customerId) throw new Error('ALLOCATION_OWNER_CHANGED');
      browserSessionContinuation.assertCurrent(lease);
      if (status === 'COMMITTED') { setUncertain(false); setPosted(true); committed = true; }
      else if (status === 'CANCELED') {
        await retirePendingAllocation(saved, () => {
          if (!mounted.current || ownerRef.current !== owner || scopeRef.current.accountId !== accountId
            || scopeRef.current.bookId !== saved.bookId || scopeRef.current.customerId !== saved.customerId) throw new Error('ALLOCATION_OWNER_CHANGED');
          browserSessionContinuation.assertCurrent(lease);
        });
        durableRequest.current = undefined; request.current = undefined;
        setUncertain(false); setRecovered(false); setConfirmed(false); setReview(false); setRedirect(undefined); setNotice('درخواست تخصیص لغو شد.');
        if (staleTime) setDate(todayTehran());
        setStorageState('checking');
        setDiscoveryRevision(value => value + 1);
      }
      else setError('نتیجهٔ درخواست هنوز تأیید نشده است؛ ثبت جدید انجام ندهید.');
    } catch { if (mounted.current) setError('بررسی وضعیت فعلاً در دسترس نیست؛ درخواست قبلی محفوظ است.'); }
    finally { inFlight.current = false; if (mounted.current) setPending(false); }
    if (committed) await refreshPosted();
  }

  async function reconcilePendingIntent() {
    const reason = reconciliationReason.trim();
    if (!reconciliationId || reason.length < 8 || reason.length > 4096 || !canAllocate || inFlight.current) return;
    const owner = ownerRef.current;
    const { bookId, customerId } = scopeRef.current;
    inFlight.current = true; setPending(true); setError(undefined);
    try {
      const lease = await browserSessionContinuation.acquire();
      const assertCurrent = () => {
        if (!mounted.current || !owner || ownerRef.current !== owner || lease.userId !== owner ||
          scopeRef.current.accountId !== accountId || scopeRef.current.bookId !== bookId ||
          scopeRef.current.customerId !== customerId) throw new Error('ALLOCATION_OWNER_CHANGED');
        browserSessionContinuation.assertCurrent(lease);
      };
      assertCurrent();
      const response = await accountingAPI.customerAllocationIntent(accountId, 'reconcile', { intentId: reconciliationId, reason }, lease);
      assertCurrent();
      const status = response.data?.data?.status;
      if (status !== 'CANCELED' && status !== 'COMMITTED') throw new Error('ALLOCATION_INTENT_UNVERIFIED');
      if (status === 'COMMITTED') await onRefresh();
      assertCurrent();
      setNotice(status === 'CANCELED' ? 'درخواست معلق لغو شد.' : 'درخواست پیش‌تر ثبت شده بود؛ مانده‌ها به‌روز شدند.');
      setReconciliationOpen(false); setReconciliationReason('');
      setDiscoveryRevision(value => value + 1);
    } catch {
      if (mounted.current) setError('تعیین تکلیف درخواست تأیید نشد. دوباره بررسی کنید.');
    } finally {
      inFlight.current = false;
      if (mounted.current) setPending(false);
    }
  }

  const sourceUse = (key: string) => plan.shares.filter(row => row.sourceKey === key).reduce((sum, row) => sum + row.amountRials, ZERO);
  const evidenceFields = (contextError ? <ErpInlineState kind="error" title={contextError} action={{ label: 'بارگیری دوباره اطلاعات ثبت', onClick: () => void loadContext() }} /> : !context ? <ErpInlineState kind="empty" title="در حال بارگیری اطلاعات ثبت مالی…" /> : <fieldset disabled={locked} className="grid min-w-0 gap-4">
          <ErpPersianDateField persianDigits label="تاریخ عملیات" valueFormat="iso-date" value={date} onChange={setDate} required disableFutureDates />
          <ErpField label="دلیل / شرح عملیات" required hint="حداقل ۸ نویسه"><ErpTextarea value={reason} minLength={8} required onChange={event => setReason(event.target.value)} /></ErpField>
          <ErpField label="مرجع مستندات" required><ErpInput required maxLength={4096} value={reference} onChange={event => setReference(event.target.value)} /></ErpField>
          <ErpDisclosure title="دوره و حساب‌های ثبت" expanded={!validContext}>
            <div className="grid gap-4 md:grid-cols-2"><ErpField label="دوره مالی" required><ErpSearchableSelect aria-label="دوره مالی" value={periodId} required onChange={event => setPeriodId(event.target.value)}><option value="">انتخاب دوره</option>{matchingPeriods.map(row => <option key={row.id} value={row.id}>{row.fiscalYear.titlePersian} · {row.titlePersian}</option>)}</ErpSearchableSelect></ErpField>
              <ErpField label="قاعده ثبت مشتری" required><ErpSearchableSelect aria-label="قاعده ثبت مشتری" value={ruleId} required onChange={event => setRuleId(event.target.value)}><option value="">انتخاب قاعده</option>{matchingRules.map(row => <option key={row.id} value={row.id}>{row.code} · نسخه {row.version.toLocaleString('fa-IR')}</option>)}</ErpSearchableSelect></ErpField></div>
            {!matchingPeriods.length && <ErpInlineState kind="permission" title="برای این تاریخ دوره مالی بازی وجود ندارد." />}
            {!matchingRules.length && <ErpInlineState kind="permission" title="برای این تاریخ قاعده ثبت معتبر وجود ندارد." />}
          </ErpDisclosure>
          {redirect && <ErpCheckbox checked={confirmed} onChange={event => setConfirmed(event.target.checked)} label={redirect.destination ? "مبلغ و مقصد انتقال را تأیید می‌کنم." : "مبلغ آزادسازی را تأیید می‌کنم."} />}
        </fieldset>);
  const footer = <>
    {draft.selected.length > 0 && !redirect && !uncertain && !posted && canAllocate && <div className="grid gap-3 p-4">
      {plan.total > ZERO && <ErpDisclosure title="سهم منابع و مانده هر مقصد" expanded={Boolean(Object.keys(plan.sourceErrors).length)}>
        <ErpSummaryGrid columns={3} items={[{ label: 'جمع تخصیص', value: rialMoney(plan.total) }, { label: 'تعداد مقصد', value: plan.selectedDebts.filter(row => (parseRials(draft.amounts[row.item.id] || '') ?? ZERO) > ZERO).length.toLocaleString('fa-IR') },
          { label: 'مانده منابع منتخب پس از تخصیص', value: rialMoney(plan.enabledSources.reduce((sum, row) => sum + row.remaining, ZERO) - plan.total) }]} />

        {plan.selectedDebts.filter(row => (parseRials(draft.amounts[row.item.id] || '') ?? ZERO) > ZERO).map(debt => <ErpCard key={debt.item.id} className="p-4">
          <strong>{data.groups.find(row => row.id === debt.groupId)?.label} / {debt.label}</strong>
          {debt.advance?.needsReview && <ErpBadge tone="warning">مانده خروج نیازمند تطبیق است</ErpBadge>}
          {debt.advance && <p className={styles.hint}>مبلغ کلی پیش‌دریافت‌ها {rialMoney(debt.original)} · ارزش در انتظار خروج {rialMoney(debt.remaining)}</p>}
          <p className={styles.hint}>مانده فعلی {rialMoney(allocationBalances(debt, ZERO).before)} · مانده پس از تخصیص {rialMoney(allocationBalances(debt, parseRials(draft.amounts[debt.item.id] || '') ?? ZERO).after)}</p>
          {plan.excess[debt.item.id] && <ErpBadge tone="warning">مازاد بر کالای در انتظار خروج {rialMoney(plan.excess[debt.item.id])}</ErpBadge>}
          {plan.enabledSources.map(source => {
            const key = shareKey(debt.item.id, source.key);
            const share = plan.shares.find(row => row.debtId === debt.item.id && row.sourceKey === source.key)?.amountRials ?? ZERO;
            return <div key={source.key} className={styles.share}>
              <ErpField label={`سهم ${source.label} · ریال`}>
                <ErpInput numberFormat="persian-money" aria-label={`سهم ${source.label} برای ${debt.label}`}
                  disabled={locked || !canAllocate} value={draft.amounts[key] || String(share)}
                  onChange={event => changeDraft({ ...draft, amounts: { ...draft.amounts, [key]: event.target.value } })} />
              </ErpField>
              {draft.amounts[key] && <ErpButton label="پیشنهاد خودکار" variant="ghost" disabled={locked || !canAllocate}
                onClick={() => changeDraft({ ...draft, amounts: { ...draft.amounts, [key]: '' } })} />}
            </div>;
          })}
        </ErpCard>)}

      </ErpDisclosure>}
      <ErpDisclosure title={`مشخصات ثبت · ${dateFa(date)}`} expanded={Boolean(contextError || (context && !validContext) || reference.length > 4096)}>
        {evidenceFields}
      </ErpDisclosure>
    </div>}
    <div className={styles.footer}><span>{draft.selected.length.toLocaleString('fa-IR')} مقصد انتخاب‌شده · {rialMoney(plan.total)}</span><div className="flex flex-wrap gap-2">
    <ErpButton label="تکمیل مانده انتخاب‌شده" tone="neutral" disabled={!canAllocate || locked || !draft.selected.length || plan.capacity === ZERO || Boolean(Object.keys(plan.sourceErrors).length)} onClick={() => changeDraft(fillCustomerAllocation(data, draft))} />
    <ErpButton label={pending && !review ? 'در حال ثبت…' : 'ثبت تخصیص'} variant="solid" disabled={!canAllocate || locked || Boolean(redirect) || !plan.valid || !validEvidence} onClick={() => void save()} />
  </div></div></>;
  const summary = uncertain && retainedCommand && pendingAllocationSummary(retainedCommand, durableRequest.current?.owner, user, canAllocate, createdAt);
  const pendingTitle = summary && [
    'درخواست تخصیص معلق', summary.amount, summary.requestTime && 'زمان درخواست ' + summary.requestTime,
    'تاریخ عملیات ' + summary.operationDate, 'مالک ' + summary.owner,
  ].filter(Boolean).join(' · ');
  const exitHint = <span className="block text-xs font-normal">{account.capabilities.canReviewDispatch
    ? 'بارنامه، قرارداد و مبلغ را با فاکتور مقایسه کنید. اگر درست است، «ثبت در حساب مشتری» را بزنید.'
    : 'بارنامه و مبلغ را بررسی کنید و برای ثبت، فاکتور را به مسئول مالی ارجاع دهید.'}</span>;
  if (onReviewAllocation) return <>
    {(pendingTitle || (canAllocate && reconciliationId)) && <ErpInlineState kind="stale"
      title={pendingTitle || 'درخواست معلق این مشتری باید تعیین تکلیف شود.'}
      action={{ label: 'بررسی در تخصیص', onClick: onReviewAllocation }} />}
    {pendingTrips.length > 0 && <ErpInlineState kind="stale"
      title={<span>{pendingTrips.length.toLocaleString('fa-IR')} خروج در انتظار ثبت در حساب مشتری{exitHint}</span>}
      action={{ label: 'مشاهده در رکوردها و دریافتنی‌ها', onClick: () => onReviewExits() }} />}
  </>;
  return <section aria-label="تخصیص به بدهی‌های مشتری" className={styles.workspace}>
    <h2 className={styles.heading}>تخصیص به قرارداد، فاکتور و تعهدات مالی قبلی</h2>
    <ErpSummaryGrid columns={4} items={[
      { label: 'قراردادهای باز', value: totals.contracts === null ? 'نیازمند بررسی' : rialMoney(totals.contracts) },
      { label: 'فاکتورهای باز', value: rialMoney(totals.invoices) },
      { label: 'منابع قابل تخصیص', value: rialMoney(totals.receipts) },
      { label: 'مانده مالی قراردادهای فعال', value: financial.total === null ? 'نیازمند بررسی' : rialMoney(financial.total),
        hint: financial.surplus > ZERO ? 'مازاد مستقل قراردادها '+rialMoney(financial.surplus) : undefined },
    ]} />
    {pendingTrips.map(trip=><ErpInlineState key={trip.exitId} kind="stale"
      title={<span>{toPersianDigits([
        trip.invoiceId && trip.number ? 'فاکتور '+trip.number : 'بارگیری '+trip.loadingNumber,
        'قرارداد '+trip.contracts.join('، '),
        trip.amount != null && trip.currency ? accountMoney(trip.amount,trip.currency) : null,
        'بار خارج شده و هنوز در حساب مشتری ثبت نشده است.',
      ].filter(Boolean).join(' · '))}{exitHint}</span>}
      action={{label:'مشاهده در رکوردها و دریافتنی‌ها',onClick:()=>onReviewExits(trip.exitId)}} />)}
    {notice && !uncertain && <ErpInlineState kind="success" title={notice} />}
    {storageState === 'blocked' && <ErpInlineState kind="error" title={reconciliationId ? 'درخواست معلق این مشتری باید تعیین تکلیف شود.' : 'دسترسی به وضعیت محفوظ درخواست تأیید نشد؛ ثبت جدید ممکن نیست.'}
      action={reconciliationId ? { label: 'تعیین تکلیف درخواست معلق', onClick: () => setReconciliationOpen(true) } : undefined} />}
    {storageState === 'closed' && <ErpInlineState kind="stale" title="ثبت تخصیص گروهی در حال حاضر در دسترس نیست." />}
    {!canAllocate && <ErpInlineState kind="permission" title="دسترسی ثبت تخصیص برای این حساب ندارید." />}
    {staleTime && summary && <ErpInlineState kind="error" title={timeWarning} />}
    {pendingTitle && <ErpInlineState kind="stale" title={pendingTitle} action={{ label: 'ادامه بررسی درخواست قبلی', onClick: () => setReview(true) }} />}
    {posted && <ErpInlineState kind="stale" title="تخصیص ثبت شده است؛ مانده‌ها باید بازخوانی شوند." action={{ label: 'به‌روزرسانی مانده‌ها', onClick: () => void refreshPosted() }} />}
    {offer && <ErpInlineState kind="empty" title={`برای فاکتورهای باز، ${rialMoney(offer.amount)} دریافت آزاد دارید.`}
      guidance="دریافت آزاد خودکار مصرف نمی‌شود. پس از انتخاب منبع، فاکتور و مبلغ تخصیص را مشخص کنید."
      action={{ label: 'انتخاب دریافت‌های آزاد', onClick: () => changeDraft({ ...draft, enabled: offer.keys }) }} />}
    <ErpDisclosure title={`منابع قابل تخصیص · ${draft.enabled.length.toLocaleString('fa-IR')} منبع انتخاب‌شده`} expanded>
      <div className={styles.sourceBudgets}>
        {!data.sources.length && <ErpEmptyState title="منبع قابل تخصیص وجود ندارد" />}
        {data.sources.map(source => {
          const selected = draft.enabled.includes(source.key);
          const used = sourceUse(source.key);
          return <ErpCard key={source.key} className={styles.sourceRow}>
            <div className={styles.identity}>
              <span className={styles.hint}>نوع دریافت</span>
              <ErpCheckbox aria-label={source.label} checked={selected} disabled={!canAllocate || locked || Boolean(source.unavailable)} label={source.typeLabel ?? source.label}
                onChange={event => changeDraft({ ...draft, enabled: event.target.checked ? [...draft.enabled, source.key] : draft.enabled.filter(key => key !== source.key) })} />
              {source.note && <p className={styles.hint}>{source.note}</p>}
              {source.unavailable && <p className={styles.error}>{source.unavailable}</p>}
            </div>
            <div><span className={styles.hint}>تاریخ</span><strong>{source.date}</strong></div>
            <div><span className={styles.hint}>مبلغ کل</span><strong>{source.total == null ? '—' : rialMoney(source.total)}</strong></div>
            <div><span className={styles.hint}>مبلغ قابل استفاده</span><strong>{rialMoney(source.unavailable ? ZERO : source.remaining)}</strong></div>
            {selected && <div className={styles.limit}><ErpField label="سقف مصرف این منبع · ریال" error={plan.sourceErrors[source.key]}>
              <ErpInput numberFormat="persian-money" aria-label={`سقف ${source.label}`} disabled={!canAllocate || locked || Boolean(source.unavailable)} value={draft.budgets[source.key] ?? String(source.remaining)}
                onChange={event => changeDraft({ ...draft, budgets: { ...draft.budgets, [source.key]: event.target.value } })} />
            </ErpField><span className={styles.hint}>سهم این‌بار {rialMoney(used)} · مانده پس از تخصیص {rialMoney(source.remaining - used)}</span></div>}
          </ErpCard>;
        })}
        {plan.enabledSources.length > 0 && <div className={styles.sourceTotals} aria-live="polite">
          <span>جمع موجودی انتخاب‌شده <strong>{rialMoney(plan.enabledSources.reduce((sum, source) => sum + source.remaining, ZERO))}</strong></span>
          <span>سقف قابل مصرف <strong>{rialMoney(plan.capacity)}</strong></span>
          <span>جمع سهم‌ها <strong>{rialMoney(plan.shares.reduce((sum, share) => sum + share.amountRials, ZERO))}</strong></span>
        </div>}
      </div>
    </ErpDisclosure>
    {refreshFailed && <ErpInlineState kind="stale" title="آزادسازی ثبت شد. مانده‌ها باید به‌روز شوند."
      action={{label:'به‌روزرسانی مانده‌ها', onClick:() => void refreshRelease()}} />}
    {release && <CustomerAccountOperationFlow accountId={accountId} account={account} kind="REVERSE_ALLOCATION"
      allocationId={release.allocationId} invoiceRelease={release.invoice}
      onClose={() => setRelease(undefined)} onSaved={refreshRelease} />}
    {assigned.length > 0 && <ErpDisclosure title={`قراردادها و فاکتورهای تخصیص‌یافته · ${assigned.length.toLocaleString('fa-IR')} سهم`}>
      {assigned.map(row => <div key={row.key} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
        <div><strong>{row.label}</strong><p className={styles.hint}>تخصیص {dateFa(row.at)} · منبع {row.source}</p></div>
        <div><strong>{rialMoney(row.amount)}</strong>
          {row.originId && row.available < row.amount && <p className={styles.hint}>رزرو شده {rialMoney(row.amount - row.available)}</p>}
        </div>
        {row.available > ZERO && canAllocate && (row.originId || account.capabilities.canReverseSettlement) &&
          <ErpButton disabled={locked || draft.selected.length > 0} label={row.originId ? 'آزادسازی یا انتقال' : row.invoiceRelease ? 'آزادسازی دریافت' : 'برگشت اعتبار'}
            onClick={() => {
              setError(undefined); setNotice(undefined);
              if (!row.originId) {
                setRelease({ allocationId:row.invoiceRelease?.allocationId ?? row.creditAllocationId!, invoice:row.invoiceRelease });
                return;
              }
              setReason(undefined); setReference(row.originId); setConfirmed(false);
              setRedirect({ originId:row.originId, amount:String(row.available), destination:'' });
              setReview(true); void loadContext();
            }} />}
      </div>)}
    </ErpDisclosure>}
    {hasSource && <CustomerAllocationTable balances={financial.rows} groups={data.groups} draft={draft} plan={plan} search={search} onSearch={setSearch} onChange={changeDraft} disabled={!canAllocate || locked} footer={footer} />}
    {plan.error && <ErpInlineState kind="error" title={plan.error} action={unusableSelectedSource ? { label: 'حذف منابع بدون مانده', disabled: locked || !canAllocate,
      onClick: () => changeDraft({ ...draft, enabled: draft.enabled.filter(key => data.sources.some(row => row.key === key && !row.unavailable)) }) } : undefined} />}
    {!review && error && <ErpInlineState kind="error" title={error} />}
    <ErpSheet appearance="form" open={reconciliationOpen && Boolean(reconciliationId)} onClose={() => setReconciliationOpen(false)}
      title="تعیین تکلیف درخواست معلق" presentation="modal" pending={pending}
      footer={<ErpButton label="لغو درخواست معلق" variant="solid" disabled={pending || reconciliationReason.trim().length < 8}
        onClick={() => void reconcilePendingIntent()} />}>
      {error && <ErpInlineState kind="error" title={error} />}
      <ErpField label="دلیل لغو" required hint="حداقل ۸ نویسه">
        <ErpTextarea value={reconciliationReason} minLength={8} maxLength={4096} required disabled={pending}
          onChange={event => setReconciliationReason(event.target.value)} />
      </ErpField>
    </ErpSheet>
    <ErpSheet appearance="form" open={review} onClose={closeReview} title={redirect ? "انتقال یا آزادسازی پیش‌دریافت" : "بررسی و تأیید تخصیص"} presentation="modal" size="wide" pending={pending}
      footer={<div className="flex flex-wrap gap-2"><ErpButton label="بازگشت و ویرایش" tone="neutral" disabled={pending} onClick={closeReview} />
        {posted ? <ErpButton label="به‌روزرسانی مانده‌ها" variant="solid" disabled={pending} onClick={() => void refreshPosted()} />
          : uncertain ? <ErpButton label="بررسی وضعیت درخواست" variant="solid" disabled={pending || !canAllocate || !durableRequest.current} onClick={() => void checkRecoveredStatus()} />
          : <ErpButton label={pending ? 'در حال ثبت…' : redirect?.destination ? 'ثبت انتقال' : 'ثبت آزادسازی'} variant="solid" disabled={!redirect || pending || !canAllocate || !validPlan || !validEvidence || !confirmed} onClick={() => void save()} />}
        {uncertain && durableRequest.current && <ErpButton label="لغو درخواست تخصیص" tone="neutral" disabled={pending || !canAllocate} onClick={() => void checkRecoveredStatus('cancel')} />}
        {!remoteOnly && !staleTime && uncertain && durableRequest.current && <ErpButton label="تلاش دوباره همان درخواست" tone="neutral" disabled={pending || !canAllocate} onClick={() => void save()} />}
      </div>}>
      <div className={styles.review}>
        {error && <ErpInlineState kind="error" title={error} />}
        {staleTime && <ErpInlineState kind="stale" title={timeWarning} />}
        {retainedCommand?.designations?.[0]?.originId && <strong>
          {retainedCommand.designations[0].release ? 'آزادسازی از قرارداد' : 'انتقال به قرارداد'} {account.contracts.find(row => row.id === retainedCommand.designations?.[0]?.contractId)?.contractNumber}
        </strong>}
        {retainedCommand ? <ErpSummaryGrid columns={3} items={[
          { label: 'جمع درخواست محفوظ', value: rialMoney(allocationCommandTotal(retainedCommand)) },
          { label: 'مرجع مستندات', value: retainedCommand.reference },
          { label: 'تاریخ عملیات', value: dateFa(retainedCommand.occurredAt) },
        ]} /> : <>
        {redirect ? <ErpCard className="grid gap-3 p-4">
          <strong>پیش‌دریافت قرارداد {account.contracts.find(row => row.id === origin?.contractId)?.contractNumber} · قابل استفاده {rialMoney(BigInt(origin?.availableRials ?? '0'))}</strong>
          <ErpField label="مقصد پیش‌دریافت"><ErpSearchableSelect aria-label="مقصد پیش‌دریافت" value={redirect.destination}
            onChange={event => { setRedirect({ ...redirect, destination: event.target.value }); setConfirmed(false); }}>
            <option value="">آزادسازی در حساب مشتری</option>
            {account.contracts.filter(row => row.advance && row.id !== origin?.contractId).map(row =>
              <option key={row.id} value={row.id}>انتقال به قرارداد {row.contractNumber} · {row.titlePersian}</option>)}
          </ErpSearchableSelect></ErpField>
          <ErpField label={redirect.destination ? 'مبلغ انتقال · ریال' : 'مبلغ آزادسازی · ریال'} error={redirect.amount && !move ? 'مبلغ مثبت و در محدوده قابل استفاده وارد کنید.' : undefined}>
            <ErpInput numberFormat="persian-money" value={redirect.amount} onChange={event => {
              setRedirect({ ...redirect, amount: event.target.value }); setConfirmed(false);
            }} />
          </ErpField>
          {move && <p>{redirect.destination ? 'انتقال' : 'آزادسازی'} {rialMoney(move.amount)} · مانده قابل استفاده این سهم {rialMoney(BigInt(origin!.availableRials!) - move.amount)}</p>}
          {move && move.excess > ZERO && <ErpBadge tone="warning">مازاد بر کالای در انتظار خروج {rialMoney(move.excess)}</ErpBadge>}
        </ErpCard> : null}
        {redirect && evidenceFields}
        </>}
      </div>
    </ErpSheet>
  </section>;
}
