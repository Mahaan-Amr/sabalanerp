'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { FaLifeRing, FaPlus, FaRedo, FaSearch } from 'react-icons/fa';
import { useAuth } from '@/contexts/AuthContext';
import { useLatestRead } from '@/hooks/useLatestRead';
import { supportTicketsAPI } from '@/lib/api';
import { featureLabelFa, workspaceLabelFa } from '@/lib/featureLabelsFa';
import {
  ErpBadge,
  ErpCard,
  ErpEmptyState,
  ErpInlineState,
  ErpInput,
  ErpSegmentedControl,
  ErpSearchableSelect,
  ErpSkeleton,
  ErpWorkspacePage,
} from '@/components/erp';

const statusLabels: Record<string, string> = {
  NEW: 'جدید', TRIAGED: 'بررسی اولیه', IN_PROGRESS: 'در حال رسیدگی', WAITING_REPORTER: 'منتظر گزارشگر',
  RESOLVED: 'حل‌شده', CLOSED: 'بسته‌شده', DUPLICATE: 'تکراری',
};
const priorityLabels: Record<string, string> = { LOW: 'کم', NORMAL: 'عادی', HIGH: 'بالا', URGENT: 'فوری' };
type Ticket = {
  id: string;
  title: string;
  referenceCode: string;
  status: string;
  createdAt: string;
  suggestedPriority: string;
  confirmedPriority?: string | null;
  reportedWorkspace?: string | null;
  reportedFeature?: string | null;
  viewerParticipationRole?: string | null;
  operationalTargetState?: string;
  restrictedIncident?: boolean;
};

type View = 'reported' | 'handling' | 'managed';

export default function SupportHistoryPage() {
  const { user, loading: authLoading } = useAuth();
  const [view, setView] = useState<View>('reported');
  const [status, setStatus] = useState('');
  const [priority, setPriority] = useState('');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const canManage = user?.role === 'ADMIN' || user?.role === 'MANAGER';
  const activeView = !canManage && view === 'managed' ? 'reported' : view;
  const term = search.trim();

  useEffect(() => {
    const timeout = window.setTimeout(() => setDebouncedSearch(term), 350);
    return () => window.clearTimeout(timeout);
  }, [term]);

  const read = useCallback(async (signal: AbortSignal) => {
    const { data } = await supportTicketsAPI.list({
      view: activeView, status: status || undefined, priority: priority || undefined, search: term || undefined,
    }, signal);
    if (data?.success !== true || !Array.isArray(data.data) || !data.data.every((row: Ticket) => row?.id && typeof row.title === 'string')) {
      throw new Error('Invalid ticket list');
    }
    return data.data as Ticket[];
  }, [activeView, status, priority, term]);
  const { result, retry } = useLatestRead(read, !authLoading && term === debouncedSearch);
  const rows = result?.state === 'ready' ? result.data : [];
  const watcherRows = activeView === 'handling' ? rows.filter((row) => row.viewerParticipationRole === 'WATCHER') : [];
  const activeRows = activeView === 'handling' ? rows.filter((row) => row.viewerParticipationRole !== 'WATCHER') : rows;

  const renderTicket = (ticket: Ticket, watching = false) => {
    const ticketPriority = ticket.confirmedPriority || ticket.suggestedPriority;
    return (
      <Link key={ticket.id} href={`/dashboard/support/tickets/${ticket.id}`} className="block rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sds-focus-ring)]">
        <ErpCard interactive className="p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate font-bold sds-text-primary">{ticket.title}</h2>
                {ticket.restrictedIncident && <ErpBadge tone="neutral">حفاظت‌شده</ErpBadge>}
                {watching && <ErpBadge tone="info">فقط دنبال‌کننده</ErpBadge>}
              </div>
              <p className="mt-1 text-xs sds-text-muted">{ticket.referenceCode} · {new Date(ticket.createdAt).toLocaleString('fa-IR')}</p>
              <p className="mt-2 text-sm sds-text-secondary">{workspaceLabelFa(ticket.reportedWorkspace)}{ticket.reportedFeature ? ` / ${featureLabelFa(ticket.reportedFeature)}` : ''}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {ticket.operationalTargetState === 'NEAR_BREACH' && <ErpBadge tone="warning">نزدیک به موعد</ErpBadge>}
              {ticket.operationalTargetState === 'OVERDUE' && <ErpBadge tone="danger">گذشته از موعد</ErpBadge>}
              <ErpBadge tone={ticketPriority === 'URGENT' ? 'danger' : ticketPriority === 'HIGH' ? 'warning' : 'neutral'}>{priorityLabels[ticketPriority] || ticketPriority}</ErpBadge>
              <ErpBadge tone={ticket.status === 'CLOSED' ? 'neutral' : ticket.status === 'RESOLVED' ? 'success' : 'info'}>{statusLabels[ticket.status] || 'وضعیت نامشخص'}</ErpBadge>
            </div>
          </div>
        </ErpCard>
      </Link>
    );
  };

  return (
    <ErpWorkspacePage title="پشتیبانی" primaryAction={{ label: 'ثبت درخواست', href: '/dashboard/support/new', icon: FaPlus, tone: 'primary', variant: 'solid' }} secondaryActions={[{ label: 'به‌روزرسانی', icon: FaRedo, onClick: retry, disabled: !result }]}>
      <ErpCard className="p-3 sm:p-4">
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_12rem_12rem]">
          <div className="relative"><FaSearch className="pointer-events-none absolute right-3 top-3.5 h-4 w-4 sds-text-muted" /><ErpInput className="pr-10" value={search} onChange={(event) => setSearch(event.target.value)} aria-label="جست‌وجوی عنوان یا شناسه" placeholder="جست‌وجوی عنوان یا شناسه" /></div>
          <ErpSearchableSelect value={status} onChange={(event) => setStatus(event.target.value)} aria-label="وضعیت"><option value="">همه وضعیت‌ها</option>{Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</ErpSearchableSelect>
          <ErpSearchableSelect value={priority} onChange={(event) => setPriority(event.target.value)} aria-label="اولویت"><option value="">همه اولویت‌ها</option>{Object.entries(priorityLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</ErpSearchableSelect>
        </div>
        <div className="mt-3">
          <ErpSegmentedControl value={activeView} onChange={(value) => setView(value as View)} options={[{ value: 'reported', label: 'درخواست‌های من' }, { value: 'handling', label: 'در حال رسیدگی' }, ...(canManage ? [{ value: 'managed', label: 'محدوده مدیریتی' }] : [])]} />
        </div>
      </ErpCard>

      {!result ? (
        <ErpSkeleton lines={3} label="در حال دریافت درخواست‌ها" />
      ) : result.state === 'failed' ? (
        <ErpInlineState kind="error" title={result.message || 'دریافت درخواست‌ها انجام نشد.'}
          action={{ label: 'تلاش دوباره', onClick: retry }} />
      ) : rows.length === 0 ? <ErpEmptyState icon={FaLifeRing} title="درخواستی در این محدوده نیست" action={{ label: 'ثبت درخواست', href: '/dashboard/support/new' }} /> : (
        <div className="space-y-5" dir="rtl">
          {activeRows.length > 0 && <section className="grid gap-3">{activeRows.map((ticket) => renderTicket(ticket))}</section>}
          {watcherRows.length > 0 && <section><h2 className="mb-3 text-sm font-black sds-text-secondary">دنبال می‌کنم</h2><div className="grid gap-3">{watcherRows.map((ticket) => renderTicket(ticket, true))}</div></section>}
        </div>
      )}
    </ErpWorkspacePage>
  );
}
