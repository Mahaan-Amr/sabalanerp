import type { Prisma } from '@prisma/client';

export async function smsActivation(db: Prisma.TransactionClient) {
  const cutoff = await db.smsTrackingActivation.findUnique({ where: { id: 1 } });
  return cutoff?.effectiveAt ?? null;
}

export async function isFreshSmsWork(db: Prisma.TransactionClient, createdAt: Date) {
  const cutoff = await smsActivation(db);
  return cutoff !== null && createdAt > cutoff;
}
