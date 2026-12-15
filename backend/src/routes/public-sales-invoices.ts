import express, { type RequestHandler } from 'express';
import {
  decideBuyerInvoice, getBuyerInvoiceConfirmation, readBuyerInvoicePdf, readBuyerInvoicePresentation,
  resendBuyerInvoiceCode, verifyBuyerInvoiceCode,
} from '../services/salesDispatchInvoice/buyerConfirmation';
import { dispatchDeliveryReceiptsAreActive } from '../services/dispatchDeliveryReceipts';
import type { PrismaClient } from '@prisma/client';
import { prisma } from '../lib/prisma';

export function createPublicSalesInvoiceRouter(db: PrismaClient) {
  const router = express.Router();
  const invoiceRoute = '/sales-invoices/confirm/:token';
  const handle = (run: RequestHandler): RequestHandler => async (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' });
    try {
      if (await dispatchDeliveryReceiptsAreActive(db)) {
        res.status(404).json({ error: 'لینک تأیید فاکتور در دسترس نیست.' });
        return;
      }
      if (typeof req.params.token !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(req.params.token)) {
        res.status(404).json({ error: 'لینک تأیید فاکتور معتبر نیست.' });
        return;
      }
      await run(req, res, next);
    } catch (error) { next(error); }
  };
  const readTicket = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;

  router.get(invoiceRoute, handle(async (req, res) => {
    const view = await getBuyerInvoiceConfirmation(String(req.params.token), new Date(), db);
    if (!view) return res.status(404).json({ error: 'لینک تأیید فاکتور در دسترس نیست.' });
    return res.json(view);
  }));

  router.post(`${invoiceRoute}/verify`, handle(async (req, res) => {
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    const result = /^\d{6}$/.test(code) && await verifyBuyerInvoiceCode(String(req.params.token), code, new Date(), db);
    if (!result) return res.status(400).json({ error: 'کد معتبر نیست. دوباره تلاش کنید یا کد جدید بگیرید.' });
    return res.json(result);
  }));

  router.post(`${invoiceRoute}/resend`, handle(async (req, res) => {
    if (!await resendBuyerInvoiceCode(String(req.params.token), new Date(), db)) {
      return res.status(409).json({ error: 'ارسال مجدد کد انجام نشد. کمی صبر کنید و دوباره تلاش کنید.' });
    }
    return res.json({ sent: true });
  }));

  router.post(`${invoiceRoute}/pdf`, handle(async (req, res) => {
    const ticket = readTicket(req.body?.ticket);
    const pdf = ticket && await readBuyerInvoicePdf(String(req.params.token), ticket, new Date(), db);
    if (!pdf) return res.status(403).json({ error: 'برای مشاهدهٔ فاکتور کد ورود معتبر لازم است.' });
    return res.type('application/pdf').send(pdf);
  }));

  router.post(`${invoiceRoute}/details`, handle(async (req, res) => {
    const ticket = readTicket(req.body?.ticket);
    const invoice = ticket && await readBuyerInvoicePresentation(String(req.params.token), ticket, new Date(), db);
    if (!invoice) return res.status(403).json({ error: 'برای مشاهدهٔ فاکتور کد ورود معتبر لازم است.' });
    return res.json(invoice);
  }));

  router.post(`${invoiceRoute}/decision`, handle(async (req, res) => {
    const ticket = readTicket(req.body?.ticket);
    const decision = req.body?.decision;
    const discrepancy = typeof req.body?.discrepancy === 'string' ? req.body.discrepancy.trim() : '';
    if (!ticket || (decision !== 'CONFIRM' && decision !== 'DISCREPANCY') ||
      (decision === 'DISCREPANCY' && (!discrepancy || discrepancy.length > 1000))) {
      return res.status(400).json({ error: 'اطلاعات تصمیم معتبر نیست.' });
    }
    if (!await decideBuyerInvoice(String(req.params.token), ticket, decision === 'DISCREPANCY' ? discrepancy : null, new Date(), db)) {
      return res.status(409).json({ error: 'تصمیم ثبت نشد. وضعیت فاکتور یا مهلت مشاهده تغییر کرده است.' });
    }
    return res.json({ saved: true });
  }));
  return router;
}

export default createPublicSalesInvoiceRouter(prisma);
