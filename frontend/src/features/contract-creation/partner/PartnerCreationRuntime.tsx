'use client';
import {useUnarchivedDraftGuard} from '@/lib/useUnarchivedDraftGuard';

import { readPartnerEditorHydration } from './partnerEditorHydration';
import { assertSuccessfulSalesResult } from '@/features/sales/salesOperationalError';

import { createPartnerVisibleRefresh } from './partnerVisibleRefresh';
import { partnerWizardPersistenceKey } from './partnerWizardPersistence';
import { PartnerConfirmationStep } from './PartnerConfirmationStep';
import { partnerInquiryReadRows } from './partnerInquiryReadResults';
import { readPartnerCasePricingRows } from './partnerCasePricingRead';
import { PartnerContractCancellation } from '@/features/partner-sales/cases/PartnerContractCancellation';

import { partnerRetailPresentation, presentPartnerRetailRows } from './partnerRetailPresentation';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  MoneySchema, CaseDraftIntentSchema, PartnerCaseRuntimeResultSchema, PartnerCaseViewSchema, PartnerCommandSchema, PartnerCreationContextSchema,
  PartnerApprovalMatchSetSchema, PartnerWholesaleQuoteSchema, PartnerWizardRecoverySnapshotSchema, PartnerWizardStepSchema, PartnerTechnicalSaveReceiptSchema,
  PartnerTechnicalCatalogPageSchema, CustomerPaymentPlanSchema, partnerInputHash as canonicalHash, partnerError, partnerTrackingCode, previewPartnerTechnicalDraft,
  type PartnerCaseView, type PartnerCommand, type PartnerCommandPort, type PartnerApprovalMatchSet, type PartnerWholesaleQuote,
  type PartnerCreationContext, type PartnerTechnicalSaveReceipt, type PartnerTechnicalSavedView, type PartnerWizardRecoverySnapshot,
  type PartnerTechnicalCatalogPage, type PartnerTechnicalDraft, type PartnerTechnicalOperation, type PartnerTechnicalProduct, type PartnerTechnicalServiceCatalogItem,
  type CustomerPaymentPlan,
} from '@sabalanerp/partner-sales-contracts';
import { ErpBadge, ErpButton, ErpCard, ErpCheckbox, ErpField, ErpGlassDropdowns, ErpIconButton, ErpInlineState, ErpInput, ErpLoading, ErpNeumorphicCard, ErpNeumorphicWorkflowLayout, ErpPageHeading, ErpPressable, ErpRialInput, ErpSheet, ErpSummaryGrid } from '@/components/erp';
import api from '@/lib/api';
import { createPartnerTechnicalHttpPorts } from './partnerTechnicalHttpPorts';
import { createPartnerInquiryHttpPorts } from '../../partner-sales/inquiries/partnerInquiryHttpPorts';
import { PartnerInquiryWorkspace } from '../../partner-sales/inquiries/PartnerInquiryWorkspace';
import type { PartnerConfiguredInquiryRows } from '../../partner-sales/inquiries/partnerInquirySubmission';
import { isUsableInquiryRow, type PartnerInquiryView, type PartnerInquiryRow } from '../../partner-sales/inquiries/inquiryPresentation';
import { partnerQuantityUnitCopy } from '../../partner-sales/presentation';
import { PartnerContractWizard, partnerWizardPresentationSteps, type PartnerWizardDraft,
  type PartnerWizardStep } from './PartnerContractWizard';
import { ContractWizardFrame } from '../components/shared/ContractWizardFrame';
import { ContractCreationDraftPrompt } from '../components/shared/ContractCreationDraftPrompt';
import { CustomerProjectFormFields, emptyCustomerProjectFormValue } from '../../crm/customer-workflow/CustomerProjectFormFields';
import { ContractCustomerStepView, ContractDateStepView, ContractDeliveryDetailsFields, ContractProjectStepView,
  type ContractCustomerOption, type ContractProjectOption } from '../components/shared/ContractWizardStepViews';
import { ContractPaymentEntriesSection } from '../components/shared/ContractPaymentEntriesSection';

import { PaymentEntryModal } from '../components/modals/PaymentEntryModal';
import type { PaymentEntry } from '../types/contract.types';
import PersianCalendarComponent from '@/components/PersianCalendar';
import { createPartnerCaseSubmission, type PartnerDraftCommand } from './partnerCaseSubmission';
import { selectPartnerReinquiryRows } from './partnerReinquiry';
import { resolveLatestPartnerInquiryRow } from '../../partner-sales/inquiries/partnerInquiryBulk';
import { enterPartnerWizard, partnerDeliveryPlanIssue, preservePartnerDeliveriesAcrossProductEdit, rebasePartnerWizardSnapshot,
  partnerCasePendingStorageKey, shouldPreferLocalPartnerWizard,
  isExplicitPartnerCreationEntry, partnerProductEditPath, shouldOfferPartnerDraftChoice,
  shouldStartFreshPartnerCreation, partnerCreationRouteIdentity, partnerCreationRequestedInquiry, partnerSaleReturnStep,
  partnerCaseResultStep, partnerNumberedRecoveryRevision, partnerWizardNeedsRetailQuote, partnerCaseHasIntegrityError, partnerCaseReviewMessage,
  latestMatchingPartnerInquiryRow, partnerFinalizedContractPath, partnerRequoteInquiryId } from './partnerWizardEntry';
import { partnerMoneyText, partnerRetailIntentRows, partnerRetailDraftRows, refreshPartnerInquiryRow,
  partnerRetailDiscountFromPercent, partnerPaymentAllocation, partnerRetailSummary, remainingPartnerAmount, stepPartnerDeliveryAmount, newPartnerPaymentInstallment } from './partnerRetail';
import { loadPartnerCreationCatalog } from './partnerCreationCatalogLoader';
import { createPartnerCreationReadScope } from './partnerCreationReadScope';
import { OperationMinimumContext } from '../components/product-modal-system/OperationMinimumContext';
import { partnerOperationMinimumState, partnerOperationMinimumFailure } from './partnerOperationMinimum';
import { PartnerTechnicalDraftEditor } from './PartnerTechnicalDraftEditor';
import { PartnerStandaloneServiceEditor, partnerServiceDraftReady } from './PartnerStandaloneServiceEditor';
import { finalizePartnerCase, sendPartnerConfirmation } from '../../partner-sales/cases/partnerCaseHttpPort';
import { PartnerQuickInquiryEditor, type PartnerInquiryDimensions } from './PartnerQuickInquiryEditor';
import { isPartnerContractConfigurationComplete, removePartnerTechnicalProduct } from './partnerTechnicalDraftAdapter';
import { normalizeNumericText, formatDisplayNumber } from '@/lib/numberFormat';
import { FaPlus, FaTrash } from 'react-icons/fa';
import { ContractDeliveryQuantityControl } from '../components/shared/ContractDeliveryQuantityControl';
import { parseCanonicalDecimal } from '@sabalanerp/contract-product-graph';
import { commitPartnerTechnicalDraft } from './partnerTechnicalCommit';
import { repairPartnerTechnicalOperationIds } from './partnerTechnicalOperationIds';
import { getPartnerBrowserSessionId } from './partnerBrowserSession';
import { canSubmitPartnerTechnicalAction, partnerTechnicalSaveIssue, showPartnerContractConfigurationWarning } from './partnerCreationFlow';
import { readPartnerCreationContext } from './partnerCreationContext';
import { partnerProductEditEntry, partnerSaleEntryIssue } from './partnerProductEditEntry';
import { paymentEntryFromPartnerInstallment, partnerInstallmentFromPaymentEntry } from './partnerPaymentEntryAdapter';
import { firstPartnerPaymentPlanError, validatePartnerPaymentInstallment, partnerPaymentNeedsNationalCode, isRetainedPartnerPayment, retainedPartnerWizardPayments } from './partnerPaymentValidation';
import { buildPartnerInquirySubjectOptions, type PartnerInquirySubjectOption } from './partnerInquirySubjectOptions';
import { validateOptionalIranianMobile } from '@/lib/phoneFormat';

type PartnerContext = Extract<PartnerCreationContext, { kind: 'PARTNER' }>;
type PartnerCustomer = PartnerContext['customers'][number];
type PartnerPaymentInstallment = CustomerPaymentPlan['installments'][number];
type PartnerPaymentModalErrors = Partial<Record<'method' | 'amount' | 'paymentDate' | 'checkNumber' | 'checkOwnerName' | 'handoverDate' | 'nationalCode', string>>;
const partnerSaleEntrySteps: PartnerWizardStep[] = ['date', 'customer', 'project', 'products'];
type Access = { schemaVersion: 1; recoveryId: string; browserSessionId: string;
  leaseToken: string; baseRevision: number };
type PersistedRuntime = { actorId: string; inquiryId: string; access: Access;
  saved: PartnerTechnicalSaveReceipt; configuredRows: PartnerConfiguredInquiryRows; customerId: string;
  knownInquiryRows?: PartnerInquiryRow[];
  contractDate?: string; projectId?: string };

async function requestPartnerRetailQuote(draft: PartnerWizardDraft, actorId: string): Promise<PartnerWholesaleQuote> {
  const intent = { ...draft.intent, rows: partnerRetailIntentRows(draft.rows),
    additionalMaterialApprovals: (draft.materialInquiryRows ?? []).flatMap(({ pricingSubjectId, inquiryRow }) =>
      inquiryRow.approvedRowBinding ? [{ pricingSubjectId, approvedRowBinding: inquiryRow.approvedRowBinding }] : []) };
  const payloadHash = await canonicalHash({ schemaVersion: 1, type: 'CASE_SUBMIT', intent });
  const command = PartnerCommandSchema.parse({ schemaVersion: 1, type: 'CASE_SUBMIT', intent,
    commandId: `partner-quote-${crypto.randomUUID()}`, correlationId: `partner-quote-${crypto.randomUUID()}`,
    idempotency: { actorId, operation: 'CASE_SUBMIT', targetId: draft.intent.recoveryId,
      key: `partner-quote-${crypto.randomUUID()}`, payloadHash } });
  const response = await api.post('/partner/cases/quote', command);
  const quote = PartnerWholesaleQuoteSchema.parse((response.data as { data?: unknown })?.data);
  if (quote.recoveryId !== draft.intent.recoveryId || quote.recoveryRevision !== draft.intent.recoveryRevision ||
      quote.graphHash !== draft.intent.graphHash || quote.rows.length !== draft.rows.length ||
      draft.rows.some(row => !quote.rows.some(item => item.productRowId === row.productRowId)) ||
      (quote.serviceRows?.length ?? 0) !== (draft.serviceRows?.length ?? 0) ||
      draft.serviceRows?.some(row => !quote.serviceRows?.some(item => item.serviceRowId === row.serviceRowId))) {
    throw new Error('Quote does not match the active technical draft');
  }
  return quote;
}

function applyPartnerRetailQuote(draft: PartnerWizardDraft, quote: PartnerWholesaleQuote): PartnerWizardDraft {
  const rows = draft.rows.map(row => {
    const priced = quote.rows.find(item => item.productRowId === row.productRowId)!;
    return { ...row, retailEffectiveUnitPrice: priced.retailEffectiveUnitPrice,
      retailLineTotal: priced.retailLineTotal, wholesaleLineTotal: priced.wholesaleLineTotal,
      wholesaleUnitPrice: priced.wholesaleUnitPrice };
  });
  const serviceRows = (draft.serviceRows ?? []).map(row => {
    const priced = quote.serviceRows?.find(item => item.serviceRowId === row.serviceRowId);
    if (!priced) throw new Error('Service quote does not match the active draft');
    return { ...row, ...priced };
  });
  const retailDiscount = draft.intent.retailDiscountPercent === undefined ? draft.intent.retailDiscount
    : partnerRetailDiscountFromPercent(rows, draft.intent.retailDiscountPercent,
      draft.intent.retailDiscount.currency, serviceRows) ?? draft.intent.retailDiscount;
  return { ...draft, rows, serviceRows, intent: { ...draft.intent, rows: partnerRetailDraftRows(rows, draft.intent.rows), retailDiscount,
    customerPaymentPlan: draft.intent.customerPaymentPlan } };
}

const ports = createPartnerTechnicalHttpPorts();
const inquiryPorts = createPartnerInquiryHttpPorts();
const runtimeKey = (actorId: string, inquiryId: string) => `partner-creation-runtime:${actorId}:${inquiryId}`;
const inquiryPendingKey = (actorId: string) => `partner-inquiry-pending:${actorId}`;
const entryDraftKey = (actorId: string, recoveryId: string) => `partner-creation-entry:${actorId}:${recoveryId}`;
type EntrySnapshot = { actorId: string; recoveryId: string; baseRevision: number; recoveryRevision: number;
  contractDate: string; customerId: string; projectId: string; step: PartnerWizardStep };
const wizardDraftKey = (actorId: string, recoveryId: string) => `partner-wizard-draft:${actorId}:${recoveryId}`;
const emptyTechnicalDraft = (inputRevision = 0): PartnerTechnicalDraft => ({
  schemaVersion: 1, inputRevision, rows: [], dependents: [], stairSystems: [], editingValues: [],
});
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const addDays = (value: string, days: number) => {
  const date = new Date(`${value}T12:00:00.000Z`); date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

function partnerCustomerOption(context: PartnerContext, customer: PartnerCustomer): ContractCustomerOption {
  return { id: customer.id, title: customer.displayName, phone: customer.phone,
    projectCount: context.projects.filter(project => project.customerId === customer.id).length };
}

function partnerCustomerOptions(context: PartnerContext, searchTerm: string): ContractCustomerOption[] {
  const query = searchTerm.trim().toLocaleLowerCase('fa-IR');
  return context.customers
    .filter(customer => !query || `${customer.displayName} ${customer.phone ?? ''}`.toLocaleLowerCase('fa-IR').includes(query))
    .map(customer => partnerCustomerOption(context, customer));
}

function selectedPartnerCustomer(context: PartnerContext, customerId: string): ContractCustomerOption | undefined {
  const customer = context.customers.find(item => item.id === customerId)
    ?? (context.retainedCustomer?.id === customerId ? context.retainedCustomer : undefined);
  return customer ? partnerCustomerOption(context, customer) : undefined;
}

function partnerProjectSelection(context: PartnerContext, customerId: string): {
  customerName?: string;
  projects: ContractProjectOption[];
} {
  return {
    customerName: context.customers.find(customer => customer.id === customerId)?.displayName,
    projects: context.projects.filter(project => project.customerId === customerId)
      .map(project => ({ id: project.id, title: project.title, address: project.address,
        city: project.city, managerName: project.projectManagerName, managerPhone: project.projectManagerNumber })),
  };
}

async function readCatalogPages(kind: PartnerTechnicalCatalogPage['kind'], sourceType?: 'tool' | 'cutting' | 'finishing'): Promise<PartnerTechnicalCatalogPage[]> {
  const pages: PartnerTechnicalCatalogPage[] = [];
  let cursor: string | undefined;
  for (let pageNumber = 0; pageNumber < 100; pageNumber += 1) {
    const pagination = { schemaVersion: 1 as const, purpose: 'PARTNER_TECHNICAL_CATALOG' as const, limit: 100, ...(cursor ? { cursor } : {}) };
    const result = await ports.catalog.read(kind === 'SERVICE'
      ? { ...pagination, kind, sourceType: sourceType! } : { ...pagination, kind });
    if (!result.ok) throw result.error;
    if (result.value.kind !== kind) throw new Error('Catalog kind mismatch');
    pages.push(result.value);
    cursor = result.value.nextCursor;
    if (!cursor) return pages;
  }
  throw new Error('Catalog pagination limit exceeded');
}

const caseCommands: PartnerCommandPort = { async execute(input) {
  const command = PartnerCommandSchema.safeParse(input);
  if (!command.success || !['CASE_SUBMIT', 'CASE_DRAFT_REVISE'].includes(command.data.type)) {
    return { ok: false, error: partnerError('INVALID_PAYLOAD') };
  }
  try {
    const response = await api.post('/partner/cases/commands', command.data);
    const value = (response.data as { success?: unknown; data?: unknown })?.data;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, error: partnerError('INTEGRITY_CONFLICT') };
    const row = value as Record<string, unknown>;
    const view = PartnerCaseViewSchema.safeParse(row.case);
    if (!view.success || row.commandId !== command.data.commandId || typeof row.replayed !== 'boolean' || !Array.isArray(row.eventIds)) {
      return { ok: false, error: partnerError('INTEGRITY_CONFLICT') };
    }
    return { ok: true, value: { commandId: command.data.commandId, replayed: row.replayed,
      case: view.data, eventIds: row.eventIds.filter((id): id is string => typeof id === 'string') } };
  } catch (error) {
    const response = (error as { response?: { status?: number; data?: { code?: string } } })?.response;
    if (response?.data?.code) return { ok: false, error: partnerError(response.data.code as never) };
    throw error;
  }
} };

const wizardWriteKey = (actorId: string, draft: Pick<PartnerWizardDraft, 'step' | 'intent'>, reviewedId?: string) =>
    JSON.stringify([actorId, reviewedId ?? null, partnerWizardPersistenceKey(draft)]);

function readStored<T>(key: string): T | null {
  try { const value = window.localStorage.getItem(key); return value ? JSON.parse(value) as T : null; }
  catch { return null; }
}

function readSessionEntry(actorId: string, recoveryId: string): EntrySnapshot | null {
  try { const value = window.localStorage.getItem(entryDraftKey(actorId, recoveryId))
      ?? window.sessionStorage.getItem(entryDraftKey(actorId, recoveryId));
    return value ? JSON.parse(value) as EntrySnapshot : null; }
  catch { return null; }
}

export function PartnerCreationRuntime({ ordinary, mode = 'sale' }: { ordinary: React.ReactNode; mode?: 'sale' | 'inquiry' }) {
  const searchParams = useSearchParams();
  const routeIdentity = partnerCreationRouteIdentity(searchParams, mode);
  const session = useRef({ routeIdentity, key: 0 });
  const readScope = useRef(createPartnerCreationReadScope()).current;
  const preparedRoute = useRef<string | null>(null);
  if (session.current.routeIdentity !== routeIdentity) {
    session.current = { routeIdentity, key: preparedRoute.current === routeIdentity ? session.current.key : session.current.key + 1 };
    preparedRoute.current = null;
  }
  // Only an acknowledged save may retain a prepared wizard across its own
  // URL update. Explicit edits and navigation to other resources still remount.
  const retainPreparedCase = (caseId: string) => {
    preparedRoute.current = partnerCreationRouteIdentity(new URLSearchParams({ caseId }), mode);
  };
  const runtime = <PartnerCreationRuntimeSession key={session.current.key} ordinary={ordinary} mode={mode}
    retainPreparedCase={retainPreparedCase} readScope={readScope} />;
  return mode === 'sale' ? <ErpGlassDropdowns>{runtime}</ErpGlassDropdowns> : runtime;
}

function PartnerCreationRuntimeSession({ ordinary, mode, retainPreparedCase, readScope }: { ordinary: React.ReactNode; mode: 'sale' | 'inquiry';
  retainPreparedCase: (caseId: string) => void; readScope: ReturnType<typeof createPartnerCreationReadScope> }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const entrySearchParams = useRef(searchParams).current;
  const freshInquiryRef = useRef(shouldStartFreshPartnerCreation(searchParams));
  const [context, setContext] = useState<PartnerCreationContext | null>(null);

  const [cartTotalAttempt, setCartTotalAttempt] = useState(0);
  const [cartTotal, setCartTotal] = useState<{ key: string; total?: ReturnType<typeof MoneySchema.parse>; failed?: boolean } | null>(null);
  const [runtime, setRuntime] = useState<PersistedRuntime | null>(null);
  const runtimeRef = useRef<PersistedRuntime | null>(null);
  const correctionRequestId = useRef<string | undefined>(undefined);
  const finalizationFlight = useRef(false);
  runtimeRef.current = runtime;
  const [catalogState, setCatalogState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [catalogDependenciesState, setCatalogDependenciesState] = useState<'loading' | 'ready' | 'error'>('loading');
  const pricingRefreshFlight = useRef(false);
  const pricingRefreshControl = useRef<ReturnType<typeof createPartnerVisibleRefresh> | null>(null);
  const [pricingReadError, setPricingReadError] = useState<string | null>(null);
  const [pricingFreshAt, setPricingFreshAt] = useState<number | null>(null);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [catalogFreshAt, setCatalogFreshAt] = useState<number | null>(null);
  const catalogActorId = context?.kind === 'PARTNER' ? context.actorId : null;
  const catalogWritable = context?.kind === 'PARTNER' && context.writable;
  const [catalog, setCatalog] = useState<PartnerTechnicalProduct[]>([]);
  const [serviceCatalog, setServiceCatalog] = useState<PartnerTechnicalServiceCatalogItem[]>([]);
  const [operations, setOperations] = useState<PartnerTechnicalOperation[]>([]);
  const [retainedCatalog, setRetainedCatalog] = useState<{ products: PartnerTechnicalProduct[];
    operations: PartnerTechnicalOperation[]; sawKerfMeters: string } | null>(null);
  const [inquiryNote, setInquiryNote] = useState('');
  const [quickDimensions, setQuickDimensions] = useState<Record<string, PartnerInquiryDimensions>>({});
  const [technicalDraft, setTechnicalDraft] = useState<PartnerTechnicalDraft>(() => emptyTechnicalDraft());
  const [mandatoryDefaults, setMandatoryDefaults] = useState({ enabled: false, percentage: '20' });
  const [draftAccess, setDraftAccess] = useState<Access | null>(null);
  const [recoveryRevision, setRecoveryRevision] = useState(0);
  const [recoveryBlocked, setRecoveryBlocked] = useState(false);
  const [recoveryTakeoverAllowed, setRecoveryTakeoverAllowed] = useState(false);
  const recoveryRevisionRef = useRef(0);
  recoveryRevisionRef.current = recoveryRevision;
  const recoveryStarting = useRef(false);
  const startNewFlight = useRef(false);
  const checkpointFlight = useRef<Promise<boolean> | null>(null);
  const technicalCommitFlight = useRef(false);
  const checkpointedInputRevision = useRef(0);
  const inquiryHydrationFlight = useRef(false);
  const [customerId, setCustomerId] = useState('');
  const [customerSearchTerm, setCustomerSearchTerm] = useState('');
  const [contractDate, setContractDate] = useState(today);
  const [projectId, setProjectId] = useState('');
  const [saleStep, setSaleStep] = useState<PartnerWizardStep>('date');
  const [showProjectForm, setShowProjectForm] = useState(false);
  const [projectForm, setProjectForm] = useState(emptyCustomerProjectFormValue);
  const projectCommandRef = useRef<{ signature: string; commandId: string; correlationId: string } | null>(null);
  const projectFormErrors = {
    projectManagerNumber: validateOptionalIranianMobile(projectForm.projectManagerNumber) || undefined,
    marketerPhoneNumber: validateOptionalIranianMobile(projectForm.marketerPhoneNumber) || undefined,
  };
  const projectFormValid = Boolean(projectForm.projectName.trim() && projectForm.projectAddress.trim() &&
    !projectFormErrors.projectManagerNumber && !projectFormErrors.marketerPhoneNumber);
  const [customerNotice, setCustomerNotice] = useState<string | null>(null);
  const [wizard, setWizard] = useState<PartnerWizardDraft | null>(null);
  const [resumeTechnicalDraft, setResumeTechnicalDraft] = useState<PartnerTechnicalDraft | null>(null);
  const retainedPaymentPlan = useRef<CustomerPaymentPlan>();
  const [correctionReason, setCorrectionReason] = useState<string | null>(null);
  const [correctionDueAt, setCorrectionDueAt] = useState<string | null>(null);
  const [editingCase, setEditingCase] = useState<PartnerCaseView | null>(null);
  const hydratedCase = useRef<ReturnType<typeof PartnerCaseRuntimeResultSchema.parse>['cases'][number] | null>(null);
  const customerContractIds = useRef(new Map<string, string>());
  const readCaseResponse = useCallback(async (caseId: string, expected?: PartnerCaseView['owner']) => {
    if (!catalogActorId) throw partnerError('FORBIDDEN');
    const response = await readScope.read(catalogActorId, `case:${caseId}:${expected ? `${expected.revision}:${expected.integrityHash}` : 'current'}`,
      () => api.post('/partner/cases/query-v2', { caseId }));
    const parsed = PartnerCaseRuntimeResultSchema.parse(response.data?.data);
    const row = parsed.cases.find(candidate => candidate.view.owner.caseId === caseId);
    if (row) { hydratedCase.current = row; if (row.customerContractId) customerContractIds.current.set(caseId, row.customerContractId); }
    return response;
  }, [catalogActorId, readScope]);
  const readCommercialState = useCallback(async (view: PartnerCaseView) => {
    const retained = hydratedCase.current;
    if (retained?.view.owner.caseId === view.owner.caseId && retained.view.owner.revision === view.owner.revision &&
        retained.view.owner.integrityHash === view.owner.integrityHash) return retained.commercial;
    const response = await readCaseResponse(view.owner.caseId, view.owner);
    const parsed = PartnerCaseRuntimeResultSchema.parse(response.data?.data);
    return parsed.cases.find(candidate => candidate.view.owner.caseId === view.owner.caseId &&
      candidate.view.owner.revision === view.owner.revision && candidate.view.owner.integrityHash === view.owner.integrityHash)?.commercial;
  }, [readCaseResponse]);
  const [paymentModal, setPaymentModal] = useState<{
    installment: PartnerPaymentInstallment;
    isNew: boolean;
    isFirst: boolean;
  } | null>(null);
  const [paymentForm, setPaymentForm] = useState<Partial<PaymentEntry>>({});
  useUnarchivedDraftGuard('partner-payment-buffer',paymentModal!==null);
  const [paymentModalErrors, setPaymentModalErrors] = useState<PartnerPaymentModalErrors>({});
  const editingHydrationFlight = useRef(false);
  const runtimeWizardHydrationFlight = useRef(false);
  const wizardServerRevision = useRef(0);
  const acknowledgedWizardWrite = useRef<string | null>(null);
  const wizardSaveFlight = useRef<Promise<boolean> | null>(null);
  const wizardSavePending = useRef<PartnerWizardDraft | null>(null);
  const autoTitledDrafts = useRef(new Set<string>());
  const [pending, setPending] = useState(false);
  const [initialInquiryOpen, setInitialInquiryOpen] = useState(false);
  useUnarchivedDraftGuard('partner-initial-inquiry-buffer',initialInquiryOpen);
  const [initialInquiryMatches, setInitialInquiryMatches] = useState<PartnerApprovalMatchSet | null>(null);
  const [initialInquirySubjects, setInitialInquirySubjects] = useState<PartnerInquirySubjectOption[]>([]);
  const [initialInquirySelection, setInitialInquirySelection] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const contextActorId = context?.kind === 'PARTNER' ? context.actorId : null;
  const persistRuntime = useCallback((value: PersistedRuntime | null) => {
    setRuntime(value);
    if (!contextActorId) return;
    if (value) window.localStorage.setItem(runtimeKey(contextActorId, value.inquiryId), JSON.stringify(value));
    else if (runtimeRef.current) window.localStorage.removeItem(runtimeKey(contextActorId, runtimeRef.current.inquiryId));
  }, [contextActorId]);
  const technicalProducts = useMemo(() => [...catalog, ...(retainedCatalog?.products ?? []).filter(item =>
    !catalog.some(current => current.catalogItemId === item.catalogItemId &&
      current.catalogSnapshotVersion === item.catalogSnapshotVersion))], [catalog, retainedCatalog]);
  const technicalOperations = useMemo(() => [...operations, ...(retainedCatalog?.operations ?? []).filter(item =>
    !operations.some(current => current.catalogItemId === item.catalogItemId &&
      current.catalogSnapshotVersion === item.catalogSnapshotVersion))], [operations, retainedCatalog]);
  const technicalPreview = useMemo(() => previewPartnerTechnicalDraft(technicalDraft,
    { products: technicalProducts, operations: technicalOperations,
      sawKerfMeters: retainedCatalog?.sawKerfMeters ?? '0.003' }),
  [technicalProducts, technicalOperations, retainedCatalog, technicalDraft]);
  const technicalIssue = partnerTechnicalSaveIssue(technicalPreview);
  const technicalReady = (technicalDraft.rows.length > 0 || Boolean(technicalDraft.serviceRows?.length)) && technicalIssue === null && partnerServiceDraftReady(technicalDraft);
  const contractConfigurationReady = isPartnerContractConfigurationComplete(technicalDraft);
  const normalizedQuickDimensions = (productRowId: string) => Object.fromEntries(Object.entries(quickDimensions[productRowId] ?? {})
    .filter((entry): entry is [keyof PartnerInquiryDimensions, string] => Boolean(entry[1]?.trim()))
    .map(([key, value]) => [key, parseCanonicalDecimal(normalizeNumericText(value))])) as PartnerInquiryDimensions;
  const quickDimensionsValid = mode !== 'inquiry' || technicalDraft.rows.every(row => {
    try { normalizedQuickDimensions(row.productRowId); return true; } catch { return false; }
  });
  const retailPricesReady = mode === 'inquiry' || (technicalDraft.rows.every(row => Number(row.retailUnitPrice?.amount) > 0)
    && (technicalDraft.dependents ?? []).every(row => row.kind !== 'layer' || row.source?.kind !== 'new-material'
      || Number(row.source.retailUnitPrice?.amount) > 0) && partnerServiceDraftReady(technicalDraft));
  // A cached catalog may finish before the numbered Case is hydrated. Never
  // let that interval send an existing-contract edit through the new-sale path.
  const editingCaseReady = !searchParams.get('caseId') || editingCase?.owner.caseId === searchParams.get('caseId');
  const technicalActionReady = editingCaseReady && !recoveryBlocked && catalogState === 'ready' && catalogDependenciesState === 'ready' && retailPricesReady && canSubmitPartnerTechnicalAction({ mode, pending, technicalReady,
    contractConfigurationReady, quickDimensionsValid, hasDraftAccess: Boolean(draftAccess) });

  const reacquireDraftAccess = useCallback(async (access: Access): Promise<Access | null> => {
    const lease = await ports.lease.acquire({ schemaVersion: 1, recoveryId: access.recoveryId,
      browserSessionId: access.browserSessionId, baseRevision: access.baseRevision, takeover: false });
    if (!lease.ok) { setRecoveryBlocked(true); setRecoveryTakeoverAllowed(lease.error.code === 'EDIT_SESSION_OWNED_ELSEWHERE'); setError(lease.error.message); return null; }
    const refreshed = { ...access, leaseToken: lease.value.leaseToken, baseRevision: lease.value.baseRevision };
    setDraftAccess(current => current?.recoveryId === access.recoveryId &&
      (current.leaseToken !== refreshed.leaseToken || current.baseRevision !== refreshed.baseRevision) ? refreshed : current);
    setRecoveryBlocked(false);
    setRecoveryTakeoverAllowed(false);
    return refreshed;
  }, []);

  const reacquireRuntime = useCallback(async (value: PersistedRuntime): Promise<PersistedRuntime | null> => {
    const access = await reacquireDraftAccess(value.access);
    if (!access) return null;
    if (access.leaseToken === value.access.leaseToken && access.baseRevision === value.access.baseRevision) return value;
    const refreshed = { ...value, access };
    persistRuntime(refreshed);
    setDraftAccess(current => current?.recoveryId === refreshed.access.recoveryId ? refreshed.access : current);
    return refreshed;
  }, [persistRuntime, reacquireDraftAccess]);

  const wizardRecoveryId = wizard?.intent.recoveryId;
  const cartTotalRecoveryId = draftAccess?.recoveryId ?? runtime?.access.recoveryId;
  const cartTotalKey = JSON.stringify({ recoveryId: cartTotalRecoveryId, draft: technicalDraft, recoveryRevision, cartTotalAttempt });
  const cartTotalComplete = (technicalDraft.rows.length > 0 || Boolean(technicalDraft.serviceRows?.length)) && retailPricesReady && technicalDraft.rows.every(row =>
    row.retailUnitPrice && MoneySchema.safeParse(row.retailUnitPrice).success) && technicalPreview.ok &&
    technicalPreview.value.conflicts.length === 0 && technicalPreview.value.rows.every(row => row.calculation.ok && (!row.operations || row.operations.ok)) &&
    technicalPreview.value.dependents.every(row => row.calculation.ok &&
      (!('operations' in row) || !row.operations || row.operations.ok));
  useEffect(() => {
    if (!cartTotalRecoveryId || !cartTotalComplete || saleStep !== 'products' || wizard || pending || technicalCommitFlight.current) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (technicalCommitFlight.current) return;
      void (async () => {
        const draftHash = await canonicalHash(technicalDraft);
        const response = await api.post('/partner/cases/customer-total-preview', {
          recoveryId: cartTotalRecoveryId, draft: technicalDraft,
        });
        const data = response.data?.data;
        if (data?.inputRevision !== technicalDraft.inputRevision || data?.draftHash !== draftHash)
          throw new Error('Customer total belongs to another draft');
        const total = MoneySchema.parse(data.total);
        if (!cancelled) setCartTotal({ key: cartTotalKey, total });
      })().catch(() => { if (!cancelled) setCartTotal({ key: cartTotalKey, failed: true }); });
    }, 600);
    return () => { cancelled = true; window.clearTimeout(timer); };
  // Full draft identity includes dimensions, operations and customer rates; stale results are never displayed.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartTotalKey, cartTotalComplete, saleStep, Boolean(wizard), pending]);

  useEffect(() => {
    if (!wizardRecoveryId || !runtime) return;
    window.localStorage.setItem(wizardDraftKey(runtime.actorId, wizard.intent.recoveryId), JSON.stringify({
      savedAt: Date.now(), serverRevision: wizardServerRevision.current, draft: wizard,
      reviewedCorrectionRequestId: correctionRequestId.current,
    }));
  }, [runtime, wizard, wizardRecoveryId]);

  const persistWizardServer = useCallback(async (next: PartnerWizardDraft) => {
    const runtime = runtimeRef.current;
    if (finalizationFlight.current) return false;
    if (!runtime || next.intent.recoveryId !== runtime.saved.recoveryId) return false;
    wizardSavePending.current = next;
    if (!wizardSaveFlight.current) {
      wizardSaveFlight.current = Promise.resolve().then(async () => {
        try {
          while (wizardSavePending.current) {
            if (finalizationFlight.current) { wizardSavePending.current = null; break; }
            const current = wizardSavePending.current;
            wizardSavePending.current = null;
            const active = runtimeRef.current;
            if (!active || active.actorId !== runtime.actorId ||
                active.access.recoveryId !== current.intent.recoveryId) throw new Error('Recovery changed');
            const writeKey = wizardWriteKey(active.actorId, current, correctionRequestId.current);
            if (acknowledgedWizardWrite.current === writeKey) continue;
            const refreshed = await reacquireRuntime(active);
            if (!refreshed) throw new Error('Recovery lease unavailable');
            const response = await api.put(`/partner/cases/drafts/${encodeURIComponent(current.intent.recoveryId)}/wizard`, {
              schemaVersion: 1, expectedWizardRevision: wizardServerRevision.current,
              editLease: { recoveryId: refreshed.access.recoveryId,
                browserSessionId: refreshed.access.browserSessionId, leaseToken: refreshed.access.leaseToken,
                baseRevision: refreshed.access.baseRevision },
              step: current.step, intent: current.intent,
              reviewedCorrectionRequestId: correctionRequestId.current,
            });
            const parsed = PartnerWizardRecoverySnapshotSchema.safeParse((response.data as { data?: unknown })?.data);
            if (!parsed.success) throw new Error('Invalid wizard recovery');
            wizardServerRevision.current = parsed.data.wizardRevision;
            acknowledgedWizardWrite.current = wizardWriteKey(active.actorId, parsed.data, parsed.data.reviewedCorrectionRequestId);
            const key = wizardDraftKey(runtime.actorId, current.intent.recoveryId);
            const local = readStored<{ savedAt: number; serverRevision?: number; draft: PartnerWizardDraft }>(key);
            if (local?.draft.intent.recoveryId === current.intent.recoveryId) {
              window.localStorage.setItem(key, JSON.stringify(rebasePartnerWizardSnapshot(local, parsed.data.wizardRevision)));
            }
          }
          return true;
        } catch {
          wizardSavePending.current = null;
          setError('ذخیره خودکار پیش‌نویس قرارداد انجام نشد؛ اطلاعات این صفحه حفظ شده است.');
          return false;
        } finally { wizardSaveFlight.current = null; }
      });
    }
    return wizardSaveFlight.current;
  }, [reacquireRuntime]);

  const wizardPersistenceKey = partnerWizardPersistenceKey(wizard);
  const latestWizard = useRef(wizard);
  latestWizard.current = wizard;
  useEffect(() => {
    if (!wizardPersistenceKey || !runtime?.actorId) return;
    const timer = window.setTimeout(() => {
      if (latestWizard.current) void persistWizardServer(latestWizard.current);
    }, 700);
    return () => window.clearTimeout(timer);
  }, [persistWizardServer, runtime?.actorId, wizardPersistenceKey]);

  useEffect(() => {
    let active = true;
    const searchParams = entrySearchParams;
    const requestedCaseId = searchParams.get('caseId');
    void readPartnerCreationContext(() => api.get(requestedCaseId
      ? `/partner/cases/creation-context?caseId=${encodeURIComponent(requestedCaseId)}`
      : '/partner/cases/creation-context')).then(async response => {
      const parsed = PartnerCreationContextSchema.safeParse((response.data as { data?: unknown })?.data);
      if (!active) return;
      if (!parsed.success) throw new Error('Invalid Partner creation context');
      setError(null);
      if (parsed.data.kind === 'PARTNER') {
        const returnedStep = partnerSaleReturnStep(searchParams);
        if (returnedStep) setSaleStep(returnedStep);
        const startFresh = shouldStartFreshPartnerCreation(searchParams);
        const recoverableDraftCount = parsed.data.recoverableDrafts?.length ?? (parsed.data.recoverableDraft ? 1 : 0);
        const explicitEntry = isExplicitPartnerCreationEntry(searchParams);
        // A route asking for a new inquiry is not consent to discard an
        // unfinished draft. Only the explicit start-new action sets this ref.
        if (recoverableDraftCount === 0) freshInquiryRef.current = startFresh || explicitEntry;
        if (explicitEntry) {
          setRuntime(null); setWizard(null); setDraftAccess(null); setRecoveryRevision(0); setRecoveryBlocked(false);
          recoveryRevisionRef.current = 0; checkpointedInputRevision.current = 0; inquiryHydrationFlight.current = false;
          setTechnicalDraft(emptyTechnicalDraft()); setSaleStep('date'); setContractDate(today()); setEditingCase(null);
        }
        if (shouldOfferPartnerDraftChoice(recoverableDraftCount, searchParams, freshInquiryRef.current)) {
          const requestedCustomer = searchParams.get('customerId');
          const nextCustomerId = parsed.data.customers.some(customer => customer.id === requestedCustomer)
            ? requestedCustomer! : parsed.data.customers[0]?.id || '';
          const requestedProject = searchParams.get('projectId');
          setCustomerId(nextCustomerId);
          setProjectId(parsed.data.projects.some(project => project.id === requestedProject && project.customerId === nextCustomerId)
            ? requestedProject! : '');
          setContext(parsed.data);
          return;
        }
        const requestedInquiry = partnerCreationRequestedInquiry(searchParams, parsed.data.latestInquiryId);
        const configureForSale = mode === 'sale' && searchParams.get('configure') === '1';
        if (configureForSale) {
          setSaleStep('products');
          const recoveryId = searchParams.get('draftId');
          if (recoveryId) {
            let serverSnapshot: unknown;
            try {
              const response = await api.get(`/partner/cases/drafts/${encodeURIComponent(recoveryId)}/wizard`);
              serverSnapshot = (response.data as { data?: unknown })?.data;
            } catch {
              // The actor-scoped local wizard is retained before opening edits.
            }
            if (!active) return;
            const stored = readStored<{ draft?: PartnerWizardDraft }>(wizardDraftKey(parsed.data.actorId, recoveryId));
            const entry = partnerProductEditEntry(recoveryId, serverSnapshot, stored?.draft?.intent);
            setContractDate(entry.contractDate);
            setCustomerId(parsed.data.customers.some(customer => customer.id === entry.customerId) ? entry.customerId : '');
            setProjectId(parsed.data.projects.some(project => project.id === entry.projectId && project.customerId === entry.customerId)
              ? entry.projectId! : '');
          }
        }
        const actorId = parsed.data.actorId;
        const requestedDraft = searchParams.get('draftId');
        const localInquiries = requestedInquiry ? [requestedInquiry] : requestedDraft ? parsed.data.inquiryIds : [];
        const saved = startFresh || explicitEntry || configureForSale ? null : localInquiries
          .map(inquiryId => {
            const value = readStored<PersistedRuntime>(runtimeKey(actorId, inquiryId));
            return value?.inquiryId === inquiryId ? value : null;
          })
          .find(value => value?.actorId === actorId &&
            (!requestedDraft || value.access?.recoveryId === requestedDraft));
        const candidate = saved && (parsed.data.recoverableDrafts ??
          (parsed.data.recoverableDraft ? [parsed.data.recoverableDraft] : []))
          .find(item => item.recoveryId === saved.access?.recoveryId);
        let restored = false;
        // Browser contents are only a cache of a live, actor-owned recovery.
        // latestInquiryId alone is not evidence that the previous attempt survives.
        const receipt = PartnerTechnicalSaveReceiptSchema.safeParse(saved?.saved);
        if (saved && candidate && receipt.success && receipt.data.recoveryId === candidate.recoveryId) {
          const browserSessionId = getPartnerBrowserSessionId(window.sessionStorage, parsed.data.actorId);
          const lease = await ports.lease.acquire({ schemaVersion: 1, recoveryId: candidate.recoveryId,
            browserSessionId, baseRevision: candidate.baseRevision, takeover: false });
          if (!active) return;
          if (!lease.ok) {
            setRecoveryBlocked(true); setRecoveryTakeoverAllowed(lease.error.code === 'EDIT_SESSION_OWNED_ELSEWHERE'); setError(lease.error.message);
          } else {
            const access: Access = { schemaVersion: 1, recoveryId: candidate.recoveryId, browserSessionId,
              leaseToken: lease.value.leaseToken, baseRevision: lease.value.baseRevision };
            const recovered = await ports.recovery.read(access);
            const validated = recovered.ok && recovered.value.recoveryId === candidate.recoveryId &&
              recovered.value.recoveryRevision === receipt.data.recoveryRevision
              ? await ports.saved.readSaved({ ...access, recoveryRevision: receipt.data.recoveryRevision }) : null;
            if (!active) return;
            if (validated?.ok && validated.value.recoveryId === candidate.recoveryId &&
                validated.value.graphHash === receipt.data.graphHash &&
                validated.value.recoveryRevision === receipt.data.recoveryRevision) {
              setRuntime({ ...saved, access, saved: { ...validated.value, replayed: true } });
              setCustomerId(saved.customerId); setProjectId(saved.projectId ?? '');
              setDraftAccess(access); setRecoveryRevision(validated.value.recoveryRevision);
              if (recovered.ok && recovered.value.draft) {
                setTechnicalDraft(repairPartnerTechnicalOperationIds(recovered.value.draft));
                checkpointedInputRevision.current = recovered.value.draft.inputRevision;
              }
              if (recovered.ok) setRetainedCatalog(recovered.value.retainedCatalog ?? null);
              setSaleStep(returnedStep ?? 'products');
              if (saved.contractDate) setContractDate(saved.contractDate);
              restored = true;
            }
          }
        }
        if (!restored && !configureForSale) {
          const requestedCustomer = searchParams.get('customerId');
          const nextCustomerId = parsed.data.customers.some(customer => customer.id === requestedCustomer)
            ? requestedCustomer! : parsed.data.customers[0]?.id || '';
          const requestedProject = searchParams.get('projectId');
          setCustomerId(nextCustomerId);
          setProjectId(parsed.data.projects.some(project => project.id === requestedProject && project.customerId === nextCustomerId)
            ? requestedProject! : '');
        }
        if (searchParams.get('newCustomer') === '1') {
          const params = new URLSearchParams({ returnTo: 'contract', step: '2', partnerContract: '1' });
          const recoveryId = searchParams.get('draftId');
          if (recoveryId) params.set('draftId', recoveryId);
          router.replace(`/dashboard/crm/customers/create?${params.toString()}`);
        }
      }
      setContext(parsed.data);
    }).catch(error => {
      if (!active) return;
      if ([401, 403].includes(error?.response?.status) || error?.code === 'FORBIDDEN') readScope.clear();
      setError('تشخیص مسیر ایجاد قرارداد انجام نشد. دوباره تلاش کنید.');
    });
    return () => { active = false; };
  }, [entrySearchParams, mode, router, readScope]);

  const openSharedCustomerCreation = (selectedCustomerId?: string) => {
    const params = new URLSearchParams({ returnTo: 'contract', step: '2', partnerContract: '1' });
    const recoveryId = runtimeRef.current?.access.recoveryId ?? draftAccess?.recoveryId;
    if (recoveryId) params.set('draftId', recoveryId);
    if (selectedCustomerId) params.set('customerId', selectedCustomerId);
    router.push(`/dashboard/crm/customers/create?${params.toString()}`);
  };

  const createProject = async (partner: PartnerContext, selectedCustomerId = customerId) => {
    if (pending || !selectedCustomerId || !projectFormValid) return;
    setPending(true); setError(null);
    try {
      const optional = (value: string) => value.trim() || undefined;
      const intent = { schemaVersion: 1 as const, customerId: selectedCustomerId,
        reason: 'ثبت پروژه مشتری برای قرارداد فروش همکار', project: {
          projectName: projectForm.projectName.trim(), address: projectForm.projectAddress.trim(),
          ...(optional(projectForm.projectCity) ? { city: optional(projectForm.projectCity) } : {}),
          ...(optional(projectForm.projectType) ? { projectType: optional(projectForm.projectType) } : {}),
          ...(optional(projectForm.projectManagerName) ? { projectManagerName: optional(projectForm.projectManagerName) } : {}),
          ...(optional(projectForm.projectManagerNumber) ? { projectManagerNumber: optional(projectForm.projectManagerNumber) } : {}),
          ...(optional(projectForm.marketerFirstName) ? { marketerFirstName: optional(projectForm.marketerFirstName) } : {}),
          ...(optional(projectForm.marketerLastName) ? { marketerLastName: optional(projectForm.marketerLastName) } : {}),
          ...(optional(projectForm.marketerPhoneNumber) ? { marketerPhoneNumber: optional(projectForm.marketerPhoneNumber) } : {}),
        } };
      const payloadHash = await canonicalHash(intent);
      const signature = JSON.stringify(intent);
      if (!projectCommandRef.current || projectCommandRef.current.signature !== signature) {
        projectCommandRef.current = { signature, commandId: `partner-project-${crypto.randomUUID()}`,
          correlationId: `partner-project-correlation-${crypto.randomUUID()}` };
      }
      const { commandId, correlationId } = projectCommandRef.current;
      const response = await api.post(`/crm/partner/contract-customers/${encodeURIComponent(selectedCustomerId)}/projects`, {
        ...intent, commandId, correlationId,
        idempotencyKey: commandId, payloadHash,
      });
      const value = (response.data as { data?: unknown })?.data;
      const project = value && typeof value === 'object' && !Array.isArray(value)
        ? (value as { project?: { id?: unknown; title?: unknown; address?: unknown } }).project : undefined;
      if (typeof project?.id !== 'string' || typeof project.title !== 'string') throw new Error('Invalid project response');
      const created = { id: project.id, customerId: selectedCustomerId, title: project.title,
        ...(typeof project.address === 'string' ? { address: project.address } : {}), source: 'CUSTOMER_PROJECT' as const };
      setContext({ ...partner, projects: [created, ...partner.projects] });
      setProjectId(created.id); setProjectForm(emptyCustomerProjectFormValue); setShowProjectForm(false);
      projectCommandRef.current = null;
      const activeRuntime = runtimeRef.current;
      if (activeRuntime) persistRuntime({ ...activeRuntime, customerId: selectedCustomerId, projectId: created.id });
      setCustomerNotice(null);
      return created;
    } catch { setError('ثبت پروژه انجام نشد. اطلاعات را بررسی و دوباره تلاش کنید.'); }
    finally { setPending(false); }
  };

  // Actor-scoped display cache survives only internal creator-step remounts.
  const previousCatalogActor = useRef<string | null>(null);
  const catalogReader = useMemo(() => {
    if (!catalogActorId) return null;
    const shared = readScope.catalog(catalogActorId, readCatalogPages);
    const reader = async (...args: Parameters<typeof shared>) => {
      const pages = await shared(...args); setCatalogFreshAt(shared.receivedAt()); return pages;
    };
    return Object.assign(reader, { clear: () => { readScope.clear(); shared.clear(); } });
  }, [catalogActorId, readScope]);
  // Existing Case presentation uses the validated retained products. Enumerate
  // the selectable live catalog only when entering the product editor.
  const loadProductCatalog = !searchParams.get('caseId') || searchParams.get('configure') === '1' || catalog.length > 0;
  useEffect(() => {
    if (!catalogActorId || !catalogWritable || !catalogReader) { if (context?.kind) readScope.clear(); setCatalog([]); setOperations([]); setServiceCatalog([]); setCatalogFreshAt(null); return; }
    if (previousCatalogActor.current !== catalogActorId) {
      previousCatalogActor.current = catalogActorId; setCatalog([]); setOperations([]); setServiceCatalog([]); setCatalogFreshAt(null);
    }
    if (catalogAttempt > 0) catalogReader.clear();
    let active = true;
    setCatalogState(loadProductCatalog ? 'loading' : 'ready');
    setCatalogDependenciesState('loading');
    let productsPublished = !loadProductCatalog;
    // Publish each useful resource as it arrives. Keep profile-locking requests
    // sequential, and do not allow a technical save before dependencies arrive.
    void loadPartnerCreationCatalog(catalogReader, products => {
      productsPublished = true;
      if (!active) return;
      setCatalog(products); setCatalogState('ready');
    }, (operations, services) => {
      if (!active) return;
      setOperations(operations); setServiceCatalog(services);
      setCatalogDependenciesState('ready');
    }, () => active, { products: loadProductCatalog }).catch(failure => {
      if (!active) return;
      if (failure?.code === 'FORBIDDEN') { catalogReader?.clear(); setCatalog([]); setOperations([]); setServiceCatalog([]);
        setRetainedCatalog(null); setWizard(null); setRuntime(null); setContext(null); setCatalogFreshAt(null); }

      if (!productsPublished) setCatalogState('error');
      setCatalogDependenciesState('error');
    });
    return () => { active = false; };
  }, [catalogActorId, catalogWritable, catalogAttempt, catalogReader, readScope, context?.kind, loadProductCatalog]);

  const openDraftRecovery = useCallback(async (partner: PartnerContext, takeover: boolean, fresh = false) => {
    if (recoveryStarting.current || (runtime && !fresh)) return;
    recoveryStarting.current = true; setError(null);
    try {
      const requestedCaseId = searchParams.get('caseId');
      const requestedDraft = searchParams.get('draftId');
      const requestedBase = Number(searchParams.get('baseRevision'));
      const requestedCandidate = requestedDraft ? partner.recoverableDrafts?.find(item => item.recoveryId === requestedDraft)
        ?? { recoveryId: requestedDraft, baseRevision: Number.isSafeInteger(requestedBase) && requestedBase >= 0 ? requestedBase : 0,
          updatedAt: new Date().toISOString() } : undefined;
      const candidate = fresh ? undefined : draftAccess ? { recoveryId: draftAccess.recoveryId,
        baseRevision: draftAccess.baseRevision } : requestedCaseId
        ? partner.recoverableDrafts?.find(item => item.caseId === requestedCaseId)
          ?? (partner.recoverableDraft?.caseId === requestedCaseId ? partner.recoverableDraft : undefined)
        : requestedCandidate ?? partner.recoverableDraft;
      if (requestedCaseId && !candidate) {
        setError('پیش‌نویس این پرونده پیدا نشد؛ شماره پرونده را به پشتیبانی اعلام کنید.');
        return;
      }
      const recoveryId = candidate?.recoveryId ?? `partner-recovery-${crypto.randomUUID()}`;
      const browserSessionId = getPartnerBrowserSessionId(window.sessionStorage, partner.actorId);
      const baseRevision = candidate?.baseRevision ?? 0;
      const lease = await ports.lease.acquire({ schemaVersion: 1, recoveryId, browserSessionId, baseRevision, takeover });
      if (!lease.ok) { setRecoveryBlocked(Boolean(candidate)); setRecoveryTakeoverAllowed(lease.error.code === 'EDIT_SESSION_OWNED_ELSEWHERE'); setError(lease.error.message); return; }
      setRecoveryTakeoverAllowed(false);
      const access: Access = { schemaVersion: 1, recoveryId, browserSessionId,
        leaseToken: lease.value.leaseToken, baseRevision: lease.value.baseRevision };
      const recovered = await ports.recovery.read(access);
      if (!recovered.ok) { setRecoveryBlocked(true); setError(recovered.error.message); return; }
      if (recovered.value.recoveryId !== recoveryId) throw new Error('Recovery identity mismatch');
      if (!fresh && !requestedCaseId) {
        const entry = readSessionEntry(partner.actorId, recoveryId);
        if (entry && entry.actorId === partner.actorId && entry.recoveryId === recoveryId &&
            entry.baseRevision === access.baseRevision && entry.recoveryRevision <= recovered.value.recoveryRevision &&
            partnerSaleEntrySteps.includes(entry.step) && !searchParams.get('configure')) {
          setContractDate(entry.contractDate);
          const nextCustomer = searchParams.get('customerId') ?? entry.customerId;
          setCustomerId(partner.customers.some(customer => customer.id === nextCustomer) ? nextCustomer : '');
          setProjectId(partner.projects.some(project => project.id === entry.projectId && project.customerId === nextCustomer)
            ? entry.projectId : '');
          setSaleStep(partnerSaleReturnStep(searchParams) ?? entry.step);
        }
      }
      if (recovered.value.mandatoryDefaults) setMandatoryDefaults(recovered.value.mandatoryDefaults);
      setRetainedCatalog(recovered.value.retainedCatalog ?? null);
      setDraftAccess(access); setRecoveryRevision(recovered.value.recoveryRevision);
      checkpointedInputRevision.current = recovered.value.draft?.inputRevision ?? 0;
      if (fresh) setTechnicalDraft(emptyTechnicalDraft());
      else if (recovered.value.draft) setTechnicalDraft(repairPartnerTechnicalOperationIds(recovered.value.draft));
      setRecoveryBlocked(false);
      if (shouldStartFreshPartnerCreation(searchParams) && !searchParams.get('newCustomer')) {
        window.localStorage.setItem(entryDraftKey(partner.actorId, recoveryId), JSON.stringify({
          actorId: partner.actorId, recoveryId, baseRevision: access.baseRevision,
          recoveryRevision: recovered.value.recoveryRevision, contractDate, customerId, projectId, step: saleStep,
        } satisfies EntrySnapshot));
        router.replace(`${mode === 'inquiry' ? '/dashboard/sales/partner-inquiries' : '/dashboard/sales/contracts/create'}?draftId=${encodeURIComponent(recoveryId)}`);
      }
      return access;
    } catch { setError('بازیابی پیش‌نویس فنی انجام نشد.'); }
    finally { recoveryStarting.current = false; }
  }, [contractDate, customerId, draftAccess, mode, projectId, router, runtime, saleStep, searchParams]);

  useEffect(() => {
    if (context?.kind !== 'PARTNER' || !draftAccess || runtime || recoveryBlocked || startNewFlight.current) return;
    window.localStorage.setItem(entryDraftKey(context.actorId, draftAccess.recoveryId), JSON.stringify({
      actorId: context.actorId, recoveryId: draftAccess.recoveryId, baseRevision: draftAccess.baseRevision,
      recoveryRevision, contractDate, customerId, projectId, step: saleStep,
    } satisfies EntrySnapshot));
  }, [context, draftAccess, runtime, recoveryBlocked, recoveryRevision, contractDate, customerId, projectId, saleStep]);

  const checkpointTechnicalDraft = useCallback((draft: PartnerTechnicalDraft, access: Access): Promise<boolean> => {
    if (checkpointFlight.current) return checkpointFlight.current;
    const expectedRecoveryRevision = recoveryRevisionRef.current;
    checkpointFlight.current = (async () => {
      try {
        // Configuring a modal can outlast the short writer lease. Reacquire for
        // this same browser before saving; never silently take another writer.
        const refreshed = await reacquireDraftAccess(access);
        if (!refreshed) return false;
        const result = await ports.recovery.checkpoint({ ...refreshed, expectedRecoveryRevision,
          idempotencyKey: `partner-checkpoint-${crypto.randomUUID()}`, draft });
        if (!result.ok) { setRecoveryBlocked(true); setRecoveryTakeoverAllowed(false); setError(result.error.message); return false; }
        checkpointedInputRevision.current = result.value.inputRevision;
        recoveryRevisionRef.current = result.value.recoveryRevision;
        setRecoveryRevision(result.value.recoveryRevision);
        return true;
      } catch {
        setError('ذخیره خودکار پیش‌نویس نامطمئن است؛ پیش از ادامه دوباره تلاش کنید.');
        return false;
      } finally { checkpointFlight.current = null; }
    })();
    return checkpointFlight.current;
  }, [reacquireDraftAccess]);

  const discardDraftRecovery = useCallback(async (partner: PartnerContext) => {
    if (searchParams.get('caseId')) {
      setError('پیش‌نویس متصل به پرونده را نمی‌توان به‌عنوان پیش‌نویس جدید کنار گذاشت.');
      return;
    }
    const requestedDraft = searchParams.get('draftId');
    const candidate = requestedDraft
      ? partner.recoverableDrafts?.find(item => item.recoveryId === requestedDraft)
      : partner.recoverableDraft;
    if (!candidate || recoveryStarting.current) return;
    recoveryStarting.current = true; setError(null);
    try {
      const browserSessionId = getPartnerBrowserSessionId(window.sessionStorage, partner.actorId);
      const lease = await ports.lease.acquire({ schemaVersion: 1, recoveryId: candidate.recoveryId,
        browserSessionId, baseRevision: candidate.baseRevision, takeover: true });
      if (!lease.ok) { setError(lease.error.message); return; }
      const access: Access = { schemaVersion: 1, recoveryId: candidate.recoveryId, browserSessionId,
        leaseToken: lease.value.leaseToken, baseRevision: lease.value.baseRevision };
      const recovered = await ports.recovery.read(access);
      if (!recovered.ok) { setError(recovered.error.message); return; }
      if (recovered.value.mandatoryDefaults) setMandatoryDefaults(recovered.value.mandatoryDefaults);
      setRetainedCatalog(recovered.value.retainedCatalog ?? null);
      const empty: PartnerTechnicalDraft = { schemaVersion: 1, inputRevision: Math.max(1,
        (recovered.value.draft?.inputRevision ?? 0) + 1), rows: [], dependents: [], stairSystems: [], editingValues: [] };
      const cleared = await ports.recovery.checkpoint({ ...access, expectedRecoveryRevision: recovered.value.recoveryRevision,
        idempotencyKey: `partner-discard-${crypto.randomUUID()}`, draft: empty });
      if (!cleared.ok) { setError(cleared.error.message); return; }
      checkpointedInputRevision.current = empty.inputRevision; setTechnicalDraft(empty); setDraftAccess(access);
      setRecoveryRevision(cleared.value.recoveryRevision); setRecoveryBlocked(false);
    } catch { setError('کنار گذاشتن پیش‌نویس انجام نشد.'); }
    finally { recoveryStarting.current = false; }
  }, [searchParams]);

  useEffect(() => {
    if (context?.kind !== 'PARTNER' || !context.writable || runtime || draftAccess || recoveryBlocked || startNewFlight.current) return;
    const recoverableDraftCount = context.recoverableDrafts?.length ?? (context.recoverableDraft ? 1 : 0);
    if (shouldOfferPartnerDraftChoice(recoverableDraftCount, searchParams, freshInquiryRef.current)) return;
    void openDraftRecovery(context, false, freshInquiryRef.current);
  }, [context, draftAccess, openDraftRecovery, recoveryBlocked, runtime, searchParams]);

  useEffect(() => {
    if (!draftAccess || runtime || recoveryBlocked || technicalDraft.inputRevision === 0
        || technicalDraft.inputRevision <= checkpointedInputRevision.current) return;
    const timer = window.setTimeout(async () => {
      if (technicalCommitFlight.current) return;
      await checkpointTechnicalDraft(technicalDraft, draftAccess);
    }, 600);
    return () => window.clearTimeout(timer);
  }, [checkpointTechnicalDraft, draftAccess, recoveryBlocked, recoveryRevision, runtime, technicalDraft]);

  const beginNewInquiry = useCallback(async (partner: PartnerContext, discardRecoveryId?: string) => {
    if (startNewFlight.current || pending || recoveryStarting.current) return;
    startNewFlight.current = true;
    setPending(true); setError(null);
    try {
      if (discardRecoveryId) {
        await api.delete(`/partner/cases/drafts/${encodeURIComponent(discardRecoveryId)}`);
        window.localStorage.removeItem(entryDraftKey(partner.actorId, discardRecoveryId));
        setContext(current => current?.kind === 'PARTNER' && current.actorId === partner.actorId ? {
          ...current, recoverableDrafts: current.recoverableDrafts?.filter(item => item.recoveryId !== discardRecoveryId),
          recoverableDraft: current.recoverableDraft?.recoveryId === discardRecoveryId ? undefined : current.recoverableDraft,
        } : current);
      }
      freshInquiryRef.current = true;
      setRuntime(null); setWizard(null); setDraftAccess(null); setRecoveryRevision(0); setRecoveryBlocked(false);
      recoveryRevisionRef.current = 0; checkpointedInputRevision.current = 0; inquiryHydrationFlight.current = false;
      setTechnicalDraft(emptyTechnicalDraft()); setContractDate(today());
      setCustomerId(partner.customers[0]?.id ?? ''); setProjectId(''); setSaleStep('date');
      const access = await openDraftRecovery(partner, false, true);
      if (!access) return;
      window.localStorage.setItem(entryDraftKey(partner.actorId, access.recoveryId), JSON.stringify({
        actorId: partner.actorId, recoveryId: access.recoveryId, baseRevision: access.baseRevision,
        recoveryRevision: 0, contractDate: today(), customerId: partner.customers[0]?.id ?? '', projectId: '', step: 'date',
      } satisfies EntrySnapshot));
      router.replace(`${mode === 'inquiry' ? '/dashboard/sales/partner-inquiries' : '/dashboard/sales/contracts/create'}?draftId=${encodeURIComponent(access.recoveryId)}`);
    } catch { setError('کنار گذاشتن پیش‌نویس و شروع قرارداد جدید انجام نشد.'); }
    finally { startNewFlight.current = false; setPending(false); }
  }, [mode, openDraftRecovery, pending, router]);

  useEffect(() => {
    if (context?.kind !== 'PARTNER' || runtime || freshInquiryRef.current || !draftAccess || recoveryRevision < 1 ||
        searchParams.get('caseId') ||
        inquiryHydrationFlight.current || (mode === 'sale' && searchParams.get('configure') === '1')) return;
    const inquiryId = partnerCreationRequestedInquiry(searchParams, context.latestInquiryId);
    if (!inquiryId) return;
    inquiryHydrationFlight.current = true;
    void inquiryPorts.queries.query({ schemaVersion: 2, purpose: 'PARTNER_INQUIRY', inquiryId }).then(async result => {
      if (!result.ok || !result.value.rows.length || result.value.rows.some(row => row.configurationRef.recoveryId !== draftAccess.recoveryId
          || row.configurationRef.recoveryRevision !== recoveryRevision)) return;
      const saved = await ports.saved.readSaved({ ...draftAccess, recoveryRevision });
      if (!saved.ok) return;
      const configuredRows: PartnerConfiguredInquiryRows = result.value.rows.map(row => ({ rowId: row.rowId,
        configuration: row.configurationRef }));
      persistRuntime({ actorId: context.actorId, inquiryId, access: draftAccess, saved: { ...saved.value, replayed: true },
        configuredRows, customerId: customerId || context.customers[0]?.id || '',
        ...(mode === 'sale' ? { contractDate, projectId } : {}) });
    }).catch(() => setError('بازیابی استعلام ذخیره‌شده انجام نشد.')).finally(() => { inquiryHydrationFlight.current = false; });
  }, [context, contractDate, customerId, draftAccess, mode, persistRuntime, projectId, recoveryRevision, runtime, searchParams]);

  const readApprovalMatches = useCallback(async (saved: Pick<PartnerTechnicalSaveReceipt, 'recoveryId' | 'recoveryRevision'>, caseId?: string) => {
    const response = await api.post('/partner/cases/approval-matches', { schemaVersion: 1,
      recoveryId: saved.recoveryId, recoveryRevision: saved.recoveryRevision, ...(caseId ? { caseId } : {}) });
    const parsed = PartnerApprovalMatchSetSchema.safeParse((response.data as { data?: unknown })?.data);
    if (!parsed.success || parsed.data.recoveryId !== saved.recoveryId ||
        parsed.data.recoveryRevision !== saved.recoveryRevision) throw new Error('Invalid approval matches');
    return parsed.data;
  }, []);

  const readCasePricingEvidence = useCallback((saved: Pick<PartnerTechnicalSaveReceipt, 'recoveryId' | 'recoveryRevision'>,
    caseId: string) => readPartnerCasePricingRows({ saved,
    matches: () => readApprovalMatches(saved, caseId),
    publishedIds: async () => {
      // Case revisions also record payments/deliveries. They are not inquiry IDs.
      const response = await api.get(`/partner/cases/creation-context?caseId=${encodeURIComponent(caseId)}&purpose=CASE_PRICING`);
      const available = PartnerCreationContextSchema.safeParse((response.data as { data?: unknown })?.data);
      if (!available.success || available.data.kind !== 'PARTNER') throw partnerError('INTEGRITY_CONFLICT');
      return available.data.inquiryIds;
    },
    rows: async inquiryIds => partnerInquiryReadRows(await Promise.all(inquiryIds.map(inquiryId => inquiryPorts.queries.query({
      schemaVersion: 2, purpose: 'PARTNER_INQUIRY', inquiryId,
    })))),
  }), [readApprovalMatches]);

  const readCasePricingRows = useCallback(async (saved: PartnerTechnicalSaveReceipt, caseId: string) =>
    (await readCasePricingEvidence(saved, caseId)).rows, [readCasePricingEvidence]);

  const startInquiry = async (partner: PartnerContext, selectedProductRowIds?: ReadonlySet<string>, skipInquiry = false) => {
    if (mode === 'sale') {
      const issue = partnerSaleEntryIssue({ contractDate, customerId, projectId });
      if (issue) { setSaleStep(issue.step); setError(issue.message); return; }
    }
    if (!technicalActionReady || !draftAccess) {
      setError(technicalIssue ?? 'اطلاعات محصولات یا دسترسی پیش‌نویس آماده نیست؛ موارد مشخص‌شده را بررسی کنید.');
      return;
    }
    setPending(true); setError(null);
    technicalCommitFlight.current = true;
    try {
      const activeRuntime = runtimeRef.current;
      const refreshed = activeRuntime?.access.recoveryId === draftAccess.recoveryId
        ? await reacquireRuntime(activeRuntime) : null;
      if (activeRuntime && !refreshed) return;
      const activeAccess = refreshed?.access ?? await reacquireDraftAccess(draftAccess);
      if (!activeAccess) return;
      const saved = await commitPartnerTechnicalDraft({
        checkpointRequired: technicalDraft.inputRevision > checkpointedInputRevision.current,
        checkpoint: () => checkpointTechnicalDraft(technicalDraft, activeAccess),
        save: () => ports.saved.save({ ...activeAccess, expectedRecoveryRevision: recoveryRevisionRef.current,
          idempotencyKey: `partner-save-${crypto.randomUUID()}`, draft: technicalDraft }),
      });
      if (!saved) return;
      if (!saved.ok) {
        setError(saved.error.code === 'INVALID_PAYLOAD' && editingCase
          ? technicalIssue ?? partnerCaseReviewMessage(editingCase.caseNumber, editingCase.trackingNumber)
          : saved.error.message);
        return;
      }
      setRecoveryRevision(saved.value.recoveryRevision);
      const { replayed: _replayed, ...savedView } = saved.value;
      const subjects = saved.value.pricingSubjects ?? saved.value.rows.map(row => ({ configurationRef: row.configurationRef,
        role: 'PRIMARY' as const }));
      const matches = mode === 'sale' && !skipInquiry ? await readApprovalMatches(saved.value) : null;
      const missing = new Set(matches?.missingPricingSubjectIds ?? subjects.map(row => row.configurationRef.productRowId));
      const availableRows: PartnerConfiguredInquiryRows = subjects.filter(row => missing.has(row.configurationRef.productRowId)).map(row => ({
        rowId: `partner-inquiry-row-${crypto.randomUUID()}`, configuration: row.configurationRef,
        ...(mode === 'inquiry' ? { dimensions: normalizedQuickDimensions(row.configurationRef.productRowId) } : {}),
        ...(inquiryNote.trim() ? { sellerNote: inquiryNote.trim() } : {}) }));
      const configuredByProductRowId = new Map(availableRows.map(row => [row.configuration.productRowId, row]));
      for (const row of matches?.rows ?? []) configuredByProductRowId.set(row.configurationRef.productRowId,
        { rowId: row.rowId, configuration: row.configurationRef });
      const allConfiguredRows = subjects.map(subject => configuredByProductRowId.get(subject.configurationRef.productRowId)!)
        .filter(Boolean);
      if (skipInquiry && mode === 'sale') {
        const inquiryId = `${saved.value.recoveryId}-unpriced`;
        const value = { actorId: partner.actorId, inquiryId, access: activeAccess, saved: saved.value,
          configuredRows: allConfiguredRows, knownInquiryRows: [], customerId, contractDate, projectId };
        persistRuntime(value);
        setInitialInquiryOpen(false);
        freshInquiryRef.current = false;
        let prepared: PartnerWizardDraft | undefined;
        await enterWizard({ schemaVersion: 2, purpose: 'PARTNER_INQUIRY', inquiryId, rows: [] }, value,
          undefined, undefined, draft => { prepared = draft; }, false, undefined,
          { actorId: partner.actorId, caseId: editingCase?.owner.caseId, validated: savedView,
            deferPresentation: Boolean(editingCase) });
        if (editingCase && prepared && submission) {
          const quoted = applyPartnerRetailQuote(prepared, await requestPartnerRetailQuote(prepared, partner.actorId));
          const pricedSummary = partnerRetailSummary(quoted.rows, quoted.intent.retailDiscount, quoted.serviceRows);
          if (!pricedSummary.valid) { setError(pricedSummary.message); return; }
          const priceBindings = new Map(partnerRetailIntentRows(quoted.rows).map(row => [row.productRowId, row.approvedRowBinding]));
          for (const row of quoted.materialInquiryRows ?? []) priceBindings.set(row.pricingSubjectId, row.inquiryRow.approvedRowBinding);
          const pricingRows = availableRows.filter(row => !priceBindings.get(row.configuration.productRowId));
          const { pricingRequest: _previousPricingRequest, ...commercialIntent } = quoted.intent;
          const nextIntent = { ...commercialIntent, preparationCompleted: false,
            ...(pricingRows.length ? { pricingRequest: { inquiryId: `partner-case-pricing:${quoted.intent.recoveryId}:${crypto.randomUUID()}`, rows: pricingRows } } : {}) };
          await submission.submit(nextIntent, { requestPricing: true });
          const result = submission.getSnapshot();
          if (result.phase !== 'created' || !result.case) { setError(result.message ?? 'ذخیره و استعلام محصولات انجام نشد.'); return; }
          setEditingCase(result.case);
          const rows = await readCasePricingRows(saved.value, result.case.owner.caseId);
          let acknowledged: PartnerWizardDraft | undefined;
          await enterWizard({ schemaVersion: 2, purpose: 'PARTNER_INQUIRY', inquiryId, rows }, value,
            result.case.owner.caseId, undefined, current => {
              // Send the inquiry first, then repair the preserved commercial plans.
              // Never resize deliveries or installments without the seller's choice.
              acknowledged = { ...current, intent: { ...current.intent, deliveries: nextIntent.deliveries,
                customerPaymentPlan: nextIntent.customerPaymentPlan, preparationCompleted: false },
                step: current.rows.length || current.materialInquiryRows?.length ? 'pricing' : 'delivery' };
            }, false, undefined, { actorId: partner.actorId, caseId: result.case.owner.caseId,
              validated: savedView, inquiryRows: rows, deferPresentation: true });
          if (!acknowledged) return;
          // The acknowledged commercial version and its resume checkpoint must
          // agree before exposing a result that the seller can immediately reload.
          // A checkpoint failure keeps its operational error and the local draft;
          // the already-successful Case command is never sent again here.
          await persistWizardServer(acknowledged);
          setResumeTechnicalDraft(null);
          setWizard(acknowledged);
          retainPreparedCase(result.case.owner.caseId);
          router.replace(`/dashboard/sales/contracts/create?caseId=${encodeURIComponent(result.case.owner.caseId)}`);
        }
        return;
      }
      if (!availableRows.length && matches?.rows.length) {
        const inquiryId = matches.rows[0].approvedRowBinding!.inquiryId;
        persistRuntime({ actorId: partner.actorId, inquiryId, access: activeAccess, saved: saved.value,
          configuredRows: allConfiguredRows, knownInquiryRows: matches.rows,
          customerId, contractDate, projectId });
        setInitialInquiryOpen(false);
        freshInquiryRef.current = false;
        router.replace('/dashboard/sales/contracts/create');
        return;
      }
      const configuredRows = selectedProductRowIds
        ? availableRows.filter(row => selectedProductRowIds.has(row.configuration.productRowId)) : availableRows;
      if (!configuredRows.length) { setError('حداقل یک ردیف نیازمند استعلام را انتخاب کنید.'); return; }
      const inquiryId = `partner-inquiry-${crypto.randomUUID()}`;
      const intent = { schemaVersion: 1 as const, type: 'INQUIRY_SUBMIT' as const,
        partnerSellerId: partner.actorId, rows: configuredRows };
      const payloadHash = await canonicalHash(intent);
      const command = PartnerCommandSchema.parse({ ...intent, commandId: payloadHash, correlationId: payloadHash,
        idempotency: { actorId: partner.actorId, operation: 'INQUIRY_SUBMIT', targetId: inquiryId,
          key: payloadHash, payloadHash } });
      window.localStorage.setItem(inquiryPendingKey(partner.actorId), JSON.stringify(command));
      const submitted = await inquiryPorts.commands.execute(command);
      if (!submitted.ok) { window.localStorage.removeItem(inquiryPendingKey(partner.actorId)); setError(submitted.error.message); return; }
      const value = { actorId: partner.actorId, inquiryId, access: activeAccess, saved: saved.value,
        configuredRows: allConfiguredRows, knownInquiryRows: matches?.rows,
        customerId, ...(mode === 'sale' ? { contractDate, projectId } : {}) };
      window.localStorage.removeItem(inquiryPendingKey(partner.actorId)); persistRuntime(value);
      setInitialInquiryOpen(false);
      freshInquiryRef.current = false;
      router.replace(mode === 'inquiry'
        ? `/dashboard/sales/partner-inquiries?inquiryId=${encodeURIComponent(inquiryId)}`
        : '/dashboard/sales/contracts/create');
    } catch { setError('ذخیره مشخصات یا ارسال استعلام کامل نشد؛ ورودی‌ها حفظ شده‌اند.'); }
    finally { technicalCommitFlight.current = false; setPending(false); }
  };

  const submissionActorId = runtime?.actorId;
  const submissionRecoveryId = runtime?.access.recoveryId;
  const submission = useMemo(() => {
    if (!submissionActorId || !submissionRecoveryId) return null;
    return createPartnerCaseSubmission({ actorId: submissionActorId, commands: caseCommands, initialCase: editingCase ?? undefined, recovery: {
      pending: () => readStored<PartnerDraftCommand>(partnerCasePendingStorageKey(submissionActorId, submissionRecoveryId)),
      savePending: async command => {
        const active = runtimeRef.current;
        if (!active || active.actorId !== submissionActorId || active.access.recoveryId !== submissionRecoveryId) {
          throw new Error('Recovery changed');
        }
        if (command.type === 'CASE_SUBMIT') {
          const refreshed = await reacquireRuntime(active);
          if (!refreshed) throw new Error('Recovery lease unavailable');
          const current = await ports.saved.readSaved({ ...refreshed.access, recoveryRevision: refreshed.saved.recoveryRevision });
          if (!current.ok || current.value.graphHash !== refreshed.saved.graphHash) throw new Error('Recovery changed');
        }
        window.localStorage.setItem(partnerCasePendingStorageKey(submissionActorId, submissionRecoveryId), JSON.stringify(command));
      },
      clearPending: async () => { window.localStorage.removeItem(partnerCasePendingStorageKey(submissionActorId, submissionRecoveryId)); },
      // The numbered Case is now created at the pricing boundary. Keep the
      // recovery/runtime alive because delivery and payment still belong to
      // this same editable Case; only the command checkpoint is complete.
      finalizeCommitted: async () => {
        window.localStorage.removeItem(partnerCasePendingStorageKey(submissionActorId, submissionRecoveryId));
      },
      prepareEditLease: async () => {
        const active = runtimeRef.current;
        if (!active || active.actorId !== submissionActorId || active.access.recoveryId !== submissionRecoveryId) {
          throw new Error('Recovery changed');
        }
        const refreshed = await reacquireRuntime(active);
        if (!refreshed) throw new Error('Recovery lease unavailable');
        return { recoveryId: refreshed.access.recoveryId, browserSessionId: refreshed.access.browserSessionId,
          leaseToken: refreshed.access.leaseToken, baseRevision: refreshed.access.baseRevision };
      },
    } });
  }, [editingCase, reacquireRuntime, submissionActorId, submissionRecoveryId]);

  const enterWizard = async (inquiry: PartnerInquiryView, runtimeOverride?: PersistedRuntime,
    caseIdOverride?: string, caseNumberOverride?: string, onReady?: (draft: PartnerWizardDraft) => void, reviewedCorrection = false,
    retainedTechnicalDraft?: PartnerTechnicalDraft, prepared?: {
      actorId: string; caseId?: string; validated: PartnerTechnicalSavedView;
      inquiryRows?: readonly PartnerInquiryRow[]; checkpoint?: PartnerWizardRecoverySnapshot | null; deferPresentation?: boolean;
    }) => {
    const currentRuntime = runtimeOverride ?? runtime;
    if (!currentRuntime || !context || context.kind !== 'PARTNER') return;
    const caseId = caseIdOverride ?? editingCase?.owner.caseId;
    if (prepared && (prepared.actorId !== currentRuntime.actorId || prepared.caseId !== caseId ||
        prepared.validated.recoveryId !== currentRuntime.saved.recoveryId ||
        prepared.validated.recoveryRevision !== currentRuntime.saved.recoveryRevision ||
        prepared.validated.graphHash !== currentRuntime.saved.graphHash)) throw partnerError('INTEGRITY_CONFLICT');
    const publishWizard = (next: PartnerWizardDraft) => {
      const opened = next;
      if (prepared?.deferPresentation) { onReady?.(opened); return; }
      setResumeTechnicalDraft(retainedTechnicalDraft ?? null);
      setWizard(opened); onReady?.(opened);
    };
    setError(null);
    const refreshed = prepared ? currentRuntime : await reacquireRuntime(currentRuntime);
    if (!refreshed) return;
    const validated = prepared ? { ok: true as const, value: prepared.validated }
      : await ports.saved.readSaved({ ...refreshed.access, recoveryRevision: refreshed.saved.recoveryRevision });
    if (!validated.ok) { setError(validated.error.message); return; }
    let inquiryRows: readonly PartnerInquiryRow[] = inquiry.rows;
    try { inquiryRows = prepared?.inquiryRows ?? (caseId ? await readCasePricingRows(refreshed.saved, caseId) : inquiry.rows); }
    catch (caught) { setError(partnerCaseHasIntegrityError(caught)
      ? partnerCaseReviewMessage(caseNumberOverride ?? editingCase?.caseNumber ?? caseId ?? '')
      : 'نتیجه استعلام این پرونده دریافت نشد؛ صفحه را دوباره باز کنید.'); return; }
    // Restore the saved step of this same Case; pricing is only the fallback
    // when no wizard checkpoint exists. Product edits retain their explicit path.
    const openingNumberedResult = Boolean(caseId);
    const presentationDraft = retainedTechnicalDraft ?? technicalDraft;
    const selectedCustomerId = currentRuntime.customerId || customerId || context.customers[0]?.id || '';
    const customer = context.customers.find(item => item.id === selectedCustomerId)
      ?? (context.retainedCustomer?.id === selectedCustomerId ? context.retainedCustomer : undefined);
    const selectedProject = context.projects.find(item => item.id === currentRuntime.projectId && item.customerId === selectedCustomerId);
    const approved = inquiryRows.filter(row => row.state === 'APPROVED' && row.approvedPrice);
    const currency = presentationDraft.rows.find(row => row.retailUnitPrice)?.retailUnitPrice?.currency
      ?? approved[0]?.approvedPrice?.currency ?? 'IRT';
    if (!customer && !openingNumberedResult) { openSharedCustomerCreation(); return; }
    if (!selectedProject && !openingNumberedResult) { setSaleStep('project'); setError('برای ایجاد قرارداد، پروژه را انتخاب کنید.'); return; }
    const selectedContractDate = currentRuntime.contractDate || contractDate || today();
    const draft = enterPartnerWizard({ inquiryRows, now: Date.now(), validated: validated.value,
      serviceRows: (presentationDraft.serviceRows ?? []).map(row => ({ serviceRowId: row.serviceRowId,
        title: row.title || serviceCatalog.find(item => item.catalogItemId === row.catalogItemId && item.sourceType === row.sourceType)?.name || 'خدمت',
        quantity: row.quantity!, unit: row.unit, retailUnitPrice: row.retailUnitPrice! })),
      productPresentation: partnerRetailPresentation(presentationDraft, technicalProducts),
      retailUnitPrices: new Map(presentationDraft.rows.flatMap(row => row.retailUnitPrice
        ? [[row.productRowId, row.retailUnitPrice] as const] : [])),
      base: { customerId: selectedCustomerId, recoveryId: currentRuntime.saved.recoveryId, recoveryRevision: currentRuntime.saved.recoveryRevision,
        contractDate: selectedContractDate, projectId: currentRuntime.projectId,
        customerPaymentPlan: { planId: `partner-customer-plan-${crypto.randomUUID()}`, version: 1,
          effectiveDate: selectedContractDate, installments: [] },
        deliveries: [],
        retailDiscount: { amount: '0', currency },
      } });
    if (!draft) { setError('همه ردیف‌های فنی باید پاسخ معتبر و جاری داشته باشند.'); return; }
    draft.step = openingNumberedResult ? 'pricing' : 'products';
    const restoreIntent = (intent: typeof draft.intent, step: PartnerWizardStep, checkpointCorrectionId?: string) => {
      if (intent.recoveryRevision !== draft.intent.recoveryRevision || intent.graphHash !== draft.intent.graphHash ||
          intent.rows.length !== draft.rows.length || intent.rows.some(row => !draft.rows.some(current => current.productRowId === row.productRowId)) ||
          (intent.serviceRows?.length ?? 0) !== (draft.serviceRows?.length ?? 0) ||
          intent.serviceRows?.some(row => !draft.serviceRows?.some(current => current.serviceRowId === row.serviceRowId))) {
        return false;
      }
      const rows = draft.rows.map(row => ({ ...row,
        retailUnitPrice: intent.rows.find(item => item.productRowId === row.productRowId)!.retailUnitPrice }));
      // Presentation may reflect newer inquiry states. Opening a saved wizard
      // must retain its commercial intent, including historical approval references.
      const continuingCorrection = Boolean(correctionRequestId.current && checkpointCorrectionId === correctionRequestId.current);
      publishWizard({ ...draft, step: partnerSaleReturnStep(searchParams) === 'pricing' ? 'pricing'
        : partnerCaseResultStep(step, openingNumberedResult, reviewedCorrection, continuingCorrection), rows, intent });
      return true;
    };
    const restoreAcrossProductEdit = (intent: typeof draft.intent) => {
      const preservedCustomer = context.customers.find(item => item.id === intent.customerId);
      const nextCustomerId = preservedCustomer?.id ?? draft.intent.customerId;
      const preservedProject = context.projects.find(item => item.id === intent.projectId
        && item.customerId === nextCustomerId);
      const rows = draft.rows;
      const deliveries = preservePartnerDeliveriesAcrossProductEdit(intent.deliveries,
        rows.map(row => row.productRowId), (draft.serviceRows ?? []).map(row => row.serviceRowId));
      const paymentPlan = intent.customerPaymentPlan.installments.every(item => item.amount.currency === currency)
        ? intent.customerPaymentPlan : draft.intent.customerPaymentPlan;
      const retailDiscount = intent.retailDiscount.currency === currency ? intent.retailDiscount : draft.intent.retailDiscount;
      const retailSummary = partnerRetailSummary(rows, retailDiscount, draft.serviceRows);
      const plansCompatible = !partnerDeliveryPlanIssue(deliveries, rows, draft.serviceRows)
        && !firstPartnerPaymentPlanError(paymentPlan, today(), Boolean(editingCase), retainedPaymentPlan.current)
        && retailSummary.valid && remainingPartnerAmount(retailSummary.retail, paymentPlan.installments.map(item => item.amount.amount)) === '0';
      const nextIntent = { ...draft.intent, contractDate: intent.contractDate, customerId: nextCustomerId,
        ...(preservedProject ? { projectId: preservedProject.id } : {}), deliveries, customerPaymentPlan: paymentPlan,
        retailDiscount, preparationCompleted: Boolean(intent.preparationCompleted && plansCompatible), belowCostConfirmed: false,
        rows: partnerRetailDraftRows(rows, intent.rows),
        additionalMaterialApprovals: intent.additionalMaterialApprovals };
      setCustomerId(nextCustomerId);
      publishWizard({ ...draft, step: partnerCaseResultStep('products', openingNumberedResult), rows, intent: { ...nextIntent,
        customerPaymentPlan: nextIntent.customerPaymentPlan } });
    };
    const stored = readStored<{ savedAt: number; serverRevision?: number; draft: PartnerWizardDraft; reviewedCorrectionRequestId?: string }>(
      wizardDraftKey(currentRuntime.actorId, draft.intent.recoveryId));
    const storedIntent = stored && Date.now() - stored.savedAt <= 7 * 24 * 60 * 60 * 1000
      ? CaseDraftIntentSchema.safeParse(stored.draft?.intent) : undefined;
    try {
      const checkpoint = prepared?.checkpoint !== undefined ? prepared.checkpoint
        : (await api.get(`/partner/cases/drafts/${encodeURIComponent(draft.intent.recoveryId)}/wizard`)).data?.data;
      const savedWizard = PartnerWizardRecoverySnapshotSchema.safeParse(checkpoint);
      if (savedWizard.success) {
        wizardServerRevision.current = savedWizard.data.wizardRevision;
        acknowledgedWizardWrite.current = wizardWriteKey(currentRuntime.actorId, savedWizard.data, savedWizard.data.reviewedCorrectionRequestId);
        if (stored && storedIntent?.success && shouldPreferLocalPartnerWizard(stored.serverRevision, savedWizard.data.wizardRevision)) {
          const sameLocalRows = stored.draft.rows.length === draft.rows.length &&
            stored.draft.rows.every(row => draft.rows.some(current => current.productRowId === row.productRowId));
          if (sameLocalRows && storedIntent.data.recoveryRevision === draft.intent.recoveryRevision &&
              storedIntent.data.graphHash === draft.intent.graphHash && restoreIntent(storedIntent.data, stored.draft.step, stored.reviewedCorrectionRequestId)) return;
          restoreAcrossProductEdit(storedIntent.data);
          return;
        }
        if (restoreIntent(savedWizard.data.intent, savedWizard.data.step, savedWizard.data.reviewedCorrectionRequestId)) return;
        restoreAcrossProductEdit(savedWizard.data.intent);
        return;
      }
    } catch (caught) {
      const status = (caught as { response?: { status?: number } })?.response?.status;
      if (status !== 404) setError('بازیابی پیش‌نویس قرارداد انجام نشد؛ نسخه محلی بررسی می‌شود.');
    }
    const sameRows = storedIntent?.success && stored!.draft.rows.length === draft.rows.length &&
      stored!.draft.rows.every(row => draft.rows.some(current => current.productRowId === row.productRowId));
    if (sameRows && storedIntent?.success && storedIntent.data.recoveryRevision === draft.intent.recoveryRevision &&
        storedIntent.data.graphHash === draft.intent.graphHash) {
      if (restoreIntent(storedIntent.data, stored!.draft.step, stored!.reviewedCorrectionRequestId)) return;
    }
    if (storedIntent?.success) { restoreAcrossProductEdit(storedIntent.data); return; }
    wizardServerRevision.current = 0;
    publishWizard({ ...draft, step: partnerCaseResultStep(draft.step, openingNumberedResult, reviewedCorrection), intent: { ...draft.intent,
      customerPaymentPlan: draft.intent.customerPaymentPlan } });
  };
  const enterWizardRef = useRef(enterWizard);
  enterWizardRef.current = enterWizard;

  useEffect(() => {
    const caseId = searchParams.get('caseId');
    if (!caseId || context?.kind !== 'PARTNER' || !draftAccess || recoveryRevision < 1 || wizard ||
        editingCase?.owner.caseId === caseId || technicalCommitFlight.current ||
        editingHydrationFlight.current) return;
    editingHydrationFlight.current = true;
    let caseReference = caseId;
    void (async () => {
      let retainedLocalWizard: PartnerWizardDraft | undefined;
      const { caseResponse, checkpoint: { checkpoint, durableCheckpoint }, evidence: { savedResult, pricing } } = await readPartnerEditorHydration({
        readCase: () => readCaseResponse(caseId),
        readCheckpoint: async () => {
          const wizardResponse = await api.get(`/partner/cases/drafts/${encodeURIComponent(draftAccess.recoveryId)}/wizard`).catch(caught => {
            // Older successful initial inquiries can lack only the wizard checkpoint.
            // Use this actor's retained intent, then verify its immutable technical
            // revision below. Never fall back on permission or integrity failures.
            if ((caught as { response?: { status?: number } })?.response?.status !== 404) throw caught;
            const local = readStored<{ savedAt: number; draft: PartnerWizardDraft }>(
              wizardDraftKey(context.actorId, draftAccess.recoveryId));
            if (!local || !Number.isFinite(local.savedAt) || Date.now() - local.savedAt > 7 * 24 * 60 * 60 * 1000) throw caught;
            retainedLocalWizard = local.draft;
            return { data: { data: undefined } };
          });
          const recoveredWizard = PartnerWizardRecoverySnapshotSchema.safeParse((wizardResponse.data as { data?: unknown })?.data);
          const localIntent = CaseDraftIntentSchema.safeParse(retainedLocalWizard?.intent);
          const localStep = PartnerWizardStepSchema.safeParse(retainedLocalWizard?.step);
          const checkpoint = recoveredWizard.success ? recoveredWizard.data
            : retainedLocalWizard && localIntent.success && localStep.success ? { intent: localIntent.data,
              step: localStep.data, validatedDraft: undefined } : undefined;
          if (!checkpoint || checkpoint.intent.recoveryId !== draftAccess.recoveryId) throw partnerError('INTEGRITY_CONFLICT');
          return { checkpoint, durableCheckpoint: recoveredWizard.success ? recoveredWizard.data : null };
        },
        readEvidence: async ({ checkpoint }) => {
          const validatedRevision = partnerNumberedRecoveryRevision(checkpoint.intent,
            draftAccess.recoveryId, recoveryRevision);
          // These fresh authorized reads are independent. Publish nothing until
          // the owning saved read and every pricing/integrity gate have succeeded.
          const reference = { recoveryId: draftAccess.recoveryId, recoveryRevision: validatedRevision };
          const [savedResult, pricing] = await Promise.all([
            ports.saved.readSaved({ ...draftAccess, recoveryRevision: validatedRevision }),
            searchParams.get('configure') === '1'
              ? readApprovalMatches(reference, caseId).then(matches => ({ matches, rows: [] }))
              : readCasePricingEvidence(reference, caseId),
          ]);
          if (!savedResult.ok) throw savedResult.error;
          if (savedResult.value.graphHash !== checkpoint.intent.graphHash) throw partnerError('INTEGRITY_CONFLICT');
          return { savedResult, pricing };
        },
      });
      const cases = PartnerCaseRuntimeResultSchema.safeParse((caseResponse.data as { data?: unknown })?.data);
      if (cases.success && cases.data.cases.length === 1 && cases.data.cases[0].view.owner.caseId === caseId) {
        caseReference = cases.data.cases[0].view.caseNumber;
      }
      if (!cases.success || cases.data.cases.length !== 1 ||
          cases.data.cases[0].view.owner.caseId !== caseId) throw partnerError('INTEGRITY_CONFLICT');
      const savedReceipt: PartnerTechnicalSaveReceipt = { ...savedResult.value, replayed: true };
      const matches = pricing.matches;
      const inquiryId = matches.rows[0]?.approvedRowBinding?.inquiryId ?? `${draftAccess.recoveryId}-edit`;
      const configuredRows: PartnerConfiguredInquiryRows = (savedResult.value.pricingSubjects ?? savedResult.value.rows.map(row => ({
        configurationRef: row.configurationRef, role: 'PRIMARY' as const,
      }))).map((subject, index) => ({
        rowId: matches.rows.find(row => row.configurationRef.productRowId === subject.configurationRef.productRowId)?.rowId
          ?? `${subject.configurationRef.productRowId}-edit-${index + 1}`,
        configuration: subject.configurationRef,
      }));
      const value: PersistedRuntime = { actorId: context.actorId, inquiryId, access: draftAccess,
        saved: savedReceipt, configuredRows, knownInquiryRows: matches.rows,
        customerId: checkpoint.intent.customerId,
        contractDate: checkpoint.intent.contractDate,
        ...(checkpoint.intent.projectId ? { projectId: checkpoint.intent.projectId } : {}) };
      retainedPaymentPlan.current = retainedPartnerWizardPayments(cases.data.cases[0].view.customerPaymentPlan,
        checkpoint.intent.customerPaymentPlan);
      correctionRequestId.current = cases.data.cases[0].reviewedCorrection?.requestId;
      setCorrectionReason(cases.data.cases[0].reviewedCorrection?.reason ?? null);
      setCorrectionDueAt(cases.data.cases[0].reviewedCorrection?.dueAt ?? null);
      setEditingCase(cases.data.cases[0].view);
      setCustomerId(value.customerId); setContractDate(value.contractDate!); setProjectId(value.projectId ?? '');
      persistRuntime(value);
      setResumeTechnicalDraft(checkpoint.validatedDraft ?? null);
      if (searchParams.get('configure') === '1') setSaleStep('products');
      else await enterWizardRef.current({ schemaVersion: 2, purpose: 'PARTNER_INQUIRY', inquiryId, rows: matches.rows },
        value, caseId, caseReference, undefined, Boolean(cases.data.cases[0].reviewedCorrection), checkpoint.validatedDraft,
        { actorId: context.actorId, caseId, validated: savedResult.value,
          inquiryRows: pricing.rows,
          checkpoint: durableCheckpoint });
    })().catch(caught => setError(partnerCaseHasIntegrityError(caught)
      ? partnerCaseReviewMessage(caseReference)
      : 'بازیابی پرونده ذخیره‌شده انجام نشد؛ هیچ تغییری ثبت نشده است.'))
      .finally(() => { editingHydrationFlight.current = false; });
  }, [context, draftAccess, editingCase?.owner.caseId, persistRuntime, readApprovalMatches, readCasePricingEvidence, readCaseResponse, recoveryRevision, searchParams, wizard]);

  useEffect(() => {
    if (mode !== 'sale' || !runtime || wizard || searchParams.get('caseId') || searchParams.get('configure') === '1' || runtimeWizardHydrationFlight.current) return;
    runtimeWizardHydrationFlight.current = true;
    void enterWizardRef.current({ schemaVersion: 2, purpose: 'PARTNER_INQUIRY', inquiryId: runtime.inquiryId,
      rows: runtime.knownInquiryRows ?? [] }, runtime)
      .catch(() => setError('بازیابی مرحله قرارداد انجام نشد؛ اطلاعات ذخیره‌شده حفظ شده است.'))
      .finally(() => { runtimeWizardHydrationFlight.current = false; });
  }, [mode, runtime, searchParams, wizard]);

  const updateWizard = (next: PartnerWizardDraft) => {
    const retailDiscount = next.intent.retailDiscountPercent === undefined ? next.intent.retailDiscount
      : partnerRetailDiscountFromPercent(next.rows, next.intent.retailDiscountPercent,
        next.intent.retailDiscount.currency, next.serviceRows) ?? next.intent.retailDiscount;
    setWizard({ ...next, intent: { ...next.intent, retailDiscount,
      customerPaymentPlan: next.intent.customerPaymentPlan } });
    if (context?.kind === 'PARTNER' && next.intent.projectId && next.intent.recoveryId) {
      const customer = context.customers.find(item => item.id === next.intent.customerId)?.displayName;
      const project = context.projects.find(item => item.id === next.intent.projectId)?.title;
      const existing = context.recoverableDrafts?.find(item => item.recoveryId === next.intent.recoveryId)?.title;
      if (!existing && customer && project && !autoTitledDrafts.current.has(next.intent.recoveryId)) {
        const recoveryId = next.intent.recoveryId;
        const title = `${customer} — ${project}`;
        autoTitledDrafts.current.add(recoveryId);
        void api.patch(`/partner/cases/drafts/${encodeURIComponent(recoveryId)}`, { title }).then(() => {
          setContext(current => current?.kind === 'PARTNER' ? { ...current,
            recoverableDrafts: current.recoverableDrafts?.map(item => item.recoveryId === recoveryId ? { ...item, title } : item),
            recoverableDraft: current.recoverableDraft?.recoveryId === recoveryId
              ? { ...current.recoverableDraft, title } : current.recoverableDraft } : current);
        }).catch(() => autoTitledDrafts.current.delete(recoveryId));
      }
    }
  };

  const openPartnerPaymentModal = (installment: PartnerPaymentInstallment, isNew: boolean, isFirst: boolean, initialAmount?: number) => {
    setPaymentModal({ installment, isNew, isFirst });
    setPaymentForm(isNew ? { paymentDate: installment.dueDate, amount: initialAmount } : paymentEntryFromPartnerInstallment(installment));
    setPaymentModalErrors({});
  };

  const closePartnerPaymentModal = () => {
    setPaymentModal(null);
    setPaymentForm({});
    setPaymentModalErrors({});
  };

  const savePartnerPayment = (draft: PartnerWizardDraft) => {
    if (!paymentModal) return;
    if (!paymentForm.method) {
      setPaymentModalErrors({ method: 'روش پرداخت را انتخاب کنید.' });
      return;
    }
    if (paymentForm.method === 'CUSTOMER_BALANCE') {
      setPaymentModalErrors({ amount: 'استفاده از باقی مانده مشتری غیرفعال است.' });
      return;
    }
    const entry: PaymentEntry = {
      id: paymentModal.installment.installmentId,
      method: paymentForm.method,
      amount: Number(paymentForm.amount ?? 0),
      paymentDate: paymentForm.paymentDate ?? '',
      nationalCode: paymentForm.nationalCode ? normalizeNumericText(paymentForm.nationalCode).replace(/\D/g, '') : undefined,
      checkNumber: paymentForm.checkNumber,
      checkOwnerName: paymentForm.checkOwnerName,
      handoverDate: paymentForm.handoverDate,
    };
    const installment = partnerInstallmentFromPaymentEntry(paymentModal.installment, entry);
    const validation = validatePartnerPaymentInstallment(installment, today(), Boolean(editingCase),
      retainedPaymentPlan.current?.installments.find(item => item.installmentId === installment.installmentId));
    if (Object.keys(validation).length > 0) {
      setPaymentModalErrors({
        amount: validation.amount,
        paymentDate: validation.date,
        checkNumber: validation.number,
        checkOwnerName: validation.ownerName,
        handoverDate: validation.handoverDate,
        nationalCode: validation.nationalCode,
      });
      return;
    }
    const current = draft.intent.customerPaymentPlan.installments;
    const installments = paymentModal.isNew
      ? [...current, installment]
      : current.map(item => item.installmentId === installment.installmentId ? installment : item);
    updateWizard({ ...draft, intent: { ...draft.intent,
      customerPaymentPlan: { ...draft.intent.customerPaymentPlan, installments } } });
    closePartnerPaymentModal();
  };

  // Initial pricing prepares its quote explicitly. Background refresh starts
  // only for an existing case, outside a technical save, to avoid competing
  // quote transactions during the transition from the product editor.
  const inactiveCaseCustomer = Boolean(wizard && context?.kind === 'PARTNER'
    && context.retainedCustomer?.id === wizard.intent.customerId);
  const unvalidatedProductCheckpoint = Boolean(wizard && runtime
    && technicalDraft.inputRevision !== runtime.saved.inputRevision);
  const quoteReady = Boolean(wizard?.intent.projectId && partnerWizardNeedsRetailQuote(wizard.step) && editingCase && !pending
    && !inactiveCaseCustomer && !unvalidatedProductCheckpoint);
  const quoteKey = wizard && quoteReady ? JSON.stringify({ recoveryId: wizard.intent.recoveryId,
    recoveryRevision: wizard.intent.recoveryRevision, graphHash: wizard.intent.graphHash,
    customerId: wizard.intent.customerId, projectId: wizard.intent.projectId,
    rows: partnerRetailIntentRows(wizard.rows).map(row => ({ productRowId: row.productRowId,
      retailUnitPrice: row.retailUnitPrice, binding: row.approvedRowBinding })),
    services: wizard.intent.serviceRows, materials: wizard.materialInquiryRows?.map(({ pricingSubjectId, inquiryRow }) =>
      ({ pricingSubjectId, binding: inquiryRow.approvedRowBinding })) }) : '';
  useEffect(() => {
    if (!wizard?.intent.projectId || !runtime || !quoteReady) return;
    let cancelled = false;
    const requestedRetailPrices = new Map(wizard.intent.rows.map(row => [row.productRowId,
      `${row.retailUnitPrice.currency}:${row.retailUnitPrice.amount}`]));
    void (async () => {
      const quote = await requestPartnerRetailQuote({ ...wizard,
        rows: presentPartnerRetailRows(wizard.rows, technicalDraft, technicalProducts) }, runtime.actorId);
      if (cancelled) return;
      setWizard(current => {
        if (!current || current.intent.recoveryId !== quote.recoveryId ||
            current.intent.recoveryRevision !== quote.recoveryRevision || current.intent.rows.some(row =>
              requestedRetailPrices.get(row.productRowId) !==
                `${row.retailUnitPrice.currency}:${row.retailUnitPrice.amount}`)) return current;
        return applyPartnerRetailQuote({ ...current, rows: presentPartnerRetailRows(current.rows, technicalDraft, technicalProducts) }, quote);
      });
    })().catch(() => !cancelled && setError('محاسبه مبلغ محصولات انجام نشد؛ دوباره تلاش کنید.'));
    return () => { cancelled = true; };
  // quoteKey includes Partner material prices and approval bindings, but excludes
  // derived effective rates so applying a response cannot start a request loop.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally keyed by price-bearing identities only
  }, [quoteKey, quoteReady]);

  const pricingRefreshStep = wizard?.step;
  useEffect(() => { setPricingReadError(null); setPricingFreshAt(null); }, [wizardRecoveryId, contextActorId]);
  useEffect(() => {
    if (!wizardRecoveryId || !runtime || !pricingRefreshStep || !['pricing', 'confirmation'].includes(pricingRefreshStep)) return;
    let cancelled = false;
    const refresh = async () => {
      const activeCaseId = submission?.getSnapshot().case?.owner.caseId;
      if (!activeCaseId || pricingRefreshFlight.current || technicalCommitFlight.current || pending ||
          inactiveCaseCustomer || unvalidatedProductCheckpoint || finalizationFlight.current ||
          ['submitting', 'uncertain'].includes(submission?.getSnapshot().phase ?? '')) return;
      pricingRefreshFlight.current = true;
      try {
      const rowsFromCase = await readCasePricingRows(runtime.saved, activeCaseId);
      if (cancelled || finalizationFlight.current) return;
      setPricingReadError(null); setPricingFreshAt(Date.now());
      setWizard(current => {
        if (!current) return current;
        const rows = current.rows.map(row => {
          const inquiryRow = latestMatchingPartnerInquiryRow(rowsFromCase, row.inquiryRow);
          return refreshPartnerInquiryRow(row, inquiryRow);
        });
        const materialInquiryRows = (current.materialInquiryRows ?? []).map(row => ({ ...row,
          inquiryRow: latestMatchingPartnerInquiryRow(rowsFromCase, row.inquiryRow) }));
        // A background read must never turn the displayed offer into acceptance.
        return { ...current, rows, materialInquiryRows };

      });
      } finally { pricingRefreshFlight.current = false; }
    };
    const polling = createPartnerVisibleRefresh({ refresh, initialDelayMs: 10_000,
      visible: () => document.visibilityState === 'visible',
      schedule: (callback, delay) => window.setTimeout(callback, delay), cancel: window.clearTimeout,
      onError: failure => {
        if (cancelled) return;
        if ((failure as { code?: string })?.code === 'FORBIDDEN' ||
            (failure as { response?: { status?: number } })?.response?.status === 403) {
          setWizard(null); setRuntime(null); setRetainedCatalog(null); setContext(null); catalogReader?.clear();
          setError('مجوز مشاهده این پرونده فعال نیست؛ با حساب دارای دسترسی وارد شوید.');
          return;
        }
        setPricingReadError('دریافت پاسخ جدید استعلام انجام نشد؛ اطلاعات قبلی حفظ شده است.');
      },
    });
    const foreground = () => { if (document.visibilityState === 'visible') polling.refresh(); };
    pricingRefreshControl.current = polling;
    polling.start();
    window.addEventListener('focus', foreground);
    document.addEventListener('visibilitychange', foreground);
    return () => { cancelled = true; polling.stop(); if (pricingRefreshControl.current === polling) pricingRefreshControl.current = null; window.removeEventListener('focus', foreground);
      document.removeEventListener('visibilitychange', foreground); };
  }, [readCasePricingRows, runtime, submission, wizardRecoveryId, pricingRefreshStep, catalogReader,
    inactiveCaseCustomer, unvalidatedProductCheckpoint, pending]);

  const reinquiryCommands = useRef(new Map<string, ReturnType<typeof PartnerCommandSchema.parse>>());
  const reinquireFromWizard = async (requestedRow?: PartnerInquiryRow, reason?: string) => {
    if (!runtime || !wizard) return;
    setError(null);
    try {
      const activeOwner = submission?.getSnapshot().case?.owner;
      if (!activeOwner) throw new Error('Numbered Case required');
      const sourceRows = [...wizard.rows.map(item => item.inquiryRow),
        ...(wizard.materialInquiryRows ?? []).map(item => item.inquiryRow)];
      const selectedPackage = selectPartnerReinquiryRows(sourceRows,
        `partner-case-pricing:${wizard.intent.recoveryId}:${activeOwner.revision}`, requestedRow);
      const selected = selectedPackage.rows;
      const historicalRows = await readCasePricingRows(runtime.saved, activeOwner.caseId);
      const retryKey = JSON.stringify({ owner: activeOwner, rows: selected.map(item => ({
        rowId: item.rowId, revision: item.revision, configuration: item.configurationRef })), reason });
      const pendingKey = `partner-case-reinquiry-pending:${runtime.actorId}:${activeOwner.caseId}`;
      const stored = readStored<{ retryKey: string; command: unknown }>(pendingKey);
      const storedCommand = stored?.retryKey === retryKey ? PartnerCommandSchema.safeParse(stored.command) : undefined;
      const retainedCommand = reinquiryCommands.current.get(retryKey) ??
        (storedCommand?.success && storedCommand.data.type === 'CASE_PRICING_SUBMIT' &&
          storedCommand.data.idempotency.actorId === runtime.actorId && storedCommand.data.caseId === activeOwner.caseId
          ? storedCommand.data : undefined);
      const rows = await Promise.all(selected.map(async item => {
        const candidate = item.submissionState === 'UNSENT'
          ? historicalRows.find(previous => previous.configurationRef.productRowId === item.configurationRef.productRowId &&
            previous.state === 'REJECTED' && !previous.successor)
          : latestMatchingPartnerInquiryRow(historicalRows, item);
        if (!candidate) throw new Error('Rejected inquiry row unavailable');
        const predecessor = await resolveLatestPartnerInquiryRow(inquiryPorts.queries, candidate);
        if (predecessor.state === 'PENDING') throw new Error('درخواست قیمت این ردیف در انتظار پاسخ است.');
        return { rowId: `partner-inquiry-row-${crypto.randomUUID()}`, configuration: item.configurationRef,
          predecessor: { rowId: predecessor.rowId, revision: predecessor.revision,
            ...(reason ? { reason } : {}) } };
      }));
      const scopedInquiryId = partnerRequoteInquiryId(crypto.randomUUID());
      const intent = { schemaVersion: 1 as const, type: 'CASE_PRICING_SUBMIT' as const,
        caseId: activeOwner.caseId, expected: activeOwner, inquiryId: scopedInquiryId, rows };
      const payloadHash = await canonicalHash(intent);
      const command = retainedCommand ?? PartnerCommandSchema.parse({ ...intent, commandId: payloadHash, correlationId: payloadHash,
        idempotency: { actorId: runtime.actorId, operation: intent.type,
          targetId: activeOwner.caseId,
          key: payloadHash, payloadHash } });
      reinquiryCommands.current.set(retryKey, command);
      window.localStorage.setItem(pendingKey, JSON.stringify({ retryKey, command }));
      const result = await inquiryPorts.commands.execute(command);
      if (!result.ok) { reinquiryCommands.current.delete(retryKey); window.localStorage.removeItem(pendingKey);
        setError(result.error.message); throw new Error(result.error.message); }
      reinquiryCommands.current.delete(retryKey);
      window.localStorage.removeItem(pendingKey);
      if (command.type !== 'CASE_PRICING_SUBMIT') throw new Error('Invalid retained inquiry');
      const pendingByProductRowId = new Map(command.rows.map(item => [item.configuration.productRowId, {
        inquiryId: command.inquiryId, rowId: item.rowId, revision: 1, state: 'PENDING' as const,
      }]));
      setWizard(current => current ? { ...current,
        rows: current.rows.map(item => ({ ...item, inquiryRow: pendingByProductRowId.has(item.productRowId)
          ? { ...item.inquiryRow, successor: pendingByProductRowId.get(item.productRowId) } : item.inquiryRow })),
        materialInquiryRows: current.materialInquiryRows?.map(item => ({ ...item,
          inquiryRow: pendingByProductRowId.has(item.pricingSubjectId)
            ? { ...item.inquiryRow, successor: pendingByProductRowId.get(item.pricingSubjectId) } : item.inquiryRow })),
      } : current);
    } catch (caught) { setError('ارسال استعلام مجدد انجام نشد؛ اطلاعات پیش‌نویس حفظ شده است.'); if (reason) throw caught; }
  };

  const renderSection = (step: Exclude<PartnerWizardStep, 'products' | 'pricing'>, draft: PartnerWizardDraft,
    showValidationErrors: boolean) => {
    if (!context || context.kind !== 'PARTNER') return null;
    if (step === 'date') return <ContractDateStepView creatorName={context.actorDisplayName}
      numberLabel="پیش‌نمایش شماره احتمالی قرارداد همکار"
      numberPreview={editingCase?.customerContractNumber ?? context.contractNumberPreview ?? '—'}
      dateControl={<PersianCalendarComponent valueFormat="gregorian" value={draft.intent.contractDate} className="w-full"
        onChange={contractDate => updateWizard({ ...draft, intent: { ...draft.intent, contractDate } })} />}
      numberNotice={editingCase?.customerContractNumber ? `شماره قرارداد ${editingCase.customerContractNumber} در اصلاح حفظ می‌شود.`
        : 'شماره پس از ثبت موفق قرارداد تخصیص داده می‌شود.'} />;
    if (step === 'customer') return <ContractCustomerStepView
      customers={partnerCustomerOptions(context, customerSearchTerm)}
      selectedCustomer={selectedPartnerCustomer(context, draft.intent.customerId)}
      selectedCustomerId={draft.intent.customerId} searchTerm={customerSearchTerm} totalCount={context.customers.length}
      searchPlaceholder="جستجو با نام یا شماره تلفن"
      onSearchChange={setCustomerSearchTerm} onCreate={() => openSharedCustomerCreation(draft.intent.customerId)}
      onSelect={value => updateWizard({ ...draft, intent: { ...draft.intent, customerId: value,
        projectId: context.projects.some(project => project.id === draft.intent.projectId && project.customerId === value)
          ? draft.intent.projectId : undefined } })} />;
    if (step === 'project') {
      const selection = partnerProjectSelection(context, draft.intent.customerId);
      return <div className="space-y-4">
      <ContractProjectStepView
        customerName={selection.customerName}
        projects={selection.projects}
        selectedProjectId={draft.intent.projectId} onCreate={() => setShowProjectForm(true)}
        onSelect={value => updateWizard({ ...draft, intent: { ...draft.intent, projectId: value } })} />
      <ErpSheet open={showProjectForm} onClose={() => setShowProjectForm(false)} title="افزودن آدرس پروژه"
        presentation="modal" pending={pending} footer={<div className="flex flex-wrap items-center gap-4"><ErpButton label="افزودن"
          disabled={pending || !projectFormValid} onClick={() => void createProject(context, draft.intent.customerId)
            .then(created => created && updateWizard({ ...draft, intent: { ...draft.intent, projectId: created.id } }))} />
          <ErpButton label="انصراف" variant="ghost" disabled={pending} onClick={() => setShowProjectForm(false)} /></div>}>
        <CustomerProjectFormFields value={projectForm} errors={projectFormErrors}
          onChange={(field, value) => setProjectForm(current => ({ ...current, [field]: value }))} />
      </ErpSheet>
      </div>;
    }
    if (step === 'delivery') return <div className="mx-auto max-w-4xl space-y-4">
      <div className="mb-4 flex items-center justify-between">
        <h4 className="sds-text-primary text-lg font-medium">لیست تحویل‌ها</h4>
        <ErpButton label="افزودن تحویل" icon={FaPlus} variant="outline" tone="neutral"
          onClick={() => updateWizard({ ...draft, intent: { ...draft.intent,
            deliveries: [...draft.intent.deliveries, { deliveryId: `partner-delivery-${crypto.randomUUID()}`,
              date: addDays(draft.intent.contractDate, 7), destination: context.customers.find(item => item.id === draft.intent.customerId)?.address ?? '',
              receiverName: context.customers.find(item => item.id === draft.intent.customerId)?.displayName, items: [] }] } })} />
      </div>
      {draft.intent.deliveries.map((delivery, index) => <ErpNeumorphicCard key={delivery.deliveryId} className="p-6">
      <div className="mb-4 flex items-start justify-between"><h3 className="sds-text-primary font-semibold">تحویل {index + 1}</h3>
        <ErpIconButton label={`حذف تحویل ${index + 1}`} title="حذف تحویل" icon={FaTrash} tone="danger"
          onClick={() => updateWizard({ ...draft, intent: { ...draft.intent,
            deliveries: draft.intent.deliveries.filter(item => item.deliveryId !== delivery.deliveryId) } })} /></div>
      {(delivery.items.some(item => !draft.rows.some(row => row.productRowId === item.productRowId)) ||
        (delivery.serviceItems ?? []).some(item => !(draft.serviceRows ?? []).some(row => row.serviceRowId === item.serviceRowId))) &&
        <ErpInlineState kind="error" title="این تحویل شامل محصول یا خدمت حذف‌شده است؛ تخصیص حذف‌شده را پاک و برنامه را اصلاح کنید."
          action={{ label: "حذف تخصیص‌های حذف‌شده", variant: "outline", onClick: () => updateWizard({ ...draft,
            intent: { ...draft.intent, deliveries: draft.intent.deliveries.map(item => item.deliveryId !== delivery.deliveryId ? item : { ...item,
              items: item.items.filter(line => draft.rows.some(row => row.productRowId === line.productRowId)),
              serviceItems: item.serviceItems?.filter(line => (draft.serviceRows ?? []).some(row => row.serviceRowId === line.serviceRowId)) }) } }) }} />}
      <ContractDeliveryDetailsFields dateFormat="gregorian" value={{ date: delivery.date, address: delivery.destination,
        projectManagerName: delivery.projectManagerName ?? '', receiverName: delivery.receiverName ?? '',
        notes: delivery.notes ?? '' }} errors={showValidationErrors ? {
          ...(!delivery.date ? { date: 'تاریخ تحویل الزامی است.' } : {}),
          ...(!delivery.destination.trim() ? { address: 'آدرس تحویل الزامی است.' } : {}),
          ...(!delivery.projectManagerName?.trim() ? { projectManagerName: 'نام مدیر پروژه الزامی است.' } : {}),
          ...(!delivery.receiverName?.trim() ? { receiverName: 'نام تحویل‌گیرنده الزامی است.' } : {}),
        } : {}} onChange={updates => updateWizard({ ...draft, intent: { ...draft.intent,
          deliveries: draft.intent.deliveries.map(item => item.deliveryId === delivery.deliveryId ? {
            ...item,
            ...(updates.date !== undefined ? { date: updates.date } : {}),
            ...(updates.address !== undefined ? { destination: updates.address } : {}),
            ...(updates.projectManagerName !== undefined
              ? { projectManagerName: updates.projectManagerName || undefined } : {}),
            ...(updates.receiverName !== undefined ? { receiverName: updates.receiverName || undefined } : {}),
            ...(updates.notes !== undefined ? { notes: updates.notes || undefined } : {}),
          } : item),
        } })} />
      {(draft.rows.length > 0 || Boolean(draft.serviceRows?.length)) && <ErpNeumorphicCard className="mt-4 p-4"><h6 className="sds-text-primary mb-1 text-sm font-semibold">محصولات این تحویل</h6>
        <p className="sds-text-secondary mb-3 text-xs">مقدار تحویل هر محصول را با واحد خودش مشخص کنید. مجموع تحویل‌ها نباید از مقدار کل قرارداد بیشتر شود.</p>
        <div className="space-y-4">
        {draft.rows.map(row => {
          const unitLabel = row.unit === 'meter' ? 'متر طول' : partnerQuantityUnitCopy[row.unit] ?? row.unit;
          const current = delivery.items.find(item => item.productRowId === row.productRowId)?.quantity ?? '0';
          const others = draft.intent.deliveries.filter(item => item.deliveryId !== delivery.deliveryId)
            .flatMap(item => item.items.filter(product => product.productRowId === row.productRowId).map(product => product.quantity));
          const maximum = remainingPartnerAmount(row.quantity, others);
          const unallocated = remainingPartnerAmount(row.quantity, draft.intent.deliveries
            .flatMap(item => item.items.filter(product => product.productRowId === row.productRowId).map(product => product.quantity)));
          const updateQuantity = (quantity: string) => {
            if (remainingPartnerAmount(row.quantity, [...others, quantity]) === null) return;
            updateWizard({ ...draft, intent: { ...draft.intent, deliveries: draft.intent.deliveries.map(item =>
              item.deliveryId !== delivery.deliveryId ? item : { ...item,
                items: [...item.items.filter(product => product.productRowId !== row.productRowId),
                  ...(Number(quantity) > 0 ? [{ productRowId: row.productRowId, quantity }] : [])] }) } });
          };
          const configuration = technicalDraft.rows.find(item => item.productRowId === row.productRowId)?.configuration;
          const width = configuration && ('widthMeters' in configuration ? configuration.widthMeters
            : 'crossDimensionMeters' in configuration ? configuration.crossDimensionMeters : undefined);
          const stepQuantity = (direction: -1 | 1) => {
            const quantity = maximum !== null ? stepPartnerDeliveryAmount(current, maximum, direction) : null;
            if (quantity !== null) updateQuantity(quantity);
          };
          return <ErpNeumorphicCard key={row.productRowId} className="space-y-2 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><span className="sds-text-primary text-sm font-medium">{row.inquiryRow.description}</span>
              {width && <span className="sds-text-muted basis-full text-xs font-medium">عرض درخواستی: {formatDisplayNumber(Number(width) * 100)}cm</span>}
              <ContractDeliveryQuantityControl label={`مقدار تحویل ${row.inquiryRow.description} (${unitLabel})`}
                value={current} maximum={Number(maximum ?? current)} count={row.unit === 'count'}
                onTextChange={value => updateQuantity(normalizeNumericText(value) || '0')}
                onDecrease={() => stepQuantity(-1)} onIncrease={() => stepQuantity(1)} /></div>
            <div className="sds-text-muted flex flex-wrap items-center gap-3 text-xs"><span>کل قرارداد: <strong className="sds-text-secondary">{formatDisplayNumber(row.quantity)} {unitLabel}</strong></span>
              <span>ارسال‌شده در تحویل‌های دیگر: <strong className="sds-text-secondary">{maximum === null ? 'نامعتبر' : formatDisplayNumber(remainingPartnerAmount(row.quantity, [maximum]) ?? '0')} {unitLabel}</strong></span>
              <span className="font-medium text-[var(--sds-accent)]">مانده: <strong>{maximum === null ? 'نامعتبر' : formatDisplayNumber(maximum)} {unitLabel}</strong></span>
              {maximum !== null && Number(current) < Number(maximum) && <ErpPressable type="button" size="compact" tone="primary" className="font-medium"
                onClick={() => updateQuantity(maximum)}>پر کردن ({formatDisplayNumber(maximum)})</ErpPressable>}</div>
            {showValidationErrors && unallocated !== '0' && <ErpInlineState kind="stale"
              title="جمع مقدارهای تحویل باید دقیقاً با مقدار قرارداد برابر باشد." />}
          </ErpNeumorphicCard>;
        })}
        {(draft.serviceRows ?? []).map(row => {
          const unitLabel = partnerQuantityUnitCopy[row.unit] ?? row.unit;
          const current = delivery.serviceItems?.find(item => item.serviceRowId === row.serviceRowId)?.quantity ?? '0';
          const others = draft.intent.deliveries.filter(item => item.deliveryId !== delivery.deliveryId)
            .flatMap(item => (item.serviceItems ?? []).filter(service => service.serviceRowId === row.serviceRowId).map(service => service.quantity));
          const maximum = remainingPartnerAmount(row.quantity, others);
          const updateQuantity = (text: string) => {
            const quantity = normalizeNumericText(text);
            if (remainingPartnerAmount(row.quantity, [...others, quantity]) === null) return;
            updateWizard({ ...draft, intent: { ...draft.intent, deliveries: draft.intent.deliveries.map(item =>
              item.deliveryId !== delivery.deliveryId ? item : { ...item,
                serviceItems: [...(item.serviceItems ?? []).filter(service => service.serviceRowId !== row.serviceRowId),
                  ...(Number(quantity) > 0 ? [{ serviceRowId: row.serviceRowId, quantity }] : [])] }) } });
          };
          const unallocated = remainingPartnerAmount(row.quantity, draft.intent.deliveries.flatMap(item =>
            (item.serviceItems ?? []).filter(service => service.serviceRowId === row.serviceRowId).map(service => service.quantity)));
          const stepQuantity = (direction: -1 | 1) => {
            const quantity = maximum !== null ? stepPartnerDeliveryAmount(current, maximum, direction) : null;
            if (quantity !== null) updateQuantity(quantity);
          };
          return <ErpNeumorphicCard key={row.serviceRowId} className="space-y-2 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><span className="sds-text-primary text-sm font-medium">{row.title}</span>
              <ContractDeliveryQuantityControl label={`مقدار اجرای ${row.title} (${unitLabel})`} value={current}
                maximum={Number(maximum ?? current)} count={row.unit === 'count'} onTextChange={value => updateQuantity(value || '0')}
                onDecrease={() => stepQuantity(-1)} onIncrease={() => stepQuantity(1)} /></div>
            <div className="sds-text-muted flex flex-wrap items-center gap-3 text-xs"><span>کل قرارداد: <strong className="sds-text-secondary">{formatDisplayNumber(row.quantity)} {unitLabel}</strong></span>
              <span>زمان‌بندی‌شده در تحویل‌های دیگر: <strong className="sds-text-secondary">{maximum === null ? 'نامعتبر' : formatDisplayNumber(remainingPartnerAmount(row.quantity, [maximum]) ?? '0')} {unitLabel}</strong></span>
              <span className="font-medium text-[var(--sds-accent)]">مانده: <strong>{maximum === null ? 'نامعتبر' : formatDisplayNumber(maximum)} {unitLabel}</strong></span>
              {maximum !== null && Number(current) < Number(maximum) && <ErpPressable type="button" size="compact" tone="primary" className="font-medium"
                onClick={() => updateQuantity(maximum)}>پر کردن ({formatDisplayNumber(maximum)})</ErpPressable>}</div>
            {showValidationErrors && unallocated !== '0' && <ErpInlineState kind="stale" title="مقدار اجرای خدمت باید دقیقاً با مقدار قرارداد برابر باشد." />}
          </ErpNeumorphicCard>;
        })}
        </div></ErpNeumorphicCard>}
    </ErpNeumorphicCard>)}
    </div>;
    if (step === 'payment') { const retailSummary = partnerRetailSummary(draft.rows, draft.intent.retailDiscount, draft.serviceRows);
      const editedPayment = paymentModal && paymentForm.method ? partnerInstallmentFromPaymentEntry(paymentModal.installment, {
        ...paymentForm, id: paymentModal.installment.installmentId, method: paymentForm.method,
        amount: Number(paymentForm.amount ?? 0), paymentDate: paymentForm.paymentDate ?? '',
      }) : undefined;
      const needsNationalCode = Boolean(editedPayment && !isRetainedPartnerPayment(editedPayment,
        retainedPaymentPlan.current?.installments.find(item => item.installmentId === editedPayment.installmentId))
        && partnerPaymentNeedsNationalCode(editedPayment.method, editedPayment.dueDate, today()));
      const remaining = retailSummary.valid ? remainingPartnerAmount(retailSummary.retail,
        draft.intent.customerPaymentPlan.installments.map(item => item.amount.amount)) : null;
      const remainingText = remaining === null ? 'مجموع اقساط از جمع نهایی بیشتر است.'
        : partnerMoneyText(remaining, draft.intent.retailDiscount.currency);
      const allocation = retailSummary.valid ? partnerPaymentAllocation(
        { amount: retailSummary.retail, currency: draft.intent.retailDiscount.currency }, draft.intent.customerPaymentPlan.installments) : null;
      const moneyText = (amount: string) => partnerMoneyText(amount, draft.intent.retailDiscount.currency);
      const addPayment = () => retailSummary.valid && openPartnerPaymentModal(newPartnerPaymentInstallment(
        draft.intent.retailDiscount.currency, `partner-installment-${crypto.randomUUID()}`, today()),
        true, false, remaining === null ? undefined : Number(remaining));
      return <div className="space-y-6">
      <p className="sds-text-secondary text-center text-sm">جمع پرداخت‌ها باید با مبلغ قرارداد برابر باشد.</p>
      <div className="mx-auto max-w-4xl space-y-4">
      {Number(draft.intent.retailDiscount.amount) > 0 && <ErpInlineState kind="stale"
        title={`این پیش‌نویس از قبل تخفیف ثبت‌شدهٔ ${moneyText(draft.intent.retailDiscount.amount)} دارد؛ مبلغ آن در جمع قرارداد حفظ شده است.`} />}
      <ErpNeumorphicCard className="p-4">
        <ErpSummaryGrid columns={3} items={[
          { label: 'مبلغ قرارداد:', value: retailSummary.valid ? moneyText(retailSummary.retail) : '—' },
          { label: 'جمع پرداخت:', value: allocation ? moneyText(allocation.paid) : '—',
            tone: allocation?.state === 'matched' ? 'success' : allocation?.state === 'over' ? 'danger' : 'warning' },
          ...(allocation?.state !== 'over' ? [{ label: 'باقیمانده:', value: allocation ? moneyText(allocation.remaining) : '—',
            tone: (allocation?.state === 'matched' ? 'success' : 'warning') as 'success' | 'warning' }] : []),
        ]} />
        {allocation?.state === 'short' && <div className="mt-3"><ErpInlineState kind="stale"
          title={`مجموع پرداخت‌ها (${moneyText(allocation.paid)}) کمتر از مبلغ قرارداد (${retailSummary.valid ? moneyText(retailSummary.retail) : '—'}) است`} /></div>}
        {allocation?.state === 'over' && <div className="mt-3"><ErpInlineState kind="error"
          title={`جمع پرداخت‌ها ${moneyText(allocation.extra)} بیشتر از مبلغ قرارداد است. مبلغ پرداخت‌ها را اصلاح کنید.`} /></div>}
        {allocation?.state === 'matched' && Number(allocation.paid) > 0 && <div className="mt-3"><ErpInlineState kind="success"
          title="مجموع پرداخت‌ها با مبلغ قرارداد برابر است" /></div>}
        {(!retailSummary.valid || !allocation) && <ErpInlineState kind="error"
          title={!retailSummary.valid ? retailSummary.message : 'مبلغ یا واحد پول پرداخت‌ها نامعتبر است.'} />}
      </ErpNeumorphicCard>
      {retailSummary.valid && retailSummary.loss && <ErpInlineState kind="stale"
        title="مبلغ فروش به مشتری از مبلغ خرید شما کمتر است." />}
      {retailSummary.valid && retailSummary.loss && <ErpCheckbox label="زیان را بررسی کرده‌ام و ادامه می‌دهم"
        checked={draft.intent.belowCostConfirmed}
        onChange={event => updateWizard({ ...draft, intent: { ...draft.intent, belowCostConfirmed: event.target.checked } })} />}
      <ContractPaymentEntriesSection currency={draft.intent.retailDiscount.currency === 'IRR' ? 'ریال' : 'تومان'}
        payments={draft.intent.customerPaymentPlan.installments.map(paymentEntryFromPartnerInstallment)}
        remaining={allocation?.state === 'short' ? remainingText : undefined} disabled={!retailSummary.valid || !allocation}
        onAdd={addPayment}
        onEdit={(_payment, index) => openPartnerPaymentModal(draft.intent.customerPaymentPlan.installments[index], false, index === 0)}
        onRemove={index => updateWizard({ ...draft, intent: { ...draft.intent,
          customerPaymentPlan: { ...draft.intent.customerPaymentPlan,
            installments: draft.intent.customerPaymentPlan.installments.filter((_, itemIndex) => itemIndex !== index) } } })} />
      {paymentModal && <PaymentEntryModal dateFormat="gregorian" requireMethodSelection
        isOpen
        existingContract={Boolean(editingCase)}
        allowCustomerBalance={false}
        onClose={closePartnerPaymentModal}
        form={paymentForm}
        onFormChange={updates => {
          setPaymentForm(current => ({ ...current, ...updates,
            ...(updates.nationalCode !== undefined
              ? { nationalCode: normalizeNumericText(updates.nationalCode).replace(/\D/g, '') }
              : {}) }));
          setPaymentModalErrors(current => { const next = { ...current };
            Object.keys(updates).forEach(key => delete next[key as keyof PartnerPaymentModalErrors]); return next; });
        }}
        onSave={() => savePartnerPayment(draft)}
        currency={paymentModal.installment.amount.currency}
        fieldErrors={paymentModalErrors}
        isEdit={!paymentModal.isNew}
        showNationalCode={needsNationalCode}
        nationalCodeRequired={needsNationalCode}
      />}
    </div></div>; }
    const customer = context.customers.find(item => item.id === draft.intent.customerId)
      ?? (context.retainedCustomer?.id === draft.intent.customerId ? context.retainedCustomer : undefined);
    const caseView = submission?.getSnapshot().case ?? editingCase;
    return <PartnerConfirmationStep draft={draft} caseView={caseView} customer={customer}
      technicalDraft={resumeTechnicalDraft ?? technicalDraft} technicalPreview={technicalPreview.ok ? technicalPreview.value : undefined} products={technicalProducts}
      actions={caseView ? <PartnerContractCancellation caseId={caseView.owner.caseId} presentation="wizard" /> : undefined} />;
  };

  if (!context) return error ? <ErpInlineState kind="error" title={error} /> : <ErpLoading />;
  if (context.kind === 'ORDINARY_SALES') return <>{ordinary}</>;
  if (!context.writable) return <ErpInlineState kind="permission"
    title={`ایجاد پرونده فروش همکار در وضعیت فعلی مجاز نیست.${context.blockedCode ? ` (${context.blockedCode})` : ''}`} />;
  const recoverableDrafts = context.recoverableDrafts?.length
    ? context.recoverableDrafts
    : context.recoverableDraft ? [context.recoverableDraft] : [];
  const recoveryLabel = (item: typeof recoverableDrafts[number]) => {
    if (item.customerContractNumber) return `قرارداد ${item.customerContractNumber.replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)])}`;
    const entry = readSessionEntry(context.actorId, item.recoveryId);
    const customer = entry?.actorId === context.actorId && entry.recoveryId === item.recoveryId
      ? context.customers.find(customer => customer.id === entry.customerId) : undefined;
    return item.customerName || customer?.displayName || item.title || 'پیش‌نویس قرارداد';
  };
  if (!runtime && !draftAccess && shouldOfferPartnerDraftChoice(recoverableDrafts.length, searchParams, freshInquiryRef.current)) {
    const latestDraft = recoverableDrafts[0];
    return <ErpNeumorphicWorkflowLayout title="ایجاد قرارداد" appearance={mode === 'sale' ? 'glass' : undefined}>
      <ContractCreationDraftPrompt
        className="mb-4"
        pending={pending}
        preservePrevious={Boolean(latestDraft.caseId)}
        draftLabel={latestDraft.customerContractNumber ? recoveryLabel(latestDraft) : latestDraft.title}
        onResume={() => router.replace(`${mode === 'inquiry'
          ? '/dashboard/sales/partner-inquiries?'
          : '/dashboard/sales/contracts/create?'}${latestDraft.caseId
            ? `caseId=${encodeURIComponent(latestDraft.caseId)}`
            : `draftId=${encodeURIComponent(latestDraft.recoveryId)}`}`)}
        onStartNew={() => beginNewInquiry(context, latestDraft.caseId ? undefined : latestDraft.recoveryId)}
      />
      {recoverableDrafts.length > 1 && <ErpCard className="mb-4 space-y-3">
        <p className="font-semibold">سایر پرونده‌های ناتمام</p>
        <div className="flex flex-wrap gap-2">{recoverableDrafts.slice(1).map(item => <ErpButton
          key={item.recoveryId} variant="outline"
          label={`ادامه ${recoveryLabel(item)}`}
          onClick={() => router.replace(`${mode === 'inquiry'
            ? '/dashboard/sales/partner-inquiries?'
            : '/dashboard/sales/contracts/create?'}${item.caseId
              ? `caseId=${encodeURIComponent(item.caseId)}`
              : `draftId=${encodeURIComponent(item.recoveryId)}`}`)} />)}</div>
      </ErpCard>}
      {error && <ErpInlineState kind="error" title={error} />}
    </ErpNeumorphicWorkflowLayout>;
  }
  if (recoveryBlocked && !runtime && !technicalDraft.rows.length && !technicalDraft.serviceRows?.length) return <section dir="rtl" className="mx-auto max-w-3xl space-y-4">
    {recoveryTakeoverAllowed ? <ContractCreationDraftPrompt mode="takeover" pending={pending}
      onResume={async () => { await openDraftRecovery(context, true); }}
      onStartNew={() => discardDraftRecovery(context)} /> : <ErpButton label="به‌روزرسانی" disabled={pending}
        onClick={() => window.location.reload()} />}
    {error && <ErpInlineState kind="error" title={error} />}
  </section>;
  // Numbering remounts this session. Keep its existing recovery and catalog
  // effects running, but do not expose the default entry step before the saved
  // wizard is ready. Explicit product edits use the entry editor instead.
  if (mode === 'sale' && searchParams.get('caseId') && searchParams.get('configure') !== '1'
      && (!wizard || !submission)) return <ErpNeumorphicWorkflowLayout title="ایجاد قرارداد همکار" appearance="glass">
    {error ? <ErpInlineState kind="error" title={error}
      action={{ label: 'تلاش مجدد', onClick: () => window.location.reload() }} />
      : <div role="status" aria-label="در حال بازیابی قرارداد" aria-busy="true"><ErpLoading /></div>}
  </ErpNeumorphicWorkflowLayout>;
  const resumeWriteBlock = inactiveCaseCustomer
    ? 'مشتری این پرونده غیرفعال است. اطلاعات و مرحله قبلی حفظ شده‌اند؛ ثبت و ارسال تا رفع محدودیت مشتری امکان‌پذیر نیست.'
    : unvalidatedProductCheckpoint ? 'تغییرات ذخیره‌شده محصولات هنوز اعتبارسنجی نشده‌اند. نسخه معتبر قبلی نمایش داده می‌شود؛ برای ادامه، تغییرات محصولات را بررسی و ذخیره کنید.' : null;
  if (wizard && submission) return <PartnerContractWizard appearance={mode === 'sale' ? 'glass' : undefined} draft={{ ...wizard, rows: presentPartnerRetailRows(wizard.rows, resumeTechnicalDraft ?? technicalDraft, technicalProducts) }} onChange={updateWizard} recovery={{ state: 'writable' }} externalError={error} correctionReason={correctionReason} correctionDueAt={correctionDueAt} readCommercialState={readCommercialState}
    mutationBlockReason={resumeWriteBlock}
    submission={submission} now={Date.now()} renderSection={renderSection}
    pricingRefresh={{ error: pricingReadError, lastReadAt: pricingFreshAt, onRefresh: () => pricingRefreshControl.current?.refresh() }}
    canonicalRetailReady={wizard.rows.every(row => Boolean(row.retailEffectiveUnitPrice))}
    onPreparePricingQuote={async current => {
      setError(null);
      if (!runtime || current.intent.recoveryId !== runtime.saved.recoveryId) throw new Error('Recovery changed');
      const quote = await requestPartnerRetailQuote(current, runtime.actorId);
      const prepared = applyPartnerRetailQuote(current, quote);
      updateWizard(prepared);
      // Numbering navigates to a server-backed Case immediately. Its exact
      // commercial step must be durable before that command can succeed.
      if (!await persistWizardServer({ ...prepared, step: current.rows.length ? 'pricing' : current.step })) {
        throw new Error('Wizard recovery unavailable');
      }
      return prepared;
    }}
    validateStep={(step, draft) => step === 'date' && !draft.intent.contractDate ? 'تاریخ قرارداد را وارد کنید.'
      : step === 'confirmation' ? partnerOperationMinimumFailure(technicalPreview, technicalOperations, technicalDraft.serviceRows, serviceCatalog)
      : step === 'customer' && !draft.intent.customerId ? 'مشتری را انتخاب کنید.'
      : step === 'project' && !draft.intent.projectId ? 'پروژه را انتخاب کنید.'
      : step === 'delivery' ? partnerDeliveryPlanIssue(draft.intent.deliveries, draft.rows, draft.serviceRows)
      : step === 'payment' && !CustomerPaymentPlanSchema.safeParse(draft.intent.customerPaymentPlan).success
        ? 'برنامه پرداخت را کامل کنید.'
      : step === 'payment' && firstPartnerPaymentPlanError(draft.intent.customerPaymentPlan, today(), Boolean(editingCase), retainedPaymentPlan.current)
        ? firstPartnerPaymentPlanError(draft.intent.customerPaymentPlan, today(), Boolean(editingCase), retainedPaymentPlan.current)
      : step === 'payment' && (() => {
        const summary = partnerRetailSummary(draft.rows, draft.intent.retailDiscount, draft.serviceRows);
        return remainingPartnerAmount(summary.valid && summary.retail ? summary.retail : '0',
          draft.intent.customerPaymentPlan.installments.map(item => item.amount.amount)) !== '0';
      })() ? 'جمع اقساط باید با مبلغ فروش برابر باشد.'
        : null}
    onRejectPrice={(row, reason) => reinquireFromWizard(row, reason)}
    onReinquire={row => void reinquireFromWizard(row)} onEditProduct={row => {
      const current = wizard;
      void persistWizardServer(current).then(saved => {
        if (!saved) return;
        const caseId = editingCase?.owner.caseId ?? submission.getSnapshot().case?.owner.caseId;
        setWizard(null);
        router.replace(partnerProductEditPath(current.intent.recoveryId, caseId, row.configurationRef.productRowId));
      });
    }} onEditProducts={() => {
      const current = wizard;
      void persistWizardServer(current).then(saved => {
        if (!saved) return;
        const caseId = editingCase?.owner.caseId ?? submission.getSnapshot().case?.owner.caseId;
        setWizard(null);
        router.replace(partnerProductEditPath(current.intent.recoveryId, caseId));
      });
    }} onSendConfirmation={async caseId => { const result = await sendPartnerConfirmation(caseId); assertSuccessfulSalesResult(result); }}
    onFinalize={async view => {
      finalizationFlight.current = true;
      wizardSavePending.current = null;
      try {
        // Finish any in-flight draft write before the commit consumes its lease.
        await wizardSaveFlight.current;
        const response = await finalizePartnerCase(view, Boolean(partnerRetailSummary(wizard.rows,
          wizard.intent.retailDiscount, wizard.serviceRows).loss));
        const destination = partnerFinalizedContractPath(response, view.owner.caseId);
        if (runtime) window.localStorage.removeItem(wizardDraftKey(runtime.actorId, wizard.intent.recoveryId));
        setWizard(null);
        persistRuntime(null);
        router.replace(destination);
      } catch (error) { finalizationFlight.current = false; throw error; }
    }}
    onCaseNumbered={caseId => {
      const created = submission.getSnapshot().case;
      if (created?.owner.caseId !== caseId) return;
      setEditingCase(created);
      retainPreparedCase(caseId);
      router.replace(`/dashboard/sales/contracts/create?caseId=${encodeURIComponent(caseId)}`);
    }}
    onOpenCase={async caseId => {
      const knownContractId = customerContractIds.current.get(caseId);
      if (knownContractId) { router.push(`/dashboard/sales/contracts/${encodeURIComponent(knownContractId)}`); return; }
      const response = await readCaseResponse(caseId);
      const parsed = PartnerCaseRuntimeResultSchema.safeParse(response.data?.data);
      const row = parsed.success ? parsed.data.cases.find(item => item.view.owner.caseId === caseId) : undefined;
      if (!row) throw new Error('Contract identity unavailable');
      router.push(row.customerContractId
        ? `/dashboard/sales/contracts/${encodeURIComponent(row.customerContractId)}`
        : `/dashboard/sales/contracts?caseId=${encodeURIComponent(caseId)}`);
    }} />;
  const inquiryWorkspace = runtime && <PartnerInquiryWorkspace actorId={runtime.actorId} inquiryId={runtime.inquiryId}
    queries={inquiryPorts.queries} commands={inquiryPorts.commands} recovery={{
      pending: () => readStored(inquiryPendingKey(runtime.actorId)),
      savePending: async command => window.localStorage.setItem(inquiryPendingKey(runtime.actorId), JSON.stringify(command)),
      clearPending: async () => window.localStorage.removeItem(inquiryPendingKey(runtime.actorId)),
    }} writable configuredRows={runtime.configuredRows} knownInquiryRows={runtime.knownInquiryRows}
    configuredRowLabels={Object.fromEntries(technicalDraft.rows.map(row => [
      row.productRowId, catalog.find(product => product.catalogItemId === row.catalogItemId)?.name ?? row.productRowId,
    ]))} configurationEditor={<p>مشخصات فنی ذخیره‌شده برای {runtime.saved.rows.length.toLocaleString('fa-IR')} ردیف</p>}
    onOpenInquiry={() => undefined} onCreateNewInquiry={() => void beginNewInquiry(context)}
    prepareSuccessor={async row => ({ rowId: `partner-inquiry-row-${crypto.randomUUID()}`, configuration: row.configurationRef })} />;
  if (runtime && mode === 'inquiry') return <div className="min-w-0 space-y-4">{inquiryWorkspace}
    {error && <ErpInlineState kind="error" title={error} />}</div>;
  if (mode === 'inquiry') return <section dir="rtl" className="mx-auto min-w-0 max-w-4xl space-y-5">
    <ErpPageHeading className="text-2xl font-bold">استعلام‌های قیمت</ErpPageHeading>
    <ErpInlineState kind="empty" title="استعلام جدید فقط از داخل پرونده شماره‌دار فروش همکار ایجاد می‌شود. برای حفظ مشتری، پروژه، نسخه محصول و تاریخچه قیمت‌گذاری، ابتدا ایجاد قرارداد را شروع کنید."
      action={{ label: 'ایجاد قرارداد فروش همکار', onClick: () => router.push('/dashboard/sales/contracts/create') }} />
    {error && <ErpInlineState kind="error" title={error} />}
  </section>;
  const saleStepIndex = partnerSaleEntrySteps.indexOf(saleStep);
  const openInitialInquiry = async () => {
    if (!technicalActionReady || !draftAccess || context?.kind !== 'PARTNER') return;
    await startInquiry(context, new Set(), true);
  };
  const advanceSale = () => {
    setError(null);
    if (saleStep === 'date' && !contractDate) { setError('تاریخ قرارداد را وارد کنید.'); return; }
    if (saleStep === 'customer' && !customerId) { setError('مشتری را انتخاب کنید.'); return; }
    if (saleStep === 'project' && !projectId) { setError('پروژه را انتخاب کنید.'); return; }
    if (saleStepIndex < partnerSaleEntrySteps.length - 1) {
      setSaleStep(partnerSaleEntrySteps[saleStepIndex + 1]); return;
    }
    // A corrected numbered Case is saved first. The price step then offers
    // an explicit per-row reinquiry; saving alone must not send a duty.
    if (editingCase && context?.kind === 'PARTNER') {
      void startInquiry(context, new Set(), true);
      return;
    }
    void openInitialInquiry();
  };
  return <ContractWizardFrame
    appearance={mode === 'sale' ? 'glass' : undefined}
    title="ایجاد قرارداد همکار"
    currentStep={saleStepIndex + 1}
    steps={partnerWizardPresentationSteps}
    notices={<div className="mb-4 space-y-3">
      {customerNotice && <ErpInlineState kind="success" title={customerNotice} />}
      {showPartnerContractConfigurationWarning(mode, contractConfigurationReady) && saleStep === 'products'
        && <ErpInlineState kind="stale" title="مشخصات و مقدار واقعی این قرارداد را تکمیل کنید." />}
      {!retailPricesReady && saleStep === 'products'
        && <ErpInlineState kind="stale" title="قیمت فروش به مشتری را برای همه محصولات وارد کنید." />}
      {error && <ErpInlineState kind="error" title={error} action={recoveryBlocked && draftAccess ? {
        label: recoveryTakeoverAllowed ? 'بررسی مالکیت پیش‌نویس' : 'تلاش مجدد',
        onClick: () => { if (recoveryTakeoverAllowed) void openDraftRecovery(context, true);
          else void reacquireDraftAccess(draftAccess).then(access => { if (access) setError(null); }); },
      } : undefined} />}
    </div>}
    navigation={{
      onPrevious: () => { setError(null); setSaleStep(partnerSaleEntrySteps[Math.max(0, saleStepIndex - 1)]); },
      onNext: advanceSale,
      loading: pending,
      canGoPrevious: !pending && saleStepIndex > 0,
      canGoNext: !pending && (saleStep !== 'products' || technicalActionReady),
      labels: { next: saleStep === 'products' ? 'ادامه و استعلام محصولات' : 'بعدی' }
    }}
  >
    <div className="space-y-4">
      {saleStep === 'date' && <ContractDateStepView creatorName={context.actorDisplayName}
        numberLabel="پیش‌نمایش شماره احتمالی قرارداد همکار"
        numberPreview={editingCase?.customerContractNumber ?? context.contractNumberPreview ?? '—'}
        dateControl={<PersianCalendarComponent valueFormat="gregorian" value={contractDate} onChange={value => {
          setContractDate(value); if (runtime) persistRuntime({ ...runtime, contractDate: value });
        }} className="w-full" />}
        numberNotice="شماره پس از ثبت موفق قرارداد تخصیص داده می‌شود." />}
      {saleStep === 'customer' && <ContractCustomerStepView
        customers={partnerCustomerOptions(context, customerSearchTerm)}
        selectedCustomer={selectedPartnerCustomer(context, customerId)}
        selectedCustomerId={customerId} searchTerm={customerSearchTerm} totalCount={context.customers.length}
        searchPlaceholder="جستجو با نام یا شماره تلفن"
        onSearchChange={setCustomerSearchTerm} onCreate={() => openSharedCustomerCreation(customerId)}
        onSelect={value => { const nextProjectId = context.projects.some(project =>
          project.id === projectId && project.customerId === value) ? projectId : '';
          setCustomerId(value); setProjectId(nextProjectId);
          if (runtime) persistRuntime({ ...runtime, customerId: value, projectId: nextProjectId }); }} />}
      {saleStep === 'project' && (() => { const selection = partnerProjectSelection(context, customerId); return <div className="space-y-4">
        <ContractProjectStepView customerName={selection.customerName}
          projects={selection.projects}
          selectedProjectId={projectId} onSelect={value => {
            setProjectId(value); if (runtime) persistRuntime({ ...runtime, projectId: value });
          }} onCreate={() => setShowProjectForm(true)} />
        <ErpSheet open={showProjectForm} onClose={() => setShowProjectForm(false)} title="افزودن آدرس پروژه"
          presentation="modal" pending={pending} footer={<div className="flex flex-wrap items-center gap-4"><ErpButton label="افزودن"
            disabled={pending || !projectFormValid}
            onClick={() => void createProject(context)} />
            <ErpButton label="انصراف" variant="ghost" disabled={pending} onClick={() => setShowProjectForm(false)} /></div>}>
          <CustomerProjectFormFields value={projectForm} errors={projectFormErrors}
            onChange={(field, value) => setProjectForm(current => ({ ...current, [field]: value }))} />
        </ErpSheet>
      </div>; })()}
      {saleStep === 'products' && <OperationMinimumContext.Provider value={partnerOperationMinimumState(technicalPreview, technicalOperations, technicalDraft.serviceRows, serviceCatalog)}>
        {catalogFreshAt && <p className="text-sm sds-text-secondary">آخرین دریافت کاتالوگ: {new Date(catalogFreshAt).toLocaleTimeString('fa-IR')}؛ {catalogDependenciesState === 'loading' ? 'در حال به‌روزرسانی' : catalogDependenciesState === 'error' ? 'به‌روزرسانی کامل نشد؛ اطلاعات قبلی حفظ شده است' : 'داده نمایشی تا ۶۰ ثانیه قابل استفاده مجدد است'}</p>}
        {catalogState === 'ready' && catalogDependenciesState === 'loading' &&
          <ErpInlineState kind="empty" title="در حال دریافت ابزار، پرداخت و خدمات" />}
        {catalogState === 'ready' && catalogDependenciesState === 'error' &&
          <ErpInlineState kind="error" title="دریافت ابزار، پرداخت یا خدمات انجام نشد."
            action={{ label: 'تلاش مجدد', onClick: () => setCatalogAttempt(attempt => attempt + 1) }} />}
        {searchParams.get('focusProductRowId') && runtime?.knownInquiryRows?.find(row =>
          row.configurationRef.productRowId === searchParams.get('focusProductRowId'))?.noteOrReason &&
          <ErpInlineState kind="stale" title={runtime.knownInquiryRows.find(row =>
            row.configurationRef.productRowId === searchParams.get('focusProductRowId'))!.noteOrReason!} />}
        <PartnerTechnicalDraftEditor draft={technicalDraft} products={technicalProducts} currentProducts={catalog}
          dependenciesReady={!recoveryBlocked && catalogDependenciesState === 'ready'}
          operations={technicalOperations}
          retailOperationCatalog={serviceCatalog}
          catalogState={catalogState} onRetryCatalog={() => setCatalogAttempt(attempt => attempt + 1)}
          sawKerfMeters={retainedCatalog?.sawKerfMeters ?? '0.003'}
          mandatoryDefaults={mandatoryDefaults}
          finalTotal={cartTotalComplete && cartTotal?.key === cartTotalKey ? cartTotal.total : undefined}
          onRetryTotal={cartTotalComplete && cartTotal?.key === cartTotalKey && cartTotal.failed
            ? () => setCartTotalAttempt(attempt => attempt + 1) : undefined}
          finalTotalStatus={!cartTotalComplete ? 'در انتظار تکمیل مشخصات و قیمت'
            : cartTotal?.key === cartTotalKey && cartTotal.failed ? 'محاسبه انجام نشد؛ دوباره تلاش کنید.' : 'در حال محاسبه'}
          preview={technicalPreview} focusProductRowId={searchParams.get('focusProductRowId') ?? undefined}
          onChange={next => setTechnicalDraft(repairPartnerTechnicalOperationIds(next))} />
        {catalogState === 'ready' && <PartnerStandaloneServiceEditor draft={technicalDraft} catalog={serviceCatalog} onChange={setTechnicalDraft} />}
      </OperationMinimumContext.Provider>}
      <ErpSheet open={initialInquiryOpen} onClose={() => setInitialInquiryOpen(false)} title="استعلام جدید"
        presentation="modal" pending={pending} footer={<div className="flex flex-wrap gap-2"><ErpButton
          label={initialInquiryMatches?.missingPricingSubjectIds.length === 0 ? 'ادامه با قیمت‌های معتبر' : 'ارسال ردیف‌های انتخاب‌شده'}
          disabled={pending || (Boolean(initialInquiryMatches?.missingPricingSubjectIds.length) && initialInquirySelection.size === 0)}
          onClick={() => void startInquiry(context, initialInquirySelection)} />
          <ErpButton label="ادامه بدون ارسال استعلام" variant="outline" disabled={pending}
            onClick={() => void startInquiry(context, new Set(), true)} /></div>}>
        <div className="space-y-3">
          {initialInquirySubjects.map(subject => { const reusable = initialInquiryMatches?.rows.find(match =>
            match.configurationRef.productRowId === subject.productRowId); return <ErpCard key={subject.productRowId} className="p-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <ErpCheckbox label={subject.label}
                checked={initialInquirySelection.has(subject.productRowId)} disabled={pending || Boolean(reusable)}
                onChange={event => setInitialInquirySelection(current => { const next = new Set(current);
                  if (event.target.checked) next.add(subject.productRowId); else next.delete(subject.productRowId); return next; })} />
              <ErpBadge tone={reusable ? 'success' : 'warning'}>{reusable ? 'استعلام معتبر' : 'استعلام ارسال نشده'}</ErpBadge>
            </div>
          </ErpCard>; })}
        </div>
      </ErpSheet>
    </div>
  </ContractWizardFrame>;
}
