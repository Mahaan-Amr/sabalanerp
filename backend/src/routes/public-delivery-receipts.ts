import express from 'express';
import type { PrismaClient } from '@prisma/client';
import { verifyDispatchDeliveryCode } from '../services/dispatchDeliveryReceipts';

export function createDispatchDeliveryReceiptRouter(db: PrismaClient, clock = () => new Date()) {
  const router = express.Router();
  router.post('/delivery-receipts/verify', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' });
    try {
      const confirmed = await verifyDispatchDeliveryCode(db, { code: req.body?.code, ip: req.ip, now: clock() });
      res.status(confirmed ? 200 : 400).json({ confirmed });
    } catch (error) {
      console.error('Dispatch delivery code verification failed', { errorName: error instanceof Error ? error.name : 'Unknown' });
      res.status(503).json({ confirmed: false });
    }
  });
  return router;
}
