import { requiresTripRecognition } from './salesDispatchInvoice/recognitionOwner';
import { usesCentimetrePolicy } from './contractMetres';
import { observeInteractiveWrite } from '../middleware/writeRequestObserver';
import { reconcilePartnerFinancialRealization } from './partnerSales/accounting/commercialRealization';
import { readPartnerInvoiceSource } from './partnerSales/accounting/invoiceSource';
import { lockPartnerFinancialVoidSource } from './partnerSales/accounting/financialVoidSource';
import { assertPartnerFinancialFinality } from './partnerSales/cases/commercialLifecycle';
import { prisma } from '../lib/prisma';
import { listPartnerPreparationDocumentsInScope, readPartnerPreparationOverlaysInScope } from './partnerSales/accounting/preFinancialDocument';
import { accountingContractSearch } from './accountingContractSearch';
import { recordFinancialCreditTransition } from './contractDispatchCredit';
import { isNewOrdinaryCommercialFlow, ordinaryFinancialActionsAllowed, OrdinaryAccountingCommercialError,
  assertOrdinaryAccountingCommercialGate } from './ordinaryAccountingCommercialGate';
import { reconcileOrdinaryFinancialRealization } from './salesAttributionService';
import { readOrdinaryFinancialRegistration } from './ordinaryContractReactivation';
import { accountingContractListSelect, accountingFinancialSummarySelect, attachAccountingListDates,
  accountingFinancialRegisterSelect, accountingAuditRegisterSelect, attachPartnerRegisterSnapshots,
  accountingMarkedFinancialSources, aggregateActiveOrdinaryContracts } from './accountingListProjection';
import { readReviewablePage } from './accountingReviewableProjection';
import { attachAccountingTrendAuditState } from './accountingReadProjection';
import { resolveAccountingWorkAttention } from './accountingWorkAttention';
import { accountingProjectedRialCurrency } from './accountingProjectedRialCurrency';
import { normalizePersianSearchTokens } from './crmCustomerSearch';
import { countAccountingReadRows, measureAccountingReadPhase, startAccountingReadPhase } from './accountingReadTiming';
import { createHash, randomUUID } from 'node:crypto';
import { canonicalHash, InstantSchema, partnerTrackingCode } from '@sabalanerp/partner-sales-contracts';
import { buildAccountingContractSourceSnapshot } from './contractSnapshotBoundary';
import { publishCustomerPaymentOperationalEvidence } from './accountingOperationalEvidence';
import {
  AccountingFlagCategory,
  AccountingFlagSeverity,
  AccountingFlagStatus,
  AccountingFinancialVoidCase,
  AccountingPaymentMethod,
  AccountingRecordStatus,
  AccountingSourceKind,
  AccountingVoidCaseStatus,
  AccountingVoidReasonKind,
  CheckAccountingStatus,
  ContractStatus,
  CorrectionRequestCategory,
  CorrectionRequestPriority,
  CorrectionRequestStatus,
  FinancialRecordKind,
  PaymentAccountingStatus,
  Prisma,
  PrismaClient,
  ReceivableStatus,
  TaxReadinessStatus,
  TaxSubmissionStatus
} from '@prisma/client';
import { classifyInvoiceStatus, isOpenInvoiceCandidate, isValidFinanciallyApprovedInvoice } from './accountingStatus';
import { lockFinancialApprovalRecord, publishCurrentApprovedPricingReadinessWithinTransaction,
  sealApprovedPricingAtFinancialApproval, FinancialEvidenceConflictError,
  ApprovedPricingEvidenceError, preflightApprovedPricingAtFinancialApproval, approvedPricingInvoiceObligation } from './approvedPricing';
import {
  assertGeneralFlagTransitionAllowed,
  FINANCIAL_EVIDENCE_REVIEW_PREFIX,
  ensureFinancialEvidenceSupportReferral,
  financialEvidenceReviewActionUrl,
  isFinancialEvidenceReviewCase,
  presentFinancialEvidenceReviewCase,
} from './financialEvidenceReviewCase';
import { captureContractQuantityVersionAtFinancialApproval } from './shipmentQuantityProjectionStore';
import { parseCanonicalProductGraph, projectCanonicalProductGraph } from '@sabalanerp/contract-product-graph';
import {
  canonicalOptimizerDerivedLengthWitness,
  optimizerQuantityPolicyProvenanceFromAudit,
  reconcileOptimizerDerivedLongitudinalQuantity,
} from './optimizerDerivedQuantityEvidence';
import {
  buildAccountingFinancialTrend,
  buildOutstandingContractSnapshots,
  FINANCIAL_TREND_RANGES,
  type FinancialTrendRange,
  resolveFinancialTrendPeriods,
} from './accountingFinancialTrend';
import {
  ACTIVE_CORRECTION_STATUSES,
  ACCOUNTING_RECORD_STATUSES,
  accountingActivityPopulationWhere,
  authorizedAuditPopulationOrderBy,
  authorizedAuditPopulationWhere,
  correctionRequestPopulationWhere,
  invoiceCandidatePopulationWhere,
  matchesPaymentPopulation,
  matchesReceivablePopulation,
  orderReviewableContracts,
  paymentPopulationWhere,
  receivablePopulationWhere,
  resolveAccountingActivityPopulation,
  resolveAccountingDeadlines,
  resolveActiveAccountantIds,
  resolveCollectionFocus,
  resolveCorrectionRequestPopulation,
  resolveInvoiceCandidatePopulation,
  resolvePaymentPopulation,
  resolveReceivablePopulation,
  resolveReceivedCollectionMovements,
  resolveOutstandingReceivableProjection,
  resolveTaxRecordPopulation,
  reviewableContractAttentionScore,
  taxRecordPopulationWhere,
  tehranGregorianMonth,
} from './accountingPopulations';
import { createFinancialApprovalTransactionRunner } from './financialApprovalTransaction';
import {
  approvePartnerFinancialSourceWithinTransaction,
  authorizePartnerFinancialApproval,
  type PartnerFinancialApprovalAuthorization,
  PARTNER_INTERNAL_ACCOUNTING_SOURCE,
} from './partnerSales/accounting/financialApproval';
import { executePartnerCollectionAction } from './partnerSales/accounting/paymentCommands';
import { readAccountingSnapshotTime, withAccountingReadScope, type AccountingReadActor, type AccountingReadScope } from './partnerSales/accounting/readScope';
import { createAuditedPartnerAuthorization } from './partnerSales/authorization/audited';
import { readPartnerSnapshot } from './partnerSales/authorization/readSnapshot';
import { batchAccountingCaseAuthority } from './partnerSales/accounting/batchCaseAuthority';
import { appendAuthorizationDecisions, type AuthorizationDecisionAudit } from './effectiveAuthorization/audit';
import { currentPartnerInvoices } from './partnerSales/accounting/currentInvoice';
import { partnerAccountingContractRow } from './accountingUnifiedContracts';
import { readAccountingDashboardSnapshot } from './accountingDashboardSnapshot';
import { readPartnerOutstandingHistory, readPartnerAccountingTrend, accountingCurrencyTotals } from './partnerSales/accounting/history';
import { partnerTaxTransitions } from './partnerSales/accounting/taxPolicy';
import { hasConflictingPartnerAccountingEvidence, hasPartnerAccountingEvidence } from './partnerSales/accounting/provenance';
import { PartnerAccountingCommandError } from './partnerSales/accounting/errors';
import { runPartnerAwareTaxMutation } from './partnerSales/accounting/taxCommands';
import {
  accountingVoidAuditOccurredAt,
  buildAccountingVoidWorkflow,
  tehranAccountingDayKey,
  validateAccountingVoidCaseStart,
  validateRetainedRecordForCompletion,
} from './accountingVoidWorkflow';


const ELIGIBLE_CONTRACT_STATUSES: ContractStatus[] = [
  ContractStatus.APPROVED,
  ContractStatus.SIGNED,
  ContractStatus.PRINTED
];

const DEFAULT_PAGE_SIZE = 50;
const DEFAULT_CURRENCY = 'ریال';

const activeCorrectionStatuses = () => [
  ...ACTIVE_CORRECTION_STATUSES
] as CorrectionRequestStatus[];

type Actor = {
  userId: string;
  role: string;
  effectiveAuthority?: { actorRole: string; workspace?: string; workspacePermission?: string; feature: string; featurePermission?: string };
};

export type AccountingActionNotificationHook = (
  tx: Prisma.TransactionClient,
  context: {
    kind: string;
    contractId: string;
    contractNumber: string;
    recipientIds: string[];
    recordIdentity: string;
  },
) => Promise<void>;

const publishAccountingActionWithinTransaction = async (
  hook: AccountingActionNotificationHook | undefined,
  tx: Prisma.TransactionClient,
  kind: string,
  contract: any,
  recordIdentity: string,
) => {
  if (!hook) return;
  await hook(tx, {
    kind,
    contractId: contract.id,
    contractNumber: contract.contractNumber,
    recipientIds: [...new Set([contract.createdBy, contract.responsibleSellerId].filter(Boolean))] as string[],
    recordIdentity,
  });
};

type ListContractsQuery = {
  view?: string;
  lifecycleView?: 'active' | 'inactive' | 'pending';
  search?: string;
  status?: string;
  sourceStatus?: string;
  sourceKind?: 'ALL' | 'SALES_CONTRACT' | 'PARTNER_INTERNAL_RECORD';
  taxStatus?: string;
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  pageSize?: number;
  sort?: string;
};

type AccountingActionRequest = {
  kind: string;
  idempotencyKey?: string;
  correlationId?: string;
  contractId?: string;
  recordId?: string;
  invoiceId?: string;
  receivableId?: string;
  paymentEventId?: string;
  periodId?: string;
  note?: string;
  mode?: 'FROM_CONTRACT_TOTAL' | 'FROM_SELECTED_ITEMS' | 'FROM_DELIVERED_ITEMS' | 'MANUAL';
  selectedContractItemIds?: string[];
  issueDate?: string;
  dueDate?: string;
  amount?: string | number;
  receivedAt?: string;
  occurredAt?: string;
  method?: keyof typeof AccountingPaymentMethod;
  status?: string;
  readiness?: keyof typeof TaxReadinessStatus;
  missingFields?: string[];
  trackingCode?: string;
  submittedAt?: string;
  rejectionReason?: string;
  systemInvoiceNumber?: string;
  systemInvoiceDate?: string;
  sepidarAmount?: string | number;
  correctionRequestId?: string;
  flagId?: string;
  reviewCaseId?: string;
  voidCaseId?: string;
  taxRecordId?: string;
  replacesRecordId?: string;
  retainedRecordId?: string;
  reasonKind?: keyof typeof AccountingVoidReasonKind;
  effectiveAt?: string;
  cancellationReason?: string;
  externalReference?: string;
  downstreamNote?: string;
  resolutionNote?: string;
  category?: keyof typeof CorrectionRequestCategory | keyof typeof AccountingFlagCategory;
  priority?: keyof typeof CorrectionRequestPriority;
  severity?: keyof typeof AccountingFlagSeverity;
  reason?: string;
  requestedChange?: string;
  title?: string;
  check?: {
    checkNumber?: string;
    ownerName?: string;
    handoverDate?: string;
    dueDate?: string;
    nationalCode?: string;
  };
};

const toDecimal = (value: unknown, fallback = 0) => {
  if (value == null || value === '') return new Prisma.Decimal(fallback);
  try {
    return new Prisma.Decimal(String(value));
  } catch {
    return new Prisma.Decimal(fallback);
  }
};

const decimalToString = (value: Prisma.Decimal | number | string | null | undefined) => {
  if (value == null) return '0';
  return new Prisma.Decimal(String(value)).toFixed(0);
};

const isTomanCurrency = (currency?: string | null) => {
  const normalized = String(currency || '').trim().toLowerCase();
  return normalized === 'تومان' || normalized === 'toman';
};

const toRialDecimal = (value: Prisma.Decimal | number | string | null | undefined, currency?: string | null) => {
  const amount = toDecimal(value);
  return isTomanCurrency(currency) ? amount.mul(10) : amount;
};

const amountsEqual = (left: Prisma.Decimal, right: Prisma.Decimal) => left.toFixed(0) === right.toFixed(0);

const metadataObject = (value: Prisma.JsonValue | null | undefined): Record<string, any> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, any>;
};

const getContractDateValue = (contract: any): Date | null => {
  const data = contract.contractData;
  const candidates = [
    data?.contractDate,
    data?.date,
    data?.contract?.date,
    contract.signedAt,
    contract.createdAt
  ].filter(Boolean);

  for (const value of candidates) {
    const parsed = parseContractDateCandidate(value);
    if (parsed) return parsed;
  }

  return null;
};

const toJsonValue = (value: unknown): Prisma.InputJsonValue => {
  return JSON.parse(JSON.stringify(value ?? null)) as Prisma.InputJsonValue;
};

const addDays = (date: Date, days: number) => {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
};

const parseDate = (value: string | undefined, fallback: Date) => {
  if (!value) return fallback;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed;
};

const normalizeDigits = (value: string) =>
  value
    .replace(/[\u06F0-\u06F9]/g, (digit) => String(digit.charCodeAt(0) - 0x06F0))
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660));

const jalaliToGregorianDate = (jy: number, jm: number, jd: number): Date | null => {
  if (jm < 1 || jm > 12 || jd < 1 || jd > 31) return null;

  let jalaliYear = jy;
  let gregorianYear = 621;
  if (jalaliYear > 979) {
    gregorianYear = 1600;
    jalaliYear -= 979;
  }

  let days = (365 * jalaliYear) +
    Math.floor(jalaliYear / 33) * 8 +
    Math.floor(((jalaliYear % 33) + 3) / 4) +
    78 +
    jd +
    (jm < 7 ? (jm - 1) * 31 : ((jm - 7) * 30) + 186);

  gregorianYear += 400 * Math.floor(days / 146097);
  days %= 146097;

  if (days > 36524) {
    gregorianYear += 100 * Math.floor(--days / 36524);
    days %= 36524;
    if (days >= 365) days++;
  }

  gregorianYear += 4 * Math.floor(days / 1461);
  days %= 1461;

  if (days > 365) {
    gregorianYear += Math.floor((days - 1) / 365);
    days = (days - 1) % 365;
  }

  let dayOfYear = days + 1;
  const monthLengths = [
    0,
    31,
    (gregorianYear % 4 === 0 && gregorianYear % 100 !== 0) || gregorianYear % 400 === 0 ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31
  ];

  let gregorianMonth = 1;
  while (gregorianMonth <= 12 && dayOfYear > monthLengths[gregorianMonth]) {
    dayOfYear -= monthLengths[gregorianMonth];
    gregorianMonth++;
  }

  if (gregorianMonth > 12) return null;
  return new Date(Date.UTC(gregorianYear, gregorianMonth - 1, dayOfYear));
};

const parseContractDateCandidate = (value: unknown): Date | null => {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;

  const raw = normalizeDigits(String(value).trim());
  const dateMatch = raw.match(/(\d{4})[/-](\d{1,2})[/-](\d{1,2})/);

  if (dateMatch) {
    const year = Number(dateMatch[1]);
    const month = Number(dateMatch[2]);
    const day = Number(dateMatch[3]);

    if (year >= 1200 && year <= 1700) {
      return jalaliToGregorianDate(year, month, day);
    }
  }

  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const tehranDateFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
const getTehranDateKey = (date: Date) => {
  const parts = tehranDateFormatter.formatToParts(date);
  const year = parts.find((part) => part.type === 'year')?.value || '1970';
  const month = parts.find((part) => part.type === 'month')?.value || '01';
  const day = parts.find((part) => part.type === 'day')?.value || '01';
  return `${year}-${month}-${day}`;
};

const dateKeyToUtcDay = (dateKey: string) => {
  const [year, month, day] = dateKey.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
};

const parseBusinessDateKey = (value?: string) => {
  const normalized = normalizeDigits(String(value || '').trim());
  const match = normalized.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) throw new Error('System invoice date is required');
  return `${match[1]}-${match[2]}-${match[3]}`;
};

export const validateSystemInvoiceDate = (value?: string) => {
  const dateKey = parseBusinessDateKey(value);
  const todayKey = getTehranDateKey(new Date());
  const invoiceDay = dateKeyToUtcDay(dateKey);
  const today = dateKeyToUtcDay(todayKey);
  const newestAllowed = today + (30 * 24 * 60 * 60 * 1000);

  if (invoiceDay > newestAllowed) {
    throw new Error('System invoice date cannot be more than 30 days in the future');
  }
  return new Date(`${dateKey}T00:00:00.000Z`);
};

const getCustomerName = (customer: { firstName?: string | null; lastName?: string | null; companyName?: string | null }) => {
  const personName = `${customer.firstName || ''} ${customer.lastName || ''}`.trim();
  return personName || customer.companyName || 'مشتری بدون نام';
};

const getContractAmount = (contract: { totalAmount?: Prisma.Decimal | null; items?: Array<{ totalPrice: Prisma.Decimal }> }) => {
  if (contract.totalAmount) return contract.totalAmount;
  return (contract.items || []).reduce((sum, item) => sum.plus(item.totalPrice), new Prisma.Decimal(0));
};

const mapPaymentMethod = (method?: string | null): AccountingPaymentMethod => {
  if (method === 'CHECK') return AccountingPaymentMethod.CHECK;
  if (method === 'RECEIPT') return AccountingPaymentMethod.BANK_TRANSFER;
  return AccountingPaymentMethod.CASH;
};

const normalizeFinancialRecords = (records: Array<{
  id: string;
  kind: FinancialRecordKind;
  status: AccountingRecordStatus;
  amount: Prisma.Decimal;
  currency?: string | null;
  systemInvoiceNumber?: string | null;
  systemInvoiceDate?: Date | null;
  sepidarAmount?: Prisma.Decimal | null;
  financiallyApprovedAt?: Date | null;
  createdAt: Date;
  metadata?: Prisma.JsonValue | null;
}>, contractNetAmount?: Prisma.Decimal) =>
  records.map((record) => {
    const legacyTotalDraft = record.status === AccountingRecordStatus.DRAFT &&
      metadataObject(record.metadata).mode === 'FROM_CONTRACT_TOTAL' &&
      contractNetAmount && !amountsEqual(record.amount, contractNetAmount);
    return ({
    id: record.id,
    kind: record.kind,
    status: record.status,
    amount: decimalToString(legacyTotalDraft ? contractNetAmount : record.amount),
    ...(legacyTotalDraft ? {
      amountCompatibility: {
        rawAmount: decimalToString(record.amount),
        presentedAmount: decimalToString(contractNetAmount),
        rule: 'FROM_CONTRACT_TOTAL_CANONICAL_NET_V1',
      },
    } : {}),
    currency: record.currency,
    systemInvoiceNumber: record.systemInvoiceNumber,
    systemInvoiceDate: record.systemInvoiceDate,
    sepidarAmount: record.sepidarAmount == null ? null : decimalToString(record.sepidarAmount),
    draftDetails: record.status === AccountingRecordStatus.DRAFT ? metadataObject(record.metadata).draftDetails || null : null,
    financiallyApprovedAt: record.financiallyApprovedAt,
    createdAt: record.createdAt
  });
  });

const getCompanyTaxMissingFields = (settings: any) => {
  const missing: string[] = [];
  if (!settings?.companyEconomicCode) missing.push('کد اقتصادی شرکت');
  if (!settings?.companyNationalId) missing.push('شناسه ملی شرکت');
  if (!settings?.fiscalMemoryId) missing.push('شناسه یکتای حافظه مالیاتی');
  return missing;
};

const getTaxMissingFields = (contract: any, settings: any) => {
  const missing = getCompanyTaxMissingFields(settings);
  const customer = contract.customer || {};
  if (!customer.nationalCode) missing.push('کد ملی / شناسه ملی مشتری');
  if (!contract.items?.length) missing.push('اقلام قرارداد');

  return missing;
};

const getDefaultSettings = async (database: Prisma.TransactionClient = prisma) => {
  const existing = await database.accountingSetting.findFirst({
    orderBy: { createdAt: 'asc' }
  });

  if (existing) return existing;

  return database.accountingSetting.create({
    data: {
      requiredTaxFields: ['companyEconomicCode', 'companyNationalId', 'fiscalMemoryId', 'customerNationalCode', 'invoiceItems']
    }
  });
};

const isSubmittedTaxStatus = (status: TaxSubmissionStatus) => ([
  TaxSubmissionStatus.SUBMITTED_MANUALLY,
  TaxSubmissionStatus.SUBMITTED_EXTERNALLY,
  TaxSubmissionStatus.ACCEPTED,
  TaxSubmissionStatus.REJECTED,
  TaxSubmissionStatus.NEEDS_CORRECTION
] as TaxSubmissionStatus[]).includes(status);

const isReceivedPaymentStatus = (status: PaymentAccountingStatus) => ([
  PaymentAccountingStatus.RECEIVED,
  PaymentAccountingStatus.RECONCILED
] as PaymentAccountingStatus[]).includes(status);

export const buildCorrectionReplacementWorkflow = (
  contractAmount: Prisma.Decimal,
  financialRecords: any[],
  receivables: any[],
  paymentEvents: any[],
  taxRecords: any[],
  correctionRequests: any[]
) => {
  const correction = correctionRequests.find((item) => item.status === CorrectionRequestStatus.SALES_EDITED);
  if (!correction) return null;

  const isReplacementForCorrection = (record: any) => {
    const metadata = metadataObject(record.metadata);
    return metadata.correctionRequestId === correction.id && metadata.replacesRecordId;
  };

  const sourceRecord = correction.recordId
    ? financialRecords.find((record) => record.id === correction.recordId)
    : financialRecords.find((record) => (
        record.kind === FinancialRecordKind.INVOICE_CANDIDATE &&
        record.financiallyApprovedAt &&
        !isReplacementForCorrection(record)
      )) ?? financialRecords.find((record) =>
        record.kind === FinancialRecordKind.INVOICE_CANDIDATE &&
        record.status !== AccountingRecordStatus.VOIDED
      );

  if (!sourceRecord) {
    const successor = correction.recordId ? financialRecords.find((record) =>
      record.id !== correction.recordId &&
      record.kind === FinancialRecordKind.INVOICE_CANDIDATE &&
      record.status !== AccountingRecordStatus.VOIDED &&
      (!correction.updatedAt || new Date(record.createdAt).getTime() > new Date(correction.updatedAt).getTime())
    ) : null;
    const successorMatches = Boolean(successor && amountsEqual(toDecimal(successor.amount), contractAmount));
    const needsSuccessor = Boolean(correction.recordId);
    return {
      correctionRequestId: correction.id,
      status: needsSuccessor ? 'DRAFT_SOURCE_RETIRED' : 'NO_SOURCE_RECORD',
      amountChanged: needsSuccessor,
      correctedAmount: decimalToString(contractAmount),
      replacementRecordId: successor?.id ?? null,
      replacementRecordStatus: successor?.status ?? null,
      nextStep: !needsSuccessor ? 'REVIEW_NO_AMOUNT_IMPACT'
        : !successor ? 'CREATE_NEW_DRAFT' : successorMatches ? 'READY_TO_RESOLVE' : 'REPLACE_STALE_DRAFT',
      canResolve: !needsSuccessor || successorMatches,
      blockingReasons: needsSuccessor && !successorMatches
        ? ['پیش‌نویس تازه با مبلغ اصلاح‌شدهٔ قرارداد لازم است.'] : []
    };
  }

  if (!sourceRecord.financiallyApprovedAt) {
    return {
      correctionRequestId: correction.id,
      sourceRecordId: sourceRecord.id,
      sourceRecordStatus: sourceRecord.status,
      status: 'DRAFT_SOURCE_MUST_BE_RECREATED',
      amountChanged: !amountsEqual(toDecimal(sourceRecord.amount), contractAmount),
      oldAmount: decimalToString(sourceRecord.amount),
      correctedAmount: decimalToString(contractAmount),
      nextStep: 'DELETE_DRAFT_SOURCE',
      canResolve: false,
      blockingReasons: ['پیش‌نویس قبلی باید حذف و از قرارداد اصلاح‌شده دوباره ایجاد شود.'],
    };
  }

  const replacementRecords = financialRecords.filter((record) => {
    const metadata = metadataObject(record.metadata);
    return (
      record.kind === FinancialRecordKind.INVOICE_CANDIDATE &&
      metadata.correctionRequestId === correction.id &&
      metadata.replacesRecordId === sourceRecord.id
    );
  });
  const replacementRecord = replacementRecords[0] || null;
  const amountChanged = !amountsEqual(toDecimal(sourceRecord.amount), contractAmount);
  const sourceReceivables = receivables.filter((item) => item.invoiceRecordId === sourceRecord.id);
  const sourceReceivableIds = new Set(sourceReceivables.map((item) => item.id));
  const sourcePayments = paymentEvents.filter((item) => item.receivableId && sourceReceivableIds.has(item.receivableId));
  const sourceTaxRecords = taxRecords.filter((item) => item.invoiceRecordId === sourceRecord.id);
  const hasReceivedPayments = sourcePayments.some((item) => isReceivedPaymentStatus(item.status));
  const hasSubmittedTax = sourceTaxRecords.some((item) => isSubmittedTaxStatus(item.submissionStatus));
  const openReceivables = sourceReceivables.filter((item) => item.status !== ReceivableStatus.VOIDED);
  const metadata = metadataObject(sourceRecord.metadata);
  const downstreamEvidencePresent = Boolean(metadata.downstreamCorrectionNote);

  const blockingReasons: string[] = [];
  if (amountChanged) {
    if (sourceRecord.status !== AccountingRecordStatus.VOIDED) {
      blockingReasons.push('رکورد مالی تأییدشدهٔ قبلی باید ابتدا ابطال یا برگشت داده شود.');
    }
    if (sourceRecord.status === AccountingRecordStatus.VOIDED && !replacementRecord) {
      blockingReasons.push('پیش‌نویس رکورد مالی جایگزین باید ایجاد شود.');
    }
    if (replacementRecord && !replacementRecord.financiallyApprovedAt) {
      blockingReasons.push('رکورد مالی جایگزین باید تأیید مالی شود.');
    }
    if ((hasReceivedPayments || hasSubmittedTax) && !downstreamEvidencePresent) {
      blockingReasons.push('شواهد اصلاح دریافت یا مالیات وابسته لازم است.');
    }
  }

  const nextStep = !amountChanged
    ? 'REVIEW_NO_AMOUNT_IMPACT'
    : sourceRecord.status !== AccountingRecordStatus.VOIDED
      ? 'VOID_SOURCE_RECORD'
      : !replacementRecord
        ? 'CREATE_REPLACEMENT'
        : !replacementRecord.financiallyApprovedAt
          ? 'APPROVE_REPLACEMENT'
          : blockingReasons.length > 0
            ? 'DOCUMENT_DOWNSTREAM'
            : 'READY_TO_RESOLVE';

  return {
    correctionRequestId: correction.id,
    sourceRecordId: sourceRecord.id,
    replacementRecordId: replacementRecord?.id || null,
    amountChanged,
    oldAmount: decimalToString(sourceRecord.amount),
    correctedAmount: decimalToString(contractAmount),
    sourceRecordStatus: sourceRecord.status,
    replacementRecordStatus: replacementRecord?.status || null,
    replacementFinanciallyApprovedAt: replacementRecord?.financiallyApprovedAt || null,
    nextStep,
    canVoidSource: amountChanged && sourceRecord.status !== AccountingRecordStatus.VOIDED,
    canCreateReplacement: amountChanged && sourceRecord.status === AccountingRecordStatus.VOIDED && !replacementRecord,
    canApproveReplacement: amountChanged && Boolean(replacementRecord) && !replacementRecord.financiallyApprovedAt,
    canResolve: amountChanged ? blockingReasons.length === 0 : true,
    hasReceivables: sourceReceivables.length > 0,
    hasReceivedPayments,
    hasSubmittedTax,
    openReceivableCount: openReceivables.length,
    blockingReasons
  };
};

/** Keep the Accounting duty decision behind the same financial workflow shown on the contract page. */
export const assertCorrectionFinancialWorkflowReady = async (
  database: Prisma.TransactionClient,
  correctionId: string,
) => {
  const correction = await database.accountingCorrectionRequest.findUnique({
    where: { id: correctionId },
    select: { id: true, contractId: true, status: true, recordId: true, updatedAt: true },
  });
  if (!correction?.contractId || correction.status !== CorrectionRequestStatus.SALES_EDITED) {
    throw new Error('CORRECTION_NOT_READY_FOR_VERIFICATION');
  }
  const contract = await database.salesContract.findUnique({
    where: { id: correction.contractId }, select: { totalAmount: true, currency: true, partnerCaseId: true },
  });
  if (!contract) throw new Error('Contract not found');
  if (contract.partnerCaseId) {
    const { readCurrentPartnerCaseViews } = await import('./partnerSales/cases/lifecycle');
    const { assertPartnerFinancialFinality } = await import('./partnerSales/cases/commercialLifecycle');
    await assertPartnerFinancialFinality(database, contract.partnerCaseId);
    const views = await readCurrentPartnerCaseViews(database, contract.partnerCaseId);
    if (!views?.accounting) throw new Error('PARTNER_CORRECTION_EVIDENCE_REQUIRED');
    const records = await database.accountingFinancialRecord.findMany({ where: {
      sourceKind: PARTNER_INTERNAL_ACCOUNTING_SOURCE, sourceId: views.accounting.recordId }, orderBy: { createdAt: 'desc' } });
    const current = records.find(record => record.status !== 'VOIDED' &&
      (record.sourceSnapshot as { partnerPreparation?: { owner?: { revision?: number } } } | null)?.partnerPreparation?.owner?.revision === views.accounting!.owner.revision);
    const source = records.find(record => record.id === correction.recordId);
    if (source?.status === 'VOIDED' && !current) throw new Error('رکورد مالی قبلی باطل شده است؛ ثبت مالی تازه لازم است.');
    const recordIds = records.map(record => record.id);
    const receivables = await database.accountingReceivable.findMany({ where: { invoiceRecordId: { in: recordIds } } });
    const [payments, tax] = await Promise.all([
      database.accountingPaymentStatus.findMany({ where: { receivableId: { in: receivables.map(row => row.id) } } }),
      database.accountingTaxRecord.findMany({ where: { invoiceRecordId: { in: recordIds } } }),
    ]);
    const workflowRecords = records.map(record => current?.id === record.id && source && source.id !== current.id
      ? { ...record, metadata: { ...metadataObject(record.metadata), correctionRequestId: correction.id, replacesRecordId: source.id } } : record);
    const workflow = buildCorrectionReplacementWorkflow(toRialDecimal(new Prisma.Decimal(views.accounting.totals.payable), views.accounting.totals.currency),
      workflowRecords, receivables, payments, tax, [correction]);
    if (!workflow?.canResolve) throw new Error('CORRECTION_FINANCIAL_WORKFLOW_INCOMPLETE');
    return workflow;
  }
  const [financialRecords, receivables, paymentEvents, taxRecords] = await Promise.all([
    database.accountingFinancialRecord.findMany({ where: { contractId: correction.contractId }, orderBy: { createdAt: 'desc' } }),
    database.accountingReceivable.findMany({ where: { contractId: correction.contractId } }),
    database.accountingPaymentStatus.findMany({ where: { contractId: correction.contractId } }),
    database.accountingTaxRecord.findMany({ where: { contractId: correction.contractId } }),
  ]);
  const workflow = buildCorrectionReplacementWorkflow(
    toRialDecimal(getContractAmount(contract), contract.currency),
    financialRecords, receivables, paymentEvents, taxRecords, [correction],
  );
  if (!workflow?.canResolve) {
    throw new Error(`CORRECTION_FINANCIAL_WORKFLOW_INCOMPLETE: ${workflow?.blockingReasons.join('; ') || 'unknown state'}`);
  }
  return workflow;
};

const getOrCreateCurrentPeriod = async (now = new Date(), database: Prisma.TransactionClient = prisma) => {
  const { code, startsAt, endsAt } = tehranGregorianMonth(now);
  const existing = await database.accountingPeriod.findUnique({ where: { code } });
  if (existing) return existing;

  await database.accountingPeriod.createMany({
    data: { code, title: `دوره ${code}`, startsAt, endsAt },
    skipDuplicates: true,
  });
  return database.accountingPeriod.findUniqueOrThrow({ where: { code } });
};

const audit = async (tx: Prisma.TransactionClient | PrismaClient, data: {
  action: string;
  actorId: string;
  contractId?: string | null;
  recordId?: string | null;
  entityType?: string;
  entityId?: string;
  beforeState?: Prisma.InputJsonValue;
  afterState?: Prisma.InputJsonValue;
  note?: string | null;
}) => {
  const financialCreation = ['CREATE_INVOICE', 'CREATE_REPLACEMENT_INVOICE', 'CREATE_RECEIVABLE'].includes(data.action);
  const reconcileRealization = financialCreation
    || ['VOID_ACCOUNTING_RECORD', 'VOID_ACCOUNTING_RECEIVABLE', 'DELETE_DRAFT_ACCOUNTING_RECORD'].includes(data.action);
  const stored = data.recordId && (data.contractId || reconcileRealization)
    ? await tx.accountingFinancialRecord.findUnique({
      where: { id: data.recordId }, select: { sourceKind: true, sourceId: true },
    })
    : null;
  if (data.contractId) {
    if (stored?.sourceKind !== 'PARTNER_INTERNAL_RECORD') await assertOrdinaryAccountingCommercialGate(tx, data.contractId, data.action);
    if (financialCreation) {
      await tx.salesContract.updateMany({ where: { id: data.contractId, commercialFlowVersion: 1,
        partnerCaseId: null, partnerKind: null, firstFinancialRecordAt: null },
      data: { firstFinancialRecordAt: new Date() } });
    }
    if (reconcileRealization) {
      await reconcileOrdinaryFinancialRealization(tx as Prisma.TransactionClient, {
        contractId: data.contractId, actorId: data.actorId,
        sourceKey: `${data.action}:${data.action === 'VOID_ACCOUNTING_RECEIVABLE' ? data.entityId : data.recordId || data.entityId}`,
        ...(['VOID_ACCOUNTING_RECORD', 'VOID_ACCOUNTING_RECEIVABLE'].includes(data.action)
          ? { effectiveAt: new Date((data.afterState as any).metadata.voidedAt) } : {}),
      });
    }
  }
  if (data.recordId && reconcileRealization) {
    // A deleted draft is identified through its retained audit before-state.
    const before = data.beforeState as Record<string, unknown> | undefined;
    const sourceKind = stored?.sourceKind ?? before?.sourceKind;
    const sourceId = stored?.sourceId ?? before?.sourceId;
    if (sourceKind === 'PARTNER_INTERNAL_RECORD' && typeof sourceId === 'string') {
      const root = await tx.partnerSaleCase.findFirst({ where: { internalRecordId: sourceId }, select: { id: true } });
      if (root) await reconcilePartnerFinancialRealization(tx as Prisma.TransactionClient, root.id, data.actorId,
        `partner-financial:${data.action}:${data.recordId}:${randomUUID()}`,
        ['VOID_ACCOUNTING_RECORD', 'VOID_ACCOUNTING_RECEIVABLE'].includes(data.action)
          ? new Date((data.afterState as any).metadata.voidedAt) : new Date());
    }
  }
  await tx.accountingAuditLog.create({
    data: { ...data, beforeState: data.beforeState || undefined, afterState: data.afterState || undefined },
    select: { id: true },
  });
};

export const recordFinancialEvidenceReviewCase = async (input: {
  invoiceId: string;
  actorId: string;
  conflict: FinancialEvidenceConflictError;
}) => {
  const source = await prisma.accountingFinancialRecord.findUnique({
    where: { id: input.invoiceId },
    select: { id: true, contractId: true },
  });
  if (!source?.contractId) return null;
  const trackingCode = `financial-evidence:${source.id}`;
  return prisma.$transaction(async tx => {
    const existing = await tx.accountingContractFlag.findUnique({ where: { trackingCode } });
    const reviewCaseId = existing?.id ?? randomUUID();
    const actionUrl = financialEvidenceReviewActionUrl(source.contractId!, reviewCaseId);
    const previousEvidence = metadataObject(existing?.evidence);
    const now = new Date().toISOString();
    const evidence = toJsonValue({
      code: input.conflict.code,
      technicalDetail: input.conflict.technicalDetail,
      userMessageFa: input.conflict.userMessageFa,
      reviewKind: input.conflict.reviewKind ?? 'GENERAL',
      remediationKind: input.conflict.remediationKind ?? 'TECHNICAL_SUPPORT',
      structuredEvidence: input.conflict.evidence,
      sourceFinancialRecordId: source.id,
      actorId: input.actorId,
      createdActorId: previousEvidence.createdActorId || previousEvidence.actorId || existing?.createdBy || input.actorId,
      ...(previousEvidence.lastRecheckedBy ? { lastRecheckedBy: previousEvidence.lastRecheckedBy } : {}),
      ...(previousEvidence.lastRecheckedAt ? { lastRecheckedAt: previousEvidence.lastRecheckedAt } : {}),
      ...(existing ? { reopenedBy: input.actorId, reopenedAt: now } : {}),
      actionUrl,
    });
    const reviewCase = existing
      ? await tx.accountingContractFlag.update({
          where: { id: existing.id },
          data: {
            status: AccountingFlagStatus.OPEN,
            severity: AccountingFlagSeverity.BLOCKER,
            assignedToUserId: null,
            evidence,
            resolvedBy: null,
            resolvedAt: null,
            resolutionNote: null,
            cancelledBy: null,
            cancelledAt: null,
            cancellationReason: null,
          },
        })
      : await tx.accountingContractFlag.create({ data: {
        id: reviewCaseId,
        contractId: source.contractId!,
        category: AccountingFlagCategory.AMOUNT_PRICING,
        severity: AccountingFlagSeverity.BLOCKER,
        title: 'نیازمند بررسی شواهد مالی',
        note: 'کمیت، قیمت یا اسنپ‌شات‌های فریز‌شده با قاعده نسخه‌ی خود سازگار نشدند. تا تعیین تکلیف این پرونده، تأیید مالی مسدود است.',
        status: AccountingFlagStatus.OPEN,
        createdBy: input.actorId,
        trackingCode,
        sourceFinancialRecordId: source.id,
        evidence,
      } });
    if (!existing || existing.status !== AccountingFlagStatus.OPEN) {
      await audit(tx, {
        action: existing ? 'REOPEN_FINANCIAL_EVIDENCE_REVIEW_CASE' : 'CREATE_FINANCIAL_EVIDENCE_REVIEW_CASE',
        actorId: input.actorId,
        contractId: source.contractId,
        recordId: source.id,
        entityType: 'AccountingContractFlag',
        entityId: reviewCase.id,
        afterState: toJsonValue(reviewCase),
        beforeState: existing ? toJsonValue(existing) : undefined,
        note: `Financial approval blocked; ${trackingCode}`,
      });
    }
    if (input.conflict.remediationKind === 'EVIDENCE_RECOVERY' ||
      input.conflict.remediationKind === 'TECHNICAL_SUPPORT' || !input.conflict.remediationKind) {
      await ensureFinancialEvidenceSupportReferral(tx, reviewCase, input.actorId);
    }
    return { id: reviewCase.id, trackingCode, contractId: source.contractId!, actionUrl };
  });
};

const buildContractRow = async (contract: any, settings: any, summaryOnly = false, now = new Date(),
  database: Prisma.TransactionClient = prisma) => {
  const records = contract.accountingRecords || [];
  const receivables = contract.accountingReceivables || [];
  const payments = contract.accountingPayments || [];
  const taxRecords = contract.accountingTaxRecords || [];
  const corrections = contract.accountingCorrections || [];
  const flags = contract.accountingFlags || [];

  const contractAmount = toRialDecimal(getContractAmount(contract), contract.currency);
  const accountingDate = getContractDateValue(contract);
  const invoicedAmount = records
    .filter((record: any) => record.kind === FinancialRecordKind.INVOICE_CANDIDATE && record.status !== AccountingRecordStatus.VOIDED)
    .reduce((sum: Prisma.Decimal, record: any) => sum.plus(record.amount), new Prisma.Decimal(0));
  const receivedAmount = payments
    .filter((payment: any) => payment.status === PaymentAccountingStatus.RECEIVED || payment.status === PaymentAccountingStatus.RECONCILED)
    .reduce((sum: Prisma.Decimal, payment: any) => sum.plus(payment.amount), new Prisma.Decimal(0));
  const remainingAmount = Prisma.Decimal.max(contractAmount.minus(receivedAmount), new Prisma.Decimal(0));
  const missingFields = getTaxMissingFields(contract, settings);
  const eligible = (ELIGIBLE_CONTRACT_STATUSES.includes(contract.status) || isNewOrdinaryCommercialFlow(contract)) && !contract.isInactive
    && ordinaryFinancialActionsAllowed(contract, now);
  const openCorrections = corrections.filter((item: any) => activeCorrectionStatuses().includes(item.status));
  const openFlags = flags.filter((item: any) => item.status === 'OPEN');
  const issuedInvoices = records.filter(isValidFinanciallyApprovedInvoice);
  const openInvoiceCandidates = records.filter(isOpenInvoiceCandidate);
  const editableInvoiceDraft = records.some((record: any) => record.kind === FinancialRecordKind.INVOICE_CANDIDATE
    && record.status === AccountingRecordStatus.DRAFT && record.sourceKind === AccountingSourceKind.SALES_CONTRACT);
  const invoiceStatus = classifyInvoiceStatus(records);

  const overdueReceivables = receivables.filter((receivable: any) => (
    receivable.status !== ReceivableStatus.SETTLED &&
    receivable.status !== ReceivableStatus.VOIDED &&
    receivable.dueDate < now
  ));

  const receivableStatus = receivables.length === 0
    ? 'NONE'
    : overdueReceivables.length > 0
      ? 'OVERDUE'
      : receivables.every((item: any) => item.status === ReceivableStatus.SETTLED)
        ? 'SETTLED'
        : receivables.some((item: any) => item.status === ReceivableStatus.PARTIALLY_PAID)
          ? 'PARTIALLY_PAID'
          : 'OPEN';

  const latestTax = taxRecords[0];
  const taxStatus = latestTax?.submissionStatus || (missingFields.length ? TaxSubmissionStatus.NOT_READY : TaxSubmissionStatus.READY);

  let sourceStatus = eligible ? 'ELIGIBLE' : 'VISIBLE_ONLY';
  if (openCorrections.length > 0) {
    sourceStatus = 'NEEDS_CORRECTION';
  } else if (issuedInvoices.length > 0) {
    sourceStatus = 'HAS_FINANCIAL_RECORDS';
  }

  const disabledReason = eligible
    ? undefined
    : contract.isInactive
      ? 'قرارداد غیرفعال است و رکورد مالی جدید نمی‌پذیرد'
      : isNewOrdinaryCommercialFlow(contract)
        ? 'ثبت مالی پس از قطعی شدن نسخه جاری قرارداد مجاز است'
        : 'فقط قراردادهای تایید شده، امضا شده یا چاپ شده قابل ثبت مالی هستند';
  const nextBestActions = summaryOnly ? [] : [
    {
      kind: 'CREATE_INVOICE',
      labelFa: 'ایجاد پیش‌نویس صورتحساب',
      enabled: eligible,
      disabledReason
    },
    {
      kind: 'SAVE_INVOICE_DRAFT',
      labelFa: 'ذخیره پیش‌نویس',
      enabled: editableInvoiceDraft,
      disabledReason: editableInvoiceDraft ? undefined : 'پیش‌نویس قابل ویرایش وجود ندارد'
    },
    {
      kind: 'CREATE_RECEIVABLE',
      labelFa: 'ایجاد دریافتنی',
      enabled: eligible && issuedInvoices.length > 0,
      disabledReason: !eligible ? disabledReason : issuedInvoices.length === 0 ? 'ابتدا صورتحساب باید با شماره فاکتور سیستمی تایید مالی شود' : undefined
    },
    {
      kind: 'APPROVE_FINANCIAL_INVOICE',
      labelFa: 'تایید مالی',
      enabled: eligible && openInvoiceCandidates.length > 0,
      disabledReason: !eligible ? disabledReason : openInvoiceCandidates.length === 0 ? 'صورتحساب تایید نشده‌ای برای تایید مالی وجود ندارد' : undefined
    },
    {
      kind: 'MARK_TAX_READY',
      labelFa: 'بررسی آمادگی مالیاتی',
      enabled: eligible && records.length > 0,
      disabledReason: !eligible ? disabledReason : records.length === 0 ? 'ابتدا پیش‌نویس صورتحساب ایجاد شود' : undefined
    },
    {
      kind: 'CREATE_CORRECTION_REQUEST',
      labelFa: 'درخواست اصلاح',
      enabled: !contract.isInactive && (ordinaryFinancialActionsAllowed(contract, now)
        || contract.status === 'CANCELLED' && !contract.partnerKind && !contract.partnerCaseId
          && !!await readOrdinaryFinancialRegistration(database, contract)),
      disabledReason: contract.isInactive ? 'قرارداد غیرفعال و فقط‌خواندنی است' : undefined
    }
  ];

  const attention = resolveAccountingWorkAttention({
    eligible,
    invoiceStatus,
    receivableStatus,
    taxStatus,
    hasReceivable: receivables.some((item: any) => item.status !== ReceivableStatus.VOIDED),
    missingTaxFields: missingFields,
    openCorrections,
    openBlockerFlags: openFlags.filter((flag: any) => flag.severity === AccountingFlagSeverity.BLOCKER),
    openInvoiceCandidates,
    overdueReceivables,
    assignedUsers: contract.accountingAssignees || {},
    signedAt: contract.signedAt,
    createdAt: contract.createdAt,
  });

  return {
    contractId: contract.id,
    contractNumber: contract.contractNumber,
    titlePersian: contract.titlePersian || contract.title || 'قرارداد فروش',
    createdAt: contract.createdAt,
    signedAt: contract.signedAt,
    contractDate: accountingDate,
    customer: {
      id: contract.customer?.id,
      displayName: getCustomerName(contract.customer || {}),
      trustCategory: contract.customer?.trustCategory ?? null,
      partnerOwnerProfileId: contract.customer?.partnerOwnerProfileId ?? null,
      nationalCode: contract.customer?.nationalCode,
      economicCode: contract.customer?.customFields?.economicCode
    },
    status: contract.status,
    customerId: contract.customerId,
    customerCreditCustomerId: contract.customerCreditCustomerId,
    customerCreditAmountRials: contract.customerCreditAmountRials,
    customerCreditRevision: contract.customerCreditRevision,
    commercialFlowVersion: contract.commercialFlowVersion,
    commercialRevision: contract.commercialRevision,
    salesApprovalRevision: contract.salesApprovalRevision,
    customerAcceptanceRevision: contract.customerAcceptanceRevision,
    customerAcceptanceMethod: contract.customerAcceptanceMethod,
    commercialExpiresAt: contract.commercialExpiresAt,
    dispatchExpiryExempt: contract.dispatchExpiryExempt,
    firstFinancialRecordAt: contract.firstFinancialRecordAt,
    isInactive: contract.isInactive,
    inactiveAt: contract.inactiveAt,
    inactiveReason: contract.inactiveReason,
    accounting: {
      sourceStatus,
      eligibleForFinancialRecords: eligible,
      eligibilityReason: disabledReason,
      invoiceStatus,
      receivableStatus,
      taxStatus,
      openFlags: openFlags.length,
      openBlockerFlags: openFlags.filter((flag: any) => flag.severity === AccountingFlagSeverity.BLOCKER).length,
      openCorrections: openCorrections.length,
      currency: accountingProjectedRialCurrency(contract.currency, records, payments),
      totalContractAmount: decimalToString(contractAmount),
      invoicedAmount: decimalToString(invoicedAmount),
      receivedAmount: decimalToString(receivedAmount),
      remainingAmount: decimalToString(remainingAmount)
    },
    financialRecords: summaryOnly ? [] : normalizeFinancialRecords(records, contractAmount),
    attention,
    nextBestActions
  };
};

const getAccountingInclude = () => ({
  customer: true,
  items: { where: { retiredAt: null }, include: { product: true } },
  productGraphState: true,
  deliveries: { include: { products: true } },
  payments: { include: { installments: true } }
});

type AccountingQuantityPresentation = {
  status: 'RECONCILED' | 'REVIEW_REQUIRED';
  quantity?: string;
  unit?: 'meter';
  evidenceOrigin?: string;
};

const buildAccountingQuantityPresentations = async (contract: Prisma.SalesContractGetPayload<{
  include: ReturnType<typeof getAccountingInclude>;
}>) => {
  const presentations = new Map<string, AccountingQuantityPresentation>();
  const optimizerItems = contract.items.filter(item =>
    item.productType?.toLowerCase() === 'longitudinal' && item.quantity.eq(0));
  if (!optimizerItems.length) return presentations;

  const graphState = contract.productGraphState;
  const graphAudit = graphState ? await prisma.salesContractProductGraphAudit.findUnique({
    where: {
      contractId_resultRevision: { contractId: contract.id, resultRevision: graphState.revision },
      inputHash: graphState.inputHash,
      resultHash: graphState.resultHash,
    },
    select: { commandId: true, command: true },
  }) : null;
  const data = contract.contractData && typeof contract.contractData === 'object' && !Array.isArray(contract.contractData)
    ? contract.contractData as Record<string, unknown>
    : {};
  const products = Array.isArray(data.products) ? data.products : [];
  let graphRows: readonly { raw: any; projected: any }[] = [];
  let graphSchemaVersion: number | null = null;
  let roundingPolicy: string | null = null;
  let quantityPolicyProvenance: ReturnType<typeof optimizerQuantityPolicyProvenanceFromAudit> = null;
  try {
    if (graphState?.graph) {
      const graph = parseCanonicalProductGraph(graphState.graph);
      graphSchemaVersion = graph.schemaVersion;
      roundingPolicy = graph.calculationPolicy.rounding;
      quantityPolicyProvenance = optimizerQuantityPolicyProvenanceFromAudit({
        graphSchemaVersion,
        roundingPolicy,
        graphAuditCommandId: graphAudit?.commandId,
        graphAuditCommand: graphAudit?.command,
      });
      const projectedRows = projectCanonicalProductGraph(graph, 'accounting').products;
      graphRows = graph.rows.map(raw => ({
        raw,
        projected: projectedRows.find(row => row.productRowId === raw.productRowId),
      }));
    }
  } catch {
    graphRows = [];
  }

  for (const item of optimizerItems) {
    const product = products.find((candidate: any) =>
      candidate && typeof candidate === 'object' && !Array.isArray(candidate) &&
      String(candidate.rowId ?? candidate.productRowId ?? '') === item.productRowId);
    const graphRow = graphRows.find(row => row.raw.productRowId === item.productRowId);
    if (!product || !graphRow?.projected || !item.productRowId || !item.productType ||
        graphSchemaVersion === null || !roundingPolicy) {
      presentations.set(item.id, { status: 'REVIEW_REQUIRED' });
      continue;
    }
    try {
      const evidence = reconcileOptimizerDerivedLongitudinalQuantity({
        centimetres: usesCentimetrePolicy(data),
        graphSchemaVersion,
        roundingPolicy,
        producer: quantityPolicyProvenance?.producer ?? null,
        producerVersion: quantityPolicyProvenance?.producerVersion ?? null,
        graphAuditCommandId: quantityPolicyProvenance?.graphAuditCommandId ?? null,
        productRowId: item.productRowId,
        productId: item.productId,
        productType: item.productType,
        rawContractItemQuantity: item.quantity,
        productSnapshot: product as Record<string, unknown>,
        graphRequestedLengthMeters: canonicalOptimizerDerivedLengthWitness(
          graphRow.raw,
          graphRow.projected.lengthMeters,
        ),
        persistedDeliveries: contract.deliveries,
        wizardDeliveries: data.deliveries,
      });
      presentations.set(item.id, evidence
        ? {
            status: 'RECONCILED',
            quantity: evidence.sealedQuantity,
            unit: evidence.unit,
            evidenceOrigin: evidence.evidenceOrigin,
          }
        : { status: 'REVIEW_REQUIRED' });
    } catch {
      presentations.set(item.id, { status: 'REVIEW_REQUIRED' });
    }
  }
  return presentations;
};

const attachAccountingCollections = async (contracts: any[], database: PrismaClient | Prisma.TransactionClient = prisma) => {
  const contractIds = contracts.map((contract) => contract.id);
  if (!contractIds.length) return contracts;

  const [records, receivables, payments, taxRecords, flags, corrections] = await Promise.all([
    database.accountingFinancialRecord.findMany({
      where: { contractId: { in: contractIds } },
      select: accountingFinancialSummarySelect,
      orderBy: { createdAt: 'desc' }
    }),
    database.accountingReceivable.findMany({
      where: { contractId: { in: contractIds } },
      select: { id: true, contractId: true, invoiceRecordId: true, metadata: true, status: true, dueDate: true },
      orderBy: { dueDate: 'asc' }
    }),
    database.accountingPaymentStatus.findMany({
      where: { contractId: { in: contractIds } },
      select: { id: true, contractId: true, receivableId: true, metadata: true, status: true, amount: true, currency: true },
      orderBy: [{ checkDueDate: 'asc' }, { createdAt: 'desc' }]
    }),
    database.accountingTaxRecord.findMany({
      where: { contractId: { in: contractIds } },
      select: { id: true, contractId: true, invoiceRecordId: true, metadata: true, submissionStatus: true },
      orderBy: { createdAt: 'desc' }
    }),
    database.accountingContractFlag.findMany({
      where: { contractId: { in: contractIds } },
      select: { id: true, contractId: true, sourceFinancialRecordId: true, evidence: true, status: true, severity: true, title: true, createdAt: true, assignedToUserId: true },
      orderBy: { createdAt: 'desc' }
    }),
    database.accountingCorrectionRequest.findMany({
      where: { contractId: { in: contractIds } },
      select: { id: true, contractId: true, recordId: true, status: true, createdAt: true, assignedToUserId: true },
      orderBy: { createdAt: 'desc' }
    })
  ]);

  const assigneeIds = [...new Set([...flags, ...corrections]
    .map((item) => item.assignedToUserId).filter((id): id is string => Boolean(id)))];
  const assignees = assigneeIds.length ? await database.user.findMany({
    where: { id: { in: assigneeIds } }, select: { id: true, firstName: true, lastName: true },
  }) : [];
  const assigneeNames = Object.fromEntries(assignees.map((user) =>
    [user.id, `${user.firstName} ${user.lastName}`.trim()]));
  // ContractId alone does not make an imported mixed-source child ordinary.
  // Resolve only the referenced sources; scanning every ordinary row through
  // Partner validation would make the reviewable list unbounded again.
  const paymentReceivableIds = [...new Set(payments.flatMap(row => row.receivableId ? [row.receivableId] : []))];
  const paymentReceivables = paymentReceivableIds.length
    ? await database.accountingReceivable.findMany({ where: { id: { in: paymentReceivableIds } },
      select: { id: true, contractId: true, invoiceRecordId: true, metadata: true } }) : [];
  const allReceivables = [...receivables, ...paymentReceivables];
  const financialIds = [...new Set([
    ...records.map(row => row.id),
    ...allReceivables.flatMap(row => row.invoiceRecordId ? [row.invoiceRecordId] : []),
    ...taxRecords.flatMap(row => row.invoiceRecordId ? [row.invoiceRecordId] : []),
    ...flags.flatMap(row => row.sourceFinancialRecordId ? [row.sourceFinancialRecordId] : []),
    ...corrections.flatMap(row => row.recordId ? [row.recordId] : []),
  ])];
  const [partnerSources, markedSources, partnerContractSources] = await Promise.all([
    financialIds.length ? database.accountingFinancialRecord.findMany({ where: {
      id: { in: financialIds }, sourceKind: PARTNER_INTERNAL_ACCOUNTING_SOURCE,
    }, select: { id: true } }) : Promise.resolve([]),
    financialIds.length ? database.$queryRaw<Array<{ id: string }>>`
      WITH marked AS MATERIALIZED (${accountingMarkedFinancialSources})
      SELECT id FROM marked WHERE id IN (${Prisma.join(financialIds)})` : Promise.resolve([]),
    financialIds.length ? database.$queryRaw<Array<{ id: string }>>`
      SELECT f.id FROM accounting_financial_records AS f
      JOIN sales_contracts AS owner ON owner.id = f."contractId"
      WHERE f.id IN (${Prisma.join(financialIds)})
        AND (owner."partnerCaseId" IS NOT NULL OR owner."partnerKind" IS NOT NULL)` : Promise.resolve([]),
  ]);
  const privateFinancialIds = new Set([...partnerSources, ...markedSources, ...partnerContractSources]
    .map(row => row.id));
  const parentContractIds = [...new Set(paymentReceivables.flatMap(row => row.contractId ? [row.contractId] : []))];
  const parentContracts = parentContractIds.length
    ? await database.salesContract.findMany({ where: { id: { in: parentContractIds } },
      select: { id: true, partnerCaseId: true, partnerKind: true } }) : [];
  const privateContractIds = new Set(parentContracts.filter(row => row.partnerCaseId || row.partnerKind).map(row => row.id));
  const privateReceivableIds = new Set(allReceivables.filter(row =>
    Boolean(row.invoiceRecordId && privateFinancialIds.has(row.invoiceRecordId)) ||
    Boolean(row.contractId && privateContractIds.has(row.contractId)) ||
    hasPartnerAccountingEvidence(row.metadata)).map(row => row.id));

  const group = <T extends { contractId: string | null }>(rows: T[]) => {
    const grouped = new Map<string, T[]>();
    for (const row of rows) {
      if (!row.contractId) continue;
      const items = grouped.get(row.contractId) ?? [];
      items.push(row);
      grouped.set(row.contractId, items);
    }
    return grouped;
  };
  const byContract = {
    records: group(records.filter(row => !privateFinancialIds.has(row.id))),
    receivables: group(receivables.filter(row => !privateReceivableIds.has(row.id))),
    payments: group(payments.filter(row => !hasPartnerAccountingEvidence(row.metadata) &&
      !(row.receivableId && privateReceivableIds.has(row.receivableId)))),
    taxes: group(taxRecords.filter(row => !hasPartnerAccountingEvidence(row.metadata) &&
      !(row.invoiceRecordId && privateFinancialIds.has(row.invoiceRecordId)))),
    flags: group(flags.filter(row => !hasPartnerAccountingEvidence(row.evidence) &&
      !(row.sourceFinancialRecordId && privateFinancialIds.has(row.sourceFinancialRecordId)))),
    corrections: group(corrections.filter(row => !(row.recordId && privateFinancialIds.has(row.recordId)))),
  };
  return contracts.map((contract) => ({
    ...contract,
    accountingRecords: byContract.records.get(contract.id) ?? [],
    accountingReceivables: byContract.receivables.get(contract.id) ?? [],
    accountingPayments: byContract.payments.get(contract.id) ?? [],
    accountingTaxRecords: byContract.taxes.get(contract.id) ?? [],
    accountingFlags: byContract.flags.get(contract.id) ?? [],
    accountingCorrections: byContract.corrections.get(contract.id) ?? [],
    accountingAssignees: assigneeNames,
  }));
};

export const buildAccountingSummaryForContracts = async (contracts: any[]) => {
  if (!contracts.length) return new Map<string, any>();

  const [settings, contractsWithAccounting] = await Promise.all([
    getDefaultSettings(),
    attachAccountingCollections(contracts)
  ]);
  const rows = await Promise.all(contractsWithAccounting.map((contract) => buildContractRow(contract, settings)));

  return new Map(rows.map((row) => [row.contractId, row.accounting]));
};

const accountingAmountInRials = (amount: string, currency?: string) =>
  new Prisma.Decimal(amount).mul(currency === 'IRT' ? 10 : 1);

type AccountingLifecycleView = 'active' | 'inactive' | 'pending';

const readPartnerContractSources = async (scope: AccountingReadScope, actorId: string,
  lifecycleView: AccountingLifecycleView, reviewablePartner: boolean) => {
  const contextualized = Array.from(currentPartnerInvoices(scope.partnerContractRecords()).values());
  const flags = await scope.database.accountingContractFlag.findMany({ where: {
    sourceFinancialRecordId: { in: contextualized.map(record => record.id) }, status: 'OPEN' },
    select: { sourceFinancialRecordId: true, severity: true, createdAt: true, assignedToUserId: true, title: true } });
  const corrections = await scope.database.accountingCorrectionRequest.findMany({ where: scope.correction({
    recordId: { in: contextualized.map(record => record.id) },
    status: { in: activeCorrectionStatuses() } }), select: { recordId: true, createdAt: true, assignedToUserId: true } });
  const assigneeIds = [...new Set([...flags, ...corrections].map(item => item.assignedToUserId)
    .filter((id): id is string => Boolean(id)))];
  const assignees = assigneeIds.length ? await scope.database.user.findMany({ where: { id: { in: assigneeIds } },
    select: { id: true, firstName: true, lastName: true } }) : [];
  const partnerAssignees = Object.fromEntries(assignees.map(user => [user.id, `${user.firstName} ${user.lastName}`.trim()]));
  const partnerRecords = contextualized.map(record => ({ ...record, partnerFlags: flags.filter(flag =>
    flag.sourceFinancialRecordId === record.id), partnerCorrections: corrections.filter(item => item.recordId === record.id), partnerAssignees, partnerOpenCorrections: corrections.filter(item =>
      item.recordId === record.id).length }));
  const existingInternalIds = contextualized.flatMap(record => record.sourceId ? [record.sourceId] : []);
  const preparations = await listPartnerPreparationDocumentsInScope(scope, actorId, lifecycleView,
    reviewablePartner ? { existingInternalIds } : undefined);
  const readPreparationOverlays = (rows: Array<{ contractId: string }>) => {
    if (!reviewablePartner || rows.length === 0) return Promise.resolve(new Map());
    const visible = new Set(rows.map(row => row.contractId));
    const internalIds = contextualized.flatMap(record => record.sourceId && visible.has(`partner:${record.id}`) ? [record.sourceId] : []);
    return internalIds.length ? readPartnerPreparationOverlaysInScope(scope, internalIds) : Promise.resolve(new Map());
  };
  return { partnerRecords, preparations, readPreparationOverlays };
};

export const listAccountingContracts = async (query: ListContractsQuery = {}, actor?: AccountingReadActor,
  existingScope?: AccountingReadScope, asOf = existingScope?.asOf) => {
  if (existingScope && existingScope.actorId !== (actor?.userId ?? null)) {
    throw new Error('Accounting read scope actor mismatch');
  }
  const lifecycleView = query.lifecycleView === 'inactive' || query.lifecycleView === 'pending'
    ? query.lifecycleView
    : 'active';
  const ordinaryOnly = { partnerRecords: [], preparations: [], readPreparationOverlays: async () => new Map() };
  const read = async (scope: AccountingReadScope) => {
    const partner = actor ? await measureAccountingReadPhase('partnerPopulation',
      () => readPartnerContractSources(scope, actor.userId, lifecycleView, query.view === 'reviewable')) : ordinaryOnly;
    return readAccountingContractPage(scope.database, query, lifecycleView, partner, asOf ?? scope.asOf);
  };
  if (existingScope) return read(existingScope);
  if (actor) return withAccountingReadScope(prisma, actor, read, { purpose: 'CORRECTIONS' });
  return prisma.$transaction(tx => readAccountingContractPage(tx, query, lifecycleView, ordinaryOnly, asOf), {
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000,
  });
};

const projectPartnerContractRows = (query: ListContractsQuery, lifecycleView: AccountingLifecycleView,
  { partnerRecords, preparations }: Awaited<ReturnType<typeof readPartnerContractSources>>, rowTime: Date) => {
  const projected = (lifecycleView === 'active' ? partnerRecords : [])
    .filter(record => query.view !== 'reviewable' || record.partnerContext?.caseState === 'COMMITTED')
    .map(record => partnerAccountingContractRow(record, rowTime)).filter((row): row is NonNullable<typeof row> => row !== null);
  for (const document of preparations) {
    const existing = projected.find(row => row.partnerContext === undefined ? false : (row.partnerContext as any).caseId === document.owner.caseId);
    const row: any = existing ?? partnerAccountingContractRow({ ...document, amount: new Prisma.Decimal(document.amount), receivables: [] }, rowTime);
    if (!row) continue;
    if (row.partnerContext) row.partnerContext.caseState = document.caseState;
    row.partnerCommercialStatus = document.commercialStatus;
    row.contractDate = document.contractDate ?? row.contractDate;
    row.amountKnown = document.amountKnown; row.isInactive = document.isInactive;
    row.status = ({ NOTE: 'DRAFT', DRAFT: 'PENDING_APPROVAL', CUSTOMER_SIGNED: 'APPROVED', QUOTED: 'QUOTED', FINAL: 'SIGNED', EXPIRED: 'EXPIRED', CANCELLED: 'CANCELLED' } as Record<string, string>)[document.commercialStatus];
    if (!existing) {
      row.preparationOnly = true; row.owner = document.owner;
      row.financialRecords = [];
      row.accounting.invoiceStatus = 'NONE';
      row.accounting.sourceStatus = document.commercialStatus === 'FINAL' ? 'ELIGIBLE' : 'VISIBLE_ONLY';
      row.accounting.eligibleForFinancialRecords = document.canRegister;
      row.attention = document.canRegister ? {
        priority: 3, reason: 'صورتحساب مالی هنوز آماده نشده',
        evidence: 'مدرک و مبلغ خرید سبلان در پرونده بررسی شوند.', owner: 'حسابداری',
        waitingSince: null, nextAction: 'بررسی قرارداد',
      } : null;
      row.nextBestActions = [{ kind: 'CREATE_INVOICE', labelFa: 'ایجاد پیش‌نویس صورتحساب', enabled: document.canRegister },
        { kind: 'CREATE_CORRECTION_REQUEST', labelFa: 'درخواست اصلاح', enabled: ['COMMITTED', 'VOIDED'].includes(document.caseState || '') }];
      projected.push(row);
    }
  }
  return projected.filter(row => !query.status || query.status === 'ALL' || row.status === query.status);
};

type PartnerContractRows = ReturnType<typeof projectPartnerContractRows>;
type PartnerContractSources = Awaited<ReturnType<typeof readPartnerContractSources>>;

const attachPartnerContractOverlays = async (rows: PartnerContractRows, sources: PartnerContractSources) => {
  const overlays = await sources.readPreparationOverlays(rows);
  for (const row of rows as any[]) {
    const overlay = overlays.get(row.partnerContext.caseId);
    if (!overlay) continue;
    row.partnerCommercialStatus = row.partnerContext.commercialStatus;
    row.contractDate = overlay.contractDate ?? row.contractDate;
    row.amountKnown = overlay.amountKnown;
    row.isInactive = overlay.isInactive;
  }
};

const readSqlReviewableContractPage = async (database: Prisma.TransactionClient, input: {
  settings: Awaited<ReturnType<typeof getDefaultSettings>>;
  partner: PartnerContractRows;
  partnerSources: PartnerContractSources;
  includeOrdinary: boolean;
  rowTime: Date;
  workQueue: boolean;
  page: number;
  pageSize: number;
  skip: number;
}) => {
  if (Prisma.Decimal.precision < 20 || Prisma.Decimal.rounding !== Prisma.Decimal.ROUND_HALF_UP) return null;
  const { settings, partner, includeOrdinary, rowTime, workQueue, page, pageSize, skip } = input;
  // Reuse the commercial gate for versioned Contracts. Fetch only its inputs;
  // the page query owns ranking, totals and the identities to hydrate.
  const ordinary = await measureAccountingReadPhase('ordinaryPopulation', () => includeOrdinary
    ? database.salesContract.findMany({ where: {
      partnerCaseId: null, partnerKind: null, isInactive: false, commercialFlowVersion: 1,
    }, select: {
      id: true, status: true, commercialFlowVersion: true, customerId: true, commercialRevision: true,
      salesApprovalRevision: true, customerAcceptanceRevision: true, commercialExpiresAt: true,
      firstFinancialRecordAt: true, dispatchExpiryExempt: true, customerCreditCustomerId: true,
      customerCreditRevision: true, customerCreditAmountRials: true,
    } }) : Promise.resolve([]));
  const eligibleCommercialIds = ordinary.filter(row => ordinaryFinancialActionsAllowed(row, rowTime)).map(row => row.id);
  const money = (amount: string, currency: string | undefined) => accountingAmountInRials(amount, currency).toString();
  const candidatePage = await measureAccountingReadPhase('registerRanking', () => readReviewablePage(database, {
    includeOrdinary, eligibleCommercialIds, legacyEligibleStatuses: ELIGIBLE_CONTRACT_STATUSES,
    companyTaxReady: getCompanyTaxMissingFields(settings).length === 0, now: rowTime, workQueue, skip, take: pageSize,
    partner: partner.map((row, index) => ({
      index, score: reviewableContractAttentionScore(row), priority: row.attention?.priority ?? null,
      waitingSince: row.attention?.waitingSince ?? null,
      contractAmount: money(row.accounting.totalContractAmount, row.accounting.currency),
      invoicedAmount: money(row.accounting.invoicedAmount, row.accounting.currency),
      receivedAmount: money(row.accounting.receivedAmount, row.accounting.currency),
      remainingAmount: money(row.accounting.remainingAmount, row.accounting.currency),
    })),
  }));
  if (!candidatePage.safe) return null;
  const ids = candidatePage.rows.flatMap(row => row.contractId === null ? [] : [row.contractId]);
  countAccountingReadRows('reviewableSqlPages', 1);
  countAccountingReadRows('reviewableOrdinaryRows', ids.length);
  const items = await measureAccountingReadPhase('rowHydration', async () => {
    const visiblePartner = candidatePage.rows.flatMap(row => row.partnerIndex === null ? [] : [partner[row.partnerIndex]]);
    await attachPartnerContractOverlays(visiblePartner, input.partnerSources);
    const contracts = ids.length ? await database.salesContract.findMany({
      where: { id: { in: ids } }, select: accountingContractListSelect,
    }) : [];
    const dated = await attachAccountingListDates(database, contracts);
    const hydrated = await attachAccountingCollections(dated, database);
    const byId = new Map(hydrated.map(row => [row.id, row]));
    return Promise.all(candidatePage.rows.map(row => {
      if (row.partnerIndex !== null) return partner[row.partnerIndex];
      const contract = row.contractId === null ? undefined : byId.get(row.contractId);
      if (!contract) throw new Error('Missing ordinary Accounting contract in the reviewable snapshot');
      return buildContractRow(contract, settings, false, rowTime, database);
    }));
  });
  return { items, page, pageSize, total: Number(candidatePage.total), totals: {
    contractAmount: decimalToString(candidatePage.contractAmount),
    invoicedAmount: decimalToString(candidatePage.invoicedAmount),
    receivedAmount: decimalToString(candidatePage.receivedAmount),
    remainingAmount: decimalToString(candidatePage.remainingAmount),
  } };
};

const readAccountingContractPage = async (database: Prisma.TransactionClient, query: ListContractsQuery,
  lifecycleView: AccountingLifecycleView, partnerSources: PartnerContractSources, asOf?: Date) => {
  const page = Math.max(Number(query.page) || 1, 1);
  const pageSize = Math.min(Math.max(Number(query.pageSize) || DEFAULT_PAGE_SIZE, 1), 100);
  const skip = (page - 1) * pageSize;
  const search = query.search?.trim();
  const rowTime = asOf ?? new Date();

  // Partner customer contracts are retail projections, never Accounting
  // contract sources. Exclude both ownership markers before pagination,
  // aggregation, and collection attachment so no ordinary Accounting actor can
  // infer their customer or retail economics.
  const where: Prisma.SalesContractWhereInput = { partnerCaseId: null, partnerKind: null };
  if (lifecycleView === 'inactive') where.isInactive = true;
  if (lifecycleView === 'active') where.isInactive = false;
  if (lifecycleView === 'pending') {
    const pending = await database.contractLifecycleRequest.findMany({
      where: { status: 'PENDING' },
      select: { contractId: true },
      distinct: ['contractId'],
    });
    where.id = { in: pending.map((item) => item.contractId) };
  }
  if (query.status && query.status !== 'ALL' && Object.values(ContractStatus).includes(query.status as ContractStatus)) {
    where.status = query.status as ContractStatus;
  }

  if (query.status === 'QUOTED') where.id = { in: [] };
  const reviewableView = !where.status && query.view === 'reviewable';
  const partnerItems = projectPartnerContractRows(query, lifecycleView, partnerSources, rowTime);
  let reviewableSettings: Awaited<ReturnType<typeof getDefaultSettings>> | undefined;
  if (query.view === 'reviewable') {
    const supportsSqlPage = lifecycleView === 'active' && !search && !query.dateFrom && !query.dateTo
      && (!query.status || query.status === 'ALL') && (!query.sourceStatus || query.sourceStatus === 'ALL')
      && (!query.taxStatus || query.taxStatus === 'ALL')
      && Number.isInteger(page) && Number.isInteger(pageSize) && Number.isSafeInteger(skip + pageSize);
    if (supportsSqlPage) {
      reviewableSettings = await getDefaultSettings(database);
      const includeOrdinary = query.sourceKind !== 'PARTNER_INTERNAL_RECORD';
      const result = await readSqlReviewableContractPage(database, {
        settings: reviewableSettings, includeOrdinary, partnerSources, partner: query.sourceKind === 'SALES_CONTRACT' ? [] : partnerItems,
        page, pageSize, skip, rowTime, workQueue: query.sort === 'work_queue',
      });
      if (result) return result;
      countAccountingReadRows('reviewableExactnessFallbacks', 1);
    } else {
      countAccountingReadRows('reviewableFilterFallbacks', 1);
    }
    if (query.sourceKind !== 'SALES_CONTRACT') await attachPartnerContractOverlays(partnerItems, partnerSources);
  }
  // The common unfiltered active register can aggregate its complete ordinary
  // population independently and hydrate only the prefix needed to merge the
  // requested page with authorized Partner rows. Complex filters keep the
  // existing complete-population path.
  const sqlPaged = lifecycleView === 'active' && !query.view && !search &&
    (!query.status || query.status === 'ALL') && (!query.sourceStatus || query.sourceStatus === 'ALL') &&
    (!query.taxStatus || query.taxStatus === 'ALL') && (!query.sourceKind || ['ALL', 'SALES_CONTRACT'].includes(query.sourceKind)) &&
    !query.dateFrom && !query.dateTo && (!query.sort || query.sort === 'oldest') &&
    Prisma.Decimal.precision >= 20 && Prisma.Decimal.rounding === Prisma.Decimal.ROUND_HALF_UP &&
    Number.isInteger(page) && Number.isInteger(pageSize) && Number.isSafeInteger(skip + pageSize) &&
    skip + pageSize <= 2_147_483_647;
  const orderBy: Prisma.SalesContractOrderByWithRelationInput =
    reviewableView ? { createdAt: 'desc' } :
    query.sort === 'amount_desc' ? { totalAmount: 'desc' } :
    query.sort === 'amount_asc' ? { totalAmount: 'asc' } :
    query.sort === 'oldest' ? { createdAt: 'asc' } :
    { createdAt: 'desc' };
  const stableOrderBy: Prisma.SalesContractOrderByWithRelationInput[] = [orderBy, { id: 'asc' }];

  const ordinaryRead = measureAccountingReadPhase('population', () => measureAccountingReadPhase('ordinaryPopulation', async () => {
    const aggregate = sqlPaged ? await aggregateActiveOrdinaryContracts(database) : null;
    const rows = query.sourceKind === 'PARTNER_INTERNAL_RECORD' ? [] : await database.salesContract.findMany({
      where, select: accountingContractListSelect, orderBy: stableOrderBy,
      ...(aggregate?.safe ? { take: skip + pageSize } : {}),
    });
    const prepared = sqlPaged ? await attachAccountingCollections(await attachAccountingListDates(database, rows), database) : null;
    return { rows, prepared, aggregate: aggregate?.safe ? aggregate : null };
  }));
  const [ordinary, settings] = await Promise.all([ordinaryRead, reviewableSettings ?? getDefaultSettings(database)]);
  const finishPopulation = startAccountingReadPhase('population');
  const rawContracts = ordinary.rows;
  let ordinaryAggregate = ordinary.aggregate;

  const financialStatuses = ['ELIGIBLE', 'VISIBLE_ONLY', 'NEEDS_CORRECTION', 'HAS_FINANCIAL_RECORDS',
    'NONE', ...Object.values(AccountingRecordStatus), ...Object.values(ReceivableStatus), ...Object.values(TaxSubmissionStatus)];
  const financialSearchText = normalizePersianSearchTokens(financialStatuses.join(' ')).join(' ');
  // Name/title tokens cannot come from an ISO date or an English financial
  // state. Reject those header mismatches before decompressing technical JSON.
  const headerTokens = normalizePersianSearchTokens(search).filter(token =>
    !/^[0-9tz:.+/-]+$/.test(token) && !financialSearchText.includes(token));
  const headerMatches = accountingContractSearch(headerTokens.join(' '));
  const headerCandidates = headerTokens.length ? rawContracts.filter(contract => headerMatches([
    contract.contractNumber, contract.titlePersian || contract.title || 'قرارداد فروش',
    getCustomerName(contract.customer || {}), contract.customer?.nationalCode,
    metadataObject(contract.customer?.customFields).economicCode, contract.status,
  ])) : rawContracts;
  // Review ranking and financial totals use commercial and Accounting fields.
  // Historical dates affect membership only through search and date filters.
  const pageDatesOnly = query.view === 'reviewable' && !search && !query.dateFrom && !query.dateTo;
  let populationContracts = ordinary.prepared ?? (pageDatesOnly ? headerCandidates
    : await attachAccountingListDates(database, headerCandidates));
  if (search) {
    const matches = accountingContractSearch(search);
    // Conservative prefilter: derived financial statuses are not known yet.
    // Keep every possible status as a candidate; the exact filter below still
    // decides membership after enrichment. Never discard a status/date search.
    populationContracts = populationContracts.filter(contract => {
      const date = getContractDateValue(contract);
      return matches([contract.contractNumber, contract.titlePersian || contract.title || 'قرارداد فروش',
        getCustomerName(contract.customer || {}), contract.customer?.nationalCode,
        metadataObject(contract.customer?.customFields).economicCode, contract.status,
        ...financialStatuses, ...(date ? [date.toISOString(), getTehranDateKey(date)] : [])]);
    });
  }
  let contracts = ordinary.prepared ?? await measureAccountingReadPhase('ordinaryPopulation',
    () => attachAccountingCollections(populationContracts, database));
  const finishRanking = startAccountingReadPhase('registerRanking');
  let items: any[] = await Promise.all(contracts.map((contract) => buildContractRow(contract, settings, true, rowTime, database)));
  items.push(...partnerItems);

  if (query.sourceKind === 'PARTNER_INTERNAL_RECORD') {
    items = items.filter(item => item.sourceKind === PARTNER_INTERNAL_ACCOUNTING_SOURCE);
  } else if (query.sourceKind === 'SALES_CONTRACT') {
    items = items.filter(item => item.sourceKind !== PARTNER_INTERNAL_ACCOUNTING_SOURCE);
  }

  if (search) {
    const matches = accountingContractSearch(search);
    items = items.filter((item: any) => {
      const date = item.contractDate ? new Date(item.contractDate) : null;
      const dateParts = date && !Number.isNaN(date.getTime())
        ? [date.toISOString(), getTehranDateKey(date)]
        : [];
      const haystack = [
        item.contractNumber,
        item.partnerContext?.caseNumber,
        item.partnerContext && partnerTrackingCode(item.partnerContext.caseNumber, item.partnerContext.trackingNumber),
        item.partnerContext?.customerContractNumber,
        item.partnerContext?.internalRecordNumber,
        item.partnerContext?.debtor?.displayName,
        item.titlePersian,
        item.customer?.displayName,
        item.customer?.nationalCode,
        item.customer?.economicCode,
        item.status,
        item.accounting?.sourceStatus,
        item.accounting?.invoiceStatus,
        item.accounting?.receivableStatus,
        item.accounting?.taxStatus,
        ...dateParts
      ];

      return matches(haystack);
    });
  }

  if (query.sourceStatus && query.sourceStatus !== 'ALL') {
    items = items.filter((item) => query.sourceStatus === 'HAS_FINANCIAL_RECORDS'
      ? ['ISSUED', 'POSTED'].includes(item.accounting.invoiceStatus)
      : item.accounting.sourceStatus === query.sourceStatus);
  }
  if (query.taxStatus && query.taxStatus !== 'ALL') {
    items = items.filter((item) => item.accounting.taxStatus === query.taxStatus);
  }
  if (query.dateFrom || query.dateTo) {
    const fromKey = /^\d{4}-\d{2}-\d{2}$/.test(query.dateFrom || '') ? query.dateFrom! : null;
    const toKey = /^\d{4}-\d{2}-\d{2}$/.test(query.dateTo || '') ? query.dateTo! : null;

    if (fromKey || toKey) {
      items = items.filter((item: any) => {
        if (!item.contractDate) return false;
        const date = new Date(item.contractDate);
        if (Number.isNaN(date.getTime())) return false;
        const dateKey = getTehranDateKey(date);
        if (fromKey && dateKey < fromKey) return false;
        if (toKey && dateKey > toKey) return false;
        return true;
      });
    }
  }
  if (ordinaryAggregate) {
    const partnerRows = items.filter(item => item.sourceKind === PARTNER_INTERNAL_ACCOUNTING_SOURCE);
    let partnerPrecisionSafe = true;
    const partnerBound = partnerRows.reduce((sum, item) => [
      item.accounting.totalContractAmount, item.accounting.invoicedAmount,
      item.accounting.receivedAmount, item.accounting.remainingAmount,
    ].reduce((value, amount) => {
      const normalized = accountingAmountInRials(amount, item.accounting.currency);
      if (normalized.decimalPlaces() > 2) partnerPrecisionSafe = false;
      return value.plus(normalized.abs());
    }, sum), new Prisma.Decimal(0));
    // Decimal.js uses 20 significant digits. If combined magnitudes could make
    // its sequential additions round, retain the original full-population path.
    if (!partnerPrecisionSafe || partnerBound.gte('1000000000000000')) {
      const rows = await database.salesContract.findMany({ where, select: accountingContractListSelect, orderBy: stableOrderBy });
      contracts = await attachAccountingCollections(await attachAccountingListDates(database, rows), database);
      items = [...await Promise.all(contracts.map(contract => buildContractRow(contract, settings, true, rowTime, database))), ...partnerRows];
      ordinaryAggregate = null;
    }
  }
  if (query.sort === 'work_queue') {
    items = [...items].sort((left, right) => {
      const leftPriority = left.attention?.priority ?? Number.MAX_SAFE_INTEGER;
      const rightPriority = right.attention?.priority ?? Number.MAX_SAFE_INTEGER;
      if (leftPriority !== rightPriority) return leftPriority - rightPriority;
      const leftSince = left.attention?.waitingSince ? new Date(left.attention.waitingSince).getTime() : Number.MAX_SAFE_INTEGER;
      const rightSince = right.attention?.waitingSince ? new Date(right.attention.waitingSince).getTime() : Number.MAX_SAFE_INTEGER;
      return leftSince - rightSince;
    });
  } else if (reviewableView || query.sort === 'attention') {
    items = orderReviewableContracts(items);
  } else {
    const amountInRials = (item: any) => accountingAmountInRials(item.accounting.totalContractAmount, item.accounting.currency);
    items.sort((left, right) => {
      const compared = query.sort === 'amount_desc'
        ? amountInRials(right).comparedTo(amountInRials(left))
        : query.sort === 'amount_asc'
          ? amountInRials(left).comparedTo(amountInRials(right))
          : (query.sort === 'oldest' ? 1 : -1) *
            (new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime());
      if (compared) return compared;
      const leftPartner = left.sourceKind === PARTNER_INTERNAL_ACCOUNTING_SOURCE;
      const rightPartner = right.sourceKind === PARTNER_INTERNAL_ACCOUNTING_SOURCE;
      if (leftPartner !== rightPartner) return leftPartner ? 1 : -1;
      if (!leftPartner) return 0; // SQL already ordered equal ordinary rows by id.
      return String(left.contractId).localeCompare(String(right.contractId), 'en');
    });
  }

  finishRanking();
  const partnerItemsForTotals = sqlPaged ? items.filter(item => item.sourceKind === PARTNER_INTERNAL_ACCOUNTING_SOURCE) : [];
  const total = ordinaryAggregate ? Number(ordinaryAggregate.count) + partnerItemsForTotals.length : items.length;
  const contractsById = new Map(contracts.map(contract => [contract.id, contract]));
  finishPopulation();
  const pagedItems = await measureAccountingReadPhase('rowHydration', async () => {
    const pageItems = items.slice(skip, skip + pageSize);
    if (pageDatesOnly) {
      const visibleContracts = pageItems.filter(item => item.sourceKind !== PARTNER_INTERNAL_ACCOUNTING_SOURCE)
        .map(item => contractsById.get(item.contractId));
      for (const contract of await attachAccountingListDates(database, visibleContracts)) {
        contractsById.set(contract.id, contract);
      }
    }
    return Promise.all(pageItems.map(async item => {
      const contract = item.sourceKind === PARTNER_INTERNAL_ACCOUNTING_SOURCE ? undefined : contractsById.get(item.contractId);
      if (!contract) return item;
      const full = await buildContractRow(contract, settings, false, rowTime, database);
      // Filters, ordering and totals all refer to the same summary calculation.
      return { ...full, accounting: item.accounting };
    }));
  });

  const totals = (ordinaryAggregate ? partnerItemsForTotals : items).reduce((acc, item) => ({
    contractAmount: acc.contractAmount.plus(accountingAmountInRials(item.accounting.totalContractAmount, item.accounting.currency)),
    invoicedAmount: acc.invoicedAmount.plus(accountingAmountInRials(item.accounting.invoicedAmount, item.accounting.currency)),
    receivedAmount: acc.receivedAmount.plus(accountingAmountInRials(item.accounting.receivedAmount, item.accounting.currency)),
    remainingAmount: acc.remainingAmount.plus(accountingAmountInRials(item.accounting.remainingAmount, item.accounting.currency))
  }), {
    contractAmount: new Prisma.Decimal(ordinaryAggregate?.contractAmount ?? 0),
    invoicedAmount: new Prisma.Decimal(ordinaryAggregate?.invoicedAmount ?? 0),
    receivedAmount: new Prisma.Decimal(ordinaryAggregate?.receivedAmount ?? 0),
    remainingAmount: new Prisma.Decimal(ordinaryAggregate?.remainingAmount ?? 0)
  });

  return {
    items: pagedItems,
    page,
    pageSize,
    total,
    totals: {
      contractAmount: decimalToString(totals.contractAmount),
      invoicedAmount: decimalToString(totals.invoicedAmount),
      receivedAmount: decimalToString(totals.receivedAmount),
      remainingAmount: decimalToString(totals.remainingAmount)
    }
  };
};

const getAccountingWorkspaceInScope = async (scope: AccountingReadScope, query: any = {},
  compact = false, actor?: AccountingReadActor, now = scope.asOf) => {
  const prisma = scope.database;
  const [period, contractResponse, records, receivables, payments, taxRecords, corrections, auditLogs] = await Promise.all([
    getOrCreateCurrentPeriod(now, prisma),
    listAccountingContracts({ view: 'reviewable', sort: 'work_queue', page: 1, pageSize: 12 }, actor, scope, now),
    prisma.accountingFinancialRecord.findMany({ where: scope.financial(), orderBy: { createdAt: 'desc' }, take: 8,
      ...(compact ? { select: accountingFinancialRegisterSelect } : {}) }),
    prisma.accountingReceivable.findMany({ where: scope.receivable(), orderBy: { dueDate: 'asc' }, take: 8 }),
    prisma.accountingPaymentStatus.findMany({ where: scope.payment(), orderBy: [{ checkDueDate: 'asc' }, { createdAt: 'desc' }], take: 8 }),
    prisma.accountingTaxRecord.findMany({ where: scope.tax(), orderBy: { createdAt: 'desc' }, take: 8 }),
    prisma.accountingCorrectionRequest.findMany({ where: scope.correction(), orderBy: { createdAt: 'desc' }, take: 8 }),
    prisma.accountingAuditLog.findMany({ where: scope.audit(), orderBy: { createdAt: 'desc' }, take: 8,
      ...(compact ? { select: accountingAuditRegisterSelect } : {}) })
  ]);

  const openReceivablePopulation = resolveReceivablePopulation({ view: 'open' }, now);
  const dueSoonCheckPopulation = resolvePaymentPopulation({ view: 'due-soon' }, now);
  const overdueReceivablePopulation = resolveReceivablePopulation({ view: 'open', due: 'overdue' }, now);
  const overdueCheckPopulation = resolvePaymentPopulation({ view: 'unsettled-checks', due: 'overdue' }, now);
  const unsettledCheckPopulation = resolvePaymentPopulation({ view: 'unsettled-checks' }, now);
  const actionableInvoicePopulation = resolveInvoiceCandidatePopulation({ view: 'actionable' });
  const taxAttentionPopulation = resolveTaxRecordPopulation({ view: 'needs-attention' });
  const activeCorrectionPopulation = resolveCorrectionRequestPopulation({ view: 'active' });
  const activityPopulation = resolveAccountingActivityPopulation({ view: 'last30days' }, now);
  const [openReceivables, unsettledChecks, invoiceCandidates, taxNotReady,
    openCorrections, authorizedAuditCount, activeAccountantRows] = await measureAccountingReadPhase('workspaceCounters', () => Promise.all([
    prisma.accountingReceivable.findMany({
      where: scope.receivable(receivablePopulationWhere(openReceivablePopulation) as Prisma.AccountingReceivableWhereInput),
      select: { id: true, invoiceRecordId: true, contractId: true, status: true, dueDate: true,
        remainingAmount: true, currency: true },
    }),
    prisma.accountingPaymentStatus.findMany({
      where: scope.payment(paymentPopulationWhere(unsettledCheckPopulation) as Prisma.AccountingPaymentStatusWhereInput),
      select: { id: true, receivableId: true, contractId: true, method: true, checkStatus: true,
        checkDueDate: true, amount: true, currency: true, status: true },
    }),
    prisma.accountingFinancialRecord.groupBy({
      by: ['currency'],
      where: scope.financial(invoiceCandidatePopulationWhere(actionableInvoicePopulation) as Prisma.AccountingFinancialRecordWhereInput),
      _sum: { amount: true },
      _count: { _all: true },
    }),
    prisma.accountingTaxRecord.groupBy({
      by: ['submissionStatus'],
      where: scope.tax(taxRecordPopulationWhere(taxAttentionPopulation) as Prisma.AccountingTaxRecordWhereInput),
      _count: { _all: true },
    }),
    prisma.accountingCorrectionRequest.groupBy({
      by: ['priority'],
      where: scope.correction(correctionRequestPopulationWhere(activeCorrectionPopulation) as Prisma.AccountingCorrectionRequestWhereInput),
      _count: { _all: true },
    }),
    prisma.accountingAuditLog.count({
      where: scope.audit(authorizedAuditPopulationWhere() as Prisma.AccountingAuditLogWhereInput),
    }),
    prisma.accountingAuditLog.groupBy({
      by: ['actorId'],
      where: scope.audit(accountingActivityPopulationWhere(activityPopulation) as Prisma.AccountingAuditLogWhereInput),
    }),
  ]));
  const checksDueSoon = unsettledChecks.filter(item => matchesPaymentPopulation(item, dueSoonCheckPopulation));
  const deadlineProjection = resolveAccountingDeadlines({
    receivables: openReceivables,
    checks: unsettledChecks,
  }, query, now);
  const visibleDeadlineRows = deadlineProjection.items.slice(0, 20);
  const contextualDeadlines = [
    ...(await scope.contextualize('RECEIVABLE', openReceivables.filter(row =>
      visibleDeadlineRows.some(item => item.type === 'receivable' && item.id === row.id)))).map(row => ({ type: 'receivable', row })),
    ...(await scope.contextualize('PAYMENT', unsettledChecks.filter(row =>
      visibleDeadlineRows.some(item => item.type === 'check' && item.id === row.id)))).map(row => ({ type: 'check', row })),
  ];
  const deadlineItems = await attachListContext(visibleDeadlineRows.map(item => {
    const source = contextualDeadlines.find(source => source.type === item.type && source.row.id === item.id)?.row;
    return source && 'partnerContext' in source ? { ...item, sourceKind: PARTNER_INTERNAL_ACCOUNTING_SOURCE, partnerContext: source.partnerContext } : item;
  }), prisma);
  return {
    period,
    partnerAccountingIncluded: scope.partnerAccountingIncluded,
    deadlines: {
      ...deadlineProjection,
      items: deadlineItems,
    },
    commandCenter: {
      reviewableContracts: {
        count: contractResponse.total
      },
      approvedAndSignedContractValue: contractResponse.items
        .filter((item) => ELIGIBLE_CONTRACT_STATUSES.includes(item.status))
        .reduce((sum, item) => sum.plus(item.accounting.totalContractAmount), new Prisma.Decimal(0))
        .toFixed(0),
      openReceivables: {
        count: openReceivables.length,
        ...accountingCurrencyTotals(openReceivables, item => item.remainingAmount.toString()),
        urgentCount: openReceivables.filter((item) => matchesReceivablePopulation(item, overdueReceivablePopulation)).length
      },
      checksDue: {
        count: checksDueSoon.length,
        ...accountingCurrencyTotals(checksDueSoon, item => item.amount.toString()),
        urgentCount: checksDueSoon.filter((item) => matchesPaymentPopulation(item, overdueCheckPopulation)).length
      },
      invoiceCandidates: {
        count: invoiceCandidates.reduce((sum, row) => sum + row._count._all, 0),
        ...accountingCurrencyTotals(invoiceCandidates, item => item._sum.amount?.toString() ?? '0'),
      },
      taxNotReady: {
        count: taxNotReady.reduce((sum, row) => sum + row._count._all, 0),
        urgentCount: taxNotReady.find(row => row.submissionStatus === TaxSubmissionStatus.REJECTED)?._count._all ?? 0,
      },
      correctionRequests: {
        count: openCorrections.reduce((sum, row) => sum + row._count._all, 0),
        urgentCount: openCorrections
          .filter(row => row.priority === CorrectionRequestPriority.URGENT || row.priority === CorrectionRequestPriority.HIGH)
          .reduce((sum, row) => sum + row._count._all, 0),
      },
      auditHistory: {
        count: authorizedAuditCount
      },
      accountantPerformance: {
        count: resolveActiveAccountantIds(activeAccountantRows).length
      }
    },
    queues: {
      contracts: contractResponse.items,
      invoiceCandidates: await scope.contextualize('FINANCIAL', records.filter((record) => record.kind === FinancialRecordKind.INVOICE_CANDIDATE)),
      receivables: await scope.contextualize('RECEIVABLE', receivables),
      payments: await scope.contextualize('PAYMENT', payments),
      tax: await scope.contextualize('TAX', taxRecords),
      corrections,
      audit: await scope.contextualize('AUDIT', auditLogs)
    }
  };
};

export const getAccountingWorkspace = async (query: any = {}, actor?: AccountingReadActor, asOf?: Date) =>
  withAccountingReadScope(prisma, actor, scope => getAccountingWorkspaceInScope(scope, query, false, actor, asOf ?? scope.asOf));

const accountingTrendInvoiceSelect = {
  id: true, sourceKind: true, contractId: true, status: true, amount: true, sepidarAmount: true,
  financiallyApprovedAt: true, systemInvoiceDate: true, voidedAt: true, createdAt: true,
} satisfies Prisma.AccountingFinancialRecordSelect;

const accountingTrendPaymentSelect = {
  id: true, contractId: true, receivableId: true, method: true, status: true, checkStatus: true, amount: true,
  occurredAt: true, createdAt: true, updatedAt: true, metadata: true,
} satisfies Prisma.AccountingPaymentStatusSelect;

const historicalInvoiceAuditActions = [
  'APPROVE_FINANCIAL_INVOICE', 'CREATE_INVOICE', 'CREATE_REPLACEMENT_INVOICE', 'VOID_ACCOUNTING_RECORD',
];
const historicalPaymentAuditActions = ['REGISTER_RECEIPT', 'UPDATE_CHECK_STATUS'];
const accountingTrendAuditSelect = {
  id: true, entityId: true, entityType: true, action: true, createdAt: true,
} satisfies Prisma.AccountingAuditLogSelect;


const getAccountingFinancialTrendInScope = async (scope: AccountingReadScope, requestedRange: unknown, now: Date) => {
  const prisma = scope.database;
  const range = (FINANCIAL_TREND_RANGES as readonly string[]).includes(String(requestedRange))
    ? requestedRange as FinancialTrendRange
    : '6m';
  const [invoices, payments] = await Promise.all([
    prisma.accountingFinancialRecord.findMany({
      where: scope.financial({ kind: FinancialRecordKind.INVOICE_CANDIDATE, OR: [
        { contractId: { not: null }, financiallyApprovedAt: { not: null },
          status: { in: [AccountingRecordStatus.ISSUED, AccountingRecordStatus.POSTED, AccountingRecordStatus.VOIDED] } },
        { sourceKind: PARTNER_INTERNAL_ACCOUNTING_SOURCE, financiallyApprovedAt: { not: null, lte: now } },
      ] }),
      select: accountingTrendInvoiceSelect,
    }),
    prisma.accountingPaymentStatus.findMany({
      where: scope.payment({ contractId: { not: null } }),
      select: accountingTrendPaymentSelect,
    }),
  ]);
  // Earlier movements still contribute to opening balances. Audit timestamps
  // are needed only for included ordinary rows with missing dated evidence.
  const invoiceFallbackIds = invoices.filter(row => row.contractId && (!row.systemInvoiceDate ||
    (row.status === AccountingRecordStatus.VOIDED && !row.voidedAt))).map(row => row.id);
  const paymentFallbackIds = payments.filter(row => !row.occurredAt || (row.method === 'CHECK' &&
    (row.checkStatus === 'BOUNCED' || row.checkStatus === 'RETURNED'))).map(row => row.id);
  const auditEvents = invoiceFallbackIds.length || paymentFallbackIds.length ? await prisma.accountingAuditLog.findMany({
    where: scope.audit({ OR: [
      { entityType: 'AccountingFinancialRecord', entityId: { in: invoiceFallbackIds }, action: { in: historicalInvoiceAuditActions } },
      { entityType: 'AccountingPaymentStatus', entityId: { in: paymentFallbackIds }, action: { in: historicalPaymentAuditActions } },
    ] }),
    select: accountingTrendAuditSelect,
    orderBy: { createdAt: 'asc' },
  }) : [];
  const ordinary = buildAccountingFinancialTrend({ range, now, invoices, payments,
    auditEvents: await attachAccountingTrendAuditState(prisma, auditEvents) });
  const partnerSeries = await readPartnerAccountingTrend(scope, { invoiceIds: invoices
    .filter(row => row.sourceKind === PARTNER_INTERNAL_ACCOUNTING_SOURCE).map(row => row.id),
    periods: resolveFinancialTrendPeriods(range, now), asOf: now });
  return { ...ordinary, partnerSeries };
};

export const getAccountingFinancialTrend = async (requestedRange: unknown, now?: Date, actor?: AccountingReadActor) =>
  withAccountingReadScope(prisma, actor, scope => measureAccountingReadPhase('trend',
    () => getAccountingFinancialTrendInScope(scope, requestedRange, now ?? scope.asOf)));

// The dashboard renders counts and deadlines, not the financial evidence
// bodies. Keep them available on the dedicated workspace/detail endpoints.
const compactDashboardWorkspace = (workspace: Awaited<ReturnType<typeof getAccountingWorkspaceInScope>>) => ({
  ...workspace,
  queues: {
    ...workspace.queues,
    invoiceCandidates: workspace.queues.invoiceCandidates.map(({ sourceSnapshot: _snapshot, ...row }) => row),
    audit: workspace.queues.audit.map(({ beforeState: _before, afterState: _after, ...row }) => row),
  },
});

const dashboardRevision = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

/** Transactional write-time versions avoid scans and timestamp gaps. The
 * authorized Case set binds private versions to the current actor. */
const getDashboardRevisions = async (database: Prisma.TransactionClient, actorId: string,
  allowedInternalIds: string[], query: any, range: unknown, now: Date) => {
  const scopes = ['ordinary:workspace', 'ordinary:trend',
    ...allowedInternalIds.flatMap(id => [`partner:${id}:workspace`, `partner:${id}:trend`])];
  const [versions, partnerCases] = await Promise.all([
    database.$queryRaw<Array<{ scope: string; bucket: number; revision: bigint }>>`
      SELECT scope, bucket, revision FROM accounting_dashboard_change_versions
      WHERE scope IN (${Prisma.join(scopes)})
      ORDER BY scope, bucket`,
    database.partnerSaleCase.findMany({ where: { internalRecordId: { in: allowedInternalIds } },
      select: { id: true, headRevision: true, stateRevision: true, state: true }, orderBy: { id: 'asc' } }),
  ]);
  const versionByScope = new Map<string, Array<[number, string]>>();
  for (const row of versions) {
    const buckets = versionByScope.get(row.scope) ?? [];
    buckets.push([row.bucket, row.revision.toString()]);
    versionByScope.set(row.scope, buckets);
  }
  const version = (scope: string) => versionByScope.get(scope) ?? [];
  const day = tehranAccountingDayKey(now);
  const common = [actorId, allowedInternalIds, day];
  const workspaceVersions = ['ordinary:workspace',
    ...allowedInternalIds.map(id => `partner:${id}:workspace`)].map(scope => [scope, version(scope)]);
  const trendVersions = ['ordinary:trend',
    ...allowedInternalIds.map(id => `partner:${id}:trend`)].map(scope => [scope, version(scope)]);
  return {
    access: dashboardRevision([actorId, allowedInternalIds]),
    workspace: dashboardRevision([...common, query.due ?? '', query.deadlineType ?? '',
      partnerCases, workspaceVersions]),
    trend: dashboardRevision([...common, range, partnerCases, trendVersions]),
  };
};

export const getAccountingDashboardChange = async (query: any = {}, actor: AccountingReadActor) => {
  const check = async (database: Prisma.TransactionClient) => {
    const allowedInternalIds: string[] = [];
    {
      const cases = await database.partnerSaleCase.findMany({ where: { internalRecordId: { not: null },
        customerContractId: { not: null } }, select: { id: true, internalRecordId: true }, orderBy: { id: 'asc' } });
      const decisions: AuthorizationDecisionAudit[] = [];
      const { source } = await batchAccountingCaseAuthority(database, actor.userId, cases.map(row => row.id));
      const authority = createAuditedPartnerAuthorization(database,
        { actorId: actor.userId, purpose: 'ACCOUNTING', channel: 'LIST' },
        { correlationId: randomUUID(), reason: 'بررسی تغییر دسترسی داشبورد حسابداری' },
        undefined, undefined, async decision => { decisions.push(decision); }, source);
      for (const row of cases) {
        if (row.internalRecordId && (await authority.authorize('ACCOUNTING_READ', { kind: 'CASE', id: row.id })).ok) {
          allowedInternalIds.push(row.internalRecordId);
        }
      }
      await appendAuthorizationDecisions(database, decisions);
    }
    return getDashboardRevisions(database, actor.userId, allowedInternalIds, query, query.range ?? '6m', await readAccountingSnapshotTime(database));
  };
  const revisions = await readPartnerSnapshot(prisma, check, { multiRootAuthority: false });
  return { revisions,
    accessChanged: query.accessRevision !== revisions.access,
    workspaceChanged: query.workspaceRevision !== revisions.workspace,
    trendChanged: query.trendRevision !== revisions.trend };
};

export const getAccountingDashboardWorkspace = async (query: any = {}, actor: AccountingReadActor) => {
  return withAccountingReadScope(prisma, actor, async scope => {
    const workspace = await measureAccountingReadPhase('workspace', () => getAccountingWorkspaceInScope(scope, query, true, actor));
    const revisions = await getDashboardRevisions(scope.database, actor.userId,
      scope.authorizedPartnerInternalIds, query, query.range ?? '6m', scope.asOf);
    return { workspace: compactDashboardWorkspace(workspace), revisions };
  });
};

/** Initial dashboard uses one authorization snapshot and one Partner read lock.
 * Range changes continue to use the independent financial-trend endpoint. */
export const getAccountingDashboard = async (query: any = {}, requestedRange: unknown = '6m',
  asOf?: Date, actor?: AccountingReadActor, reportFailure?: (error: unknown) => void) => {
  let workspaceCompleted = false;
  try {
    return await withAccountingReadScope(prisma, actor, async scope => {
      const now = asOf ?? scope.asOf;
      const workspace = await measureAccountingReadPhase('workspace', () => getAccountingWorkspaceInScope(scope, query, true, actor, now));
      // Creating the current period or default settings advances the workspace revision.
      const revisions = actor ? await getDashboardRevisions(scope.database, actor.userId,
        scope.authorizedPartnerInternalIds, query, requestedRange, now) : undefined;
      workspaceCompleted = true;
      try {
        const trend = await measureAccountingReadPhase('trend', () => getAccountingFinancialTrendInScope(scope, requestedRange, now));
        return { workspace: compactDashboardWorkspace(workspace), trend, trendError: false, revisions };
      } catch (error) {
        reportFailure?.(error);
        return { workspace: compactDashboardWorkspace(workspace), trend: null, trendError: true, revisions };
      }
    });
  } catch (error) {
    if (!workspaceCompleted) throw error;
    // A failed database statement may abort the shared transaction. Re-read
    // the workspace under fresh authority before returning partial content.
    reportFailure?.(error);
    return { workspace: compactDashboardWorkspace(await getAccountingWorkspace(query, actor, asOf)), trend: null, trendError: true };
  }
};

export const getAccountingContractDetail = async (contractId: string) => {
  const settings = await getDefaultSettings();
  const contract = await prisma.salesContract.findUnique({
    where: { id: contractId, AND: [{ partnerCaseId: null, partnerKind: null }] },
    include: getAccountingInclude()
  });

  if (!contract) throw new Error('Contract not found');
  const quantityPresentations = await buildAccountingQuantityPresentations(contract);
  const [enriched] = await attachAccountingCollections([contract]);
  const row = await buildContractRow(enriched, settings);
  const [financialRecords, receivables, paymentEvents, tax, auditTrail, correctionRequests, flags, lifecycleRequests, voidCases] = await Promise.all([
    prisma.accountingFinancialRecord.findMany({ where: { contractId }, include: { invoiceItems: true }, orderBy: { createdAt: 'desc' } }),
    prisma.accountingReceivable.findMany({ where: { contractId }, orderBy: { dueDate: 'asc' } }),
    prisma.accountingPaymentStatus.findMany({ where: { contractId }, orderBy: { createdAt: 'desc' } }),
    prisma.accountingTaxRecord.findMany({ where: { contractId }, orderBy: { createdAt: 'desc' } }),
    prisma.accountingAuditLog.findMany({ where: { contractId }, orderBy: { createdAt: 'desc' } }),
    prisma.accountingCorrectionRequest.findMany({ where: { contractId }, orderBy: { createdAt: 'desc' } }),
    prisma.accountingContractFlag.findMany({ where: { contractId }, orderBy: { createdAt: 'desc' } }),
    prisma.contractLifecycleRequest.findMany({ where: { contractId }, orderBy: { requestedAt: 'desc' } }),
    prisma.accountingFinancialVoidCase.findMany({ where: { contractId }, orderBy: { startedAt: 'desc' } })
  ]);
  const replacementWorkflow = buildCorrectionReplacementWorkflow(
    toRialDecimal(getContractAmount(contract), contract.currency),
    financialRecords,
    receivables,
    paymentEvents,
    tax,
    correctionRequests
  );
  const voidActors = await getActorMap(voidCases.flatMap(voidCase => [
    voidCase.startedBy,
    voidCase.cancelledBy || '',
    voidCase.completedBy || '',
  ]).concat(auditTrail.map(event => event.actorId)));
  const voidActorLabel = (actorId?: string | null) => {
    if (!actorId) return null;
    const actor = voidActors.get(actorId);
    return actor?.displayName || actor?.username || 'کاربر ثبت‌شده یا حذف‌شده';
  };
  const voidWorkflows = voidCases.flatMap(voidCase => {
    const sourceRecord = financialRecords.find(record => record.id === voidCase.sourceRecordId);
    if (!sourceRecord) return [];
    const retainedRecord = voidCase.retainedRecordId
      ? financialRecords.find(record => record.id === voidCase.retainedRecordId)
      : null;
    const linkedReceivables = receivables.filter(item => item.invoiceRecordId === sourceRecord.id);
    const linkedReceivableIds = new Set(linkedReceivables.map(item => item.id));
    const workflow = buildAccountingVoidWorkflow({
      voidCase,
      sourceRecord,
      receivables: linkedReceivables,
      payments: paymentEvents.filter(item => item.receivableId && linkedReceivableIds.has(item.receivableId)),
      taxRecords: tax.filter(item => item.invoiceRecordId === sourceRecord.id),
    });
    const events = auditTrail.filter(event => {
      if (event.entityType === 'AccountingFinancialVoidCase' && event.entityId === voidCase.id) return true;
      const stateMetadata = metadataObject(metadataObject(event.afterState).metadata);
      return stateMetadata.voidCaseId === voidCase.id;
    }).map(event => {
      return {
        id: event.id,
        action: event.action,
        occurredAt: accountingVoidAuditOccurredAt(event),
        actorName: voidActorLabel(event.actorId),
        note: event.note,
      };
    }).reverse();
    return [{
      ...workflow,
      sourceRecordLabel: sourceRecord.systemInvoiceNumber
        ? `فاکتور ${sourceRecord.systemInvoiceNumber}`
        : 'رکورد مالی بدون شماره فاکتور',
      retainedRecordLabel: retainedRecord?.systemInvoiceNumber ? `فاکتور ${retainedRecord.systemInvoiceNumber}` : null,
      startedByName: voidActorLabel(voidCase.startedBy),
      cancelledByName: voidActorLabel(voidCase.cancelledBy),
      completedByName: voidActorLabel(voidCase.completedBy),
      events,
    }];
  });
  const reviewActors = await getActorMap(flags.flatMap(flag => [
    flag.createdBy,
    flag.resolvedBy || '',
    String(metadataObject(flag.evidence).createdActorId || ''),
    String(metadataObject(flag.evidence).lastRecheckedBy || ''),
  ]));
  const reviewActorLabel = (actorId: string) => {
    const actor = reviewActors.get(actorId);
    return actor?.displayName || actor?.username || 'کاربر ثبت‌شده یا حذف‌شده';
  };

  return {
    contract: row,
    sourceSnapshot: {
      contractNumber: contract.contractNumber,
      status: contract.status,
      titlePersian: contract.titlePersian,
      totalAmount: decimalToString(toRialDecimal(getContractAmount(contract), contract.currency)),
      currency: DEFAULT_CURRENCY,
      items: contract.items.map((item) => ({
        id: item.id,
        productId: item.productId,
        productName: item.product?.namePersian || item.product?.name || item.description || 'قلم قرارداد',
        quantity: decimalToString(item.quantity),
        quantityPresentation: quantityPresentations.get(item.id) ?? null,
        unitPrice: decimalToString(toRialDecimal(item.unitPrice, contract.currency)),
        totalPrice: decimalToString(toRialDecimal(item.totalPrice, contract.currency))
      })),
      deliveries: contract.deliveries,
      salesPayments: contract.payments
    },
    financialRecords: normalizeFinancialRecords(
      financialRecords,
      toRialDecimal(getContractAmount(contract), contract.currency),
    ),
    receivables,
    paymentEvents,
    tax,
    flags,
    financialEvidenceReviewCases: flags
      .filter(isFinancialEvidenceReviewCase)
      .map(flag => presentFinancialEvidenceReviewCase(flag, reviewActorLabel)),
    auditTrail,
    correctionRequests,
    lifecycleRequests,
    replacementWorkflow,
    voidWorkflows,
    availableActions: row.nextBestActions
  };
};

const ensureEligibleContract = async (contractId: string) => {
  const contract = await prisma.salesContract.findUnique({
    where: { id: contractId },
    include: getAccountingInclude()
  });

  if (!contract) throw new Error('Contract not found');
  if (contract.partnerKind === 'PARTNER_CUSTOMER') throw new Error('حسابداری فروش همکار فقط از رکورد داخلی پرونده همکار انجام می‌شود.');
  if (!ordinaryFinancialActionsAllowed(contract)) throw new OrdinaryAccountingCommercialError();
  if (contract.isInactive) throw new Error('Inactive contracts cannot create new accounting records');
  if ((!ELIGIBLE_CONTRACT_STATUSES.includes(contract.status) && !isNewOrdinaryCommercialFlow(contract)) || !ordinaryFinancialActionsAllowed(contract)) {
    throw new Error('Only approved, signed, or printed contracts can create accounting records');
  }
  return contract;
};

const ensureContractForReceipt = async (contractId: string, receivableId?: string) => {
  const contract = await prisma.salesContract.findUnique({
    where: { id: contractId },
    include: getAccountingInclude(),
  });
  if (!contract) throw new Error('Contract not found');
  if (contract.partnerKind === 'PARTNER_CUSTOMER') throw new Error('دریافت فروش همکار فقط از دریافتنی داخلی پرونده همکار ثبت می‌شود.');
  if (!contract.isInactive) {
    if ((!ELIGIBLE_CONTRACT_STATUSES.includes(contract.status) && !isNewOrdinaryCommercialFlow(contract)) || !ordinaryFinancialActionsAllowed(contract)) {
      throw new Error('Only approved, signed, or printed contracts can create accounting records');
    }
    return contract;
  }
  if (!receivableId) throw new Error('Inactive contracts only allow settlement of an existing receivable');
  const receivable = await prisma.accountingReceivable.findFirst({
    where: {
      id: receivableId,
      contractId,
      status: { notIn: [ReceivableStatus.SETTLED, ReceivableStatus.VOIDED] },
    },
    select: { id: true },
  });
  if (!receivable) throw new Error('No open receivable was found for settlement on this inactive contract');
  return contract;
};

export class AccountingVoidBlockedError extends Error {
  constructor(
    message: string,
    public readonly workflow?: ReturnType<typeof buildAccountingVoidWorkflow>,
    public readonly actionUrl?: string,
    public readonly status = 409,
  ) {
    super(message);
    this.name = 'AccountingVoidBlockedError';
  }
}

const accountingVoidInputError = (message: string, actionUrl?: string) =>
  new AccountingVoidBlockedError(message, undefined, actionUrl, 400);

const lockAccountingContract = async (tx: Prisma.TransactionClient, contractId?: string | null) => {
  if (!contractId) return;
  await tx.$queryRaw`SELECT 1::int AS "locked"
    FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`accounting-void:${contractId}`}, 0))) AS acquired`;
  await tx.$queryRaw(Prisma.sql`SELECT id FROM sales_contracts WHERE id = ${contractId} FOR UPDATE`);
};

const blockNewActivityForOpenVoidCase = async (tx: Prisma.TransactionClient, invoiceRecordId: string) => {
  const openCase = await tx.accountingFinancialVoidCase.findFirst({ where: {
    sourceRecordId: invoiceRecordId,
    status: AccountingVoidCaseStatus.OPEN,
  }, orderBy: { startedAt: 'desc' } });
  if (openCase) throw new AccountingVoidBlockedError(
    'این زنجیره در حال ابطال است و فعالیت مالی جدید نمی‌پذیرد. مدیر حسابداری باید مراحل پرونده ابطال را ادامه دهد.', undefined,
    `/dashboard/accounting/contracts/${openCase.contractId}#financial-void-cases`,
  );
};

const requiredAccountingEffectiveAt = (value: string | undefined, actionUrl?: string) => {
  if (!value) throw accountingVoidInputError('تاریخ مؤثر را وارد کنید.', actionUrl);
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw accountingVoidInputError('تاریخ مؤثر معتبر نیست؛ تاریخ را دوباره انتخاب کنید.', actionUrl);
  return parsed;
};

const loadAccountingVoidWorkflow = async (
  tx: Prisma.TransactionClient | PrismaClient,
  voidCase: {
    id: string; status: AccountingVoidCaseStatus; sourceRecordId: string; reasonKind: AccountingVoidReasonKind;
    reason: string; effectiveAt: Date; retainedRecordId: string | null; startedBy: string; startedAt: Date;
    cancelledBy: string | null; cancelledAt: Date | null; cancellationReason: string | null;
    completedBy: string | null; completedAt: Date | null;
  },
) => {
  const sourceRecord = await tx.accountingFinancialRecord.findUnique({ where: { id: voidCase.sourceRecordId } });
  if (!sourceRecord) throw new Error('رکورد مالی پرونده ابطال پیدا نشد.');
  const receivables = await tx.accountingReceivable.findMany({ where: { invoiceRecordId: sourceRecord.id } });
  const payments = receivables.length ? await tx.accountingPaymentStatus.findMany({
    where: { receivableId: { in: receivables.map(item => item.id) } }, orderBy: { createdAt: 'asc' },
  }) : [];
  const taxRecords = await tx.accountingTaxRecord.findMany({ where: { invoiceRecordId: sourceRecord.id } });
  return buildAccountingVoidWorkflow({ voidCase, sourceRecord, receivables, payments, taxRecords });
};

const startAccountingVoidCase = async (command: AccountingActionRequest, actor: Actor) => {
  const sourceRecordId = command.recordId || command.invoiceId;
  if (!sourceRecordId) throw accountingVoidInputError('رکورد مالی را انتخاب کنید و دوباره «شروع ابطال» را بزنید.', '/dashboard/accounting/invoice-candidates');
  const reasonKind = command.reasonKind && command.reasonKind in AccountingVoidReasonKind
    ? AccountingVoidReasonKind[command.reasonKind]
    : AccountingVoidReasonKind.OTHER;
  const reason = String(command.reason || command.note || '').trim();
  const effectiveAt = requiredAccountingEffectiveAt(command.effectiveAt || command.occurredAt, '/dashboard/accounting/invoice-candidates');
  const result = await prisma.$transaction(async tx => {
    let sourceRecord = await tx.accountingFinancialRecord.findUnique({ where: { id: sourceRecordId } });
    if (!sourceRecord) throw accountingVoidInputError('رکورد مالی پیدا نشد. فهرست رکوردهای مالی را تازه‌سازی و دوباره انتخاب کنید.', '/dashboard/accounting/invoice-candidates');
    const partner = await lockPartnerFinancialVoidSource(tx, sourceRecordId, actor.userId, command.correlationId || randomUUID());
    await lockAccountingContract(tx, partner?.contractId ?? sourceRecord.contractId);
    sourceRecord = await tx.accountingFinancialRecord.findUnique({ where: { id: sourceRecordId } });
    if (!sourceRecord) throw accountingVoidInputError('رکورد مالی پیدا نشد. فهرست رکوردهای مالی را تازه‌سازی و دوباره انتخاب کنید.', '/dashboard/accounting/invoice-candidates');
    const retainedRecord = command.retainedRecordId ? await tx.accountingFinancialRecord.findUnique({
      where: { id: command.retainedRecordId },
    }) : null;
    try {
      if (partner && retainedRecord && (retainedRecord.sourceKind !== sourceRecord.sourceKind || retainedRecord.sourceId !== sourceRecord.sourceId)) {
        throw new Error('فاکتور باقی‌مانده باید از همان سند داخلی همکار باشد.');
      }
      if (partner && retainedRecord) await readPartnerInvoiceSource(tx, retainedRecord, partner.caseId);
      validateAccountingVoidCaseStart({ sourceRecord: partner ? { ...sourceRecord, contractId: partner.contractId } : sourceRecord,
        retainedRecord: partner && retainedRecord ? { ...retainedRecord, contractId: partner.contractId } : retainedRecord,
        reasonKind, reason, effectiveAt, now: new Date() });
    } catch (error) {
      throw accountingVoidInputError(
        error instanceof Error ? error.message : 'اطلاعات شروع ابطال کامل نیست. موارد فرم را بررسی کنید.',
        `/dashboard/accounting/contracts/${sourceRecord.contractId}`,
      );
    }
    if (retainedRecord && await tx.accountingFinancialVoidCase.findFirst({ where: {
      sourceRecordId: retainedRecord.id,
      status: AccountingVoidCaseStatus.OPEN,
    } })) {
      throw accountingVoidInputError('فاکتور معتبر باقی‌مانده خودش پرونده ابطال باز دارد؛ فاکتور دیگری انتخاب کنید.',
        `/dashboard/accounting/contracts/${sourceRecord.contractId}`);
    }
    const existing = await tx.accountingFinancialVoidCase.findFirst({
      where: { sourceRecordId, status: AccountingVoidCaseStatus.OPEN }, orderBy: { startedAt: 'desc' },
    });
    if (existing) return existing;
    const created = await tx.accountingFinancialVoidCase.create({ data: {
      contractId: partner?.contractId ?? sourceRecord.contractId!, sourceRecordId, retainedRecordId: retainedRecord?.id,
      reasonKind, reason, effectiveAt, startedBy: actor.userId,
      metadata: { idempotencyKey: command.idempotencyKey || null, ...(partner ? { partnerCaseId: partner.caseId } : {}) },
    } });
    await audit(tx, { action: 'START_ACCOUNTING_VOID_CASE', actorId: actor.userId,
      contractId: created.contractId, recordId: sourceRecordId, entityType: 'AccountingFinancialVoidCase',
      entityId: created.id, afterState: toJsonValue(created), note: reason });
    return created;
  });
  const workflow = await loadAccountingVoidWorkflow(prisma, result);
  return actionResponse('APPLIED', 'پرونده ابطال ایجاد شد. اقدام بعدی را از راهنمای پرونده انجام دهید.', {
    contractId: result.contractId, financialRecordIds: [result.sourceRecordId], voidCaseIds: [result.id], workflow,
  });
};

const cancelAccountingVoidCase = async (command: AccountingActionRequest, actor: Actor) => {
  if (!command.voidCaseId) throw accountingVoidInputError('پرونده ابطال را از صفحه قرارداد انتخاب کنید.');
  const reason = String(command.cancellationReason || command.reason || command.note || '').trim();
  if (!reason) throw accountingVoidInputError('دلیل لغو پرونده ابطال را وارد کنید.');
  const result = await prisma.$transaction(async tx => {
    let before = await tx.accountingFinancialVoidCase.findUnique({ where: { id: command.voidCaseId } });
    if (!before) throw accountingVoidInputError('پرونده ابطال پیدا نشد. صفحه قرارداد را تازه‌سازی کنید.');
    const partner = before.sourceRecordId ? await lockPartnerFinancialVoidSource(tx, before.sourceRecordId, actor.userId, command.correlationId || randomUUID()) : null;
    await lockAccountingContract(tx, partner?.contractId ?? before.contractId);
    before = await tx.accountingFinancialVoidCase.findUnique({ where: { id: command.voidCaseId } });
    if (!before) throw accountingVoidInputError('پرونده ابطال پیدا نشد. صفحه قرارداد را تازه‌سازی کنید.');
    if (before.status === AccountingVoidCaseStatus.CANCELLED) return before;
    if (before.status !== AccountingVoidCaseStatus.OPEN) throw new Error('این پرونده ابطال دیگر قابل لغو نیست.');
    const workflow = await loadAccountingVoidWorkflow(tx, before);
    if (!workflow.canCancel) throw new AccountingVoidBlockedError(
      'این پرونده پس از اولین تغییر مالی قابل لغو نیست؛ مراحل باقی‌مانده را کامل کنید.', workflow,
      `/dashboard/accounting/contracts/${before.contractId}#financial-void-cases`,
    );
    const updated = await tx.accountingFinancialVoidCase.update({ where: { id: before.id }, data: {
      status: AccountingVoidCaseStatus.CANCELLED, cancelledBy: actor.userId, cancelledAt: new Date(), cancellationReason: reason,
    } });
    await audit(tx, { action: 'CANCEL_ACCOUNTING_VOID_CASE', actorId: actor.userId, contractId: before.contractId,
      recordId: before.sourceRecordId, entityType: 'AccountingFinancialVoidCase', entityId: before.id,
      beforeState: toJsonValue(before), afterState: toJsonValue(updated), note: reason });
    return updated;
  });
  return actionResponse('APPLIED', 'پرونده ابطال لغو شد و در تاریخچه باقی ماند.', {
    contractId: result.contractId, financialRecordIds: [result.sourceRecordId], voidCaseIds: [result.id],
  });
};

export const executeAccountingAction = async (
  command: AccountingActionRequest,
  actor: Actor,
  notificationHook?: AccountingActionNotificationHook,
) => {
  const partnerCollection = await executePartnerCollectionAction(prisma, command, actor);
  if (partnerCollection) return actionResponse('APPLIED', 'گردش دریافت حساب همکار ثبت شد',
    { paymentEventIds: [partnerCollection.paymentEventId] });
  const period = command.periodId
    ? await prisma.accountingPeriod.findUnique({ where: { id: command.periodId } })
    : await getOrCreateCurrentPeriod();

  if (!period) throw new Error('Accounting period not found');

  switch (command.kind) {
    case 'START_ACCOUNTING_VOID_CASE':
      return startAccountingVoidCase(command, actor);
    case 'CANCEL_ACCOUNTING_VOID_CASE':
      return cancelAccountingVoidCase(command, actor);
    case 'CREATE_INVOICE':
      return createInvoiceCandidate(command, actor, period.id, notificationHook);
    case 'SAVE_INVOICE_DRAFT':
      return saveInvoiceDraft(command, actor);
    case 'CREATE_REPLACEMENT_INVOICE':
      return createReplacementInvoiceCandidate(command, actor, period.id, notificationHook);
    case 'CREATE_RECEIVABLE':
      return createReceivable(command, actor, period.id, notificationHook);
    case 'APPROVE_FINANCIAL_INVOICE':
      return approveFinancialInvoice(command, actor, notificationHook);
    case 'REGISTER_RECEIPT':
      return registerReceipt(command, actor, notificationHook);
    case 'REVERSE_RECEIPT':
      return reverseReceipt(command, actor);
    case 'UPDATE_CHECK_STATUS':
      return updateCheckStatus(command, actor);
    case 'MARK_TAX_READY':
      return markTaxReady(command, actor);
    case 'TRACK_TAX_SUBMISSION':
      return trackTaxSubmission(command, actor);
    case 'RESOLVE_TAX_FOR_VOID':
      return resolveTaxForVoid(command, actor);
    case 'REQUEST_CORRECTION':
      throw new Error('DUTY_LEGACY_ACCOUNTING_CORRECTION_WRITER_RETIRED');
    case 'APPROVE_CORRECTION_FOR_SALES_EDIT':
      return approveCorrectionForSalesEdit(command, actor, notificationHook);
    case 'DECLINE_CORRECTION':
      return declineCorrectionRequest(command, actor);
    case 'RESOLVE_CORRECTION':
      return resolveCorrectionRequest(command, actor);
    case 'FLAG_CONTRACT':
      return flagContract(command, actor);
    case 'RESOLVE_CONTRACT_FLAG':
      return closeContractFlag(command, actor, AccountingFlagStatus.RESOLVED);
    case 'CANCEL_CONTRACT_FLAG':
      return closeContractFlag(command, actor, AccountingFlagStatus.CANCELLED);
    case 'RECHECK_FINANCIAL_EVIDENCE_REVIEW':
      return recheckFinancialEvidenceReviewCase(command, actor);
    case 'VOID_ACCOUNTING_RECORD':
      return voidAccountingRecord(command, actor);
    case 'VOID_ACCOUNTING_RECEIVABLE':
      return voidAccountingReceivable(command, actor);
    case 'DELETE_DRAFT_ACCOUNTING_RECORD':
      return deleteDraftAccountingRecord(command, actor);
    default:
      throw new Error(`Unsupported accounting action: ${command.kind}`);
  }
};

const saveInvoiceDraft = async (command: AccountingActionRequest, actor: Actor) => {
  const invoiceId = command.invoiceId || command.recordId;
  if (!invoiceId) throw new Error('invoiceId is required');
  const fields = [command.systemInvoiceNumber, command.systemInvoiceDate, command.sepidarAmount,
    command.externalReference, command.downstreamNote];
  if (fields.some(value => value != null && typeof value !== 'string' && typeof value !== 'number')) throw new Error('Invalid draft details');
  if (fields.some((value, index) => String(value ?? '').length > [200, 30, 100, 500, 2000][index])) throw new Error('Draft detail is too long');
  const draftDetails = {
    systemInvoiceNumber: String(command.systemInvoiceNumber ?? ''),
    systemInvoiceDate: String(command.systemInvoiceDate ?? ''),
    sepidarAmount: String(command.sepidarAmount ?? ''),
    externalReference: String(command.externalReference ?? ''),
    downstreamNote: String(command.downstreamNote ?? ''),
  };
  const record = await prisma.$transaction(async tx => {
    await lockFinancialApprovalRecord(tx, invoiceId);
    const before = await tx.accountingFinancialRecord.findUnique({ where: { id: invoiceId } });
    if (!before || before.kind !== FinancialRecordKind.INVOICE_CANDIDATE || before.status !== AccountingRecordStatus.DRAFT || before.financiallyApprovedAt || before.sourceKind !== AccountingSourceKind.SALES_CONTRACT) throw new Error('Editable invoice draft not found');
    if (hasConflictingPartnerAccountingEvidence(before)) throw new Error('Invoice source requires review');
    const after = await tx.accountingFinancialRecord.update({ where: { id: invoiceId }, data: {
      metadata: toJsonValue({ ...metadataObject(before.metadata), draftDetails }),
    } });
    await audit(tx, { action: 'SAVE_INVOICE_DRAFT', actorId: actor.userId, contractId: before.contractId,
      recordId: before.id, entityType: 'AccountingFinancialRecord', entityId: before.id,
      beforeState: toJsonValue(before), afterState: toJsonValue(after) });
    return after;
  });
  return actionResponse('APPLIED', 'اطلاعات پیش‌نویس ذخیره شد', { contractId: record.contractId || undefined, financialRecordIds: [record.id] });
};

async function runFinancialRecordTransaction<T>(
  work: (tx: Prisma.TransactionClient) => Promise<T>,
  options?: { timeout: number; isolationLevel?: Prisma.TransactionIsolationLevel },
): Promise<T> {
  const run = () => observeInteractiveWrite<T>(execute => prisma.$transaction(execute, options), work);
  try {
    return await run();
  } catch (error) {
    // Dashboard revision buckets are shared across contracts. Retry only after
    // PostgreSQL has rolled back a transaction that lost a lock conflict.
    if (!(error instanceof Prisma.PrismaClientKnownRequestError)
      || (error.code !== 'P2034' && !(error.code === 'P2010' && error.meta?.code === '40P01'))) throw error;
    return run();
  }
}

const createInvoiceCandidate = async (command: AccountingActionRequest, actor: Actor, periodId: string, notificationHook?: AccountingActionNotificationHook) => {
  if (!command.contractId) throw new Error('contractId is required');
  const contractId = command.contractId;
  const contract = await measureAccountingReadPhase('draftSource', () => ensureEligibleContract(contractId));
  const settings = await getDefaultSettings();
  const idempotencyKey = command.idempotencyKey || `invoice-candidate:${contract.id}:${command.mode || 'FROM_CONTRACT_TOTAL'}`;
  const existing = await prisma.accountingFinancialRecord.findUnique({
    where: { idempotencyKey },
    select: { id: true, contractId: true },
  });
  if (existing) {
    if (existing.contractId !== contract.id) throw new Error('Invoice idempotency key belongs to another contract');
    return actionResponse('APPLIED', 'پیش‌نویس صورتحساب قبلا ایجاد شده است', { financialRecordIds: [existing.id], contractId: contract.id });
  }

  const selectedItems = command.mode === 'FROM_SELECTED_ITEMS' && command.selectedContractItemIds?.length
    ? contract.items.filter((item) => command.selectedContractItemIds!.includes(item.id))
    : contract.items;
  const amount = command.mode === 'FROM_SELECTED_ITEMS'
    ? command.amount != null
      ? toDecimal(command.amount)
      : selectedItems.reduce((sum, item) => sum.plus(toRialDecimal(item.totalPrice, contract.currency)), new Prisma.Decimal(0))
    : toRialDecimal(getContractAmount(contract), contract.currency);
  const missingFields = getTaxMissingFields(contract, settings);
  const vatRate = settings.defaultVatRate || new Prisma.Decimal(0);
  const vatAmount = amount.mul(vatRate).div(100);
  const sourceSnapshot = toJsonValue(buildAccountingContractSourceSnapshot(contract));

  const record = await measureAccountingReadPhase('draftTransaction', () => runFinancialRecordTransaction(async (tx) => {
    await measureAccountingReadPhase('draftLockAndEligibility', () =>
      assertOrdinaryAccountingCommercialGate(tx, contract.id, 'CREATE_INVOICE', contract.commercialRevision));
    // The commercial gate holds the contract row lock. Check again under that
    // lock so retries with different identities cannot create another full draft.
    const replay = await measureAccountingReadPhase('draftReplay', () => tx.accountingFinancialRecord.findUnique({
      where: { idempotencyKey },
      select: { id: true, contractId: true },
    }));
    if (replay) {
      if (replay.contractId !== contract.id) throw new Error('Invoice idempotency key belongs to another contract');
      return replay;
    }
    if (!command.mode || command.mode === 'FROM_CONTRACT_TOTAL') {
      const draft = await measureAccountingReadPhase('draftReplay', () => tx.accountingFinancialRecord.findFirst({
        where: {
          contractId: contract.id, kind: FinancialRecordKind.INVOICE_CANDIDATE,
          status: AccountingRecordStatus.DRAFT, sourceKind: AccountingSourceKind.SALES_CONTRACT,
          metadata: { path: ['mode'], equals: 'FROM_CONTRACT_TOTAL' },
        },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      }));
      if (draft) return draft;
    }
    const invoice = await measureAccountingReadPhase('draftInvoiceInsert', () => tx.accountingFinancialRecord.create({
      data: {
        kind: FinancialRecordKind.INVOICE_CANDIDATE,
        status: AccountingRecordStatus.DRAFT,
        sourceKind: AccountingSourceKind.SALES_CONTRACT,
        sourceId: contract.id,
        contractId: contract.id,
        customerId: contract.customerId,
        periodId,
        amount,
        currency: DEFAULT_CURRENCY,
        sourceSnapshot,
        metadata: {
          mode: command.mode || 'FROM_CONTRACT_TOTAL',
          issueDate: command.issueDate || new Date().toISOString(),
          dueDate: command.dueDate || addDays(new Date(), settings.defaultInvoiceDueDays).toISOString()
        },
        idempotencyKey,
        createdBy: actor.userId
      }
    }));

    if (selectedItems.length > 0) {
      await measureAccountingReadPhase('draftLineInsert', () => tx.accountingInvoiceCandidateItem.createMany({
        data: selectedItems.map((item) => ({
          invoiceId: invoice.id,
          contractItemId: item.id,
          productId: item.productId,
          description: item.product?.namePersian || item.description || 'قلم قرارداد',
          quantity: item.quantity,
          unitPrice: toRialDecimal(item.unitPrice, contract.currency),
          totalPrice: toRialDecimal(item.totalPrice, contract.currency),
          taxRate: vatRate
        }))
      }));
    }

    await measureAccountingReadPhase('draftTaxInsert', () => tx.accountingTaxRecord.create({
      data: {
        invoiceRecordId: invoice.id,
        contractId: contract.id,
        readinessStatus: missingFields.length ? TaxReadinessStatus.MISSING_DATA : TaxReadinessStatus.READY,
        submissionStatus: missingFields.length ? TaxSubmissionStatus.NOT_READY : TaxSubmissionStatus.READY,
        taxableAmount: amount,
        vatRate,
        vatAmount,
        missingFields,
        createdBy: actor.userId
      }
    }));

    await measureAccountingReadPhase('draftAudit', () => audit(tx, {
      action: 'CREATE_INVOICE',
      actorId: actor.userId,
      contractId: contract.id,
      recordId: invoice.id,
      entityType: 'AccountingFinancialRecord',
      entityId: invoice.id,
      afterState: toJsonValue(invoice),
      note: command.note || null
    }));

    await measureAccountingReadPhase('draftNotification', () =>
      publishAccountingActionWithinTransaction(notificationHook, tx, command.kind, contract, invoice.id));
    return invoice;
  }));

  return actionResponse('APPLIED', 'پیش‌نویس صورتحساب ایجاد شد', { contractId: contract.id, financialRecordIds: [record.id] });
};

const createReplacementInvoiceCandidate = async (command: AccountingActionRequest, actor: Actor, periodId: string, notificationHook?: AccountingActionNotificationHook) => {
  if (!command.contractId) throw new Error('contractId is required');
  if (!command.correctionRequestId) throw new Error('correctionRequestId is required');
  if (!command.replacesRecordId) throw new Error('replacesRecordId is required');

  const contract = await ensureEligibleContract(command.contractId);
  const settings = await getDefaultSettings();
  const amount = toRialDecimal(getContractAmount(contract), contract.currency);
  const idempotencyKey = command.idempotencyKey || `replacement-invoice:${contract.id}:${command.correctionRequestId}`;
  const existing = await prisma.accountingFinancialRecord.findUnique({
    where: { idempotencyKey },
    select: { id: true },
  });
  if (existing) return actionResponse('APPLIED', 'Replacement invoice draft already exists', { financialRecordIds: [existing.id], contractId: contract.id });

  const correction = await prisma.accountingCorrectionRequest.findUnique({ where: { id: command.correctionRequestId } });
  if (!correction || correction.contractId !== contract.id) throw new Error('Correction request not found for this contract');
  if (correction.status !== CorrectionRequestStatus.SALES_EDITED) {
    throw new Error('Replacement invoices can only be created after sales saves the correction');
  }

  const sourceRecord = await prisma.accountingFinancialRecord.findUnique({
    where: { id: command.replacesRecordId },
    select: { id: true, contractId: true, financiallyApprovedAt: true, status: true, amount: true },
  });
  if (!sourceRecord || sourceRecord.contractId !== contract.id) throw new Error('Source financial record not found for this contract');
  if (!sourceRecord.financiallyApprovedAt) throw new Error('Replacement requires a financially approved source invoice');
  if (sourceRecord.status !== AccountingRecordStatus.VOIDED) throw new Error('Source invoice must be voided before creating a replacement');
  if (amountsEqual(toDecimal(sourceRecord.amount), amount)) {
    throw new Error('Replacement invoice is not required because the corrected amount did not change');
  }

  const duplicateReplacement = await prisma.accountingFinancialRecord.findFirst({
    where: {
      contractId: contract.id,
      kind: FinancialRecordKind.INVOICE_CANDIDATE,
      metadata: {
        path: ['correctionRequestId'],
        equals: correction.id
      }
    },
    select: { id: true },
  });
  if (duplicateReplacement) {
    return actionResponse('APPLIED', 'Replacement invoice draft already exists', { financialRecordIds: [duplicateReplacement.id], contractId: contract.id });
  }

  const missingFields = getTaxMissingFields(contract, settings);
  const vatRate = settings.defaultVatRate || new Prisma.Decimal(0);
  const vatAmount = amount.mul(vatRate).div(100);
  const sourceSnapshot = toJsonValue(buildAccountingContractSourceSnapshot(contract));

  const record = await runFinancialRecordTransaction(async (tx) => {
    await assertOrdinaryAccountingCommercialGate(tx, contract.id, 'CREATE_REPLACEMENT_INVOICE', contract.commercialRevision);
    const invoice = await tx.accountingFinancialRecord.create({
      data: {
        kind: FinancialRecordKind.INVOICE_CANDIDATE,
        status: AccountingRecordStatus.DRAFT,
        sourceKind: AccountingSourceKind.SALES_CONTRACT,
        sourceId: contract.id,
        contractId: contract.id,
        customerId: contract.customerId,
        periodId,
        amount,
        currency: DEFAULT_CURRENCY,
        sourceSnapshot,
        metadata: {
          mode: 'REPLACEMENT_AFTER_CORRECTION',
          correctionRequestId: correction.id,
          replacesRecordId: sourceRecord.id,
          replacementReason: command.reason || command.note || correction.accountantNote,
          correctedContractAmount: decimalToString(amount),
          originalApprovedAmount: decimalToString(sourceRecord.amount),
          issueDate: command.issueDate || new Date().toISOString(),
          dueDate: command.dueDate || addDays(new Date(), settings.defaultInvoiceDueDays).toISOString()
        },
        idempotencyKey,
        createdBy: actor.userId
      }
    });

    if (contract.items.length > 0) {
      await tx.accountingInvoiceCandidateItem.createMany({
        data: contract.items.map((item) => ({
          invoiceId: invoice.id,
          contractItemId: item.id,
          productId: item.productId,
          description: item.product?.namePersian || item.description || 'Contract item',
          quantity: item.quantity,
          unitPrice: toRialDecimal(item.unitPrice, contract.currency),
          totalPrice: toRialDecimal(item.totalPrice, contract.currency),
          taxRate: vatRate
        }))
      });
    }

    await tx.accountingTaxRecord.create({
      data: {
        invoiceRecordId: invoice.id,
        contractId: contract.id,
        readinessStatus: missingFields.length ? TaxReadinessStatus.MISSING_DATA : TaxReadinessStatus.READY,
        submissionStatus: missingFields.length ? TaxSubmissionStatus.NOT_READY : TaxSubmissionStatus.READY,
        taxableAmount: amount,
        vatRate,
        vatAmount,
        missingFields,
        createdBy: actor.userId
      }
    });

    await audit(tx, {
      action: 'CREATE_REPLACEMENT_INVOICE',
      actorId: actor.userId,
      contractId: contract.id,
      recordId: invoice.id,
      entityType: 'AccountingFinancialRecord',
      entityId: invoice.id,
      afterState: toJsonValue(invoice),
      note: command.note || null
    });

    await publishAccountingActionWithinTransaction(notificationHook, tx, command.kind, contract, invoice.id);
    return invoice;
  });

  return actionResponse('APPLIED', 'Replacement invoice draft created', { contractId: contract.id, financialRecordIds: [record.id] });
};

const approveFinancialInvoice = async (command: AccountingActionRequest, actor: Actor, notificationHook?: AccountingActionNotificationHook) => {
  const invoiceId = command.invoiceId || command.recordId;
  if (!invoiceId) throw new Error('invoiceId is required');
  const approvalIdempotencyKey = String(command.idempotencyKey || '').trim();
  const approvalCorrelationId = String(command.correlationId || '').trim();
  if (!approvalIdempotencyKey || !approvalCorrelationId) throw new Error('Financial approval idempotency and correlation identities are required');
  const approvalAuthority = actor.effectiveAuthority;
  if (!approvalAuthority?.workspace || !approvalAuthority.workspacePermission || !approvalAuthority.featurePermission) {
    throw new Error('Financial approval effective authority is required');
  }
  const approvalAuthorityEvidence = { actorRole: approvalAuthority.actorRole, workspace: approvalAuthority.workspace,
    workspacePermission: approvalAuthority.workspacePermission, feature: approvalAuthority.feature,
    featurePermission: approvalAuthority.featurePermission } as const;

  const systemInvoiceNumber = normalizeDigits(command.systemInvoiceNumber || '').trim();
  if (!systemInvoiceNumber) throw new Error('System invoice number is required');
  const systemInvoiceDate = validateSystemInvoiceDate(command.systemInvoiceDate);
  const sepidarAmount = toDecimal(command.sepidarAmount);
  if (sepidarAmount.lte(0)) throw new Error('Sepidar amount is required');

  const runFinancialApprovalTransaction = createFinancialApprovalTransactionRunner(prisma, () => true);
  const result = await runFinancialApprovalTransaction(async (tx) => {
    let partnerCommand: { actorId: string; operation: string; targetScope: string; key: string; payloadHash: string } | undefined;
    let partnerAuthorization: PartnerFinancialApprovalAuthorization | undefined;
    const unlockedSource = await tx.accountingFinancialRecord.findUnique({ where: { id: invoiceId } });
    if (unlockedSource?.sourceKind !== PARTNER_INTERNAL_ACCOUNTING_SOURCE &&
        hasConflictingPartnerAccountingEvidence(unlockedSource)) {
      throw new PartnerAccountingCommandError('INTEGRITY_CONFLICT', 'منبع صورتحساب همکار معتبر نیست؛ بررسی پرونده در حسابداری لازم است.');
    }
    if (unlockedSource?.sourceKind === PARTNER_INTERNAL_ACCOUNTING_SOURCE) {
      const decision = await authorizePartnerFinancialApproval(tx, unlockedSource, { actorId: actor.userId,
        correlationId: approvalCorrelationId, downstreamNote: command.downstreamNote || command.note });
      if (!decision.ok) return { partnerDenied: true as const };
      partnerAuthorization = decision.value;
      const { correlationId: _correlationId, ...payload } = command;
      partnerCommand = { actorId: actor.userId, operation: 'ACCOUNTING_APPROVE_FINANCIAL_INVOICE', targetScope: invoiceId,
        key: approvalIdempotencyKey, payloadHash: await canonicalHash(payload) };
      const previous = await tx.partnerCommandOutcome.findUnique({ where: { actorId_operation_targetScope_key: {
        actorId: partnerCommand.actorId, operation: partnerCommand.operation, targetScope: partnerCommand.targetScope, key: partnerCommand.key,
      } } });
      if (previous) {
        if (previous.payloadHash !== partnerCommand.payloadHash || metadataObject(previous.outcome).invoiceId !== invoiceId) {
          throw new PartnerAccountingCommandError('IDEMPOTENCY_CONFLICT', 'این درخواست تأیید قبلاً با اطلاعات دیگری ثبت شده است؛ صفحه را تازه کنید.');
        }
        return unlockedSource;
      }
    }
    await lockFinancialApprovalRecord(tx, invoiceId);
    let before = await tx.accountingFinancialRecord.findUnique({ where: { id: invoiceId } });
    if (!before) throw new Error('Invoice record not found');
    let ordinaryReceipt: { actorId: string; idempotencyKey: string; payloadHash: string } | undefined;
    if (before.sourceKind !== PARTNER_INTERNAL_ACCOUNTING_SOURCE) {
      const { correlationId: _correlationId, ...payload } = command;
      ordinaryReceipt = { actorId: actor.userId, idempotencyKey: approvalIdempotencyKey,
        payloadHash: await canonicalHash(payload) };
      const previous = await tx.accountingFinancialApprovalReceipt.findUnique({ where: { financialRecordId: invoiceId } });
      if (previous && previous.actorId === ordinaryReceipt.actorId && previous.idempotencyKey === ordinaryReceipt.idempotencyKey) {
        if (previous.payloadHash !== ordinaryReceipt.payloadHash) {
          throw accountingVoidInputError('این درخواست تأیید قبلاً با اطلاعات دیگری ثبت شده است؛ صفحه را تازه کنید.');
        }
        return { ordinaryResponse: previous.response as ReturnType<typeof actionResponse> };
      }
    }
    if (before.kind !== FinancialRecordKind.INVOICE_CANDIDATE) {
      throw new Error('Only invoice records can be financially approved');
    }
    if (before.status === AccountingRecordStatus.ISSUED || before.status === AccountingRecordStatus.POSTED || before.financiallyApprovedAt) {
      throw new Error('Financially approved invoices are locked');
    }
    if (before.status === AccountingRecordStatus.VOIDED) {
      throw new Error('Voided invoices cannot be financially approved');
    }
    if (before.contractId && metadataObject(before.metadata).mode === 'FROM_CONTRACT_TOTAL') {
      const [contract, invoiceItems] = await Promise.all([
        tx.salesContract.findUnique({
          where: { id: before.contractId },
          select: { totalAmount: true, currency: true },
        }),
        tx.accountingInvoiceCandidateItem.findMany({
          where: { invoiceId: before.id },
          select: { totalPrice: true },
        }),
      ]);
      if (contract?.totalAmount) {
        const expectedNetAmount = toRialDecimal(contract.totalAmount, contract.currency);
        const frozenGrossAmount = invoiceItems.reduce(
          (sum, item) => sum.plus(item.totalPrice),
          new Prisma.Decimal(0),
        );
        if (!amountsEqual(before.amount, expectedNetAmount)) {
          if (!amountsEqual(before.amount, frozenGrossAmount)) {
            throw new FinancialEvidenceConflictError(new ApprovedPricingEvidenceError({
              technicalDetail: 'Invoice draft amount conflicts with both frozen contract net and frozen item gross amounts',
              evidence: {
                rawInvoiceAmount: before.amount.toString(),
                frozenContractNetAmount: expectedNetAmount.toString(),
                frozenItemGrossAmount: frozenGrossAmount.toString(),
                netDifference: before.amount.minus(expectedNetAmount).toString(),
                grossDifference: before.amount.minus(frozenGrossAmount).toString(),
                rule: 'FROM_CONTRACT_TOTAL_FROZEN_AMOUNT_RECONCILIATION_V1',
              },
              userMessageFa: 'مبلغ پیش‌فاکتور با مبالغ فریز‌شدهٔ قرارداد سازگار نیست. مدیر حسابداری باید پروندهٔ بررسی مبلغ این قرارداد را تعیین تکلیف کند.',
            }));
          }
          const rawAmount = before.amount;
          before = await tx.accountingFinancialRecord.update({
            where: { id: before.id },
            data: { amount: expectedNetAmount },
          });
          const tax = await tx.accountingTaxRecord.findFirst({ where: { invoiceRecordId: before.id } });
          if (tax) {
            await tx.accountingTaxRecord.update({
              where: { id: tax.id },
              data: {
                taxableAmount: expectedNetAmount,
                vatAmount: expectedNetAmount.mul(tax.vatRate).div(100),
              },
            });
          }
          await audit(tx, {
            action: 'NORMALIZE_LEGACY_INVOICE_GROSS_TO_CONTRACT_NET',
            actorId: actor.userId,
            contractId: before.contractId,
            recordId: before.id,
            entityType: 'AccountingFinancialRecord',
            entityId: before.id,
            beforeState: toJsonValue({ amount: rawAmount.toString() }),
            afterState: toJsonValue({
              amount: expectedNetAmount.toString(),
              rule: 'FROM_CONTRACT_TOTAL_CANONICAL_NET_V1',
              difference: expectedNetAmount.minus(rawAmount).toString(),
            }),
            note: 'Legacy draft gross amount normalized to the frozen contract net amount before financial approval.',
          });
        }
      }
    }
    if (before.sourceKind === PARTNER_INTERNAL_ACCOUNTING_SOURCE) {
      const blockerFlag = await tx.accountingContractFlag.findFirst({ where: {
        sourceFinancialRecordId: before.id, status: AccountingFlagStatus.OPEN,
        severity: AccountingFlagSeverity.BLOCKER } });
      if (blockerFlag) throw new Error('Open blocker flags must be closed before financial approval');
      const caseRow = await tx.partnerSaleCase.findFirst({ where: { internalRecordId: before.sourceId },
        select: { customerContractId: true } });
      if (caseRow?.customerContractId) {
        const root = await tx.partnerSaleCase.findUniqueOrThrow({ where: { customerContractId: caseRow.customerContractId }, select: { id: true } });
        await assertPartnerFinancialFinality(tx as Prisma.TransactionClient, root.id);
        const openCorrection = await tx.accountingCorrectionRequest.findFirst({ where: {
          contractId: caseRow.customerContractId, status: { in: activeCorrectionStatuses() } } });
        if (openCorrection) throw new Error('Open correction requests must be completed before financial approval');
      }
    }
    if (before.contractId) {
      const blockerFlag = await tx.accountingContractFlag.findFirst({
        where: { contractId: before.contractId, status: AccountingFlagStatus.OPEN, severity: AccountingFlagSeverity.BLOCKER }
      });
      if (blockerFlag) throw new Error('Open blocker flags must be closed before financial approval');
      const openCorrection = await tx.accountingCorrectionRequest.findFirst({
        where: {
          contractId: before.contractId,
          status: { in: activeCorrectionStatuses() }
        }
      });
      if (openCorrection) {
        const metadata = metadataObject(before.metadata);
        const isReplacementForOpenCorrection =
          openCorrection.status === CorrectionRequestStatus.SALES_EDITED &&
          metadata.correctionRequestId === openCorrection.id &&
          Boolean(metadata.replacesRecordId);
        if (!isReplacementForOpenCorrection) {
          throw new Error('Open correction requests must be resolved before financial approval');
        }
      }
    }
    if (before.sourceKind === PARTNER_INTERNAL_ACCOUNTING_SOURCE ? !sepidarAmount.equals(before.amount) : !amountsEqual(sepidarAmount, before.amount)) {
      throw new Error('Sepidar amount must match the Sabalan invoice amount');
    }

    const duplicateRecords = await tx.accountingFinancialRecord.findMany({
      where: {
        systemInvoiceNumber,
        id: { not: invoiceId },
        status: { not: AccountingRecordStatus.VOIDED },
      }
    });
    if (duplicateRecords.length > 0) {
      throw accountingVoidInputError('این شماره فاکتور روی یک رکورد مالی فعال است. اگر آن رکورد اشتباه است، ابتدا پرونده ابطالش را تکمیل کنید؛ سپس دوباره تلاش کنید. در غیر این صورت، شماره دیگری وارد کنید.');
    }
    const invoiceNumberClaim = await tx.accountingInvoiceNumberClaim.upsert({
      where: { number: systemInvoiceNumber },
      create: { number: systemInvoiceNumber, financialRecordId: before.id },
      update: {},
    });
    if (invoiceNumberClaim.financialRecordId !== before.id) {
      throw accountingVoidInputError('این شماره فاکتور روی یک رکورد مالی فعال است. صفحه را تازه کنید. اگر آن رکورد اشتباه است، ابتدا پرونده ابطالش را تکمیل کنید؛ در غیر این صورت شماره دیگری وارد کنید.');
    }

    const approvedAt = new Date();
    let updated = await tx.accountingFinancialRecord.update({
      where: { id: invoiceId },
      data: {
        status: AccountingRecordStatus.ISSUED,
        systemInvoiceNumber,
        systemInvoiceDate,
        sepidarAmount,
        financiallyApprovedAt: approvedAt,
        financiallyApprovedBy: actor.userId,
        postedAt: approvedAt
      }
    });

    const isPartnerInternal = updated.sourceKind === PARTNER_INTERNAL_ACCOUNTING_SOURCE;
    const pricingSeal = isPartnerInternal ? null : await sealApprovedPricingAtFinancialApproval(tx, updated.id, {
      reason: String(command.note || 'Financial invoice approval').trim(), correlationId: approvalCorrelationId,
      idempotencyKey: approvalIdempotencyKey,
      effectiveAuthority: approvalAuthorityEvidence,
    });
    if (isPartnerInternal) {
      updated = await approvePartnerFinancialSourceWithinTransaction(tx, updated, {
        actorId: actor.userId, correlationId: approvalCorrelationId, commandId: approvalIdempotencyKey,
        approvedAt, effectiveDate: systemInvoiceDate,
        externalReference: command.externalReference, downstreamNote: command.downstreamNote,
      }, partnerAuthorization);
    }
    const canonicalInvoiceAmount = pricingSeal ? toRialDecimal(
      new Prisma.Decimal(approvedPricingInvoiceObligation(pricingSeal.version)),
      pricingSeal.version.currency,
    ) : updated.amount;
    if (pricingSeal && !amountsEqual(updated.amount, canonicalInvoiceAmount)) {
      const normalizations = pricingSeal.version.sourceEvidence.financialAmountNormalizations;
      if (!Array.isArray(normalizations) || normalizations.length === 0) {
        throw new FinancialEvidenceConflictError(new ApprovedPricingEvidenceError({
          technicalDetail: 'Invoice amount conflicts with approved pricing seal without a recorded historical normalization',
          evidence: {
            rawInvoiceAmount: updated.amount.toString(),
            approvedPricingAmount: canonicalInvoiceAmount.toString(),
            difference: updated.amount.minus(canonicalInvoiceAmount).toString(),
            approvedPricingVersionId: pricingSeal.version.id,
            rule: 'APPROVED_PRICING_AMOUNT_EXACT_MATCH_V1',
          },
          userMessageFa: 'مبلغ صورتحساب با مهر قیمت‌گذاری تأییدشده سازگار نیست. مدیر حسابداری باید پروندهٔ بررسی مبلغ این قرارداد را تعیین تکلیف کند.',
        }));
      }
      const rawAmount = updated.amount;
      updated = await tx.accountingFinancialRecord.update({
        where: { id: updated.id },
        data: { amount: canonicalInvoiceAmount, sepidarAmount: canonicalInvoiceAmount },
      });
      for (const row of pricingSeal.version.rows) {
        await tx.accountingInvoiceCandidateItem.updateMany({
          where: { invoiceId: updated.id, contractItemId: row.contractItemId },
          data: { totalPrice: toRialDecimal(new Prisma.Decimal(row.canonicalAllInTotal), pricingSeal.version.currency) },
        });
      }
      const tax = await tx.accountingTaxRecord.findFirst({ where: { invoiceRecordId: updated.id } });
      if (tax) {
        await tx.accountingTaxRecord.update({
          where: { id: tax.id },
          data: {
            taxableAmount: canonicalInvoiceAmount,
            vatAmount: canonicalInvoiceAmount.mul(tax.vatRate).div(100),
          },
        });
      }
      await audit(tx, {
        action: 'NORMALIZE_LEGACY_INVOICE_STORAGE_SCALE',
        actorId: actor.userId,
        contractId: updated.contractId,
        recordId: updated.id,
        entityType: 'AccountingFinancialRecord',
        entityId: updated.id,
        beforeState: toJsonValue({ amount: rawAmount.toString(), sepidarAmount: sepidarAmount.toString() }),
        afterState: toJsonValue({
          amount: canonicalInvoiceAmount.toString(),
          sepidarAmount: canonicalInvoiceAmount.toString(),
          difference: canonicalInvoiceAmount.minus(rawAmount).toString(),
          rule: 'LEGACY_GRAPH_V1_AMOUNT_STORAGE_SCALE_TO_CANONICAL_TOMAN',
          actorId: actor.userId,
        }),
        note: 'Legacy graph-v1 storage-scale amount normalized to the canonical approved-pricing seal.',
      });
    }
    if (pricingSeal) await publishCurrentApprovedPricingReadinessWithinTransaction(tx, { contractId: pricingSeal.version.contractId,
      pricingVersionId: pricingSeal.version.id, sourceFinancialRecordId: pricingSeal.version.sourceFinancialRecordId,
      evaluatedBy: actor.userId });

    if (updated.contractId) {
      await captureContractQuantityVersionAtFinancialApproval(tx, {
        contractId: updated.contractId,
        financialRecordId: updated.id,
        approvedAt,
      });
    }

    await audit(tx, {
      action: 'APPROVE_FINANCIAL_INVOICE',
      actorId: actor.userId,
      contractId: updated.contractId,
      recordId: updated.id,
      entityType: 'AccountingFinancialRecord',
      entityId: updated.id,
      beforeState: toJsonValue(before),
      afterState: toJsonValue(updated),
      note: command.note || null
    });

    await recordFinancialCreditTransition(tx, updated.contractId, actor.userId, 'SELLER_CREDIT_RELEASED_BY_FINANCIAL_APPROVAL');
    if (updated.contractId) {
      const contract = await tx.salesContract.findUnique({ where: { id: updated.contractId } });
      if (contract) await publishAccountingActionWithinTransaction(notificationHook, tx, command.kind, contract, updated.id);
    }
    if (partnerCommand) await tx.partnerCommandOutcome.create({ data: {
      id: `partner-accounting:${(await canonicalHash(partnerCommand)).slice(10)}`, ...partnerCommand, outcome: { invoiceId: updated.id },
    } });
    if (ordinaryReceipt) {
      const response = actionResponse('APPLIED', 'تایید مالی ثبت شد',
        { contractId: updated.contractId || undefined, financialRecordIds: [updated.id] });
      await tx.accountingFinancialApprovalReceipt.create({ data: {
        financialRecordId: updated.id, response: toJsonValue(response), ...ordinaryReceipt,
      } });
      return { ordinaryResponse: response };
    }
    return updated;
  }).catch((error: unknown) => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const target = Array.isArray(error.meta?.target) ? error.meta.target.map(String) : [String(error.meta?.target || '')];
      if (target.some(field => field.includes('systemInvoiceNumber') || field.includes('number') || field.includes('financialRecordId'))) {
        throw accountingVoidInputError('این شماره همین حالا توسط رکورد مالی دیگری ثبت شد. صفحه را تازه کنید. اگر آن رکورد اشتباه است، ابتدا پرونده ابطالش را تکمیل کنید؛ در غیر این صورت شماره دیگری وارد کنید.');
      }
    }
    throw error;
  });

  if ('partnerDenied' in result) throw new PartnerAccountingCommandError('FORBIDDEN',
    'مجوز تأیید مالی این پرونده همکار فعال نیست؛ مدیر حسابداری باید دسترسی پرونده را بررسی کند.');
  if ('ordinaryResponse' in result) return result.ordinaryResponse;
  return actionResponse('APPLIED', 'تایید مالی ثبت شد', { contractId: result.contractId || undefined, financialRecordIds: [result.id] });
};

const createReceivable = async (command: AccountingActionRequest, actor: Actor, periodId: string, notificationHook?: AccountingActionNotificationHook) => {
  if (!command.contractId) throw new Error('contractId is required');
  const contract = await ensureEligibleContract(command.contractId);
  const settings = await getDefaultSettings();
  const dueDate = parseDate(command.dueDate, addDays(new Date(), settings.defaultInvoiceDueDays));
  const issuedInvoiceWhere = {
    kind: FinancialRecordKind.INVOICE_CANDIDATE,
    status: { in: [AccountingRecordStatus.ISSUED, AccountingRecordStatus.POSTED] }
  };
  const sourceInvoice = command.invoiceId || command.recordId
    ? await prisma.accountingFinancialRecord.findFirst({
        where: {
          id: command.invoiceId || command.recordId,
          contractId: contract.id,
          ...issuedInvoiceWhere
        },
        select: { id: true, amount: true },
      })
    : await prisma.accountingFinancialRecord.findFirst({
        where: {
          contractId: contract.id,
          ...issuedInvoiceWhere
        },
        orderBy: { createdAt: 'desc' },
        select: { id: true, amount: true },
      });
  if (!sourceInvoice) {
    throw new Error('A financially approved issued invoice is required before creating receivables');
  }
  const amount = command.amount != null ? toDecimal(command.amount) : sourceInvoice.amount;
  const idempotencyKey = command.idempotencyKey || `receivable:${contract.id}:${sourceInvoice.id}`;
  const existingRecord = await prisma.accountingFinancialRecord.findUnique({
    where: { idempotencyKey },
    select: { id: true },
  });
  if (existingRecord) return actionResponse('APPLIED', 'دریافتنی قبلا ایجاد شده است', { financialRecordIds: [existingRecord.id], contractId: contract.id });
  const sourceSnapshot = toJsonValue(buildAccountingContractSourceSnapshot(contract));
  const metadata = { invoiceRecordId: sourceInvoice.id, dueDate: dueDate.toISOString() };

  const result = await runFinancialRecordTransaction(async (tx) => {
    await lockAccountingContract(tx, contract.id);
    await assertOrdinaryAccountingCommercialGate(tx, contract.id, 'CREATE_RECEIVABLE', contract.commercialRevision);
    const currentSourceInvoice = await tx.accountingFinancialRecord.findFirst({
      where: { id: sourceInvoice.id, contractId: contract.id, ...issuedInvoiceWhere },
      select: { id: true, systemInvoiceNumber: true, systemInvoiceDate: true, customerId: true },
    });
    if (!currentSourceInvoice) {
      throw accountingVoidInputError('فاکتور صادرشده دیگر قابل استفاده نیست. صفحه را تازه‌سازی و فاکتور دیگری انتخاب کنید.');
    }
    await blockNewActivityForOpenVoidCase(tx, currentSourceInvoice.id);
    if (currentSourceInvoice.customerId && currentSourceInvoice.customerId !== contract.customerId) {
      throw accountingVoidInputError('مشتری فاکتور مبدأ با قرارداد یکسان نیست.');
    }
    const opening = await tx.accountingCustomerOpeningReview.findFirst({ where: {
      profile: { partySourceKind: 'CUSTOMER', partySourceId: contract.customerId },
      OR: [{ basisAt: { gte: currentSourceInvoice.systemInvoiceDate ?? new Date(0) } },
        { attributions: { some: { financialRecordId: currentSourceInvoice.id } } },
        { evidence: { path: ['review', 'lines'], array_contains: [{ financialRecordId: currentSourceInvoice.id }] } }],
    }, select: { id: true } });
    if (opening) throw accountingVoidInputError('این فاکتور نیازمند تطبیق با مانده افتتاحیه مشتری است.');
    const previous = await tx.accountingReceivable.findFirst({ where: {
      invoiceRecordId: currentSourceInvoice.id, status: { not: 'VOIDED' },
    }, select: { id: true } });
    const number = currentSourceInvoice.systemInvoiceNumber?.trim();
    if (await requiresTripRecognition(tx, contract.id))
      throw accountingVoidInputError('فروش بارگیری قطعی از مسیر تطبیق فاکتور خروج ثبت می‌شود.');
    if (previous || await tx.accountingCommercialCustomerInvoice.findFirst({ where: {
      contractId: contract.id, dispatchInvoiceId: { not: null },
    }, select: { id: true } }) || (number && await tx.accountingCommercialCustomerInvoice.findUnique({
      where: { number }, select: { id: true },
    }))) throw accountingVoidInputError('این فاکتور قبلاً دریافتنی دارد. سابقه را در پرونده مشتری بررسی کنید.');
    const record = await tx.accountingFinancialRecord.create({
      data: {
        kind: FinancialRecordKind.RECEIVABLE,
        status: AccountingRecordStatus.READY,
        sourceKind: AccountingSourceKind.SALES_CONTRACT,
        sourceId: contract.id,
        contractId: contract.id,
        customerId: contract.customerId,
        periodId,
        amount,
        currency: DEFAULT_CURRENCY,
        sourceSnapshot,
        metadata,
        idempotencyKey,
        createdBy: actor.userId
      },
      select: { id: true },
    });

    const receivable = await tx.accountingReceivable.create({
      data: {
        contractId: contract.id,
        invoiceRecordId: sourceInvoice.id,
        customerId: contract.customerId,
        originalAmount: amount,
        remainingAmount: amount,
        currency: DEFAULT_CURRENCY,
        dueDate,
        createdBy: actor.userId
      }
    });

    await tx.accountingFinancialRecord.update({
      where: { id: record.id },
      data: { metadata: { ...metadata, receivableId: receivable.id } },
      select: { id: true },
    });

    await audit(tx, {
      action: 'CREATE_RECEIVABLE',
      actorId: actor.userId,
      contractId: contract.id,
      recordId: record.id,
      entityType: 'AccountingReceivable',
      entityId: receivable.id,
      afterState: toJsonValue(receivable),
      note: command.note || null
    });

    await publishAccountingActionWithinTransaction(notificationHook, tx, command.kind, contract, record.id);
    return { record, receivable };
  }, { timeout: 30_000, isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

  return actionResponse('APPLIED', 'دریافتنی ایجاد شد', { contractId: contract.id, financialRecordIds: [result.record.id], receivableIds: [result.receivable.id] });
};

const registerReceipt = async (command: AccountingActionRequest, actor: Actor, notificationHook?: AccountingActionNotificationHook) => {
  if (!command.contractId) throw new Error('contractId is required');
  const contract = await ensureContractForReceipt(command.contractId, command.receivableId);
  const method = command.method && command.method in AccountingPaymentMethod
    ? AccountingPaymentMethod[command.method as keyof typeof AccountingPaymentMethod]
    : AccountingPaymentMethod.CASH;
  const amount = toDecimal(command.amount);
  const occurredAt = parseDate(command.receivedAt || command.occurredAt, new Date());
  const status = method === AccountingPaymentMethod.CHECK ? PaymentAccountingStatus.RECEIVED : PaymentAccountingStatus.RECEIVED;
  const checkStatus = method === AccountingPaymentMethod.CHECK ? CheckAccountingStatus.RECEIVED : undefined;

  const payment = await prisma.$transaction(async (tx) => {
    await lockAccountingContract(tx, contract.id);
    const receivable = command.receivableId ? await tx.accountingReceivable.findUnique({ where: { id: command.receivableId },
      select: { invoiceRecordId: true } }) : null;
    const lockedVoidCase = await tx.accountingFinancialVoidCase.findFirst({ where: command.receivableId && receivable?.invoiceRecordId
      ? { sourceRecordId: receivable.invoiceRecordId, status: AccountingVoidCaseStatus.OPEN }
      : { contractId: contract.id, status: AccountingVoidCaseStatus.OPEN }, orderBy: { startedAt: 'desc' } });
    if (lockedVoidCase) throw new AccountingVoidBlockedError(
      'این زنجیره در حال ابطال است و دریافت جدید نمی‌پذیرد. مدیر حسابداری باید مراحل پرونده ابطال را ادامه دهد.', undefined,
      `/dashboard/accounting/contracts/${lockedVoidCase.contractId}#financial-void-cases`,
    );
    const event = await tx.accountingPaymentStatus.create({
      data: {
        contractId: contract.id,
        receivableId: command.receivableId,
        method,
        amount,
        currency: DEFAULT_CURRENCY,
        status,
        checkStatus,
        checkNumber: command.check?.checkNumber,
        checkOwnerName: command.check?.ownerName,
        checkDueDate: command.check?.dueDate ? parseDate(command.check.dueDate, occurredAt) : undefined,
        handoverDate: command.check?.handoverDate ? parseDate(command.check.handoverDate, occurredAt) : undefined,
        occurredAt,
        notes: command.note,
        metadata: {
          nationalCode: command.check?.nationalCode,
          collectionMovements: method === AccountingPaymentMethod.CHECK ? [] : [{
            kind: 'RECEIVED',
            effectiveAt: occurredAt.toISOString(),
            amount: amount.toFixed(2),
          }],
        },
        createdBy: actor.userId
      }
    });
    await publishCustomerPaymentOperationalEvidence(tx, {
      sourceId: event.id, sourceVersion: 1, sourcePayload: event, occurredAt: event.occurredAt ?? event.createdAt,
    });

    if (command.receivableId && method !== AccountingPaymentMethod.CHECK) {
      await applyReceivablePayment(tx, command.receivableId, amount);
    }

    await audit(tx, {
      action: 'REGISTER_RECEIPT',
      actorId: actor.userId,
      contractId: contract.id,
      entityType: 'AccountingPaymentStatus',
      entityId: event.id,
      afterState: toJsonValue(event),
      note: command.note || null
    });

    await publishAccountingActionWithinTransaction(notificationHook, tx, command.kind, contract, event.id);
    return event;
  });

  return actionResponse('APPLIED', 'دریافت ثبت شد', { contractId: contract.id, paymentEventIds: [payment.id] });
};

const applyReceivablePayment = async (tx: Prisma.TransactionClient, receivableId: string, amount: Prisma.Decimal) => {
  const receivable = await tx.accountingReceivable.findUnique({ where: { id: receivableId } });
  if (!receivable) return;
  if (receivable.status === ReceivableStatus.VOIDED) {
    throw new AccountingVoidBlockedError('دریافتنی باطل‌شده قابل تغییر نیست. مدیر حسابداری باید از گردش اصلاح مستقل استفاده کند.');
  }
  const paidAmount = receivable.paidAmount.plus(amount);
  const remainingAmount = Prisma.Decimal.max(receivable.originalAmount.minus(paidAmount), new Prisma.Decimal(0));
  await tx.accountingReceivable.update({
    where: { id: receivableId },
    data: {
      paidAmount,
      remainingAmount,
      status: remainingAmount.equals(0)
        ? ReceivableStatus.SETTLED
        : paidAmount.gt(0)
          ? ReceivableStatus.PARTIALLY_PAID
          : ReceivableStatus.OPEN
    }
  });
};

const validateFinancialEventDate = (effectiveAt: Date, originalAt: Date) => {
  if (tehranAccountingDayKey(effectiveAt) < tehranAccountingDayKey(originalAt)) {
    throw new Error('تاریخ مؤثر نمی‌تواند پیش از تاریخ رویداد اصلی باشد.');
  }
  if (tehranAccountingDayKey(effectiveAt) > tehranAccountingDayKey(new Date())) {
    throw new Error('تاریخ مؤثر نمی‌تواند در آینده باشد.');
  }
};

const findOpenVoidCaseForReceivable = async (tx: Prisma.TransactionClient, receivableId?: string | null) => {
  if (!receivableId) return null;
  const receivable = await tx.accountingReceivable.findUnique({ where: { id: receivableId }, select: { invoiceRecordId: true } });
  if (!receivable?.invoiceRecordId) return null;
  return tx.accountingFinancialVoidCase.findFirst({ where: {
    sourceRecordId: receivable.invoiceRecordId,
    status: AccountingVoidCaseStatus.OPEN,
  }, orderBy: { startedAt: 'desc' } });
};

const reverseReceipt = async (command: AccountingActionRequest, actor: Actor) => {
  if (!command.paymentEventId) throw accountingVoidInputError('دریافت را از فهرست دریافت‌ها انتخاب کنید.', '/dashboard/accounting/payments');
  const reason = String(command.reason || command.note || '').trim();
  if (!reason) throw accountingVoidInputError('دلیل برگشت دریافت را وارد کنید.');
  const result = await prisma.$transaction(async tx => {
    let before = await tx.accountingPaymentStatus.findUnique({ where: { id: command.paymentEventId } });
    if (!before) throw accountingVoidInputError('دریافت پیدا نشد. فهرست دریافت‌ها را تازه‌سازی کنید.', '/dashboard/accounting/payments');
    await lockAccountingContract(tx, before.contractId);
    before = await tx.accountingPaymentStatus.findUnique({ where: { id: command.paymentEventId } });
    if (!before) throw accountingVoidInputError('دریافت پیدا نشد. فهرست دریافت‌ها را تازه‌سازی کنید.', '/dashboard/accounting/payments');
    if (before.method === AccountingPaymentMethod.CHECK) throw accountingVoidInputError('برای این مورد، مدیر حسابداری باید گزینه «عودت چک» یا «برگشت خورد» را انتخاب کند.', `/dashboard/accounting/payments?recordId=${before.id}`);
    if (before.status === PaymentAccountingStatus.REVERSED) return before;
    if (before.status !== PaymentAccountingStatus.RECEIVED && before.status !== PaymentAccountingStatus.RECONCILED) {
      throw accountingVoidInputError('این دریافت فعال نیست. وضعیت آن را در فهرست دریافت‌ها بررسی کنید.', `/dashboard/accounting/payments?recordId=${before.id}`);
    }
    const effectiveAt = requiredAccountingEffectiveAt(command.effectiveAt || command.occurredAt,
      `/dashboard/accounting/payments?recordId=${before.id}`);
    try {
      validateFinancialEventDate(effectiveAt, before.occurredAt || before.createdAt);
    } catch (error) {
      throw accountingVoidInputError(error instanceof Error ? error.message : 'تاریخ مؤثر معتبر نیست.', `/dashboard/accounting/payments?recordId=${before.id}`);
    }
    const beforeMetadata = metadataObject(before.metadata);
    const linkedVoidCase = await findOpenVoidCaseForReceivable(tx, before.receivableId);
    const movements = Array.isArray(beforeMetadata.collectionMovements) ? [...beforeMetadata.collectionMovements] : [{
      kind: 'RECEIVED', effectiveAt: (before.occurredAt || before.createdAt).toISOString(), amount: before.amount.toFixed(2),
      confidence: 'legacy-fallback',
    }];
    movements.push({ kind: 'REVERSED', effectiveAt: effectiveAt.toISOString(), amount: before.amount.negated().toFixed(2), reason });
    const updated = await tx.accountingPaymentStatus.update({ where: { id: before.id }, data: {
      status: PaymentAccountingStatus.REVERSED,
      notes: before.notes ? `${before.notes}\nبرگشت: ${reason}` : `برگشت: ${reason}`,
      metadata: { ...beforeMetadata, collectionMovements: movements, reversedAt: effectiveAt.toISOString(), reversedBy: actor.userId,
        reversalReason: reason, ...(linkedVoidCase ? { voidCaseId: linkedVoidCase.id } : {}) },
    } });
    if (before.receivableId) await applyReceivablePayment(tx, before.receivableId, before.amount.negated());
    await audit(tx, { action: 'REVERSE_RECEIPT', actorId: actor.userId, contractId: before.contractId,
      entityType: 'AccountingPaymentStatus', entityId: before.id, beforeState: toJsonValue(before),
      afterState: toJsonValue(updated), note: reason });
    return updated;
  });
  return actionResponse('APPLIED', 'دریافت برگشت خورد و مانده دریافتنی به‌روزرسانی شد.', {
    contractId: result.contractId || undefined, paymentEventIds: [result.id],
  });
};

const updateCheckStatus = async (command: AccountingActionRequest, actor: Actor) => {
  if (!command.paymentEventId) throw accountingVoidInputError('چک را از فهرست دریافت‌ها انتخاب کنید.', '/dashboard/accounting/payments');
  const checkStatus = command.status && command.status in CheckAccountingStatus
    ? CheckAccountingStatus[command.status as keyof typeof CheckAccountingStatus]
    : CheckAccountingStatus.RECEIVED;
  const occurredAt = requiredAccountingEffectiveAt(command.occurredAt, '/dashboard/accounting/payments');
  if ((checkStatus === CheckAccountingStatus.BOUNCED || checkStatus === CheckAccountingStatus.RETURNED) &&
    !String(command.note || '').trim()) {
    throw accountingVoidInputError('دلیل برگشت یا عودت چک را وارد کنید.', '/dashboard/accounting/payments');
  }

  const result = await prisma.$transaction(async (tx) => {
    let before = await tx.accountingPaymentStatus.findUnique({ where: { id: command.paymentEventId } });
    if (!before) throw accountingVoidInputError('چک پیدا نشد. فهرست دریافت‌ها را تازه‌سازی کنید.', '/dashboard/accounting/payments');
    await lockAccountingContract(tx, before.contractId);
    before = await tx.accountingPaymentStatus.findUnique({ where: { id: command.paymentEventId } });
    if (!before) throw accountingVoidInputError('چک پیدا نشد. فهرست دریافت‌ها را تازه‌سازی کنید.', '/dashboard/accounting/payments');
    if (before.checkStatus && ([CheckAccountingStatus.BOUNCED, CheckAccountingStatus.RETURNED, CheckAccountingStatus.REPLACED] as CheckAccountingStatus[])
      .includes(before.checkStatus) && checkStatus !== before.checkStatus) {
      throw new AccountingVoidBlockedError(
        'این چک قبلاً به وضعیت پایانی رسیده است. بازگرداندن اثر آن فقط از گردش اصلاح مستقل انجام می‌شود.', undefined,
        `/dashboard/accounting/payments?recordId=${before.id}`,
      );
    }
    try {
      validateFinancialEventDate(occurredAt, before.occurredAt || before.createdAt);
    } catch (error) {
      throw accountingVoidInputError(error instanceof Error ? error.message : 'تاریخ مؤثر معتبر نیست.',
        `/dashboard/accounting/payments?recordId=${before.id}`);
    }
    const beforeMetadata = metadataObject(before.metadata);
    const linkedVoidCase = await findOpenVoidCaseForReceivable(tx, before.receivableId);
    if (linkedVoidCase && checkStatus !== CheckAccountingStatus.BOUNCED && checkStatus !== CheckAccountingStatus.RETURNED) {
      throw new AccountingVoidBlockedError(
        'این چک در زنجیره ابطال است. فقط «عودت چک» یا «برگشت خورد» را ثبت کنید.', undefined,
        `/dashboard/accounting/contracts/${linkedVoidCase.contractId}#financial-void-cases`,
      );
    }
    const collectionMovements = Array.isArray(beforeMetadata.collectionMovements)
      ? [...beforeMetadata.collectionMovements]
      : [];
    let realizedBalance = collectionMovements.reduce(
      (sum: Prisma.Decimal, movement: any) => sum.plus(toDecimal(movement?.amount)),
      new Prisma.Decimal(0),
    );
    if (
      collectionMovements.length === 0
      && before.checkStatus === CheckAccountingStatus.CLEARED
      && realizedBalance.lte(0)
    ) {
      const legacyClearedAt = before.occurredAt || before.createdAt;
      collectionMovements.push({
        kind: 'CHECK_CLEARED',
        effectiveAt: legacyClearedAt.toISOString(),
        amount: before.amount.toFixed(2),
        confidence: 'legacy-fallback',
      });
      realizedBalance = before.amount;
    }
    if (checkStatus === CheckAccountingStatus.CLEARED && realizedBalance.lte(0)) {
      collectionMovements.push({
        kind: 'CHECK_CLEARED',
        effectiveAt: occurredAt.toISOString(),
        amount: before.amount.toFixed(2),
      });
    }
    if (
      (checkStatus === CheckAccountingStatus.BOUNCED || checkStatus === CheckAccountingStatus.RETURNED)
      && realizedBalance.gt(0)
    ) {
      collectionMovements.push({
        kind: checkStatus === CheckAccountingStatus.BOUNCED ? 'CHECK_BOUNCED' : 'CHECK_RETURNED',
        effectiveAt: occurredAt.toISOString(),
        amount: realizedBalance.negated().toFixed(2),
      });
    }
    const payment = await tx.accountingPaymentStatus.update({
      where: { id: command.paymentEventId },
      data: {
        checkStatus,
        occurredAt,
        status: checkStatus === CheckAccountingStatus.CLEARED ? PaymentAccountingStatus.RECONCILED
          : checkStatus === CheckAccountingStatus.BOUNCED || checkStatus === CheckAccountingStatus.RETURNED
            ? PaymentAccountingStatus.REVERSED : before.status,
        notes: command.note || before.notes,
        metadata: { ...beforeMetadata, collectionMovements,
          ...((checkStatus === CheckAccountingStatus.BOUNCED || checkStatus === CheckAccountingStatus.RETURNED) && linkedVoidCase
            ? { voidCaseId: linkedVoidCase.id } : {}) },
      }
    });

    if (payment.receivableId && checkStatus === CheckAccountingStatus.CLEARED && before.checkStatus !== CheckAccountingStatus.CLEARED) {
      await applyReceivablePayment(tx, payment.receivableId, payment.amount);
    }
    if (payment.receivableId && (checkStatus === CheckAccountingStatus.BOUNCED || checkStatus === CheckAccountingStatus.RETURNED) && realizedBalance.gt(0)) {
      await applyReceivablePayment(tx, payment.receivableId, realizedBalance.negated());
    }

    await audit(tx, {
      action: 'UPDATE_CHECK_STATUS',
      actorId: actor.userId,
      contractId: payment.contractId,
      entityType: 'AccountingPaymentStatus',
      entityId: payment.id,
      beforeState: toJsonValue(before),
      afterState: toJsonValue(payment),
      note: command.note || null
    });

    return payment;
  });

  return actionResponse('APPLIED', 'وضعیت چک به‌روزرسانی شد', { contractId: result.contractId || undefined, paymentEventIds: [result.id] });
};

const resolveTaxForVoid = async (command: AccountingActionRequest, actor: Actor) => {
  if (!command.taxRecordId) throw accountingVoidInputError('سابقه مالیاتی را از پرونده ابطال انتخاب کنید.');
  const reason = String(command.reason || command.note || '').trim();
  if (!reason) throw accountingVoidInputError('دلیل تعیین‌تکلیف مالیات را وارد کنید.');
  const effectiveAt = requiredAccountingEffectiveAt(command.effectiveAt || command.occurredAt);
  const result = await prisma.$transaction(async tx => {
    let before = await tx.accountingTaxRecord.findUnique({ where: { id: command.taxRecordId } });
    if (!before || !before.invoiceRecordId) {
      throw accountingVoidInputError('سابقه مالیاتی مرتبط پیدا نشد. صفحه قرارداد را تازه‌سازی کنید.');
    }
    const partner = before.invoiceRecordId ? await lockPartnerFinancialVoidSource(tx, before.invoiceRecordId, actor.userId, command.correlationId || randomUUID()) : null;
    await lockAccountingContract(tx, partner?.contractId ?? before.contractId);
    before = await tx.accountingTaxRecord.findUnique({ where: { id: command.taxRecordId } });
    if (!before || !before.invoiceRecordId) {
      throw accountingVoidInputError('سابقه مالیاتی مرتبط پیدا نشد. صفحه قرارداد را تازه‌سازی کنید.');
    }
    const voidCase = await tx.accountingFinancialVoidCase.findFirst({ where: {
      sourceRecordId: before.invoiceRecordId,
      status: AccountingVoidCaseStatus.OPEN,
    }, orderBy: { startedAt: 'desc' } });
    if (!voidCase) throw new AccountingVoidBlockedError(
      'ابتدا پرونده ابطال رکورد مالی مرتبط را شروع کنید.', undefined,
      before.contractId ? `/dashboard/accounting/contracts/${before.contractId}#financial-records` : undefined,
    );
    const beforeMetadata = metadataObject(before.metadata);
    if (beforeMetadata.voidCaseId === voidCase.id && before.submissionStatus === TaxSubmissionStatus.NOT_READY) return before;
    if (!isSubmittedTaxStatus(before.submissionStatus)) throw accountingVoidInputError(
      'این سابقه مالیاتی ارسال نشده است و برای ادامه ابطال به تعیین‌تکلیف جداگانه نیاز ندارد.',
      `/dashboard/accounting/contracts/${voidCase.contractId}#financial-void-cases`,
    );
    try {
      validateFinancialEventDate(effectiveAt, before.submittedAt || before.createdAt);
    } catch (error) {
      throw accountingVoidInputError(error instanceof Error ? error.message : 'تاریخ مؤثر معتبر نیست.',
        `/dashboard/accounting/contracts/${voidCase.contractId}#financial-void-cases`);
    }
    const updated = await tx.accountingTaxRecord.update({ where: { id: before.id }, data: {
      readinessStatus: TaxReadinessStatus.NOT_READY,
      submissionStatus: TaxSubmissionStatus.NOT_READY,
      metadata: {
        ...beforeMetadata,
        voidCaseId: voidCase.id,
        voidedWithInvoiceRecordId: before.invoiceRecordId,
        resolvedForVoidAt: effectiveAt.toISOString(),
        resolvedForVoidBy: actor.userId,
        resolvedForVoidReason: reason,
        previousSubmissionStatus: before.submissionStatus,
      },
    } });
    await audit(tx, { action: 'RESOLVE_TAX_FOR_VOID', actorId: actor.userId, contractId: before.contractId,
      recordId: before.invoiceRecordId, entityType: 'AccountingTaxRecord', entityId: before.id,
      beforeState: toJsonValue(before), afterState: toJsonValue(updated), note: reason });
    return updated;
  });
  return actionResponse('APPLIED', 'سابقه مالیاتی برای ابطال تعیین‌تکلیف شد. مرحله بعدی پرونده را انجام دهید.', {
    contractId: result.contractId || undefined, financialRecordIds: result.invoiceRecordId ? [result.invoiceRecordId] : [],
  });
};

const markTaxReady = async (command: AccountingActionRequest, actor: Actor) => {
  const invoiceId = command.invoiceId || command.recordId;
  if (!invoiceId) throw new Error('invoiceId is required');
  const readiness = command.readiness && command.readiness in TaxReadinessStatus
    ? TaxReadinessStatus[command.readiness as keyof typeof TaxReadinessStatus]
    : TaxReadinessStatus.READY;

  const tax = await runPartnerAwareTaxMutation(prisma, command, actor, async (tx, context) => {
    if (!context.partner) {
      const invoice = await tx.accountingFinancialRecord.findUnique({ where: { id: invoiceId } });
      await lockAccountingContract(tx, invoice?.contractId);
      if (invoice) await blockNewActivityForOpenVoidCase(tx, invoice.id);
    }
    const existing = await tx.accountingTaxRecord.findFirst({ where: { invoiceRecordId: invoiceId }, orderBy: { createdAt: 'desc' } });
    if (context.partner && existing && (existing.submittedAt || existing.acceptedAt || existing.rejectedAt ||
        !['NOT_READY', 'READY'].includes(existing.submissionStatus))) {
      throw new PartnerAccountingCommandError('INTEGRITY_CONFLICT', 'سابقه ارسال مالیاتی قابل بازنشانی نیست؛ تعیین تکلیف آن باید در گردش اصلاح پرونده همکار ثبت شود.');
    }
    if (context.partner && ((command.readiness !== undefined && !(command.readiness in TaxReadinessStatus)) ||
        (readiness === 'READY' && command.missingFields?.length))) {
      throw new PartnerAccountingCommandError('INVALID_PAYLOAD', 'برای آماده‌سازی ارسال مالیاتی، اطلاعات ناقص را تکمیل کنید.');
    }
    const record = existing
      ? await tx.accountingTaxRecord.update({
          where: { id: existing.id },
          data: {
            readinessStatus: readiness,
            submissionStatus: readiness === TaxReadinessStatus.READY ? TaxSubmissionStatus.READY : TaxSubmissionStatus.NOT_READY,
            missingFields: command.missingFields || []
          }
        })
      : await tx.accountingTaxRecord.create({
          data: {
            invoiceRecordId: invoiceId,
            readinessStatus: readiness,
            submissionStatus: readiness === TaxReadinessStatus.READY ? TaxSubmissionStatus.READY : TaxSubmissionStatus.NOT_READY,
            missingFields: command.missingFields || [],
            ...(context.partner ? { metadata: context.metadata } : {}),
            createdBy: actor.userId
          }
        });

    await audit(tx, {
      action: 'MARK_TAX_READY',
      actorId: actor.userId,
      contractId: record.contractId,
      recordId: invoiceId,
      entityType: 'AccountingTaxRecord',
      entityId: record.id,
      ...(context.partner && existing ? { beforeState: toJsonValue(existing) } : {}),
      afterState: toJsonValue(record),
      note: command.note || null
    });

    return record;
  });

  return actionResponse('APPLIED', 'وضعیت آمادگی مالیاتی ثبت شد', { contractId: tax.contractId || undefined, financialRecordIds: [invoiceId] });
};

const trackTaxSubmission = async (command: AccountingActionRequest, actor: Actor) => {
  const invoiceId = command.invoiceId || command.recordId;
  if (!invoiceId) throw new Error('invoiceId is required');
  const statusMap: Record<string, TaxSubmissionStatus> = {
    SUBMITTED: TaxSubmissionStatus.SUBMITTED_MANUALLY,
    SUBMITTED_MANUALLY: TaxSubmissionStatus.SUBMITTED_MANUALLY,
    SUBMITTED_EXTERNALLY: TaxSubmissionStatus.SUBMITTED_EXTERNALLY,
    ACCEPTED: TaxSubmissionStatus.ACCEPTED,
    REJECTED: TaxSubmissionStatus.REJECTED,
    NEEDS_CORRECTION: TaxSubmissionStatus.NEEDS_CORRECTION
  };
  const submissionStatus = statusMap[command.status || 'SUBMITTED'] || TaxSubmissionStatus.SUBMITTED_MANUALLY;
  const ordinaryNow = new Date();

  const tax = await runPartnerAwareTaxMutation(prisma, command, actor, async (tx, context) => {
    if (!context.partner) {
      const invoice = await tx.accountingFinancialRecord.findUnique({ where: { id: invoiceId } });
      await lockAccountingContract(tx, invoice?.contractId);
      if (invoice) await blockNewActivityForOpenVoidCase(tx, invoice.id);
    }
    const now = context.partner ? context.now : ordinaryNow;
    const existing = await tx.accountingTaxRecord.findFirst({ where: { invoiceRecordId: invoiceId }, orderBy: { createdAt: 'desc' } });
    if (!existing) throw new Error('Tax record not found');
    if (context.partner) {
      const submitting = ['SUBMITTED_MANUALLY', 'SUBMITTED_EXTERNALLY'].includes(submissionStatus);
      const submittedAt = command.submittedAt ? new Date(command.submittedAt) : now;
      if ((command.status !== undefined && !statusMap[command.status]) || !partnerTaxTransitions[existing.submissionStatus]?.includes(submissionStatus) ||
          (submitting && (!command.trackingCode?.trim() ||
            (command.submittedAt !== undefined && !InstantSchema.safeParse(command.submittedAt).success) ||
            !Number.isFinite(submittedAt.getTime()) || submittedAt > now))) {
        throw new PartnerAccountingCommandError('INVALID_PAYLOAD', 'وضعیت، تاریخ یا کد پیگیری ارسال مالیاتی معتبر نیست؛ سابقه پرونده را بررسی کنید.');
      }
    }
    const updated = await tx.accountingTaxRecord.update({
      where: { id: existing.id },
      data: {
        submissionStatus,
        trackingCode: command.trackingCode || existing.trackingCode,
        submittedAt: context.partner && existing.submittedAt ? existing.submittedAt : submissionStatus === TaxSubmissionStatus.SUBMITTED_MANUALLY || submissionStatus === TaxSubmissionStatus.SUBMITTED_EXTERNALLY ? parseDate(command.submittedAt, now) : existing.submittedAt,
        acceptedAt: context.partner && existing.acceptedAt ? existing.acceptedAt : submissionStatus === TaxSubmissionStatus.ACCEPTED ? now : existing.acceptedAt,
        rejectedAt: context.partner && existing.rejectedAt ? existing.rejectedAt : submissionStatus === TaxSubmissionStatus.REJECTED ? now : existing.rejectedAt,
        rejectionReason: command.rejectionReason || existing.rejectionReason,
        notes: command.note || existing.notes
      }
    });

    await audit(tx, {
      action: 'TRACK_TAX_SUBMISSION',
      actorId: actor.userId,
      contractId: updated.contractId,
      recordId: invoiceId,
      entityType: 'AccountingTaxRecord',
      entityId: updated.id,
      beforeState: toJsonValue(existing),
      afterState: toJsonValue(updated),
      note: command.note || null
    });

    return updated;
  });

  return actionResponse('APPLIED', 'وضعیت سامانه مودیان به‌روزرسانی شد', { contractId: tax.contractId || undefined, financialRecordIds: [invoiceId] });
};

const approveCorrectionForSalesEdit = async (command: AccountingActionRequest, actor: Actor, notificationHook?: AccountingActionNotificationHook) => {
  const correctionRequestId = command.correctionRequestId || command.recordId;
  if (!correctionRequestId) throw new Error('correctionRequestId is required');

  const correction = await prisma.$transaction(async (tx) => {
    const before = await tx.accountingCorrectionRequest.findUnique({ where: { id: correctionRequestId } });
    if (!before) throw new Error('Correction request not found');
    if (before.requestIdempotencyKey) throw new Error('DUTY_LEGACY_ACCOUNTING_CORRECTION_WRITER_RETIRED');
    if (before.status !== CorrectionRequestStatus.OPEN && before.status !== CorrectionRequestStatus.ACKNOWLEDGED) {
      throw new Error('Only open correction requests can be approved for sales edit');
    }
    if (!before.contractId) throw new Error('Correction request is not linked to a contract');

    const otherActive = await tx.accountingCorrectionRequest.findFirst({
      where: {
        contractId: before.contractId,
        id: { not: before.id },
        status: { in: activeCorrectionStatuses() }
      },
      select: { id: true }
    });
    if (otherActive) throw new Error('Another active correction request already exists for this contract');

    const updated = await tx.accountingCorrectionRequest.update({
      where: { id: correctionRequestId },
      data: {
        status: CorrectionRequestStatus.APPROVED_FOR_SALES_EDIT,
        resolutionNote: command.note || command.resolutionNote || before.resolutionNote
      }
    });

    await audit(tx, {
      action: 'APPROVE_CORRECTION_FOR_SALES_EDIT',
      actorId: actor.userId,
      contractId: updated.contractId,
      recordId: updated.recordId,
      entityType: 'AccountingCorrectionRequest',
      entityId: updated.id,
      beforeState: toJsonValue(before),
      afterState: toJsonValue(updated),
      note: command.note || command.resolutionNote || null
    });

    const contract = await tx.salesContract.findUnique({ where: { id: updated.contractId! } });
    if (contract) await publishAccountingActionWithinTransaction(notificationHook, tx, command.kind, contract, updated.id);
    return updated;
  });

  return actionResponse('APPLIED', 'درخواست اصلاح برای ویرایش فروش تایید شد', { contractId: correction.contractId || undefined });
};

const declineCorrectionRequest = async (command: AccountingActionRequest, actor: Actor) => {
  const correctionRequestId = command.correctionRequestId || command.recordId;
  if (!correctionRequestId) throw new Error('correctionRequestId is required');
  const declineNote = String(command.resolutionNote || command.note || '').trim();
  if (!declineNote) throw new Error('Decline note is required');

  const correction = await prisma.$transaction(async (tx) => {
    const before = await tx.accountingCorrectionRequest.findUnique({ where: { id: correctionRequestId } });
    if (!before) throw new Error('Correction request not found');
    if (before.requestIdempotencyKey) throw new Error('DUTY_LEGACY_ACCOUNTING_CORRECTION_WRITER_RETIRED');
    if (before.status === CorrectionRequestStatus.RESOLVED) throw new Error('Resolved correction requests cannot be declined');
    if (before.status === CorrectionRequestStatus.CANCELLED) return before;
    if (before.status === CorrectionRequestStatus.SALES_EDITED) {
      throw new Error('Correction requests already edited by sales cannot be declined');
    }

    const updated = await tx.accountingCorrectionRequest.update({
      where: { id: correctionRequestId },
      data: {
        status: CorrectionRequestStatus.CANCELLED,
        resolutionNote: declineNote,
        resolvedBy: actor.userId,
        resolvedAt: new Date()
      }
    });

    await audit(tx, {
      action: 'DECLINE_CORRECTION',
      actorId: actor.userId,
      contractId: updated.contractId,
      recordId: updated.recordId,
      entityType: 'AccountingCorrectionRequest',
      entityId: updated.id,
      beforeState: toJsonValue(before),
      afterState: toJsonValue(updated),
      note: declineNote
    });

    return updated;
  });

  return actionResponse('APPLIED', 'درخواست اصلاح رد شد', { contractId: correction.contractId || undefined });
};

const resolveCorrectionRequest = async (command: AccountingActionRequest, actor: Actor) => {
  const correctionRequestId = command.correctionRequestId || command.recordId;
  if (!correctionRequestId) throw new Error('correctionRequestId is required');

  const correction = await prisma.$transaction(async (tx) => {
    const before = await tx.accountingCorrectionRequest.findUnique({ where: { id: correctionRequestId } });
    if (!before) throw new Error('Correction request not found');
    if (before.requestIdempotencyKey) throw new Error('DUTY_LEGACY_ACCOUNTING_CORRECTION_WRITER_RETIRED');
    if (before.status === CorrectionRequestStatus.RESOLVED) {
      return before;
    }
    if (before.status === CorrectionRequestStatus.CANCELLED) {
      throw new Error('Cancelled correction requests cannot be resolved');
    }
    if (before.status === CorrectionRequestStatus.OPEN || before.status === CorrectionRequestStatus.ACKNOWLEDGED) {
      throw new Error('Correction requests must be approved and edited before they can be resolved');
    }
    if (before.status === CorrectionRequestStatus.APPROVED_FOR_SALES_EDIT) {
      throw new Error('Sales must save the correction before accounting can resolve it');
    }
    if (before.status === CorrectionRequestStatus.SALES_EDITED && before.contractId) {
      const contract = await tx.salesContract.findUnique({
        where: { id: before.contractId },
        include: getAccountingInclude()
      });
      if (!contract) throw new Error('Contract not found');
      const [financialRecords, receivables, paymentEvents, taxRecords, correctionRequests] = await Promise.all([
        tx.accountingFinancialRecord.findMany({ where: { contractId: before.contractId }, orderBy: { createdAt: 'desc' } }),
        tx.accountingReceivable.findMany({ where: { contractId: before.contractId } }),
        tx.accountingPaymentStatus.findMany({ where: { contractId: before.contractId } }),
        tx.accountingTaxRecord.findMany({ where: { contractId: before.contractId } }),
        tx.accountingCorrectionRequest.findMany({ where: { contractId: before.contractId }, orderBy: { createdAt: 'desc' } })
      ]);
      const workflow = buildCorrectionReplacementWorkflow(
        toRialDecimal(getContractAmount(contract), contract.currency),
        financialRecords,
        receivables,
        paymentEvents,
        taxRecords,
        correctionRequests
      );
      if (workflow && !workflow.canResolve) {
        throw new Error(`Correction cannot be resolved yet: ${workflow.blockingReasons.join('; ')}`);
      }
    }

    const updated = await tx.accountingCorrectionRequest.update({
      where: { id: correctionRequestId },
      data: {
        status: CorrectionRequestStatus.RESOLVED,
        resolutionNote: command.resolutionNote || command.note || before.resolutionNote,
        resolvedBy: actor.userId,
        resolvedAt: new Date()
      }
    });

    await audit(tx, {
      action: 'RESOLVE_CORRECTION',
      actorId: actor.userId,
      contractId: updated.contractId,
      recordId: updated.recordId,
      entityType: 'AccountingCorrectionRequest',
      entityId: updated.id,
      beforeState: toJsonValue(before),
      afterState: toJsonValue(updated),
      note: command.note || command.resolutionNote || null
    });

    return updated;
  });

  return actionResponse('APPLIED', 'درخواست اصلاح بسته شد', { contractId: correction.contractId || undefined });
};

const flagContract = async (command: AccountingActionRequest, actor: Actor) => {
  if (!command.contractId) throw new Error('contractId is required');
  const flag = await prisma.$transaction(async (tx) => {
    const item = await tx.accountingContractFlag.create({
      data: {
        contractId: command.contractId!,
        category: command.category && command.category in AccountingFlagCategory
          ? AccountingFlagCategory[command.category as keyof typeof AccountingFlagCategory]
          : AccountingFlagCategory.OTHER,
        severity: command.severity && command.severity in AccountingFlagSeverity
          ? AccountingFlagSeverity[command.severity as keyof typeof AccountingFlagSeverity]
          : AccountingFlagSeverity.MEDIUM,
        title: command.title || 'پرچم حسابداری',
        note: command.note,
        createdBy: actor.userId
      }
    });

    await audit(tx, {
      action: 'FLAG_CONTRACT',
      actorId: actor.userId,
      contractId: command.contractId,
      entityType: 'AccountingContractFlag',
      entityId: item.id,
      afterState: toJsonValue(item),
      note: command.note || null
    });

    return item;
  });

  return actionResponse('APPLIED', 'پرچم حسابداری ثبت شد', { contractId: flag.contractId });
};

const closeContractFlag = async (command: AccountingActionRequest, actor: Actor, status: AccountingFlagStatus) => {
  if (!command.flagId) throw new Error('flagId is required');
  const reason = String(status === AccountingFlagStatus.RESOLVED ? (command.resolutionNote || command.note || '') : (command.reason || command.note || '')).trim();
  if (!reason) throw new Error(status === AccountingFlagStatus.RESOLVED ? 'Resolution note is required' : 'Cancellation reason is required');
  const updated = await prisma.$transaction(async (tx) => {
    const before = await tx.accountingContractFlag.findUnique({ where: { id: command.flagId } });
    if (!before) throw new Error('Accounting flag not found');
    assertGeneralFlagTransitionAllowed(before);
    if (before.status !== AccountingFlagStatus.OPEN) throw new Error('Only open flags can be closed or cancelled');
    const now = new Date();
    const item = await tx.accountingContractFlag.update({
      where: { id: before.id },
      data: status === AccountingFlagStatus.RESOLVED
        ? { status, resolutionNote: reason, resolvedBy: actor.userId, resolvedAt: now }
        : { status, cancellationReason: reason, cancelledBy: actor.userId, cancelledAt: now }
    });
    await audit(tx, {
      action: status === AccountingFlagStatus.RESOLVED ? 'RESOLVE_CONTRACT_FLAG' : 'CANCEL_CONTRACT_FLAG',
      actorId: actor.userId, contractId: before.contractId, entityType: 'AccountingContractFlag', entityId: before.id,
      beforeState: toJsonValue(before), afterState: toJsonValue(item), note: reason
    });
    return item;
  });
  return actionResponse('APPLIED', status === AccountingFlagStatus.RESOLVED ? 'پرچم بسته شد' : 'پرچم لغو شد', { contractId: updated.contractId });
};

const recheckFinancialEvidenceReviewCase = async (command: AccountingActionRequest, actor: Actor) => {
  const reviewCaseId = command.reviewCaseId || command.flagId;
  if (!reviewCaseId) throw new Error('شناسه پرونده بررسی الزامی است.');
  return prisma.$transaction(async tx => {
    const before = await tx.accountingContractFlag.findUnique({ where: { id: reviewCaseId } });
    if (!before || !isFinancialEvidenceReviewCase(before) ||
        (command.contractId && before.contractId !== command.contractId)) {
      throw new Error('پرونده بررسی شواهد مالی پیدا نشد.');
    }
    if (before.status !== AccountingFlagStatus.OPEN) {
      throw new Error('فقط پرونده بررسی باز قابل بازآزمایی است.');
    }
    if (!before.sourceFinancialRecordId) {
      throw new Error('پیش‌فاکتور مرتبط با پرونده بررسی پیدا نشد.');
    }
    const source = await tx.accountingFinancialRecord.findUnique({
      where: { id: before.sourceFinancialRecordId },
      select: { contractId: true, kind: true, status: true, financiallyApprovedAt: true },
    });
    if (!source || source.contractId !== before.contractId || source.kind !== FinancialRecordKind.INVOICE_CANDIDATE ||
        source.status === AccountingRecordStatus.VOIDED || source.financiallyApprovedAt) {
      throw new Error('پیش‌فاکتور فعال و تأییدنشدهٔ مرتبط با پرونده بررسی پیدا نشد.');
    }
    try {
      const version = await preflightApprovedPricingAtFinancialApproval(
        tx,
        before.sourceFinancialRecordId,
        actor.userId,
      );
      const now = new Date();
      const updated = await tx.accountingContractFlag.update({
        where: { id: before.id, status: AccountingFlagStatus.OPEN },
        data: {
          status: AccountingFlagStatus.RESOLVED,
          resolvedBy: actor.userId,
          resolvedAt: now,
          resolutionNote: 'بازآزمایی قطعی شواهد با موفقیت انجام شد؛ قرارداد آماده ادامه تأیید مالی است.',
          evidence: toJsonValue({
            ...metadataObject(before.evidence),
            resolutionMode: 'RECONCILED_BY_EVIDENCE_RECHECK',
            lastRecheckedBy: actor.userId,
            lastRecheckedAt: now.toISOString(),
            reconciledApprovedPricingVersionId: version.id,
            reconciledApprovedPricingIntegrityHash: version.integrityHash,
          }),
        },
      });
      await audit(tx, {
        action: 'RECHECK_FINANCIAL_EVIDENCE_REVIEW_RESOLVED',
        actorId: actor.userId,
        contractId: before.contractId,
        recordId: before.sourceFinancialRecordId,
        entityType: 'AccountingContractFlag',
        entityId: before.id,
        beforeState: toJsonValue(before),
        afterState: toJsonValue({
          flag: updated,
          preflight: {
            schemaVersion: version.schemaVersion,
            grossAmount: version.grossAmount,
            discountAmount: version.discountAmount,
            netAmount: version.netAmount,
            integrityHash: version.integrityHash,
          },
        }),
        note: 'Financial evidence preflight passed without mutating the contract, invoice, or approved-pricing versions.',
      });
      return actionResponse('APPLIED', 'بازآزمایی شواهد موفق بود. اکنون می‌توانید تأیید مالی را ادامه دهید.', {
        contractId: before.contractId,
        reviewCaseId: before.id,
        readyForFinancialApproval: true,
        actionUrl: `/dashboard/accounting/contracts/${before.contractId}#financial-records`,
      });
    } catch (error) {
      if (!(error instanceof FinancialEvidenceConflictError)) throw error;
      const actionUrl = financialEvidenceReviewActionUrl(before.contractId, before.id);
      const previousEvidence = metadataObject(before.evidence);
      const nextEvidence = toJsonValue({
        code: error.code,
        technicalDetail: error.technicalDetail,
        userMessageFa: error.userMessageFa,
        reviewKind: error.reviewKind ?? 'GENERAL',
        remediationKind: error.remediationKind ?? 'TECHNICAL_SUPPORT',
        structuredEvidence: error.evidence,
        sourceFinancialRecordId: before.sourceFinancialRecordId,
        actorId: actor.userId,
        createdActorId: previousEvidence.createdActorId || previousEvidence.actorId || before.createdBy,
        lastRecheckedBy: actor.userId,
        actionUrl,
        lastRecheckedAt: new Date().toISOString(),
      });
      const updated = await tx.accountingContractFlag.update({
        where: { id: before.id, status: AccountingFlagStatus.OPEN },
        data: { evidence: nextEvidence },
      });
      await audit(tx, {
        action: 'RECHECK_FINANCIAL_EVIDENCE_REVIEW_STILL_BLOCKED',
        actorId: actor.userId,
        contractId: before.contractId,
        recordId: before.sourceFinancialRecordId,
        entityType: 'AccountingContractFlag',
        entityId: before.id,
        beforeState: toJsonValue(before),
        afterState: toJsonValue(updated),
        note: 'Financial evidence preflight remains blocked; no commercial or financial source was mutated.',
      });
      return actionResponse('REJECTED', `بازآزمایی انجام شد، اما تعارض هنوز باقی است. ${error.userMessageFa}`, {
        contractId: before.contractId,
        reviewCaseId: before.id,
        readyForFinancialApproval: false,
        actionUrl,
      });
    }
  });
};

const voidAccountingReceivable = async (command: AccountingActionRequest, actor: Actor) => {
  if (!command.receivableId) throw accountingVoidInputError('دریافتنی را از فهرست دریافتنی‌ها انتخاب کنید.', '/dashboard/accounting/receivables');
  const reason = String(command.reason || command.note || '').trim();
  if (!reason) throw accountingVoidInputError('دلیل ابطال دریافتنی را وارد کنید.');
  const result = await prisma.$transaction(async tx => {
    let before = await tx.accountingReceivable.findUnique({ where: { id: command.receivableId },
      include: { paymentStatuses: true } });
    if (!before) throw accountingVoidInputError('دریافتنی پیدا نشد. فهرست دریافتنی‌ها را تازه‌سازی کنید.', '/dashboard/accounting/receivables');
    const partner = before.invoiceRecordId ? await lockPartnerFinancialVoidSource(tx, before.invoiceRecordId, actor.userId, command.correlationId || randomUUID()) : null;
    await lockAccountingContract(tx, partner?.contractId ?? before.contractId);
    before = await tx.accountingReceivable.findUnique({ where: { id: command.receivableId },
      include: { paymentStatuses: true } });
    if (!before) throw accountingVoidInputError('دریافتنی پیدا نشد. فهرست دریافتنی‌ها را تازه‌سازی کنید.', '/dashboard/accounting/receivables');
    if (before.status === ReceivableStatus.VOIDED) return before;
    if (!before.paidAmount.isZero()) throw new AccountingVoidBlockedError(
      'این دریافتنی هنوز مبلغ پرداخت‌شده دارد. ابتدا دریافت‌های آن را برگشت بزنید.', undefined,
      `/dashboard/accounting/payments?recordId=${before.paymentStatuses.find(item => item.status !== PaymentAccountingStatus.REVERSED)?.id || ''}`,
    );
    const activePayment = before.paymentStatuses.find(payment => payment.method === AccountingPaymentMethod.CHECK
      ? payment.status !== PaymentAccountingStatus.REVERSED && payment.checkStatus !== CheckAccountingStatus.BOUNCED &&
        payment.checkStatus !== CheckAccountingStatus.RETURNED && payment.checkStatus !== CheckAccountingStatus.REPLACED
      : payment.status !== PaymentAccountingStatus.REVERSED && payment.status !== PaymentAccountingStatus.EXPECTED);
    if (activePayment) throw new AccountingVoidBlockedError(
      activePayment.method === AccountingPaymentMethod.CHECK
        ? 'چک فعال را ابتدا عودت یا برگشت بزنید.' : 'دریافت فعال را ابتدا برگشت بزنید.', undefined,
      `/dashboard/accounting/payments?recordId=${activePayment.id}`,
    );
    let voidCase: AccountingFinancialVoidCase | null = null;
    if (before.invoiceRecordId) {
      voidCase = await tx.accountingFinancialVoidCase.findFirst({ where: {
        sourceRecordId: before.invoiceRecordId, status: AccountingVoidCaseStatus.OPEN,
      }, orderBy: { startedAt: 'desc' } });
      if (!voidCase) throw new AccountingVoidBlockedError(
        'این دریافتنی به فاکتور معتبر متصل است. ابتدا پرونده ابطال همان فاکتور را شروع کنید.', undefined,
        before.contractId ? `/dashboard/accounting/contracts/${before.contractId}#financial-records` : undefined,
      );
      const workflow = await loadAccountingVoidWorkflow(tx, voidCase);
      if (workflow.nextAction?.kind !== 'VOID_RECEIVABLE' || workflow.nextAction.targetId !== before.id) {
        throw new AccountingVoidBlockedError(workflow.blockers[0]?.messageFa || 'مراحل قبلی پرونده ابطال را کامل کنید.', workflow,
          `/dashboard/accounting/contracts/${voidCase.contractId}#financial-void-cases`);
      }
    }
    const effectiveAt = requiredAccountingEffectiveAt(command.effectiveAt || command.occurredAt,
      `/dashboard/accounting/receivables?recordId=${before.id}`);
    try {
      validateFinancialEventDate(effectiveAt, before.createdAt);
    } catch (error) {
      throw accountingVoidInputError(error instanceof Error ? error.message : 'تاریخ مؤثر معتبر نیست.', `/dashboard/accounting/receivables?recordId=${before.id}`);
    }
    const updated = await tx.accountingReceivable.update({ where: { id: before.id }, data: {
      status: ReceivableStatus.VOIDED,
      metadata: { ...metadataObject(before.metadata), voidReason: reason, voidedAt: effectiveAt.toISOString(),
        voidedBy: actor.userId, voidCaseId: voidCase?.id || null },
    } });
    await audit(tx, { action: 'VOID_ACCOUNTING_RECEIVABLE', actorId: actor.userId, contractId: before.contractId,
      recordId: before.invoiceRecordId, entityType: 'AccountingReceivable', entityId: before.id,
      beforeState: toJsonValue(before), afterState: toJsonValue(updated), note: reason });
    return updated;
  });
  return actionResponse('APPLIED', 'دریافتنی باطل شد. اکنون مرحله بعدی پرونده را انجام دهید.', {
    contractId: result.contractId || undefined, receivableIds: [result.id],
  });
};

export async function voidAccountingRecordInTransaction(tx: Prisma.TransactionClient, input: {
  recordId: string;
  actorId: string;
  voidReason: string;
  externalReference: string;
  downstreamNote: string;
  voidedAt: Date;
  voidCaseId?: string;
  requireStepwiseDependencies?: boolean;
}) {
  const { recordId, actorId, voidReason, externalReference, downstreamNote, voidedAt, voidCaseId,
    requireStepwiseDependencies = false } = input;
    const before = await tx.accountingFinancialRecord.findUnique({
      where: { id: recordId },
      include: {
        receivables: true,
        taxRecords: true
      }
    });
    if (!before) throw new Error('Accounting record not found');
    if (before.status === AccountingRecordStatus.VOIDED) return before;
    if (before.kind !== FinancialRecordKind.INVOICE_CANDIDATE) {
      throw new Error('Only invoice records can be voided from this workflow');
    }
    if ((before.financiallyApprovedAt || before.systemInvoiceNumber) && !voidReason) {
      throw new Error('دلیل ابطال رکورد مالی الزامی است.');
    }
    const receivableIds = before.receivables.map((item) => item.id);
    const payments = receivableIds.length
      ? await tx.accountingPaymentStatus.findMany({ where: { receivableId: { in: receivableIds } } })
      : [];
    const hasReceivedPayments = payments.some((item) => isReceivedPaymentStatus(item.status) &&
      !(before.sourceKind === PARTNER_INTERNAL_ACCOUNTING_SOURCE && requireStepwiseDependencies && item.method === 'CHECK' &&
        ['BOUNCED', 'RETURNED', 'REPLACED'].includes(item.checkStatus || '')));
    const hasSubmittedTax = before.taxRecords.some((item) => isSubmittedTaxStatus(item.submissionStatus));
    if ((hasReceivedPayments || hasSubmittedTax) && !downstreamNote) {
      throw new Error('Downstream payment or tax correction evidence is required before voiding this record');
    }
    const unsafeReceivables = before.receivables.filter((item) => (
      item.status === ReceivableStatus.PARTIALLY_PAID ||
      item.status === ReceivableStatus.SETTLED ||
      item.paidAmount.gt(0)
    ));
    if (unsafeReceivables.length > 0 && !downstreamNote) {
      throw new Error('Paid receivables require downstream correction evidence before voiding this record');
    }

    if (requireStepwiseDependencies && before.receivables.some(item => item.status !== ReceivableStatus.VOIDED)) {
      throw new Error('ابتدا دریافتنی‌های وابسته را از پرونده ابطال باطل کنید.');
    }

    for (const receivable of before.receivables.filter(item => !requireStepwiseDependencies && item.paidAmount.isZero() &&
      (item.status === ReceivableStatus.OPEN || item.status === ReceivableStatus.OVERDUE))) {
      await tx.accountingReceivable.updateMany({ where: { id: receivable.id, paidAmount: new Prisma.Decimal(0),
        status: { in: [ReceivableStatus.OPEN, ReceivableStatus.OVERDUE] } }, data: {
        status: ReceivableStatus.VOIDED,
        metadata: {
          ...metadataObject(receivable.metadata),
          voidedWithInvoiceRecordId: before.id,
          voidReason,
          externalVoidReference: externalReference || null
        }
      } });
    }

    for (const taxRecord of before.taxRecords.filter(item => !isSubmittedTaxStatus(item.submissionStatus))) {
      const updatedTaxRecord = await tx.accountingTaxRecord.update({ where: { id: taxRecord.id }, data: {
        readinessStatus: TaxReadinessStatus.NOT_READY,
        submissionStatus: TaxSubmissionStatus.NOT_READY,
        metadata: {
          ...metadataObject(taxRecord.metadata),
          voidedWithInvoiceRecordId: before.id,
          voidedAt: voidedAt.toISOString(),
          voidedBy: actorId,
        },
      } });
      await audit(tx, {
        action: 'RETIRE_UNSENT_TAX_RECORD_ON_INVOICE_VOID',
        actorId,
        contractId: before.contractId,
        recordId: before.id,
        entityType: 'AccountingTaxRecord',
        entityId: taxRecord.id,
        beforeState: toJsonValue(taxRecord),
        afterState: toJsonValue(updatedTaxRecord),
        note: 'سابقه مالیاتی ارسال‌نشده هم‌زمان با ابطال رکورد مالی غیرفعال شد.',
      });
    }

    const beforeMetadata = metadataObject(before.metadata);
    const record = await tx.accountingFinancialRecord.update({
      where: { id: recordId },
      data: {
        status: AccountingRecordStatus.VOIDED,
        voidedAt,
        metadata: {
          ...beforeMetadata,
          voidReason: voidReason || beforeMetadata.voidReason,
          externalVoidReference: externalReference || beforeMetadata.externalVoidReference,
          downstreamCorrectionNote: downstreamNote || beforeMetadata.downstreamCorrectionNote,
          voidedAt: voidedAt.toISOString(),
          ...(voidCaseId ? { voidCaseId } : {}),
        }
      }
    });
    await recordFinancialCreditTransition(tx, record.contractId, actorId, 'SELLER_CREDIT_RECOMPUTED_AFTER_VOID');
    await audit(tx, {
      action: 'VOID_ACCOUNTING_RECORD',
      actorId,
      contractId: record.contractId,
      recordId: record.id,
      entityType: 'AccountingFinancialRecord',
      entityId: record.id,
      beforeState: toJsonValue(before),
      afterState: toJsonValue(record),
      note: voidReason || null
    });
    if (before.systemInvoiceNumber) {
      const releasedClaim = await tx.accountingInvoiceNumberClaim.deleteMany({
        where: { number: before.systemInvoiceNumber, financialRecordId: before.id },
      });
      if (releasedClaim.count > 0) {
        await audit(tx, {
          action: 'RELEASE_VOIDED_INVOICE_NUMBER',
          actorId,
          contractId: record.contractId,
          recordId: record.id,
          entityType: 'AccountingFinancialRecord',
          entityId: record.id,
          beforeState: toJsonValue({ systemInvoiceNumber: before.systemInvoiceNumber, activeOwnerRecordId: before.id }),
          afterState: toJsonValue({ systemInvoiceNumber: before.systemInvoiceNumber, activeOwnerRecordId: null }),
          note: 'شماره فاکتور پس از تکمیل ابطال برای استفاده مجدد آزاد شد.',
        });
      }
    }
    return record;
}

const voidAccountingRecord = async (command: AccountingActionRequest, actor: Actor) => {
  const recordId = command.recordId || command.invoiceId;
  if (!recordId) throw new Error('رکورد مالی برای ابطال مشخص نشده است.');
  const result = await prisma.$transaction(async tx => {
    let source = await tx.accountingFinancialRecord.findUnique({ where: { id: recordId },
      select: { sourceKind: true, metadata: true, sourceSnapshot: true, contractId: true } });
    const partner = await lockPartnerFinancialVoidSource(tx, recordId, actor.userId, command.correlationId || randomUUID());
    await lockAccountingContract(tx, partner?.contractId ?? source?.contractId);
    source = await tx.accountingFinancialRecord.findUnique({ where: { id: recordId },
      select: { sourceKind: true, metadata: true, sourceSnapshot: true, contractId: true } });
    if (!partner && hasConflictingPartnerAccountingEvidence(source)) {
      throw new PartnerAccountingCommandError('INTEGRITY_CONFLICT', 'شواهد منبع پرونده همکار قابل ابطال از مسیر عمومی نیست.');
    }
    const voidCase = await tx.accountingFinancialVoidCase.findFirst({ where: {
      sourceRecordId: recordId, status: AccountingVoidCaseStatus.OPEN,
    }, orderBy: { startedAt: 'desc' } });
    if (!voidCase) throw new AccountingVoidBlockedError(
      'ابتدا پرونده ابطال این رکورد مالی را شروع کنید.', undefined,
      '/dashboard/accounting/invoice-candidates',
    );
    const retainedRecord = voidCase.retainedRecordId ? await tx.accountingFinancialRecord.findUnique({
      where: { id: voidCase.retainedRecordId },
    }) : null;
    const retainedRecordHasOpenVoidCase = retainedRecord ? Boolean(await tx.accountingFinancialVoidCase.findFirst({ where: {
      sourceRecordId: retainedRecord.id,
      status: AccountingVoidCaseStatus.OPEN,
    } })) : false;
    if (partner && retainedRecord) {
      if (retainedRecord.sourceKind !== partner.invoice.sourceKind || retainedRecord.sourceId !== partner.sourceId) {
        throw new Error('فاکتور باقی‌مانده از همین سند داخلی همکار نیست.');
      }
      await readPartnerInvoiceSource(tx, retainedRecord, partner.caseId);
    }
    try {
      validateRetainedRecordForCompletion({
        sourceRecordId: recordId,
        contractId: voidCase.contractId,
        reasonKind: voidCase.reasonKind,
        retainedRecordId: voidCase.retainedRecordId,
        retainedRecord: partner && retainedRecord ? { ...retainedRecord, contractId: partner.contractId } : retainedRecord,
        retainedRecordHasOpenVoidCase,
      });
    } catch (error) {
      throw new AccountingVoidBlockedError(error instanceof Error ? error.message : 'فاکتور معتبر باقی‌مانده قابل تأیید نیست.',
        undefined, `/dashboard/accounting/contracts/${voidCase.contractId}#financial-records`);
    }
    const workflow = await loadAccountingVoidWorkflow(tx, voidCase);
    if (workflow.nextAction?.kind !== 'VOID_FINANCIAL_RECORD') throw new AccountingVoidBlockedError(
      workflow.blockers[0]?.messageFa || 'مراحل قبلی پرونده ابطال را کامل کنید.', workflow,
      `/dashboard/accounting/contracts/${voidCase.contractId}#financial-void-cases`,
    );
    const record = await voidAccountingRecordInTransaction(tx, {
      recordId,
      actorId: actor.userId,
      voidReason: voidCase.reason,
      externalReference: '',
      downstreamNote: '',
      voidedAt: voidCase.effectiveAt,
      voidCaseId: voidCase.id,
      requireStepwiseDependencies: true,
    });
    const completed = await tx.accountingFinancialVoidCase.update({ where: { id: voidCase.id }, data: {
      status: AccountingVoidCaseStatus.COMPLETED, completedBy: actor.userId, completedAt: new Date(),
    } });
    await audit(tx, { action: 'COMPLETE_ACCOUNTING_VOID_CASE', actorId: actor.userId,
      contractId: voidCase.contractId, recordId, entityType: 'AccountingFinancialVoidCase', entityId: voidCase.id,
      beforeState: toJsonValue(voidCase), afterState: toJsonValue(completed), note: voidCase.reason });
    return { record, voidCase: completed };
  });

  const releasedNumberMessage = result.record.systemInvoiceNumber
    ? ` شماره فاکتور ${result.record.systemInvoiceNumber} اکنون برای ثبت روی رکورد مالی دیگر آزاد است.`
    : '';
  return actionResponse('APPLIED', `رکورد مالی باطل شد و پرونده ابطال تکمیل شد.${releasedNumberMessage}`, {
    contractId: result.record.contractId || undefined, financialRecordIds: [result.record.id], voidCaseIds: [result.voidCase.id],
  });
};

const deleteDraftAccountingRecord = async (command: AccountingActionRequest, actor: Actor) => {
  const recordId = command.recordId || command.invoiceId;
  if (!recordId) throw new Error('شناسه پیش‌نویس رکورد مالی الزامی است.');

  // Older drafts may contain full graph histories that have to survive deletion in the audit.
  const result = await runFinancialRecordTransaction(tx => deleteDraftAccountingRecordInTransaction(tx, command, actor),
    { timeout: 30_000 });
  return actionResponse('APPLIED', 'پیش‌نویس رکورد مالی حذف شد. پس از تکمیل اصلاح مبدأ، پیش‌فاکتور تازه ایجاد کنید.',
    { contractId: result.contractId || undefined, financialRecordIds: [result.id] });
};

export async function deleteDraftAccountingRecordInTransaction(tx: Prisma.TransactionClient, command: AccountingActionRequest, actor: Actor) {
    const recordId = command.recordId || command.invoiceId;
    if (!recordId) throw new Error('شناسه پیش‌نویس رکورد مالی الزامی است.');
    // Serialize with Partner approval, receipts and cancellation, then re-read.
    const partner = await lockPartnerFinancialVoidSource(tx, recordId, actor.userId, command.correlationId || randomUUID(), 'DELETE_DRAFT');
    const before = await tx.accountingFinancialRecord.findUnique({
      where: { id: recordId },
      include: {
        invoiceItems: true,
        taxRecords: true,
        receivables: true,
        journalVouchers: true
      }
    });
    if (!before) throw new Error('پیش‌نویس رکورد مالی پیدا نشد.');
    if (!partner && hasConflictingPartnerAccountingEvidence(before)) {
      throw new PartnerAccountingCommandError('INTEGRITY_CONFLICT', 'شواهد منبع پرونده همکار قابل حذف از مسیر عمومی نیست.');
    }
    if (before.kind !== FinancialRecordKind.INVOICE_CANDIDATE || before.status !== AccountingRecordStatus.DRAFT || before.financiallyApprovedAt || before.systemInvoiceNumber || before.postedAt) {
      throw new Error('فقط پیش‌نویس ارسال‌نشده و تأییدنشده قابل حذف است.');
    }
    if (before.receivables.length > 0 || before.journalVouchers.length > 0) {
      throw new Error('این پیش‌نویس دارای ثبت‌های حسابداری وابسته است و قابل حذف نیست.');
    }

    if (partner && (before.taxRecords.some(item => isSubmittedTaxStatus(item.submissionStatus)) ||
        await tx.accountingFinancialVoidCase.count({ where: { sourceRecordId: before.id } }))) {
      throw new Error('پیش‌نویس دارای سابقه مالیاتی یا پرونده ابطال قابل حذف نیست.');
    }

    const supersededReviewCases = await tx.accountingContractFlag.findMany({
      where: {
        sourceFinancialRecordId: before.id,
        status: AccountingFlagStatus.OPEN,
        trackingCode: { startsWith: FINANCIAL_EVIDENCE_REVIEW_PREFIX },
      },
    });

    for (const reviewCase of supersededReviewCases) {
      const resolvedCase = await tx.accountingContractFlag.update({
        where: { id: reviewCase.id },
        data: {
          status: AccountingFlagStatus.RESOLVED,
          resolvedBy: actor.userId,
          resolvedAt: new Date(),
          resolutionNote: 'پیش‌فاکتور ناسازگار حذف شد. این پرونده فقط برای همان پیش‌فاکتور بسته شد و پیش‌فاکتور تازه باید از مبدأ اصلاح‌شده ساخته شود.',
          evidence: toJsonValue({
            ...metadataObject(reviewCase.evidence),
            resolutionMode: 'SOURCE_DRAFT_RETIRED',
          }),
        },
      });
      await audit(tx, {
        action: 'SUPERSEDE_FINANCIAL_EVIDENCE_REVIEW_ON_DRAFT_DELETION',
        actorId: actor.userId,
        contractId: before.contractId,
        recordId: before.id,
        entityType: 'AccountingContractFlag',
        entityId: reviewCase.id,
        beforeState: toJsonValue(reviewCase),
        afterState: toJsonValue(resolvedCase),
        note: 'پیش‌فاکتور ناسازگار حذف شد؛ هیچ مقدار تجاری یا کمیتی بازنویسی نشد.',
      });
    }

    await tx.accountingInvoiceCandidateItem.deleteMany({ where: { invoiceId: before.id } });
    await tx.accountingTaxRecord.deleteMany({ where: { invoiceRecordId: before.id } });
    await tx.accountingFinancialRecord.delete({ where: { id: before.id }, select: { id: true } });

    await audit(tx, {
      action: 'DELETE_DRAFT_ACCOUNTING_RECORD',
      actorId: actor.userId,
      contractId: before.contractId,
      recordId: before.id,
      entityType: 'AccountingFinancialRecord',
      entityId: before.id,
      beforeState: toJsonValue(before),
      note: command.note || null
    });

    return before;
}

const actionResponse = (status: 'APPLIED' | 'REJECTED' | 'NEEDS_CONFIRMATION', messageFa: string, affected: Record<string, unknown>) => ({
  actionId: `act_${Date.now()}`,
  status,
  messageFa,
  affected
});

const getPagination = (query: any = {}) => {
  const page = Math.max(Number(query.page) || 1, 1);
  const pageSize = Math.min(Math.max(Number(query.pageSize || query.limit) || DEFAULT_PAGE_SIZE, 1), 200);
  return { page, pageSize, skip: (page - 1) * pageSize };
};

const dateRangeFilter = (query: any, field: string) => {
  const range: Record<string, Date> = {};
  if (query.dateFrom) {
    const from = new Date(String(query.dateFrom));
    if (!Number.isNaN(from.getTime())) range.gte = from;
  }
  if (query.dateTo) {
    const to = new Date(String(query.dateTo));
    if (!Number.isNaN(to.getTime())) range.lte = to;
  }
  return Object.keys(range).length ? { [field]: range } : {};
};

const getActorMap = async (ids: string[], database: Prisma.TransactionClient = prisma) => {
  const uniqueIds = [...new Set(ids.filter(Boolean))];
  if (!uniqueIds.length) return new Map<string, { id: string; displayName: string; username: string }>();
  const users = await database.user.findMany({
    where: { id: { in: uniqueIds } },
    select: { id: true, firstName: true, lastName: true, username: true }
  });
  return new Map(users.map((user) => [
    user.id,
    {
      id: user.id,
      displayName: `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.username,
      username: user.username
    }
  ]));
};

const getContractContextMap = async (contractIds: string[], database: Prisma.TransactionClient = prisma) => {
  const uniqueIds = [...new Set(contractIds.filter(Boolean))];
  if (!uniqueIds.length) return new Map<string, any>();
  const contracts = await database.salesContract.findMany({
    where: { id: { in: uniqueIds } },
    select: { id: true, contractNumber: true, titlePersian: true, title: true,
      status: true, createdAt: true, customer: { select: { id: true, firstName: true,
        lastName: true, companyName: true, nationalCode: true } } }
  });
  return new Map(contracts.map((contract) => [
    contract.id,
    {
      contractId: contract.id,
      contractNumber: contract.contractNumber,
      titlePersian: contract.titlePersian || contract.title,
      status: contract.status,
      createdAt: contract.createdAt,
      customer: {
        id: contract.customer?.id,
        displayName: getCustomerName(contract.customer || {}),
        nationalCode: contract.customer?.nationalCode
      }
    }
  ]));
};

const attachListContext = async <T extends { contractId?: string | null; createdBy?: string | null; actorId?: string | null; resolvedBy?: string | null }>(
  rows: T[], database: Prisma.TransactionClient = prisma,
) => {
  const contractMap = await getContractContextMap(rows.flatMap(row => row.contractId ? [row.contractId] : []), database);
  const actorMap = await getActorMap(rows.flatMap(row => [row.createdBy, row.actorId, row.resolvedBy].filter(Boolean) as string[]), database);
  return rows.map((row) => ({
    ...row,
    contract: row.contractId ? contractMap.get(row.contractId) || null : null,
    actor: row.actorId ? actorMap.get(row.actorId) || null : null,
    createdByUser: row.createdBy ? actorMap.get(row.createdBy) || null : null,
    resolvedByUser: row.resolvedBy ? actorMap.get(row.resolvedBy) || null : null
  }));
};

const searchContractIds = async (search: string | undefined, database: Prisma.TransactionClient) => {
  const normalized = String(search || '').trim();
  if (!normalized) return undefined;
  const contracts = await database.salesContract.findMany({
    where: {
      OR: [
        { contractNumber: { contains: normalized, mode: 'insensitive' } },
        { title: { contains: normalized, mode: 'insensitive' } },
        { titlePersian: { contains: normalized, mode: 'insensitive' } },
        { customer: { firstName: { contains: normalized, mode: 'insensitive' } } },
        { customer: { lastName: { contains: normalized, mode: 'insensitive' } } },
        { customer: { companyName: { contains: normalized, mode: 'insensitive' } } },
        { customer: { nationalCode: { contains: normalized, mode: 'insensitive' } } }
      ]
    },
    select: { id: true }
  });
  return contracts.map((contract) => contract.id);
};

const applyContractSearch = async (where: { contractId?: any; AND?: any }, query: any, scope: AccountingReadScope,
  kind: Parameters<AccountingReadScope['search']>[0]) => {
  const contractIds = await searchContractIds(query.search, scope.database);
  if (!contractIds) return true;
  where.AND = [...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
    await scope.search(kind, contractIds, String(query.search).trim())];
  return true;
};

export const listFinancialRecords = async (query: any = {}, actor?: AccountingReadActor) => withAccountingReadScope(prisma, actor, async scope => {
  const prisma = scope.database;
  const where: Prisma.AccountingFinancialRecordWhereInput = scope.financial();
  if (query.recordId) where.id = String(query.recordId);
  // Filter the Partner source before pagination. Filtering contextualized page
  // results would omit valid cases as soon as ordinary records fill the page.
  if (query.sourceKind === PARTNER_INTERNAL_ACCOUNTING_SOURCE) where.sourceKind = PARTNER_INTERNAL_ACCOUNTING_SOURCE;
  const isInvoiceCandidateQuery = query.kind === FinancialRecordKind.INVOICE_CANDIDATE
    || query.view === 'actionable'
    || query.view === 'invoiced';
  if (isInvoiceCandidateQuery) {
    const population = resolveInvoiceCandidatePopulation({
      view: query.view,
      status: query.status,
      period: query.period,
      date: query.date,
      cutoff: query.cutoff,
    });
    Object.assign(
      where,
      invoiceCandidatePopulationWhere(population) as Prisma.AccountingFinancialRecordWhereInput,
    );
  } else {
    if (query.kind && query.kind !== 'ALL') where.kind = query.kind;
    if (
      query.status
      && query.status !== 'ALL'
      && (ACCOUNTING_RECORD_STATUSES as readonly string[]).includes(String(query.status))
    ) where.status = query.status;
  }
  if (query.contractId) where.contractId = query.contractId;
  Object.assign(where, dateRangeFilter(query, 'createdAt'));
  const { page, pageSize, skip } = getPagination(query);
  const hasSearchMatches = await applyContractSearch(where, query, scope, 'FINANCIAL');
  if (!hasSearchMatches) return { items: [], page, pageSize, total: 0 };
  const [rows, total] = await Promise.all([
    prisma.accountingFinancialRecord.findMany({
      where: scope.financial(where),
      select: { ...accountingFinancialRegisterSelect, invoiceItems: true,
        taxRecords: { where: scope.tax() }, receivables: { where: scope.receivable(),
          ...(query.recordId ? { include: { paymentStatuses: { where: scope.payment(), orderBy: { createdAt: 'desc' } } } } : {}) } },
      orderBy: { createdAt: 'desc' },
      skip,
      take: pageSize
    }),
    prisma.accountingFinancialRecord.count({ where: scope.financial(where) })
  ]);
  return {
    items: await attachListContext(await scope.contextualize('FINANCIAL', await attachPartnerRegisterSnapshots(prisma, rows))),
    page,
    pageSize,
    total
  };
}, query.recordId ? { financialRecordId: String(query.recordId) } : { purpose: 'REGISTER' });

export const listReceivables = async (query: any = {}, actor?: AccountingReadActor) => withAccountingReadScope(prisma, actor, async scope => {
  const prisma = scope.database;
  const population = resolveReceivablePopulation(query);
  const where = scope.receivable(receivablePopulationWhere(population) as Prisma.AccountingReceivableWhereInput);
  if (query.contractId) where.contractId = query.contractId;
  if (!query.due) Object.assign(where, dateRangeFilter(query, 'dueDate'));
  const { page, pageSize, skip } = getPagination(query);
  const focused = query.recordId
    ? await prisma.accountingReceivable.findFirst({ where: scope.receivable({ id: String(query.recordId) }), include: { paymentStatuses: { where: scope.payment() } } })
    : null;
  const focusItems = focused ? await attachListContext(await scope.contextualize('RECEIVABLE', [focused]), prisma) : [];
  const emptyFocus = query.recordId ? {
    focus: {
      ...resolveCollectionFocus(query.recordId, [], focusItems[0] || null),
      inPage: false,
    },
  } : {};
  const hasSearchMatches = await applyContractSearch(where, query, scope, 'RECEIVABLE');
  if (!hasSearchMatches) return { items: [], page, pageSize, total: 0, ...emptyFocus };
  if (population.outstandingAt) {
    const cutoff = population.outstandingAt;
    const contractFilter = where.contractId as Prisma.StringNullableFilter | string | undefined;
    const invoiceWhere: Prisma.AccountingFinancialRecordWhereInput = { kind: FinancialRecordKind.INVOICE_CANDIDATE,
      ...(contractFilter ? { contractId: contractFilter } : {}),
      OR: [
        { sourceKind: PARTNER_INTERNAL_ACCOUNTING_SOURCE, financiallyApprovedAt: { not: null } },
        {
          contractId: { not: null },
          financiallyApprovedAt: { not: null },
          status: { in: ['ISSUED', 'POSTED', 'VOIDED'] },
          // Missing invoice dates use the historical audit timestamp. A void
          // can have a separate effective time from the original issue.
          OR: [{ systemInvoiceDate: null }, { systemInvoiceDate: { lt: cutoff } }, { status: 'VOIDED' }],
        },
      ],
    };
    const finishPopulation = startAccountingReadPhase('population');
    await applyContractSearch(invoiceWhere, query, scope, 'FINANCIAL');
    const invoices = await prisma.accountingFinancialRecord.findMany({
      where: scope.financial(invoiceWhere),
      select: accountingTrendInvoiceSelect,
    });
    const ordinaryInvoices = invoices.filter(row => row.contractId !== null);
    const partnerInvoiceIds = invoices.filter(row => row.sourceKind === PARTNER_INTERNAL_ACCOUNTING_SOURCE).map(row => row.id);
    const contractIds = [...new Set(ordinaryInvoices.flatMap(row => row.contractId ? [row.contractId] : []))];
    const payments = contractIds.length ? await prisma.accountingPaymentStatus.findMany({
      where: scope.payment({ contractId: { in: contractIds } }),
      select: accountingTrendPaymentSelect,
    }) : [];
    const auditWhere: Prisma.AccountingAuditLogWhereInput = {
      ...(contractFilter ? { contractId: contractFilter } : {}),
      OR: [
        { entityType: 'AccountingFinancialRecord', entityId: { in: ordinaryInvoices
          .filter(row => !row.systemInvoiceDate || (row.status === 'VOIDED' && !row.voidedAt)).map(row => row.id) },
          action: { in: historicalInvoiceAuditActions } },
        { entityType: 'AccountingPaymentStatus', entityId: { in: payments
          .filter(row => !row.occurredAt || row.method === 'CHECK').map(row => row.id) },
          action: { in: historicalPaymentAuditActions } },
      ],
    };
    await applyContractSearch(auditWhere, query, scope, 'AUDIT');
    const auditHeaders = ordinaryInvoices.length ? await prisma.accountingAuditLog.findMany({
      where: scope.audit(auditWhere),
      select: accountingTrendAuditSelect,
    }) : [];
    const auditEvents = await attachAccountingTrendAuditState(prisma, auditHeaders);
    countAccountingReadRows('historicalInvoices', invoices.length);
    countAccountingReadRows('historicalPayments', payments.length);
    countAccountingReadRows('historicalAuditEvents', auditEvents.length);
    const projections = buildOutstandingContractSnapshots({
      invoices: ordinaryInvoices,
      payments,
      auditEvents,
      cutoff,
    }).map((row) => ({
      id: `outstanding:${row.contractId}:${cutoff.toISOString()}`,
      contractId: row.contractId,
      invoiceRecordId: null,
      sourcePaymentId: null,
      customerId: null,
      originalAmount: String(row.invoicedRial),
      paidAmount: String(row.receivedRial),
      remainingAmount: String(row.outstandingRial),
      currency: DEFAULT_CURRENCY,
      dueDate: cutoff,
      status: ReceivableStatus.OPEN,
      metadata: { historicalOutstandingAt: cutoff.toISOString() },
      createdBy: 'historical-projection',
      createdAt: cutoff,
      updatedAt: cutoff,
    }));
    const partnerRows = partnerInvoiceIds.length ? await readPartnerOutstandingHistory(prisma, { invoiceIds: partnerInvoiceIds,
      cutoff, asOf: scope.asOf }) : [];
    countAccountingReadRows('historicalPartnerBalances', partnerRows.length);
    const ordinaryPage = projections.slice(skip, skip + pageSize);
    const partnerPage = partnerRows.slice(Math.max(0, skip - projections.length), Math.max(0, skip + pageSize - projections.length));
    finishPopulation();
    const pageItems = await measureAccountingReadPhase('rowHydration', async () => [
      ...await attachListContext(ordinaryPage, prisma),
      ...await attachListContext(await scope.contextualize('RECEIVABLE', partnerPage), prisma),
    ]);
    return {
      items: pageItems,
      page,
      pageSize,
      total: projections.length + partnerRows.length,
      ...(query.recordId ? {
        focus: {
          ...resolveCollectionFocus(query.recordId, [...projections, ...partnerRows].map(row => row.id), focusItems[0] || null),
          inPage: pageItems.some((row) => row.id === String(query.recordId)),
        },
      } : {}),
    };
  }
  const [rows, total] = await Promise.all([
    prisma.accountingReceivable.findMany({
      where,
      include: { paymentStatuses: { where: scope.payment() } },
      orderBy: { dueDate: 'asc' },
      skip,
      take: pageSize
    }),
    prisma.accountingReceivable.count({ where })
  ]);
  const items = await attachListContext(await scope.contextualize('RECEIVABLE', rows));
  const focusMatchesPopulation = focused
    ? await prisma.accountingReceivable.count({ where: { AND: [where, { id: focused.id }] } }) > 0
    : false;
  return {
    items,
    page,
    pageSize,
    total,
    ...(query.recordId ? {
      focus: {
        ...resolveCollectionFocus(query.recordId, focusMatchesPopulation ? [String(query.recordId)] : [], focusItems[0] || null),
        inPage: rows.some((row) => row.id === String(query.recordId)),
      },
    } : {}),
  };
}, resolveReceivablePopulation(query).outstandingAt ? {} : { purpose: 'REGISTER' });

export const listPaymentStatuses = async (query: any = {}, actor?: AccountingReadActor) => withAccountingReadScope(prisma, actor, async scope => {
  const prisma = scope.database;
  const population = resolvePaymentPopulation(query);
  const where = scope.payment(paymentPopulationWhere(population) as Prisma.AccountingPaymentStatusWhereInput);
  if (query.checkStatus && query.checkStatus !== 'ALL' && !query.view) where.checkStatus = query.checkStatus;
  if (query.method && query.method !== 'ALL') where.method = query.method;
  if (query.contractId) where.contractId = query.contractId;
  if (!query.period) Object.assign(where, dateRangeFilter(query, 'createdAt'));
  const { page, pageSize, skip } = getPagination(query);
  const focused = query.recordId
    ? await prisma.accountingPaymentStatus.findFirst({ where: scope.payment({ id: String(query.recordId) }) })
    : null;
  const focusItems = focused ? await attachListContext(await scope.contextualize('PAYMENT', [focused]), prisma) : [];
  const emptyFocus = query.recordId ? {
    focus: {
      ...resolveCollectionFocus(query.recordId, [], focusItems[0] || null),
      inPage: false,
    },
  } : {};
  const hasSearchMatches = await applyContractSearch(where, query, scope, 'PAYMENT');
  if (!hasSearchMatches) return { items: [], page, pageSize, total: 0, ...emptyFocus };
  if (population.received) {
    const finishPopulation = startAccountingReadPhase('population');
    const period = population.periodRange;
    const sourceRows = await prisma.accountingPaymentStatus.findMany({
      where: { AND: [where, { OR: [
        // Stored movements (and legacy reversals inferred from them) can
        // have a different effective date from the payment header.
        { metadata: { path: ['collectionMovements'], array_contains: [] } },
        {
          AND: [
            { OR: [
              { method: 'CHECK', checkStatus: 'CLEARED' },
              { method: { not: 'CHECK' }, status: { in: ['RECEIVED', 'RECONCILED', 'REVERSED'] } },
            ] },
            ...(period ? [{ OR: [{ occurredAt: period }, { occurredAt: null, createdAt: period }] }] : []),
          ],
        },
      ] }] },
      select: accountingTrendPaymentSelect,
      orderBy: [{ occurredAt: 'desc' }, { createdAt: 'desc' }],
    });
    countAccountingReadRows('receiptCandidates', sourceRows.length);
    const projections = sourceRows.flatMap(row => resolveReceivedCollectionMovements(row, population));
    const pageMovements = projections.slice(skip, skip + pageSize);
    finishPopulation();
    const pageItems = await measureAccountingReadPhase('rowHydration', async () => {
      const pageIds = [...new Set(pageMovements.map(row => row.recordId))];
      const pageRows = pageIds.length ? await prisma.accountingPaymentStatus.findMany({
        where: { AND: [where, { id: { in: pageIds } }] },
      }) : [];
      countAccountingReadRows('receiptPageRows', pageRows.length);
      const contextualRows = await attachListContext(await scope.contextualize('PAYMENT', pageRows), prisma);
      const rowsById = new Map(contextualRows.map(row => [row.id, row]));
      return pageMovements.map(movement => ({
        ...rowsById.get(movement.recordId)!,
        projectionId: movement.projectionId,
        collectionEffectAmount: String(movement.amount),
        collectionEffectKind: movement.kind,
        collectionEffectiveAt: movement.effectiveAt,
        collectionEffectConfidence: movement.confidence,
      }));
    });
    return {
      items: pageItems,
      page,
      pageSize,
      total: projections.length,
      ...(query.recordId ? {
        focus: {
          ...resolveCollectionFocus(query.recordId, projections.map(row => row.recordId), focusItems[0] || null),
          inPage: pageItems.some((row) => row.id === String(query.recordId)),
        },
      } : {}),
    };
  }
  const [rows, total] = await Promise.all([
    prisma.accountingPaymentStatus.findMany({
      where,
      orderBy: [{ checkDueDate: 'asc' }, { createdAt: 'desc' }],
      skip,
      take: pageSize
    }),
    prisma.accountingPaymentStatus.count({ where })
  ]);
  const items = await attachListContext(await scope.contextualize('PAYMENT', rows));
  const focusMatchesPopulation = focused
    ? await prisma.accountingPaymentStatus.count({ where: { AND: [where, { id: focused.id }] } }) > 0
    : false;
  return {
    items,
    page,
    pageSize,
    total,
    ...(query.recordId ? {
      focus: {
        ...resolveCollectionFocus(query.recordId, focusMatchesPopulation ? [String(query.recordId)] : [], focusItems[0] || null),
        inPage: rows.some((row) => row.id === String(query.recordId)),
      },
    } : {}),
  };
}, { purpose: 'REGISTER' });

export const listTaxRecords = async (query: any = {}, actor?: AccountingReadActor) => withAccountingReadScope(prisma, actor, async scope => {
  const prisma = scope.database;
  const population = resolveTaxRecordPopulation({ view: query.view, status: query.status || query.submissionStatus });
  const where = scope.tax(taxRecordPopulationWhere(population) as Prisma.AccountingTaxRecordWhereInput);
  if (query.readinessStatus && query.readinessStatus !== 'ALL') where.readinessStatus = query.readinessStatus;
  if (query.contractId) where.contractId = query.contractId;
  Object.assign(where, dateRangeFilter(query, 'updatedAt'));
  const { page, pageSize, skip } = getPagination(query);
  const hasSearchMatches = await applyContractSearch(where, query, scope, 'TAX');
  if (!hasSearchMatches) return { items: [], page, pageSize, total: 0 };
  const [rows, total] = await Promise.all([
    prisma.accountingTaxRecord.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: pageSize
    }),
    prisma.accountingTaxRecord.count({ where })
  ]);
  return { items: await attachListContext(await scope.contextualize('TAX', rows)), page, pageSize, total };
}, { purpose: 'REGISTER' });

export const listCorrectionRequests = async (query: any = {}, actor?: AccountingReadActor) => withAccountingReadScope(prisma, actor, async scope => {
  const prisma = scope.database;
  const population = resolveCorrectionRequestPopulation(query);
  const where = scope.correction(correctionRequestPopulationWhere(population) as Prisma.AccountingCorrectionRequestWhereInput);
  if (query.priority && query.priority !== 'ALL') where.priority = query.priority;
  if (query.contractId) where.contractId = query.contractId;
  Object.assign(where, dateRangeFilter(query, 'createdAt'));
  const { page, pageSize, skip } = getPagination(query);
  const hasSearchMatches = await applyContractSearch(where, query, scope, 'CORRECTION');
  if (!hasSearchMatches) return { items: [], page, pageSize, total: 0 };
  const [rows, total] = await Promise.all([
    prisma.accountingCorrectionRequest.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: pageSize
    }),
    prisma.accountingCorrectionRequest.count({ where })
  ]);
  const enrichedRows = await attachListContext(rows);
  const relatedDuties = rows.length ? await prisma.crossWorkspaceDuty.findMany({
    where: {
      sourceType: 'SALES_CONTRACT_CORRECTION',
      sourceId: { in: rows.map((row) => row.id) },
      destinationWorkspaceCode: 'ACCOUNTING',
      status: 'OPEN',
    },
    select: { id: true, sourceId: true, sourceVersion: true, createdAt: true },
    orderBy: [{ sourceVersion: 'desc' }, { createdAt: 'desc' }],
  }) : [];
  const accountingDutyByRequest = new Map<string, string>();
  for (const duty of relatedDuties) {
    if (!accountingDutyByRequest.has(duty.sourceId)) accountingDutyByRequest.set(duty.sourceId, duty.id);
  }
  const rowsWithDuty = enrichedRows.map((row) => ({
    ...row,
    accountingDutyId: accountingDutyByRequest.get(row.id) ?? null,
  }));
  const contractIds = [...new Set(rows.map((row) => row.contractId).filter(Boolean))] as string[];
  if (!contractIds.length) return { items: rowsWithDuty, page, pageSize, total };

  const approvedRecords = await prisma.accountingFinancialRecord.findMany({
    where: {
      contractId: { in: contractIds },
      financiallyApprovedAt: { not: null }
    },
    select: { contractId: true }
  });
  const lockedContractIds = new Set(approvedRecords.map((record) => record.contractId).filter(Boolean));

  return {
    items: rowsWithDuty.map((row) => ({
    ...row,
    accountingEditLocked: row.contractId ? lockedContractIds.has(row.contractId) : false
    })),
    page,
    pageSize,
    total
  };
}, { purpose: 'CORRECTIONS' });

export const listAuditLogs = async (query: any = {}, actor?: AccountingReadActor) => withAccountingReadScope(prisma, actor, async scope => {
  const prisma = scope.database;
  const where = scope.audit(authorizedAuditPopulationWhere() as Prisma.AccountingAuditLogWhereInput);
  if (query.contractId) where.contractId = query.contractId;
  if (query.recordId) where.recordId = query.recordId;
  if (query.action && query.action !== 'ALL') where.action = query.action;
  if (query.actorId) where.actorId = query.actorId;
  Object.assign(where, dateRangeFilter(query, 'createdAt'));
  const { page, pageSize, skip } = getPagination(query);
  const hasSearchMatches = await applyContractSearch(where, query, scope, 'AUDIT');
  if (!hasSearchMatches) return { items: [], page, pageSize, total: 0 };
  const [rows, total] = await Promise.all([
    prisma.accountingAuditLog.findMany({
      where,
      select: accountingAuditRegisterSelect,
      orderBy: authorizedAuditPopulationOrderBy(),
      skip,
      take: pageSize
    }),
    prisma.accountingAuditLog.count({ where })
  ]);
  return { items: await attachListContext(await scope.contextualize('AUDIT', rows)), page, pageSize, total };
}, query.recordId ? { auditRecordId: String(query.recordId) } : {});

export const getAccountantPerformanceReport = async (query: any = {}, actor?: AccountingReadActor) => withAccountingReadScope(prisma, actor, async scope => {
  const prisma = scope.database;
  const { page, pageSize, skip } = getPagination(query);
  const population = resolveAccountingActivityPopulation(query);
  const range = population.range;

  const [records, payments, corrections, auditRows] = await Promise.all([
    prisma.accountingFinancialRecord.findMany({
      where: scope.financial({ createdAt: range }),
      select: { contractId: true, createdBy: true, financiallyApprovedBy: true,
        financiallyApprovedAt: true, createdAt: true },
      orderBy: { createdAt: 'asc' }
    }),
    prisma.accountingPaymentStatus.findMany({
      where: scope.payment({ createdAt: range }),
      select: { contractId: true, createdBy: true, createdAt: true },
      orderBy: { createdAt: 'asc' }
    }),
    prisma.accountingCorrectionRequest.findMany({
      where: scope.correction({ createdAt: range }),
      select: { contractId: true, createdBy: true, createdAt: true, resolvedBy: true, resolvedAt: true },
      orderBy: { createdAt: 'asc' }
    }),
    prisma.accountingAuditLog.findMany({
      where: scope.audit({ createdAt: range }),
      select: { contractId: true, actorId: true },
      orderBy: { createdAt: 'desc' }
    })
  ]);

  const contractMap = await getContractContextMap([
    ...records.map((row) => row.contractId).filter(Boolean) as string[],
    ...payments.map((row) => row.contractId).filter(Boolean) as string[],
    ...corrections.map((row) => row.contractId).filter(Boolean) as string[],
    ...auditRows.map((row) => row.contractId).filter(Boolean) as string[]
  ]);
  const actorMap = await getActorMap([
    ...records.map((row) => row.createdBy),
    ...records.map((row) => row.financiallyApprovedBy).filter(Boolean) as string[],
    ...payments.map((row) => row.createdBy),
    ...corrections.map((row) => row.createdBy),
    ...corrections.map((row) => row.resolvedBy).filter(Boolean) as string[],
    ...auditRows.map((row) => row.actorId)
  ]);

  type Bucket = {
    accountant: { id: string; displayName: string; username: string };
    firstRecordDelays: number[];
    approvalDelays: number[];
    receiptDelays: number[];
    correctionClosureDelays: number[];
    financialRecordsCreated: number;
    invoicesApproved: number;
    receiptsRegistered: number;
    correctionsOpened: number;
    correctionsResolved: number;
    actionsLogged: number;
  };

  const buckets = new Map<string, Bucket>();
  const activeAccountantIds = new Set(resolveActiveAccountantIds(auditRows));
  const getBucket = (userId: string) => {
    const actor = actorMap.get(userId) || { id: userId, displayName: 'کاربر حسابداری', username: userId };
    if (!buckets.has(userId)) {
      buckets.set(userId, {
        accountant: actor,
        firstRecordDelays: [],
        approvalDelays: [],
        receiptDelays: [],
        correctionClosureDelays: [],
        financialRecordsCreated: 0,
        invoicesApproved: 0,
        receiptsRegistered: 0,
        correctionsOpened: 0,
        correctionsResolved: 0,
        actionsLogged: 0
      });
    }
    return buckets.get(userId)!;
  };

  const firstRecordByContract = new Map<string, typeof records[number]>();
  records.forEach((record) => {
    if (!record.contractId) return;
    const current = firstRecordByContract.get(record.contractId);
    if (!current || record.createdAt < current.createdAt) firstRecordByContract.set(record.contractId, record);
  });

  records.forEach((record) => {
    const bucket = getBucket(record.createdBy);
    bucket.financialRecordsCreated += 1;
    if (record.financiallyApprovedAt) {
      const approvalBucket = getBucket(record.financiallyApprovedBy || record.createdBy);
      approvalBucket.invoicesApproved += 1;
      approvalBucket.approvalDelays.push(record.financiallyApprovedAt.getTime() - record.createdAt.getTime());
    }
  });

  firstRecordByContract.forEach((record) => {
    const contract = record.contractId ? contractMap.get(record.contractId) : null;
    if (!contract?.createdAt) return;
    getBucket(record.createdBy).firstRecordDelays.push(record.createdAt.getTime() - new Date(contract.createdAt).getTime());
  });

  payments.forEach((payment) => {
    const bucket = getBucket(payment.createdBy);
    bucket.receiptsRegistered += 1;
    const contract = payment.contractId ? contractMap.get(payment.contractId) : null;
    if (contract?.createdAt) bucket.receiptDelays.push(payment.createdAt.getTime() - new Date(contract.createdAt).getTime());
  });

  corrections.forEach((correction) => {
    getBucket(correction.createdBy).correctionsOpened += 1;
    if (correction.resolvedBy && correction.resolvedAt) {
      const bucket = getBucket(correction.resolvedBy);
      bucket.correctionsResolved += 1;
      bucket.correctionClosureDelays.push(correction.resolvedAt.getTime() - correction.createdAt.getTime());
    }
  });

  auditRows.forEach((row) => {
    getBucket(row.actorId).actionsLogged += 1;
  });

  const averageHours = (durations: number[]) => {
    if (!durations.length) return null;
    const averageMs = durations.reduce((sum, value) => sum + Math.max(value, 0), 0) / durations.length;
    return Math.round((averageMs / (1000 * 60 * 60)) * 10) / 10;
  };

  const rows = [...buckets.values()]
    .map((bucket) => ({
      accountant: bucket.accountant,
      financialRecordsCreated: bucket.financialRecordsCreated,
      invoicesApproved: bucket.invoicesApproved,
      receiptsRegistered: bucket.receiptsRegistered,
      correctionsOpened: bucket.correctionsOpened,
      correctionsResolved: bucket.correctionsResolved,
      actionsLogged: bucket.actionsLogged,
      averageHoursToFirstFinancialRecord: averageHours(bucket.firstRecordDelays),
      averageHoursToApproveInvoice: averageHours(bucket.approvalDelays),
      averageHoursToRegisterReceipt: averageHours(bucket.receiptDelays),
      averageHoursToResolveCorrection: averageHours(bucket.correctionClosureDelays)
    }))
    .filter((row) => activeAccountantIds.has(row.accountant.id))
    .filter((row) => !query.search || row.accountant.displayName.includes(String(query.search)) || row.accountant.username.includes(String(query.search)))
    .sort((left, right) => right.actionsLogged - left.actionsLogged);

  return {
    items: rows.slice(skip, skip + pageSize),
    page,
    pageSize,
    total: rows.length,
    range
  };
});

export const getAccountingSettings = async () => getDefaultSettings();

export const updateAccountingSettings = async (data: any, actor: Actor) => {
  const existing = await getDefaultSettings();
  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.accountingSetting.update({
      where: { id: existing.id },
      data: {
        companyEconomicCode: data.companyEconomicCode,
        companyNationalId: data.companyNationalId,
        branchCode: data.branchCode,
        fiscalMemoryId: data.fiscalMemoryId,
        defaultVatRate: data.defaultVatRate != null ? toDecimal(data.defaultVatRate, 10) : undefined,
        defaultCurrency: data.defaultCurrency,
        invoiceNumberPrefix: data.invoiceNumberPrefix,
        nextInvoiceSequence: data.nextInvoiceSequence != null ? Number(data.nextInvoiceSequence) : undefined,
        defaultInvoiceDueDays: data.defaultInvoiceDueDays != null ? Number(data.defaultInvoiceDueDays) : undefined,
        requiredTaxFields: data.requiredTaxFields,
        defaultAccounts: data.defaultAccounts,
        updatedBy: actor.userId
      }
    });

    await audit(tx, {
      action: 'UPDATE_ACCOUNTING_SETTINGS',
      actorId: actor.userId,
      entityType: 'AccountingSetting',
      entityId: result.id,
      beforeState: toJsonValue(existing),
      afterState: toJsonValue(result)
    });

    return result;
  });

  return updated;
};
