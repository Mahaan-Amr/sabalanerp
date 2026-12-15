import { type CrmRelationshipStage, type Prisma } from '@prisma/client';
import { z } from 'zod';

const revision = z.number().int().min(0).max(2147483646);
const preSaleStage = z.enum(['IDENTIFIED', 'POTENTIAL', 'NEGOTIATING', 'READY_TO_BUY']);

export const followUpReviewInput = z.object({
  revision,
  assessedStage: preSaleStage.optional(),
  applyToRelationship: z.boolean().default(false),
  relationshipStageVersion: revision.optional(),
}).refine(value => !value.applyToRelationship ||
  (value.assessedStage !== undefined && value.relationshipStageVersion !== undefined));

export const followUpCorrectionInput = z.object({
  revision,
  text: z.string().trim().min(1).max(4000),
});

export const ordinaryFollowUpScope = (actorId: string, canManage: boolean): Prisma.CrmFollowUpReportWhereInput => ({
  OR: [
    { potentialProjectId: null, customer: { partnerOwnerProfileId: null }, ...(canManage ? {} : { sellerId: actorId }) },
    { potentialProject: { partnerRevision: null, ...(canManage ? {} : { responsibleSellerId: actorId }) } },
  ],
});

export const followUpReviewStateSelect = { select: { revision: true, pendingAt: true } } as const;

export function visibleFollowUpReviewState(state: { revision: number; pendingAt: Date | null } | null) {
  return {
    revision: state?.revision ?? 0,
    reviewStatus: state ? state.pendingAt ? 'PENDING' : 'REVIEWED' : 'UNREVIEWED',
  } as const;
}

export async function lockFollowUpReviewContext(tx: Prisma.TransactionClient, reportId: string) {
  const candidate = await tx.crmFollowUpReport.findUnique({
    where: { id: reportId }, select: { customerId: true, potentialProjectId: true },
  });
  if (!candidate) return null;
  await tx.$queryRaw`SELECT id FROM crm_customers WHERE id = ${candidate.customerId} FOR UPDATE`;
  if (candidate.potentialProjectId) {
    await tx.$queryRaw`SELECT id FROM crm_potential_projects WHERE id = ${candidate.potentialProjectId} FOR UPDATE`;
  }
  const [locked] = await tx.$queryRaw<{ customerId: string; potentialProjectId: string | null }[]>`
    SELECT "customerId", "potentialProjectId" FROM crm_follow_up_reports WHERE id = ${reportId} FOR UPDATE`;
  return locked?.customerId === candidate.customerId && locked.potentialProjectId === candidate.potentialProjectId ? locked : null;
}

export const followUpReviewHistory = {
  corrections: { select: { id: true, revision: true, author: true, text: true, createdAt: true }, orderBy: { revision: 'asc' } },
  reviews: { select: { id: true, revision: true, reviewer: true, assessedStage: true, appliedToRelationship: true, createdAt: true },
    orderBy: { revision: 'asc' } },
} as const satisfies Prisma.CrmFollowUpReportInclude;

export const canApplyFollowUpAssessment = (customer: {
  partnerOwnerProfileId: string | null;
  relationshipStage: CrmRelationshipStage | null;
}): boolean => !customer.partnerOwnerProfileId && customer.relationshipStage !== 'ACTUAL_CUSTOMER';
