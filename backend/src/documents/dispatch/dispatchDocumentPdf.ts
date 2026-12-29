import {
  formatIssueTime, printSection, shipmentHeader, shipmentHtml, shipmentItemTable, shipmentParties,
  loadedProductMeasurements, shipmentSignature, shipmentTable, shipmentTerms, shipmentUnitLabel,
  type BuyerDeliveryPrintStatus,
} from './dispatchPrintLayout';
import type { WaybillPrintData } from '../../services/dispatchDocuments/contracts';
import crypto from 'node:crypto';
import { generatePdfBufferFromHtml } from '../../utils/pdf';
import { getPrintTemplateLogoDataUri, renderYekanFontFaces } from '../../utils/printTemplate';

export type DispatchDocumentKind = 'WAYBILL' | 'STATEMENT' | 'STATEMENT_ADJUSTMENT';

type CommonRenderInput = {
  schemaVersion: 1;
  documentId: string;
  waybillNumber: string;
  issuedAt: string;
  customerName: string;
  projectOrDestination: string;
  vehiclePlate: string;
  templateVersion: string;
  reconstructionLabel?: 'LEGACY_RECONSTRUCTED';
};

type QuantityLine = {
  contractItemId: string;
  productRowId: string;
  label: string;
  unit: string;
  quantity: string;
};

type MonetaryLine = QuantityLine & {
  grossAmount: string;
  allocatedDiscount: string;
  netAmount: string;
};

type PartnerQuantityLine = Omit<QuantityLine, 'contractItemId'>;
type PartnerMonetaryLine = PartnerQuantityLine & {
  grossAmount: string;
  allocatedDiscount: string;
  netAmount: string;
};

export type DispatchDocumentRenderData = CommonRenderInput & ({
  kind: 'WAYBILL';
  driverName?: string;
  voided?: boolean;
  buyerDelivery?: BuyerDeliveryPrintStatus;
  print?: WaybillPrintData;
  payload: {
    allocationRevisionId: string;
    contracts: Array<{
      contractId: string;
      contractNumber: string;
      lines: QuantityLine[];
    }>;
  } | {
    sourceKind: 'PARTNER_CASE';
    allocationRevisionId: string;
    caseNumber: string;
    deliveryReference: string;
    lines: PartnerQuantityLine[];
  };
} | {
  kind: 'STATEMENT';
  payload: {
    currency: string;
    contracts: Array<{
      contractId: string;
      contractNumber: string;
      lines: MonetaryLine[];
      grossAmount: string;
      allocatedDiscount: string;
      netAmount: string;
    }>;
    grossAmount: string;
    allocatedDiscount: string;
    netAmount: string;
  } | {
    sourceKind: 'PARTNER_CASE';
    caseNumber: string;
    deliveryReference: string;
    currency: string;
    lines: PartnerMonetaryLine[];
    grossAmount: string;
    allocatedDiscount: string;
    netAmount: string;
  };
} | {
  kind: 'STATEMENT_ADJUSTMENT';
  payload: {
    sequence: number;
    originalStatementDocumentId: string;
    reason: string;
    currency: string;
    lines: Array<{
      contractId: string;
      contractItemId: string;
      productRowId: string;
      label: string;
      unit: string;
      quantityDelta: string;
      grossAmountDelta: string;
      discountDelta: string;
      netAmountDelta: string;
    }>;
    grossAmountDelta: string;
    discountDelta: string;
    netAmountDelta: string;
  };
});

export type DispatchDocumentAssets = {
  logoDataUri: string;
  fontFacesCss: string;
};

export type RenderedDispatchDocument = {
  bytes: Buffer;
  metadata: {
    documentId: string;
    kind: DispatchDocumentKind;
    mimeType: 'application/pdf';
    size: number;
    sha256: string;
    templateVersion: string;
    generatorVersion: 'chromium-pdf-v1';
  };
};

const faDigits = '۰۱۲۳۴۵۶۷۸۹';
const escapeHtml = (value: unknown): string => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const localizeDigits = (value: string): string => value.replace(/\d/g, (digit) => faDigits[Number(digit)]);

const formatExactQuantity = (value: string): string => {
  const normalized = value.trim();
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(normalized)) throw new Error(`Invalid canonical quantity: ${value}`);
  const sign = normalized.startsWith('-') ? '−' : normalized.startsWith('+') ? '+' : '';
  const unsigned = normalized.replace(/^[+-]/, '');
  return `${sign}${localizeDigits(unsigned.replace('.', '٫'))}`;
};

const roundCanonicalDecimal = (value: string): bigint => {
  const normalized = value.trim();
  const match = normalized.match(/^([+-]?)(\d+)(?:\.(\d+))?$/);
  if (!match) throw new Error(`Invalid canonical monetary amount: ${value}`);
  const [, sign, integer, fraction = ''] = match;
  let rounded = BigInt(integer);
  if ((fraction[0] || '0') >= '5') rounded += 1n;
  return sign === '-' ? -rounded : rounded;
};

const formatMoney = (value: string): string => {
  const rounded = roundCanonicalDecimal(value);
  const negative = rounded < 0n;
  const grouped = (negative ? -rounded : rounded).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '٬');
  return `${negative ? '−' : ''}${localizeDigits(grouped)}`;
};

const formatSignedMoney = (value: string): string => {
  const formatted = formatMoney(value);
  return value.trim().startsWith('+') && !formatted.startsWith('−') ? `+${formatted}` : formatted;
};

const formatIssuedAt = (value: string): string => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`Invalid issuedAt: ${value}`);
  return date.toLocaleDateString('fa-IR', { timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit' });
};

export const loadDispatchDocumentAssets = (): DispatchDocumentAssets => ({
  logoDataUri: getPrintTemplateLogoDataUri(),
  fontFacesCss: renderYekanFontFaces(),
});

const documentTitle = (input: DispatchDocumentRenderData): string => input.kind === 'WAYBILL'
  ? 'بارنامه خروج محموله'
  : input.kind === 'STATEMENT'
    ? 'صورت‌حساب محموله مشتری'
    : 'اصلاحیه صورت‌حساب محموله';

const printedNumber = (input: DispatchDocumentRenderData): string => input.kind === 'STATEMENT_ADJUSTMENT'
  ? `${input.waybillNumber} / اصلاحیه ${localizeDigits(String(input.payload.sequence))}`
  : input.waybillNumber;

export const renderDispatchDocumentHeaderTemplate = (
  input: DispatchDocumentRenderData,
  assets: DispatchDocumentAssets = loadDispatchDocumentAssets(),
): string => `<style>${assets.fontFacesCss}*{box-sizing:border-box}.page-header{width:100%;height:20mm;margin:0 9mm;padding:2mm 0 1.5mm;display:grid;grid-template-columns:13mm 1fr auto;align-items:center;gap:3mm;border-bottom:1px solid #176653;color:#17212b;font-family:'Yekan Bakh',Tahoma,Arial,sans-serif;direction:rtl}.page-header img{width:11mm;height:11mm;object-fit:contain}.page-header strong{display:block;font-size:9px}.page-header small{display:block;color:#64716d;font-size:7px}.page-identity{text-align:left;direction:rtl;font-size:7.5px}.page-identity b{direction:ltr;unicode-bidi:isolate}.page-count{margin-top:1mm;color:#64716d}.page-count .pageNumber,.page-count .totalPages{font-weight:700}${input.kind === 'WAYBILL' ? '.page-header{border-bottom:0;color:#111827;grid-template-columns:38mm 1fr auto}.page-header img{width:38mm;height:16mm}.page-header small,.page-count{color:#374151}' : ''}</style><div class="page-header"><img src="${escapeHtml(assets.logoDataUri)}" alt=""><div><strong>صنایع سنگ سبلان · ${documentTitle(input)}${input.reconstructionLabel === 'LEGACY_RECONSTRUCTED' ? ' · نسخه بازسازی‌شده' : ''}</strong><small>${escapeHtml(input.customerName)} · ${escapeHtml(input.vehiclePlate)}</small></div><div class="page-identity"><b>${escapeHtml(printedNumber(input))}</b><div class="page-count">صفحه <span class="pageNumber"></span> از <span class="totalPages"></span></div></div></div>`;

const renderHeader = (input: DispatchDocumentRenderData, assets: DispatchDocumentAssets, title: string, number: string) => `
  <header class="document-header">
    ${input.kind !== 'WAYBILL' ? `<img class="brand-logo" src="${escapeHtml(assets.logoDataUri)}" alt="نشان رسمی سبلان" />` : ''}
    <div class="title-block"><div class="brand-name">صنایع سنگ سبلان</div><h1>${title}</h1></div>
    <dl class="document-identity"><div><dt>شماره محموله</dt><dd>${escapeHtml(number)}</dd></div><div><dt>تاریخ صدور</dt><dd>${escapeHtml(formatIssuedAt(input.issuedAt))}</dd></div>
      ${input.kind === 'WAYBILL' ? `<div><dt>ساعت صدور</dt><dd>${formatIssueTime(input.issuedAt)}</dd></div>` : ''}</dl>
  </header>
  <section class="shipment-identity">
    <div><span>مشتری</span><strong>${escapeHtml(input.customerName)}</strong></div>
    <div><span>پروژه / مقصد</span><strong>${escapeHtml(input.projectOrDestination)}</strong></div>
    ${input.kind === 'WAYBILL' ? `<div><span>نام راننده</span><strong>${escapeHtml(input.driverName || '—')}</strong></div>` : ''}
    <div><span>پلاک خودرو</span><strong>${escapeHtml(input.vehiclePlate)}</strong></div>
  </section>`;

const displayUnit = (unit: string): string => ({ meter: 'متر طول', m: 'متر طول', squareMeter: 'متر مربع', squareMeters: 'متر مربع', m2: 'متر مربع', count: 'عدد', piece: 'عدد', ton: 'تن' } as Record<string, string>)[unit] ?? unit;
const quantityColumns = '<th class="row-number">ردیف</th><th>شرح محصول</th><th class="number-column">مقدار</th><th class="unit-column">واحد</th>';
const adjustmentColumns = quantityColumns.replace('<th class="number-column">', '<th class="identity-column">شناسه ردیف</th><th class="number-column">');
const moneyColumns = `${quantityColumns}<th class="money-column">مبلغ ناخالص</th><th class="money-column">تخفیف تخصیص‌یافته</th><th class="money-column">مبلغ خالص</th>`;
const renderTableHead = (columns: string, columnCount: number, title: string, number: string) => `<thead><tr class="continuation-header"><th colspan="${columnCount}"><span>${escapeHtml(title)}</span><b>${escapeHtml(number)}</b></th></tr><tr>${columns}</tr></thead>`;

// Match the neutral framed header, rounded sections and gray tables of the
// Sabalan Accounting PDFs. The colgroup owns widths even with a spanning header.
const waybillColumns = '<colgroup><col class="row-number"><col><col class="number-column"><col class="unit-column"></colgroup>';
const waybillPrintStyles = `
  .waybill{color:#111827;font-size:11px;line-height:1.7}
  .waybill .document-header{grid-template-columns:minmax(0,1fr) 54mm;gap:4mm;border:1px solid #d1d5db;border-radius:8px;padding:3mm;margin-bottom:3mm}
  .waybill .title-block{grid-column:1;grid-row:1;min-width:0}
  .waybill .brand-name{color:#374151}
  .waybill .title-block h1{margin:0;font-size:18px;line-height:1.5}
  .waybill .document-identity{grid-column:2;grid-row:1;gap:.5mm}
  .waybill .document-identity div:last-child{border:0;padding-bottom:0}
  .waybill .shipment-identity{grid-template-columns:1fr 1.5fr 1fr .9fr;gap:3mm;border:1px solid #e5e7eb;border-radius:8px;padding:2.5mm 3mm}
  .waybill .shipment-identity div{background:none;border:0;padding:0}
  .waybill .shipment-identity span{color:#374151;font-size:9px}
  .waybill .shipment-identity strong{margin:0}
  .waybill .recipient-signature{width:72mm;max-width:100%;min-height:28mm;margin:6mm 0 0 auto;padding:2.5mm 3mm;border:1px solid #d1d5db;border-radius:8px;font-weight:700;break-inside:avoid;page-break-inside:avoid}
  .waybill th,.waybill td{border-color:#d1d5db;padding:4px 5px}
  .waybill th{background:#f3f4f6;color:#111827;font-size:10px}
  .waybill .continuation-header th{background:#fff;color:#374151;font-size:9px}
  .waybill .continuation-header b{color:#111827}
  .waybill .contract-heading{break-after:avoid;page-break-after:avoid}
  .waybill .contract-heading td{background:#f9fafb;color:#111827}
  .waybill col.row-number{width:9mm}
  .waybill col.number-column{width:27mm}
  .waybill col.unit-column{width:22mm}
  .waybill tbody tr:not(.contract-heading)>td:first-child,.waybill tbody tr:not(.contract-heading)>td:last-child,.waybill .numeric{text-align:center}
`;

const renderWaybill = (input: Extract<DispatchDocumentRenderData, { kind: 'WAYBILL' }>, assets: DispatchDocumentAssets) => {
  let row = 0;
  if ('sourceKind' in input.payload) {
    const rows = input.payload.lines.map((line) => `<tr><td>${localizeDigits(String(++row))}</td><td>${escapeHtml(line.label)}</td><td class="numeric" data-pdf-cell>${escapeHtml(formatExactQuantity(line.quantity))}</td><td>${escapeHtml(shipmentUnitLabel(line.unit))}</td></tr>`).join('');
    return `${renderHeader(input, assets, 'بارنامه خروج محموله', input.waybillNumber)}<table>${waybillColumns}${renderTableHead(quantityColumns, 4, 'بارنامه خروج محموله', input.waybillNumber)}<tbody>
      <tr class="contract-heading"><td colspan="4">پرونده ${escapeHtml(input.payload.caseNumber)} · ${escapeHtml(input.payload.deliveryReference)}</td></tr>${rows}</tbody></table>`;
  }
  const groups = input.payload.contracts.map((contract) => `<tbody>
    <tr class="contract-heading"><td colspan="4">قرارداد ${escapeHtml(contract.contractNumber)}</td></tr>
    ${contract.lines.map((line) => `<tr><td>${localizeDigits(String(++row))}</td><td>${escapeHtml(line.label)}</td><td class="numeric" data-pdf-cell>${escapeHtml(formatExactQuantity(line.quantity))}</td><td>${escapeHtml(shipmentUnitLabel(line.unit))}</td></tr>`).join('')}
  </tbody>`).join('');
  return `${renderHeader(input, assets, 'بارنامه خروج محموله', input.waybillNumber)}<table>${waybillColumns}${renderTableHead(quantityColumns, 4, 'بارنامه خروج محموله', input.waybillNumber)}${groups}</table>`;
};

const renderStatement = (input: Extract<DispatchDocumentRenderData, { kind: 'STATEMENT' }>, assets: DispatchDocumentAssets) => {
  let row = 0;
  if ('sourceKind' in input.payload) {
    const rows = input.payload.lines.map((line) => `<tr><td>${localizeDigits(String(++row))}</td><td>${escapeHtml(line.label)}</td><td class="numeric" data-pdf-cell>${escapeHtml(formatExactQuantity(line.quantity))}</td><td>${escapeHtml(displayUnit(line.unit))}</td><td class="numeric money" data-pdf-cell>${formatMoney(line.grossAmount)}</td><td class="numeric money" data-pdf-cell>${formatMoney(line.allocatedDiscount)}</td><td class="numeric money strong" data-pdf-cell>${formatMoney(line.netAmount)}</td></tr>`).join('');
    return `${renderHeader(input, assets, 'صورت‌حساب محموله مشتری', input.waybillNumber)}<table>${renderTableHead(moneyColumns, 7, 'صورت‌حساب محموله مشتری', input.waybillNumber)}<tbody>
      <tr class="contract-heading"><td colspan="7">پرونده ${escapeHtml(input.payload.caseNumber)} · ${escapeHtml(input.payload.deliveryReference)}</td></tr>${rows}</tbody></table>
      <section class="grand-total"><span>جمع کل محموله</span><div><small>ناخالص</small><strong>${formatMoney(input.payload.grossAmount)}</strong></div><div><small>تخفیف</small><strong>${formatMoney(input.payload.allocatedDiscount)}</strong></div><div class="net"><small>خالص (${escapeHtml(input.payload.currency)})</small><strong>${formatMoney(input.payload.netAmount)}</strong></div></section>`;
  }
  const groups = input.payload.contracts.map((contract) => `<tbody>
    <tr class="contract-heading"><td colspan="7">قرارداد ${escapeHtml(contract.contractNumber)}</td></tr>
    ${contract.lines.map((line) => `<tr><td>${localizeDigits(String(++row))}</td><td>${escapeHtml(line.label)}</td><td class="numeric" data-pdf-cell>${escapeHtml(formatExactQuantity(line.quantity))}</td><td>${escapeHtml(displayUnit(line.unit))}</td><td class="numeric money" data-pdf-cell>${formatMoney(line.grossAmount)}</td><td class="numeric money" data-pdf-cell>${formatMoney(line.allocatedDiscount)}</td><td class="numeric money strong" data-pdf-cell>${formatMoney(line.netAmount)}</td></tr>`).join('')}
    <tr class="contract-subtotal"><td colspan="4">جمع قرارداد</td><td class="numeric">${formatMoney(contract.grossAmount)}</td><td class="numeric">${formatMoney(contract.allocatedDiscount)}</td><td class="numeric strong">${formatMoney(contract.netAmount)}</td></tr>
  </tbody>`).join('');
  return `${renderHeader(input, assets, 'صورت‌حساب محموله مشتری', input.waybillNumber)}<table>${renderTableHead(moneyColumns, 7, 'صورت‌حساب محموله مشتری', input.waybillNumber)}${groups}</table>
    <section class="grand-total"><span>جمع کل محموله</span><div><small>ناخالص</small><strong>${formatMoney(input.payload.grossAmount)}</strong></div><div><small>تخفیف</small><strong>${formatMoney(input.payload.allocatedDiscount)}</strong></div><div class="net"><small>خالص (${escapeHtml(input.payload.currency)})</small><strong>${formatMoney(input.payload.netAmount)}</strong></div></section>`;
};

const renderAdjustment = (input: Extract<DispatchDocumentRenderData, { kind: 'STATEMENT_ADJUSTMENT' }>, assets: DispatchDocumentAssets) => {
  const number = `${input.waybillNumber} / اصلاحیه ${localizeDigits(String(input.payload.sequence))}`;
  const rows = input.payload.lines.map((line, index) => `<tr><td>${localizeDigits(String(index + 1))}</td><td>${escapeHtml(line.label)}</td><td class="identity-value attribution" data-pdf-cell><span>قرارداد: ${escapeHtml(line.contractId)}</span><span>قلم: ${escapeHtml(line.contractItemId)}</span><span>ردیف: ${escapeHtml(line.productRowId)}</span></td><td class="numeric" data-pdf-cell>${escapeHtml(formatExactQuantity(line.quantityDelta))}</td><td>${escapeHtml(displayUnit(line.unit))}</td><td class="numeric money" data-pdf-cell>${formatSignedMoney(line.grossAmountDelta)}</td><td class="numeric money" data-pdf-cell>${formatSignedMoney(line.discountDelta)}</td><td class="numeric money strong" data-pdf-cell>${formatSignedMoney(line.netAmountDelta)}</td></tr>`).join('');
  return `${renderHeader(input, assets, 'اصلاحیه صورت‌حساب محموله', number)}<div class="adjustment-reason"><span>علت اصلاح</span><strong>${escapeHtml(input.payload.reason)}</strong></div><table>${renderTableHead(`${adjustmentColumns}<th class="money-column">مبلغ ناخالص</th><th class="money-column">تخفیف تخصیص‌یافته</th><th class="money-column">مبلغ خالص</th>`.replace('مقدار', 'تغییر مقدار').replace('مبلغ ناخالص', 'تغییر ناخالص').replace('تخفیف تخصیص‌یافته', 'تغییر تخفیف').replace('مبلغ خالص', 'تغییر خالص'), 8, 'اصلاحیه صورت‌حساب محموله', number)}<tbody>${rows}</tbody></table>
    <section class="grand-total adjustment-total"><span>جمع خالص اصلاحیه</span><div><small>تغییر ناخالص</small><strong>${formatSignedMoney(input.payload.grossAmountDelta)}</strong></div><div><small>تغییر تخفیف</small><strong>${formatSignedMoney(input.payload.discountDelta)}</strong></div><div class="net"><small>تغییر خالص (${escapeHtml(input.payload.currency)})</small><strong>${formatSignedMoney(input.payload.netAmountDelta)}</strong></div></section>`;
};

function renderShipmentWaybill(input: Extract<DispatchDocumentRenderData, { kind: 'WAYBILL' }>,
  print: WaybillPrintData, assets: DispatchDocumentAssets) {
  const title = documentTitle(input);
  let index = 0;
  const group = (reference: string, lines: Array<PartnerQuantityLine>, contractId?: string) => lines.map((line, lineIndex) => {
    const printKey = contractId ? `${contractId}:${line.productRowId}` : line.productRowId;
    const [saved, ...services] = print.rows[printKey] || [];
    const physical = { ...line, quantity: print.finishedAreas?.[printKey] ?? line.quantity };
    const measurements = loadedProductMeasurements(physical, saved, print.loadedPieceCounts?.[printKey]);
    return {
      reference: lineIndex === 0 ? reference : undefined,
      rows: [{
        index: String(++index), code: saved?.code || '',
        description: saved?.description && saved.description !== '—' ? saved.description
          : line.label && line.label !== line.productRowId ? line.label : 'شرح کالا ثبت نشده',
        category: saved?.category || 'محصول', ...measurements,
      }, ...services],
    };
  });
  const groups = 'sourceKind' in input.payload
    ? group(`پرونده ${input.payload.caseNumber} · ${input.payload.deliveryReference}`, input.payload.lines)
    : input.payload.contracts.flatMap(contract => group(`قرارداد ${contract.contractNumber}`, contract.lines, contract.contractId));
  return shipmentHtml(title, shipmentHeader({ title, number: input.waybillNumber, numberLabel: 'شماره بارنامه',
    loadingNumber: print.loadingNumber, date: formatIssuedAt(input.issuedAt), issuedAt: input.issuedAt, logo: assets.logoDataUri,
    buyerDelivery: input.buyerDelivery })
    + (input.voided ? printSection('وضعیت بارنامه', '<p>باطل‌شده</p>') : '')
    + (input.reconstructionLabel === 'LEGACY_RECONSTRUCTED' ? printSection('نسخه بازسازی‌شده', '') : '')
    + shipmentParties(input.customerName, print.contacts, false)
    + printSection('مشخصات حمل', shipmentTable(['نام راننده', 'پلاک خودرو', 'مقصد بارگیری'],
      [[input.driverName || '—', input.vehiclePlate, input.projectOrDestination || '—']]))
    + printSection('مشخصات کالای محموله', shipmentItemTable(groups, false))
    + shipmentTerms('sourceKind' in input.payload ? print.contacts.map(contact => contact.contractNumber)
      : input.payload.contracts.map(contract => contract.contractNumber))
    + shipmentSignature, assets.fontFacesCss);
}

export const renderDispatchDocumentHtml = (
  input: DispatchDocumentRenderData,
  assets: DispatchDocumentAssets = loadDispatchDocumentAssets(),
): string => {
  if (input.schemaVersion !== 1) throw new Error(`Unsupported dispatch render schema version: ${input.schemaVersion}`);
  if (input.kind === 'WAYBILL' && input.print) return renderShipmentWaybill(input, input.print, assets);
  const body = input.kind === 'WAYBILL'
    ? renderWaybill(input, assets)
    : input.kind === 'STATEMENT'
      ? renderStatement(input, assets)
      : renderAdjustment(input, assets);
  return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><style>${assets.fontFacesCss}
    @page{size:A4 portrait}*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}html,body{margin:0;padding:0;background:#fff;color:#17212b;font-family:'Yekan Bakh',Tahoma,Arial,sans-serif;font-size:9.4px;line-height:1.5}body{width:100%}.document-header{display:grid;grid-template-columns:22mm 1fr 54mm;align-items:center;gap:4mm;border-bottom:2px solid #176653;padding:0 0 4mm;margin-bottom:3mm}.brand-logo{display:block;width:19mm;height:19mm;object-fit:contain}.brand-name{color:#176653;font-weight:700;font-size:10px}.title-block h1{margin:1mm 0 0;font-size:19px;line-height:1.25}.document-identity{display:grid;gap:1.5mm;margin:0}.document-identity div{display:flex;justify-content:space-between;gap:3mm;border-bottom:1px solid #d8e0df;padding-bottom:1mm}.document-identity dt{color:#66736f}.document-identity dd{margin:0;font-weight:700;direction:ltr;unicode-bidi:isolate}.shipment-identity{display:grid;grid-template-columns:1fr 1.5fr .72fr;gap:2mm;margin-bottom:3mm}.shipment-identity div,.adjustment-reason{min-width:0;border:1px solid #d8e0df;background:#f5f8f7;padding:2mm 2.5mm}.shipment-identity span,.adjustment-reason span{display:block;color:#66736f;font-size:8px}.shipment-identity strong,.adjustment-reason strong{display:block;margin-top:.5mm;overflow-wrap:anywhere}.adjustment-reason{margin-bottom:3mm;border-right:3px solid #176653}table{width:100%;border-collapse:collapse;table-layout:fixed}thead{display:table-header-group}th,td{border:1px solid #aebbb7;padding:1.45mm 1.2mm;vertical-align:middle;overflow-wrap:anywhere}th{background:#e9f2ef;color:#174d40;font-size:8px;font-weight:700}.continuation-header th{padding:.8mm 1.2mm;background:#fff;border-color:#aebbb7;color:#66736f;text-align:right}.continuation-header span{font-weight:600}.continuation-header b{float:left;direction:ltr;unicode-bidi:isolate;color:#174d40}.row-number{width:6mm}.identity-column{width:25mm}.number-column{width:14mm}.unit-column{width:13mm}.money-column{width:26mm}.contract-heading td{padding:1.2mm 1.5mm;background:#f0f4f3;color:#174d40;font-weight:700}.contract-subtotal td{background:#f8faf9;font-weight:600}.identity-value{direction:ltr;text-align:left;font-size:7px;color:#57635f;overflow-wrap:anywhere}.attribution span{display:block}.numeric{direction:ltr;unicode-bidi:isolate;text-align:left;font-variant-numeric:tabular-nums}.numeric.money{font-size:7.1px;line-height:1.25;white-space:normal;overflow-wrap:anywhere}.strong{font-weight:700}.grand-total{display:grid;grid-template-columns:1fr repeat(3,minmax(0,34mm));gap:2mm;align-items:stretch;margin-top:3mm;border:1px solid #8ba299;border-right:3px solid #176653;background:#f5f8f7;padding:2mm;break-inside:avoid;page-break-inside:avoid}.grand-total>span{align-self:center;color:#174d40;font-size:11px;font-weight:700}.grand-total div{min-width:0;display:flex;flex-direction:column}.grand-total small{color:#66736f}.grand-total strong{direction:ltr;text-align:left;font-size:8px;line-height:1.25;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}.grand-total .net{border-right:1px solid #b8c6c1;padding-right:2mm}.adjustment-total{border-right-color:#9b5c13;background:#fff8ed}@media print{tr{break-inside:avoid;page-break-inside:avoid}.document-header{break-inside:avoid}.shipment-identity{break-inside:avoid}}
    ${input.kind === 'WAYBILL' ? waybillPrintStyles : ''}
  </style></head><body${input.kind === 'WAYBILL' ? ' class="waybill"' : ''}>${body}${input.kind === 'WAYBILL' ? '<section class="recipient-signature">امضای تحویل‌گیرنده</section>' : ''}</body></html>`;
};

export const renderDispatchDocumentPdf = async (
  input: DispatchDocumentRenderData,
): Promise<RenderedDispatchDocument> => {
  const assets = loadDispatchDocumentAssets();
  const useShipmentLayout = input.kind === 'WAYBILL' && !!input.print;
  const bytes = await generatePdfBufferFromHtml({
    htmlContent: renderDispatchDocumentHtml(input, assets),
    widthMm: 210,
    heightMm: 297,
    margin: useShipmentLayout ? { top: '10mm', right: '8mm', bottom: '10mm', left: '8mm' }
      : { top: '24mm', right: '9mm', bottom: '11mm', left: '9mm' },
    displayHeaderFooter: !useShipmentLayout,
    headerTemplate: useShipmentLayout ? undefined : renderDispatchDocumentHeaderTemplate(input, assets),
    footerTemplate: '<span></span>',
    assertNoOverflowSelector: '[data-pdf-cell], .grand-total strong',
  });
  return {
      bytes,
      metadata: {
        documentId: input.documentId,
        kind: input.kind,
        mimeType: 'application/pdf',
        size: bytes.length,
        sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
        templateVersion: input.templateVersion,
        generatorVersion: 'chromium-pdf-v1',
      },
    };
};
