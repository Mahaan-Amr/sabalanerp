import type { Prisma } from '@prisma/client';
import { buildSalesReportContractWhere } from '../salesReportingService';
import type { CommitmentEvidenceContext } from './types';

export async function commitmentContractScope({db, access, sellerId}: CommitmentEvidenceContext): Promise<Prisma.SalesContractWhereInput> {
  const scope = buildSalesReportContractWhere(access, {sellerId});
  if (access.canManage || !access.departmentId || access.userId !== sellerId) return scope;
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
