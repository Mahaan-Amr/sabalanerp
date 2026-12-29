'use client';
import { useEffect, useState } from 'react';
import { isAxiosError } from 'axios';
import { FaCheckCircle, FaExclamationTriangle, FaEye, FaHistory, FaLock, FaSync } from 'react-icons/fa';
import { ErpBadge, ErpEmptyState, ErpFieldView, ErpInlineState, ErpLoading, ErpPage, ErpSection, type ErpMetric } from '@/components/erp';
import { useAuth } from '@/contexts/AuthContext';
import api from '@/lib/api';

interface SecuritySnapshot {
  stats: { successfulLogins: number; failedLogins: number; activeUsers: number; alerts: number };
  asOf: string;
  total: number;
  logs: {
    id: string;
    userName: string;
    action: string;
    ipAddress: string | null;
    timestamp: string;
    status: 'success' | 'failed' | 'warning';
  }[];
}

const statuses = {
  success: { tone: 'success', label: 'موفق' },
  failed: { tone: 'danger', label: 'ناموفق' },
  warning: { tone: 'warning', label: 'هشدار' },
} as const;
const tehranTime = (time: string) => new Date(time).toLocaleString('fa-IR', { timeZone: 'Asia/Tehran' });
const isCount = (value: number) => Number.isSafeInteger(value) && value >= 0;

function validSnapshot(data?: SecuritySnapshot): data is SecuritySnapshot {
  if (!data?.stats || !Array.isArray(data.logs) || !isCount(data.total) || !Number.isFinite(Date.parse(data.asOf))) return false;
  const { successfulLogins, failedLogins, activeUsers, alerts } = data.stats;
  return [successfulLogins, failedLogins, activeUsers, alerts].every(isCount)
    && data.logs.length === Math.min(25, data.total)
    && data.logs.every(log => log && typeof log.userName === 'string' && typeof log.action === 'string'
      && (log.ipAddress === null || typeof log.ipAddress === 'string')
      && Object.prototype.hasOwnProperty.call(statuses, log.status) && Number.isFinite(Date.parse(log.timestamp)));
}

function SecurityOverview() {
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState<SecuritySnapshot>();
  const [failed, setFailed] = useState<'error' | 'permission'>();
  const refresh = () => {
    setFailed(undefined);
    setSnapshot(undefined);
    setRevision(value => value + 1);
  };

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    api.get<{ success: boolean; data: SecuritySnapshot }>('/dashboard/admin/security', { signal, timeout: 30_000 })
      .then(({ data }) => {
        if (!data?.success || !validSnapshot(data.data)) throw new Error('Invalid security snapshot');
        if (!signal.aborted) setSnapshot(data.data);
      })
      .catch(error => {
        if (!signal.aborted) setFailed(isAxiosError(error) && error.response?.status === 403 ? 'permission' : 'error');
      });
    return () => controller.abort();
  }, [revision]);

  const metrics: ErpMetric[] = snapshot ? [
    { label: 'ورودهای موفق', value: snapshot.stats.successfulLogins.toLocaleString('fa-IR'), icon: FaEye, tone: 'primary' },
    { label: 'ورودهای ناموفق', value: snapshot.stats.failedLogins.toLocaleString('fa-IR'), icon: FaLock, tone: 'danger' },
    { label: 'کاربران با نشست فعال', value: snapshot.stats.activeUsers.toLocaleString('fa-IR'), icon: FaCheckCircle, tone: 'success' },
    { label: 'هشدارهای ورود', value: snapshot.stats.alerts.toLocaleString('fa-IR'), icon: FaExclamationTriangle, tone: 'warning' },
  ] : [];

  return (
    <ErpPage eyebrow="مدیریت سیستم" title="امنیت سیستم"
      description="ورودها و هشدارهای ۲۴ ساعت گذشته و تعداد کاربران دارای نشست معتبر در لحظهٔ دریافت"
      metrics={metrics}
      actions={snapshot ? [{ label: 'به‌روزرسانی', icon: FaSync, onClick: refresh, variant: 'outline' }] : []}>
      {failed === 'permission' ? <ErpInlineState kind="permission" title="به رخدادهای امنیتی دسترسی ندارید." />
        : failed ? <ErpInlineState kind="error" title="اطلاعات امنیتی در دسترس نیست." action={{ label: 'تلاش مجدد', onClick: refresh }} />
        : !snapshot ? <ErpLoading />
        : (
          <ErpSection title="رخدادهای امنیتی اخیر"
            description={`نمایش ${snapshot.logs.length.toLocaleString('fa-IR')} از ${snapshot.total.toLocaleString('fa-IR')} رخداد · به‌روزرسانی ${tehranTime(snapshot.asOf)} به وقت تهران`}>
            {!snapshot.logs.length ? (
              <ErpEmptyState icon={FaHistory} title="در ۲۴ ساعت گذشته رخدادی ثبت نشده است." />
            ) : (
              <div className="divide-y divide-[var(--sds-border-subtle)]">
                {snapshot.logs.map(log => (
                  <article key={log.id} className="grid min-w-0 items-center gap-3 py-4 first:pt-0 last:pb-0 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_auto]">
                    <div className="min-w-0 break-words">
                      <h3 className="font-semibold">{log.userName}</h3>
                      <p className="mt-1 text-sm text-[var(--sds-text-secondary)]">{log.action}</p>
                    </div>
                    <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                      <ErpFieldView label="آدرس IP" value={<bdi dir="ltr" className="break-all font-mono">{log.ipAddress || '—'}</bdi>} />
                      <ErpFieldView label="زمان" value={tehranTime(log.timestamp)} />
                    </div>
                    <ErpBadge tone={statuses[log.status].tone}>{statuses[log.status].label}</ErpBadge>
                  </article>
                ))}
              </div>
            )}
          </ErpSection>
        )}
      <ErpSection title="توصیه‌های امنیتی">
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          <ErpFieldView label="بررسی ورودهای ناموفق" value="ورودهای ناموفق اخیر را بررسی کنید." hint="در صورت تکرار، محدودسازی دسترسی پیشنهاد می‌شود." tone="warning" />
          <ErpFieldView label="احراز هویت دومرحله‌ای" value="برای حساب‌های مدیریتی فعال بماند." tone="success" />
          <ErpFieldView label="بازبینی سطح دسترسی" value="دسترسی کاربران را دوره‌ای بررسی کنید." tone="info" />
        </div>
      </ErpSection>
    </ErpPage>
  );
}

export default function AdminSecurityPage() {
  const { user, loading } = useAuth();
  if (loading) return <ErpLoading />;
  if (user?.role !== 'ADMIN') return <ErpInlineState kind="permission" title="به رخدادهای امنیتی دسترسی ندارید." />;
  return <SecurityOverview key={user.id} />;
}
