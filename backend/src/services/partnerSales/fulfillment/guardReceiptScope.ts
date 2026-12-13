import type { LogisticsAllocationRevision, Prisma } from '@prisma/client';
import { authorizePartnerLoading, type PartnerLoadingActor } from './loadingAuthority';

export type DepartureAllocation = Pick<LogisticsAllocationRevision, 'sourceKind' | 'partnerCaseId'>;

export async function canAccessGuardReceipt(tx: Prisma.TransactionClient, actor: PartnerLoadingActor,
  allocation: DepartureAllocation, operation: 'GUARD_READ' | 'GUARD_RECEIPT_WRITE' | 'MANAGER_GUARD_READ' | 'MANAGER_GUARD_WRITE') {
  if (allocation.sourceKind === 'SALES_CONTRACT') return allocation.partnerCaseId === null;
  if (!allocation.partnerCaseId) return false;
  const read = operation === 'MANAGER_GUARD_WRITE' ? 'MANAGER_GUARD_READ' : 'GUARD_READ';
  if ((operation === 'MANAGER_GUARD_WRITE' || operation === 'GUARD_RECEIPT_WRITE') &&
      !(await authorizePartnerLoading(tx, actor, allocation.partnerCaseId, read)).ok) return false;
  return (await authorizePartnerLoading(tx, actor, allocation.partnerCaseId, operation)).ok;
}
