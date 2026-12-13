'use client';
import { ErpPersianDateField } from '@/components/erp';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ErpBadge,
  ErpButton,
  ErpCard,
  ErpCheckbox,
  ErpEmptyState,
  ErpField,
  ErpInlineState,
  ErpInput,
  ErpLoading,
  ErpPage,
  ErpSection,
  ErpSegmentedControl,
  ErpSearchableSelect,
  ErpSheet,
} from '@/components/erp';
import { createAccountingAPI } from '@/lib/api';
import { isPrivateClientScopeFailure } from '@/lib/privateClientScope';
import { useAuth } from '@/contexts/AuthContext';
import { useActorScopedHttp } from '@/hooks/useActorScopedHttp';
import AccountingLedgerEvidence from '@/features/accounting/AccountingLedgerEvidence';
import AccountingIdentityList from '@/features/accounting/AccountingIdentityList';
import { useAccountingPanelRead } from '@/features/accounting/useAccountingPanelRead';

type Context = any;
type Tab = 'journal' | 'balance' | 'identities' | 'chart' | 'settings';
type Message = { kind: 'success' | 'error'; title: string };
type VoucherLine = {
  accountId: string; debitRials: string; creditRials: string; description: string;
  partyId: string; financialAccountId: string;
  dimensions: Record<string, string>; originalAmount: string; originalCurrency: string;
  exchangeRate: string; exchangeRateDate: string; exchangeRateSource: string;
  rawAmountBeforeRounding: string; roundingRuleVersion: string;
};

const integer = (value: unknown) => {
  try { return BigInt(String(value || '0')); } catch { return BigInt(0); }
};
const digits = (value: unknown) => integer(value).toLocaleString('fa-IR');
const dateFa = (value: string) => value ? new Date(value).toLocaleDateString('fa-IR') : '—';
const statusFa: Record<string, string> = { DRAFT: 'پیش‌نویس', ACTIVE: 'فعال', OPEN: 'باز', SOFT_CLOSED: 'بسته موقت', HARD_CLOSED: 'بسته قطعی', POSTED: 'قطعی', REVERSED: 'برگشت‌شده' };
const levelFa: Record<string, string> = { GROUP: 'گروه', KOL: 'کل', MOIN: 'معین' };
const normalSideFa: Record<string, string> = { DEBIT: 'بدهکار', CREDIT: 'بستانکار', NEUTRAL: 'بدون جهت' };
const currencyBehaviorFa: Record<string, string> = { BASE_ONLY: 'فقط ریال', MULTI_CURRENCY: 'ریال و ارز خارجی' };
const numericInput = (value: string) => value
  .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
  .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
  .replace(/\D/g, '');
const isoDate = (date: Date) => date.toISOString().slice(0, 10);
const canonicalize = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, canonicalize(item)]),
  );
  return value;
};
const sha256 = async (value: unknown) => {
  const bytes = new TextEncoder().encode(JSON.stringify(canonicalize(value)));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
};
const emptyVoucherLine = (): VoucherLine => ({
  accountId: '', debitRials: '', creditRials: '', description: '', dimensions: {},
  partyId: '', financialAccountId: '',
  originalAmount: '', originalCurrency: 'IRR', exchangeRate: '', exchangeRateDate: '', exchangeRateSource: '',
  rawAmountBeforeRounding: '', roundingRuleVersion: 'ریال-صحیح-نیم-به-بالا-نسخه-۱',
});
const twelvePeriodTemplate = (startsAt: string, endsAt: string) => {
  if (!startsAt || !endsAt) return [];
  const first = new Date(`${startsAt}T00:00:00.000Z`);
  return [...Array.from({ length: 12 }, (_item, index) => {
    const start = new Date(first);
    start.setUTCMonth(first.getUTCMonth() + index);
    const next = new Date(first);
    next.setUTCMonth(first.getUTCMonth() + index + 1);
    next.setUTCDate(next.getUTCDate() - 1);
    return { titlePersian: `دوره ${Number(index + 1).toLocaleString('fa-IR')}`, startsAt: isoDate(start), endsAt: index === 11 ? endsAt : isoDate(next), isAdjustment: false };
  }), { titlePersian: 'دوره تعدیلات پایان سال', startsAt: endsAt, endsAt, isAdjustment: true }];
};

function LedgerReportStatus({ read }: { read: { data?: unknown[]; loading: boolean; error?: string; refresh: () => Promise<void> } }) {
  if (read.error) return <ErpInlineState kind="error" title={read.data ? <>{read.error} آخرین نتیجهٔ دریافت‌شده نمایش داده می‌شود.</> : read.error} action={{ label: "تلاش دوباره", onClick: read.refresh }} />;
  if (read.loading) return read.data ? <ErpInlineState kind="stale" title="در حال به‌روزرسانی؛ آخرین نتیجهٔ دریافت‌شده نمایش داده می‌شود." /> : <ErpLoading />;
  return null;
}

export default function AccountingLedgerPage() {
  const { user } = useAuth();
  return user ? <AccountingLedgerWorkspace key={user.id} actorId={user.id} /> : null;
}

function AccountingLedgerWorkspace({ actorId }: { actorId: string }) {
  const api = useActorScopedHttp(actorId);
  const accountingAPI = useMemo(() => createAccountingAPI(api), [api]);
  const [context, setContext] = useState<Context>(null);
  const [contextDenied, setContextDenied] = useState(false);
  const contextRead = useRef(0);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<Tab>('journal');
  const [identityTab, setIdentityTab] = useState<'financial' | 'party'>('financial');
  const [financialMessage, setFinancialMessage] = useState<Message>();
  const [message, setMessage] = useState<Message>();
  const [commandFeedback, setCommandFeedback] = useState<(Message & { scope: string })>();
  const [fiscalYearId, setFiscalYearId] = useState('');
  const [periodId, setPeriodId] = useState('');
  const [setup, setSetup] = useState({ code: '1', namePersian: '', nationalId: '', economicCode: '', activeFrom: '', bookCode: '1', bookName: 'دفتر اصلی', groupLength: '1', kolLength: '2', moinLength: '3' });
  const [account, setAccount] = useState<any>({ code: '', titlePersian: '', level: 'GROUP', parentId: '', contraAccountId: '', normalSide: 'DEBIT', statementRole: 'ASSET', currencyBehavior: 'BASE_ONLY', partyRequirement: 'FORBIDDEN', financialAccountRequirement: 'FORBIDDEN', effectiveFrom: '', dimensionRules: {} });
  const [dimension, setDimension] = useState({ code: '', titlePersian: '', sourceKind: 'دستی', effectiveFrom: '' });
  const [dimensionMember, setDimensionMember] = useState({ dimensionTypeId: '', sourceId: '', code: '', titlePersian: '', effectiveFrom: '' });
  const [financialAccount, setFinancialAccount] = useState({ kind: 'BANK', titlePersian: '', institutionName: '', branchName: '', accountNumber: '', iban: '', currency: 'IRR', activeFrom: '' });
  const [fiscal, setFiscal] = useState({ code: '', titlePersian: '', startsAt: '', endsAt: '', periods: [{ titlePersian: 'دوره یک', startsAt: '', endsAt: '', isAdjustment: false }] });
  const [voucher, setVoucher] = useState({ description: '', documentDate: '', occurredAt: '', discoveredAt: '', lines: [emptyVoucherLine(), emptyVoucherLine()] });
  const [created, setCreated] = useState<{ scope: string; voucher: any }>();
  const [saving, setSaving] = useState(false);
  const [postTarget, setPostTarget] = useState<any>();
  const [postReason, setPostReason] = useState('');
  const [postError, setPostError] = useState('');
  const [postOverride, setPostOverride] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [reverseTarget, setReverseTarget] = useState<any>();
  const [reverseReason, setReverseReason] = useState('');
  const [reverseDate, setReverseDate] = useState('');
  const [emergencyReverseConfirmed, setEmergencyReverseConfirmed] = useState(false);
  const [periodReason, setPeriodReason] = useState('');
  const [auditHealth, setAuditHealth] = useState<{ valid: boolean; checkedEntries: number; failedSequence: string | null }>();
  const [evidenceDetail, setEvidenceDetail] = useState<any>();
  const [evidenceLoading, setEvidenceLoading] = useState(false);
  const evidenceReturnFocus = useRef<HTMLElement | null>(null);

  const loadContext = useCallback(async (background = false) => {
    const request = ++contextRead.current;
    if (!background) setLoading(true);
    try {
      const response = await accountingAPI.getLedgerContext();
      if (request !== contextRead.current) return;
      const next = response.data.data;
      setContext(next);
      setContextDenied(false);
      const year = next?.books?.[0]?.fiscalYears?.[0];
      setFiscalYearId((current) => current || year?.id || '');
      setPeriodId((current) => current || year?.periods?.find((item: any) => item.status === 'OPEN')?.id || '');
    } catch (error: any) {
      if (request !== contextRead.current) return;
      if (isPrivateClientScopeFailure(error)) setContextDenied(true);
      setMessage({ kind: 'error', title: error.response?.data?.error || 'خواندن دفترکل ناموفق بود.' });
    } finally {
      if (request === contextRead.current) setLoading(false);
    }
  }, [accountingAPI]);

  useEffect(() => { void loadContext(); }, [loadContext]);
  useEffect(() => {
    const initial = new URLSearchParams(window.location.search).get('tab');
    if (initial === 'balance' || initial === 'settings' || initial === 'chart') setTab(initial);
  }, []);

  const book = context?.books?.[0];
  const year = book?.fiscalYears?.find((item: any) => item.id === fiscalYearId) || book?.fiscalYears?.[0];
  const accounts = book?.accounts || [];
  const postingAccounts = accounts.filter((item: any) => item.level === 'MOIN' && !item.retiredAt);
  const scheme = book?.codeSchemes?.[0];
  const dimensionTypes = book?.dimensionTypes || [];

  const params = useMemo(() => ({ bookId: book?.id, fiscalYearId: year?.id, periodId: periodId || undefined }), [book?.id, year?.id, periodId]);
  const scope = params.bookId && params.fiscalYearId ? JSON.stringify(params) : undefined;
  const loadJournal = useCallback(async (signal: AbortSignal): Promise<any[]> => (await accountingAPI.getLedgerJournal(params, signal)).data.data || [], [accountingAPI, params]);
  const loadDrafts = useCallback(async (signal: AbortSignal): Promise<any[]> => (await accountingAPI.getLedgerVouchers({ ...params, status: 'DRAFT' }, signal)).data.data || [], [accountingAPI, params]);
  const loadBalance = useCallback(async (signal: AbortSignal): Promise<any[]> => (await accountingAPI.getLedgerTrialBalance(params, signal)).data.data || [], [accountingAPI, params]);
  const journalRead = useAccountingPanelRead(tab === 'journal' ? scope : undefined, loadJournal, 'خواندن دفتر روزنامه ناموفق بود.');
  const draftRead = useAccountingPanelRead(tab === 'journal' ? scope : undefined, loadDrafts, 'خواندن پیش‌نویس‌های روزنامه ناموفق بود.');
  const balanceRead = useAccountingPanelRead(tab === 'balance' ? scope : undefined, loadBalance, 'خواندن تراز آزمایشی ناموفق بود.');
  const refreshReports = async () => {
    if (tab === 'journal') await Promise.all([journalRead.refresh(), draftRead.refresh()]);
    if (tab === 'balance') await balanceRead.refresh();
  };

  const createdVoucher = created?.scope === scope ? created?.voucher : undefined;
  const journal = journalRead.data || [];
  const drafts = draftRead.data || [];
  const balance = balanceRead.data || [];
  const totals = balance.reduce((result, item) => ({
    debit: result.debit + integer(item.debitRials),
    credit: result.credit + integer(item.creditRials),
  }), { debit: BigInt(0), credit: BigInt(0) });
  const deniedRead = [journalRead, draftRead, balanceRead].find((read) => read.denied);
  const freshDrafts = !draftRead.loading && !draftRead.error;
  const ledgerAccessDenied = contextDenied || Boolean(deniedRead);
  const freshJournal = !journalRead.loading && !journalRead.error;

  const canWrite = !ledgerAccessDenied && ['ACCOUNTANT', 'ACCOUNTING_MANAGER'].includes(context?.accessProfile);
  const canManage = !ledgerAccessDenied && context?.accessProfile === 'ACCOUNTING_MANAGER';
  const canOverride = canWrite && (canManage || context?.isGlobalAdmin === true);
  const canPostCreated = createdVoucher?.status === 'DRAFT' && !createdVoucher.postingBlockedReason;
  const canPostTarget = canWrite && postTarget && !postTarget.postingBlockedReason
    && (freshDrafts || (canPostCreated && createdVoucher.id === postTarget.id));

  const { discard: discardJournal } = journalRead;
  const { discard: discardDrafts } = draftRead;
  const { discard: discardBalance } = balanceRead;
  useEffect(() => {
    if (!ledgerAccessDenied) return;
    contextRead.current++;
    setContextDenied(true);
    setContext(null);
    setLoading(false);
    setFiscalYearId('');
    setPeriodId('');
    discardJournal();
    discardDrafts();
    discardBalance();
    setCreated(undefined);
    setPostTarget(undefined);
    setReverseTarget(undefined);
    setEvidenceDetail(undefined);
    setAuditHealth(undefined);
  }, [discardBalance, discardDrafts, discardJournal, ledgerAccessDenied]);
  const voucherTotals = useMemo(() => voucher.lines.reduce((sum, line) => ({
    debit: sum.debit + integer(line.debitRials), credit: sum.credit + integer(line.creditRials),
  }), { debit: BigInt(0), credit: BigInt(0) }), [voucher.lines]);
  const requiredDimensionsMissing = voucher.lines.some((line) => {
    const selected = postingAccounts.find((item: any) => item.id === line.accountId);
    return selected?.dimensionRules?.some((rule: any) => rule.requirement === 'REQUIRED' && !line.dimensions[rule.dimensionTypeId]);
  });

  const run = async (operation: () => Promise<unknown>, success: string, feedback?: typeof setMessage, scope = "") => {
    const send = feedback || ((value: Message | undefined) => setCommandFeedback(value ? { ...value, scope } : undefined));
    setSaving(true); send(undefined);
    try { await operation(); send({ kind: 'success', title: success }); await loadContext(true); }
    catch (error: any) { send({ kind: 'error', title: error.response?.data?.error || 'انجام عملیات ناموفق بود.' }); }
    finally { setSaving(false); }
  };

  const submitPost = async () => {
    if (!canPostTarget) return;
    setSaving(true);
    setPostError('');
    try {
      const response = await accountingAPI.postLedgerVoucher(postTarget.id, {
        reason: postReason.trim(),
        override: postOverride ? { confirmed: true, reason: overrideReason.trim() } : undefined,
      });
      if (scope && createdVoucher?.id === postTarget.id) setCreated({ scope, voucher: response.data.data });
      draftRead.update((current) => (current || []).filter((item) => item.id !== postTarget.id));
      setPostTarget(undefined);
      setPostReason('');
      setPostOverride(false);
      setOverrideReason('');
      setCommandFeedback({ scope: 'ledger-7', kind: 'success', title: 'سند قطعی و شماره قانونی تخصیص داده شد.' });
      await refreshReports();
      await loadContext(true);
    } catch (error: any) {
      setPostError(error.response?.data?.error || 'قطعی‌سازی سند انجام نشد.');
    } finally { setSaving(false); }
  };

  const openEvidence = async (voucherId: string) => {
    const generation = contextRead.current;
    evidenceReturnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEvidenceLoading(true); setMessage(undefined);
    try {
      const response = await accountingAPI.getLedgerVoucherEvidence(voucherId, 'بازبینی شواهد قطعی سند در دفتر روزنامه');
      if (generation === contextRead.current) setEvidenceDetail(response.data.data);
    } catch (error: any) {
      setMessage({ kind: 'error', title: error.response?.data?.error || 'خواندن شواهد سند ناموفق بود.' });
    } finally { setEvidenceLoading(false); }
  };

  if (loading) return <ErpLoading />;

  if (ledgerAccessDenied) return (
    <ErpPage appearance="glass" eyebrow="حسابداری" title="دفترکل و کدینگ" backHref="/dashboard/accounting">
      <ErpInlineState kind="permission" title={deniedRead?.error || "دسترسی به گزارش دفترکل نیاز به بررسی دارد."} action={{ label: "تلاش دوباره", onClick: () => loadContext() }} />
    </ErpPage>
  );

  if (!context?.configured) return (
    <ErpPage appearance="glass" eyebrow="حسابداری" title="راه‌اندازی دفترکل" description="واحد گزارشگر، دفتر اصلی و نسخه نخست کدینگ را ثبت کنید." backHref="/dashboard/accounting">
      {message && <ErpInlineState kind={message.kind} title={message.title} />}
      {!canManage ? <ErpEmptyState title="راه‌اندازی دفترکل فقط برای مدیر حسابداری مجاز است." description="برای ادامه با مدیر حسابداری یا مدیر سامانه تماس بگیرید." /> : <>
      <ErpSection title="واحد گزارشگر و دفتر اصلی">
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          <label><span className="mb-2 block text-sm">نام فارسی شرکت</span><ErpInput value={setup.namePersian} onChange={(event) => setSetup({ ...setup, namePersian: event.target.value })} /></label>
          <label><span className="mb-2 block text-sm">شناسه ملی</span><ErpInput value={setup.nationalId} onChange={(event) => setSetup({ ...setup, nationalId: event.target.value })} /></label>
          <label><span className="mb-2 block text-sm">کد اقتصادی</span><ErpInput value={setup.economicCode} onChange={(event) => setSetup({ ...setup, economicCode: event.target.value })} /></label>
          <label><span className="mb-2 block text-sm">تاریخ شروع فعالیت</span><ErpPersianDateField valueFormat="iso-date" value={setup.activeFrom} onChange={(value) => setSetup({ ...setup, activeFrom: value })} /></label>
          <label><span className="mb-2 block text-sm">عنوان دفتر</span><ErpInput value={setup.bookName} onChange={(event) => setSetup({ ...setup, bookName: event.target.value })} /></label>
          <label><span className="mb-2 block text-sm">طول کد گروه، کل و معین</span><div className="grid grid-cols-3 gap-2"><ErpInput aria-label="طول کد گروه" value={setup.groupLength} onChange={(event) => setSetup({ ...setup, groupLength: event.target.value })} /><ErpInput aria-label="طول کد کل" value={setup.kolLength} onChange={(event) => setSetup({ ...setup, kolLength: event.target.value })} /><ErpInput aria-label="طول کد معین" value={setup.moinLength} onChange={(event) => setSetup({ ...setup, moinLength: event.target.value })} /></div></label>
        </div>
        <div className="mt-4 flex justify-end"><ErpButton label={saving ? 'در حال ثبت…' : 'ایجاد دفترکل ریالی'} disabled={saving || !setup.namePersian || !setup.activeFrom} onClick={() => run(() => accountingAPI.setupLedger({ legalEntity: { code: setup.code, namePersian: setup.namePersian, nationalId: setup.nationalId || undefined, economicCode: setup.economicCode || undefined, activeFrom: setup.activeFrom }, book: { code: setup.bookCode, namePersian: setup.bookName }, scheme: { groupLength: Number(setup.groupLength), kolLength: Number(setup.kolLength), moinLength: Number(setup.moinLength) } }), 'دفترکل ریالی ایجاد شد.', undefined, "ledger-1")} /></div>
      {commandFeedback?.scope === "ledger-1" && <ErpInlineState kind={commandFeedback.kind} title={commandFeedback.title} />}
</ErpSection>
      </>}
    </ErpPage>
  );

  return (
    <ErpPage appearance="glass" eyebrow="حسابداری" title="دفترکل و کدینگ" description={`${context.namePersian} · ارز قانونی: ریال`} backHref="/dashboard/accounting" actions={[{ label: 'به‌روزرسانی', onClick: tab === 'journal' || tab === 'balance' ? refreshReports : () => loadContext(true), tone: 'neutral' }]}>
      {message && <ErpInlineState kind={message.kind} title={message.title} />}
      {year?.code === '1404' && <ErpInlineState kind="stale" title="گزارش این سال تنها اسناد موجود در پشتیبان سپیدار را پوشش می‌دهد؛ ریزگردش ۱۴۰۴ پیش از ۲۰۲۵/۱۲/۲۲ موجود نیست." />}
      {year?.code === '1405' && <ErpInlineState kind="stale" title="بهای خروج و موجودی منفی انبار ۱۴۰۵ هنوز تطبیق نشده است؛ گردش دفترکل به‌تنهایی وضعیت انبار را تأیید نمی‌کند." />}
      <ErpSection>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          <label><span className="mb-2 block text-sm">سال مالی</span><ErpSearchableSelect aria-label="سال مالی" value={year?.id || ''} onChange={(event) => { setFiscalYearId(event.target.value); setPeriodId(''); }}>{book?.fiscalYears?.map((item: any) => <option key={item.id} value={item.id}>{item.titlePersian}</option>)}</ErpSearchableSelect></label>
          <label><span className="mb-2 block text-sm">دوره</span><ErpSearchableSelect aria-label="دوره" value={periodId} onChange={(event) => setPeriodId(event.target.value)}><option value="">تمام سال</option>{year?.periods?.map((item: any) => <option key={item.id} value={item.id}>{item.titlePersian} · {statusFa[item.status]}</option>)}</ErpSearchableSelect></label>
          <ErpCard className="p-3"><span className="text-xs text-[var(--sds-text-muted)]">وضعیت سال مالی</span><div className="mt-2"><ErpBadge tone={year?.status === 'ACTIVE' ? 'success' : 'warning'}>{statusFa[year?.status] || 'تعریف‌نشده'}</ErpBadge></div></ErpCard>
          <ErpCard className="p-3"><span className="text-xs text-[var(--sds-text-muted)]">کدینگ فعال</span><strong className="mt-2 block">نسخه {Number(scheme?.version || 0).toLocaleString('fa-IR')}</strong></ErpCard>
        </div>
      </ErpSection>
      <ErpSegmentedControl appearance="toolbar" mobileDensity="compact" value={tab} onChange={setTab} options={[
        { value: 'journal', label: 'دفتر روزنامه' }, { value: 'balance', label: 'تراز آزمایشی' },
        ...(canWrite ? [{ value: 'identities' as const, label: 'طرف‌ها و حساب‌های مالی' }] : []),
        ...(canManage ? [{ value: 'chart' as const, label: 'کدینگ حساب‌ها' }, { value: 'settings' as const, label: 'تنظیمات دفتر' }] : []),
      ]} />

      {tab === 'journal' && <>
        {canWrite && <ErpSection title="ثبت سند دستی" description="ثبت اولیه بدون اثر رسمی است؛ اثر قانونی فقط پس از قطعی‌سازی ساخته می‌شود.">
          {!year || !periodId || postingAccounts.length < 2 ? <ErpEmptyState title="برای ثبت سند، سال مالی باز و دست‌کم دو حساب معین لازم است." /> : <>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
              <label><span className="mb-2 block text-sm">شرح سند</span><ErpInput value={voucher.description} onChange={(event) => setVoucher({ ...voucher, description: event.target.value })} /></label>
              <label><span className="mb-2 block text-sm">تاریخ سند</span><ErpPersianDateField placeholder="تاریخ سند" valueFormat="iso-date" value={voucher.documentDate} onChange={(value) => setVoucher({ ...voucher, documentDate: value })} /></label>
              <label><span className="mb-2 block text-sm">تاریخ وقوع</span><ErpPersianDateField valueFormat="iso-date" value={voucher.occurredAt} onChange={(value) => setVoucher({ ...voucher, occurredAt: value })} /></label>
              <label><span className="mb-2 block text-sm">تاریخ کشف، در صورت نیاز</span><ErpPersianDateField valueFormat="iso-date" value={voucher.discoveredAt} onChange={(value) => setVoucher({ ...voucher, discoveredAt: value })} /></label>
            </div>
            <div className="mt-4 space-y-3">{voucher.lines.map((line, index) => {
              const selected = postingAccounts.find((item: any) => item.id === line.accountId);
              const rules = selected?.dimensionRules?.filter((rule: any) => rule.requirement !== 'FORBIDDEN') || [];
              const updateLine = (change: Partial<VoucherLine>) => setVoucher((current) => ({ ...current, lines: current.lines.map((item, itemIndex) => itemIndex === index ? { ...item, ...change } : item) }));
              return <ErpCard key={index} className="p-3"><div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                <label><span className="mb-2 block text-sm">حساب آرتیکل {Number(index + 1).toLocaleString('fa-IR')}</span><ErpSearchableSelect aria-label={`حساب آرتیکل ${Number(index + 1).toLocaleString('fa-IR')}`} value={line.accountId} onChange={(event) => updateLine({ accountId: event.target.value, dimensions: {}, partyId: '', financialAccountId: '' })}><option value="">انتخاب حساب</option>{postingAccounts.map((item: any) => <option key={item.id} value={item.id}>{item.code} · {item.titlePersian}</option>)}</ErpSearchableSelect></label>
                <label><span className="mb-2 block text-sm">شرح آرتیکل</span><ErpInput value={line.description} onChange={(event) => updateLine({ description: event.target.value })} /></label>
                <label><span className="mb-2 block text-sm">بدهکار ریال</span><ErpInput numberFormat="money" inputMode="numeric" value={line.debitRials} onChange={(event) => updateLine({ debitRials: numericInput(event.target.value), creditRials: numericInput(event.target.value) ? '' : line.creditRials })} /></label>
                <label><span className="mb-2 block text-sm">بستانکار ریال</span><ErpInput numberFormat="money" inputMode="numeric" value={line.creditRials} onChange={(event) => updateLine({ creditRials: numericInput(event.target.value), debitRials: numericInput(event.target.value) ? '' : line.debitRials })} /></label>
                <label><span className="mb-2 block text-sm">مبلغ خام پیش از گردکردن</span><ErpInput numberFormat="money" inputMode="decimal" value={line.rawAmountBeforeRounding} onChange={(event) => updateLine({ rawAmountBeforeRounding: event.target.value })} /></label>
                <ErpCard className="p-3"><span className="text-xs text-[var(--sds-text-muted)]">قاعده گردکردن</span><strong className="mt-2 block text-sm">ریال صحیح؛ نیم‌ریال به بالا</strong></ErpCard>
                {selected?.partyRequirement !== 'FORBIDDEN' && <label><span className="mb-2 block text-sm">طرف حساب {selected?.partyRequirement === 'REQUIRED' ? '· اجباری' : '· اختیاری'}</span><ErpSearchableSelect value={line.partyId} onChange={(event) => updateLine({ partyId: event.target.value })}><option value="">انتخاب طرف حساب</option>{context.parties?.map((item: any) => <option key={item.id} value={item.id}>{item.displayName}</option>)}</ErpSearchableSelect></label>}
                {selected?.financialAccountRequirement !== 'FORBIDDEN' && <label><span className="mb-2 block text-sm">حساب مالی {selected?.financialAccountRequirement === 'REQUIRED' ? '· اجباری' : '· اختیاری'}</span><ErpSearchableSelect value={line.financialAccountId} onChange={(event) => updateLine({ financialAccountId: event.target.value })}><option value="">انتخاب حساب مالی</option>{context.financialAccounts?.map((item: any) => <option key={item.id} value={item.id}>{item.titlePersian}</option>)}</ErpSearchableSelect></label>}
                {rules.map((rule: any) => { const type = dimensionTypes.find((item: any) => item.id === rule.dimensionTypeId); return <label key={rule.dimensionTypeId}><span className="mb-2 block text-sm">{type?.titlePersian} {rule.requirement === 'REQUIRED' ? '· اجباری' : '· اختیاری'}</span><ErpSearchableSelect value={line.dimensions[rule.dimensionTypeId] || ''} onChange={(event) => updateLine({ dimensions: { ...line.dimensions, [rule.dimensionTypeId]: event.target.value } })}><option value="">انتخاب تفصیلی</option>{type?.members?.map((member: any) => <option key={member.id} value={member.id}>{member.titlePersian}</option>)}</ErpSearchableSelect></label>; })}
                {selected?.currencyBehavior === 'MULTI_CURRENCY' && <><label><span className="mb-2 block text-sm">مبلغ اولیه</span><ErpInput numberFormat="money" value={line.originalAmount} onChange={(event) => updateLine({ originalAmount: event.target.value })} /></label><label><span className="mb-2 block text-sm">ارز اولیه</span><ErpSearchableSelect value={line.originalCurrency} onChange={(event) => updateLine({ originalCurrency: event.target.value, exchangeRate: '', exchangeRateDate: '', exchangeRateSource: '' })}><option value="IRR">ریال ایران</option><option value="USD">دلار آمریکا</option><option value="EUR">یورو</option><option value="AED">درهم امارات</option><option value="TRY">لیر ترکیه</option><option value="CNY">یوان چین</option><option value="GBP">پوند بریتانیا</option></ErpSearchableSelect></label>{line.originalCurrency !== 'IRR' && <><label><span className="mb-2 block text-sm">نرخ تبدیل به ریال</span><ErpInput numberFormat="money" value={line.exchangeRate} onChange={(event) => updateLine({ exchangeRate: event.target.value })} /></label><label><span className="mb-2 block text-sm">تاریخ نرخ</span><ErpPersianDateField valueFormat="iso-date" value={line.exchangeRateDate} onChange={(value) => updateLine({ exchangeRateDate: value })} /></label><label><span className="mb-2 block text-sm">منبع نرخ</span><ErpInput numberFormat="money" value={line.exchangeRateSource} onChange={(event) => updateLine({ exchangeRateSource: event.target.value })} /></label></>}</>}
              </div>{voucher.lines.length > 2 && <div className="mt-3 flex justify-end"><ErpButton label="حذف آرتیکل" tone="danger" variant="ghost" onClick={() => setVoucher((current) => ({ ...current, lines: current.lines.filter((_item, itemIndex) => itemIndex !== index) }))} /></div>}</ErpCard>;
            })}</div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2"><ErpBadge tone={voucherTotals.debit === voucherTotals.credit && voucherTotals.debit > BigInt(0) ? 'success' : 'warning'}>جمع بدهکار: {digits(voucherTotals.debit)} · جمع بستانکار: {digits(voucherTotals.credit)}</ErpBadge><ErpButton label="افزودن آرتیکل" variant="outline" onClick={() => setVoucher((current) => ({ ...current, lines: [...current.lines, emptyVoucherLine()] }))} /></div>
            <div className="mt-4 flex flex-wrap justify-end gap-2"><ErpButton label="ثبت پیش‌نویس" disabled={saving || !voucher.description || !voucher.documentDate || voucherTotals.debit <= BigInt(0) || voucherTotals.debit !== voucherTotals.credit || requiredDimensionsMissing || voucher.lines.some((line) => { const selected = postingAccounts.find((item: any) => item.id === line.accountId); return !line.accountId || !line.rawAmountBeforeRounding || !line.roundingRuleVersion || (selected?.partyRequirement === 'REQUIRED' && !line.partyId) || (selected?.financialAccountRequirement === 'REQUIRED' && !line.financialAccountId) || (integer(line.debitRials) === BigInt(0)) === (integer(line.creditRials) === BigInt(0)); })} onClick={async () => {
              setSaving(true); setMessage(undefined);
              try {
                const key = crypto.randomUUID();
                const header = { bookId: book.id, fiscalYearId: year.id, periodId, description: voucher.description, documentDate: voucher.documentDate, occurredAt: voucher.occurredAt || voucher.documentDate, discoveredAt: voucher.discoveredAt || null };
                const lines = await Promise.all(voucher.lines.map(async (line, index) => {
                  const dimensions = Object.entries(line.dimensions).filter(([, memberId]) => memberId).map(([typeId, memberId]) => ({ typeId, memberId })).sort((left, right) => `${left.typeId}:${left.memberId}`.localeCompare(`${right.typeId}:${right.memberId}`));
                  const evidencePayload = {
                    kind: 'MANUAL_LEDGER_LINE', voucherId: key, lineNumber: index + 1, header,
                    accountId: line.accountId, partyId: line.partyId || null, financialAccountId: line.financialAccountId || null,
                    debitRials: line.debitRials || '0', creditRials: line.creditRials || '0', description: line.description || null,
                    dimensions, originalAmount: line.originalAmount || null, originalCurrency: line.originalAmount ? line.originalCurrency : null,
                    exchangeRate: line.exchangeRate || null, exchangeRateDate: line.exchangeRateDate || null, exchangeRateSource: line.exchangeRateSource || null,
                    rawAmountBeforeRounding: line.rawAmountBeforeRounding, roundingRuleVersion: line.roundingRuleVersion,
                  };
                  return {
                    accountId: line.accountId, partyId: line.partyId || undefined, financialAccountId: line.financialAccountId || undefined,
                    debitRials: line.debitRials || '0', creditRials: line.creditRials || '0', description: line.description || undefined,
                    dimensions, originalAmount: line.originalAmount || undefined, originalCurrency: line.originalAmount ? line.originalCurrency : undefined,
                    exchangeRate: line.exchangeRate || undefined, exchangeRateDate: line.exchangeRateDate || undefined, exchangeRateSource: line.exchangeRateSource || undefined,
                    rawAmountBeforeRounding: line.rawAmountBeforeRounding, roundingRuleVersion: line.roundingRuleVersion,
                    evidence: { type: 'شاهد سند دستی', id: `${key}-${index + 1}`, version: 1, payload: evidencePayload, hash: await sha256(evidencePayload) },
                  };
                }));
                const sourcePayload = { kind: 'MANUAL_LEDGER_VOUCHER', id: key, version: 1, header, lineEvidence: lines.map((line) => ({ id: line.evidence.id, hash: line.evidence.hash })) };
                const response = await accountingAPI.createLedgerVoucher({ ...header, discoveredAt: voucher.discoveredAt || undefined, source: { type: 'سند دستی', id: key, version: 1, payload: sourcePayload, hash: await sha256(sourcePayload) }, lines }, key);
                if (scope) setCreated({ scope, voucher: response.data.data });
                draftRead.update((current) => [response.data.data, ...(current || []).filter((item) => item.id !== response.data.data.id)]);
                setMessage({ kind: 'success', title: 'پیش‌نویس متوازن ثبت شد.' });
              } catch (error: any) { setMessage({ kind: 'error', title: error.response?.data?.error || 'ثبت پیش‌نویس ناموفق بود.' }); }
              finally { setSaving(false); }
            }} />{canPostCreated && <ErpButton label="قطعی‌سازی سند" opensDialog disabled={saving} tone="success" onClick={() => { setPostError(''); setPostTarget(createdVoucher); }} />}</div>
          </>}
        </ErpSection>}
        <ErpSection title="پیش‌نمایش پیش‌نویس‌ها" description="این ارقام رسمی نیستند و در مانده‌ها و دفاتر قانونی محاسبه نمی‌شوند.">
          <LedgerReportStatus read={draftRead} />
          {drafts.length === 0 ? (draftRead.loading || draftRead.error ? null : <ErpEmptyState title="پیش‌نویس تعیین‌تکلیف‌نشده‌ای وجود ندارد." />) : <div className="grid gap-2 md:grid-cols-2">{drafts.map((item) => <ErpCard key={item.id} className="p-3"><div className="flex flex-wrap items-center justify-between gap-3"><div><strong>{item.description}</strong><span className="mt-1 block text-sm text-[var(--sds-text-muted)]">{dateFa(item.documentDate)} · {digits(item.debitTotalRials)} ریال</span></div>{item.postingBlockedReason ? <ErpBadge tone="warning">در انتظار انتقال مرجعیت</ErpBadge> : canWrite && <ErpButton label="قطعی‌سازی" opensDialog disabled={saving || !freshDrafts} tone="success" variant="outline" onClick={() => { setPostError(''); setPostTarget(item); }} />}</div>{item.postingBlockedReason && <p className="mt-2 text-sm text-[var(--sds-text-muted)]">{item.postingBlockedReason}</p>}</ErpCard>)}</div>}
        </ErpSection>
        <ErpSection title="دفتر روزنامه قطعی">
          <LedgerReportStatus read={journalRead} />
          {journal.length === 0 ? (journalRead.loading || journalRead.error ? null : <ErpEmptyState title="سند قطعی در این محدوده وجود ندارد." />) : <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b border-[var(--sds-border-default)]"><th className="p-3 text-right">شماره سند</th><th className="p-3 text-right">تاریخ</th><th className="p-3 text-right">شرح و آرتیکل‌ها</th><th className="p-3 text-right">وضعیت</th><th className="p-3 text-left">بدهکار</th><th className="p-3 text-left">بستانکار</th>{(canManage || canOverride) && <th className="p-3 text-right">عملیات</th>}</tr></thead><tbody>{journal.map((item) => <tr key={item.id} className="border-b border-[var(--sds-border-default)] align-top"><td className="p-3">{Number(item.statutoryNumber).toLocaleString('fa-IR')}</td><td className="p-3">{dateFa(item.documentDate)}</td><td className="p-3"><strong>{item.description}</strong><div className="mt-2 space-y-1 text-xs text-[var(--sds-text-muted)]">{item.lines?.map((line: any) => <div key={line.id}>{line.account?.code} · {line.account?.titlePersian} · بدهکار {digits(line.debitRials)} · بستانکار {digits(line.creditRials)}{line.description ? ` · ${line.description}` : ''}</div>)}</div></td><td className="p-3"><ErpBadge tone={item.status === 'POSTED' ? 'success' : 'warning'}>{statusFa[item.status]}</ErpBadge></td><td className="p-3 text-left">{digits(item.debitTotalRials)}</td><td className="p-3 text-left">{digits(item.creditTotalRials)}</td>{(canManage || canOverride) && <td className="p-3"><div className="flex flex-wrap gap-2">{canManage && <ErpButton label="مشاهده شواهد" opensDialog variant="outline" disabled={evidenceLoading || !freshJournal} onClick={() => void openEvidence(item.id)} />}{canOverride && item.status === 'POSTED' && <ErpButton label="برگشت سند" opensDialog tone="danger" variant="outline" disabled={!freshJournal} onClick={() => setReverseTarget(item)} />}</div></td>}</tr>)}</tbody></table></div>}
        </ErpSection>
      </>}

      {tab === 'balance' && <ErpSection title="تراز آزمایشی قطعی" description="این گزارش فقط از آرتیکل‌های قطعی ساخته می‌شود.">
        <LedgerReportStatus read={balanceRead} />
        {balance.length === 0 ? (balanceRead.loading || balanceRead.error ? null : <ErpEmptyState title="گردش قطعی برای نمایش وجود ندارد." />) : <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b border-[var(--sds-border-default)]"><th className="p-3 text-right">کد</th><th className="p-3 text-right">عنوان حساب</th><th className="p-3 text-left">گردش بدهکار</th><th className="p-3 text-left">گردش بستانکار</th><th className="p-3 text-left">مانده</th></tr></thead><tbody>{balance.map((item) => <tr key={item.accountId} className="border-b border-[var(--sds-border-default)]"><td className="p-3">{item.code}</td><td className="p-3">{item.titlePersian}</td><td className="p-3 text-left">{digits(item.debitRials)}</td><td className="p-3 text-left">{digits(item.creditRials)}</td><td className="p-3 text-left">{digits(integer(item.debitRials) - integer(item.creditRials))}</td></tr>)}</tbody><tfoot><tr className="font-bold"><td className="p-3" colSpan={2}>جمع</td><td className="p-3 text-left">{digits(totals.debit)}</td><td className="p-3 text-left">{digits(totals.credit)}</td><td className="p-3 text-left">{digits(totals.debit - totals.credit)}</td></tr></tfoot></table></div>}
      </ErpSection>}

      {tab === 'identities' && canWrite && <>
        <ErpSegmentedControl appearance="toolbar" mobileDensity="compact" value={identityTab} onChange={setIdentityTab} options={[{ value: 'financial', label: 'حساب‌های مالی' }, { value: 'party', label: 'طرف‌های حساب' }]} />
        {identityTab === 'party' && <ErpSection title="طرف‌های حساب" description="نقش تازه، هویت تاریخی طرف حساب را تغییر نمی‌دهد.">
          <AccountingIdentityList items={context.parties || []} kind="party" />
        </ErpSection>}
        {identityTab === 'financial' && <ErpSection title="حساب‌های بانکی و صندوق">
          {canManage && <ErpCard className="mb-4 p-4"><h3 className="mb-3 font-semibold">افزودن حساب مالی</h3>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4"><label><span className="mb-2 block text-sm">نوع حساب مالی</span><ErpSearchableSelect value={financialAccount.kind} onChange={(event) => setFinancialAccount({ ...financialAccount, kind: event.target.value })}><option value="BANK">بانک</option><option value="CASH">صندوق</option><option value="OTHER">سایر</option></ErpSearchableSelect></label><label><span className="mb-2 block text-sm">عنوان فارسی</span><ErpInput value={financialAccount.titlePersian} onChange={(event) => setFinancialAccount({ ...financialAccount, titlePersian: event.target.value })} /></label><label><span className="mb-2 block text-sm">بانک یا مؤسسه</span><ErpInput value={financialAccount.institutionName} onChange={(event) => setFinancialAccount({ ...financialAccount, institutionName: event.target.value })} /></label><label><span className="mb-2 block text-sm">شماره حساب</span><ErpInput value={financialAccount.accountNumber} onChange={(event) => setFinancialAccount({ ...financialAccount, accountNumber: event.target.value })} /></label><label><span className="mb-2 block text-sm">شماره شبا</span><ErpInput value={financialAccount.iban} onChange={(event) => setFinancialAccount({ ...financialAccount, iban: event.target.value })} /></label><label><span className="mb-2 block text-sm">تاریخ شروع</span><ErpPersianDateField valueFormat="iso-date" value={financialAccount.activeFrom} onChange={(value) => setFinancialAccount({ ...financialAccount, activeFrom: value })} /></label></div>
          <div className="mt-3 flex justify-end"><ErpButton label="افزودن حساب مالی" disabled={saving || !financialAccount.titlePersian.trim() || !financialAccount.activeFrom} onClick={() => run(() => accountingAPI.createLedgerFinancialAccount({ ...financialAccount, legalEntityId: context.id }), 'حساب مالی ایجاد شد.', setFinancialMessage, "ledger-2")} /></div>
          {financialMessage && <div className="mt-3"><ErpInlineState kind={financialMessage.kind} title={financialMessage.title} /></div>}
          {commandFeedback?.scope === "ledger-2" && <ErpInlineState kind={commandFeedback.kind} title={commandFeedback.title} />}
</ErpCard>}
          <AccountingIdentityList items={context.financialAccounts || []} kind="financial" />
        </ErpSection>}
      </>}

      {tab === 'chart' && <>
        <ErpSection title="افزودن حساب">
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <label><span className="mb-2 block text-sm">کد حساب</span><ErpInput value={account.code} onChange={(event) => setAccount({ ...account, code: numericInput(event.target.value) })} /></label>
            <label><span className="mb-2 block text-sm">عنوان فارسی</span><ErpInput value={account.titlePersian} onChange={(event) => setAccount({ ...account, titlePersian: event.target.value })} /></label>
            <label><span className="mb-2 block text-sm">سطح</span><ErpSearchableSelect value={account.level} onChange={(event) => setAccount({ ...account, level: event.target.value, parentId: '', currencyBehavior: event.target.value === 'MOIN' ? account.currencyBehavior : 'BASE_ONLY' })}><option value="GROUP">گروه</option><option value="KOL">کل</option><option value="MOIN">معین</option></ErpSearchableSelect></label>
            <label><span className="mb-2 block text-sm">والد مستقیم</span><ErpSearchableSelect disabled={account.level === 'GROUP'} value={account.parentId} onChange={(event) => setAccount({ ...account, parentId: event.target.value })}><option value="">انتخاب والد</option>{accounts.filter((item: any) => item.level === (account.level === 'MOIN' ? 'KOL' : 'GROUP')).map((item: any) => <option key={item.id} value={item.id}>{item.code} · {item.titlePersian}</option>)}</ErpSearchableSelect></label>
            <label><span className="mb-2 block text-sm">ماهیت</span><ErpSearchableSelect value={account.normalSide} onChange={(event) => setAccount({ ...account, normalSide: event.target.value })}>{Object.entries(normalSideFa).map(([side, label]) => <option key={side} value={side}>{label}</option>)}</ErpSearchableSelect></label>
            <label><span className="mb-2 block text-sm">نقش صورت مالی</span><ErpSearchableSelect value={account.statementRole} onChange={(event) => setAccount({ ...account, statementRole: event.target.value })}><option value="ASSET">دارایی</option><option value="LIABILITY">بدهی</option><option value="EQUITY">حقوق مالکانه</option><option value="REVENUE">درآمد</option><option value="EXPENSE">هزینه</option><option value="MEMO">انتظامی</option></ErpSearchableSelect></label>
            <label><span className="mb-2 block text-sm">حساب کاهنده مرتبط</span><ErpSearchableSelect value={account.contraAccountId} onChange={(event) => setAccount({ ...account, contraAccountId: event.target.value })}><option value="">بدون حساب کاهنده</option>{accounts.filter((item: any) => item.id !== account.parentId).map((item: any) => <option key={item.id} value={item.id}>{item.code} · {item.titlePersian}</option>)}</ErpSearchableSelect></label>
            {account.level === 'MOIN' && (
              <ErpField label="ارز حساب">
                <ErpSearchableSelect aria-label="ارز حساب" value={account.currencyBehavior} onChange={(event) => setAccount({ ...account, currencyBehavior: event.target.value })}>
                  {Object.entries(currencyBehaviorFa).map(([behavior, label]) => <option key={behavior} value={behavior}>{label}</option>)}
                </ErpSearchableSelect>
              </ErpField>
            )}
            {account.level === 'MOIN' && <label><span className="mb-2 block text-sm">قاعده طرف حساب</span><ErpSearchableSelect value={account.partyRequirement} onChange={(event) => setAccount({ ...account, partyRequirement: event.target.value })}><option value="FORBIDDEN">ممنوع</option><option value="OPTIONAL">اختیاری</option><option value="REQUIRED">اجباری</option></ErpSearchableSelect></label>}
            {account.level === 'MOIN' && <label><span className="mb-2 block text-sm">قاعده حساب مالی</span><ErpSearchableSelect value={account.financialAccountRequirement} onChange={(event) => setAccount({ ...account, financialAccountRequirement: event.target.value })}><option value="FORBIDDEN">ممنوع</option><option value="OPTIONAL">اختیاری</option><option value="REQUIRED">اجباری</option></ErpSearchableSelect></label>}
            <label><span className="mb-2 block text-sm">تاریخ اثر</span><ErpPersianDateField valueFormat="iso-date" value={account.effectiveFrom} onChange={(value) => setAccount({ ...account, effectiveFrom: value })} /></label>
          </div>
          {account.level === 'MOIN' && dimensionTypes.length > 0 && <div className="mt-4 grid gap-2 md:grid-cols-2">{dimensionTypes.map((item: any) => <label key={item.id}><span className="mb-2 block text-sm">قاعده بُعد «{item.titlePersian}»</span><ErpSearchableSelect value={account.dimensionRules[item.id] || ''} onChange={(event) => setAccount((current: any) => ({ ...current, dimensionRules: { ...current.dimensionRules, [item.id]: event.target.value } }))}><option value="">اعمال نمی‌شود</option><option value="REQUIRED">اجباری</option><option value="OPTIONAL">اختیاری</option><option value="FORBIDDEN">ممنوع</option></ErpSearchableSelect></label>)}</div>}
          <div className="mt-4 flex justify-end"><ErpButton label="افزودن حساب" disabled={saving || !account.code || !account.titlePersian || !account.effectiveFrom || (account.level !== 'GROUP' && !account.parentId)} onClick={() => run(() => accountingAPI.createLedgerAccount({ ...account, bookId: book.id, codeSchemeId: scheme.id, parentId: account.parentId || undefined, dimensionRules: Object.entries(account.dimensionRules || {}).filter(([, requirement]) => requirement).map(([dimensionTypeId, requirement]) => ({ dimensionTypeId, requirement })) }), 'حساب به نسخه کدینگ افزوده شد.', undefined, "ledger-3")} /></div>
        {commandFeedback?.scope === "ledger-3" && <ErpInlineState kind={commandFeedback.kind} title={commandFeedback.title} />}
</ErpSection>
        <ErpSection title="درخت حساب‌ها">
          {accounts.length === 0 ? <ErpEmptyState title="هنوز حسابی تعریف نشده است." /> : (
            <div className="grid gap-2 md:grid-cols-2">
              {accounts.map((item: any) => (
                <ErpCard key={item.id} className="p-3">
                  <div className="flex flex-wrap items-center justify-between gap-3 [&>*]:min-w-0 [&>*]:max-w-full [&>*]:break-words">
                    <strong>{item.code} · {item.titlePersian}</strong>
                    <ErpBadge tone={item.retiredAt ? 'warning' : 'info'}>{item.retiredAt ? 'غیرفعال' : levelFa[item.level]}</ErpBadge>
                  </div>
                  <p className="mt-1 text-sm sds-text-secondary">ماهیت {normalSideFa[item.normalSide]}</p>
                  {item.level === 'MOIN' && <p className="mt-1 text-sm sds-text-secondary">ارز حساب {currencyBehaviorFa[item.currencyBehavior]}</p>}
                </ErpCard>
              ))}
            </div>
          )}
        </ErpSection>
        <ErpSection title="ابعاد و تفصیلی‌ها">
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4"><label><span className="mb-2 block text-sm">کد بُعد</span><ErpInput value={dimension.code} onChange={(event) => setDimension({ ...dimension, code: event.target.value })} /></label><label><span className="mb-2 block text-sm">عنوان فارسی بُعد</span><ErpInput value={dimension.titlePersian} onChange={(event) => setDimension({ ...dimension, titlePersian: event.target.value })} /></label><label><span className="mb-2 block text-sm">منبع</span><ErpInput value={dimension.sourceKind} onChange={(event) => setDimension({ ...dimension, sourceKind: event.target.value })} /></label><label><span className="mb-2 block text-sm">تاریخ اثر</span><ErpPersianDateField valueFormat="iso-date" value={dimension.effectiveFrom} onChange={(value) => setDimension({ ...dimension, effectiveFrom: value })} /></label></div>
          <div className="mt-3 flex justify-end"><ErpButton label="افزودن بُعد" disabled={!dimension.code || !dimension.titlePersian || !dimension.effectiveFrom} onClick={() => run(() => accountingAPI.createLedgerDimension({ ...dimension, bookId: book.id }), 'بُعد حسابداری ایجاد شد.', undefined, "ledger-4")} /></div>
          {dimensionTypes.length > 0 && <><div className="my-4 border-t border-[var(--sds-border-default)]" /><div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4"><label><span className="mb-2 block text-sm">بُعد</span><ErpSearchableSelect value={dimensionMember.dimensionTypeId} onChange={(event) => setDimensionMember({ ...dimensionMember, dimensionTypeId: event.target.value })}><option value="">انتخاب بُعد</option>{dimensionTypes.map((item: any) => <option key={item.id} value={item.id}>{item.titlePersian}</option>)}</ErpSearchableSelect></label><label><span className="mb-2 block text-sm">شناسه منبع</span><ErpInput value={dimensionMember.sourceId} onChange={(event) => setDimensionMember({ ...dimensionMember, sourceId: event.target.value })} /></label><label><span className="mb-2 block text-sm">عنوان فارسی تفصیلی</span><ErpInput value={dimensionMember.titlePersian} onChange={(event) => setDimensionMember({ ...dimensionMember, titlePersian: event.target.value })} /></label><label><span className="mb-2 block text-sm">تاریخ اثر</span><ErpPersianDateField valueFormat="iso-date" value={dimensionMember.effectiveFrom} onChange={(value) => setDimensionMember({ ...dimensionMember, effectiveFrom: value })} /></label></div><div className="mt-3 flex justify-end"><ErpButton label="افزودن تفصیلی" disabled={!dimensionMember.dimensionTypeId || !dimensionMember.sourceId || !dimensionMember.titlePersian || !dimensionMember.effectiveFrom} onClick={() => run(() => accountingAPI.createLedgerDimensionMember(dimensionMember.dimensionTypeId, dimensionMember), 'تفصیلی به بُعد افزوده شد.', undefined, "ledger-4")} /></div></>}
        {commandFeedback?.scope === "ledger-4" && <ErpInlineState kind={commandFeedback.kind} title={commandFeedback.title} />}
</ErpSection>
      </>}

      {tab === 'settings' && <>
        <ErpSection title="قواعد ثبت مشتری"><ErpButton label="مدیریت قواعد ثبت مشتری" href="/dashboard/accounting/ledger/customer-rules" /></ErpSection>
        <ErpSection title="سلامت زنجیره حسابرسی" description="اثر انگشت همه رویدادهای موفق و ردشده، به‌ترتیب بررسی می‌شود."><div className="flex flex-wrap items-center justify-between gap-3">{auditHealth ? <ErpBadge tone={auditHealth.valid ? 'success' : 'danger'}>{auditHealth.valid ? `سالم · ${Number(auditHealth.checkedEntries).toLocaleString('fa-IR')} رویداد` : `اختلال در ردیف ${digits(auditHealth.failedSequence)}`}</ErpBadge> : <span className="text-sm text-[var(--sds-text-muted)]">هنوز بررسی نشده است.</span>}<ErpButton label="بررسی زنجیره حسابرسی" variant="outline" onClick={async () => { try { const response = await accountingAPI.verifyLedgerAuditChain(); setAuditHealth(response.data.data); } catch (error: any) { setMessage({ kind: 'error', title: error.response?.data?.error || 'بررسی زنجیره حسابرسی ناموفق بود.' }); } }} /></div></ErpSection>
        <ErpSection title="هویت دفتر"><div className="grid gap-3 md:grid-cols-2"><ErpCard className="p-4"><span className="text-xs text-[var(--sds-text-muted)]">واحد گزارشگر</span><strong className="mt-2 block">{context.namePersian}</strong><span className="mt-1 block text-sm">شناسه ملی: {context.nationalId || 'ثبت نشده'}</span></ErpCard><ErpCard className="p-4"><span className="text-xs text-[var(--sds-text-muted)]">دفتر اصلی</span><strong className="mt-2 block">{book.namePersian}</strong><span className="mt-1 block text-sm">ارز پایه: ریال</span></ErpCard></div></ErpSection>
        <ErpSection title="تعریف سال مالی سفارشی" description="دوره‌های عادی باید تمام بازه سال مالی را بدون فاصله و هم‌پوشانی پوشش دهند.">
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <label><span className="mb-2 block text-sm">کد سال مالی</span><ErpInput value={fiscal.code} onChange={(event) => setFiscal({ ...fiscal, code: event.target.value })} /></label>
            <label><span className="mb-2 block text-sm">عنوان فارسی</span><ErpInput value={fiscal.titlePersian} onChange={(event) => setFiscal({ ...fiscal, titlePersian: event.target.value })} /></label>
            <label><span className="mb-2 block text-sm">شروع سال</span><ErpPersianDateField valueFormat="iso-date" value={fiscal.startsAt} onChange={(value) => setFiscal({ ...fiscal, startsAt: value })} /></label>
            <label><span className="mb-2 block text-sm">پایان سال</span><ErpPersianDateField valueFormat="iso-date" value={fiscal.endsAt} onChange={(value) => setFiscal({ ...fiscal, endsAt: value })} /></label>
          </div>
          <div className="mt-4 space-y-3">{fiscal.periods.map((period, index) => <ErpCard key={index} className="p-3"><div className="grid gap-3 md:grid-cols-3"><label><span className="mb-2 block text-sm">عنوان دوره {Number(index + 1).toLocaleString('fa-IR')}</span><ErpInput value={period.titlePersian} onChange={(event) => setFiscal((current) => ({ ...current, periods: current.periods.map((item, itemIndex) => itemIndex === index ? { ...item, titlePersian: event.target.value } : item) }))} /></label><label><span className="mb-2 block text-sm">شروع دوره</span><ErpPersianDateField valueFormat="iso-date" value={period.startsAt} onChange={(value) => setFiscal((current) => ({ ...current, periods: current.periods.map((item, itemIndex) => itemIndex === index ? { ...item, startsAt: value } : item) }))} /></label><label><span className="mb-2 block text-sm">پایان دوره</span><ErpPersianDateField valueFormat="iso-date" value={period.endsAt} onChange={(value) => setFiscal((current) => ({ ...current, periods: current.periods.map((item, itemIndex) => itemIndex === index ? { ...item, endsAt: value } : item) }))} /></label></div>{fiscal.periods.length > 1 && <div className="mt-2 flex justify-end"><ErpButton label="حذف دوره" tone="danger" variant="ghost" onClick={() => setFiscal((current) => ({ ...current, periods: current.periods.filter((_item, itemIndex) => itemIndex !== index) }))} /></div>}</ErpCard>)}</div>
          <div className="mt-4 flex flex-wrap justify-end gap-2"><ErpButton label="ساخت قالب ۱۲ دوره و تعدیلات" variant="outline" disabled={!fiscal.startsAt || !fiscal.endsAt} onClick={() => setFiscal((current) => ({ ...current, periods: twelvePeriodTemplate(current.startsAt, current.endsAt) }))} /><ErpButton label="افزودن دوره" variant="outline" onClick={() => setFiscal((current) => ({ ...current, periods: [...current.periods, { titlePersian: `دوره ${Number(current.periods.length + 1).toLocaleString('fa-IR')}`, startsAt: '', endsAt: '', isAdjustment: false }] }))} /><ErpButton label="افزودن دوره تعدیلات" variant="outline" disabled={!fiscal.endsAt} onClick={() => setFiscal((current) => ({ ...current, periods: [...current.periods, { titlePersian: 'دوره تعدیلات پایان سال', startsAt: current.endsAt, endsAt: current.endsAt, isAdjustment: true }] }))} /><ErpButton label="ثبت سال مالی" disabled={saving || !fiscal.code || !fiscal.titlePersian || !fiscal.startsAt || !fiscal.endsAt || fiscal.periods.some((item) => !item.titlePersian || !item.startsAt || !item.endsAt)} onClick={() => run(() => accountingAPI.createLedgerFiscalYear({ bookId: book.id, code: fiscal.code, titlePersian: fiscal.titlePersian, startsAt: `${fiscal.startsAt}T00:00:00.000Z`, endsAt: `${fiscal.endsAt}T23:59:59.999Z`, periods: fiscal.periods.map((item, index) => ({ code: String(index + 1), titlePersian: item.titlePersian, sequence: index + 1, startsAt: `${item.startsAt}T00:00:00.000Z`, endsAt: `${item.endsAt}T23:59:59.999Z`, isAdjustment: item.isAdjustment })) }), 'سال مالی و دوره‌های سفارشی ثبت شدند.', undefined, "ledger-5")} /></div>
        {commandFeedback?.scope === "ledger-5" && <ErpInlineState kind={commandFeedback.kind} title={commandFeedback.title} />}
</ErpSection>
        {year && <ErpSection title="وضعیت دوره‌ها" description="بستن قطعی فقط پس از تکمیل کنترل‌های صفحه پایان دوره انجام می‌شود.">
          <label className="block"><span className="mb-2 block text-sm">دلیل تغییر وضعیت</span><ErpInput value={periodReason} onChange={(event) => setPeriodReason(event.target.value)} /></label>
          <div className="mt-4 grid gap-2 md:grid-cols-2">{year.periods.map((item: any) => <ErpCard key={item.id} className="p-3"><div className="flex flex-wrap items-center justify-between gap-3"><div><strong>{item.titlePersian}</strong><div className="mt-1"><ErpBadge tone={item.status === 'OPEN' ? 'success' : 'warning'}>{statusFa[item.status]}</ErpBadge></div></div><div className="flex flex-wrap gap-2">{item.status === 'OPEN' && <ErpButton label="بستن موقت" variant="outline" disabled={periodReason.trim().length < 8} onClick={() => run(() => accountingAPI.setLedgerPeriodStatus(item.id, { status: 'SOFT_CLOSED', reason: periodReason }), 'دوره به‌صورت موقت بسته شد.', undefined, ("ledger-6"+String(item.id)))} />}{item.status === 'SOFT_CLOSED' && <><ErpButton label="بازگشایی" variant="outline" disabled={periodReason.trim().length < 8} onClick={() => run(() => accountingAPI.setLedgerPeriodStatus(item.id, { status: 'OPEN', reason: periodReason }), 'دوره بازگشایی شد.', undefined, ("ledger-6"+String(item.id)))} /><ErpButton label="رفتن به بستن دوره" tone="danger" variant="outline" href="/dashboard/accounting/period-end" /></>}</div></div>{commandFeedback?.scope === ("ledger-6"+String(item.id)) && <ErpInlineState kind={commandFeedback.kind} title={commandFeedback.title} />}
</ErpCard>)}</div>
        </ErpSection>}
        <ErpSection title="مدیریت دسترسی حسابداری" description="اعطا، انقضا و لغو سه سطح حسابداری فقط از مرجع واحد مدیریت دسترسی‌ها انجام می‌شود."><div className="flex justify-end"><ErpButton label="رفتن به مدیریت دسترسی‌ها" variant="outline" onClick={() => { window.location.href = '/dashboard/hr/permissions'; }} /></div></ErpSection>
      </>}
      <ErpSheet appearance="form" open={canManage && Boolean(evidenceDetail)} returnFocusElement={evidenceReturnFocus.current} onClose={() => setEvidenceDetail(undefined)} title="شواهد و منشأ سند" presentation="modal" footer={<div className="flex justify-end"><ErpButton label="بستن" variant="outline" onClick={() => setEvidenceDetail(undefined)} /></div>}>
        {canManage && evidenceDetail && <AccountingLedgerEvidence evidence={evidenceDetail} />}
      </ErpSheet>
      <ErpSheet appearance="form" open={canWrite && Boolean(postTarget)} onClose={() => { if (!saving) { setPostTarget(undefined); setPostReason(''); setPostOverride(false); setOverrideReason(''); setPostError(''); } }} title="تأیید قطعی‌سازی سند" presentation="modal" pending={saving} footer={<div className="flex justify-end gap-2"><ErpButton label="انصراف" variant="ghost" disabled={saving} onClick={() => { setPostTarget(undefined); setPostError(''); }} /><ErpButton label="قطعی‌سازی" tone="success" disabled={saving || !canPostTarget || postReason.trim().length < 3 || (postOverride && overrideReason.trim().length < 8)} onClick={submitPost} /></div>}>
        {postError && <ErpInlineState kind="error" title={postError} />}
        {postTarget?.postingBlockedReason && <ErpInlineState kind="permission" title={postTarget.postingBlockedReason} />}
        <p className="text-sm text-[var(--sds-text-secondary)]">پس از قطعی‌سازی، سند قابل ویرایش یا حذف نیست و اصلاح فقط با سند برگشت انجام می‌شود.</p>
        <label className="mt-4 block"><span className="mb-2 block text-sm">دلیل قطعی‌سازی</span><ErpInput value={postReason} onChange={(event) => setPostReason(event.target.value)} /></label>
        {canOverride && <div className="mt-4"><ErpCheckbox label="ثبت استثنایی در دوره بسته موقت" checked={postOverride} onChange={(event) => setPostOverride(event.target.checked)} />{postOverride && <label className="mt-3 block"><span className="mb-2 block text-sm">دلیل استثنا و تأیید دوباره</span><ErpInput value={overrideReason} onChange={(event) => setOverrideReason(event.target.value)} /></label>}</div>}
      {commandFeedback?.scope === "ledger-7" && <ErpInlineState kind={commandFeedback.kind} title={commandFeedback.title} />}
</ErpSheet>
      <ErpSheet appearance="form" open={canOverride && Boolean(reverseTarget)} onClose={() => { if (!saving) { setReverseTarget(undefined); setReverseReason(''); setReverseDate(''); setEmergencyReverseConfirmed(false); } }} title="برگشت سند قطعی" presentation="modal" pending={saving} footer={<div className="flex justify-end gap-2"><ErpButton label="انصراف" variant="ghost" disabled={saving} onClick={() => setReverseTarget(undefined)} /><ErpButton label="ایجاد سند برگشت" tone="danger" disabled={saving || !freshJournal || reverseReason.trim().length < 8 || !reverseDate || !year?.id || !periodId || (context?.isGlobalAdmin === true && !canManage && !emergencyReverseConfirmed)} onClick={() => run(async () => { const emergency = context?.isGlobalAdmin === true && !canManage; await accountingAPI.reverseLedgerVoucher(reverseTarget.id, { reason: reverseReason.trim(), idempotencyKey: crypto.randomUUID(), targetFiscalYearId: year.id, targetPeriodId: periodId, documentDate: reverseDate, ...(emergency ? { override: { confirmed: emergencyReverseConfirmed, reason: reverseReason.trim() } } : {}) }); setReverseTarget(undefined); setReverseReason(''); setReverseDate(''); setEmergencyReverseConfirmed(false); await refreshReports(); }, 'سند برگشت مستقل و قطعی در دوره انتخاب‌شده ایجاد شد.', undefined, "ledger-8")} /></div>}>
        <p className="text-sm text-[var(--sds-text-secondary)]">سند اصلی دست‌نخورده می‌ماند و سند معکوس در سال و دوره انتخاب‌شده بالای صفحه ثبت می‌شود؛ بنابراین اصلاح دوره بسته قطعی نیز وارد یک دوره باز می‌شود.</p>
        <label className="mt-4 block"><span className="mb-2 block text-sm">دلیل برگشت</span><ErpInput value={reverseReason} onChange={(event) => setReverseReason(event.target.value)} /></label>
        <label className="mt-4 block"><span className="mb-2 block text-sm">تاریخ سند برگشت</span><ErpPersianDateField valueFormat="iso-date" value={reverseDate} onChange={(value) => setReverseDate(value)} /></label>
        {context?.isGlobalAdmin === true && !canManage && <div className="mt-4"><ErpCheckbox label="استفاده اضطراری از اختیار مدیر سامانه و ثبت کامل در سابقه حسابرسی را تأیید می‌کنم" checked={emergencyReverseConfirmed} onChange={(event) => setEmergencyReverseConfirmed(event.target.checked)} /></div>}
      {commandFeedback?.scope === "ledger-8" && <ErpInlineState kind={commandFeedback.kind} title={commandFeedback.title} />}
</ErpSheet>
    </ErpPage>
  );
}
