import { invoiceMaterialArea, invoiceMeasurementRow, invoiceQuantity } from './measurementDisplay';
import { countedMeasurements } from './countedMeasurements';
import { Prisma } from '@prisma/client';
import {
  escapePrint, loadedProductMeasurements, parsePrintNumber, printDigits, printSection, shipmentHeader, shipmentHtml, shipmentItemTable,
  shipmentParties, shipmentSignature, shipmentTable, shipmentTerms, shipmentUnitLabel,
  type BuyerDeliveryPrintStatus, type ShipmentPrintRow,
} from '../../documents/dispatch/dispatchPrintLayout';
import type { DispatchProductPrintRow } from '../../utils/printTemplate';
import { pricingCurrencyKind } from '../approvedPricing/domain';
import { bytesHash, invoiceSourceHash, type InvoiceSource } from './source';
import { generatePdfBufferFromHtml } from '../../utils/pdf';

const Decimal = Prisma.Decimal.clone({ precision: 100 });
export const invoiceNumber = (value: string) => printDigits(value.replace(/\B(?=(\d{3})+(?!\d))/g, '٬'));
export type IssuedInvoiceSnapshot = InvoiceSource & {
  number: string;
  issuedAt: string;
  replacesNumber: string | null;
  pdfLayoutVersion?: number;
  documentStatus?: "VOIDED" | "INVALIDATED";
};
export const salesInvoicePdfLayoutVersion = 8;

export const renderSalesInvoicePdf = (snapshot: IssuedInvoiceSnapshot, reason?: string,
  sepidarInvoiceNumbers?: readonly string[], buyerDelivery?: BuyerDeliveryPrintStatus) =>
  renderSalesInvoiceHtmlPdf(renderSalesInvoice(snapshot, reason, sepidarInvoiceNumbers, buyerDelivery));

export const renderSalesInvoiceHtmlPdf = (htmlContent: string) =>
  generatePdfBufferFromHtml({
    htmlContent,
    margin: { top: '10mm', right: '8mm', bottom: '10mm', left: '8mm' },
    displayHeaderFooter: false,
  });

export const hasCountedProducts = (snapshot: IssuedInvoiceSnapshot) =>
  snapshot.lines.some(line => shipmentUnitLabel(line.unit) === 'عدد');

export async function readSalesInvoicePresentationPdf(invoice: {
  pdf: Uint8Array; pdfSha256: string; snapshot: Prisma.JsonValue; sourceHash: string;
}, sepidarInvoiceNumbers: readonly string[]) {
  if (bytesHash(invoice.pdf) !== invoice.pdfSha256) return null;
  const snapshot = invoice.snapshot as unknown as IssuedInvoiceSnapshot;
  const legacyCount = [4, 5].includes(snapshot.pdfLayoutVersion ?? 0) && hasCountedProducts(snapshot);
  const legacyMeasurements = (snapshot.pdfLayoutVersion ?? 0) < salesInvoicePdfLayoutVersion &&
    snapshot.lines.some(line => ['متر طول', 'متر مربع'].includes(shipmentUnitLabel(line.unit)));
  if (snapshot.pdfLayoutVersion !== 3 && !legacyMeasurements && !legacyCount && !sepidarInvoiceNumbers.length) return Buffer.from(invoice.pdf);
  const { number, issuedAt, replacesNumber, pdfLayoutVersion, documentStatus, ...source } = snapshot;
  if (invoiceSourceHash(source) !== invoice.sourceHash) return null;
  return renderSalesInvoicePdf({ ...snapshot, pdfLayoutVersion: salesInvoicePdfLayoutVersion }, undefined, sepidarInvoiceNumbers);
}

function rialRate(value: string, multiplier: number) {
  const [rate, unit] = value.split(' / ', 2);
  if (/[٪%]/.test(rate)) return value;
  const amount = parsePrintNumber(rate);
  if (!amount) return value;
  const [whole, fraction] = amount.mul(multiplier).toFixed().split('.');
  const formatted = invoiceNumber(whole) + (fraction ? `٫${printDigits(fraction)}` : '');
  return [formatted, unit ? shipmentUnitLabel(unit) : ''].filter(Boolean).join(' / ');
}

function splitApprovedGross(rows: DispatchProductPrintRow[], contractedGross: string | undefined, grossRials: InstanceType<typeof Decimal>) {
  const amounts = rows.map(row => parsePrintNumber(row.total));
  const total = amounts.reduce<InstanceType<typeof Decimal>>((sum, amount) => sum.plus(amount || 0), new Decimal(0));
  // If legacy evidence has incomplete itemization, preserve the approved
  // aggregate and show the saved service rates without inventing a split.
  if (!contractedGross || total.isZero() || !total.eq(new Decimal(contractedGross))) {
    return rows.map((_, index) => index === 0 ? invoiceNumber(grossRials.toFixed(0)) : '');
  }
  let subtotal = new Decimal(0);
  let previous = new Decimal(0);
  return amounts.map(amount => {
    if (!amount) return '';
    subtotal = subtotal.plus(amount);
    const current = grossRials.mul(subtotal).div(total).toDecimalPlaces(0);
    const result = invoiceNumber(current.minus(previous).toFixed(0));
    previous = current;
    return result;
  });
}

export function salesInvoiceDisplayData(snapshot: Pick<IssuedInvoiceSnapshot,
  'currency' | 'issuedAt' | 'lines' | 'drivers' | 'print' | 'grossAmount' | 'discountAmount' | 'netAmount'>) {
  const currencyCode = snapshot.currency.trim().toUpperCase();
  const multiplier = currencyCode === 'IRT' || (currencyCode !== 'IRR' && pricingCurrencyKind(snapshot.currency) === 'TOMAN') ? 10 : 1;
  const money = (value: string) => invoiceNumber(new Decimal(value).mul(multiplier).toFixed(0));
  const date = new Date(snapshot.issuedAt).toLocaleDateString('fa-IR', { timeZone: 'Asia/Tehran' });
  let running = new Decimal(0);
  const groups = snapshot.lines.map((line, index) => {
    const previous = running.toDecimalPlaces(0);
    running = running.plus(new Decimal(line.grossAmount).mul(multiplier));
    const gross = running.toDecimalPlaces(0).minus(previous);
    const savedRows = snapshot.print?.rows[line.key] || [];
    const [saved, ...services] = savedRows;
    const allocated = splitApprovedGross(savedRows, snapshot.print?.contractedGross?.[line.key], gross);
    const legacyDetails: ShipmentPrintRow[] = !savedRows.length && line.details.length ? [{
      code: '', description: line.details.join('، '), category: 'توضیحات',
      length: '', width: '', count: '', linearMeasurement: '', squareMeasurement: '',
    }] : [];
    const physical = line.cutArea ? { ...line, quantity: line.cutArea.finished } : line;
    const billed = line.cutArea && !new Decimal(line.cutArea.finished).eq(line.quantity)
      && !services.some(row => row.category === 'سنگ مصرفی' && parsePrintNumber(row.squareMeasurement));
    const main: ShipmentPrintRow = {
      code: saved?.code && saved.code !== '—' ? saved.code : line.code,
      description: (saved?.description || line.label) + (billed && line.cutArea
        ? ` · قیمت بر مبنای ${invoiceMaterialArea(line.cutArea)} متر مربع سنگ مصرفی` : ''),
      category: saved?.category || 'محصول',
      ...loadedProductMeasurements(physical, saved, line.cutArea?.pieceCount ?? snapshot.print?.loadedPieceCounts?.[line.key]),
      ...(snapshot.print?.countedMeasurements?.[line.key] ?? countedMeasurements(line, savedRows)),
      index: String(index + 1),
      rate: saved?.rate ? rialRate(saved.rate, multiplier)
        : services.length || new Decimal(line.quantity).isZero() ? ''
          : invoiceNumber(new Decimal(line.grossAmount).mul(multiplier).div(line.quantity).toFixed(0)),
      total: allocated[0] ?? invoiceNumber(gross.toFixed(0)),
    };
    const rows: ShipmentPrintRow[] = [main, ...services.map((service, serviceIndex) => ({
      ...service, rate: rialRate(service.rate, multiplier), total: allocated[serviceIndex + 1],
    })), ...legacyDetails];
    return {
      reference: `قرارداد ${line.contractNumber}${line.contractRowNumber ? ` · ردیف قرارداد ${line.contractRowNumber}` : ''}`,
      rows: rows.map(invoiceMeasurementRow),
    };
  });
  const transport = snapshot.drivers.map(driver => {
    const assigned = snapshot.lines.flatMap((line, index) => line.driverId === driver.id ? [{ line, index }] : []);
    const totals = new Map<string, InstanceType<typeof Decimal>>();
    for (const { line } of assigned) totals.set(line.unit, (totals.get(line.unit) || new Decimal(0)).plus(line.cutArea?.finished ?? line.quantity));
    return [driver.name, driver.plate, invoiceNumber(driver.waybillNumber), [
      `ردیف‌ها: ${assigned.map(({ index }) => invoiceNumber(String(index + 1))).join('، ')}`,
      ...[...totals].map(([unit, quantity]) => `${printDigits(invoiceQuantity(quantity.toFixed(), unit))} ${shipmentUnitLabel(unit)}`),
    ].join(' · ')];
  });
  return {
    date, issuedAt: snapshot.issuedAt,
    groups,
    transport,
    amountInWords: `${rialsInWords(new Decimal(snapshot.netAmount).mul(multiplier).toFixed(0))} ریال`,
    totals: [
      ['جمع کل', money(snapshot.grossAmount)], ['اضافات', '—'],
      ['تخفیف', money(snapshot.discountAmount)], ['مالیات و عوارض', '—'],
      ['مبلغ پرداختنی', money(snapshot.netAmount)],
    ],
  };
}

export function renderSalesInvoice(snapshot: IssuedInvoiceSnapshot, voidReason?: string,
  sepidarInvoiceNumbers?: readonly string[], buyerDelivery?: BuyerDeliveryPrintStatus) {
  return renderSalesInvoiceDocument(snapshot, salesInvoiceDisplayData(snapshot), {
    parties: shipmentParties(snapshot.customerName, snapshot.print?.contacts || [], true, snapshot.counterparty),
    terms: shipmentTerms(snapshot.print?.contacts.map(contact => contact.contractNumber)
      ?? snapshot.lines.map(line => line.contractNumber)),
    historicalNotice: !snapshot.print,
    sepidarInvoiceNumbers, buyerDelivery,
  }, voidReason);
}

export function renderSalesInvoiceDocument(
  snapshot: Pick<IssuedInvoiceSnapshot, 'number' | 'loadingNumber' | 'replacesNumber' | 'documentStatus'>,
  { date, issuedAt, groups, transport, totals, amountInWords }: ReturnType<typeof salesInvoiceDisplayData>,
  options: { parties: string; terms: string; sellerBrand?: string; historicalNotice?: boolean;
    sepidarInvoiceNumbers?: readonly string[]; buyerDelivery?: BuyerDeliveryPrintStatus }, voidReason?: string,
) {
  const title = 'صورتحساب فروش کالا و خدمات';
  return shipmentHtml(title,
    shipmentHeader({ title, number: snapshot.number, numberLabel: 'شماره فاکتور', loadingNumber: snapshot.loadingNumber, date, issuedAt,
      sellerBrand: options.sellerBrand, sepidarInvoiceNumbers: options.sepidarInvoiceNumbers, buyerDelivery: options.buyerDelivery })
    + (voidReason || snapshot.replacesNumber ? printSection('وضعیت فاکتور',
      `<p class="note">${voidReason ? `${snapshot.documentStatus === "INVALIDATED" ? "نامعتبر" : "باطل‌شده"} · ${escapePrint(voidReason)}` : ''}${snapshot.replacesNumber ? ` · جایگزین فاکتور ${escapePrint(invoiceNumber(snapshot.replacesNumber))}` : ''}</p>`) : '')
    + options.parties
    + (options.historicalNotice ? '<p class="note">جزئیات تاریخی مقدار سنگ مصرفی و خدمات و نرخ آن‌ها نامشخص است؛ مبالغ مصوب سند حفظ شده‌اند.</p>' : '')
    + printSection('مشخصات کالا یا خدمات مورد معامله', shipmentItemTable(groups, true))
    + `<div class="settlement-panel">${options.terms}
      <div class="summary"><p><strong>مبلغ به حروف</strong><br>${amountInWords}</p>
      ${shipmentTable(['شرح', 'مبلغ (ریال)'], totals)}</div></div>`
    + `<div class="shipment-end">${printSection('مشخصات راننده و سهم بار',
      shipmentTable(['نام راننده', 'پلاک خودرو', 'شماره بارنامه', 'اقلام و مقدار بار'], transport))}${shipmentSignature}</div>`);
}

export function rialsInWords(integer: string) {
  const ones = ['', 'یک', 'دو', 'سه', 'چهار', 'پنج', 'شش', 'هفت', 'هشت', 'نه'];
  const teens = ['ده', 'یازده', 'دوازده', 'سیزده', 'چهارده', 'پانزده', 'شانزده', 'هفده', 'هجده', 'نوزده'];
  const tens = ['', '', 'بیست', 'سی', 'چهل', 'پنجاه', 'شصت', 'هفتاد', 'هشتاد', 'نود'];
  const hundreds = ['', 'صد', 'دویست', 'سیصد', 'چهارصد', 'پانصد', 'ششصد', 'هفتصد', 'هشتصد', 'نهصد'];
  const scales = ['', 'هزار', 'میلیون', 'میلیارد', 'تریلیون', 'کوادریلیون', 'کوینتیلیون'];
  let number = BigInt(integer);
  if (number === 0n) return 'صفر';
  const groups: string[] = [];
  for (let scale = 0; number > 0n; number /= 1000n, scale++) {
    if (scale >= scales.length) return invoiceNumber(integer);
    const part = Number(number % 1000n), rest = part % 100;
    if (part) groups.unshift([hundreds[Math.floor(part / 100)], ...(rest >= 10 && rest < 20
      ? [teens[rest - 10]] : [tens[Math.floor(rest / 10)], ones[rest % 10]])].filter(Boolean).join(' و ')
      + (scale ? ` ${scales[scale]}` : ''));
  }
  return groups.join(' و ');
}
