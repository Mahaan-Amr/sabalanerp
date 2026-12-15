import { earliestDetailDate, selectSalesDetailPage, LEGACY_DETAIL_BATCH_SIZE } from './salesReportDetailQuery';
import { prisma } from '../lib/prisma';
import { AccountingRecordStatus, FinancialRecordKind, Prisma } from '@prisma/client';
import { rankBiSellers } from './biRecommendationService';
import * as partnerContracts from '@sabalanerp/partner-sales-contracts';
import { projectSabalanRevenue } from './partnerSales/reporting/revenue';
import { readPersistedPartnerEvents } from './partnerSales/events/persisted';
import { isOrdinaryCommercialFlow } from './ordinaryContractLifecycle';
import { tehranCivilDateKey, tehranDayBoundary } from './tehranBusinessCalendar';
import { assignedOrdinaryContractWhere } from './salesContractAccess';

const DAY = 86_400_000;
const REALIZED = new Set(['SIGNED', 'PRINTED']);
const PIPELINE = new Set(['PENDING_APPROVAL', 'APPROVED']);
const LOST = new Set(['CANCELLED', 'EXPIRED']);
export const isSalesPipelineContract = (contract: { status: string; commercialFlowVersion?: number; partnerKind?: string | null;
  partnerCaseId?: string | null; realizedAt?: Date | string | null }) => isOrdinaryCommercialFlow(contract as any)
  ? !contract.realizedAt && ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SIGNED'].includes(contract.status)
  : PIPELINE.has(contract.status);
const commercialStatusInfo: Record<string, { label: string; description: string }> = {
  DRAFT: { label: 'یادداشت', description: 'نسخه فعلی منتظر تأیید فروش و پذیرش مشتری است.' },
  PENDING_APPROVAL: { label: 'پیش نویس', description: 'فروش تأیید کرده و پذیرش مشتری باقی مانده است.' },
  APPROVED: { label: 'امضا شده', description: 'مشتری پذیرفته و تأیید فروش باقی مانده است.' },
  SIGNED: { label: 'قطعی', description: 'هر دو تأیید برای نسخه فعلی موجود است؛ تحقق فروش با اولین رکورد مالی ثبت می‌شود.' },
};

export type SalesReportAccess = {
  userId: string;
  role: string;
  departmentId?: string | null;
  canManage: boolean;
  canCompany: boolean;
  canOpenSalesSource?: boolean;
};

export type SalesReportQuery = {
  from?: unknown;
  to?: unknown;
  period?: unknown;
  departmentId?: unknown;
  sellerId?: unknown;
};

type AccountingRegisteredRecord = {
  id: string;
  kind: FinancialRecordKind;
  status: AccountingRecordStatus;
  amount: unknown;
  financiallyApprovedAt?: Date | string | null;
  metadata?: Prisma.JsonValue | null;
};

const recordMetadata = (value: Prisma.JsonValue | null | undefined): Record<string, unknown> => (
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
);

export const selectAccountingRegisteredRecord = (records: AccountingRegisteredRecord[]) => {
  const valid = records.filter((record) => (
    record.kind === FinancialRecordKind.INVOICE_CANDIDATE
    && (record.status === AccountingRecordStatus.ISSUED || record.status === AccountingRecordStatus.POSTED)
    && Boolean(record.financiallyApprovedAt)
  ));
  if (!valid.length) return { record: null, hasConflict: false, validLeafCount: 0 };

  const validIds = new Set(valid.map((record) => record.id));
  const supersededIds = new Set(valid.flatMap((record) => {
    const replacesRecordId = recordMetadata(record.metadata).replacesRecordId;
    return typeof replacesRecordId === 'string' && validIds.has(replacesRecordId) ? [replacesRecordId] : [];
  }));
  const leaves = valid.filter((record) => !supersededIds.has(record.id));
  const candidates = leaves.length ? leaves : valid;
  candidates.sort((left, right) => {
    const byApproval = new Date(right.financiallyApprovedAt!).getTime() - new Date(left.financiallyApprovedAt!).getTime();
    return byApproval || right.id.localeCompare(left.id);
  });
  return { record: candidates[0], hasConflict: candidates.length > 1, validLeafCount: candidates.length };
};

const n = (value: unknown) => {
  const parsed = Number(String(value ?? 0).replace(/,/g, ''));
  return Number.isFinite(parsed) ? parsed : 0;
};

const faDate = (date: Date) => new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
  timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit'
}).format(date);

const faDateTime = (date: Date) => new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
  timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
}).format(date);

const persianFormatter = new Intl.DateTimeFormat('en-US-u-ca-persian', {
  timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit',
});
const persianMonthLabel = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
  timeZone: 'Asia/Tehran', year: 'numeric', month: 'short',
});
const persianParts = (date: Date) => {
  const parts = persianFormatter.formatToParts(date);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value || 0);
  return { year: read('year'), month: read('month'), day: read('day') };
};

const civilDay = (date: Date) => new Date(tehranCivilDateKey(date) + 'T00:00:00.000Z');
const startDay = (date: Date) => tehranDayBoundary(civilDay(date));
const endDay = (date: Date) => new Date(tehranDayBoundary(new Date(civilDay(date).getTime() + DAY)).getTime() - 1);
const parseDate = (value: unknown) => {
  if (typeof value !== 'string' || !value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

// Use UTC noon as a stable sample within each Tehran civil date. Only the
// resulting boundary requires resolving the historical Tehran offset.
const startOfPersianMonthsAgo = (date: Date, monthsAgo: number) => {
  let day = civilDay(date).getTime() + DAY / 2;
  for (let month = 0; month <= monthsAgo; month++) {
    day -= (persianParts(new Date(day)).day - 1) * DAY;
    if (month < monthsAgo) day -= DAY;
  }
  return startDay(new Date(day));
};
const startOfPersianMonth = (date: Date) => startOfPersianMonthsAgo(date, 0);
const startOfPersianYear = (date: Date) => startOfPersianMonthsAgo(date, persianParts(date).month - 1);
const startOfPersianQuarter = (date: Date) => startOfPersianMonthsAgo(date, (persianParts(date).month - 1) % 3);

export const resolveSalesReportPeriod = (query: SalesReportQuery, now = new Date()) => {
  const requestedFrom = parseDate(query.from);
  const requestedTo = parseDate(query.to);
  let from = requestedFrom || startOfPersianMonth(now);
  let to = requestedTo || endDay(now);
  if (!requestedFrom || !requestedTo) {
    switch (String(query.period || 'month')) {
      case 'all': from = startDay(requestedTo || now); break;
      case 'today': from = startDay(now); break;
      case 'yesterday': from = tehranDayBoundary(new Date(civilDay(now).getTime() - DAY)); to = endDay(from); break;
      case 'week': from = tehranDayBoundary(new Date(civilDay(now).getTime() - 6 * DAY)); break;
      case 'quarter': from = startOfPersianQuarter(now); break;
      case 'year': from = startOfPersianYear(now); break;
      case 'last12': from = startOfPersianMonthsAgo(now, 11); break;
      case 'previousMonth': {
        const currentMonthStart = startOfPersianMonth(now);
        from = startOfPersianMonthsAgo(now, 1);
        to = endDay(new Date(currentMonthStart.getTime() - 1));
        break;
      }
      default: from = startOfPersianMonth(now);
    }
  }
  from = startDay(from);
  to = endDay(to);
  if (from > to) throw new Error('Invalid report period');
  const duration = civilDay(to).getTime() - civilDay(from).getTime() + DAY;
  const previousTo = new Date(from.getTime() - 1);
  const previousFrom = tehranDayBoundary(new Date(civilDay(from).getTime() - duration));
  return { from, to, previousFrom, previousTo };
};

export const resolveAllTimeSalesReportPeriod = (
  contracts: Array<{
    createdAt: Date | string;
    realizedAt?: Date | string | null;
    lostAt?: Date | string | null;
    reportingEvents?: Array<{ effectiveAt: Date | string }>;
  }>,
  now = new Date(),
) => {
  const earliestTime = contracts.reduce((earliest, contract) => {
    const candidates = [
      contract.createdAt,
      contract.realizedAt,
      contract.lostAt,
      ...(contract.reportingEvents || []).map((event) => event.effectiveAt),
    ].filter(Boolean).map((value) => new Date(value as Date | string).getTime());
    return Math.min(earliest, ...candidates);
  }, now.getTime());
  const from = Number.isFinite(earliestTime) ? startDay(new Date(earliestTime)) : startDay(now);
  return { from, to: endDay(now), previousFrom: from, previousTo: new Date(from.getTime() - 1) };
};

const inRange = (value: Date | string | null | undefined, from: Date, to: Date) => {
  if (!value) return false;
  const time = new Date(value).getTime();
  return time >= from.getTime() && time <= to.getTime();
};

const userName = (user: any) => `${user?.firstName || ''} ${user?.lastName || ''}`.trim() || user?.username || 'نامشخص';
const customerName = (customer: any) => `${customer?.firstName || ''} ${customer?.lastName || ''}`.trim() || customer?.companyName || 'نامشخص';

const statusInfo: Record<string, { label: string; bucket: string; description: string }> = {
  DRAFT: { label: 'پیش‌نویس', bucket: 'unfinished', description: 'قرارداد هنوز برای بررسی ارسال نشده و فروش قطعی نیست.' },
  PENDING_APPROVAL: { label: 'در انتظار تأیید', bucket: 'pipeline', description: 'قرارداد در صف بررسی است و هنوز فروش قطعی محسوب نمی‌شود.' },
  APPROVED: { label: 'تأییدشده', bucket: 'pipeline', description: 'قرارداد تأیید شده اما هنوز امضا یا چاپ تجاری نشده است.' },
  SIGNED: { label: 'امضاشده', bucket: 'realized', description: 'قرارداد امضا شده و فروش در تاریخ تحقق ثبت شده است.' },
  PRINTED: { label: 'چاپ‌شده', bucket: 'realized', description: 'نسخه تجاری چاپ شده و فروش قطعی است.' },
  CANCELLED: { label: 'لغوشده', bucket: 'lost', description: 'قرارداد لغو شده است؛ لغو فروش قطعی به‌صورت تعدیل منفی ثبت می‌شود.' },
  EXPIRED: { label: 'منقضی‌شده', bucket: 'lost', description: 'مهلت قرارداد بدون تحقق فروش پایان یافته است.' }
};

export const buildSalesReportScope = (access: SalesReportAccess, query: SalesReportQuery) => {
  const requestedDepartment = typeof query.departmentId === 'string' && query.departmentId ? query.departmentId : null;
  const requestedSeller = typeof query.sellerId === 'string' && query.sellerId ? query.sellerId : null;
  if (!access.canManage && requestedSeller && requestedSeller !== access.userId) throw new Error('Seller scope is not permitted');
  const departmentId = access.canCompany ? requestedDepartment : access.departmentId || '__no_department__';
  const sellerId = access.canManage ? requestedSeller : access.userId;
  return {
    departmentId,
    sellerId,
    mode: access.canCompany ? (departmentId ? 'department' : 'company') : access.canManage ? 'department' : 'personal',
    canManage: access.canManage,
    canCompany: access.canCompany
  };
};

export const validateSalesReportScope = async (access: SalesReportAccess, query: SalesReportQuery, db: Prisma.TransactionClient = prisma) => {
  const scope = buildSalesReportScope(access, query);
  const requestedDepartment = typeof query.departmentId === 'string' && query.departmentId ? query.departmentId : null;
  const requestedSeller = typeof query.sellerId === 'string' && query.sellerId ? query.sellerId : null;

  if (requestedDepartment && !access.canCompany && requestedDepartment !== access.departmentId) {
    throw new Error('Department scope is not permitted');
  }
  if (requestedDepartment && access.canCompany) {
    const department = await db.department.findUnique({ where: { id: requestedDepartment }, select: { id: true } });
    if (!department) throw new Error('Department scope is not permitted');
  }
  if (requestedSeller) {
    const seller = await db.user.findUnique({
      where: { id: requestedSeller },
      select: { id: true, isActive: true, departmentId: true },
    });
    const requiredDepartment = scope.departmentId && scope.departmentId !== '__no_department__' ? scope.departmentId : null;
    const ownsDepartmentContract = seller?.isActive && requiredDepartment && seller.departmentId !== requiredDepartment
      ? await db.salesContract.findFirst({ where: { departmentId: requiredDepartment,
        ...assignedOrdinaryContractWhere(seller.id) }, select: { id: true } }) : null;
    if (!seller?.isActive || (requiredDepartment && seller.departmentId !== requiredDepartment && !ownsDepartmentContract)) {
      throw new Error('Seller scope is not permitted');
    }
  }
  return scope;
};

export const buildSalesReportContractWhere = (
  access: SalesReportAccess,
  query: SalesReportQuery,
): Prisma.SalesContractWhereInput => {
  const scope = buildSalesReportScope(access, query);
  const departmentWhere: Prisma.SalesContractWhereInput = {
    ...(scope.departmentId ? { departmentId: scope.departmentId } : {}),
    ...(!access.canManage ? {
      OR: [
        { responsibleSellerId: access.userId },
        { realizedSellerId: access.userId },
        { createdBy: access.userId }
      ]
    } : {})
  };
  // Department totals stay with the contract's department. A personal report
  // also includes only that actor's explicitly assigned ordinary contracts.
  return !access.canCompany && scope.departmentId && (!access.canManage || scope.sellerId === access.userId)
    ? { OR: [departmentWhere, assignedOrdinaryContractWhere(access.userId)] }
    : departmentWhere;
};

export const buildSalesReportContractPartitions = (where: Prisma.SalesContractWhereInput): {
  ordinary: Prisma.SalesContractWhereInput; partner: Prisma.SalesContractWhereInput;
} => ({
  ordinary: { AND: [where, { OR: [{ partnerKind: null }, { partnerKind: { not: 'PARTNER_CUSTOMER' } }] }] },
  partner: { AND: [where, { partnerKind: 'PARTNER_CUSTOMER' }] },
});

export const projectPartnerRevenueForSales = (events: partnerContracts.PartnerEvent[], capturedAt: string) => {
  const revenue = projectSabalanRevenue(partnerContracts, events,
    { from: '1900-01-01', to: capturedAt.slice(0, 10), asOf: capturedAt });
  const realized = revenue.find(entry => entry.type === 'REALIZED');
  return realized ? { amount: realized.amount, events: revenue } : null;
};

type SalesHeadlineContract = {
  id: string;
  status: string;
  createdBy: string;
  responsibleSellerId: string;
  realizedSellerId?: string | null;
  lostAt?: Date | string | null;
  updatedAt: Date | string;
  reportingEvents: Array<{
    contractId: string;
    eventType: string;
    amount: unknown;
    sellerId?: string | null;
    effectiveAt: Date | string;
  }>;
};

export const buildRealizedSalesHeadline = ({
  contracts,
  sellerId,
  from,
  to,
}: {
  contracts: SalesHeadlineContract[];
  sellerId?: string | null;
  from?: Date;
  to?: Date;
}) => {
  const insidePeriod = (value: Date | string | null | undefined) => !from || !to || inRange(value, from, to);
  const metricContracts = sellerId
    ? contracts.filter((contract) => contract.responsibleSellerId === sellerId || contract.realizedSellerId === sellerId || contract.createdBy === sellerId)
    : contracts;
  const events = metricContracts.flatMap((contract) => contract.reportingEvents)
    .filter((event) => (!sellerId || event.sellerId === sellerId) && insidePeriod(event.effectiveAt));
  const originalRealized = events.filter((event) => event.eventType === 'REALIZED');
  const adjustments = events.filter((event) => event.eventType !== 'REALIZED');
  const realizedContractIds = new Set(originalRealized.map((event) => event.contractId));
  const lostContractIds = new Set(metricContracts
    .filter((contract) => LOST.has(contract.status)
      && insidePeriod(contract.lostAt || contract.updatedAt)
      && (!sellerId || contract.responsibleSellerId === sellerId))
    .map((contract) => contract.id));
  const grossRealized = originalRealized.reduce((sum, event) => sum + n(event.amount), 0);
  const adjustmentAmount = adjustments.reduce((sum, event) => sum + n(event.amount), 0);
  const netRealized = grossRealized + adjustmentAmount;
  const decidedCount = new Set([...realizedContractIds, ...lostContractIds]).size;

  return {
    grossRealized,
    adjustmentAmount,
    netRealized,
    realizedCount: realizedContractIds.size,
    averageRealizedValue: realizedContractIds.size ? Math.round(netRealized / realizedContractIds.size) : null,
    successRate: decidedCount ? Math.round((realizedContractIds.size / decidedCount) * 100) : null,
    originalRealized,
    adjustments,
    realizedContractIds,
  };
};

type SalesPipelineContract = {
  id: string;
  status: string;
  totalAmount: unknown;
  createdAt: Date | string;
  responsibleSellerId: string;
  commercialFlowVersion?: number;
  realizedAt?: Date | string | null;
  partnerKind?: string | null;
  partnerCaseId?: string | null;
};

export const buildSalesPipelineHeadline = ({
  contracts,
  sellerId,
  from,
  to,
}: {
  contracts: SalesPipelineContract[];
  sellerId?: string | null;
  from: Date;
  to: Date;
}) => {
  const activeContracts = contracts.filter((contract) =>
    isSalesPipelineContract(contract)
    && (!sellerId || contract.responsibleSellerId === sellerId));
  const createdInPeriod = activeContracts.filter((contract) =>
    inRange(contract.createdAt, from, to));

  return {
    activeValue: activeContracts.reduce((sum, contract) => sum + n(contract.totalAmount), 0),
    activeCount: activeContracts.length,
    createdInPeriodValue: createdInPeriod.reduce((sum, contract) => sum + n(contract.totalAmount), 0),
    createdInPeriodCount: createdInPeriod.length,
  };
};

const bucketKey = (date: Date, monthly: boolean) => {
  if (!monthly) return `tehran:${tehranCivilDateKey(date)}`;
  const { year, month } = persianParts(date);
  return `${year}-${String(month).padStart(2, '0')}`;
};

export const SALES_REPORT_SECTIONS = ['overview', 'customers', 'products', 'finance', 'delivery', 'sellers', 'accountingRegistered', 'metadata'] as const;
type SalesReportSection = typeof SALES_REPORT_SECTIONS[number];

export type SalesReportDrilldown =
  | { kind: 'contracts' | 'accountingUnassigned' | 'accountingConflict' }
  | { kind: 'trend' | 'customer' | 'product' | 'seller' | 'accountingSeller'; key: string }
  | { kind: 'status'; key: string; commercialFlowVersion: 0 | 1 };

type SalesReportPage = { page: number; pageSize: number };
type ReportView = 'full' | SalesReportSection;
const customerSelect = { firstName: true, lastName: true, companyName: true } as const;
const sellerSelect = { firstName: true, lastName: true, username: true } as const;
const contractDisplaySelect = {
  contractNumber: true,
  contractData: true,
  customer: { select: customerSelect },
  responsibleSeller: { select: sellerSelect },
  realizedSeller: { select: sellerSelect },
  wonCrmPotentialProject: { select: { title: true } },
} as const;
const contractMetricSelect = {
  id: true,
  customerId: true,
  status: true,
  commercialFlowVersion: true,
  partnerKind: true,
  partnerCaseId: true,
  responsibleSellerId: true,
  realizedSellerId: true,
  createdBy: true,
  createdAt: true,
  updatedAt: true,
  signedAt: true,
  realizedAt: true,
  realizedAmount: true,
  lostAt: true,
  totalAmount: true,
  reportingEvents: { select: { contractId: true, eventType: true, amount: true, effectiveAt: true, sellerId: true } },
} as const satisfies Prisma.SalesContractSelect;
const reportItemSelect = {
  productId: true,
  totalPrice: true,
  quantity: true,
  product: { select: { namePersian: true, name: true, code: true } },
} as const satisfies Prisma.ContractItemSelect;

type ContractMetric = Prisma.SalesContractGetPayload<{ select: typeof contractMetricSelect }>;
type ContractDisplay = Prisma.SalesContractGetPayload<{ select: typeof contractDisplaySelect }>;
type ReportItem = Prisma.ContractItemGetPayload<{ select: typeof reportItemSelect }>;
type ReportItemRow = Omit<ReportItem, 'product'> & { product?: ReportItem['product'] };
const isInStatusDistribution = (contract: ContractMetric, status: string, ordinary: boolean, period: { from: Date; to: Date }) =>
  isOrdinaryCommercialFlow(contract) === ordinary && contract.status === status && inRange(
    !ordinary && REALIZED.has(status) ? contract.realizedAt || contract.signedAt || contract.createdAt
      : LOST.has(status) ? contract.lostAt || contract.updatedAt
        : contract.createdAt,
    period.from, period.to,
  );

const contractTime = (contract: ContractMetric) => (contract.realizedAt || contract.lostAt || contract.createdAt).getTime();

const buildReportMetadata = (scope: ReturnType<typeof buildSalesReportScope>) => {
  const generatedAt = new Date();
  return {
    generatedAt: generatedAt.toISOString(),
    generatedAtLabel: faDateTime(generatedAt),
    currency: 'تومان',
    permissions: { canManage: scope.canManage, canCompany: scope.canCompany, canSelectSeller: scope.canManage, canViewSellerComparisons: scope.canManage },
    scope: {
      mode: scope.mode,
      departmentId: scope.departmentId === '__no_department__' ? null : scope.departmentId,
      sellerId: scope.sellerId,
      label: scope.mode === 'company' ? 'کل شرکت' : scope.mode === 'department' ? 'دپارتمان فروش' : 'قراردادهای خودم',
    },
  };
};

const toContractDetail = (contract: ContractMetric, display: ContractDisplay, access: SalesReportAccess,
  sellerId: string | null, productIds: string[]) => ({
  id: contract.id,
  customerId: contract.customerId,
  responsibleSellerId: contract.responsibleSellerId,
  realizedSellerId: contract.realizedSellerId,
  productIds,
  contractNumber: display.contractNumber,
  customer: customerName(display.customer),
  project: display.wonCrmPotentialProject?.title || recordMetadata(recordMetadata(display.contractData).project as Prisma.JsonValue).address || 'ثبت نشده',
  status: contract.status,
  commercialFlowVersion: contract.commercialFlowVersion,
  statusLabel: (isOrdinaryCommercialFlow(contract) ? commercialStatusInfo[contract.status]?.label : undefined) || statusInfo[contract.status]?.label || contract.status,
  statusDescription: (isOrdinaryCommercialFlow(contract) ? commercialStatusInfo[contract.status]?.description : undefined) || statusInfo[contract.status]?.description || '',
  amount: n(contract.totalAmount),
  responsibleSeller: userName(display.responsibleSeller),
  realizedSeller: display.realizedSeller ? userName(display.realizedSeller) : contract.realizedAt ? 'تخصیص‌نیافته قدیمی' : '—',
  createdAt: contract.createdAt,
  realizedAt: contract.realizedAt,
  lostAt: contract.lostAt,
  reportingEventDates: contract.reportingEvents.filter((event) => !sellerId || event.sellerId === sellerId).map((event) => event.effectiveAt),
  canOpenSource: Boolean(access.canOpenSalesSource),
});

const readSalesReport = async (access: SalesReportAccess, query: SalesReportQuery, view: ReportView) => {
  const full = view === 'full';
  const needsAccountingRegistered = full || view === 'accountingRegistered';
  const needsFinance = full || view === 'finance';
  const needsAccounting = needsFinance || needsAccountingRegistered;
  const needsLoading = full || view === 'delivery';
  const needsSellerRows = full || view === 'sellers';
  const needsCrm = full || view === 'sellers';
  const needsCustomer = view === 'customers' || needsAccountingRegistered;
  const needsItems = full || view === 'products';
  if ((view === 'sellers' || view === 'accountingRegistered') && !access.canManage) {
    throw new Error('Sales report view is not permitted');
  }
  const allTime = String(query.period || '') === 'all';
  let period = resolveSalesReportPeriod(query);
  const scope = await validateSalesReportScope(access, query);
  const where = buildSalesReportContractWhere(access, query);

  const reportEvents = full || allTime ? contractMetricSelect.reportingEvents : {
    ...contractMetricSelect.reportingEvents,
    where: {
      effectiveAt: {
        gte: view === 'overview' || view === 'sellers' ? period.previousFrom : period.from,
        lte: period.to,
      },
    },
  };
  const select = {
    ...contractMetricSelect,
    reportingEvents: reportEvents,
    contractNumber: needsAccountingRegistered,
    contractData: full,
    customer: needsCustomer && { select: customerSelect },
    responsibleSeller: needsSellerRows && { select: sellerSelect },
    realizedSeller: needsAccountingRegistered && { select: sellerSelect },
    wonCrmPotentialProject: full && { select: { title: true } },
    items: needsItems && { where: { retiredAt: null }, select: reportItemSelect },
    deliveries: needsLoading && { select: { deliveryDate: true, status: true, customerConfirmation: true } },
    payments: needsFinance && { select: { status: true, totalAmount: true } },
  } as const satisfies Prisma.SalesContractSelect;
  const partitions = buildSalesReportContractPartitions(where);
  const [ordinaryContracts, partnerRows] = await Promise.all([
    prisma.salesContract.findMany({ where: partitions.ordinary, select }),
    prisma.salesContract.findMany({
      where: partitions.partner,
      select: {
        ...select,
        partnerCase: { select: { id: true, internalRecordId: true, events: { orderBy: { sequence: 'asc' },
          select: { id: true, type: true, caseRevision: true, integrityHash: true, evidence: true } } } },
      },
    }),
  ]);
  const capturedAt = new Date().toISOString();
  // A view can omit the items relation. When selected, Prisma returns reportItemSelect.
  type ReportContract = Omit<typeof ordinaryContracts[number], 'items'> & { items?: ReportItemRow[] };
  const contracts: ReportContract[] = [...ordinaryContracts, ...partnerRows.flatMap(row => {
    if (!row.partnerCase?.internalRecordId) throw new Error('Partner sales reporting root integrity conflict');
    if (row.commercialFlowVersion === 2) {
      if (!row.realizedAt) return [];
      return [{ ...row, totalAmount: row.realizedAmount ?? new Prisma.Decimal(0) }];
    }
    const publicEvents = readPersistedPartnerEvents({ ...row.partnerCase,
      internalRecordId: row.partnerCase.internalRecordId }, row.partnerCase.events);
    const projected = projectPartnerRevenueForSales(publicEvents, capturedAt);
    if (!projected) return [];
    return [{ ...row, totalAmount: new Prisma.Decimal(projected.amount),
      realizedAmount: new Prisma.Decimal(projected.amount),
      reportingEvents: projected.events.map(entry => ({ id: entry.sourceKey, contractId: row.id,
        eventType: entry.type, amount: new Prisma.Decimal(entry.amount), effectiveAt: new Date(`${entry.effectiveDate}T00:00:00.000Z`),
        sellerId: entry.sellerId })) }];
  })];

  if (allTime && !(parseDate(query.from) && parseDate(query.to))) {
    period = resolveAllTimeSalesReportPeriod(contracts, period.to);
  }

  const metricContracts = scope.sellerId
    ? contracts.filter((contract) => contract.responsibleSellerId === scope.sellerId || contract.realizedSellerId === scope.sellerId || contract.createdBy === scope.sellerId)
    : contracts;
  const eventInScope = (event: ContractMetric['reportingEvents'][number]) => !scope.sellerId || event.sellerId === scope.sellerId;
  const dateInPeriod = (date: Date | null) => inRange(date, period.from, period.to);
  const isReportDetail = (contract: ContractMetric) => isSalesPipelineContract(contract)
    || contract.reportingEvents.some((event) => eventInScope(event) && dateInPeriod(event.effectiveAt))
    || dateInPeriod(contract.createdAt) || dateInPeriod(contract.lostAt);
  const monthly = (period.to.getTime() - period.from.getTime()) / DAY > 62;

  const contractIds = contracts.map((contract) => contract.id);
  const crmProjectWhere = {
    isActive: true,
    ...(scope.sellerId
      ? { responsibleSellerId: scope.sellerId }
      : scope.departmentId
        ? { responsibleSeller: { departmentId: scope.departmentId } }
        : {}),
  };
  const [accountingEvidence, deliveryEvidence, crmEvidence] = await Promise.allSettled([
    needsAccounting && contractIds.length ? Promise.all([
      needsFinance ? prisma.accountingPaymentStatus.findMany({
        where: { contractId: { in: contractIds } },
        select: { contractId: true, status: true, amount: true, occurredAt: true, createdAt: true },
      }) : [],
      needsFinance ? prisma.accountingReceivable.findMany({
        where: { contractId: { in: contractIds } },
        select: { contractId: true, remainingAmount: true, dueDate: true, status: true },
      }) : [],
      prisma.accountingFinancialRecord.findMany({
        where: { contractId: { in: contractIds } },
        select: {
          id: true,
          contractId: true,
          kind: true,
          status: true,
          amount: true,
          financiallyApprovedAt: true,
          metadata: true,
        },
      }),
    ]) : Promise.resolve([[], [], []] as [never[], never[], never[]]),
    needsLoading && contractIds.length ? prisma.logisticsLoadingLine.findMany({
      where: { sourceContractId: { in: contractIds } },
      select: { sourceContractId: true, loading: { select: { id: true, status: true, securityVehicleMovements: {
        select: { direction: true, voidedAt: true },
      } } } }
    }) : Promise.resolve([] as never[]),
    needsCrm ? prisma.crmPotentialProject.findMany({
      where: crmProjectWhere,
      select: { responsibleSellerId: true, status: true, wonSalesContractId: true,
        nextActions: { select: { dueAt: true, completedAt: true, status: true } },
      },
    }) : [],
  ]);
  const [accountingPayments, receivables, financialRecords] = accountingEvidence.status === 'fulfilled'
    ? accountingEvidence.value
    : [[], [], []];
  const loadingLines = deliveryEvidence.status === 'fulfilled' ? deliveryEvidence.value : [];
  const crmProjects = crmEvidence.status === 'fulfilled' ? crmEvidence.value : [];

  const events = metricContracts.flatMap((contract) => contract.reportingEvents)
    .filter((event) => !scope.sellerId || event.sellerId === scope.sellerId);
  const currentEvents = events.filter((event) => inRange(event.effectiveAt, period.from, period.to));
  const previousEvents = allTime ? [] : events.filter((event) => inRange(event.effectiveAt, period.previousFrom, period.previousTo));
  const headline = buildRealizedSalesHeadline({ contracts, sellerId: scope.sellerId, from: period.from, to: period.to });
  const pipelineHeadline = buildSalesPipelineHeadline({
    contracts: metricContracts,
    sellerId: scope.sellerId,
    from: period.from,
    to: period.to,
  });
  const { grossRealized, adjustmentAmount, netRealized, realizedContractIds } = headline;
  const previousNet = previousEvents.reduce((sum, event) => sum + n(event.amount), 0);

  const pipelineContracts = metricContracts.filter((contract) => isSalesPipelineContract(contract) && inRange(contract.createdAt, period.from, period.to) && (!scope.sellerId || contract.responsibleSellerId === scope.sellerId));
  const lostContracts = metricContracts.filter((contract) => LOST.has(contract.status) && inRange(contract.lostAt || contract.updatedAt, period.from, period.to) && (!scope.sellerId || contract.responsibleSellerId === scope.sellerId));
  const createdContracts = metricContracts.filter((contract) => inRange(contract.createdAt, period.from, period.to) && (!scope.sellerId || contract.createdBy === scope.sellerId));
  const successRate = headline.successRate;

  const trendMap = new Map<string, { key: string; label: string; realized: number; adjustments: number; net: number; pipeline: number }>();
  let cursor = new Date(civilDay(period.from).getTime() + DAY / 2);
  const lastDay = civilDay(period.to).getTime() + DAY / 2;
  while (cursor.getTime() <= lastDay) {
    const key = bucketKey(cursor, monthly);
    if (!trendMap.has(key)) trendMap.set(key, { key, label: monthly ? persianMonthLabel.format(cursor) : faDate(cursor), realized: 0, adjustments: 0, net: 0, pipeline: 0 });
    const step = monthly ? Math.max(1, 30 - persianParts(cursor).day) : 1;
    cursor = new Date(cursor.getTime() + step * DAY);
  }
  currentEvents.forEach((event) => {
    const row = trendMap.get(bucketKey(event.effectiveAt, monthly));
    if (!row) return;
    if (event.eventType === 'REALIZED') row.realized += n(event.amount); else row.adjustments += n(event.amount);
    row.net += n(event.amount);
  });
  pipelineContracts.forEach((contract) => {
    const row = trendMap.get(bucketKey(contract.createdAt, monthly));
    if (row) row.pipeline += n(contract.totalAmount);
  });
  const trend = Array.from(trendMap.values()).reverse(); // oldest on the right in RTL charts

  const statusDistribution = Object.entries(statusInfo).flatMap(([status, info]) => {
    const groups = [false, true].map(ordinary => {
      const rows = metricContracts.filter((contract) => isInStatusDistribution(contract, status, ordinary, period));
      const presentation = ordinary ? commercialStatusInfo[status] || info : info;
      return { status, ...info, ...presentation, commercialFlowVersion: ordinary ? 1 : 0,
        count: rows.length, value: rows.reduce((sum, row) => sum + n(row.totalAmount), 0) };
    });
    return groups.filter(group => group.count > 0);
  });

  const receivedStatuses = new Set(['RECEIVED', 'RECONCILED']);
  const receivedInPeriod = accountingPayments.filter((payment) => receivedStatuses.has(payment.status) && inRange(payment.occurredAt || payment.createdAt, period.from, period.to));
  const receivedAmount = receivedInPeriod.reduce((sum, payment) => sum + n(payment.amount), 0);
  const receivableAmount = receivables.reduce((sum, row) => sum + n(row.remainingAmount), 0);
  const accountingCovered = new Set([
    ...accountingPayments.map((row) => row.contractId),
    ...receivables.map((row) => row.contractId),
    ...financialRecords.map((row) => row.contractId)
  ].filter(Boolean)).size;

  const accountingRegistered = (() => {
    if (!needsAccountingRegistered || accountingEvidence.status !== 'fulfilled') {
      return {
        available: false,
        rows: [],
        unassigned: null,
        details: [],
        contractCount: null,
        totalAmount: null,
        conflictCount: null,
      };
    }

    const recordsByContract = new Map<string, AccountingRegisteredRecord[]>();
    financialRecords.forEach((record: any) => {
      if (!record.contractId) return;
      const rows = recordsByContract.get(record.contractId) || [];
      rows.push(record);
      recordsByContract.set(record.contractId, rows);
    });

    const accountingDetails = contracts.flatMap((contract) => {
      if (scope.sellerId && contract.realizedSellerId !== scope.sellerId) return [];
      const selected = selectAccountingRegisteredRecord(recordsByContract.get(contract.id) || []);
      if (!selected.record || !inRange(selected.record.financiallyApprovedAt, period.from, period.to)) return [];
      return [{
        id: contract.id,
        contractNumber: contract.contractNumber,
        customer: customerName(contract.customer),
        sellerId: contract.realizedSellerId,
        sellerName: contract.realizedSeller ? userName(contract.realizedSeller) : 'فروشندهٔ قطعی تخصیص‌نیافته',
        financialRecordId: selected.record.id,
        financiallyApprovedAt: new Date(selected.record.financiallyApprovedAt!).toISOString(),
        amount: n(selected.record.amount),
        hasConflict: selected.hasConflict,
        validLeafCount: selected.validLeafCount,
        canOpenSource: Boolean(access.canOpenSalesSource),
      }];
    }).sort((left, right) => (
      new Date(right.financiallyApprovedAt).getTime() - new Date(left.financiallyApprovedAt).getTime()
      || right.contractNumber.localeCompare(left.contractNumber)
    ));

    const sellerRows = new Map<string, { id: string; name: string; contractCount: number; totalAmount: number }>();
    accountingDetails.forEach((detail) => {
      const id = detail.sellerId || 'legacy-unassigned';
      const row = sellerRows.get(id) || { id, name: detail.sellerName, contractCount: 0, totalAmount: 0 };
      row.contractCount += 1;
      row.totalAmount += detail.amount;
      sellerRows.set(id, row);
    });
    const unassigned = sellerRows.get('legacy-unassigned') || null;
    const rows = Array.from(sellerRows.values())
      .filter((row) => row.id !== 'legacy-unassigned')
      .sort((left, right) => (
        right.totalAmount - left.totalAmount
        || right.contractCount - left.contractCount
        || left.name.localeCompare(right.name, 'fa')
      ));

    return {
      available: true,
      rows,
      unassigned,
      details: accountingDetails,
      contractCount: accountingDetails.length,
      totalAmount: accountingDetails.reduce((sum, detail) => sum + detail.amount, 0),
      conflictCount: accountingDetails.filter((detail) => detail.hasConflict).length,
    };
  })();

  const loadingById = new Map<string, any>();
  loadingLines.forEach((line: any) => loadingById.set(line.loading.id, line.loading));
  const loadings = Array.from(loadingById.values());
  const finalizedLoadings = loadings.filter((loading) => loading.status === 'FINALIZED');
  const exitedLoadings = loadings.filter((loading) => loading.securityVehicleMovements.some((movement: any) => movement.direction === 'EXIT' && !movement.voidedAt));
  const now = new Date();
  const stalledBefore = new Date(now.getTime() - 30 * DAY);
  const activePipelineContracts = metricContracts.filter((contract) => isSalesPipelineContract(contract));
  const stalledPipelineContracts = activePipelineContracts.filter((contract) => contract.createdAt < stalledBefore);
  const overdueReceivableRows = receivables.filter((row) =>
    n(row.remainingAmount) > 0
    && row.dueDate < now
    && !['SETTLED', 'VOIDED'].includes(row.status));
  const overdueDeliveryRows = metricContracts.flatMap((contract) => (contract.deliveries || []))
    .filter((delivery) => delivery.deliveryDate < now && !['DELIVERED', 'CANCELLED'].includes(delivery.status));
  const dueSoonEnd = new Date(now.getTime() + 7 * DAY);
  const dueSoonDeliveryRows = metricContracts.flatMap((contract) => (contract.deliveries || []))
    .filter((delivery) => delivery.deliveryDate >= now && delivery.deliveryDate <= dueSoonEnd && !['DELIVERED', 'CANCELLED'].includes(delivery.status));
  const deliveredUnconfirmedRows = metricContracts.flatMap((contract) => (contract.deliveries || []))
    .filter((delivery) => delivery.status === 'DELIVERED' && !delivery.customerConfirmation);
  const contractsWithLoading = new Set(loadingLines.map((line) => line.sourceContractId).filter(Boolean));
  const promisedWithoutLoading = metricContracts.filter((contract) =>
    contract.deliveries?.some((delivery) => delivery.status !== 'CANCELLED')
    && !contractsWithLoading.has(contract.id));
  const finalizedWithoutExit = finalizedLoadings.filter((loading) =>
    !loading.securityVehicleMovements.some((movement: any) => movement.direction === 'EXIT' && !movement.voidedAt));
  const overdueFollowUps = crmProjects.flatMap((project) => project.nextActions)
    .filter((action) => action.dueAt < now && !action.completedAt && action.status !== 'انجام شده');
  const crmWonWithoutContract = crmProjects.filter((project) =>
    project.status === 'برنده شده' && !project.wonSalesContractId);

  const customerMap = new Map<string, any>();
  const productMap = new Map<string, any>();
  metricContracts.filter((contract) => realizedContractIds.has(contract.id)).forEach((contract) => {
    if (full || view === 'customers') {
      const customer = customerMap.get(contract.customerId) || { id: contract.customerId, name: customerName(contract.customer), value: 0, contracts: 0, firstRealizedAt: contract.realizedAt, allRealizedContracts: 0 };
      customer.value += n(contract.realizedAmount || contract.totalAmount);
      customer.contracts += 1;
      customerMap.set(contract.customerId, customer);
    }
    contract.items?.forEach((item) => {
      const key = item.productId;
      const definition = item.product;
      if (!definition) throw new Error('Sales report product integrity conflict');
      const product = productMap.get(key) || { id: key, name: definition.namePersian || definition.name, code: definition.code, value: 0, quantity: 0, contracts: new Set<string>() };
      product.value += n(item.totalPrice);
      product.quantity += n(item.quantity);
      product.contracts.add(contract.id);
      productMap.set(key, product);
    });
  });

  const sellerMap = new Map<string, any>();
  if (needsSellerRows && scope.canManage) {
    contracts.forEach((contract) => {
      const id = contract.responsibleSellerId;
      if (!sellerMap.has(id)) sellerMap.set(id, { id, name: userName(contract.responsibleSeller), createdCount: 0, createdValue: 0, pipelineCount: 0, pipelineValue: 0, stalledPipelineCount: 0, overdueFollowUpCount: 0, realizedCount: 0, realizedValue: 0, adjustments: 0, previousNetRealized: 0, lostCount: 0, lostValue: 0, discountAmount: 0 });
      const row = sellerMap.get(id);
      if (inRange(contract.createdAt, period.from, period.to) && contract.createdBy === id) { row.createdCount += 1; row.createdValue += n(contract.totalAmount); }
      if (isSalesPipelineContract(contract)) {
        row.pipelineCount += 1;
        row.pipelineValue += n(contract.totalAmount);
        if (contract.createdAt < stalledBefore) row.stalledPipelineCount += 1;
      }
      if (LOST.has(contract.status) && inRange(contract.lostAt || contract.updatedAt, period.from, period.to)) { row.lostCount += 1; row.lostValue += n(contract.totalAmount); }
    });
    currentEvents.forEach((event) => {
      const id = event.sellerId || 'legacy-unassigned';
      if (!sellerMap.has(id)) sellerMap.set(id, { id, name: id === 'legacy-unassigned' ? 'فروش قطعی تخصیص‌نیافته قدیمی' : 'نامشخص', createdCount: 0, createdValue: 0, pipelineCount: 0, pipelineValue: 0, stalledPipelineCount: 0, overdueFollowUpCount: 0, realizedCount: 0, realizedValue: 0, adjustments: 0, previousNetRealized: 0, lostCount: 0, lostValue: 0, discountAmount: 0 });
      const row = sellerMap.get(id);
      if (event.eventType === 'REALIZED') { row.realizedCount += 1; row.realizedValue += n(event.amount); } else row.adjustments += n(event.amount);
    });
    previousEvents.forEach((event) => {
      if (event.sellerId && sellerMap.has(event.sellerId)) sellerMap.get(event.sellerId).previousNetRealized += n(event.amount);
    });
    crmProjects.forEach((project) => {
      if (!sellerMap.has(project.responsibleSellerId)) return;
      sellerMap.get(project.responsibleSellerId).overdueFollowUpCount += project.nextActions
        .filter((action) => action.dueAt < now && !action.completedAt && action.status !== 'انجام شده').length;
    });
  }

  const pipelineIds = new Set(pipelineContracts.map(contract => contract.id));
  const details = full ? metricContracts.filter(isReportDetail)
    .sort((a, b) => contractTime(b) - contractTime(a))
    .map((contract) => ({
      ...toContractDetail(contract, contract, access, scope.sellerId, contract.items?.map((item) => item.productId) || []),
      trendKeys: [...new Set([
        ...contract.reportingEvents.filter(event => eventInScope(event) && dateInPeriod(event.effectiveAt))
          .map(event => bucketKey(event.effectiveAt, monthly)),
        ...(pipelineIds.has(contract.id) ? [bucketKey(contract.createdAt, monthly)] : []),
      ])],
    })) : [];

  const sellers = rankBiSellers(Array.from(sellerMap.values())
    .filter((row) => row.id !== 'legacy-unassigned')
    .map((row) => {
      const netRealized = row.realizedValue + row.adjustments;
      return {
        ...row,
        netRealized,
        averageRealizedValue: row.realizedCount ? Math.round(netRealized / row.realizedCount) : null,
        deteriorationPercent: allTime || row.previousNetRealized === 0
          ? null
          : Math.round(((netRealized - row.previousNetRealized) / Math.abs(row.previousNetRealized)) * 100),
        lossRate: row.lostCount + row.realizedCount
          ? Math.round((row.lostCount / (row.lostCount + row.realizedCount)) * 100)
          : null,
      };
    }));

  return { report: {
    ...buildReportMetadata(scope),
    sourceAvailability: {
      crm: crmEvidence.status === 'fulfilled',
      accounting: accountingEvidence.status === 'fulfilled',
      logistics: deliveryEvidence.status === 'fulfilled',
      security: deliveryEvidence.status === 'fulfilled',
    },
    riskEvidence: {
      overdueReceivables: {
        count: overdueReceivableRows.length,
        value: overdueReceivableRows.reduce((sum, row) => sum + n(row.remainingAmount), 0),
      },
      overdueDeliveries: { count: overdueDeliveryRows.length },
      overdueFollowUps: { count: overdueFollowUps.length },
      dueSoonDeliveries: { count: dueSoonDeliveryRows.length },
      stalledPipeline: {
        count: stalledPipelineContracts.length,
        value: stalledPipelineContracts.reduce((sum, contract) => sum + n(contract.totalAmount), 0),
      },
      promisedWithoutLoading: { count: promisedWithoutLoading.length },
      finalizedWithoutExit: { count: finalizedWithoutExit.length },
      crmWonWithoutContract: { count: crmWonWithoutContract.length },
    },
    period: {
      from: period.from.toISOString(), to: period.to.toISOString(),
      label: `${faDate(period.from)} تا ${faDate(period.to)}`,
      ...(!allTime ? {
        previousFrom: period.previousFrom.toISOString(),
        previousTo: period.previousTo.toISOString(),
        previousLabel: `${faDate(period.previousFrom)} تا ${faDate(period.previousTo)}`,
      } : {}),
    },
    cards: {
      grossRealized, adjustments: adjustmentAmount, netRealized,
      previousNetRealized: previousNet,
      growthPercent: allTime ? null : previousNet === 0 ? (netRealized === 0 ? null : 100) : Math.round(((netRealized - previousNet) / Math.abs(previousNet)) * 100),
      currentPipelineValue: pipelineHeadline.activeValue,
      currentPipelineCount: pipelineHeadline.activeCount,
      pipelineValue: pipelineHeadline.createdInPeriodValue,
      pipelineCount: pipelineHeadline.createdInPeriodCount,
      lostValue: lostContracts.reduce((sum, contract) => sum + n(contract.totalAmount), 0),
      lostCount: lostContracts.length,
      realizedCount: headline.realizedCount,
      averageRealizedValue: headline.averageRealizedValue,
      customerCount: new Set(contracts.filter((contract) => realizedContractIds.has(contract.id)).map((contract) => contract.customerId).filter(Boolean)).size,
      successRate
    },
    trend,
    statusDistribution,
    contracts: details,
    customers: Array.from(customerMap.values()).sort((a, b) => b.value - a.value),
    products: Array.from(productMap.values()).map((row) => ({ ...row, contracts: row.contracts.size })).sort((a, b) => b.value - a.value),
    finance: {
      plannedPaymentAmount: metricContracts.filter((contract) => realizedContractIds.has(contract.id)).flatMap((contract) => contract.payments || []).filter((payment) => payment.status !== 'CANCELLED').reduce((sum, payment) => sum + n(payment.totalAmount), 0),
      receivedAmount,
      receivableAmount,
      overdueAmount: overdueReceivableRows.reduce((sum, row) => sum + n(row.remainingAmount), 0),
      coverage: { coveredContracts: accountingCovered, totalContracts: contractIds.length },
      source: 'ACCOUNTING'
    },
    delivery: {
      promisedDeliveries: metricContracts.flatMap((contract) => (contract.deliveries || [])).filter((delivery) => inRange(delivery.deliveryDate, period.from, period.to)).length,
      dueSoonDeliveries: dueSoonDeliveryRows.length,
      overdueDeliveries: overdueDeliveryRows.length,
      deliveredUnconfirmed: deliveredUnconfirmedRows.length,
      finalizedLoadings: finalizedLoadings.length,
      exitedLoadings: exitedLoadings.length,
      coverage: { coveredContracts: new Set(loadingLines.map((line) => line.sourceContractId)).size, totalContracts: contractIds.length },
      sources: ['SALES', 'LOGISTICS', 'SECURITY']
    },
    sellers: scope.canManage ? sellers : [],
    legacyUnassigned: {
      count: currentEvents.filter((event) => event.eventType === 'REALIZED' && !event.sellerId).length,
      value: currentEvents.filter((event) => event.eventType === 'REALIZED' && !event.sellerId).reduce((sum, event) => sum + n(event.amount), 0)
    },
    accountingRegistered,
    created: { count: createdContracts.length, value: createdContracts.reduce((sum, contract) => sum + n(contract.totalAmount), 0) }
  } };
};

export const buildSalesReport = async (access: SalesReportAccess, query: SalesReportQuery) =>
  (await readSalesReport(access, query, 'full')).report!;

export const buildSalesReportSummary = async (access: SalesReportAccess, query: SalesReportQuery, section: SalesReportSection) => {
  if (section === 'metadata') {
    const metadata = buildReportMetadata(await validateSalesReportScope(access, query));
    const bounds = resolveSalesReportPeriod(query, new Date(metadata.generatedAt));
    // All-history metadata can freeze the end without loading the earliest authorized contract.
    return { ...metadata, period: {
      ...((query.period !== 'all' || parseDate(query.from)) && { from: bounds.from.toISOString() }),
      to: bounds.to.toISOString(),
    } };
  }
  const report = (await readSalesReport(access, query, section)).report!;
  const { generatedAt, generatedAtLabel, currency, permissions, scope, period } = report;
  const base = { generatedAt, generatedAtLabel, currency, permissions, scope, period };
  switch (section) {
    case 'overview':
      return { ...base, cards: report.cards, trend: report.trend, statusDistribution: report.statusDistribution };
    case 'accountingRegistered': {
      const { details: _details, ...accountingRegistered } = report.accountingRegistered;
      return { ...base, accountingRegistered };
    }
    case 'sellers':
      return { ...base, sellers: report.sellers, legacyUnassigned: report.legacyUnassigned };
    default:
      return { ...base, [section]: report[section] };
  }
};

// Project only a bounded cohort at a time. Each case must keep its own full
// public ledger while verifying correction identities and ownership.
async function legacyDetailBatch(db: Prisma.TransactionClient, where: Prisma.SalesContractWhereInput, capturedAt: string) {
  const rows = await db.salesContract.findMany({
    where: { AND: [where, { partnerKind: 'PARTNER_CUSTOMER', commercialFlowVersion: { not: 2 } }] },
    take: LEGACY_DETAIL_BATCH_SIZE, orderBy: { id: 'asc' }, select: { id: true, createdAt: true, realizedAt: true, lostAt: true,
      partnerCase: { select: { id: true, internalRecordId: true, events: { orderBy: { sequence: 'asc' },
        select: { id: true, type: true, caseRevision: true, integrityHash: true, evidence: true } } } } },
  });
  const ledgers = new Map<string, NonNullable<ReturnType<typeof projectPartnerRevenueForSales>>>();
  let first = Infinity;
  for (const { id, createdAt, realizedAt, lostAt, partnerCase } of rows) {
    if (!partnerCase?.internalRecordId) throw new Error('Partner sales reporting root integrity conflict');
    const events = readPersistedPartnerEvents({ id: partnerCase.id, internalRecordId: partnerCase.internalRecordId }, partnerCase.events);
    const ledger = projectPartnerRevenueForSales(events, capturedAt);
    if (!ledger) continue;
    ledgers.set(id, ledger);
    first = Math.min(first, createdAt.getTime(), realizedAt?.getTime() ?? Infinity, lostAt?.getTime() ?? Infinity);
    for (const event of ledger.events) first = Math.min(first, Date.parse(event.effectiveDate));
  }
  return { ledgers, first, after: rows.length === LEGACY_DETAIL_BATCH_SIZE ? rows[rows.length - 1].id : null };
}

function trendSelectionRange(period: ReturnType<typeof resolveSalesReportPeriod>, key: string) {
  const monthly = (period.to.getTime() - period.from.getTime()) / DAY > 62;
  if (!monthly && /^\d{4}-\d{2}-\d{2}$/.test(key)) {
    // Older daily chart links use UTC dates.
    const start = new Date(key + 'T00:00:00Z');
    if (!Number.isFinite(start.getTime()) || !start.toISOString().startsWith(key)) return null;
    const from = Math.max(start.getTime(), period.from.getTime());
    const end = Math.min(start.getTime() + DAY, period.to.getTime() + 1);
    return from < end ? { from: new Date(from), to: new Date(end - 1) } : null;
  }
  if (!(monthly ? /^\d{4}-\d{2}$/ : /^tehran:\d{4}-\d{2}-\d{2}$/).test(key)) return null;
  // Both key formats sort chronologically. Find their clipped UTC interval
  // without scanning days between the beginning of history and this bucket.
  const boundary = (after: boolean) => {
    let low = period.from.getTime();
    let high = period.to.getTime() + 1;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const value = bucketKey(new Date(mid), monthly);
      if (value < key || (after && value === key)) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  // A dashboard opened before the Persian-key change may still request an
  // earlier release's Gregorian month. Clip that historical key to its report.
  if (monthly && (key < bucketKey(period.from, true) || key > bucketKey(period.to, true))) {
    const [year, month] = key.split('-').map(Number);
    if (month < 1 || month > 12) return null;
    const from = Math.max(period.from.getTime(), new Date(year, month - 1, 1).getTime());
    const end = Math.min(period.to.getTime() + 1, new Date(year, month, 1).getTime());
    return from < end ? { from: new Date(from), to: new Date(end - 1) } : null;
  }
  const from = boundary(false);
  const end = boundary(true);
  return from < end ? { from: new Date(from), to: new Date(end - 1) } : null;
}

export const buildSalesReportPage = async (access: SalesReportAccess, query: SalesReportQuery,
  drilldown: SalesReportDrilldown, page: SalesReportPage, database?: Prisma.TransactionClient) => {
  if ((drilldown.kind === 'seller' || drilldown.kind.startsWith('accounting')) && !access.canManage) {
    throw new Error('Sales report view is not permitted');
  }
  const read = async (db: Prisma.TransactionClient) => {
    const scope = await validateSalesReportScope(access, query, db);
    const capturedAt = new Date().toISOString();
    const authorized = buildSalesReportContractWhere(access, query);
    const brokenPartner = await db.salesContract.findFirst({ where: { AND: [authorized, {
      partnerKind: 'PARTNER_CUSTOMER', OR: [{ partnerCase: null }, { partnerCase: { internalRecordId: null } }],
    }] }, select: { id: true } });
    if (brokenPartner) throw new Error('Partner sales reporting root integrity conflict');
    const readLedgers = async (ids: string[]) => (await legacyDetailBatch(db, { AND: [authorized, { id: { in: ids } }] }, capturedAt)).ledgers;
    let period = resolveSalesReportPeriod(query, new Date(capturedAt));
    if (query.period === 'all' && !(parseDate(query.from) && parseDate(query.to))) {
      let first = (await earliestDetailDate(db, access, scope))?.getTime() ?? Infinity;
      let after: string | null = null;
      do {
        const batch = await legacyDetailBatch(db, { AND: [authorized, after ? { id: { gt: after } } : {}] }, capturedAt);
        first = Math.min(first, batch.first);
        after = batch.after;
      } while (after);
      period = resolveAllTimeSalesReportPeriod(Number.isFinite(first) ? [{ createdAt: new Date(first) }] : [], period.to);
    }
    const trend = drilldown.kind === 'trend' ? trendSelectionRange(period, drilldown.key) : null;
    const { matches, ...pagination } = await selectSalesDetailPage(db, access, scope, period, trend, drilldown, page.page, page.pageSize, readLedgers);
    const ids = matches.map(row => row.id);
    const where = { ...authorized, id: { in: ids } };
    if (drilldown.kind.startsWith('accounting')) {
      const contracts = ids.length ? await db.salesContract.findMany({ where, select: { id: true, contractNumber: true,
        customer: { select: customerSelect }, realizedSellerId: true, realizedSeller: { select: sellerSelect } } }) : [];
      const byId = new Map(contracts.map(contract => [contract.id, contract]));
      const rows = matches.map(match => {
        const c = byId.get(match.id)!;
        return { id: c.id, contractNumber: c.contractNumber, customer: customerName(c.customer), sellerId: c.realizedSellerId,
          sellerName: c.realizedSeller ? userName(c.realizedSeller) : 'فروشندهٔ قطعی تخصیص‌نیافته',
          financialRecordId: match.invoiceId!, financiallyApprovedAt: match.stamp.toISOString(), amount: n(match.amount),
          hasConflict: match.validLeafCount! > 1, validLeafCount: match.validLeafCount!, canOpenSource: Boolean(access.canOpenSalesSource) };
      });
      return { ...pagination, rows };
    }
    const contracts = ids.length ? await db.salesContract.findMany({ where, select: {
      ...contractMetricSelect, ...contractDisplaySelect, reportingEvents: { ...contractMetricSelect.reportingEvents,
        where: { ...(query.period !== 'all' && { effectiveAt: { gte: period.from, lte: period.to } }), ...(scope.sellerId && { sellerId: scope.sellerId }) } },
    } }) : [];
    const legacyIds = contracts.filter(c => c.partnerKind === 'PARTNER_CUSTOMER' && c.commercialFlowVersion !== 2).map(c => c.id);
    const byId = new Map(contracts.map(contract => [contract.id, contract]));
    for (const c of contracts) {
      if (c.partnerKind === 'PARTNER_CUSTOMER' && c.commercialFlowVersion === 2) c.totalAmount = c.realizedAmount ?? new Prisma.Decimal(0);
    }
    for (let offset = 0; offset < legacyIds.length; offset += LEGACY_DETAIL_BATCH_SIZE) {
      const ledgers = await readLedgers(legacyIds.slice(offset, offset + LEGACY_DETAIL_BATCH_SIZE));
      for (const [id, ledger] of ledgers) {
        const c = byId.get(id)!;
        c.totalAmount = new Prisma.Decimal(ledger.amount);
        c.reportingEvents = ledger.events.map(event => ({ contractId: id, eventType: event.type, amount: new Prisma.Decimal(event.amount),
          effectiveAt: new Date(event.effectiveDate), sellerId: event.sellerId }));
      }
    }
    const rows = matches.map(match => {
      const c = byId.get(match.id)!;
      return { ...toContractDetail(c, c, access, scope.sellerId, []),
        ...(drilldown.kind === 'trend' && { trendEvents: c.reportingEvents.filter(e => trend && inRange(e.effectiveAt, trend.from, trend.to)
          && (!scope.sellerId || e.sellerId === scope.sellerId)).map(e => ({ eventType: e.eventType, effectiveAt: e.effectiveAt, amount: n(e.amount) })) }) };
    });
    return { ...pagination, rows };
  };
  return database ? read(database) : prisma.$transaction(read, { isolationLevel: 'RepeatableRead', timeout: 30000 });
};

export const salesReportSellerWhere = (departmentId?: string | null): Prisma.UserWhereInput => ({
  isActive: true,
  ...(departmentId ? { OR: [
    { departmentId },
    { responsibleSalesContracts: { some: { departmentId, partnerKind: null, partnerCaseId: null } } },
  ] } : {}),
});

export const getSalesReportSellers = async (access: SalesReportAccess, departmentId?: string | null) => {
  if (!access.canManage) return [];
  if (departmentId && !access.canCompany && departmentId !== access.departmentId) {
    throw new Error('Department scope is not permitted');
  }
  if (departmentId && access.canCompany) {
    const department = await prisma.department.findUnique({ where: { id: departmentId }, select: { id: true } });
    if (!department) throw new Error('Department scope is not permitted');
  }
  const targetDepartment = access.canCompany ? departmentId || undefined : access.departmentId || '__no_department__';
  return prisma.user.findMany({
    where: salesReportSellerWhere(targetDepartment),
    select: { id: true, firstName: true, lastName: true, username: true, departmentId: true },
    orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }]
  });
};
