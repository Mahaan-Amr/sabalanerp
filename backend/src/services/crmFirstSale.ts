import type { CrmRelationshipStage, Prisma, PrismaClient, SalesContract } from '@prisma/client';

type Database = Pick<PrismaClient, 'salesContract'>;

const currentApprovalRevisions = (db: Database) => ({
  salesApprovalRevision: { equals: db.salesContract.fields.commercialRevision },
  customerAcceptanceRevision: { equals: db.salesContract.fields.commercialRevision },
});

export const isQualifyingCrmSale = (contract: Pick<SalesContract, 'partnerKind' | 'partnerCaseId' | 'isInactive'
  | 'commercialFlowVersion' | 'commercialRevision' | 'salesApprovalRevision' | 'customerAcceptanceRevision' | 'status'>) =>
  !contract.partnerKind && !contract.partnerCaseId && !contract.isInactive && (
    (contract.commercialFlowVersion === 0 && (contract.status === 'SIGNED' || contract.status === 'PRINTED')) ||
    (contract.commercialFlowVersion === 1 && contract.status === 'SIGNED'
      && contract.salesApprovalRevision === contract.commercialRevision
      && contract.customerAcceptanceRevision === contract.commercialRevision)
  );

export const qualifyingCrmSaleWhere = (db: Database) => ({
  partnerKind: null,
  partnerCaseId: null,
  isInactive: false,
  OR: [
    { commercialFlowVersion: 0, status: { in: ['SIGNED', 'PRINTED'] } },
    {
      commercialFlowVersion: 1,
      status: 'SIGNED',
      ...currentApprovalRevisions(db),
    },
  ],
}) satisfies Prisma.SalesContractWhereInput;

const previousStatus = (equals: string) => ({ path: ['cancellation', 'previousStatus'], equals });

export const crmRelationshipNeedsReviewAfterCancellationWhere = (db: Database) => ({
  relationshipStage: null,
  partnerOwnerProfileId: null,
  activeCard: { isNot: null },
  salesContracts: {
    none: qualifyingCrmSaleWhere(db),
    some: {
      partnerKind: null, partnerCaseId: null, isInactive: false,
      OR: [
        { status: 'CANCELLED', OR: [
          { signatures: { path: ['cancellation', 'crmQualifyingSale'], equals: true } },
          { commercialFlowVersion: 0, OR: [{ signatures: previousStatus('SIGNED') }, { signatures: previousStatus('PRINTED') }] },
          { commercialFlowVersion: 1, signatures: previousStatus('SIGNED'), ...currentApprovalRevisions(db) },
        ] },
        { signatures: { path: ['reactivationHistory'], array_contains: [{ cancellation: { crmQualifyingSale: true } }] } },
      ],
    },
  },
}) satisfies Prisma.CrmCustomerWhereInput;

export const crmRelationshipSelect = (db: Database) => ({
  relationshipStage: true,
  salesContracts: { where: qualifyingCrmSaleWhere(db), take: 1, select: { id: true } },
}) satisfies Prisma.CrmCustomerSelect;

export const effectiveCrmRelationshipStage = (customer: {
  relationshipStage: CrmRelationshipStage | null;
  salesContracts: readonly { id: string }[];
}): CrmRelationshipStage | null => customer.salesContracts.length ? 'ACTUAL_CUSTOMER' : customer.relationshipStage;
