import type { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { authorizePartnerSalesCaseRead } from '../partnerSales/cases/contractDetail';
import { partnerContractWasDeleted } from '../partnerSales/cases/operationalDeletion';
import { buildSalesReportContractWhere } from '../salesReportingService';
import { CommitmentError, type CommitmentEvidenceAccess, type CommitmentEvidenceContext } from './types';

export function requireEvidenceSeller(access: CommitmentEvidenceAccess, sellerId: string) {
  const allowed = 'teamSellerIds' in access ? access.teamSellerIds.has(sellerId) : access.canManage || access.userId === sellerId;
  if (!allowed) throw new CommitmentError(403, 'به هدف‌های این فروشنده دسترسی ندارید.');
}

export function commitmentContractWhere(access: CommitmentEvidenceAccess, sellerId: string): Prisma.SalesContractWhereInput {
  requireEvidenceSeller(access, sellerId);
  if ('teamSellerIds' in access) {
    return access.teamDepartmentId === null ? {} : {departmentId: access.teamDepartmentId};
  }
  return buildSalesReportContractWhere(access, {sellerId});
}

export async function commitmentActorIsPartner(db: Prisma.TransactionClient, access: CommitmentEvidenceAccess) {
  return !('teamSellerIds' in access) &&
    Boolean(await db.partnerProfile.findUnique({where: {userId: access.userId}, select: {id: true}}));
}

export async function commitmentPartnerCaseVisible(db: Prisma.TransactionClient, access: CommitmentEvidenceAccess,
  sellerId: string, caseId: string) {
  if (!('teamSellerIds' in access)) {
    return (await authorizePartnerSalesCaseRead(db, {actorId: access.userId, caseId, correlationId: randomUUID()})).ok;
  }
  // The goal publishes only the Sabalan-side aggregate. Providers independently
  // verify seller attribution and the commercial or financial source witnesses.
  const root = await db.partnerSaleCase.findFirst({
    where: {id: caseId, customerContract: {is: {
      ...commitmentContractWhere(access, sellerId), partnerCaseId: caseId, partnerKind: 'PARTNER_CUSTOMER',
    }}},
    select: {customerContractId: true},
  });
  return Boolean(root?.customerContractId && !await partnerContractWasDeleted(db, root.customerContractId));
}

export async function commitmentContractScope({db, access, sellerId}: CommitmentEvidenceContext): Promise<Prisma.SalesContractWhereInput> {
  const scope = commitmentContractWhere(access, sellerId);
  if ('teamSellerIds' in access || access.canManage || !access.departmentId || access.userId !== sellerId) return scope;
  // A historical realization predates the seller column. Preserve the same personal credit even
  // after follow-up changes, within the department where the seller can read ordinary contracts.
  const historical = await db.$queryRaw<{id: string}[]>`
    SELECT contract.id FROM sales_reporting_events event
    JOIN sales_contracts contract ON contract.id = event."contractId"
    WHERE event."sellerId" = ${sellerId} AND event."eventType" = 'REALIZED'
      AND event."sourceKey" = 'realized:' || contract.id AND contract."realizedSellerId" IS NULL
      AND contract."partnerKind" IS NULL AND contract."partnerCaseId" IS NULL AND contract."departmentId" = ${access.departmentId}`;
  return historical.length ? {OR: [scope, {id: {in: historical.map(row => row.id)}}]} : scope;
}
