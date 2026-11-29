import { closeSellerDispatchDuties, synchronizeSellerDispatchDuty } from './sellerDispatchWork';
import { Prisma, type PrismaClient } from '@prisma/client';
import { getEffectiveUserAccess } from './effectiveAccessService';

const COMPANY = 'company';
type Database = PrismaClient | Prisma.TransactionClient;

export function readAccountingDispatchContinuity(db: Database) {
  return db.accountingDispatchContinuity.findUniqueOrThrow({ where: { id: COMPANY } });
}

export async function mayManageAccountingDispatchContinuity(db: Database, actorId: string) {
  const actor = await db.user.findUnique({ where: { id: actorId },
    select: { isActive: true, role: true, partnerProfile: { select: { id: true } } } });
  if (!actor?.isActive || actor.partnerProfile) return false;
  if (actor.role === 'ADMIN' || actor.role === 'MANAGER') return true;
  const access = await getEffectiveUserAccess(db, { userId: actorId, userRole: actor.role });
  return access.workspaces.some(item => item.workspace === 'accounting' && ['edit', 'admin'].includes(item.permission));
}

export class AccountingDispatchContinuityError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export async function setAccountingDispatchContinuity(db: PrismaClient, input: {
  actorId: string; enabled: boolean; expectedRevision: number;
}) {
  if (!await mayManageAccountingDispatchContinuity(db, input.actorId)) {
    throw new AccountingDispatchContinuityError('تغییر حالت نبود حسابدار مجاز نیست.', 403);
  }
  return db.$transaction(async tx => {
    // Serialize mode changes with contract writers (including new registrations and
    // renewals) before reading the switch and touching deadlines.
    await tx.$executeRaw`LOCK TABLE "sales_contracts" IN EXCLUSIVE MODE`;
    if (!await mayManageAccountingDispatchContinuity(tx, input.actorId)) {
      throw new AccountingDispatchContinuityError('تغییر حالت نبود حسابدار مجاز نیست.', 403);
    }
    const previous = await readAccountingDispatchContinuity(tx);
    if (Boolean(previous.activatedAt) === input.enabled) return previous;
    if (previous.revision !== input.expectedRevision) {
      throw new AccountingDispatchContinuityError('وضعیت تغییر کرده است. دوباره دریافت کنید.', 409);
    }
    const [{ now }] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
    const current = await tx.accountingDispatchContinuity.update({ where: { id: COMPANY }, data: {
      activatedAt: input.enabled ? now : null, revision: { increment: 1 }, updatedBy: input.actorId,
    } });
    if (input.enabled) {
      await tx.$executeRaw`
        UPDATE "sales_contracts"
        SET "commercialExpiryPausedAt" = ${now}, "commercialExpiryPausedDeadline" = "commercialExpiresAt",
            "commercialExpiresAt" = NULL, "updatedAt" = ${now}
        WHERE "commercialFlowVersion" IN (1, 2) AND "firstFinancialRecordAt" IS NULL
          AND "status" <> 'EXPIRED' AND "commercialExpiresAt" > ${now}
      `;
    } else {
      await tx.$executeRaw`
        UPDATE "sales_contracts"
        SET "commercialExpiresAt" = ${now} + ("commercialExpiryPausedDeadline" - "commercialExpiryPausedAt"),
            "commercialExpiryPausedAt" = NULL, "commercialExpiryPausedDeadline" = NULL, "updatedAt" = ${now}
        WHERE "commercialExpiryPausedAt" IS NOT NULL
      `;
    }
    if (input.enabled) {
      const openLoadings = await tx.logisticsLoading.findMany({ where: { status: 'FINALIZED',
        canonicalAllocationRevisions: { some: { candidate: { status: { in: ['PENDING', 'ACCEPTED'] },
          OR: [{ waybills: { none: { status: { in: ['ISSUED', 'EXIT_RECORDED'] } } } },
            { waybills: { some: { status: 'ISSUED', exitAuthorizations: { none: { status: 'ACTIVE', validUntil: { gt: now } } } } } }] } } } },
        select: { id: true }, orderBy: { id: 'asc' } });
      for (const loading of openLoadings) await synchronizeSellerDispatchDuty(tx, loading.id, input.actorId, current.revision);
    } else {
      await closeSellerDispatchDuties(tx, input.actorId, 'CANCELLED');
    }
    await tx.accountingAuditLog.create({ data: {
      action: input.enabled ? 'ACCOUNTING_DISPATCH_CONTINUITY_ENABLED' : 'ACCOUNTING_DISPATCH_CONTINUITY_DISABLED',
      actorId: input.actorId, entityType: 'AccountingDispatchContinuity', entityId: COMPANY,
      beforeState: { enabled: Boolean(previous.activatedAt), revision: previous.revision },
      afterState: { enabled: input.enabled, revision: current.revision, at: now.toISOString() },
    } });
    return current;
  }, { timeout: 15_000 });
}
