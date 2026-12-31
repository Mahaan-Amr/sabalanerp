import type { Prisma, PrismaClient } from '@prisma/client';
import { readGuardLoadingInvoiceNumbers } from './partnerSales/fulfillment/guardReadScope';
import type { PartnerLoadingActor } from './partnerSales/fulfillment/loadingAuthority';

function searchTerms(value: unknown) {
  return typeof value === 'string' ? value.trim().slice(0, 100).split(/\s+/).filter(Boolean)
    .map(term => term.replace(/[\\%_]/g, '\\$&')) : [];
}

// Invoice matches must have the same scope as the numbers displayed on the cards.
async function matchingInvoices(db: PrismaClient, actor: PartnerLoadingActor | undefined, terms: string[]) {
  const loadingIds: string[] = [];
  const turnIds: string[] = [];
  const number = terms[0];
  if (!actor || terms.length !== 1 || !/^\d{1,18}$/.test(number)) return { loadingIds, turnIds };
  const candidates = await db.logisticsLoading.findMany({
    where: { OR: [
      { salesDispatchInvoices: { some: { number: BigInt(number), voidedAt: null } } },
      { sepidarInvoices: { some: { number } } },
    ] },
    select: { id: true, salesDispatchInvoices: { where: { number: BigInt(number), voidedAt: null }, select: { queueTurnId: true } } },
  });
  const visible = await readGuardLoadingInvoiceNumbers(db, actor, candidates.map(row => row.id));
  for (const row of candidates) {
    const invoices = visible.get(row.id);
    if (invoices?.salesInvoiceNumber === number || invoices?.sepidarInvoiceNumbers?.includes(number)) loadingIds.push(row.id);
    for (const { queueTurnId } of row.salesDispatchInvoices) {
      if (queueTurnId && visible.get(JSON.stringify([row.id, queueTurnId]))?.salesInvoiceNumber === number) turnIds.push(queueTurnId);
    }
  }
  return { loadingIds, turnIds };
}

export async function queueHistorySearch(db: PrismaClient, actor: PartnerLoadingActor | undefined,
  value: unknown): Promise<Prisma.GuardDriverQueueTurnWhereInput[]> {
  const terms = searchTerms(value);
  if (!terms.length) return [];
  // View-only cards show just the final two plate characters.
  if (!actor) return terms.map(term => term.length <= 2
    ? { admissionSnapshot: { path: ['plate', 'plate'], string_ends_with: term } }
    : { id: { in: [] } });
  const { loadingIds, turnIds } = await matchingInvoices(db, actor, terms);
  return terms.map(term => {
    const OR: Prisma.GuardDriverQueueTurnWhereInput[] = [
      ...[['driver', 'firstName'], ['driver', 'lastName'], ['plate', 'plate'], ['driver', 'phone']]
        .map(path => ({ admissionSnapshot: { path, string_contains: term } })),
      { externalDriver: { phone: { contains: term } } },
      { internalDriver: { personnel: { biometricEnrollments: { some: { status: 'ACTIVE', confirmationPhone: { contains: term } } } } } },
    ];
    if (turnIds.length) OR.push({ id: { in: turnIds } });
    if (loadingIds.length) {
      const allocationRevision = { loadingId: { in: loadingIds } };
      OR.push({ physicalExit: { some: { allocationRevision } } }, { manualOutageExit: { some: { status: 'REGISTERED', allocationRevision } } });
    }
    return { OR };
  });
}

export async function movementHistorySearch(db: PrismaClient, actor: PartnerLoadingActor | undefined,
  value: unknown): Promise<Prisma.SecurityVehicleMovementWhereInput[]> {
  const terms = searchTerms(value);
  const { loadingIds } = await matchingInvoices(db, actor, terms);
  return terms.map(term => {
    const match = { contains: term, mode: 'insensitive' as const };
    const OR: Prisma.SecurityVehicleMovementWhereInput[] = [
      { movementNumber: match },
      { vehiclePair: { OR: [{ firstName: match }, { lastName: match }, { vehiclePlate: match }] } },
      { vehiclePairId: null, customer: { OR: [{ firstName: match }, { lastName: match }] } },
    ];
    if (actor) OR.push({ driverSnapshot: { path: ['phone'], string_contains: term } }, { vehiclePair: { phone: match } });
    if (loadingIds.length) OR.push({ loadingId: { in: loadingIds }, direction: 'OUTBOUND',
      purpose: { in: ['SALES_EXIT', 'CUSTOMER_PERSONAL_CAR_EXIT'] }, status: { in: ['EXITED', 'EXIT_VOIDED'] } });
    return { OR };
  });
}
