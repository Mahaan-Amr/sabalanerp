'use client';

import { useRef, useState } from 'react';
import { isAxiosError, type AxiosResponse } from 'axios';
import { FaChartLine, FaDownload, FaFileExcel, FaFilePdf } from 'react-icons/fa';
import { ErpActionGrid, ErpBadge, ErpButton, ErpInlineState, ErpLoading, ErpPage, ErpSection } from '@/components/erp';
import { useAuth } from '@/contexts/AuthContext';
import api, { salesReportsAPI } from '@/lib/api';
import { downloadBlobResponse } from '@/lib/downloadFile';

type Report = {
  id: string;
  title: string;
  description: string;
  format: 'pdf' | 'xlsx';
  generate: () => Promise<AxiosResponse<Blob>>;
};

const authenticationPdf = (view: 'activity' | 'security') =>
  api.post<Blob>(`/dashboard/admin/reports/${view}.pdf`, {}, { responseType: 'blob' });

const reports: Report[] = [
  {
    id: 'activity', title: 'گزارش فعالیت کاربران', format: 'pdf',
    description: 'ورود موفق، پایان نشست و تغییر رمز در ۳۰ روز گذشته، همراه با ۲۰۰ رخداد آخر',
    generate: () => authenticationPdf('activity'),
  },
  {
    id: 'contracts', title: 'گزارش خلاصه قراردادها', format: 'xlsx',
    description: 'وضعیت، مبلغ و مسئول فروش قراردادهای ماه جاری در محدودهٔ دسترسی شما',
    generate: () => salesReportsAPI.downloadExcel({ period: 'month' }, {
      sections: ['overview', 'contracts'], includeTables: true,
      contractColumns: ['contractNumber', 'customer', 'project', 'status', 'amount', 'responsibleSeller'],
    }),
  },
  {
    id: 'finance', title: 'گزارش مالی', format: 'pdf',
    description: 'برنامهٔ پرداخت، وصول و ماندهٔ دریافتنی قراردادهای فروش در ماه جاری',
    generate: () => salesReportsAPI.downloadPdf({ period: 'month' }, {
      title: 'گزارش مالی فروش', sections: ['finance'], includeTables: true, orientation: 'portrait',
    }),
  },
  {
    id: 'security', title: 'ممیزی امنیتی', format: 'pdf',
    description: 'آمار احراز هویت و هشدارهای ۳۰ روز گذشته، همراه با ۲۰۰ رخداد آخر',
    generate: () => authenticationPdf('security'),
  },
];

const periods: Report[] = [
  { id: 'today', title: 'گزارش روزانه', description: 'خلاصهٔ فروش امروز' },
  { id: 'week', title: 'گزارش هفتگی', description: 'خلاصهٔ فروش ۷ روز اخیر' },
  { id: 'month', title: 'گزارش ماهانه', description: 'خلاصهٔ فروش ماه جاری' },
].map(item => ({
  ...item, format: 'pdf',
  generate: () => salesReportsAPI.downloadPdf({ period: item.id }, {
    title: item.description, sections: ['overview', 'finance'], includeTables: true,
  }),
}));

type Prepared = { response: AxiosResponse<Blob>; createdAt: Date };
type Result = { file: Prepared } | { error: string };

async function prepare(report: Report): Promise<Prepared> {
  const response = await report.generate();
  const file = response.data;
  if (!(file instanceof Blob) || !file.size) throw new Error('Empty report');
  const pdf = report.format === 'pdf';
  const mime = pdf ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const signature = pdf ? '%PDF-' : 'PK\x03\x04';
  if (file.type.split(';')[0] !== mime || await file.slice(0, signature.length).text() !== signature) {
    throw new Error('Unexpected report format');
  }
  return { response, createdAt: new Date() };
}

function reportError(error: unknown) {
  const status = isAxiosError(error) ? error.response?.status : undefined;
  if (status === 401 || status === 403) return 'نشست یا دسترسی شما برای دریافت این گزارش معتبر نیست.';
  if (status === 429) return 'گزارش دیگری در حال تولید است. کمی بعد دوباره تلاش کنید.';
  if (isAxiosError(error) && !error.response) return 'ارتباط با سامانه برقرار نشد. دوباره تلاش کنید.';
  return 'فایل معتبر دریافت نشد. دوباره گزارش را تولید کنید.';
}

function Reports() {
  const [results, setResults] = useState<Record<string, Result | undefined>>({});
  const [pending, setPending] = useState<string>();
  const [shortcut, setShortcut] = useState<Report>();
  const busy = useRef(false);

  async function generate(report: Report, quick = false) {
    if (busy.current) return;
    busy.current = true;
    setPending(report.id);
    setShortcut(quick ? report : undefined);
    // A failed refresh must never leave the old file under a new date.
    setResults(previous => ({ ...previous, [report.id]: undefined }));
    try {
      const file = await prepare(report);
      setResults(previous => ({ ...previous, [report.id]: { file } }));
    } catch (error) {
      const message = reportError(error);
      setResults(previous => ({ ...previous, [report.id]: { error: message } }));
    } finally {
      busy.current = false;
      setPending(undefined);
    }
  }

  function controls(report: Report, quick = false) {
    const result = results[report.id];
    const file = result && 'file' in result ? result.file : undefined;
    const error = result && 'error' in result ? result.error : undefined;
    const generating = pending === report.id;
    return (
      <div className="min-w-0 space-y-2">
        <div aria-live="polite" className="text-sm text-[var(--sds-text-secondary)]">
          {generating && 'در حال تولید فایل…'}
          {error && <ErpInlineState kind="error" title={error} />}
          {file && (
            <span>آمادهٔ دانلود · {file.createdAt.toLocaleString('fa-IR', { timeZone: 'Asia/Tehran' })} · {file.response.data.size.toLocaleString('fa-IR')} بایت</span>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {(!quick || error) && (
            <ErpButton label={error ? 'تلاش مجدد' : 'تولید گزارش'} icon={FaChartLine} variant="outline" tone="neutral"
              disabled={Boolean(pending)} onClick={() => generate(report, quick)} />
          )}
          <ErpButton label="دانلود" icon={FaDownload} variant="solid" disabled={!file} onClick={() => {
            if (!file) return;
            try {
              downloadBlobResponse(file.response, `${report.id}.${report.format}`);
            } catch {
              setResults(previous => ({ ...previous, [report.id]: { error: 'دانلود آغاز نشد. دوباره تلاش کنید.' } }));
            }
          }} />
        </div>
      </div>
    );
  }

  return (
    <ErpPage eyebrow="مدیریت سیستم" title="گزارش‌ها"
      description="ابتدا گزارش را تولید کنید. فایل‌ها تا زمانی که در این صفحه هستید برای دانلود آماده می‌مانند. زمان‌ها به وقت تهران است.">
      <ErpSection title="فهرست گزارش‌ها">
        <div className="divide-y divide-[var(--sds-border-subtle)]">
          {reports.map(report => {
            const excel = report.format === 'xlsx';
            const Icon = excel ? FaFileExcel : FaFilePdf;
            return (
              <article key={report.id} aria-label={report.title}
                className="grid min-w-0 items-center gap-3 py-5 first:pt-0 last:pb-0 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,0.7fr)]">
                <div className="min-w-0 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-bold">{report.title}</h3>
                    <ErpBadge tone={excel ? 'success' : 'danger'}><Icon aria-hidden="true" className="me-1" />{excel ? 'Excel' : 'PDF'}</ErpBadge>
                  </div>
                  <p className="text-sm text-[var(--sds-text-secondary)]">{report.description}</p>
                </div>
                {controls(report)}
              </article>
            );
          })}
        </div>
      </ErpSection>
      <ErpSection title="تولید سریع" description="یک گزینه را انتخاب کنید تا فایل آن در پایین همین بخش آماده شود.">
        <ErpActionGrid columns={3} compact items={[...reports.slice(0, 3), ...periods].map((item, index) => ({
          title: item.title, description: index < 3 ? (item.format === 'xlsx' ? 'Excel' : 'PDF') : item.description,
          tone: 'primary', disabled: Boolean(pending), onClick: () => generate(item, true),
        }))} />
        {shortcut && (
          <div className="mt-4 min-w-0 space-y-2" role="region" aria-label="خروجی سریع">
            <h3 className="font-bold">{shortcut.title}</h3>
            {controls(shortcut, true)}
          </div>
        )}
      </ErpSection>
    </ErpPage>
  );
}

export default function AdminReportsPage() {
  const { user, loading } = useAuth();
  if (loading) return <ErpLoading />;
  if (user?.role !== 'ADMIN') return <ErpInlineState kind="permission" title="دسترسی به گزارش‌های مدیریتی ندارید." />;
  return <Reports key={user.id} />;
}
