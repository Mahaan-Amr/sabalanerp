import type { NextFunction, Response } from 'express';
import type { Prisma, PrismaClient } from '@prisma/client';

const partnerRouteRequired = 'این حساب فروشنده همکار است؛ مشتری را از مسیر مشتریان همکار ثبت کنید.';

export class PartnerCustomerRouteRequiredError extends Error {
  readonly code = 'PARTNER_CUSTOMER_ROUTE_REQUIRED';

  constructor() {
    super(partnerRouteRequired);
  }
}

export async function assertOrdinaryCustomerCreator(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  // Partner activation locks this same User. Recheck after taking the lock.
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
  if (await tx.partnerProfile.findUnique({ where: { userId }, select: { id: true } })) {
    throw new PartnerCustomerRouteRequiredError();
  }
}

/** A stale page or omitted URL flag must never create an internal Customer
 * for a Partner identity. Partner commands own authorization and ownership. */
export function ordinaryCustomerCreationGuard(database: Pick<PrismaClient | Prisma.TransactionClient, 'partnerProfile'>) {
  return async (req: any, res: Response, next: NextFunction): Promise<void> => {
    try {
      const profile = await database.partnerProfile.findUnique({
        where: { userId: req.user.id }, select: { id: true },
      });
      if (profile) {
        res.status(409).json({ success: false, code: 'PARTNER_CUSTOMER_ROUTE_REQUIRED',
          error: partnerRouteRequired });
        return;
      }
      next();
    } catch (error) { next(error); }
  };
}
