import { prisma } from '../lib/prisma';
import { renderYekanFontFaces } from '../utils/printTemplate';

const events = {
  LOGIN_SUCCEEDED: { action: 'ورود موفق', status: 'success' },
  LOGIN_FAILED: { action: 'ورود ناموفق', status: 'failed' },
  FAILED_LOGIN_ALERT: { action: 'هشدار تکرار ورود ناموفق', status: 'warning' },
  SESSION_REVOKED: { action: 'پایان نشست', status: 'success' },
  PASSWORD_CHANGED: { action: 'تغییر رمز عبور', status: 'success' },
  ADMIN_PASSWORD_RESET: { action: 'بازنشانی رمز توسط مدیر', status: 'success' },
} as const;
type EventType = keyof typeof events;
export type AuthenticationView = 'activity' | 'security';

const activityTypes: EventType[] = ['LOGIN_SUCCEEDED', 'SESSION_REVOKED', 'PASSWORD_CHANGED'];
const securityTypes = Object.keys(events) as EventType[];

// The dashboard is a 24-hour snapshot. PDFs show 30 days of totals and a bounded detail list.
export async function readAuthenticationReport(view: AuthenticationView, output: 'screen' | 'pdf', now = new Date()) {
  const limit = output === 'screen' ? 25 : 200;
  const from = new Date(now.getTime() - (output === 'screen' ? 1 : 30) * 86_400_000);
  const where = {
    createdAt: { gte: from, lte: now },
    type: { in: view === 'activity' ? activityTypes : securityTypes },
  };
  const grouped = prisma.authenticationEvent.groupBy({ by: ['type'], where, _count: { _all: true } });
  const [counts, recent, activeUsers] = await prisma.$transaction([
    grouped,
    prisma.authenticationEvent.findMany({
      where, take: limit, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true, type: true, createdAt: true, ipAddress: view === 'security',
        user: { select: { firstName: true, lastName: true } },
      },
    }),
    prisma.user.count({
      where: {
        isActive: true, erasedAt: null,
        authSessions: { some: { revokedAt: null, idleExpiresAt: { gt: now }, absoluteExpiresAt: { gt: now } } },
      },
    }),
  ], { isolationLevel: 'RepeatableRead' });
  const count = (type: EventType) => counts.find(row => row.type === type)?._count._all ?? 0;
  return {
    from, asOf: now,
    stats: {
      successfulLogins: count('LOGIN_SUCCEEDED'), failedLogins: count('LOGIN_FAILED'),
      alerts: count('FAILED_LOGIN_ALERT'), activeUsers,
    },
    totals: (view === 'activity' ? activityTypes : securityTypes).map(type => ({ label: events[type].action, value: count(type) })),
    total: counts.reduce((sum, row) => sum + row._count._all, 0),
    logs: recent.map(row => ({
      id: row.id, timestamp: row.createdAt, ...events[row.type as EventType],
      userName: row.user ? `${row.user.firstName} ${row.user.lastName}`.trim() : 'بدون حساب مرتبط',
      ipAddress: row.ipAddress ?? null,
    })),
  };
}

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const date = (d: Date) => d.toLocaleString('fa-IR', { timeZone: 'Asia/Tehran' });
const number = (n: number) => n.toLocaleString('fa-IR');

export function authenticationReportHtml(view: AuthenticationView, report: Awaited<ReturnType<typeof readAuthenticationReport>>) {
  const security = view === 'security';
  const title = security ? 'ممیزی امنیتی' : 'فعالیت کاربران';
  const rows = report.logs.map(log => `<tr><td>${date(log.timestamp)}</td><td>${escape(log.userName)}</td>
    <td>${log.action}</td>${security ? `<td dir="ltr">${escape(log.ipAddress || '—')}</td>` : ''}</tr>`).join('');
  return `<!doctype html><html dir="rtl" lang="fa"><meta charset="utf-8"><title>${title}</title>
    <style>${renderYekanFontFaces()}
      body{font:13px/1.8 'Yekan Bakh',sans-serif;color:#142d3b}h1{color:#075d58}
      table{border-collapse:collapse;table-layout:fixed;width:100%}tr{break-inside:avoid}
      th,td{padding:7px;text-align:right;border-bottom:1px solid #d5e0e1;overflow-wrap:anywhere}
      th{background:#e8f4f2}p{color:#344d5b}
    </style><body><h1>${title}</h1>
    <p>از ${date(report.from)} تا ${date(report.asOf)} به وقت تهران</p>
    <p>${report.totals.map(item => `${item.label} · ${number(item.value)}`).join('　 | 　')}</p>
    <h2>آخرین رخدادها · ${number(report.logs.length)} از ${number(report.total)}</h2>
    ${rows ? `<table><thead><tr><th>زمان</th><th>حساب</th><th>رخداد</th>${security ? '<th>نشانی IP</th>' : ''}</tr></thead>
      <tbody>${rows}</tbody></table>` : '<p>در این بازه رخدادی ثبت نشده است.</p>'}
    </body></html>`;
}
