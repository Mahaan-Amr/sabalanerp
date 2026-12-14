import { sellerLoadingAnalysisHandler } from './sellerLoadingAnalysis';
import express from 'express';
import { prisma } from '../lib/prisma';
import { protect, type AuthRequest } from '../middleware/auth';
import { asyncRoute } from '../middleware/asyncRoute';
import { groupLogisticsReportContracts, readLogisticsReport, type LogisticsReportFilters, type LogisticsReportView } from '../services/logisticsReport';
import { canReadLogisticsReport, logisticsReportAccessMessage } from '../services/logisticsReportAccess';
import { generateLogisticsReportPdf } from '../utils/logisticsReportPdf';

function parseFilters(query: express.Request['query']): LogisticsReportFilters | null {
  const values: Record<string, string> = {};
  for (const field of ['q', 'stone', 'stoneKey', 'mine', 'mineKey', 'product', 'contract', 'customer', 'project', 'unit', 'status', 'sort', 'direction', 'from', 'to']) {
    const value = query[field];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.length > 200) return null;
    if (value.trim()) values[field] = value.trim();
  }
  for (const [field, choices] of Object.entries({
    status: ['remaining', 'none', 'partial', 'complete', 'review', 'closed'],
    sort: ['remaining', 'shipped', 'date', 'contract'], direction: ['asc', 'desc'],
  })) {
    if (values[field] && !choices.includes(values[field])) return null;
  }
  for (const date of [values.from, values.to]) {
    if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date)) return null;
  }
  if (values.from && values.to && values.from > values.to) return null;
  return values;
}

const router = express.Router();
router.use(protect, asyncRoute(async (req: AuthRequest, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Vary', 'Cookie, Authorization');
  if (!req.user || !await canReadLogisticsReport(prisma, req.user)) {
    return res.status(403).json({ success: false, error: logisticsReportAccessMessage });
  }
  next();
}));

const respond = (pdf: boolean, detail = false) => asyncRoute(async (req, res) => {
  const filters = parseFilters(req.query);
  if (!filters) return res.status(400).json({ success: false, error: 'فیلتر یا بازه تاریخ معتبر نیست.' });
  const key = detail ? String(req.params.key) : undefined;
  if (key && !/^(?:sale|partner):[\w-]{1,128}$/.test(key)) return res.status(404).json({ success: false, error: 'قرارداد یافت نشد.' });
  const page = typeof req.query.page === 'string' ? Number(req.query.page) : 1;
  if (!Number.isSafeInteger(page) || page < 1) return res.status(400).json({ success: false, error: 'شماره صفحه معتبر نیست.' });

  const rawView = req.query.view;
  const validViews = detail ? ['items', 'history'] : ['stone', 'product', 'contracts'];
  if (!pdf && rawView !== undefined && (typeof rawView !== 'string' || !validViews.includes(rawView))) {
    return res.status(400).json({ success: false, error: 'نمای گزارش معتبر نیست.' });
  }
  const view = pdf ? undefined : rawView as LogisticsReportView | undefined;
  const report = await prisma.$transaction(tx => readLogisticsReport(tx, filters, key, view), {
    isolationLevel: 'RepeatableRead', timeout: 45_000,
  });
  if (detail && !report.rows.length) return res.status(404).json({ success: false, error: 'قرارداد یافت نشد.' });
  if (pdf) {
    const buffer = await generateLogisticsReportPdf(report, detail);
    const filename = detail ? 'logistics-contract.pdf' : 'logistics-report.pdf';
    return res.type('application/pdf').attachment(filename).type('application/pdf').send(buffer);
  }
  const pageSize = 40;
  if (view) {
    const selected = view === 'stone' ? report.byStone : view === 'product' ? report.byProduct
      : view === 'contracts' ? groupLogisticsReportContracts(report.rows, filters) : report.rows;
    const totalRows = selected.length;
    const resolvedPage = Math.min(page, Math.max(1, Math.ceil(totalRows / pageSize)));
    const data = detail ? selected : selected.slice((resolvedPage - 1) * pageSize, resolvedPage * pageSize);
    return res.json({ success: true, data: { at: report.at, records: data, contractCount: report.contractCount, page: resolvedPage, pageSize, totalRows } });
  }
  const totalRows = report.rows.length;
  const resolvedPage = Math.min(page, Math.max(1, Math.ceil(totalRows / pageSize)));
  const rows = detail ? report.rows : report.rows.slice((resolvedPage - 1) * pageSize, resolvedPage * pageSize);
  return res.json({ success: true, data: { ...report, rows, page: resolvedPage, pageSize, totalRows } });
});

router.get('/seller-loadings', sellerLoadingAnalysisHandler('logistics'));
router.get('/seller-loadings/export.pdf', sellerLoadingAnalysisHandler('logistics', true));

router.get('/access', (_req, res) => res.json({ success: true }));
router.get('/export.pdf', respond(true));
router.get('/contracts/:key/export.pdf', respond(true, true));
router.get('/contracts/:key', respond(false, true));
router.get('/', respond(false));

export default router;
