import type { Prisma } from '@prisma/client';

export function ordinaryFollowUpScope(actorId: string, canManage: boolean): Prisma.CrmFollowUpReportWhereInput {
  return {
    OR: [
      { potentialProjectId: null, customer: { partnerOwnerProfileId: null } },
      { potentialProject: { partnerRevision: null } },
    ],
    ...(canManage ? {} : { AND: [{ OR: [
      { potentialProjectId: null, sellerId: actorId },
      { potentialProject: { responsibleSellerId: actorId, partnerRevision: null } },
    ] }] }),
  };
}
