import fs from 'fs';
import { Prisma } from '@prisma/client';
import { contractStatusLabel } from './contractStatusLabel';
import path from 'path';
import type { PartnerProductPrintDetails } from './partnerProductPrint';
import { WholesalePricingBreakdownSchema, type WholesalePricingBreakdown, type CustomerContractOutput } from '../../../packages/partner-sales-contracts';
import { parseCanonicalProductGraph, projectCanonicalRemainderConsumption,
  type CanonicalProjectedRemainderConsumption } from '@sabalanerp/contract-product-graph';

interface RenderableContract {
  id?: string;
  contractNumber?: string;
  title?: string;
  titlePersian?: string;
  status?: string;
  commercialFlowVersion?: number;
  partnerCommercialStatus?: string;
  partnerKind?: string | null;
  partnerCaseId?: string | null;
  totalAmount?: number | string | Prisma.Decimal | null;
  currency?: string | null;
  notes?: string | null;
  createdAt?: Date | string;
  updatedAt?: Date | string;
  signedAt?: Date | string | null;
  printedAt?: Date | string | null;
  contractData?: any;
  productGraphState?: { graph: unknown } | null;
  signatures?: any;
  customer?: any;
  department?: any;
  createdByUser?: any;
  approvedByUser?: any;
  signedByUser?: any;
  items?: any[];
  deliveries?: any[];
  payments?: any[];
}

interface NormalizedCut {
  dispatchHistoricalRate?: string | null;
  type: string;
  code?: string;
  meters: number;
  squareMeters?: number;
  rate: number;
  cost: number;
}

interface NormalizedService {
  dispatchHistoricalRate?: string | null;
  code?: string;
  sourceId?: string;
  category: string;
  name: string;
  selectedEdgesLabel?: string;
  amount: number;
  amountLabel: string;
  rateLabel: string;
  rateUnitLabel?: string;
  rate: number;
  cost: number;
}

interface NormalizedProductTool {
  dispatchHistoricalRate?: string | null;
  code?: string;
  sourceId?: string;
  name: string;
  selectedEdgesLabel?: string;
  amount: number;
  amountLabel: string;
  rate: number;
  rateLabel: string;
  rateUnitLabel?: string;
  cost: number;
}

interface NormalizedSourceMaterial {
  description: string;
  dimensionsOrAmount: string;
  quantityOrArea: string;
  presentsMaterialCharge?: boolean;
}

interface NormalizedLayerGeometryRow {
  description: string;
  lengthMeters: number;
  widthMeters: number;
  quantity: number;
  areaSquareMeters: number;
}

interface NormalizedLayerMaterialRow {
  code: string;
  description: string;
  lengthMeters: number;
  widthMeters: number;
  quantity: number;
  areaSquareMeters: number;
  rate: number;
  total: number;
  note?: string;
}

interface NormalizedLayerDetails {
  parentRowId: string;
  title: string;
  typeCode: string;
  billingUnit: 'set' | 'physicalPiece' | 'meter' | 'squareMeter';
  billingQuantity: number;
  billingRate: number;
  billingTotal: number;
  supplyNote: string;
  geometryRows: NormalizedLayerGeometryRow[];
  paidMaterialRows: NormalizedLayerMaterialRow[];
  freshMaterialRows: NormalizedLayerMaterialRow[];
  freshMandatoryPercentage: number;
  freshMandatoryAmount: number;
}

interface NormalizedProduct {
  partnerPrintDetails?: PartnerProductPrintDetails;
  frozenPricingBreakdown?: WholesalePricingBreakdown;
  billingUnit?: string;
  billingQuantity?: number;
  id: string;
  rowId: string;
  code: string;
  name: string;
  productTypeCode: string;
  productType: string;
  preparedKind: string;
  preparedUnit: string;
  preparedQuantity: number;
  stairPart: string;
  dimensions: string;
  quantity: number;
  squareMeters: number;
  unitPrice: number;
  originalTotalPrice: number;
  isMandatory: boolean;
  mandatoryPercentage: number;
  totalPrice: number;
  description: string;
  cuts: NormalizedCut[];
  services: NormalizedService[];
  tools: NormalizedProductTool[];
  layerSummary: string;
  finishingSummary: string;
  remainingSummary: string;
  sourceMaterialSummary: string;
  sourceMaterials: NormalizedSourceMaterial[];
  isLayer: boolean;
  isFromRemainingStone: boolean;
  layer?: NormalizedLayerDetails;
}

interface NormalizedStandaloneService {
  id: string;
  code: string;
  sourceType: string;
  title: string;
  description: string;
  unit: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
}

interface FlatProductRow {
  dispatchHistoricalRate?: string | null;
  dispatchHistoricalRateUnit?: string;
  groupKey?: string;
  indexLabel: string;
  code: string;
  description: string;
  note?: string;
  category: string;
  length: string;
  width: string;
  linearMeasurement: string;
  squareMeasurement: string;
  count: string;
  rate: string;
  total: string;
  className?: string;
  renderAsNoteRow?: boolean;
}

export type ContractPrintVariant = 'original' | 'summary' | 'accounting' | 'production' | 'workshop' | 'custom';

export type ContractPrintColumnKey =
  | 'index'
  | 'code'
  | 'description'
  | 'category'
  | 'length'
  | 'width'
  | 'linearMeasurement'
  | 'squareMeasurement'
  | 'measurement'
  | 'count'
  | 'rate'
  | 'total';

export type ContractCustomPrintOptions = {
  preset?: 'accounting' | 'workshop' | 'detailed' | 'summarized';
  productRowsMode?: 'detailed' | 'summarized';
  showCustomerSection?: boolean;
  showProductsSection?: boolean;
  showPrices?: boolean;
  showExplanatoryRows?: boolean;
  showDeliverySection?: boolean;
  showPaymentSection?: boolean;
  showTotals?: boolean;
  showNotes?: boolean;
  columns?: Partial<Record<ContractPrintColumnKey, boolean>>;
};

interface NormalizedDelivery {
  index: number;
  date: string;
  address: string;
  manager: string;
  receiver: string;
  notes: string;
  products: Array<{ name: string; quantity: number; amountLabel: string;
    code?: string; unit?: string; quantityText?: string }>;
}

interface NormalizedPayment {
  index: number;
  methodLabel: string;
  amount: number;
  statusLabel: string;
  paymentDate: string;
  checkNumber: string;
  checkOwnerName: string;
  handoverDate: string;
  notes: string;
  installments: Array<{
    index: number;
    amount: number;
    dueDate: string;
    status: string;
    notes: string;
  }>;
}

interface NormalizedFinancials {
  productsTotal: number;
  servicesTotal: number;
  cutsTotal: number;
  finishingTotal: number;
  discountAmount: number;
  discountPercent: number;
  discountBaseSubtotal: number;
  grandTotal: number;
  paymentTotal: number;
  extraPaymentAmount: number;
  extraPaymentReasonLabel: string;
  currency: string;
}

const EMPTY = '—';
const SELLER_ADDRESS = 'شیراز، بزرگراه دکتر حسابی، بعد از کوچه 46';
const COMPANY_PHONE = '071-91010900';
const DELIVERY_NOTE = 'برنامه تحویل با توجه به شرایط اجرایی و با هماهنگی خریدار، ممکن است تغییر یابد';
const PAYMENT_NOTE = 'در صورت عدم پرداخت، تأمین کالا به میزان وجوه پرداختی و مانده سفارش با نرخ روز خواهد بود';

const selectedEdgeLabels = (source: any): string => {
  const edges = source?.edges || source || {};
  if (edges?.perimeter) return 'محیط کامل';
  const labels = [
    edges?.front ? 'جلو' : '',
    edges?.back ? 'عقب' : '',
    edges?.left ? 'چپ' : '',
    edges?.right ? 'راست' : ''
  ].filter(Boolean);
  return labels.join('، ');
};

const withSelectedEdges = (name: string, selectedEdgesLabel?: string): string =>
  selectedEdgesLabel ? `${name} (${selectedEdgesLabel})` : name;

const isGeneratedCutTool = (tool: any): boolean => {
  const toolId = String(tool?.toolId || tool?.id || '');
  return toolId.startsWith('cut-cross-') || toolId.startsWith('cut-longitudinal-');
};

const normalizeAddOnKeyPart = (value: string | undefined): string =>
  String(value || '').replace(/\s+/g, ' ').trim();

const normalizeAddOnIdentity = (value: string | undefined): string =>
  normalizeAddOnKeyPart(value).toLocaleLowerCase('fa-IR');

const edgeToolDedupeKey = (item: { name: string; selectedEdgesLabel?: string }): string => {
  const name = normalizeAddOnKeyPart(item.name);
  const selectedEdgesLabel = normalizeAddOnKeyPart(item.selectedEdgesLabel);
  return name && selectedEdgesLabel ? `${name}::${selectedEdgesLabel}` : '';
};

const firstText = (...values: unknown[]): string => {
  for (const value of values) {
    if (value === null || value === undefined) continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return '';
};

const publicAssetPath = (...segments: string[]): string => {
  const candidates = [
    process.env.SABALAN_LOGO_PATH || '',
    path.resolve(process.cwd(), 'public', ...segments),
    path.resolve(process.cwd(), 'backend', 'public', ...segments),
    path.resolve(process.cwd(), '..', 'backend', 'public', ...segments),
    path.resolve(process.cwd(), '..', 'frontend', 'public', ...segments),
    path.resolve(process.cwd(), 'frontend', 'public', ...segments)
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0];
};

const fileToDataUri = (filePath: string, mimeType: string): string => {
  if (!fs.existsSync(filePath)) return '';
  return `data:${mimeType};base64,${fs.readFileSync(filePath).toString('base64')}`;
};

const logoUrl = fileToDataUri(publicAssetPath('brand', 'sabalan-logo.jpg'), 'image/jpeg');
const yekanRegularUrl = fileToDataUri(publicAssetPath('yekan-bakh', 'YekanBakh-Regular.woff2'), 'font/woff2');
const yekanSemiBoldUrl = fileToDataUri(publicAssetPath('yekan-bakh', 'YekanBakh-SemiBold.woff2'), 'font/woff2');
const yekanBoldUrl = fileToDataUri(publicAssetPath('yekan-bakh', 'YekanBakh-Bold.woff2'), 'font/woff2');

export const renderYekanFontFaces = (): string => `
  @font-face {
    font-family: 'Yekan Bakh';
    src: url('${escapeHtml(yekanRegularUrl, { localizeDigits: false })}') format('woff2');
    font-weight: 400;
    font-style: normal;
    font-display: swap;
  }

  @font-face {
    font-family: 'Yekan Bakh';
    src: url('${escapeHtml(yekanSemiBoldUrl, { localizeDigits: false })}') format('woff2');
    font-weight: 600;
    font-style: normal;
    font-display: swap;
  }

  @font-face {
    font-family: 'Yekan Bakh';
    src: url('${escapeHtml(yekanBoldUrl, { localizeDigits: false })}') format('woff2');
    font-weight: 700;
    font-style: normal;
    font-display: swap;
  }
`;

export const getPrintTemplateLogoDataUri = (): string => logoUrl;

const toFaDigits = (value: string): string =>
  value.replace(/\d/g, (char) => '۰۱۲۳۴۵۶۷۸۹'[Number(char)]);

const escapeHtml = (
  value: unknown,
  options: { localizeDigits?: boolean } = {}
): string => {
  const input = value === null || value === undefined ? '' : String(value);
  const localizedInput = options.localizeDigits === false ? input : toFaDigits(input);
  return localizedInput
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
};

const normalizeDigits = (value: string): string => value
  .replace(/[\u06F0-\u06F9]/g, (digit) => String(digit.charCodeAt(0) - 0x06F0))
  .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
  .replace(/\u066B/g, '.')
  .replace(/[\u066C،]/g, ',');

const toNumber = (value: unknown): number => {
  const numeric = typeof value === 'string'
    ? Number(normalizeDigits(value).replace(/[,\s]/g, ''))
    : Number(value);
  return Number.isFinite(numeric) ? numeric : 0;
};

const toFaNumber = (value: unknown, fractionDigits = 0): string => {
  const numeric = toNumber(value);
  return new Intl.NumberFormat('fa-IR', {
    minimumFractionDigits: 0,
    maximumFractionDigits: fractionDigits
  }).format(numeric);
};

const hasTextValue = (value: unknown): boolean => {
  if (value === null || value === undefined) return false;
  const text = String(value).trim();
  return text.length > 0 && text !== EMPTY;
};

const formatAmount = (value: unknown, currency = 'تومان'): string => {
  return `${toFaNumber(value)} ${escapeHtml(currency || 'تومان')}`;
};

const formatMoneyNumber = (value: unknown): string => toFaNumber(value);

const shouldShowRialEquivalent = (currency = 'تومان'): boolean =>
  String(currency || '').trim() === 'تومان';

type PrintMoneyOptions = {
  unavailableMoneyLabel?: string;
  includeRialEquivalent?: boolean;
  displayInRials?: boolean;
  moneyFractionDigits?: number;
};

const convertToRials = (value: unknown, currency = 'تومان'): number =>
  shouldShowRialEquivalent(currency) ? toNumber(value) * 10 : toNumber(value);

const formatRialAmount = (value: unknown, currency = 'تومان'): string =>
  `${toFaNumber(convertToRials(value, currency))} ریال`;

const formatAccountingAmount = (value: unknown, currency = 'تومان'): string => {
  const base = formatAmount(value, currency);
  if (!shouldShowRialEquivalent(currency)) return base;
  return `${base}<br><span class="rial-equivalent">${toFaNumber(toNumber(value) * 10)} ریال</span>`;
};

const formatPrintAmount = (
  value: unknown,
  currency = 'تومان',
  options: PrintMoneyOptions = {}
): string => {
  if (options.unavailableMoneyLabel) return escapeHtml(options.unavailableMoneyLabel);
  if (options.displayInRials) return formatRialAmount(value, currency);
  return options.includeRialEquivalent
    ? formatAccountingAmount(value, currency)
    : formatAmount(value, currency);
};

const formatPrintMoneyCell = (
  value: unknown,
  currency = 'تومان',
  options: PrintMoneyOptions = {}
): string => {
  if (options.unavailableMoneyLabel) return escapeHtml(options.unavailableMoneyLabel);
  if (options.displayInRials) return formatRialAmount(value, currency);
  return options.includeRialEquivalent
    ? formatAccountingAmount(value, currency)
    : toFaNumber(value, options.moneyFractionDigits);
};

const formatPrintRate = (
  value: unknown,
  currency = 'تومان',
  unitLabel = '',
  options: PrintMoneyOptions = {}
): string => {
  const amount = formatPrintMoneyCell(value, currency, options);
  return unitLabel ? `${amount} / ${escapeHtml(unitLabel)}` : amount;
};

const getFinishingBase = (product: any): 'length' | 'squareMeters' => {
  const base = product?.finishingCalculationBase || product?.meta?.finishing?.calculationBase;
  return base === 'length' ? 'length' : 'squareMeters';
};

const getFinishingUnitLabel = (base: 'length' | 'squareMeters') =>
  base === 'length' ? 'متر طول' : 'متر مربع';

const getFinishingQuantity = (product: any, base: 'length' | 'squareMeters'): number => {
  const quantity =
    toNumber(product?.finishingQuantity) ||
    toNumber(product?.meta?.finishing?.quantity) ||
    toNumber(product?.finishingSquareMeters) ||
    toNumber(product?.meta?.finishing?.squareMeters);
  if (quantity > 0) return quantity;
  return base === 'squareMeters' ? toNumber(product?.squareMeters) : 0;
};

const getFinishingUnitPrice = (product: any): number =>
  toNumber(product?.finishingUnitPrice) ||
  toNumber(product?.meta?.finishing?.unitPrice) ||
  toNumber(product?.finishingPricePerSquareMeter) ||
  toNumber(product?.meta?.finishing?.pricePerSquareMeter);

const getFinishingAmountLabel = (product: any): string => {
  const base = getFinishingBase(product);
  const unitLabel = getFinishingUnitLabel(base);
  const quantity = getFinishingQuantity(product, base);
  return `${toFaNumber(quantity, 4)} ${unitLabel}`;
};

const cleanDimensionValue = (value: string): string => value
  .replace(/^[\s:：-]+/, '')
  .replace(/[\s،,؛;|×xX-]+$/, '')
  .trim();

const formatMeterDimension = (value: string): string => {
  const normalized = normalizeDigits(String(value || '').trim());
  const numericMatch = normalized.match(/-?\d+(?:\.\d+)?/);
  if (!numericMatch) return cleanDimensionValue(value);
  const numeric = toNumber(numericMatch[0]);
  if (numeric <= 0) return '';
  const isCentimeter = /cm|سانتی|سانتیمتر|سانتی‌متر/i.test(normalized);
  return toFaNumber(isCentimeter ? numeric / 100 : numeric, 4);
};

const splitDimensionColumns = (value: string): Pick<FlatProductRow, 'length' | 'width'> => {
  const text = String(value || '').trim();
  if (!text || text === EMPTY) return { length: '', width: '' };

  const lengthMatch = text.match(/طول\s*:?\s*([^،,؛;|×xX-]+)/);
  const widthMatch = text.match(/عرض\s*:?\s*([^،,؛;|×xX-]+)/);
  const length = lengthMatch?.[1] ? formatMeterDimension(lengthMatch[1]) : '';
  const width = widthMatch?.[1] ? formatMeterDimension(widthMatch[1]) : '';

  if (length || width) {
    return { length, width };
  }

  return { length: formatMeterDimension(text), width: '' };
};

const formatDate = (value: unknown): string => {
  if (!value) return EMPTY;
  const raw = String(value);
  if (raw.includes('/')) return escapeHtml(raw);
  const date = value instanceof Date ? value : new Date(raw);
  if (Number.isNaN(date.getTime())) return escapeHtml(raw);
  return date.toLocaleDateString('fa-IR');
};

const latinDigits = (value: string): string => value
  .replace(/[۰-۹]/g, (char) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(char)))
  .replace(/[٠-٩]/g, (char) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(char)));

const formatPersianDate = (value: unknown): string => {
  if (!value) return EMPTY;
  const raw = String(value).trim();
  if (!raw) return EMPTY;

  const persianDateLike = latinDigits(raw).match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (persianDateLike) {
    const parts = persianDateLike.slice(1).map((part) => Number(part.trim()));
    if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) return EMPTY;
    const [year, month, day] = parts;
    if (year < 1000 || month < 1 || month > 12 || day < 1 || day > 31) return EMPTY;
    return toFaDigits(`${String(year).padStart(4, '0')}/${String(month).padStart(2, '0')}/${String(day).padStart(2, '0')}`);
  }

  const date = value instanceof Date ? value : new Date(raw);
  if (Number.isNaN(date.getTime())) return EMPTY;
  const storedYear = date.getFullYear();
  if (storedYear >= 1300 && storedYear <= 1600) {
    return toFaDigits(`${String(storedYear).padStart(4, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`);
  }
  const parts = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;
  return year && month && day ? `${year}/${month}/${day}` : EMPTY;
};

const formatDateTime = (value: unknown, timeZone?: string): string => {
  if (!value) return EMPTY;
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return escapeHtml(value);
  return date.toLocaleString('fa-IR', timeZone ? { timeZone } : undefined);
};

const productTypeLabel = (value: unknown): string => {
  if (value === 'longitudinal') return 'طولی';
  if (value === 'stair') return 'پله';
  if (value === 'slab') return 'اسلب';
  if (value === 'prepared' || value === 'volumetric') return 'کیوبیک و قطعات آماده';
  return EMPTY;
};

const cutTypeLabel = (cut: any): string => {
  if (cut?.label) return String(cut.label);
  if (cut?.type === 'vertical') return 'برش قائم';
  if (cut?.type === 'cross' || cut?.orientation === 'cross') return 'برش عرضی';
  return 'برش طولی';
};

const preparedKindLabel = (value: unknown): string => {
  if (value === 'readyPiece') return 'قطعات آماده';
  return 'کیوبیک';
};

const preparedUnitLabel = (value: unknown): string => {
  if (value === 'ton') return 'تن';
  if (value === 'squareMeter') return 'متر مربع';
  return 'تعداد';
};

const isPreparedProductType = (value: unknown): boolean =>
  value === 'prepared' || value === 'volumetric' || value === 'کیوبیک و قطعات آماده';

const stairPartLabel = (value: unknown): string => {
  if (value === 'tread') return 'کف پله';
  if (value === 'riser') return 'خیز پله';
  if (value === 'landing') return 'پاگرد';
  return EMPTY;
};

const paymentMethodLabel = (value: unknown, cashType: unknown): string => {
  if (value === 'SELLER_CREDIT') return 'استفاده از اعتبار فروشنده';
  if (value === 'SPECIAL_CUSTOMER_CREDIT') return 'اعتباری مشتری خاص';
  if (value === 'CASH_CARD') return 'نقدی (کارت)';
  if (value === 'CASH_SHIBA') return 'نقدی (شبا)';
  if (value === 'CHECK') return 'چک';
  if (value === 'CUSTOMER_BALANCE') return 'استفاده از باقی مانده مشتری';
  if (value === 'CASH') {
    if (cashType === 'CARD') return 'نقدی (کارت)';
    return 'نقدی';
  }
  if (value === 'RECEIPT') return 'رسید';
  return EMPTY;
};

const paymentStatusLabel = (value: unknown): string => {
  if (value === 'PAID') return 'پرداخت شده';
  if (value === 'WILL_BE_PAID') return 'پرداخت خواهد شد';
  if (value === 'PENDING') return 'در انتظار';
  if (value === 'PARTIAL') return 'بخشی';
  if (value === 'COMPLETED') return 'تکمیل شده';
  if (value === 'CANCELLED') return 'لغو شده';
  return EMPTY;
};

const getCustomerPhone = (customer: any, contractData: any): string => {
  const phoneCandidates = [
    contractData?.customer?.homeNumber,
    contractData?.customer?.workNumber,
    contractData?.customer?.projectManagerNumber,
    customer?.homeNumber,
    customer?.workNumber,
    customer?.projectManagerNumber,
    customer?.phoneNumbers?.find((p: any) => p?.isPrimary)?.number,
    customer?.phoneNumbers?.[0]?.number,
    customer?.primaryContact?.mobile,
    customer?.primaryContact?.phone
  ];

  const phone = phoneCandidates.find((value) => typeof value === 'string' && value.trim());
  return phone ? String(phone).trim() : EMPTY;
};

const getSellerPhone = (createdByUser: any): string => {
  const phone = createdByUser?.profile?.phone;
  return typeof phone === 'string' && phone.trim() ? phone.trim() : EMPTY;
};

const getUserName = (user: any): string =>
  [user?.firstName, user?.lastName].filter(Boolean).join(' ') || user?.username || EMPTY;

const deliveryUnitLabel = (unit: unknown): string => {
  if (unit === 'meter' || unit === 'm') return 'متر طول';
  if (unit === 'squareMeter' || unit === 'm2') return 'متر مربع';
  if (unit === 'ton') return 'تن';
  if (unit === 'count' || unit === 'piece' || unit === 'physicalPiece') return 'عدد';
  if (unit === 'set') return 'دستگاه';
  return 'عدد';
};

const customerPaymentSubtypeLabel = (subtype: string): string => {
  const labels: Record<string, string> = { CARD: 'کارت', SHIBA: 'شبا', CASH: 'نقدی',
    BANK_TRANSFER: 'انتقال بانکی', CHECK: 'چک', CHEQUE: 'چک' };
  return labels[subtype] ?? (/^[\p{Script=Arabic}\s]+$/u.test(subtype) ? subtype : 'روش ثبت‌شده');
};

const inferDeliveryUnit = (product: NormalizedProduct | undefined, deliveryProduct: any): string => {
  if (deliveryProduct?.unit) return String(deliveryProduct.unit);
  if (isPreparedProductType(product?.productType)) {
    if (product?.preparedUnit === 'تن') return 'ton';
    if (product?.preparedUnit === 'متر مربع') return 'squareMeter';
    return 'count';
  }
  if (product?.productType === 'طولی') return 'meter';
  if (product?.productType === 'اسلب') return 'squareMeter';
  return 'count';
};

const formatDeliveryAmount = (
  deliveryProduct: any,
  product: NormalizedProduct | undefined,
  fallbackQuantity: unknown
): string => {
  const unit = inferDeliveryUnit(product, deliveryProduct);
  const amount = toNumber(deliveryProduct?.amount || deliveryProduct?.quantity || fallbackQuantity);
  const fractionDigits = unit === 'count' ? 0 : 4;
  return `${toFaNumber(amount, fractionDigits)} ${deliveryUnitLabel(unit)}`;
};

const lengthValueToMeters = (value: unknown, unit: unknown): number => {
  const numeric = toNumber(value);
  if (numeric <= 0) return 0;
  return unit === 'cm' ? numeric / 100 : numeric;
};

export const legacyCutMeters = (product: any, cut: any): number => {
  if (cut?.meters != null) return toNumber(cut.meters);
  if (product?.productType === 'longitudinal') {
    // Legacy length is consumed mother-stone length in cm, not billable cut
    // meters. Only this saved operation's own rate/amount can recover billing.
    const rate = toNumber(cut?.rate ?? cut?.cuttingCostPerMeter);
    const cost = toNumber(cut?.cost ?? cut?.cuttingCost);
    if (rate > 0 && cost > 0) return cost / rate;
    return toNumber(cut?.length) / 100;
  }
  return toNumber(cut?.length);
};

export const restoreLongitudinalCustomerRequest = (product: any): any => {
  const plan = product?.smartCutPlan;
  if (
    product?.productType !== 'longitudinal' ||
    !product?.smartCutDerivedQuantity ||
    !plan?.derivedQuantity ||
    toNumber(plan?.totalRequestedLengthM) <= 0
  ) {
    return product;
  }

  const requestedWidthCm = toNumber(plan?.requestedWidthCm);
  return {
    ...product,
    quantity: 0,
    length: product?.lengthUnit === 'cm'
      ? toNumber(plan.totalRequestedLengthM) * 100
      : toNumber(plan.totalRequestedLengthM),
    width: requestedWidthCm > 0
      ? (product?.widthUnit === 'm' ? requestedWidthCm / 100 : requestedWidthCm)
      : product?.width,
    squareMeters: toNumber(plan?.requestedAreaSqm) || toNumber(product?.squareMeters)
  };
};

const buildPhysicalProductionNote = (product: any): string => {
  if (product?.smartCutDerivedQuantity) return '';
  const pieces = Array.isArray(product?.smartCutPlan?.productionPieces)
    ? product.smartCutPlan.productionPieces
    : [];
  if (pieces.length === 0) return '';
  const breakdown = pieces.map((piece: any) =>
    `${toFaNumber(piece?.quantity, 0)} عدد × عرض ${toFaNumber(piece?.widthCm, 4)}cm × طول ${toFaNumber(piece?.lengthM, 4)}m`
  ).join('، ');
  const derivedLabel = product?.smartCutDerivedQuantity
    ? 'تعداد و طول قطعات توسط سیستم بهینه شده؛ '
    : product?.smartCutDerivedDimension
      ? `بعد ${product.smartCutDerivedDimension === 'width' ? 'عرض' : 'طول'} توسط سیستم محاسبه شده؛ `
      : '';
  return `${derivedLabel}خروجی فیزیکی تولید: ${breakdown}`;
};

const buildSourceMaterialRows = (
  product: any,
  consumption: readonly CanonicalProjectedRemainderConsumption[] = []
): NormalizedSourceMaterial[] => {
  if (consumption.length > 0) {
    return consumption.map(source => ({
      description: product?.stoneName || EMPTY,
      dimensionsOrAmount: `عرض ${toFaNumber(Number(source.widthMeters) * 100, 4)}cm × طول ${toFaNumber(source.lengthMeters, 4)}m`,
      quantityOrArea: `${toFaNumber(source.quantity, 0)} عدد، جمع ${toFaNumber(source.areaSquareMeters, 4)} متر مربع`,
      presentsMaterialCharge: true
    }));
  }
  const layerSourcePlan = product?.meta?.layerSourcePlan;
  if (product?.meta?.isLayer && layerSourcePlan) {
    const rows: NormalizedSourceMaterial[] = [];
    const alreadyPaidSets = toNumber(layerSourcePlan?.fromAlreadyPaidSets);
    const newSets = toNumber(layerSourcePlan?.fromNewSets);
    const sourceQuantity = toNumber(layerSourcePlan?.sourceStoneQuantity);
    const sourceAreaSqm = toNumber(layerSourcePlan?.sourceAreaSqm);
    const sourceWidthCm = toNumber(layerSourcePlan?.sourceWidthCm || product?.originalWidth);
    const sourceLengthM = toNumber(layerSourcePlan?.sourceLengthM || product?.originalLength);
    const kerfNote = layerSourcePlan?.sawKerfEnabled
      ? `، خوراک اره ${toFaNumber(layerSourcePlan?.sawKerfCm || 0.3, 1)}cm`
      : '';

    if (alreadyPaidSets > 0) {
      rows.push({
        description: 'لایه از سنگ قبلاً محاسبه‌شده',
        dimensionsOrAmount: 'بدون هزینه مجدد سنگ',
        quantityOrArea: `${toFaNumber(alreadyPaidSets, 4)} ست`
      });
    }
    if (newSets > 0) {
      rows.push({
        description: 'لایه از سنگ جدید',
        dimensionsOrAmount: `عرض ${toFaNumber(sourceWidthCm, 4)}cm × طول ${toFaNumber(sourceLengthM, 4)}m${kerfNote}`,
        quantityOrArea: `${toFaNumber(newSets, 4)} ست`
      });
    }
    if (sourceQuantity > 0 || sourceAreaSqm > 0) {
      rows.push({
        description: 'سنگ جدید مصرفی لایه',
        dimensionsOrAmount: `عرض ${toFaNumber(sourceWidthCm, 4)}cm × طول ${toFaNumber(sourceLengthM, 4)}m${kerfNote}`,
        quantityOrArea: `${toFaNumber(sourceQuantity, 0)} عدد، جمع ${toFaNumber(sourceAreaSqm, 4)} متر مربع`,
        presentsMaterialCharge: true
      });
    }
    return rows;
  }

  const smartCutPlan = product?.smartCutPlan || {};
  const sourceWidthCm = toNumber(smartCutPlan?.sourceWidthCm || product?.originalWidth);
  const productWidthCm = toNumber(product?.width);
  const stairMeta = product?.meta?.stair || {};
  const stairBaseStoneQuantity = toNumber(stairMeta?.baseStoneQuantity);
  const stairStandardLengthM = toNumber(stairMeta?.standardLength?.meters);
  const smartSourceQuantity = toNumber(smartCutPlan?.sourceBandsNeeded);
  const isSmartCut = Boolean(smartCutPlan?.enabled);
  const isStairSource = product?.productType === 'stair' && stairBaseStoneQuantity > 0;
  const isLegacySource =
    Boolean(product?.isCut) ||
    (productWidthCm > 0 && sourceWidthCm > productWidthCm);

  if (sourceWidthCm <= 0 || (!isSmartCut && !isStairSource && !isLegacySource)) {
    return [];
  }

  const sourceQuantity = isSmartCut
    ? Math.max(1, smartSourceQuantity || 1)
    : isStairSource
      ? Math.max(1, stairBaseStoneQuantity)
      : Math.max(1, toNumber(product?.quantity) || 1);
  const totalSourceLengthM = isSmartCut
    ? toNumber(smartCutPlan?.sourceLengthConsumedM)
    : 0;
  const sourceLengthM = isSmartCut && totalSourceLengthM > 0
    ? smartCutPlan.widthCut
      ? new Prisma.Decimal(smartCutPlan.widthCut.lengthNumerator).div(smartCutPlan.widthCut.divisor)
          .div(sourceQuantity).toDP(smartCutPlan.widthCut.rounding === 'width-ceil-v2' ? 3 : 2, Prisma.Decimal.ROUND_CEIL).toNumber()
      : totalSourceLengthM / sourceQuantity
    : (
        stairStandardLengthM ||
        lengthValueToMeters(product?.standardLengthValue, product?.standardLengthUnit) ||
        toNumber(product?.originalLength) ||
        toNumber(product?.actualLengthMeters)
      );

  if (sourceLengthM <= 0) {
    return [];
  }

  const totalAreaSqm = isSmartCut && toNumber(smartCutPlan?.consumedAreaSqm) > 0
    ? toNumber(smartCutPlan?.consumedAreaSqm)
    : (
        toNumber(stairMeta?.pricingSquareMeters) ||
        (sourceWidthCm / 100) * sourceLengthM * sourceQuantity
      );
  const kerfNote = product?.sawKerfEnabled
    ? `، خوراک اره ${toFaNumber(product?.sawKerfCm || 0.3, 1)}cm`
    : '';

  return [{
    description: product?.stoneName || product?.product?.namePersian || product?.product?.name || EMPTY,
    dimensionsOrAmount: `عرض ${toFaNumber(sourceWidthCm, 4)}cm × طول ${toFaNumber(sourceLengthM, 4)}m${kerfNote}`,
    quantityOrArea: `${toFaNumber(sourceQuantity, 0)} عدد، جمع ${toFaNumber(totalAreaSqm, 4)} متر مربع`,
    presentsMaterialCharge: true
  }];
};

const layerEdgeLabels: Record<string, string> = {
  front: 'جلو',
  back: 'عقب',
  left: 'چپ',
  right: 'راست'
};

const normalizedLayerEdges = (product: any): string[] => {
  const configured = product?.meta?.layerEdges || {};
  if (configured?.perimeter) return ['front', 'back', 'left', 'right'];
  const selected = Object.keys(layerEdgeLabels).filter(edge => Boolean(configured?.[edge]));
  if (selected.length > 0) return selected;
  const canonicalEdges = product?.meta?.layerSourcePlan?.canonicalInput?.targetSides;
  return Array.isArray(canonicalEdges)
    ? canonicalEdges.filter((edge: unknown): edge is string => typeof edge === 'string' && edge in layerEdgeLabels)
    : [];
};

const layerBillingUnit = (value: unknown): NormalizedLayerDetails['billingUnit'] => {
  if (value === 'physicalPiece' || value === 'meter' || value === 'squareMeter') return value;
  return 'set';
};

const aggregateLayerMaterialRows = (
  rows: NormalizedLayerMaterialRow[]
): NormalizedLayerMaterialRow[] => {
  const groups = new Map<string, NormalizedLayerMaterialRow>();
  rows.forEach(row => {
    const key = [row.code, row.description, row.lengthMeters, row.widthMeters, row.rate, row.note || ''].join('|');
    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, { ...row });
      return;
    }
    existing.quantity += row.quantity;
    existing.areaSquareMeters += row.areaSquareMeters;
    existing.total += row.total;
  });
  return Array.from(groups.values());
};

const buildNormalizedLayerDetails = (
  product: any,
  parent: any
): NormalizedLayerDetails | undefined => {
  if (!product?.meta?.isLayer) return undefined;

  const info = product?.meta?.layerInfo || {};
  const sourcePlan = product?.meta?.layerSourcePlan || {};
  const canonicalInput = sourcePlan?.canonicalInput || {};
  const edges = normalizedLayerEdges(product);
  const edgeTitle = edges.map(edge => layerEdgeLabels[edge]).filter(Boolean).join(' و ') || EMPTY;
  const typeName = firstText(product?.meta?.layerType?.name, product?.layerTypeName, canonicalInput?.layerTitle, EMPTY);
  const parentPart = stairPartLabel(info?.parentPartType || parent?.stairPartType || product?.stairPartType);
  const setQuantity = toNumber(info?.layerSetQuantity || product?.quantity);
  const physicalPieceQuantity = toNumber(info?.physicalPieceQuantity) || setQuantity * Math.max(edges.length, 1);
  const billingUnit = layerBillingUnit(
    info?.calculationUnit || product?.layerTypeCalculationUnit || canonicalInput?.layerUnit
  );
  const billingQuantity = toNumber(info?.pricingQuantity) || (
    billingUnit === 'physicalPiece' ? physicalPieceQuantity
      : billingUnit === 'meter' ? toNumber(product?.linearMeters)
        : billingUnit === 'squareMeter' ? toNumber(product?.squareMeters)
          : setQuantity
  );
  const billingRate = toNumber(
    info?.manualRateToman || product?.meta?.layerType?.pricePerLayer || product?.layerTypePrice || canonicalInput?.layerRateToman
  );
  const billingTotal = toNumber(product?.meta?.layerType?.totalCost) || billingQuantity * billingRate;
  const parentRowId = firstText(product?.parentProductRowId, info?.parentProductRowId, canonicalInput?.parentProductRowId);

  const parentLengthMeters = lengthValueToMeters(parent?.length, parent?.lengthUnit);
  const parentWidthMeters = lengthValueToMeters(parent?.width, parent?.widthUnit);
  const layerWidthMeters = lengthValueToMeters(product?.width, product?.widthUnit);
  const rawGeometryRows: NormalizedLayerGeometryRow[] = edges.map(edge => {
    const lengthMeters = edge === 'front' || edge === 'back' ? parentLengthMeters : parentWidthMeters;
    return {
      description: `نوار ${layerEdgeLabels[edge]}`,
      lengthMeters,
      widthMeters: layerWidthMeters,
      quantity: setQuantity,
      areaSquareMeters: lengthMeters * layerWidthMeters * setQuantity
    };
  });
  const geometryGroups = new Map<string, NormalizedLayerGeometryRow>();
  rawGeometryRows.forEach(row => {
    const key = `${row.lengthMeters}|${row.widthMeters}|${row.quantity}`;
    const existing = geometryGroups.get(key);
    if (!existing) {
      geometryGroups.set(key, { ...row });
      return;
    }
    existing.description = `${existing.description} و ${row.description.replace(/^نوار\s*/, '')}`;
    existing.areaSquareMeters += row.areaSquareMeters;
  });
  const geometryRows = Array.from(geometryGroups.values());

  const parentCode = firstText(parent?.stoneCode, parent?.product?.code, product?.stoneCode, EMPTY);
  const parentName = firstText(parent?.stoneName, parent?.product?.namePersian, parent?.product?.name, product?.stoneName, EMPTY);
  const usedRemainingStones = Array.isArray(product?.usedRemainingStones) ? product.usedRemainingStones : [];
  const paidMaterialRows = aggregateLayerMaterialRows(usedRemainingStones.map((stone: any) => {
    const lengthMeters = lengthValueToMeters(stone?.length, stone?.lengthUnit || 'm');
    const widthMeters = lengthValueToMeters(stone?.width, stone?.widthUnit || 'cm');
    const quantity = Math.max(toNumber(stone?.quantity), 1);
    return {
      code: parentCode,
      description: 'سنگ مصرفی لایه — قبلاً در کف پله محاسبه شده',
      lengthMeters,
      widthMeters,
      quantity,
      areaSquareMeters: toNumber(stone?.squareMeters) || lengthMeters * widthMeters * quantity,
      rate: 0,
      total: 0,
      note: 'هزینه سنگ در محصول والد محاسبه شده است.'
    };
  }));

  const freshArea = toNumber(sourcePlan?.sourceAreaSqm);
  const fromNewSets = toNumber(sourcePlan?.fromNewSets);
  const hasFreshCharge = freshArea > 0 && toNumber(product?.originalTotalPrice) > 0 && fromNewSets >= 0;
  const source = canonicalInput?.source || {};
  const alternateStone = product?.meta?.layerAltStone || {};
  const mandatoryPercentage = toNumber(
    alternateStone?.mandatoryPercentage ||
    (source?.kind === 'parent-material' ? parent?.mandatoryPercentage : 0)
  );
  const effectiveMaterialTotal = hasFreshCharge ? toNumber(product?.originalTotalPrice) : 0;
  const effectiveRate = toNumber(
    source?.materialRateToman || product?.pricePerSquareMeter || alternateStone?.effectivePricePerSquareMeter
  );
  const baseRate = toNumber(alternateStone?.basePricePerSquareMeter) ||
    toNumber(source?.kind === 'parent-material' ? parent?.pricePerSquareMeter : 0) ||
    (mandatoryPercentage > 0 ? effectiveRate / (1 + mandatoryPercentage / 100) : effectiveRate);
  const baseMaterialTotal = hasFreshCharge
    ? Math.min(effectiveMaterialTotal, Math.round(freshArea * baseRate))
    : 0;
  const freshMandatoryAmount = Math.max(effectiveMaterialTotal - baseMaterialTotal, 0);
  const sourceRows = Array.isArray(source?.sourceRows) ? source.sourceRows : [];
  const consumedSources = Array.isArray(sourcePlan?.packingPlan?.consumedSources)
    ? sourcePlan.packingPlan.consumedSources : [];
  const consumedBySourceRow = new Map<string, number>();
  consumedSources.forEach((consumed: any) => {
    const batchId = String(consumed?.sourceBatchId || '');
    sourceRows.forEach((sourceRow: any) => {
      const sourceRowId = String(sourceRow?.sourceRowId || '');
      if (sourceRowId && batchId.endsWith(`:new:${sourceRowId}`)) {
        consumedBySourceRow.set(sourceRowId, (consumedBySourceRow.get(sourceRowId) || 0) + 1);
      }
    });
  });
  const freshMaterialName = firstText(alternateStone?.name, source?.stoneName, parentName, product?.stoneName, EMPTY);
  const freshMaterialCode = firstText(alternateStone?.code, source?.stoneCode, parentCode, product?.stoneCode, EMPTY);
  let freshMaterialRows: NormalizedLayerMaterialRow[] = [];
  if (hasFreshCharge) {
    const candidates = sourceRows.map((sourceRow: any) => {
      const sourceRowId = String(sourceRow?.sourceRowId || '');
      const quantity = consumedBySourceRow.size > 0
        ? toNumber(consumedBySourceRow.get(sourceRowId))
        : toNumber(sourceRow?.quantity);
      const lengthMeters = toNumber(sourceRow?.lengthMeters);
      const widthMeters = toNumber(sourceRow?.widthMeters);
      return {
        code: freshMaterialCode,
        description: `سنگ جدید مصرفی لایه — ${freshMaterialName}`,
        lengthMeters,
        widthMeters,
        quantity,
        areaSquareMeters: lengthMeters * widthMeters * quantity,
        rate: baseRate,
        total: 0
      };
    }).filter((row: NormalizedLayerMaterialRow) => row.quantity > 0);
    freshMaterialRows = aggregateLayerMaterialRows(candidates.length > 0 ? candidates : [{
      code: freshMaterialCode,
      description: `سنگ جدید مصرفی لایه — ${freshMaterialName}`,
      lengthMeters: toNumber(sourcePlan?.sourceLengthM),
      widthMeters: toNumber(sourcePlan?.sourceWidthCm) / 100,
      quantity: 0,
      areaSquareMeters: freshArea,
      rate: baseRate,
      total: 0
    }]);
    const candidateArea = freshMaterialRows.reduce((sum, row) => sum + row.areaSquareMeters, 0);
    freshMaterialRows.forEach((row, index) => {
      row.areaSquareMeters = candidateArea > 0
        ? freshArea * (row.areaSquareMeters / candidateArea)
        : index === 0 ? freshArea : 0;
      row.total = index === freshMaterialRows.length - 1
        ? baseMaterialTotal - freshMaterialRows.slice(0, index).reduce((sum, current) => sum + current.total, 0)
        : Math.round(row.areaSquareMeters * baseRate);
    });
  }

  const alreadyPaidSets = toNumber(sourcePlan?.fromAlreadyPaidSets);
  const supplyNote = alreadyPaidSets > 0 && freshArea > 0
    ? 'تأمین سنگ لایه: بخشی از باقی‌مانده محاسبه‌شده و بخش قابل‌پرداخت از سنگ جدید تأمین شده است.'
    : alreadyPaidSets > 0
      ? 'تأمین سنگ لایه: از باقی‌مانده محاسبه‌شده، بدون هزینه مجدد سنگ'
      : freshArea > 0
        ? 'تأمین سنگ لایه: از سنگ جدید قابل‌پرداخت'
        : '';

  return {
    parentRowId,
    title: `↳ لایه ${parentPart} — نوع ${typeName} — ${edgeTitle}`,
    typeCode: firstText(product?.meta?.layerType?.code, product?.layerTypeCode, EMPTY),
    billingUnit,
    billingQuantity,
    billingRate,
    billingTotal,
    supplyNote,
    geometryRows,
    paidMaterialRows,
    freshMaterialRows,
    freshMandatoryPercentage: mandatoryPercentage,
    freshMandatoryAmount
  };
};

const normalizeProducts = (
  contract: RenderableContract,
  lookups: {
    finishingCodeById?: Record<string, string>;
    subServiceById?: Record<string, {
      code: string;
      name: string;
      pricePerMeter: number;
      calculationBase: string;
    }>;
  } = {}
): NormalizedProduct[] => {
  const contractDataProducts = Array.isArray(contract.contractData?.products) ? contract.contractData.products : [];
  const relationItems = Array.isArray(contract.items) ? contract.items : [];
  const graph = contract.productGraphState ? parseCanonicalProductGraph(contract.productGraphState.graph) : undefined;
  const consumption = graph ? projectCanonicalRemainderConsumption(graph) : [];
  const canonicalRows = new Map(graph?.rows.map(row => [String(row.productRowId), row]));

  if (contractDataProducts.length > 0) {
    return contractDataProducts.map((savedProduct: any, index: number) => {
      const product = restoreLongitudinalCustomerRequest(savedProduct);
      const rowId = product?.productRowId || product?.rowId;
      const parentRowId = product?.parentProductRowId || product?.meta?.layerInfo?.parentProductRowId ||
        product?.meta?.layerSourcePlan?.canonicalInput?.parentProductRowId;
      const parentProduct = parentRowId
        ? contractDataProducts.find((candidate: any) =>
            (candidate?.productRowId || candidate?.rowId) === parentRowId)
        : undefined;
      const layer = buildNormalizedLayerDetails(product, parentProduct);
      const identityMatches = rowId ? relationItems.filter((item: any) =>
        (item?.productRowId || item?.rowId) === rowId) : [];
      const catalogMatches = relationItems.filter((item: any) =>
        !item?.productRowId && !item?.rowId && item?.productId === product?.productId &&
        (item?.stairPartType || null) === (product?.stairPartType || null));
      const sameCatalogProducts = contractDataProducts.filter((item: any) =>
        item?.productId === product?.productId &&
        (item?.stairPartType || null) === (product?.stairPartType || null));
      const relationItem = identityMatches.length === 1 ? identityMatches[0]
        : identityMatches.length === 0 && catalogMatches.length === 1 && sameCatalogProducts.length === 1
          ? catalogMatches[0] : undefined;

      const mandatoryCuttingPolicy = (
        Boolean(product?.isMandatory) && toNumber(product?.mandatoryPercentage) > 0
      ) || Boolean(product?.meta?.layerSourcePlan?.mandatoryCuttingPolicy);
      const savedRow = canonicalRows.get(rowId);
      const pricingLines = savedRow?.commercial.calculationSnapshot?.pricingLines;
      // The breakdown also stores physical costs. For an ordinary primary
      // stair, the saved pricing line establishes whether the cut was billed.
      const billedCrossCut = mandatoryCuttingPolicy && !layer && !contract.partnerKind && !contract.partnerCaseId &&
        savedRow?.productType === 'stair' && Array.isArray(pricingLines)
        ? pricingLines.find(line => line?.lineId === 'crossCutRateToman' && toNumber(line.amountToman) > 0)
        : undefined;
      const breakdown = Array.isArray(product?.cuttingBreakdown) ? product.cuttingBreakdown : [];
      const firstCrossIndex = billedCrossCut ? breakdown.findIndex((cut: any) => cut?.type === 'cross') : -1;
      const cutsFromBreakdown: NormalizedCut[] = breakdown.flatMap((cut: any, index: number) => {
        const cross = cut?.type === 'cross';
        if (billedCrossCut && cross && index !== firstCrossIndex) return [];
        const savedCharge = cross ? billedCrossCut : undefined;
        const waiveCharge = mandatoryCuttingPolicy && cross && !savedCharge;
        return [{
          type: cross ? 'برش عرضی' : 'برش طولی',
          dispatchHistoricalRate: cut?.dispatchHistoricalRate,
          code: firstText(cut?.code, cut?.sourceCode),
          meters: toNumber(savedCharge?.quantity ?? cut?.meters),
          rate: waiveCharge ? 0 : toNumber(savedCharge?.rateToman ?? cut?.rate),
          cost: waiveCharge ? 0 : toNumber(savedCharge?.amountToman ?? cut?.cost)
        }];
      });

      const canonicalUncut = product?.productType === 'longitudinal' &&
        product?.isCut === false && toNumber(product?.cuttingCost) === 0 &&
        product?.meta?.pricing?.authority === 'canonical-current-save' &&
        toNumber(product?.meta?.pricing?.cuttingCost) === 0;
      const cutsFromDetails: NormalizedCut[] = cutsFromBreakdown.length > 0 || canonicalUncut
        ? []
        : (!product?.smartCutDerivedQuantity && Array.isArray(product?.cutDetails)
          ? product.cutDetails.map((cut: any) => ({
              type: cutTypeLabel(cut),
              dispatchHistoricalRate: cut?.dispatchHistoricalRate,
              code: firstText(cut?.code, cut?.sourceCode),
              meters: legacyCutMeters(product, cut),
              rate: toNumber(cut?.rate || cut?.cuttingCostPerMeter),
              cost: toNumber(cut?.cost || cut?.cuttingCost)
            }))
          : []);

      // Physical packing cuts remain in the snapshot for production. They are
      // not the billing lines when the seller selected square-meter cutting.
      const squareMeterSlab = product?.productType === 'slab' && (
        product?.slabCuttingMode === 'perSquareMeter' ||
        (product?.slabCuttingMode == null && product?.slabPolicyInput?.cuttingPricingMethod === 'squareMeter')
      );
      let cuts = [...cutsFromBreakdown, ...cutsFromDetails];
      if (squareMeterSlab) {
        const verticalCuts = (Array.isArray(product?.cutDetails) ? product.cutDetails : [])
          .filter((cut: any) => cut?.type === 'vertical')
          .map((cut: any): NormalizedCut => ({
            type: cutTypeLabel(cut),
            dispatchHistoricalRate: cut?.dispatchHistoricalRate,
            code: firstText(cut?.code, cut?.sourceCode),
            meters: toNumber(cut?.meters ?? cut?.length),
            rate: toNumber(cut?.rate ?? cut?.cuttingCostPerMeter),
            cost: toNumber(cut?.cost ?? cut?.cuttingCost)
          }));
        const verticalCost = toNumber(product?.slabVerticalCutCost ??
          verticalCuts.reduce((sum: number, cut: NormalizedCut) => sum + cut.cost, 0));
        cuts = [{
          type: 'برش اسلب بر اساس مساحت',
          dispatchHistoricalRate: product?.dispatchHistoricalSlabCuttingRate,
          meters: 0,
          squareMeters: toNumber(product?.squareMeters),
          rate: toNumber(product?.slabCuttingPricePerSquareMeter ?? product?.slabPolicyInput?.squareMeterCutRateToman),
          // Preserve the saved charge; printing must not reprice the contract.
          cost: toNumber(product?.cuttingCost) - verticalCost
        }, ...verticalCuts];
      }

      const services: NormalizedService[] = [];
      (product?.appliedSubServices || []).forEach((service: any) => {
        const amount = toNumber(service?.meter);
        const subServiceId = firstText(service?.subServiceId, service?.subService?.id);
        const catalogSubService = subServiceId ? lookups.subServiceById?.[subServiceId] : undefined;
        const calculationBase = service?.calculationBase || catalogSubService?.calculationBase;
        const rate = toNumber(service?.subService?.pricePerMeter || catalogSubService?.pricePerMeter);
        const selectedEdgesLabel = selectedEdgeLabels(service);
        const rateUnitLabel = calculationBase === 'squareMeters' ? 'متر مربع' : calculationBase === 'count' ? 'عدد' : 'متر طول';
        services.push({
          code: firstText(service?.subService?.code, service?.code, service?.sourceCode, catalogSubService?.code),
          sourceId: subServiceId,
          dispatchHistoricalRate: service?.dispatchHistoricalRate,
          category: selectedEdgesLabel ? 'ابزار' : 'خدمات',
          name: firstText(
            service?.subService?.namePersian,
            service?.subService?.name,
            service?.name,
            catalogSubService?.name,
            EMPTY
          ),
          selectedEdgesLabel,
          amount,
          amountLabel: `${toFaNumber(amount, 4)} ${calculationBase === 'squareMeters' ? 'متر مربع' : calculationBase === 'count' ? 'عدد' : 'متر'}`,
          rate,
          rateLabel: rate ? `${toFaNumber(rate)} تومان` : EMPTY,
          rateUnitLabel,
          cost: toNumber(service?.cost)
        });
      });

      if (product?.finishingId || product?.finishingCost) {
        const metaFinishing = product?.meta?.finishing || {};
        const finishingId = firstText(product?.finishingId, metaFinishing?.id);
        const finishingCode = firstText(
          product?.finishingCode,
          product?.finishing?.code,
          metaFinishing?.code,
          finishingId ? lookups.finishingCodeById?.[finishingId] : ''
        );
        const finishingBase = getFinishingBase(product);
        const finishingUnitLabel = getFinishingUnitLabel(finishingBase);
        const finishingQuantity = getFinishingQuantity(product, finishingBase);
        const finishingUnitPrice = getFinishingUnitPrice(product);
        services.push({
          code: finishingCode,
          sourceId: finishingId,
          dispatchHistoricalRate: product?.dispatchHistoricalFinishingRate,
          category: 'پرداخت سنگ',
          name: product?.finishingName || EMPTY,
          amount: finishingQuantity,
          amountLabel: getFinishingAmountLabel(product),
          rate: finishingUnitPrice,
          rateLabel: finishingUnitPrice ? `${toFaNumber(finishingUnitPrice)} تومان / ${finishingUnitLabel}` : EMPTY,
          rateUnitLabel: finishingUnitLabel,
          cost: toNumber(product?.finishingCost)
        });
      }

      const primaryFinishingId = firstText(product?.finishingId, product?.meta?.finishing?.id);
      (Array.isArray(product?.finishings) ? product.finishings : [])
        .filter((finishing: any) => firstText(finishing?.finishingId, finishing?.id) !== primaryFinishingId)
        .forEach((finishing: any) => {
          const calculationBase = finishing?.calculationBase === 'length'
            ? 'length'
            : finishing?.calculationBase === 'count'
              ? 'count'
              : 'squareMeters';
          const unitLabel = calculationBase === 'length'
            ? 'متر طول'
            : calculationBase === 'count'
              ? 'عدد'
              : 'متر مربع';
          const quantity = toNumber(finishing?.quantity);
          const unitPrice = toNumber(finishing?.unitPrice);
          services.push({
            code: firstText(finishing?.code),
            sourceId: firstText(finishing?.finishingId, finishing?.id),
            dispatchHistoricalRate: finishing?.dispatchHistoricalRate,
            category: 'پرداخت سنگ',
            name: firstText(finishing?.name, EMPTY),
            selectedEdgesLabel: selectedEdgeLabels({ edges: finishing?.targetEdges }),
            amount: quantity,
            amountLabel: `${toFaNumber(quantity, 4)} ${unitLabel}`,
            rate: unitPrice,
            rateLabel: unitPrice ? `${toFaNumber(unitPrice)} تومان / ${unitLabel}` : EMPTY,
            rateUnitLabel: unitLabel,
            cost: toNumber(finishing?.cost) || quantity * unitPrice
          });
        });

      const tools: NormalizedProductTool[] = [
        ...(Array.isArray(product?.tools) ? product.tools : []),
        ...(Array.isArray(product?.meta?.tools) ? product.meta.tools : [])
      ].filter((tool: any) => !isGeneratedCutTool(tool)).map((tool: any) => {
        const amount = toNumber(tool?.computedMeters || tool?.meters || tool?.amount);
        const rate = toNumber(tool?.pricePerMeter || tool?.rate || tool?.unitPrice);
        const cost = toNumber(tool?.totalPrice || tool?.cost);
        const selectedEdgesLabel = selectedEdgeLabels(tool);
        return {
          code: firstText(tool?.code, tool?.toolCode, tool?.sourceCode),
          sourceId: firstText(tool?.toolId, tool?.id, tool?.sourceId),
          dispatchHistoricalRate: tool?.dispatchHistoricalRate,
          name: tool?.namePersian || tool?.name || EMPTY,
          selectedEdgesLabel,
          amount,
          amountLabel: amount > 0 ? `${toFaNumber(amount, 4)} متر طول` : EMPTY,
          rate,
          rateLabel: rate > 0 ? `${toFaNumber(rate)} تومان / متر طول` : EMPTY,
          rateUnitLabel: 'متر طول',
          cost
        };
      });
      const serviceToolKeys = new Set(
        services
          .filter((service) => service.category === 'ابزار')
          .map(edgeToolDedupeKey)
          .filter(Boolean)
      );
      const seenToolKeys = new Set<string>();
      const dedupedTools = tools.filter((tool) => {
        const key = edgeToolDedupeKey(tool);
        if (!key) return true;
        if (serviceToolKeys.has(key) || seenToolKeys.has(key)) return false;
        seenToolKeys.add(key);
        return true;
      });

      const width = product?.width ? `${product.width}${product?.widthUnit || ''}` : null;
      const length = product?.length ? `${product.length}${product?.lengthUnit || ''}` : null;
      const thickness = product?.thicknessCm ? `${product.thicknessCm}cm` : null;
      const dimensions = [
        length ? `طول: ${length}` : null,
        width ? `عرض: ${width}` : null,
        thickness ? `ضخامت: ${thickness}` : null
      ].filter(Boolean).join('، ') || EMPTY;

      const remainingCount = Array.isArray(product?.remainingStones) ? product.remainingStones.length : 0;
      const usedRemainingCount = Array.isArray(product?.usedRemainingStones) ? product.usedRemainingStones.length : 0;
      const rowConsumption = consumption.filter(source => source.productRowId === rowId);
      const sourceMaterials = layer ? [] : buildSourceMaterialRows(product, rowConsumption);
      const isFromRemainingStone = rowConsumption.length > 0 || Boolean(product?.meta?.remainingSource);
      const sourceMaterialSummary = sourceMaterials.length > 0
        ? `${sourceMaterials[0].dimensionsOrAmount}، ${sourceMaterials[0].quantityOrArea}`
        : EMPTY;
      const physicalProductionNote = buildPhysicalProductionNote(product);
      const description = [
        typeof product?.description === 'string' ? product.description : relationItem?.description || '',
        product?.sawKerfEnabled ? 'خوراک اره لحاظ شده' : '',
        layer ? '' : physicalProductionNote
      ].filter(hasTextValue).join('، ') || EMPTY;

      return {
        id: `${product?.productId || 'product'}-${index}`,
        rowId: String(rowId || ''),
        code: layer?.typeCode || product?.stoneCode || product?.product?.code || relationItem?.product?.code || EMPTY,
        name: product?.stoneName || product?.product?.namePersian || product?.product?.name || relationItem?.product?.namePersian || relationItem?.product?.name || EMPTY,
        productTypeCode: String(product?.productType || relationItem?.productType || ''),
        productType: productTypeLabel(product?.productType || relationItem?.productType),
        preparedKind: preparedKindLabel(product?.preparedKind),
        preparedUnit: preparedUnitLabel(product?.preparedUnit),
        preparedQuantity: toNumber(product?.preparedQuantity || product?.quantity || relationItem?.quantity),
        stairPart: stairPartLabel(product?.stairPartType || relationItem?.stairPartType),
        dimensions,
        quantity: toNumber(product?.quantity ?? relationItem?.quantity),
        squareMeters: toNumber(product?.squareMeters),
        unitPrice: isFromRemainingStone ? 0 : toNumber(product?.pricePerSquareMeter || product?.unitPrice || relationItem?.unitPrice),
        originalTotalPrice: toNumber(product?.originalTotalPrice),
        isMandatory: Boolean(product?.isMandatory ?? relationItem?.isMandatory),
        mandatoryPercentage: toNumber(product?.mandatoryPercentage),
        totalPrice: toNumber(product?.totalPrice || relationItem?.totalPrice),
        description,
        cuts,
        services,
        tools: dedupedTools,
        layerSummary: product?.layerTypeName
          ? `${product.layerTypeName}${product?.layerUseMandatory ? `، حکمی ${toFaNumber(product?.layerMandatoryPercentage || 0)}%` : ''}`
          : EMPTY,
        finishingSummary: product?.finishingName ? `${product.finishingName} (${getFinishingAmountLabel(product)})` : EMPTY,
        remainingSummary: remainingCount > 0 || usedRemainingCount > 0
          ? `باقی‌مانده: ${toFaNumber(remainingCount)}، مصرف‌شده: ${toFaNumber(usedRemainingCount)}`
          : EMPTY,
        sourceMaterialSummary,
        sourceMaterials,
        isLayer: Boolean(product?.meta?.isLayer),
        isFromRemainingStone,
        layer
      };
    });
  }

  return relationItems.map((item: any, index: number) => ({
    ...(item?.partnerPrintDetails ? { partnerPrintDetails: item.partnerPrintDetails } : {}),
    ...(item?.frozenPricingBreakdown ? { frozenPricingBreakdown: WholesalePricingBreakdownSchema.parse(item.frozenPricingBreakdown) } : {}),
    id: item?.id || `item-${index}`,
    rowId: String(item?.productRowId || ''),
    code: item?.product?.code || EMPTY,
    name: item?.product?.namePersian || item?.product?.name || EMPTY,
    productTypeCode: String(item?.productType || ''),
    productType: productTypeLabel(item?.productType),
    preparedKind: preparedKindLabel(item?.preparedKind),
    preparedUnit: preparedUnitLabel(item?.preparedUnit),
    preparedQuantity: toNumber(item?.preparedQuantity || item?.quantity),
    stairPart: stairPartLabel(item?.stairPartType),
    dimensions: item?.dimensions || EMPTY,
    billingUnit: item?.billingUnit, billingQuantity: toNumber(item?.quantity),
    quantity: toNumber(item?.pieceCount ?? item?.quantity),
    squareMeters: toNumber(item?.squareMeters),
    unitPrice: toNumber(item?.unitPrice),
    originalTotalPrice: toNumber(item?.originalTotalPrice),
    isMandatory: Boolean(item?.isMandatory),
    mandatoryPercentage: toNumber(item?.mandatoryPercentage),
    totalPrice: toNumber(item?.totalPrice),
    description: item?.description || EMPTY,
    cuts: [],
    services: [],
    tools: [],
    layerSummary: EMPTY,
    finishingSummary: EMPTY,
    remainingSummary: EMPTY,
    sourceMaterialSummary: EMPTY,
    sourceMaterials: [],
    isLayer: false,
    isFromRemainingStone: false
  }));
};

const standaloneServiceSourceLabel = (sourceType: unknown): string => {
  if (sourceType === 'tool') return 'ابزار';
  if (sourceType === 'cutting') return 'برش';
  if (sourceType === 'finishing') return 'پرداخت سنگ';
  return 'خدمات مستقل';
};

const standaloneServiceUnitLabel = (unit: unknown): string => {
  if (unit === 'squareMeter') return 'متر مربع';
  if (unit === 'meter') return 'متر';
  if (unit === 'count') return 'عدد';
  return String(unit || 'عدد');
};

const normalizeStandaloneServices = (contract: RenderableContract): NormalizedStandaloneService[] => {
  const serviceRows = Array.isArray(contract.contractData?.serviceRows) ? contract.contractData.serviceRows : [];
  return serviceRows.map((row: any, index: number) => ({
    id: String(row?.id || `service-row-${index}`),
    code: String(row?.sourceCode || EMPTY),
    sourceType: standaloneServiceSourceLabel(row?.sourceType),
    title: String(row?.title || EMPTY),
    description: String(row?.description || EMPTY),
    unit: standaloneServiceUnitLabel(row?.unit),
    quantity: toNumber(row?.quantity),
    unitPrice: toNumber(row?.unitPrice),
    totalPrice: toNumber(row?.totalPrice)
  }));
};

const normalizeDeliveries = (
  contract: RenderableContract,
  products: NormalizedProduct[],
  standaloneServices: NormalizedStandaloneService[] = []
): NormalizedDelivery[] => {
  const relationDeliveries = Array.isArray(contract.deliveries) ? contract.deliveries : [];
  const contractDataDeliveries = Array.isArray(contract.contractData?.deliveries) ? contract.contractData.deliveries : [];
  if (contractDataDeliveries.length > 0) {
    return contractDataDeliveries.map((snapshot: any, index: number) => {
      const snapshotProducts = Array.isArray(snapshot?.products)
        ? snapshot.products.map((deliveryProduct: any) => {
            if (deliveryProduct?.rowType === 'service') {
              const service = standaloneServices.find((candidate) => candidate.id === deliveryProduct?.serviceRowId);
              const amount = toNumber(deliveryProduct?.amount || deliveryProduct?.quantity);
              const unit = deliveryProduct?.unit || service?.unit;
              const fractionDigits = unit === 'count' || unit === 'عدد' ? 0 : 4;
              return {
                name: service?.title || EMPTY,
                quantity: amount,
                amountLabel: `${toFaNumber(amount, fractionDigits)} ${standaloneServiceUnitLabel(unit)}`
              };
            }
            const productIndex = toNumber(deliveryProduct?.productIndex);
            const product = (deliveryProduct?.productRowId
              ? products.find((candidate) => candidate.rowId === deliveryProduct.productRowId)
              : undefined) || products[productIndex] ||
              products.find((candidate) => candidate.id.startsWith(`${deliveryProduct?.productId || ''}-`));
            return {
              name: product?.name || EMPTY,
              code: product?.code,
              unit: inferDeliveryUnit(product, deliveryProduct),
              quantityText: String(deliveryProduct?.amount ?? deliveryProduct?.quantity ?? 0),
              quantity: toNumber(deliveryProduct?.quantity),
              amountLabel: formatDeliveryAmount(deliveryProduct, product, deliveryProduct?.quantity)
            };
          })
        : [];

      return {
        index: index + 1,
        date: formatPersianDate(snapshot?.deliveryDate),
        address: String(snapshot?.deliveryAddress || contract.contractData?.project?.address || EMPTY),
        manager: String(snapshot?.projectManagerName || EMPTY),
        receiver: String(snapshot?.receiverName || EMPTY),
        notes: String(snapshot?.notes || EMPTY),
        products: snapshotProducts
      };
    });
  }
  const length = Math.max(relationDeliveries.length, contractDataDeliveries.length);

  const rows: NormalizedDelivery[] = [];
  for (let index = 0; index < length; index += 1) {
    const relation = relationDeliveries[index] || {};
    const snapshot = contractDataDeliveries[index] || {};

    const relationProducts = Array.isArray(relation?.products)
      ? relation.products.map((deliveryProduct: any) => ({
          name: deliveryProduct?.product?.namePersian || deliveryProduct?.product?.name || EMPTY,
          quantity: toNumber(deliveryProduct?.quantity),
          amountLabel: formatDeliveryAmount(deliveryProduct, undefined, deliveryProduct?.quantity)
        }))
      : [];

    const snapshotProducts = Array.isArray(snapshot?.products)
      ? snapshot.products.map((deliveryProduct: any) => {
          const product = (deliveryProduct?.productRowId
            ? products.find((candidate) => candidate.rowId === deliveryProduct.productRowId)
            : undefined) || products.find((candidate) => candidate.id.startsWith(`${deliveryProduct?.productId || ''}-`));
          return {
            name: product?.name || `محصول ${toNumber(deliveryProduct?.productIndex) + 1}`,
            quantity: toNumber(deliveryProduct?.quantity),
            amountLabel: formatDeliveryAmount(deliveryProduct, product, deliveryProduct?.quantity)
          };
        })
      : [];

    rows.push({
      index: index + 1,
      date: formatPersianDate(snapshot?.deliveryDate || relation?.deliveryDate),
      address: String(relation?.deliveryAddress || snapshot?.deliveryAddress || contract.contractData?.project?.address || EMPTY),
      manager: String(snapshot?.projectManagerName || relation?.driver || EMPTY),
      receiver: String(snapshot?.receiverName || relation?.vehicle || EMPTY),
      notes: String(relation?.notes || snapshot?.notes || EMPTY),
      products: relationProducts.length > 0 ? relationProducts : snapshotProducts
    });
  }

  return rows;
};

const normalizePayments = (contract: RenderableContract): NormalizedPayment[] => {
  const relationPayments = Array.isArray(contract.payments) ? contract.payments : [];
  const snapshotPayments = Array.isArray(contract.contractData?.payment?.payments)
    ? contract.contractData.payment.payments
    : (Array.isArray(contract.contractData?.payment?.installments) ? contract.contractData.payment.installments : []);
  if (snapshotPayments.length > 0) {
    return snapshotPayments.map((snapshot: any, index: number) => ({
      index: index + 1,
      methodLabel: paymentMethodLabel(snapshot?.method, snapshot?.cashType),
      amount: toNumber(snapshot?.amount),
      statusLabel: paymentStatusLabel(snapshot?.status),
      paymentDate: formatDate(snapshot?.paymentDate),
      checkNumber: String(snapshot?.checkNumber || EMPTY),
      checkOwnerName: String(snapshot?.checkOwnerName || EMPTY),
      handoverDate: formatDate(snapshot?.handoverDate),
      notes: String(snapshot?.description || EMPTY),
      installments: []
    }));
  }
  const length = Math.max(relationPayments.length, snapshotPayments.length);

  const rows: NormalizedPayment[] = [];
  for (let index = 0; index < length; index += 1) {
    const relation = relationPayments[index] || {};
    const snapshot = snapshotPayments[index] || {};

    const installments = Array.isArray(relation?.installments)
      ? relation.installments.map((installment: any, installmentIndex: number) => ({
          index: installment?.installmentNumber || installmentIndex + 1,
          amount: toNumber(installment?.amount),
          dueDate: formatDate(installment?.dueDate),
          status: paymentStatusLabel(installment?.status || 'PENDING'),
          notes: String(installment?.notes || EMPTY)
        }))
      : [];

    rows.push({
      index: index + 1,
      methodLabel: paymentMethodLabel(relation?.paymentMethod || snapshot?.method, relation?.cashType || snapshot?.cashType),
      amount: toNumber(relation?.totalAmount || snapshot?.amount),
      statusLabel: paymentStatusLabel(relation?.status || snapshot?.status),
      paymentDate: formatDate(relation?.paymentDate || snapshot?.paymentDate),
      checkNumber: String(relation?.checkNumber || snapshot?.checkNumber || EMPTY),
      checkOwnerName: String(relation?.checkOwnerName || snapshot?.checkOwnerName || EMPTY),
      handoverDate: formatDate(relation?.handoverDate || snapshot?.handoverDate),
      notes: String(relation?.notes || snapshot?.description || EMPTY),
      installments
    });
  }

  return rows;
};

const normalizeFinancials = (
  contract: RenderableContract,
  products: NormalizedProduct[],
  standaloneServices: NormalizedStandaloneService[] = []
): NormalizedFinancials => {
  const currency = String(contract.currency || contract.contractData?.payment?.currency || 'تومان');
  const productsTotal = products.reduce((sum, product) => {
    const billableCuts = product.cuts.reduce((cutSum, cut) => cutSum + toNumber(cut.cost), 0);
    const tools = product.tools.reduce((toolSum, tool) => toolSum + toNumber(tool.cost), 0);
    const services = product.services.reduce((serviceSum, service) => serviceSum + toNumber(service.cost), 0);
    return sum + Math.max(toNumber(product.totalPrice) - billableCuts - tools - services, 0);
  }, 0);
  const productServicesTotal = products.reduce((sum, product) => {
    const services = product.services
      .filter((service) => service.category !== 'پرداخت سنگ')
      .reduce((serviceSum, service) => serviceSum + toNumber(service.cost), 0);
    return sum + services;
  }, 0);
  const standaloneServicesTotal = standaloneServices.reduce((sum, row) => sum + toNumber(row.totalPrice), 0);
  const cutsTotal = products.reduce((sum, product) => {
    return sum + product.cuts.reduce((cutSum, cut) => cutSum + toNumber(cut.cost), 0);
  }, 0);
  const finishingTotal = products.reduce((sum, product) => {
    const finishing = product.services
      .filter((service) => service.category === 'پرداخت سنگ')
      .reduce((serviceSum, service) => serviceSum + toNumber(service.cost), 0);
    return sum + finishing;
  }, 0);

  const relationGrandTotal = toNumber(contract.totalAmount);
  const discount = contract.contractData?.discount || {};
  const discountAmount = toNumber(discount.amount);
  const discountPercent = discount.inputMode === 'AMOUNT_TOMAN'
    ? Number(toNumber(discount.percent).toFixed(2))
    : toNumber(discount.percent);
  const discountBaseSubtotal = toNumber(discount.baseSubtotal);
  const grandTotal = relationGrandTotal > 0 ? relationGrandTotal : Math.max(productsTotal + standaloneServicesTotal - discountAmount, 0);
  const paymentRows = Array.isArray(contract.contractData?.payment?.payments)
    ? contract.contractData.payment.payments
    : [];
  const paymentTotal = paymentRows.reduce((sum: number, payment: any) => sum + toNumber(payment?.amount), 0);
  const extraPaymentAmount = paymentTotal - grandTotal;
  const extraPaymentReasonLabel = contract.contractData?.payment?.extraPaymentReason === 'PREVIOUS_DEBT'
    ? 'به علت بدهی از قبل'
    : '';
  return {
    productsTotal,
    servicesTotal: productServicesTotal + standaloneServicesTotal,
    cutsTotal,
    finishingTotal,
    discountAmount,
    discountPercent,
    discountBaseSubtotal,
    grandTotal,
    paymentTotal,
    extraPaymentAmount,
    extraPaymentReasonLabel,
    currency
  };
};

const isMeaningfulCut = (cut: NormalizedCut): boolean =>
  cut.meters > 0 || toNumber(cut.squareMeters) > 0 || cut.rate > 0 || cut.cost > 0;

const isMeaningfulService = (service: NormalizedService): boolean =>
  hasTextValue(service.name) || service.amount > 0 || service.rate > 0 || service.cost > 0;

const isMeaningfulTool = (tool: NormalizedProductTool): boolean =>
  hasTextValue(tool.name) || tool.amount > 0 || tool.rate > 0 || tool.cost > 0;

type SummaryAddOnInput = {
  code?: string;
  sourceId?: string;
  category: string;
  description: string;
  amount: number;
  unitLabel?: string;
  rate: number;
  total: number;
  groupByRate?: boolean;
};

type SummaryAddOnGroup = {
  key: string;
  code: string;
  category: string;
  description: string;
  amount: number;
  total: number;
  rates: Set<number>;
  unitLabels: Set<string>;
};

const buildSummaryAddOnKey = (addOn: SummaryAddOnInput): string => {
  const category = normalizeAddOnIdentity(addOn.category);
  const code = normalizeAddOnIdentity(addOn.code);
  const rateKey = addOn.groupByRate ? `::rate::${toNumber(addOn.rate)}` : '';
  if (category && code) return `code::${category}::${code}${rateKey}`;

  const sourceId = normalizeAddOnIdentity(addOn.sourceId);
  if (category && sourceId) return `id::${category}::${sourceId}${rateKey}`;

  return [
    'fallback',
    category,
    normalizeAddOnIdentity(addOn.description),
    normalizeAddOnIdentity(addOn.unitLabel),
    toNumber(addOn.rate).toString()
  ].join('::');
};

const addSummaryAddOn = (
  groups: Map<string, SummaryAddOnGroup>,
  addOn: SummaryAddOnInput
) => {
  if (!hasTextValue(addOn.description) && toNumber(addOn.total) <= 0) return;
  const key = buildSummaryAddOnKey(addOn);
  const amount = toNumber(addOn.amount);
  const rate = toNumber(addOn.rate);
  const total = toNumber(addOn.total);
  const existing = groups.get(key);

  if (!existing) {
    const group: SummaryAddOnGroup = {
      key,
      code: normalizeAddOnKeyPart(addOn.code) || EMPTY,
      category: addOn.category || EMPTY,
      description: addOn.description || EMPTY,
      amount,
      total,
      rates: new Set(addOn.groupByRate || rate > 0 ? [rate] : []),
      unitLabels: new Set(addOn.unitLabel ? [addOn.unitLabel] : [])
    };
    groups.set(key, group);
    return;
  }

  existing.amount += amount;
  existing.total += total;
  if (addOn.groupByRate || rate > 0) existing.rates.add(rate);
  if (addOn.unitLabel) existing.unitLabels.add(addOn.unitLabel);
};

const summaryAmountLabel = (group: SummaryAddOnGroup): string => {
  if (group.amount <= 0) return '';
  if (group.unitLabels.size !== 1) return toFaNumber(group.amount, 4);
  const unitLabel = Array.from(group.unitLabels)[0];
  return `${toFaNumber(group.amount, 4)} ${unitLabel}`;
};

const summaryRateLabel = (
  group: SummaryAddOnGroup,
  currency: string,
  options: PrintMoneyOptions = {}
): string => {
  if (group.rates.size !== 1) return '';
  const rate = Array.from(group.rates)[0];
  const unitLabel = group.unitLabels.size === 1 ? Array.from(group.unitLabels)[0] : '';
  return formatPrintRate(rate, currency, unitLabel, options);
};

const summaryAddOnGroupsToRows = (
  groups: Map<string, SummaryAddOnGroup>,
  currency: string,
  options: PrintMoneyOptions = {}
): FlatProductRow[] => Array.from(groups.values())
  .filter((group) => group.total > 0 || group.amount > 0 || hasTextValue(group.description))
  .sort((a, b) => `${a.category}-${a.description}`.localeCompare(`${b.category}-${b.description}`, 'fa'))
  .map((group) => ({
    indexLabel: '',
    code: group.code,
    description: group.description,
    category: group.category,
    length: '',
    width: '',
    ...measurementCellsFromLabel(summaryAmountLabel(group)),
    rate: summaryRateLabel(group, currency, options),
    total: formatPrintMoneyCell(group.total, currency, options)
  }));

const emptyMeasurementCells = (): Pick<FlatProductRow, 'linearMeasurement' | 'squareMeasurement' | 'count'> => ({
  linearMeasurement: '',
  squareMeasurement: '',
  count: ''
});

const stripMeasurementUnit = (value: string): string =>
  String(value || '')
    .replace(/متر\s*مربع/g, '')
    .replace(/متر\s*طول/g, '')
    .replace(/عدد/g, '')
    .replace(/متر/g, '')
    .replace(/^جمع\s*/, '')
    .trim();

function measurementCellsFromLabel(value: string): Pick<FlatProductRow, 'linearMeasurement' | 'squareMeasurement' | 'count'> {
  const normalized = String(value || '').trim();
  const cells = emptyMeasurementCells();
  if (!normalized || normalized === EMPTY) return cells;

  const bareValue = stripMeasurementUnit(normalized);
  if (normalized.includes('متر مربع')) {
    cells.squareMeasurement = bareValue;
  } else if (normalized.includes('متر طول') || normalized.includes('متر')) {
    cells.linearMeasurement = bareValue;
  } else if (normalized.includes('عدد')) {
    cells.count = bareValue;
  } else {
    cells.count = normalized;
  }

  return cells;
}

const buildPartnerProductRows = (product: NormalizedProduct, details: PartnerProductPrintDetails, index: number,
  currency: string, options: PrintMoneyOptions & { showExplanatoryRows?: boolean } = {}): FlatProductRow[] => {
  const groupKey = product.rowId || product.id;
  const blank = { groupKey, indexLabel: '', code: '', description: '', category: '', length: '', width: '', ...emptyMeasurementCells(), rate: '', total: '' };
  const measurement = (value: { length?: string; width?: string; count?: string; area?: string }) => ({
    length: value.length === undefined ? '' : toFaNumber(value.length, 4),
    width: value.width === undefined ? '' : toFaNumber(value.width, 4),
    count: value.count === undefined ? '' : toFaNumber(value.count, 4),
    squareMeasurement: value.area === undefined ? '' : toFaNumber(value.area, 4),
  });
  const money = (value?: string) => value === undefined ? '' : formatPrintMoneyCell(toNumber(value), currency, options);
  const hasUnitemizedServices = details.aggregateAmount !== undefined;
  const presentedBase = toNumber(details.materialAmount) + toNumber(details.aggregateAmount);
  const chargeOnSource = !hasUnitemizedServices && details.materialAmount !== undefined && details.sources.length > 0 && options.showExplanatoryRows !== false;
  const isPrepared = ['prepared', 'volumetric'].includes(details.productType || product.productTypeCode);
  const preparedQuantity = isPrepared ? toFaNumber(product.billingQuantity, 4) : '';
  const rows: FlatProductRow[] = [{ ...blank, indexLabel: toFaNumber(index), code: details.code || product.code,
    description: hasUnitemizedServices ? `${product.name} (بهای محصول و خدمات)` : product.name, category: details.category || product.stairPart !== EMPTY && product.stairPart || 'محصول',
    ...splitDimensionColumns(product.dimensions), ...buildProductQuantityColumns(product),
    ...measurement(details),
    // Geometry is independent of the quantity used to price consumed material.
    ...(isPrepared ? { count: product.billingUnit === 'count' ? preparedQuantity : '',
      squareMeasurement: ['squareMeter', 'm2'].includes(product.billingUnit || '') ? preparedQuantity : '' } : {}),
    linearMeasurement: product.billingUnit === 'meter' || product.billingUnit === 'm' ? toFaNumber(product.billingQuantity, 4)
      : isPrepared && product.billingUnit === 'ton' ? `${preparedQuantity} تن` : '',
    rate: chargeOnSource ? '' : hasUnitemizedServices ? (product.billingQuantity ? formatPrintMoneyCell(presentedBase / product.billingQuantity, currency, options) : '')
      : details.materialAmount !== undefined ? money(details.materialRate) : formatPrintMoneyCell(product.unitPrice, currency, options),
    total: chargeOnSource ? '' : hasUnitemizedServices ? formatPrintMoneyCell(presentedBase, currency, options)
      : details.materialAmount !== undefined ? money(details.materialAmount) : formatPrintMoneyCell(product.totalPrice, currency, options) }];
  if (options.showExplanatoryRows !== false) details.sources.forEach((source, sourceIndex) => rows.push({ ...blank,
    code: source.code || details.code || product.code, description: `سنگ مصرفی برای ${source.name || product.name}`, category: 'سنگ مصرفی', ...measurement(source),
    rate: chargeOnSource && sourceIndex === 0 ? money(details.materialRate) : '',
    total: chargeOnSource && sourceIndex === 0 ? money(details.materialAmount) : '' }));
  for (const charge of details.mandatory) rows.push({ ...blank, description: `${charge.name} ${toFaNumber(charge.percentage)}٪`, category: 'حکمی',
    rate: `${toFaNumber(charge.percentage)}٪`, total: money(charge.amount) });
  for (const operation of details.operations) {
    const quantity = operation.quantity === undefined ? '' : toFaNumber(operation.quantity, 4);
    const unitLabel = deliveryUnitLabel(operation.unit);
    rows.push({ ...blank, code: operation.code || '', description: withSelectedEdges(operation.name, operation.edges), category: operation.category,
      ...(operation.unit === 'meter' || operation.unit === 'm' ? { linearMeasurement: quantity }
        : operation.unit === 'squareMeter' || operation.unit === 'm2' ? { squareMeasurement: quantity }
          : { count: quantity ? `${quantity}${operation.unit && !['count', 'physicalPiece'].includes(operation.unit) ? ` ${unitLabel}` : ''}` : '' }),
      ...(operation.length || operation.width || operation.area || operation.count ? measurement(operation) : {}),
      rate: operation.rate === undefined ? '' : formatPrintRate(toNumber(operation.rate), currency, operation.unit ? unitLabel : undefined, options),
      total: money(operation.amount) });
  }
  return rows;
};

const buildProductQuantityColumns = (product: NormalizedProduct): Pick<FlatProductRow, 'linearMeasurement' | 'squareMeasurement' | 'count'> => {
  if (product.billingUnit) {
    const quantity = toFaNumber(product.billingQuantity, 4);
    return { ...emptyMeasurementCells(), count: product.billingUnit === 'count' ? quantity : toFaNumber(product.quantity, 4),
      linearMeasurement: product.billingUnit === 'meter' ? quantity : '',
      squareMeasurement: product.billingUnit === 'squareMeter' ? quantity : '' };
  }
  if (isPreparedProductType(product.productType)) {
    const quantity = toFaNumber(product.preparedQuantity || product.quantity, product.preparedUnit === 'تعداد' ? 0 : 2);
    if (product.preparedUnit === 'تعداد') {
      return { ...emptyMeasurementCells(), count: quantity };
    }
    if (product.preparedUnit === 'متر مربع') {
      return { ...emptyMeasurementCells(), squareMeasurement: quantity };
    }
    return { ...emptyMeasurementCells(), linearMeasurement: quantity };
  }

  return {
    linearMeasurement: '',
    squareMeasurement: toFaNumber(product.squareMeters, 4),
    count: product.productType === 'طولی' && product.quantity <= 1 ? '' : toFaNumber(product.quantity, 2)
  };
};

const splitSourceMaterialQuantity = (value: string): Pick<FlatProductRow, 'linearMeasurement' | 'squareMeasurement' | 'count'> => {
  const normalized = String(value || '').trim();
  if (!normalized || normalized === EMPTY) return emptyMeasurementCells();

  const parts = normalized.split('،').map((part) => part.trim()).filter(Boolean);
  const count = parts.find((part) => part.includes('عدد')) || '';
  const areaPart = parts.find((part) => part.includes('متر مربع')) || '';
  return {
    linearMeasurement: '',
    squareMeasurement: stripMeasurementUnit(areaPart),
    count: stripMeasurementUnit(count)
  };
};

const buildStandaloneServiceQuantityColumns = (
  quantity: number,
  unit: string
): Pick<FlatProductRow, 'linearMeasurement' | 'squareMeasurement' | 'count'> => {
  const label = `${toFaNumber(quantity, 4)} ${unit}`;
  return measurementCellsFromLabel(label);
};

const buildFlatProductRows = (
  products: NormalizedProduct[],
  standaloneServices: NormalizedStandaloneService[],
  currency: string,
  grandTotal: number,
  financials?: NormalizedFinancials,
  options: {
    unavailableMoneyLabel?: string;
    includeRialEquivalent?: boolean;
    displayInRials?: boolean;
    accountingDetail?: boolean;
    moneyFractionDigits?: number;
    productRowsMode?: 'detailed' | 'summarized';
    showExplanatoryRows?: boolean;
    showTotals?: boolean;
    showNotes?: boolean;
  } = {}
): FlatProductRow[] => {
  const rows: FlatProductRow[] = [];
  const isSummarized = options.productRowsMode === 'summarized';
  const showExplanatoryRows = options.showExplanatoryRows !== false;
  const showTotals = options.showTotals !== false;
  const showNotes = options.showNotes !== false;
  const summaryAddOnGroups = new Map<string, SummaryAddOnGroup>();
  let topLevelProductIndex = 0;
  const topLevelProductCount = products.filter(product => !product.isLayer).length;

  products.forEach((product) => {
    const groupKey = product.layer?.parentRowId || product.rowId || product.id;
    const billableCuts = product.cuts;
    const addOnsTotal =
      billableCuts.reduce((sum, cut) => sum + toNumber(cut.cost), 0) +
      product.tools.reduce((sum, tool) => sum + toNumber(tool.cost), 0) +
      product.services.reduce((sum, service) => sum + toNumber(service.cost), 0);
    const mandatoryAmount = product.isMandatory && product.mandatoryPercentage > 0 && product.originalTotalPrice > 0
      ? product.originalTotalPrice * (product.mandatoryPercentage / 100)
      : 0;
    if (isSummarized) {
      if (mandatoryAmount > 0) {
        addSummaryAddOn(summaryAddOnGroups, {
          category: 'حکمی',
          description: `حکمی ${toFaNumber(product.mandatoryPercentage)}٪`,
          amount: 0,
          rate: 0,
          total: mandatoryAmount
        });
      }
      billableCuts.filter(isMeaningfulCut).forEach((cut) => {
        addSummaryAddOn(summaryAddOnGroups, {
          code: cut.code,
          category: 'برش',
          description: cut.type,
          amount: cut.squareMeters ?? cut.meters,
          unitLabel: cut.squareMeters === undefined ? 'متر طول' : 'متر مربع',
          rate: cut.rate,
          total: cut.cost,
          groupByRate: true
        });
      });
      product.tools.filter(isMeaningfulTool).forEach((tool) => {
        addSummaryAddOn(summaryAddOnGroups, {
          code: tool.code,
          sourceId: tool.sourceId,
          category: 'ابزار',
          description: tool.name,
          amount: tool.amount,
          unitLabel: tool.rateUnitLabel || 'متر طول',
          rate: tool.rate,
          total: tool.cost
        });
      });
      product.services.filter(isMeaningfulService).forEach((service) => {
        addSummaryAddOn(summaryAddOnGroups, {
          code: service.code,
          sourceId: service.sourceId,
          category: service.category,
          description: service.name,
          amount: service.amount,
          unitLabel: service.rateUnitLabel,
          rate: service.rate,
          total: service.cost
        });
      });
    }

    if (product.partnerPrintDetails && !isSummarized) {
      rows.push(...buildPartnerProductRows(product, product.partnerPrintDetails, ++topLevelProductIndex, currency, options));
      return;
    }
    if (product.layer && !isSummarized) {
      const layer = product.layer;
      const layerQuantityColumns = emptyMeasurementCells();
      if (product.squareMeters > 0) {
        layerQuantityColumns.squareMeasurement = toFaNumber(product.squareMeters, 4);
      }
      if (layer.billingUnit === 'physicalPiece') {
        layerQuantityColumns.count = `${toFaNumber(layer.billingQuantity, 4)} نوار`;
      } else if (layer.billingUnit === 'set') {
        layerQuantityColumns.count = `${toFaNumber(layer.billingQuantity, 4)} ست`;
      } else if (layer.billingUnit === 'meter') {
        layerQuantityColumns.linearMeasurement = toFaNumber(layer.billingQuantity, 4);
      } else {
        layerQuantityColumns.squareMeasurement = toFaNumber(layer.billingQuantity, 4);
      }
      rows.push({
        groupKey,
        indexLabel: EMPTY,
        code: layer.typeCode,
        description: layer.title,
        category: product.stairPart !== EMPTY ? product.stairPart : 'لایه',
        length: '',
        width: '',
        ...layerQuantityColumns,
        rate: formatPrintMoneyCell(layer.billingRate, currency, options),
        total: formatPrintMoneyCell(layer.billingTotal, currency, options)
      });

      if (options.accountingDetail) {
        layer.geometryRows.forEach(geometry => rows.push({
          groupKey,
          indexLabel: '',
          code: '',
          description: geometry.description,
          category: 'ابعاد لایه',
          length: toFaNumber(geometry.lengthMeters, 4),
          width: toFaNumber(geometry.widthMeters, 4),
          linearMeasurement: '',
          squareMeasurement: toFaNumber(geometry.areaSquareMeters, 4),
          count: toFaNumber(geometry.quantity, 4),
          rate: '',
          total: ''
        }));
        layer.paidMaterialRows.forEach(material => rows.push({
          groupKey,
          indexLabel: '',
          code: material.code,
          description: material.description,
          note: material.note,
          category: 'سنگ مصرفی',
          length: material.lengthMeters > 0 ? toFaNumber(material.lengthMeters, 4) : '',
          width: material.widthMeters > 0 ? toFaNumber(material.widthMeters, 4) : '',
          linearMeasurement: '',
          squareMeasurement: toFaNumber(material.areaSquareMeters, 4),
          count: material.quantity > 0 ? toFaNumber(material.quantity, 4) : '',
          rate: formatPrintMoneyCell(0, currency, options),
          total: formatPrintMoneyCell(0, currency, options)
        }));
      }

      layer.freshMaterialRows.forEach(material => rows.push({
        groupKey,
        indexLabel: '',
        code: material.code,
        description: material.description,
        category: 'سنگ مصرفی',
        length: options.accountingDetail && material.lengthMeters > 0 ? toFaNumber(material.lengthMeters, 4) : '',
        width: options.accountingDetail && material.widthMeters > 0 ? toFaNumber(material.widthMeters, 4) : '',
        linearMeasurement: '',
        squareMeasurement: toFaNumber(material.areaSquareMeters, 4),
        count: options.accountingDetail && material.quantity > 0 ? toFaNumber(material.quantity, 4) : '',
        rate: formatPrintMoneyCell(material.rate, currency, options),
        total: formatPrintMoneyCell(material.total, currency, options)
      }));
      if (layer.freshMandatoryAmount > 0) {
        rows.push({
          groupKey,
          indexLabel: '',
          code: '',
          description: 'حکمی سنگ جدید لایه',
          category: 'حکمی',
          length: '',
          width: '',
          ...emptyMeasurementCells(),
          rate: `${toFaNumber(layer.freshMandatoryPercentage, 4)}%`,
          total: formatPrintMoneyCell(layer.freshMandatoryAmount, currency, options)
        });
      }

      const aggregatedCuts = new Map<string, NormalizedCut>();
      product.cuts.filter(isMeaningfulCut).forEach(cut => {
        const key = `${cut.code || ''}|${cut.type}|${cut.rate}|${cut.squareMeters === undefined ? 'meter' : 'squareMeter'}|${String(cut.dispatchHistoricalRate)}`;
        const existing = aggregatedCuts.get(key);
        if (existing) {
          existing.meters += cut.meters;
          if (cut.squareMeters !== undefined) existing.squareMeters = toNumber(existing.squareMeters) + cut.squareMeters;
          existing.cost += cut.cost;
        } else {
          aggregatedCuts.set(key, { ...cut });
        }
      });
      Array.from(aggregatedCuts.values()).forEach(cut => rows.push({
        groupKey,
        indexLabel: '',
        code: cut.code || '',
        description: `${cut.type} لایه`,
        category: 'برش',
        dispatchHistoricalRate: cut.dispatchHistoricalRate,
        dispatchHistoricalRateUnit: cut.squareMeters === undefined ? 'متر طول' : 'متر مربع',
        length: '',
        width: '',
        linearMeasurement: cut.squareMeters === undefined ? toFaNumber(cut.meters, 4) : '',
        squareMeasurement: cut.squareMeters === undefined ? '' : toFaNumber(cut.squareMeters, 4),
        count: '',
        rate: formatPrintMoneyCell(cut.rate, currency, options),
        total: formatPrintMoneyCell(cut.cost, currency, options)
      }));
      product.tools.filter(isMeaningfulTool).forEach(tool => rows.push({
        groupKey,
        indexLabel: '',
        code: tool.code || '',
        description: withSelectedEdges(tool.name, tool.selectedEdgesLabel),
        category: 'ابزار',
        dispatchHistoricalRate: tool.dispatchHistoricalRate,
        dispatchHistoricalRateUnit: tool.rateUnitLabel,
        length: '',
        width: '',
        ...measurementCellsFromLabel(tool.amountLabel),
        rate: formatPrintRate(tool.rate, currency, tool.rateUnitLabel, options),
        total: formatPrintMoneyCell(tool.cost, currency, options)
      }));
      product.services.filter(isMeaningfulService).forEach(service => rows.push({
        groupKey,
        indexLabel: '',
        code: service.code || '',
        description: withSelectedEdges(service.name, service.selectedEdgesLabel),
        category: service.category,
        dispatchHistoricalRate: service.dispatchHistoricalRate,
        dispatchHistoricalRateUnit: service.rateUnitLabel,
        length: '',
        width: '',
        ...measurementCellsFromLabel(service.amountLabel),
        rate: formatPrintRate(service.rate, currency, service.rateUnitLabel, options),
        total: formatPrintMoneyCell(service.cost, currency, options)
      }));
      if (layer.supplyNote) {
        rows.push({
          groupKey,
          indexLabel: '',
          code: '',
          description: layer.supplyNote,
          category: 'توضیحات',
          length: '',
          width: '',
          ...emptyMeasurementCells(),
          rate: '',
          total: '',
          renderAsNoteRow: true
        });
      }
      if (showNotes && product.description && product.description !== EMPTY) {
        rows.push({
          groupKey,
          indexLabel: '',
          code: '',
          description: product.description,
          category: 'توضیحات',
          length: '',
          width: '',
          ...emptyMeasurementCells(),
          rate: '',
          total: '',
          renderAsNoteRow: true
        });
      }
      return;
    }
    const baseAmount = product.frozenPricingBreakdown ? toNumber(product.frozenPricingBreakdown.materialAmount) : product.isFromRemainingStone
      ? 0
      : product.originalTotalPrice > 0
        ? product.originalTotalPrice
        : Math.max(product.totalPrice - addOnsTotal, 0) || product.totalPrice;
    const preparedSummary = isPreparedProductType(product.productType)
      ? `نوع: ${product.preparedKind}، واحد: ${product.preparedUnit}`
      : EMPTY;
    const productDescription = [
      product.isLayer ? `↳ ${product.name}` : product.name,
      preparedSummary
    ].filter(Boolean).join(' - ');
    const productQuantityColumns = buildProductQuantityColumns(product);
    const sourceMaterialRows = product.sourceMaterials.length > 0
      ? product.sourceMaterials
      : (product.sourceMaterialSummary && product.sourceMaterialSummary !== EMPTY
        ? [{
            description: product.name,
            dimensionsOrAmount: product.sourceMaterialSummary,
            quantityOrArea: '',
            presentsMaterialCharge: true
          }]
        : []);
    const pricedSourceMaterialIndex = sourceMaterialRows.findIndex(
      (sourceMaterial) => sourceMaterial.presentsMaterialCharge
    );
    const presentMaterialChargeOnSource =
      !product.frozenPricingBreakdown &&
      !isSummarized &&
      showExplanatoryRows &&
      pricedSourceMaterialIndex >= 0;
    rows.push({
      groupKey,
      indexLabel: product.isLayer ? EMPTY : toFaNumber(++topLevelProductIndex),
      code: product.code,
      description: productDescription,
      category: product.stairPart !== EMPTY ? product.stairPart : 'محصول',
      ...splitDimensionColumns(product.dimensions),
      ...productQuantityColumns,
      rate: presentMaterialChargeOnSource ? '' : formatPrintMoneyCell(product.frozenPricingBreakdown && product.billingQuantity
        ? baseAmount / product.billingQuantity : product.unitPrice, currency, options),
      total: presentMaterialChargeOnSource ? '' : formatPrintMoneyCell(isSummarized && product.frozenPricingBreakdown
        ? product.totalPrice : baseAmount, currency, options)
    });

    if (isSummarized) return;

    if (product.frozenPricingBreakdown) {
      for (const charge of product.frozenPricingBreakdown.mandatoryCharges) rows.push({
        groupKey, indexLabel: '', code: '',
        description: `حکمی سبلان ${toFaNumber(toNumber(charge.percentage))}٪${charge.subjectId.startsWith('layer-material:') ? ' · سنگ جدید لایه' : ''}`,
        category: 'حکمی', length: '', width: '', ...emptyMeasurementCells(),
        rate: `${toFaNumber(toNumber(charge.percentage))}٪`, total: formatPrintMoneyCell(toNumber(charge.amount), currency, options)
      });
      if (toNumber(product.frozenPricingBreakdown.componentAmount) > 0) rows.push({
        groupKey, indexLabel: '', code: '', description: 'خدمات و هزینه‌های جانبی سبلان', category: 'خدمات',
        length: '', width: '', ...emptyMeasurementCells(), rate: '',
        total: formatPrintMoneyCell(toNumber(product.frozenPricingBreakdown.componentAmount), currency, options)
      });
      if (showNotes && product.description && product.description !== EMPTY) rows.push({
        groupKey, indexLabel: '', code: '', description: product.description, category: 'توضیحات',
        length: '', width: '', ...emptyMeasurementCells(), rate: '', total: '', renderAsNoteRow: true
      });
      return;
    }

    if (showExplanatoryRows) {
      sourceMaterialRows.forEach((sourceMaterial, sourceMaterialIndex) => {
        const sourceQuantityColumns = splitSourceMaterialQuantity(
          sourceMaterial.quantityOrArea || sourceMaterial.dimensionsOrAmount
        );
        const presentsMaterialCharge = sourceMaterialIndex === pricedSourceMaterialIndex;
        rows.push({
          groupKey,
          indexLabel: '',
          code: product.code,
          description: `سنگ مصرفی برای ${sourceMaterial.description || product.name}`,
          category: 'سنگ مصرفی',
          ...splitDimensionColumns(sourceMaterial.dimensionsOrAmount),
          ...sourceQuantityColumns,
          rate: presentsMaterialCharge ? formatPrintMoneyCell(product.unitPrice, currency, options) : '',
          total: presentsMaterialCharge ? formatPrintMoneyCell(baseAmount, currency, options) : ''
        });
      });
    }

    if (product.isMandatory && product.mandatoryPercentage > 0 && product.originalTotalPrice > 0) {
      const mandatoryAmount = product.originalTotalPrice * (product.mandatoryPercentage / 100);
      rows.push({
        groupKey,
        indexLabel: '',
        code: '',
        description: `حکمی ${toFaNumber(product.mandatoryPercentage)}٪`,
        category: 'حکمی',
        length: '',
        width: '',
        ...emptyMeasurementCells(),
        rate: `${toFaNumber(product.mandatoryPercentage)}٪`,
        total: formatPrintMoneyCell(mandatoryAmount, currency, options)
      });
    }

    product.cuts.filter(isMeaningfulCut).forEach((cut) => {
      rows.push({
        groupKey,
        indexLabel: '',
        code: cut.code || '',
        description: cut.type,
        category: 'برش',
        dispatchHistoricalRate: cut.dispatchHistoricalRate,
        dispatchHistoricalRateUnit: cut.squareMeters === undefined ? 'متر طول' : 'متر مربع',
        length: '',
        width: '',
        linearMeasurement: cut.squareMeters === undefined ? toFaNumber(cut.meters, 4) : '',
        squareMeasurement: cut.squareMeters === undefined ? '' : toFaNumber(cut.squareMeters, 4),
        count: '',
        rate: formatPrintMoneyCell(cut.rate, currency, options),
        total: formatPrintMoneyCell(cut.cost, currency, options)
      });
    });

    product.tools.filter(isMeaningfulTool).forEach((tool) => {
      rows.push({
        groupKey,
        indexLabel: '',
        code: tool.code || '',
        description: withSelectedEdges(tool.name, tool.selectedEdgesLabel),
        category: 'ابزار',
        dispatchHistoricalRate: tool.dispatchHistoricalRate,
        dispatchHistoricalRateUnit: tool.rateUnitLabel,
        length: '',
        width: '',
        ...measurementCellsFromLabel(tool.amountLabel),
        rate: tool.rate > 0 ? formatPrintRate(tool.rate, currency, tool.rateUnitLabel, options) : formatPrintRate(0, currency, tool.rateUnitLabel, options),
        total: formatPrintMoneyCell(tool.cost, currency, options)
      });
    });

    product.services.filter(isMeaningfulService).forEach((service) => {
      rows.push({
        groupKey,
        indexLabel: '',
        code: service.code || '',
        description: withSelectedEdges(service.name, service.selectedEdgesLabel),
        category: service.category,
        dispatchHistoricalRate: service.dispatchHistoricalRate,
        dispatchHistoricalRateUnit: service.rateUnitLabel,
        length: '',
        width: '',
        ...measurementCellsFromLabel(service.amountLabel),
        rate: service.rate > 0 ? formatPrintRate(service.rate, currency, service.rateUnitLabel, options) : formatPrintRate(0, currency, service.rateUnitLabel, options),
        total: formatPrintMoneyCell(service.cost, currency, options)
      });
    });

    if (showNotes && product.description && product.description !== EMPTY) {
      rows.push({
        groupKey,
        indexLabel: '',
        code: '',
        description: product.description,
        category: 'توضیحات',
        length: '',
        width: '',
        ...emptyMeasurementCells(),
        rate: '',
        total: '',
        renderAsNoteRow: true
      });
    }
  });

  standaloneServices.forEach((service, serviceIndex) => {
    if (isSummarized) {
      addSummaryAddOn(summaryAddOnGroups, {
        code: service.code,
        sourceId: service.id,
        category: service.sourceType,
        description: service.title,
        amount: service.quantity,
        unitLabel: service.unit,
        rate: service.unitPrice,
        total: service.totalPrice
      });
      return;
    }

    const serviceQuantityColumns = buildStandaloneServiceQuantityColumns(service.quantity, service.unit);
    rows.push({
      groupKey: `standalone-service:${service.id}`,
      indexLabel: toFaNumber(topLevelProductCount + serviceIndex + 1),
      code: service.code,
      description: service.title,
      note: service.description && service.description !== EMPTY ? service.description : undefined,
      category: service.sourceType,
      length: '',
      width: '',
      ...serviceQuantityColumns,
      rate: formatPrintMoneyCell(service.unitPrice, currency, options),
      total: formatPrintMoneyCell(service.totalPrice, currency, options)
    });
  });

  if (isSummarized && summaryAddOnGroups.size > 0) {
    rows.push(...summaryAddOnGroupsToRows(summaryAddOnGroups, currency, options));
  }

  if (showTotals && financials && financials.discountAmount > 0) {
    rows.push({
      indexLabel: '',
      code: '',
      description: financials.discountPercent > 0
        ? `تخفیف قرارداد ${toFaNumber(financials.discountPercent)}٪`
        : 'تخفیف قرارداد',
      category: 'تخفیف',
      length: '',
      width: '',
      ...emptyMeasurementCells(),
      rate: financials.discountPercent > 0 ? `${toFaNumber(financials.discountPercent)}٪` : '',
      total: formatPrintMoneyCell(-financials.discountAmount, currency, options),
      className: 'discount-row'
    });
  }

  if (showTotals) {
    rows.push({
      indexLabel: '',
      code: '',
      description: 'جمع کل فاکتور',
      category: '',
      length: '',
      width: '',
      ...emptyMeasurementCells(),
      rate: '',
      total: formatPrintMoneyCell(grandTotal, currency, {
        ...options,
        includeRialEquivalent: !options.displayInRials && shouldShowRialEquivalent(currency)
      }),
      className: 'total-row'
    });
  }

  return rows;
};

function historicalDispatchRate(value: string, unit: string) {
  const [whole, fraction] = new Prisma.Decimal(value).toFixed().split('.');
  const formatted = whole.replace(/\B(?=(\d{3})+(?!\d))/g, '٬') + (fraction ? `٫${fraction}` : '');
  return `${formatted.replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)])} / ${unit}`;
}

/** Dispatch uses the same saved measurement and service rows as contract print. */
export type DispatchProductPrintRow = Pick<FlatProductRow, 'code' | 'description' | 'category' |
  'length' | 'width' | 'count' | 'linearMeasurement' | 'squareMeasurement' | 'rate' | 'total'> & { productType?: string; loadedMaterialAmount?: string };

export function createDispatchProductRows(contractData: unknown, options: {
  currency?: string;
  partnerDetails?: PartnerProductPrintDetails;
  siblingDispatchRows?: ReadonlySet<string>;
} = {}) {
  const currency = options.currency || 'ریال';
  const products = normalizeProducts({ contractData });
  const byRowId = new Map(products.map(product => [product.rowId, product]));
  return (rowId: string): DispatchProductPrintRow[] => {
    const product = byRowId.get(rowId);
    if (!product) return [];
    const children = products.filter(item => item.layer?.parentRowId === rowId &&
      !options.siblingDispatchRows?.has(item.rowId || item.id));
    const rows = options.partnerDetails
      ? buildPartnerProductRows(product, options.partnerDetails, 1, currency, { moneyFractionDigits: 12 })
      : buildFlatProductRows([product, ...children], [], currency, 0, undefined,
          { showTotals: false, accountingDetail: true, moneyFractionDigits: 12 });
    return rows.map(({ code, description, category, length, width, count, linearMeasurement, squareMeasurement, rate, total,
      dispatchHistoricalRate, dispatchHistoricalRateUnit }, index) => {
      const productType = options.partnerDetails?.productType || product.productTypeCode;
      if (index === 0 && productType === 'longitudinal' && options.partnerDetails?.width) width = options.partnerDetails.width;
      if (dispatchHistoricalRate !== undefined) rate = dispatchHistoricalRate === null
        ? 'نامشخص' : historicalDispatchRate(dispatchHistoricalRate, dispatchHistoricalRateUnit || '');
      const rateUnit = squareMeasurement ? 'متر مربع' : linearMeasurement ? 'متر طول' : '';
      const displayRate = category === 'برش' && rate && rateUnit && !rate.includes(' / ') ? `${rate} / ${rateUnit}` : rate;
      return { code, description, category, length, width, count, linearMeasurement, squareMeasurement, rate: displayRate, total,
        ...(index === 0 && productType ? { productType } : {}) };
    });
  };
}

const renderProductMainRows = (
  products: NormalizedProduct[],
  standaloneServices: NormalizedStandaloneService[],
  currency: string,
  grandTotal: number,
  financials?: NormalizedFinancials,
  options: {
    hidePrices?: boolean;
    unavailableMoneyLabel?: string;
    includeRialEquivalent?: boolean;
    displayInRials?: boolean;
    accountingDetail?: boolean;
    productRowsMode?: 'detailed' | 'summarized';
    showExplanatoryRows?: boolean;
    showTotals?: boolean;
    showNotes?: boolean;
    columns?: Partial<Record<ContractPrintColumnKey, boolean>>;
  } = {}
): string => {
  const defaultColumns: Record<ContractPrintColumnKey, boolean> = {
    index: true,
    code: true,
    description: true,
    category: true,
    length: true,
    width: true,
    linearMeasurement: true,
    squareMeasurement: true,
    measurement: false,
    count: true,
    rate: !options.hidePrices,
    total: !options.hidePrices
  };
  const columns = {
    ...defaultColumns,
    ...(options.columns || {}),
    ...(options.hidePrices ? { rate: false, total: false } : {})
  };
  const visibleColumnCount = Object.values(columns).filter(Boolean).length;
  if (!products.length && !standaloneServices.length) {
    return `<tbody><tr><td colspan="${visibleColumnCount}" class="empty-cell">${escapeHtml(EMPTY)}</td></tr></tbody>`;
  }

  const renderFormattedAmountCell = (value: string): string =>
    value.includes('rial-equivalent') || value.includes('<br>')
      ? value
      : escapeHtml(value || EMPTY);

  const flatRows = buildFlatProductRows(products, standaloneServices, currency, grandTotal, financials, options)
    .filter((row) => !(options.hidePrices && (row.className === 'total-row' || row.className === 'discount-row')));
  const renderRow = (row: FlatProductRow): string => {
    const classAttribute = row.className ? ` class="${row.className}"` : '';
    if (row.className === 'total-row' && columns.total) {
      return `
      <tr class="total-row">
        <td colspan="${Math.max(visibleColumnCount - 1, 1)}">${escapeHtml(row.description || EMPTY)}</td>
        <td>${renderFormattedAmountCell(row.total || EMPTY)}</td>
      </tr>
    `;
    }

    if (row.renderAsNoteRow) {
      return `
      <tr class="description-detail-row">
        <td>${columns.index ? 'توضیحات' : ''}</td>
        <td colspan="${Math.max(visibleColumnCount - 1, 1)}">${escapeHtml(row.description || EMPTY)}</td>
      </tr>
    `;
    }

    const noteRow = row.note && row.note !== EMPTY
      ? `
      <tr class="description-detail-row">
        <td>${columns.index ? 'توضیحات' : ''}</td>
        <td colspan="${Math.max(visibleColumnCount - 1, 1)}">${escapeHtml(row.note)}</td>
      </tr>
    `
      : '';
    return `
      <tr${classAttribute}>
        ${columns.index ? `<td>${escapeHtml(row.indexLabel)}</td>` : ''}
        ${columns.code ? `<td>${escapeHtml(row.code || EMPTY)}</td>` : ''}
        ${columns.description ? `<td>${escapeHtml(row.description || EMPTY)}</td>` : ''}
        ${columns.category ? `<td>${escapeHtml(row.category || EMPTY)}</td>` : ''}
        ${columns.length ? `<td>${escapeHtml(row.length || EMPTY)}</td>` : ''}
        ${columns.width ? `<td>${escapeHtml(row.width || EMPTY)}</td>` : ''}
        ${columns.count ? `<td>${escapeHtml(row.count || EMPTY)}</td>` : ''}
        ${columns.linearMeasurement ? `<td>${escapeHtml(row.linearMeasurement || EMPTY)}</td>` : ''}
        ${columns.squareMeasurement ? `<td>${escapeHtml(row.squareMeasurement || EMPTY)}</td>` : ''}
        ${columns.measurement ? `<td>${escapeHtml(row.linearMeasurement || row.squareMeasurement || EMPTY)}</td>` : ''}
        ${columns.rate ? `<td>${renderFormattedAmountCell(row.rate || EMPTY)}</td>` : ''}
        ${columns.total ? `<td>${renderFormattedAmountCell(row.total || EMPTY)}</td>` : ''}
      </tr>
      ${noteRow}
    `;
  };

  const groups: Array<{ key?: string; rows: FlatProductRow[] }> = [];
  flatRows.forEach(row => {
    const key = row.groupKey;
    const current = groups[groups.length - 1];
    if (!current || current.key !== key || !key) {
      groups.push({ key, rows: [row] });
    } else {
      current.rows.push(row);
    }
  });
  return groups.map(group =>
    `<tbody${group.key ? ' class="product-group"' : ''}>${group.rows.map(renderRow).join('')}</tbody>`
  ).join('');
};

type CompactDeliveryItem = { name: string; code?: string; unit: string; quantity: string; execution?: boolean };

/** Print-only aggregation within one delivery. Unknown product codes remain separate. */
const compactDeliveryItems = (items: CompactDeliveryItem[]): CompactDeliveryItem[] => {
  const groups = new Map<string, CompactDeliveryItem>();
  items.forEach((item, index) => {
    const key = item.code && item.code !== EMPTY
      ? JSON.stringify([item.name, item.code, item.unit, Boolean(item.execution)])
      : `unidentified:${index}`;
    const previous = groups.get(key);
    if (previous) previous.quantity = new Prisma.Decimal(previous.quantity).add(item.quantity).toFixed();
    else groups.set(key, { ...item });
  });
  return [...groups.values()];
};

const renderDeliveryRows = (deliveries: NormalizedDelivery[], options: { hideReceiver?: boolean; compact?: boolean } = {}): string => {
  const columnCount = options.hideReceiver ? 5 : 6;
  if (!deliveries.length) {
    return `<tr><td colspan="${columnCount}" class="empty-cell">${escapeHtml(EMPTY)}</td></tr>`;
  }

  return deliveries.map((delivery) => {
    if (options.compact && delivery.products.length && delivery.products.every(product => product.quantityText !== undefined && product.unit)) {
      const groups = compactDeliveryItems(delivery.products.map(product => ({
        name: product.name, code: product.code, unit: product.unit || 'count',
        quantity: product.quantityText ?? String(product.quantity),
      })));
      return groups.map(product => `<tr class="delivery-row">
        <td>${toFaNumber(delivery.index)}</td>
        <td>${escapeHtml(product.name)}${product.code && product.code !== EMPTY ? `<div>کد محصول: ${escapeHtml(product.code)}</div>` : ''}</td>
        <td>${toFaNumber(Number(product.quantity), product.unit === 'count' ? 0 : 4)} ${escapeHtml(deliveryUnitLabel(product.unit))}</td>
        <td>${escapeHtml(delivery.date)}</td>
        ${options.hideReceiver ? '' : `<td>${escapeHtml(delivery.receiver)}</td>`}
        <td>${escapeHtml(delivery.notes)}</td>
      </tr>`).join('');
    }
    const productsLabel = delivery.products.length > 0
      ? delivery.products.map((product) => product.name).join('، ')
      : EMPTY;
    const amountLabel = delivery.products.length > 0
      ? delivery.products.map((product) => product.amountLabel).join('، ')
      : EMPTY;

    return `
      <tr class="delivery-row">
        <td>${toFaNumber(delivery.index)}</td>
        <td>${escapeHtml(productsLabel)}</td>
        <td>${escapeHtml(amountLabel)}</td>
        <td>${escapeHtml(delivery.date)}</td>
        ${options.hideReceiver ? '' : `<td>${escapeHtml(delivery.receiver)}</td>`}
        <td>${escapeHtml(delivery.notes)}</td>
      </tr>
    `;
  }).join('');
};

const renderPaymentRows = (
  payments: NormalizedPayment[],
  financials: NormalizedFinancials,
  options: PrintMoneyOptions = {}
): string => {
  if (!payments.length) {
    return `<tr><td colspan="9" class="empty-cell">${escapeHtml(EMPTY)}</td></tr>`;
  }

  const rows: string[] = [];
  payments.forEach((payment) => {
    rows.push(`
      <tr>
        <td>${toFaNumber(payment.index)}</td>
        <td>${escapeHtml(payment.methodLabel)}</td>
        <td>${formatPrintAmount(payment.amount, financials.currency, options)}</td>
        <td>${escapeHtml(payment.statusLabel)}</td>
        <td>${escapeHtml(payment.paymentDate)}</td>
        <td>${escapeHtml(payment.checkNumber)}</td>
        <td>${escapeHtml(payment.checkOwnerName)}</td>
        <td>${escapeHtml(payment.handoverDate)}</td>
        <td>${escapeHtml(payment.notes)}</td>
      </tr>
    `);

    payment.installments.forEach((installment) => {
      rows.push(`
        <tr class="sub-row">
          <td>—</td>
          <td>قسط ${toFaNumber(installment.index)}</td>
          <td>${formatPrintAmount(installment.amount, financials.currency, options)}</td>
          <td>${escapeHtml(installment.status)}</td>
          <td>${escapeHtml(installment.dueDate)}</td>
          <td>—</td>
          <td>—</td>
          <td>—</td>
          <td>${escapeHtml(installment.notes)}</td>
        </tr>
      `);
    });
  });

  if (financials.extraPaymentAmount > 0.01 && financials.extraPaymentReasonLabel) {
    rows.push(`
      <tr class="sub-row">
        <td>—</td>
        <td>${escapeHtml(financials.extraPaymentReasonLabel)}</td>
        <td>${formatPrintAmount(financials.extraPaymentAmount, financials.currency, options)}</td>
        <td>—</td>
        <td>—</td>
        <td>—</td>
        <td>—</td>
        <td>—</td>
        <td>${escapeHtml(financials.extraPaymentReasonLabel)}</td>
      </tr>
    `);
  }

  return rows.join('');
};

const renderFinancialSummary = (
  financials: NormalizedFinancials,
  options: PrintMoneyOptions = {}
): string => {
  const rows = [
    `<div><strong>جمع محصولات:</strong> ${formatPrintAmount(financials.productsTotal, financials.currency, options)}</div>`,
    financials.servicesTotal > 0 ? `<div><strong>جمع خدمات:</strong> ${formatPrintAmount(financials.servicesTotal, financials.currency, options)}</div>` : '',
    financials.cutsTotal > 0 ? `<div><strong>جمع برش:</strong> ${formatPrintAmount(financials.cutsTotal, financials.currency, options)}</div>` : '',
    financials.finishingTotal > 0 ? `<div><strong>جمع پرداخت سنگ:</strong> ${formatPrintAmount(financials.finishingTotal, financials.currency, options)}</div>` : '',
    financials.discountAmount > 0 ? `<div><strong>تخفیف قرارداد${financials.discountPercent > 0 ? ` (${toFaNumber(financials.discountPercent)}٪)` : ''}:</strong> ${formatPrintAmount(-financials.discountAmount, financials.currency, options)}</div>` : '',
    `<div><strong>مبلغ نهایی قرارداد:</strong> ${formatPrintAmount(financials.grandTotal, financials.currency, options)}</div>`,
    `<div><strong>واحد پول:</strong> ${escapeHtml(options.displayInRials ? 'ریال' : financials.currency)}</div>`
  ].filter(Boolean);

  return rows.join('');
};

const getContractHeaderMeta = (contract: RenderableContract) => {
  const contractData = contract.contractData || {};
  return {
    contractNumber: contract.contractNumber || contractData.contractNumber || EMPTY,
    contractDate: contractData.contractDate || formatDate(contract.createdAt),
    statusLabel: contractStatusLabel(contract)
  };
};

const variantTitle = (variant: ContractPrintVariant): string => {
  if (variant === 'custom') return 'چاپ سفارشی حسابداری';
  if (variant === 'accounting') return 'چاپ حسابداری';
  if (variant === 'production') return 'قرارداد فروش سنگ';
  if (variant === 'workshop') return 'چاپ نمره کارگاه';
  if (variant === 'summary') return 'خلاصه قرارداد';
  return 'چاپ نسخه اصلی';
};

const renderCompactMetadataSection = (
  contract: RenderableContract,
  options: {
    variant: ContractPrintVariant;
    customerName?: string;
    customerAddress?: string;
  }
): string => {
  if (options.variant === 'original' || options.variant === 'summary') return '';
  const { contractNumber, contractDate, statusLabel } = getContractHeaderMeta(contract);
  const salesAccountName = getUserName(contract.createdByUser);
  const accountingFields = options.variant === 'accounting' || options.variant === 'production'
    ? `
        <div><strong>حساب فروش:</strong> ${escapeHtml(salesAccountName)}</div>
      `
    : '';
  const workshopFields = options.variant === 'workshop'
    ? `
        <div><strong>نام مشتری:</strong> ${escapeHtml(options.customerName || EMPTY)}</div>
        <div class="full"><strong>پروژه/آدرس:</strong> ${escapeHtml(options.customerAddress || EMPTY)}</div>
      `
    : '';

  return `
    <section class="section compact-metadata">
      <h2>${escapeHtml(variantTitle(options.variant))}</h2>
      <div class="grid two-col balanced-info">
        <div><strong>شماره قرارداد:</strong> ${escapeHtml(contractNumber)}</div>
        <div><strong>تاریخ قرارداد:</strong> ${escapeHtml(contractDate)}</div>
        <div><strong>وضعیت هنگام چاپ:</strong> ${escapeHtml(statusLabel)}</div>
        <div><strong>زمان چاپ:</strong> ${escapeHtml(formatDateTime(new Date(), 'Asia/Tehran'))}</div>
        ${accountingFields}
        ${workshopFields}
      </div>
    </section>
  `;
};

export function renderContractPdfHeaderTemplate(contract: RenderableContract, customerOutput?: CustomerContractOutput,
  labels: { number?: string; date?: string; statusValue?: string } = {}): string {
  if (customerOutput) contract = { contractNumber: customerOutput.contractNumber, status: customerOutput.status, createdAt: customerOutput.contractDate };
  const { contractNumber, contractDate, statusLabel } = getContractHeaderMeta(contract);
  const logoMarkup = customerOutput ? `<div style="direction:rtl"><strong>${escapeHtml(customerOutput.seller.displayName)}</strong><div style="font-size:8px">تأمین و تحویل توسط سبلان</div></div>` : logoUrl
    ? `<img src="${escapeHtml(logoUrl, { localizeDigits: false })}" style="width:290px;height:66px;object-fit:contain;display:block;" />`
    : '';

  return `
    <style>${renderYekanFontFaces()}</style>
    <div style="width:100%;height:30mm;padding:4mm 5mm 0;box-sizing:border-box;font-family:'Yekan Bakh',Tahoma,Arial,sans-serif;font-size:9px;color:#1f2937;direction:rtl;">
      <div style="height:24mm;border:1px solid #d1d5db;border-radius:8px;padding:4px 10px 4px 5px;display:flex;align-items:center;justify-content:space-between;gap:12px;direction:ltr;background:#fff;box-sizing:border-box;overflow:hidden;">
        <div style="flex:1;display:flex;align-items:center;justify-content:flex-start;height:100%;direction:ltr;">${logoMarkup}</div>
        <div style="min-width:210px;text-align:right;direction:rtl;line-height:1.55;">
          <div><strong>${escapeHtml(labels.number || 'شماره قرارداد')}:</strong> ${escapeHtml(contractNumber)}</div>
          <div><strong>${escapeHtml(labels.date || 'تاریخ تنظیم')}:</strong> ${escapeHtml(contractDate)}</div>
          <div><strong>وضعیت هنگام چاپ:</strong> ${escapeHtml(labels.statusValue ?? statusLabel)}</div>
          <div><strong>صفحه:</strong> <span class="pageNumber"></span></div>
        </div>
      </div>
    </div>
  `;
}

export function renderReportPdfHeaderTemplate(meta: {
  title: string;
  reportRange: string;
  scopeLabel: string;
  generatedAt: string;
}): string {
  const logoMarkup = logoUrl
    ? `<img src="${escapeHtml(logoUrl, { localizeDigits: false })}" style="width:290px;height:66px;object-fit:contain;display:block;" />`
    : '';

  return `
    <style>${renderYekanFontFaces()}</style>
    <div style="width:100%;height:30mm;padding:4mm 5mm 0;box-sizing:border-box;font-family:'Yekan Bakh',Tahoma,Arial,sans-serif;font-size:9px;color:#1f2937;direction:rtl;">
      <div style="height:24mm;border:1px solid #d1d5db;border-radius:8px;padding:4px 10px 4px 5px;display:flex;align-items:center;justify-content:space-between;gap:12px;direction:ltr;background:#fff;box-sizing:border-box;overflow:hidden;">
        <div style="flex:1;display:flex;align-items:center;justify-content:flex-start;height:100%;direction:ltr;">${logoMarkup}</div>
        <div style="min-width:240px;text-align:right;direction:rtl;line-height:1.55;">
          <div><strong>عنوان گزارش:</strong> ${escapeHtml(meta.title)}</div>
          <div><strong>بازه گزارش:</strong> ${escapeHtml(meta.reportRange)}</div>
          <div><strong>دامنه داده:</strong> ${escapeHtml(meta.scopeLabel)}</div>
          <div><strong>زمان تولید:</strong> ${escapeHtml(meta.generatedAt)}</div>
          <div><strong>صفحه:</strong> <span class="pageNumber"></span></div>
        </div>
      </div>
    </div>
  `;
}

const customerMoney = (amount: string, output: CustomerContractOutput) =>
  `${formatMoneyNumber(amount)} ${output.totals.currency === 'IRR' ? 'ریال' : 'تومان'}`;

function renderCustomerProductRows(output: CustomerContractOutput, columns: Array<{ key: ContractPrintColumnKey }>, details: PartnerProductPrintDetails[] = []): string {
  const detailed = new Map(details.map(detail => [detail.productRowId, detail]));
  const rows = output.products.map((row, index) => {
    const physical = detailed.get(row.productRowId);
    if (physical) {
      const normalized = normalizeProducts({ items: [{ productRowId: row.productRowId,
        product: { code: row.productCode, namePersian: row.description }, productType: row.productType,
        quantity: row.quantity, pieceCount: row.count, billingUnit: row.unit, dimensions: `طول: ${row.lengthMeters || ''}m، عرض: ${row.widthMeters || ''}m`,
        unitPrice: row.retailUnitPrice, totalPrice: row.retailLineTotal || toNumber(row.quantity) * toNumber(row.retailUnitPrice) }] })[0];
      return '<tbody class="product-group">' + buildPartnerProductRows(normalized, physical, index + 1, output.totals.currency === 'IRR' ? 'ریال' : 'تومان').map(detail => {
        const cells: Partial<Record<ContractPrintColumnKey, string>> = { index: detail.indexLabel, code: detail.code, description: detail.description,
          category: detail.category, length: detail.length, width: detail.width, count: detail.count,
          linearMeasurement: detail.linearMeasurement, squareMeasurement: detail.squareMeasurement, rate: detail.rate, total: detail.total };
        return `<tr>${columns.map(column => `<td>${escapeHtml(cells[column.key] || EMPTY)}</td>`).join('')}</tr>`;
      }).join('') + '</tbody>';
    }
    const cells: Partial<Record<ContractPrintColumnKey, string>> = {
      index: escapeHtml(String(index + 1)),
      code: escapeHtml(row.productCode || EMPTY),
      description: `${escapeHtml(row.description)}<div>مقدار قراردادی: ${escapeHtml(row.quantity)} ${escapeHtml(deliveryUnitLabel(row.unit))}</div>`,
      category: escapeHtml(productTypeLabel(row.productType) || row.productType || EMPTY),
      length: escapeHtml(row.lengthMeters || EMPTY),
      width: escapeHtml(row.widthMeters || EMPTY),
      count: escapeHtml(row.count || EMPTY),
      linearMeasurement: escapeHtml(row.unit === 'm' ? row.quantity : row.lengthMeters || EMPTY),
      squareMeasurement: escapeHtml(row.areaSquareMeters || (row.unit === 'm2' ? row.quantity : EMPTY)),
      rate: customerMoney(row.retailUnitPrice, output),
      total: customerMoney(row.retailLineTotal || row.retailUnitPrice, output),
    };
    return `<tbody class="product-group"><tr>${columns.map(column => `<td>${cells[column.key] || EMPTY}</td>`).join('')}</tr></tbody>`;
  });
  const totals = [['جمع خالص', output.totals.net], ['تخفیف', output.totals.discount],
    ['مالیات', output.totals.tax], ['هزینه‌ها', output.totals.charges], ['مبلغ نهایی قرارداد', output.totals.payable]];
  return rows.join('') + '<tbody>' + totals.map(([label, amount]) => `<tr><td colspan="${columns.length - 1}">${label}</td><td>${customerMoney(amount, output)}</td></tr>`).join('') + '</tbody>';
}

function renderCustomerDeliveryRows(output: CustomerContractOutput): string {
  const products = new Map(output.products.map(row => [row.productRowId, row]));
  return output.deliveries.flatMap((delivery, index) => {
    const physical = delivery.items.map(item => ({ rowId: item.productRowId, quantity: item.quantity, execution: false }));
    const services = (delivery.serviceItems ?? []).map(item => ({ rowId: item.serviceRowId, quantity: item.quantity, execution: true }));
    const grouped = compactDeliveryItems([...physical, ...services].map(item => {
      const product = products.get(item.rowId);
      return { name: product?.description || '', code: product?.productCode, unit: product?.unit || 'count',
        quantity: item.quantity, execution: item.execution };
    }));
    return grouped.map(item => `<tr class="delivery-row">
      <td>${escapeHtml(String(index + 1))}</td>
      <td>${item.execution ? 'اجرای خدمت: ' : ''}${escapeHtml(item.name)}${item.code ? `<div>کد محصول: ${escapeHtml(item.code)}</div>` : ''}</td>
      <td>${escapeHtml(item.quantity)} ${escapeHtml(deliveryUnitLabel(item.unit))}</td>
      <td>${escapeHtml(formatDate(delivery.date))}</td><td>${escapeHtml(output.customer.displayName)}</td><td>${escapeHtml(delivery.destination)}</td>
    </tr>`);
  }).join('');
}

function renderCustomerPaymentRows(output: CustomerContractOutput): string {
  const methods: Record<string, string> = { CASH: 'نقد', BANK_TRANSFER: 'انتقال بانکی', CHECK: 'چک', CREDIT: 'اعتباری' };
  return output.customerPaymentPlan.installments.map((payment, index) => `<tr>
    <td>${escapeHtml(String(index + 1))}</td><td>${escapeHtml(methods[payment.method] || 'روش ثبت‌شده')}${payment.subtype ? ` - ${escapeHtml(customerPaymentSubtypeLabel(payment.subtype))}` : ''}</td>
    <td>${customerMoney(payment.amount.amount, output)}</td><td>برنامه پرداخت</td>
    <td>${escapeHtml(formatDate(payment.dueDate))}</td><td>${escapeHtml(payment.check?.number || EMPTY)}</td><td>—</td><td>${payment.check ? escapeHtml(formatDate(payment.check.dueDate)) : EMPTY}</td><td>${escapeHtml([payment.check?.bank, payment.notes].filter(Boolean).join(' - ') || EMPTY)}</td>
  </tr>`).join('');
}

/** Called only after the customer-output boundary validates schema and hash.
 * Both PDF and browser print consume this same existing contract template. */
export function renderCustomerContractPrint(output: CustomerContractOutput, printDetails: PartnerProductPrintDetails[] = []) {
  const contract: RenderableContract = {
    contractNumber: output.contractNumber, status: output.status, createdAt: output.contractDate,
  };
  return {
    htmlContent: renderContractHtml(contract, { customerOutput: output, customerPrintDetails: printDetails, firstPageHeader: true }),
    headerTemplate: '<span></span>',
  };
}

type RenderContractHtmlOptions = {
  /** Accounting workspace currency is independent of the selected print layout. */
  displayInRials?: boolean;
  unavailableMoneyLabel?: string;
  /** Internal typed adapter only; validate/hash-check at the output boundary. */
  customerOutput?: CustomerContractOutput;
  customerPrintDetails?: PartnerProductPrintDetails[];
  reservePdfHeaderSpace?: boolean;
  /** Partner PDFs keep the header in document flow so later pages reclaim its space. */
  firstPageHeader?: boolean;
  variant?: ContractPrintVariant;
  customPrint?: ContractCustomPrintOptions;
  finishingCodeById?: Record<string, string>;
  subServiceById?: Record<string, {
    code: string;
    name: string;
    pricePerMeter: number;
    calculationBase: string;
  }>;
};

export function renderContractHtml(contract: RenderableContract, options: RenderContractHtmlOptions = {}): string {
  const output = options.customerOutput;
  // A mixed caller cannot carry legacy entity facts into the customer path.
  if (output) contract = { contractNumber: output.contractNumber, status: output.status, createdAt: output.contractDate };
  const variant = options.variant || 'original';
  if ((variant === 'production' || variant === 'workshop') && options.firstPageHeader === undefined) {
    options = { ...options, firstPageHeader: true };
  }
  const isAccountingVariant = variant === 'accounting' || variant === 'production';
  const displayInRials = isAccountingVariant || options.displayInRials === true;
  const isWorkshopVariant = variant === 'workshop';
  const isCustomVariant = variant === 'custom';
  const isSummaryVariant = variant === 'summary';
  const customPrint = isCustomVariant
    ? (options.customPrint || {})
    : isSummaryVariant
      ? { productRowsMode: 'summarized' as const }
      : {};
  const priceFormatOptions: PrintMoneyOptions = {
    ...(displayInRials ? { displayInRials: true } : {}),
    ...(options.unavailableMoneyLabel ? { unavailableMoneyLabel: options.unavailableMoneyLabel } : {}),
  };
  const showFormalSection = variant === 'original' || isSummaryVariant;
  const showCustomerSection = !isWorkshopVariant && customPrint.showCustomerSection !== false;
  const showProductsSection = customPrint.showProductsSection !== false;
  const showPriceColumns = !isWorkshopVariant && customPrint.showPrices !== false;
  const showDeliverySection = customPrint.showDeliverySection !== false;
  const showPaymentSection = variant !== 'production' && !isWorkshopVariant && customPrint.showPaymentSection !== false;
  const showDigitalConfirmation = variant === 'original' || isSummaryVariant;
  const showLegalNotes = variant === 'original' || isSummaryVariant;
  const showSignatures = variant === 'original' || isSummaryVariant;
  const contractData = contract.contractData || {};
  const customer = contract.customer || contractData.customer || {};
  const project = output?.project ? { projectName: output.project.title, address: output.project.address,
    projectManagerName: output.project.managerName } : contractData.project || {};

  const normalizedProducts = normalizeProducts(contract, {
    finishingCodeById: options.finishingCodeById,
    subServiceById: options.subServiceById
  });
  const normalizedStandaloneServices = normalizeStandaloneServices(contract);
  const normalizedDeliveries = normalizeDeliveries(contract, normalizedProducts, normalizedStandaloneServices);
  const normalizedPayments = normalizePayments(contract);
  const financials = normalizeFinancials(contract, normalizedProducts, normalizedStandaloneServices);

  const { contractNumber } = getContractHeaderMeta(contract);
  const sellerName = output?.seller.displayName || getUserName(contract.createdByUser);
  const sellerPhone = output?.seller.phone || getSellerPhone(contract.createdByUser);

  const customerName = output?.customer.displayName || `${customer.firstName || ''} ${customer.lastName || ''}`.trim() || customer.companyName || EMPTY;
  const customerPhone = output?.customer.phone || getCustomerPhone(customer, contractData);
  const customerNationalCode = customer.nationalCode || contractData.customer?.nationalCode || EMPTY;
  const customerAddress = output?.customer.address || project.address || customer.workAddress || customer.homeAddress || customer.address || EMPTY;
  const projectAddress = output?.project?.address || project.address || customerAddress;
  const projectName = project.projectName || EMPTY;
  const projectManagerName = project.projectManagerName || customer.projectManagerName || EMPTY;
  const projectManagerNumber = project.projectManagerNumber || customer.projectManagerNumber || EMPTY;

  const digitalConfirmation = contract.signatures?.digitalConfirmation || null;
  const productColumns: Record<ContractPrintColumnKey, boolean> = {
    index: customPrint.columns?.index !== false,
    code: customPrint.columns?.code !== false,
    description: customPrint.columns?.description !== false,
    category: customPrint.columns?.category !== false,
    length: customPrint.columns?.length !== false,
    width: customPrint.columns?.width !== false,
    linearMeasurement: customPrint.columns?.linearMeasurement ?? customPrint.columns?.measurement !== false,
    squareMeasurement: customPrint.columns?.squareMeasurement ?? customPrint.columns?.measurement !== false,
    measurement: false,
    count: customPrint.columns?.count !== false,
    rate: showPriceColumns && customPrint.columns?.rate !== false,
    total: showPriceColumns && customPrint.columns?.total !== false
  };
  if (!Object.values(productColumns).some(Boolean)) {
    productColumns.description = true;
  }
  const productColumnDefinitions: Array<{ key: ContractPrintColumnKey; className: string; label: string }> = [
    { key: 'index', className: 'main-index-col', label: 'ردیف' },
    { key: 'code', className: 'main-code-col', label: 'کد' },
    { key: 'description', className: 'main-description-col', label: 'شرح' },
    { key: 'category', className: 'main-category-col', label: 'دسته' },
    { key: 'length', className: 'main-length-col', label: 'طول - متر' },
    { key: 'width', className: 'main-width-col', label: 'عرض - متر' },
    { key: 'count', className: 'main-area-col', label: 'تعداد' },
    { key: 'linearMeasurement', className: 'main-linear-col', label: 'متر طول' },
    { key: 'squareMeasurement', className: 'main-square-col', label: 'متر مربع' },
    { key: 'rate', className: 'main-rate-col', label: `نرخ - ${output ? (output.totals.currency === 'IRR' ? 'ریال' : 'تومان') : displayInRials ? 'ریال' : 'تومان'}` },
    { key: 'total', className: 'main-total-col', label: `مبلغ کل - ${output ? (output.totals.currency === 'IRR' ? 'ریال' : 'تومان') : displayInRials ? 'ریال' : 'تومان'}` }
  ];
  const visibleProductColumnDefinitions = productColumnDefinitions.filter((column) => productColumns[column.key]);

  return `
  <div class="sheet ${isWorkshopVariant ? 'workshop-print' : ''} ${output ? 'customer-output' : ''}${options.firstPageHeader ? ' partner-first-page-header' : ''}">
    ${options.firstPageHeader ? `<div class="first-page-header">${renderContractPdfHeaderTemplate(contract, output).replace('<span class="pageNumber"></span>', '<span>۱</span>')}</div>` : ''}
    ${renderCompactMetadataSection(contract, { variant, customerName, customerAddress })}

    ${showFormalSection ? `<section class="section">
      <h2>قرارداد رسمی فروش و اجرای خدمات سنگ</h2>
      <div class="grid two-col balanced-info">
        <div><strong>آدرس مجموعه:</strong> ${escapeHtml(output?.seller.address || SELLER_ADDRESS)}</div>
        <div><strong>شماره تماس مجموعه:</strong> <span class="ltr-value">${escapeHtml(output?.seller.phone || COMPANY_PHONE)}</span></div>
        <div><strong>${output ? 'فروشنده:' : 'ایجاد کننده:'}</strong> ${escapeHtml(sellerName)}</div>
        <div><strong>شماره تماس فروشنده:</strong> <span class="ltr-value">${escapeHtml(sellerPhone)}</span></div>
      </div>
    </section>` : ''}

    ${showCustomerSection ? `<section class="section">
      <h2>مشخصات مشتری و پروژه</h2>
      <div class="grid two-col balanced-info">
        <div><strong>نام مشتری:</strong> ${escapeHtml(customerName)}</div>
        ${output ? '' : `<div><strong>کد ملی:</strong> ${escapeHtml(customerNationalCode)}</div>`}
        <div><strong>شماره تماس:</strong> ${escapeHtml(customerPhone)}</div>
        <div><strong>نام برند/شرکت:</strong> ${escapeHtml(customer.companyName || customer.brandName || EMPTY)}</div>
        <div><strong>نام پروژه:</strong> ${escapeHtml(projectName)}</div>
        <div><strong>آدرس پروژه:</strong> ${escapeHtml(projectAddress)}</div>
        <div><strong>مدیر پروژه:</strong> ${escapeHtml(projectManagerName)}</div>
        <div><strong>شماره مدیر پروژه:</strong> ${escapeHtml(projectManagerNumber)}</div>
      </div>
    </section>` : ''}

    ${showProductsSection ? `<section class="section">
      <h2>جدول اصلی محصولات</h2>
      <table class="main-products-table">
        <colgroup>
          ${visibleProductColumnDefinitions.map((column) => `<col class="${column.className}" />`).join('')}
        </colgroup>
        <thead>
          <tr>
            ${visibleProductColumnDefinitions.map((column) => `<th>${column.label}</th>`).join('')}
          </tr>
        </thead>
        ${output ? renderCustomerProductRows(output, visibleProductColumnDefinitions, options.customerPrintDetails) : renderProductMainRows(normalizedProducts, normalizedStandaloneServices, financials.currency, financials.grandTotal, financials, {
            hidePrices: !showPriceColumns,
            accountingDetail: isAccountingVariant,
            productRowsMode: customPrint.productRowsMode || (customPrint.preset === 'summarized' ? 'summarized' : 'detailed'),
            showExplanatoryRows: customPrint.showExplanatoryRows,
            showTotals: customPrint.showTotals,
            showNotes: customPrint.showNotes,
            columns: productColumns,
            ...priceFormatOptions
          })}
      </table>
    </section>` : ''}

    ${showDeliverySection ? `<section class="section">
      <h2>برنامه تحویل</h2>
      <table class="delivery-table">
        <colgroup>
          <col class="delivery-index-col" />
          <col class="delivery-items-col" />
          <col class="delivery-amount-col" />
          <col class="delivery-date-col" />
          ${isWorkshopVariant ? '' : '<col class="delivery-receiver-col" />'}
          <col class="delivery-notes-col" />
        </colgroup>
        <thead>
          <tr>
            <th>ردیف</th>
            <th>اقلام</th>
            <th>متراژ</th>
            <th>تاریخ تحویل</th>
            ${isWorkshopVariant ? '' : `
            <th>تحویل‌گیرنده</th>
            `}
            <th>توضیحات</th>
          </tr>
        </thead>
        <tbody>
          ${output ? renderCustomerDeliveryRows(output) : renderDeliveryRows(normalizedDeliveries, { hideReceiver: isWorkshopVariant, compact: options.firstPageHeader })}
        </tbody>
      </table>
      ${output ? '' : `<p class="section-note">${escapeHtml(DELIVERY_NOTE)}</p>`}
    </section>` : ''}

    ${showPaymentSection ? `<section class="section${options.firstPageHeader ? ' print-payment' : ''}">
      <h2>برنامه پرداخت</h2>
      <table>
        <thead>
          <tr>
            <th>ردیف</th>
            <th>روش پرداخت</th>
            <th>مبلغ</th>
            <th>وضعیت</th>
            <th>تاریخ پرداخت/سررسید</th>
            <th>شماره چک</th>
            <th>صاحب چک</th>
            <th>تاریخ تحویل چک</th>
            <th>توضیحات</th>
          </tr>
        </thead>
        <tbody>
          ${output ? renderCustomerPaymentRows(output) : renderPaymentRows(normalizedPayments, financials, priceFormatOptions)}
        </tbody>
      </table>
      ${output ? '' : `<p class="section-note">${escapeHtml(PAYMENT_NOTE)}</p>`}
    </section>` : ''}

    ${showDigitalConfirmation ? `<section class="section">
      <h2>وضعیت تایید دیجیتال</h2>
      <div class="grid two-col">
        <div><strong>وضعیت:</strong> ${escapeHtml(output ? ({ NOT_SENT: 'ارسال نشده', PENDING: 'در انتظار تأیید', VERIFIED: 'تأیید شده', INVALIDATED: 'باطل شده' }[output.confirmation]) : digitalConfirmation?.status || EMPTY)}</div>
        <div><strong>شماره تایید:</strong> ${escapeHtml(digitalConfirmation?.phoneNumber || EMPTY)}</div>
        <div><strong>زمان ارسال:</strong> ${escapeHtml(formatDateTime(digitalConfirmation?.sentAt))}</div>
        <div><strong>زمان تایید:</strong> ${escapeHtml(formatDateTime(digitalConfirmation?.verifiedAt))}</div>
      </div>
    </section>` : ''}

    ${showLegalNotes ? `<section class="section">
      <h2>توضیحات</h2>
      ${contract.notes ? `<p class="notes">${escapeHtml(contract.notes)}</p>` : ''}
      ${output ? `<p class="notes">${escapeHtml(output.legalText)}</p>` : `<ol class="legal-list">
        <li>خریدار با امضای این قرارداد، نوع سنگ، ابعاد، ضخامت، متراژ، تعداد، کیفیت، فرآوری، قیمت و سایر مشخصات مندرج در قرارداد را تأیید می‌نماید.</li>
        <li>با توجه به ماهیت طبیعی سنگ، تفاوت‌های متعارف در رنگ، طرح، رگه، بافت، خلل و فرج و سایر ویژگی‌های طبیعی، مغایرت یا عیب محسوب نمی‌شود.</li>
        <li>خریدار موظف است کالا را هنگام تحویل از نظر نوع، تعداد، متراژ، سلامت ظاهری و انطباق با سفارش بررسی نماید. هرگونه ادعای مغایرت یا کسری باید حداکثر ظرف ۲۴ ساعت اعلام گردد؛ در غیر این صورت کالا مورد تأیید خریدار تلقی خواهد شد.</li>
        <li>تحویل‌گیرنده کالا، امضاکننده اسناد حمل یا هر شخص معرفی‌شده از سوی خریدار، نماینده قانونی خریدار محسوب می‌گردد و تأیید وی به منزله تأیید خریدار خواهد بود.</li>
        <li>هزینه حمل، تخلیه، جابجایی، انبارش، برش و نصب کالا بر عهده خریدار بوده و مسئولیت کالا پس از تحویل به خریدار یا نماینده وی منتقل می‌گردد.</li>
        <li>کالاهای فرآوری‌شده، برش‌خورده، تولیدی یا سفارشی پس از تأیید سفارش توسط خریدار، قابل مرجوع یا استرداد نمی‌باشند.</li>
        <li>در صورت عدم پرداخت هر یک از تعهدات مالی در سررسید مقرر، فروشنده حق توقف تحویل سفارش، مطالبه کلیه مطالبات، خسارات قانونی، هزینه‌های دادرسی و حق‌الوکاله را خواهد داشت.</li>
        <li>اعتبار این قرارداد منوط به تسویه کامل و به‌موقع کلیه تعهدات مالی خریدار در مواعد مقرر می‌باشد و عدم پرداخت، موجب سلب حقوق قانونی فروشنده در مطالبه مطالبات و خسارات نخواهد بود.</li>
        <li>امضای این قرارداد به منزله مطالعه، پذیرش و تأیید کامل مفاد آن توسط خریدار می‌باشد.</li>
      </ol>`}
    </section>` : ''}

    ${showSignatures ? `<section class="section signatures">
      <div class="sign-box"><strong>امضا و مهر فروشنده</strong></div>
      <div class="sign-box"><strong>امضا و اثر انگشت خریدار</strong></div>
      <div class="sign-box"><strong>تایید نهایی اجرا</strong></div>
    </section>` : ''}
    ${output ? output.signatures.map(signature => `<p>${escapeHtml(signature.name)} - ${escapeHtml(signature.signedAt)}</p>`).join('') : ''}

    <footer class="footer">
      <span>${output ? 'تأمین و تحویل توسط سبلان' : 'نسخه چاپی قرارداد - سامانه سبلان'}</span>
      <span>تاریخ چاپ: ${escapeHtml(formatDateTime(new Date(), 'Asia/Tehran'))}</span>
      <span>شماره قرارداد: ${escapeHtml(contractNumber)}</span>
    </footer>
  </div>

  <style>
    ${renderYekanFontFaces()}

    .customer-output tr { break-inside: avoid; page-break-inside: avoid; }
    .main-products-table > .product-group { break-inside: avoid; page-break-inside: avoid; }
    .customer-output .section h2 { break-after: avoid; page-break-after: avoid; }
    .customer-output .section:has(> .grid) { break-inside: avoid; page-break-inside: avoid; }

    @page {
      size: A4 portrait;
      margin: ${options.firstPageHeader ? '5mm' : options.reservePdfHeaderSpace ? '50mm 5mm 5mm 5mm' : variant === 'production' || isWorkshopVariant ? '8mm 6mm 10mm' : '0'};
    }

    * {
      box-sizing: border-box;
    }

    body {
      margin: 0;
      color: #111827;
      direction: rtl;
      font-size: 11px;
      line-height: 1.7;
      font-family: 'Yekan Bakh', Tahoma, Arial, sans-serif;
      background: #ffffff;
    }

    .sheet {
      width: 100%;
    }

    .contract-header {
      border: 1px solid #d1d5db;
      border-radius: 8px;
      padding: 12px;
      margin-bottom: 10px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      direction: ltr;
    }

    .brand-logo {
      flex: 1;
      display: flex;
      justify-content: flex-start;
      align-items: center;
      min-height: 58px;
      direction: ltr;
    }

    .brand-logo img {
      max-width: 190px;
      max-height: 58px;
      object-fit: contain;
    }

    .meta {
      min-width: 190px;
      text-align: right;
      direction: rtl;
      font-size: 10px;
      color: #374151;
      line-height: 1.7;
    }

    .ltr-value {
      direction: ltr;
      unicode-bidi: isolate;
      display: inline-block;
      white-space: nowrap;
    }

    .section {
      margin-bottom: 10px;
      border: 1px solid #e5e7eb;
      border-radius: 8px;
      padding: 8px 10px;
      break-inside: auto;
    }

    .section h2 {
      margin: 0 0 8px;
      font-size: 13px;
      border-bottom: 1px dashed #d1d5db;
      padding-bottom: 3px;
    }

    .section h3 {
      margin: 0 0 6px;
      font-size: 12px;
    }

    .section h4 {
      margin: 8px 0 6px;
      font-size: 11px;
    }

    .grid {
      display: grid;
      gap: 5px 12px;
    }

    .two-col {
      grid-template-columns: 1fr 1fr;
    }

    .balanced-info > div {
      min-width: 0;
      line-height: 1.8;
      overflow-wrap: anywhere;
    }

    .full {
      grid-column: 1 / -1;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
      font-size: 10px;
    }

    thead {
      display: table-header-group;
    }

    tbody {
      display: table-row-group;
    }

    th,
    td {
      border: 1px solid #d1d5db;
      padding: 4px 5px;
      vertical-align: top;
      word-break: break-word;
      overflow-wrap: break-word;
    }

    th {
      background: #f3f4f6;
      font-weight: 700;
    }

    .main-index-col {
      width: 4%;
    }

    .main-code-col {
      width: 9%;
    }

    .main-description-col {
      width: 24%;
    }

    .main-category-col {
      width: 7%;
    }

    .main-length-col {
      width: 7%;
    }

    .main-width-col {
      width: 7%;
    }

    .main-linear-col {
      width: 7%;
    }

    .main-square-col {
      width: 8%;
    }

    .main-area-col {
      width: 5%;
    }

    .main-rate-col {
      width: 9%;
    }

    .main-total-col {
      width: 13%;
    }

    .workshop-print .main-code-col {
      width: 13%;
    }

    .workshop-print .main-description-col {
      width: 30%;
    }

    .workshop-print .main-length-col {
      width: 11%;
    }

    .workshop-print .main-width-col {
      width: 10%;
    }

    .workshop-print .main-linear-col {
      width: 8%;
    }

    .workshop-print .main-square-col {
      width: 9%;
    }

    .workshop-print .main-area-col {
      width: 7%;
    }

    .main-products-table th,
    .main-products-table td {
      border: 1.25px solid #9ca3af;
    }

    .main-products-table th:first-child,
    .main-products-table td:first-child {
      padding-left: 2px;
      padding-right: 2px;
      text-align: center;
    }

    .main-products-table td:nth-child(3) {
      line-height: 1.65;
    }

    .main-products-table .total-row td:first-child {
      text-align: right;
    }

    .main-products-table .total-row td:last-child,
    .main-products-table td:last-child {
      overflow-wrap: normal;
      word-break: normal;
    }

    .description-detail-row td {
      background: #f8fafc;
      color: #4b5563;
      font-size: 9.25px;
      line-height: 1.7;
      padding-top: 5px;
      padding-bottom: 5px;
    }

    .description-detail-row td:first-child {
      background: #f1f5f9;
      font-weight: 700;
    }

    .delivery-index-col {
      width: 6%;
    }

    .delivery-items-col {
      width: 38%;
    }

    .delivery-amount-col {
      width: 13%;
    }

    .delivery-date-col {
      width: 15%;
    }

    .delivery-receiver-col {
      width: 14%;
    }

    .delivery-notes-col {
      width: 14%;
    }

    .delivery-table th,
    .delivery-table td {
      vertical-align: middle;
    }

    .delivery-row td:nth-child(2) {
      text-align: right;
      line-height: 1.7;
    }

    .delivery-row td:nth-child(3),
    .delivery-row td:nth-child(4) {
      white-space: normal;
      text-align: center;
    }

    .empty,
    .empty-cell {
      color: #6b7280;
      text-align: center;
    }

    .sub-row td {
      background: #fafafa;
      color: #374151;
    }

    .rial-equivalent {
      display: inline-block;
      color: #4b5563;
      font-size: 9px;
      line-height: 1.45;
      white-space: normal;
    }

    .total-row td {
      background: #f3f4f6;
      font-weight: 700;
    }

    .discount-row td {
      background: #fff7ed;
      color: #9a3412;
      font-weight: 600;
    }

    .section-note {
      margin: 6px 0 0;
      color: #4b5563;
      font-size: 9.5px;
    }

    .notes,
    .legal {
      margin: 0 0 6px;
      text-align: justify;
    }

    .legal-list {
      margin: 0;
      padding-right: 18px;
      text-align: justify;
    }

    .legal-list li {
      margin-bottom: 4px;
    }

    .contract-header,
    .signatures,
    .footer {
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .signatures {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 10px;
      min-height: 80px;
      align-items: stretch;
    }

    .sign-box {
      border: 1px dashed #9ca3af;
      border-radius: 4px;
      padding: 8px;
      min-height: 70px;
      display: flex;
      align-items: flex-end;
      justify-content: center;
      text-align: center;
    }

    .footer {
      margin-top: 8px;
      padding-top: 6px;
      border-top: 1px solid #d1d5db;
      display: flex;
      justify-content: space-between;
      font-size: 9px;
      color: #6b7280;
    }

    .partner-first-page-header .first-page-header {
      height: 29mm;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .partner-first-page-header .first-page-header > div {
      transform: translateY(-3mm);
      padding-left: 0 !important;
      padding-right: 0 !important;
    }
    .partner-first-page-header .main-products-table > .product-group {
      break-inside: auto;
      page-break-inside: auto;
    }
    .partner-first-page-header .main-products-table tr {
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .partner-first-page-header .section h2 { break-after: avoid; page-break-after: avoid; }
    .partner-first-page-header .delivery-table tr { break-inside: avoid; page-break-inside: avoid; }
    .partner-first-page-header .print-payment {
      padding-top: 4px;
      padding-bottom: 4px;
    }
    .partner-first-page-header .print-payment .section-note {
      margin-top: 2px;
      line-height: 1.3;
    }
    .partner-first-page-header .section:has(+ .footer) { margin-bottom: 0; }
    .partner-first-page-header .footer { margin-top: 2px; padding-top: 2px; }

  </style>
  `;
}
