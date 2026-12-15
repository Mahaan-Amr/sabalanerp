import type { Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { asyncRoute } from '../middleware/asyncRoute';
import type { AuthRequest } from '../middleware/auth';
import type { WorkspaceRequest } from '../middleware/workspace';
import { salesReportAccessFor } from './salesReportAccess';
import { canReadLogisticsReport } from '../services/logisticsReportAccess';
import { readSellerLoadingAnalysis, type LoadingAnalysisFilters, type LoadingAnalysisScope } from '../services/sellerLoadingAnalysis';
import { securityDateKeyFromInstant } from '../utils/securityBusinessDate';
import { generateSellerLoadingAnalysisPdf } from '../utils/sellerLoadingAnalysisPdf';

const dayKey = /^\d{4}-\d{2}-\d{2}$/;
const dayMs = 86_400_000;
const dayOfPersianMonth = new Intl.DateTimeFormat('en-US-u-ca-persian', { timeZone: 'Asia/Tehran', day: 'numeric' });
const validDay = (day: string) => dayKey.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day);

function filtersFrom(query: Request['query'], now: Date): LoadingAnalysisFilters | null {
  const values: Record<string, string> = {};
  for (const key of ['from', 'to', 'seller', 'stone', 'product', 'unit', 'source', 'mode', 'state', 'sort']) {
    const value = query[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.length > 200) return null;
    values[key] = value.trim();
  }
  const today = securityDateKeyFromInstant(now);
  const from = values.from || new Date(Date.parse(today) - (Number(dayOfPersianMonth.format(now)) - 1) * dayMs).toISOString().slice(0, 10);
  const to = values.to || today;
  if (!validDay(from) || !validDay(to) || from > to) return null;
  const mode = values.mode || 'exit', state = values.state || 'valid', sort = values.sort || 'count', source = values.source || undefined;
  if ((mode !== 'exit' && mode !== 'finalized') || (state !== 'valid' && state !== 'cancelled')
    || (sort !== 'count' && sort !== 'quantity' && sort !== 'returns') || (source !== undefined && source !== 'ordinary' && source !== 'partner')) return null;
  return { from, to, mode, state, sort, source, seller: values.seller || undefined,
    stone: values.stone || undefined, product: values.product || undefined, unit: values.unit || undefined };
}

export const sellerLoadingAnalysisHandler = (workspace: 'sales' | 'logistics', pdf = false) => asyncRoute(async (req: AuthRequest, res: Response) => {
  const filters = filtersFrom(req.query, new Date());
  if (!filters) return res.status(400).json({ success: false, error: 'بازه یا فیلتر گزارش معتبر نیست.' });
  if (!req.user) return res.status(401).json({ success: false });
  // Logistics is already gated by its router. Sales viewers stay within their own
  // sales scope unless they explicitly hold company management authority.
  const scope: LoadingAnalysisScope = {};
  if (workspace === 'sales' && !await canReadLogisticsReport(prisma, req.user)) {
    const access = salesReportAccessFor(req as WorkspaceRequest);
    if (access.canManage) scope.departmentId = access.departmentId || '__no_department__';
    else {
      scope.sellerId = req.user.id;
      if (filters.seller && filters.seller !== scope.sellerId) {
        return res.status(403).json({ success: false, error: 'گزارش فروشندهٔ انتخاب‌شده در دامنهٔ دسترسی شما نیست.' });
      }
    }
  }
  res.setHeader('Cache-Control', 'private, no-store');
  const data = await prisma.$transaction(tx => readSellerLoadingAnalysis(tx, filters, scope), {
    isolationLevel: 'RepeatableRead', timeout: 45_000,
  });
  if (!pdf) return res.json({ success: true, data });
  const bytes = await generateSellerLoadingAnalysisPdf(data);
  return res.attachment('seller-loading-analysis.pdf').type('application/pdf').send(bytes);
});
