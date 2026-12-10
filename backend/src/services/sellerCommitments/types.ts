import type { Prisma } from '@prisma/client';
import type { SalesReportAccess } from '../salesReportingService';

export type CommitmentMonth = { key: string; start: Date; end: Date };
export type CommitmentEvidenceAccess = SalesReportAccess | {
  teamDepartmentId: string | null;
  teamSellerIds: ReadonlySet<string>;
};
export type CommitmentEvidenceContext = {
  db: Prisma.TransactionClient;
  sellerId: string;
  month: CommitmentMonth;
  access: CommitmentEvidenceAccess;
};
export type CommitmentEvidence = {
  id: string;
  occurredAt: Date;
  amountToman: Prisma.Decimal;
  reference: string;
  note?: string;
  source?: {
    kind: 'contract' | 'payment' | 'treasury' | 'invoice' | 'cargo';
    contractId?: string;
    contractNumber?: string;
    caseId?: string;
    caseNumber?: string;
    loadingId?: string;
    invoiceId?: string;
    summary?: string;
  };
};
export type BatchEvidenceContext = Omit<CommitmentEvidenceContext, 'sellerId'> & {sellerIds: string[]};
export type BatchEvidenceProvider = (context: BatchEvidenceContext) => Promise<Map<string, CommitmentEvidence[]>>;
export type CommitmentEvidenceProvider = (context: CommitmentEvidenceContext) => Promise<CommitmentEvidence[]>;

export class CommitmentError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
