import type { Prisma } from '@prisma/client';

const orderedIds = (ids: readonly (string | null | undefined)[]) =>
  [...new Set(ids.filter((id): id is string => Boolean(id)))].sort();

// Existing Profile rows precede aggregate rows, then Users. Prospective
// activation can lock its Users alone because no Profile row exists yet.
export async function lockPartnerProfiles(tx: Prisma.TransactionClient, ids: readonly (string | null | undefined)[]) {
  for (const id of orderedIds(ids)) {
    await tx.$queryRaw`SELECT id FROM partner_profiles WHERE id = ${id} FOR UPDATE`;
  }
}

export async function lockPartnerUsers(tx: Prisma.TransactionClient, ids: readonly (string | null | undefined)[]) {
  for (const id of orderedIds(ids)) {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${id} FOR NO KEY UPDATE`;
  }
}
