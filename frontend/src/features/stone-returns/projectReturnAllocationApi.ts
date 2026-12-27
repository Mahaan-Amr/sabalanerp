import api from '@/lib/api';
import type { ProjectReturnProduct, ProjectReturnItem, ProjectReturnOperationalState, ProjectReturnReceipt } from './projectReturnReceiptApi';
import type { StoneReturnAllocationInput, StoneReturnCandidate } from './stoneReturnApi';

export type ProjectReturnAllocationStatus = 'EXCHANGED' | 'RECEIVED' | 'DRAFT' | 'ALLOCATION_COMPLETE' | 'DAMAGED_ONLY' | 'CORRECTION_WITH_LOGISTICS'
  | 'REWORK_REQUESTED' | 'RETURNED_TO_LOGISTICS' | 'CANCELLED';
export const projectReturnAllocationStatuses = {
  EXCHANGED: { label: 'تعویض هم‌ارزش', tone: 'success' },
  RECEIVED: { label: 'در انتظار رسیدگی', tone: 'info' },
  DRAFT: { label: 'پیش‌نویس تخصیص', tone: 'warning' },
  ALLOCATION_COMPLETE: { label: 'تخصیص کامل', tone: 'success' },
  CORRECTION_WITH_LOGISTICS: { label: 'اصلاح نزد لجستیک', tone: 'warning' },
  DAMAGED_ONLY: { label: 'فقط آسیب‌دیده', tone: 'neutral' },
  REWORK_REQUESTED: { label: 'درخواست بررسی وابستگی‌ها', tone: 'warning' },
  RETURNED_TO_LOGISTICS: { label: 'ارجاع‌شده به لجستیک', tone: 'info' },
  CANCELLED: { label: 'لغوشده', tone: 'neutral' },
} as const;

export function isProjectReturnAllocationEditable(status: ProjectReturnAllocationStatus) {
  return status === 'RECEIVED' || status === 'DRAFT' || status === 'ALLOCATION_COMPLETE';
}

export type ProjectFinancialAllocationSource = { financialRecordId: string; financialLineId: string };
type ProjectAllocationRow = (StoneReturnAllocationInput | ProjectFinancialAllocationSource & { quantity: string }) & { redeliveryQuantity?: string; redeliveryAgreement?: { reference: string; rateRials: string }; serviceIndexes?: number[] };
type FinancialCandidate = ProjectFinancialAllocationSource & {
  dispatchEvidenceId: null;
  originalInvoiceNumber: string;
  originalNetRateRials: string | null;
  remainingQuantity: string;
  lineRemainingQuantity: string;
  contractNumber: string;
  financialParty: { kind: 'CUSTOMER' | 'PARTNER'; id: string };
};
export type ProjectAllocationCandidate = (StoneReturnCandidate | FinancialCandidate) & {
  projectId: string;
  draftRemainingQuantity: string;
  contractDate?: string | null;
  contractCreatedAt?: string;
  sellerName?: string | null;
  productDetails?: ProjectReturnProduct['productDetails'];
  netAreaRate: string | null;
  serviceRates?: Array<{ name: string; unit: string; rate: string | null }>;
  mandatory?: Array<{ percent: string; increaseRials: string | null; rateRials: string | null; unit: string }>;
  replacementCapacity?: { ownQuantity: string; lineRemainingQuantity: string; dispatchRemainingQuantity: string };
};
export type ProjectReturnRateBasis = 'RECEIPT_UNIT' | 'HEALTHY_SQUARE_METER';

export type ProjectAllocationInput = {
  itemId: string; sellerConsultation?: string;
  agreedUnitRateRials: string | null;
  agreedRateBasis: ProjectReturnRateBasis;
  rows: ProjectAllocationRow[];
};

export type ProjectReturnPriorPosting = {
  finalizationId: string;
  finalizedAt: string;
  agreedUnitRateRials: string | null;
  creditRials: string;
  projectAttributionKnown: boolean;
  sourceChanged: boolean;
  receipt: { id: string; productName: string; unit: string; acceptedQuantity: string; rejectedQuantity: string };
  rows: Array<{ id: string; quantity: string; originalInvoiceNumber: string; contractNumber: string; projectName: string | null }>;
  credits: Array<{
    creditInvoiceId: string; creditNumber: string; voucherId: string; voucherNumber: number | null; availableRials: string;
    customerCreditRials: string; usedRials: string; voucherStatus: string;
    taxDocument: { id: string; serial: string; status: string };
  }>;
};

export type ProjectReturnAllocationReview = {
  exchange?: import('./projectReturnReceiptApi').ExchangeResult;
  settlementPreview?: { message?: string; groups: Array<{
    discountRials?: string; amountRials?: string; contractNumber: string; freeRials: string; designatedRials: string; offsetRials: string;
    rows: Array<{ unit: string; finalQuantity: string; reopenedQuantity: string; pendingRedeliveryQuantity: string;
      redeliveryRials: string; finalRials: string; product: string }>;
  }> };
  receipt: ProjectReturnReceipt;
  items: Array<ProjectReturnItem & {
    candidates: ProjectAllocationCandidate[];
    hasUnlinkedOriginals: boolean;
    blockedReason?: string | null;
    agreedUnitRateRials: string | null;
    agreedRateBasis: ProjectReturnRateBasis | null;
    legacyRateNeedsReview: boolean;
    draftAmountRials: string | null; sellerConsultation?: string;
    missingServiceRates?: string[];
    rows: Array<ProjectAllocationRow & { originalInvoiceNumber: string; contractNumber: string }>;
    allocationError: string | null;
    allocatedQuantity: string;
    unallocatedQuantity: string;
  }>;
  prior: ProjectReturnPriorPosting | null;
  correctionBlocks: Array<{ code: string; message: string }>;
  draft: { id?: string; number: number; createdAt: string } | null;
  allocationStatus: ProjectReturnAllocationStatus;
  postingBlock: { code: string; message: string } | null;
  canFinalize?: boolean;
  financialBlock?: string | null;
  options?: Array<{ book: { namePersian: string }; periods: Array<{ id: string; titlePersian: string }>;
    rules: Array<{ id: string; code: string; version: number }> }>;
  postings?: Array<{ id: string; draftId: string | null; kind: 'POST' | 'CORRECT' | 'CANCEL';
    discountRials?: string; createdAt: string; amountRials: string; reason: string;
    redeliveries?: Array<{ revisionLineId: string; evidenceId: string; quantity: string; unit: string; loadingNumber: string;
      invoiceNumber: string | null; released: boolean; occurredAt: string; agreement: { rateRials: string; reference: string } | null }>;
    documents: Array<{ voucherId: string; number: number | null; status: string; pending?: boolean;
      tax: null | { serial: string; reference: string; externalId: string | null; status: string } }> }>;
  canAllocate: boolean;
  operational?: ProjectReturnOperationalState | null;
};

type AllocationList = {
  items: Array<ProjectReturnReceipt & {
    allocationStatus: ProjectReturnAllocationStatus;
    invoicePdfDraftId?: string | null;
    sepidarReference?: { draftId: string; registered: boolean } | null;
  }>;
  nextCursor: string | null;
  canAllocate: boolean;
};
type Envelope<T> = { data: T };

const path = '/accounting/project-returns';
export const projectReturnAccountingHref = '/dashboard/accounting/returns';
export const projectReturnHistoryHref = `${projectReturnAccountingHref}/history`;
export const projectReturnReviewHref = (id: string) => `${projectReturnAccountingHref}/project/${encodeURIComponent(id)}`;

export function projectReturnSepidarApi(caseId: string) {
  const referencePath = (draftId: string) => `${path}/${encodeURIComponent(caseId)}/allocations/${encodeURIComponent(draftId)}/sepidar-reference`;
  return {
    getSepidarDispatchInvoices: (draftId: string, signal?: AbortSignal) => api.get(referencePath(draftId), { signal }),
    saveSepidarDispatchInvoices: (draftId: string, data: { invoices: { number: string; amountRial: string }[];
      expectedVersion: string | null; reason?: string }) => api.post(referencePath(draftId), data),
  };
}

export const projectReturnAllocationApi = {
  list: async (after?: string) =>
    (await api.get<Envelope<AllocationList>>(path, { params: { after } })).data.data,
  invoicePdf: async (caseId: string, draftId: string) =>
    (await api.post<Blob>(`${path}/${encodeURIComponent(caseId)}/allocations/${encodeURIComponent(draftId)}/invoice-pdf`,
      undefined, { responseType: 'blob' })).data,
  review: async (id: string) =>
    (await api.get<Envelope<ProjectReturnAllocationReview>>(`${path}/${encodeURIComponent(id)}`)).data.data,
  openCorrection: async (legacyReceiptId: string) =>
    (await api.post<Envelope<{ id: string }>>(`${path}/legacy/${encodeURIComponent(legacyReceiptId)}/correction`, {})).data.data,
  returnCorrection: async (id: string, input: { expectedVersionId: string; expectedDraftNumber: number }) =>
    (await api.post<Envelope<{ id: string }>>(`${path}/${encodeURIComponent(id)}/correction/return`, input)).data.data,
  returnToLogistics: async (id: string, expectedVersionId: string) =>
    (await api.post<Envelope<ProjectReturnAllocationReview>>(`${path}/${encodeURIComponent(id)}/return-to-logistics`, { expectedVersionId })).data.data,
  finalize: (id: string, input: object) => api.post(`${path}/${encodeURIComponent(id)}/finalize`, input),
  save: async (id: string, input: { previousId?: string; expectedVersionId: string; expectedDraftNumber: number; items: ProjectAllocationInput[] }) =>
    (await api.put<Envelope<ProjectReturnAllocationReview>>(`${path}/${encodeURIComponent(id)}/allocations`, input)).data.data,
};
