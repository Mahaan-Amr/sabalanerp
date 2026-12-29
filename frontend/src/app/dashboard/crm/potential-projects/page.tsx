'use client';
import { useCallback, useState } from 'react';
import { useLatestRead } from '@/hooks/useLatestRead';
import { useSearchParams } from 'next/navigation';
import { FaEye, FaPlus, FaProjectDiagram } from 'react-icons/fa';
import { ErpBadge, ErpEmptyState, ErpInlineState, ErpInput, ErpListPage, ErpPagination, ErpSection, type ErpColumn } from '@/components/erp';
import EnhancedDropdown from '@/components/EnhancedDropdown';
import { crmAPI } from '@/lib/api';
import { crmPersonName, crmUserName, formatToman, potentialProjectStatusTone, POTENTIAL_PROJECT_STATUSES, CRM_WORK_TYPES } from '@/lib/crmPipeline';
import PersianCalendar from '@/lib/persian-calendar';

type Project = {
  id: string;
  title: string;
  status: string;
  workType: string;
  estimatedValue?: string | number | null;
  expectedCloseDate?: string | null;
  customer: any;
  responsibleSeller: any;
  updatedAt: string;
  _count?: { followUpReports: number; nextActions: number };
};

const filterInputClass = 'mt-2 min-h-12 w-full rounded-lg border border-[var(--sds-border-default)] bg-[var(--sds-surface-subtle)] px-4 py-3 text-sm text-[var(--sds-text-primary)] outline-none transition focus:border-[var(--sds-accent)] focus:bg-[var(--sds-surface-raised)] focus:ring-2 focus:ring-[var(--sds-accent)]/15 dark:border-[var(--sds-border-strong)] dark:bg-[var(--sds-surface-raised)] dark:text-[var(--sds-text-primary)] dark:focus:border-[var(--sds-border-strong)] dark:focus:bg-[var(--sds-surface-raised)]';
const filterLabelClass = 'block text-sm font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]';

export default function PotentialProjectsPage() {
  const searchParams = useSearchParams();
  const scope = searchParams.get('scope') === 'pipeline' ? 'pipeline' : undefined;
  return <ProjectList key={scope ?? 'all'} scope={scope} />;
}

function ProjectList({ scope }: { scope?: 'pipeline' }) {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [workType, setWorkType] = useState('');
  const [page, setPage] = useState(1);
  const read = useCallback(async (signal: AbortSignal) => {
    const { data } = await crmAPI.getPotentialProjects({
      scope, page, limit: 20,
      search: search || undefined,
      status: status || undefined,
      workType: workType || undefined,
    }, signal, 30_000);
    const pagination = data?.pagination;
    if (data?.success !== true || !Array.isArray(data.data) || !data.data.every((row: Project) => row?.id && typeof row.title === 'string')
      || pagination?.page !== page || !Number.isInteger(pagination.total) || pagination.total < 0
      || !Number.isInteger(pagination.pages) || pagination.pages < 0 || !Number.isInteger(pagination.limit) || pagination.limit < 1) {
      throw new Error('Invalid project list');
    }
    return { rows: data.data as Project[], pagination };
  }, [scope, page, search, status, workType]);
  const { result, retry } = useLatestRead(read);
  const projects = result?.state === 'ready' ? result.data : undefined;
  const filtered = Boolean(search || status || workType || scope);
  const missingPage = projects && page > 1 && projects.rows.length === 0;

  const columns: ErpColumn<Project>[] = [
    {
      id: 'project',
      header: 'پروژه',
      priority: 'primary',
      cell: (row) => (
        <div>
          <p className="font-semibold">{row.title}</p>
          <p className="mt-1 text-xs text-[var(--sds-text-secondary)]">{crmPersonName(row.customer)}</p>
        </div>
      ),
    },
    { id: 'status', header: 'وضعیت', cell: (row) => <ErpBadge tone={potentialProjectStatusTone(row.status)}>{row.status}</ErpBadge> },
    { id: 'workType', header: 'نوع کار', cell: (row) => row.workType, priority: 'secondary' },
    { id: 'seller', header: 'فروشنده مسئول', cell: (row) => crmUserName(row.responsibleSeller), priority: 'secondary' },
    { id: 'value', header: 'ارزش برآوردی', cell: (row) => formatToman(row.estimatedValue), priority: 'meta' },
    { id: 'updated', header: 'آخرین تغییر', cell: (row) => PersianCalendar.formatForDisplay(row.updatedAt), priority: 'meta' },
  ];

  return (
    <ErpListPage appearance="glass" density="compact" filterLayout="compact" rowActionMode="menu"
      title={scope === 'pipeline' ? 'پروژه‌های فعال در برآورد' : 'پروژه‌های احتمالی'}
      eyebrow="ارتباط با مشتری"
      actions={[
        { label: 'پروژه جدید', href: '/dashboard/crm/potential-projects/create', icon: FaPlus, tone: 'primary', variant: 'solid' },
      ]}
      metrics={[]}
      rows={projects?.rows ?? []}
      rowKey={(row) => row.id}
      columns={columns}
      isLoading={!result}
      emptyState={result?.state === 'failed' ? (
        <ErpInlineState kind="error" title={result.message || 'دریافت پروژه‌ها انجام نشد.'}
          action={{ label: 'تلاش مجدد', onClick: retry }} />
      ) : missingPage ? (
        <ErpEmptyState icon={FaProjectDiagram} title="این صفحه دیگر نتیجه‌ای ندارد"
          action={{ label: 'بازگشت به صفحه اول', onClick: () => setPage(1) }} />
      ) : filtered ? (
        <ErpEmptyState icon={FaProjectDiagram} title="پروژه‌ای با این فیلترها پیدا نشد" />
      ) : (
        <ErpEmptyState icon={FaProjectDiagram} title="پروژه احتمالی ثبت نشده است"
          action={{ label: 'ثبت پروژه جدید', href: '/dashboard/crm/potential-projects/create', icon: FaPlus, tone: 'primary', variant: 'solid' }} />
      )}
      rowActions={(row) => [{ label: 'مشاهده', href: `/dashboard/crm/potential-projects/${row.id}`, icon: FaEye, tone: 'primary' }]}
      footer={projects && !missingPage && <ErpPagination currentPage={page} totalPages={projects.pagination.pages}
        totalItems={projects.pagination.total} itemsPerPage={projects.pagination.limit} onPageChange={setPage} itemLabel="پروژه" />}
    >

      <ErpSection className="p-4">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <label className={filterLabelClass}>
            جستجو
            <ErpInput
              className={filterInputClass}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
              }}
              placeholder="نام پروژه، مخاطب یا توضیح"
            />
          </label>
          <label className={filterLabelClass}>
            وضعیت
            <EnhancedDropdown
              className="mt-2"
              value={status}
              onChange={(value) => {
                setStatus(value);
                setPage(1);
              }}
              placeholder="همه وضعیت‌ها"
              options={[{ label: 'همه وضعیت‌ها', value: '' }, ...POTENTIAL_PROJECT_STATUSES.map((item) => ({ label: item, value: item }))]}
              searchable
            />
          </label>
          <label className={filterLabelClass}>
            نوع کار
            <EnhancedDropdown
              className="mt-2"
              value={workType}
              onChange={(value) => {
                setWorkType(value);
                setPage(1);
              }}
              placeholder="همه نوع‌ها"
              options={[{ label: 'همه نوع‌ها', value: '' }, ...CRM_WORK_TYPES.map((item) => ({ label: item, value: item }))]}
              searchable
            />
          </label>
        </div>
      </ErpSection>
      <div />
    </ErpListPage>
  );
}
