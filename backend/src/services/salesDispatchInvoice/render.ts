import { widthCutShare } from '../widthCut';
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
import { bytesHash, invoiceSourceHash, SalesInvoiceError, type InvoiceSource } from './source';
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

function splitApprovedGross(rows: DispatchProductPrintRow[], contractedGross: string | undefined, grossRials: InstanceType<typeof Decimal>, multiplier: number) {
  const amounts = rows.map(row => parsePrintNumber(row.total));
  const total = amounts.reduce<InstanceType<typeof Decimal>>((sum, amount) => sum.plus(amount || 0), new Decimal(0));
  // If legacy evidence has incomplete itemization, preserve the approved
  // aggregate and show the saved service rates without inventing a split.
  if (!contractedGross || total.isZero() || !total.eq(new Decimal(contractedGross))) {
    return rows.map((_, index) => index === 0 ? invoiceNumber(grossRials.toFixed(0)) : '');
  }
  // The approved gross includes the rounded share of stone and the
  // finished-product share of services. Keep the two bases separate.
  const stone = rows.findIndex(row => row.loadedMaterialAmount !== undefined);
  const loaded = stone >= 0 ? new Decimal(rows[stone].loadedMaterialAmount!).mul(multiplier).toDP(0) : undefined;
  const services = total.minus(amounts[stone] ?? 0);
  const separate = loaded && loaded.lte(grossRials) && services.gt(0);
  const target = separate ? grossRials.minus(loaded!) : grossRials;
  const denominator = separate ? services : total;
  let subtotal = new Decimal(0);
  let previous = new Decimal(0);
  return amounts.map((amount, index) => {
    if (separate && index === stone) return invoiceNumber(loaded!.toFixed(0));
    if (!amount) return '';
    subtotal = subtotal.plus(amount);
    const current = target.mul(subtotal).div(denominator).toDecimalPlaces(0);
    const result = invoiceNumber(current.minus(previous).toFixed(0));
    previous = current;
    return result;
  });
}

function additionalRow(category: string, description: string, value: Prisma.Decimal): ShipmentPrintRow {
  return { category, description, code: '', length: '', width: '', count: '', linearMeasurement: '',
    squareMeasurement: '', rate: '', total: invoiceNumber(value.toFixed(0)) };
}

// Only recompute identified, billed cells. Retain the approved gross as an
// aggregate when a mixed source cannot establish the shipped quantities.
function reconcilePrintedCharges(rows: ShipmentPrintRow[], gross: Prisma.Decimal, unit: string) {
  let total = new Decimal(0), tolerance = new Decimal(0);
  const amounts = rows.map((row, i) => {
    const allocated = parsePrintNumber(row.total ?? '');
    if (!allocated) return;
    const [raw, label] = (row.rate ?? '').split(' / ');
    const rate = parsePrintNumber(raw);
    if (!rate || !rate.gt(0)) return allocated;
    const measure = label || (row.category === 'سنگ مصرفی' ? 'متر مربع' : i === 0 ? shipmentUnitLabel(unit) : '');
    const cell = measure === 'متر مربع' ? row.squareMeasurement : measure === 'متر طول' ? row.linearMeasurement
      : measure === 'عدد' ? row.count : '';
    const quantity = parsePrintNumber(cell || '');
    if (!quantity) return allocated;
    // Two rounded cumulative boundaries and a final rial rounding.
    tolerance = tolerance.plus(rate.div(1000)).plus(2);
    return quantity.mul(rate).toDP(0, Decimal.ROUND_HALF_UP);
  });
  for (const value of amounts) if (value) total = total.plus(value);
  const adjustment = gross.minus(total);
  if (adjustment.abs().gt(tolerance)) {
    throw new SalesInvoiceError('مبلغ ردیف‌های فاکتور با مقدار و نرخ مصوب مطابقت ندارد.');
  }
  amounts.forEach((value, i) => { if (value) rows[i].total = invoiceNumber(value.toFixed()); });
  if (!adjustment.isZero()) rows.push(additionalRow('تعدیل', 'تعدیل گرد کردن', adjustment));
}

export function salesInvoiceDisplayData(snapshot: Pick<IssuedInvoiceSnapshot,
  'currency' | 'issuedAt' | 'lines' | 'drivers' | 'print' | 'grossAmount' | 'discountAmount' | 'netAmount'>) {
  const currencyCode = snapshot.currency.trim().toUpperCase();
  const multiplier = currencyCode === 'IRT' || (currencyCode !== 'IRR' && pricingCurrencyKind(snapshot.currency) === 'TOMAN') ? 10 : 1;
  const money = (value: string) => invoiceNumber(new Decimal(value).mul(multiplier).toFixed(0));
  const date = new Date(snapshot.issuedAt).toLocaleDateString('fa-IR', { timeZone: 'Asia/Tehran' });
  if (snapshot.lines.some(line => line.salesRounding)) {
    const gross = snapshot.lines.reduce((sum, line) => sum.plus(line.grossAmount), new Decimal(0));
    const discount = snapshot.lines.reduce((sum, line) => sum.plus(line.discountAmount), new Decimal(0));
    if (!gross.eq(snapshot.grossAmount) || !discount.eq(snapshot.discountAmount) ||
        !gross.minus(discount).eq(snapshot.netAmount)) throw new SalesInvoiceError('جمع ردیف‌های بارگیری با مبلغ فاکتور یکسان نیست.');
  }
  let running = new Decimal(0);
  const groups = snapshot.lines.map((line, index) => {
    const previous = running.toDecimalPlaces(0);
    running = running.plus(new Decimal(line.grossAmount).mul(multiplier));
    const gross = running.toDecimalPlaces(0).minus(previous);
    const savedRows = snapshot.print?.rows[line.key] || [];
    const [saved, ...services] = savedRows;
    const independent = new Decimal(line.serviceAmount ?? 0).mul(multiplier).toDP(0, Decimal.ROUND_HALF_UP);
    const productGross = gross.minus(independent);
    const contractedGross = snapshot.print?.contractedGross?.[line.key];
    const allocated = splitApprovedGross(savedRows, contractedGross, productGross, multiplier);
    const legacyDetails: ShipmentPrintRow[] = !savedRows.length && line.details.length ? [{
      code: '', description: line.details.join('، '), category: 'توضیحات',
      length: '', width: '', count: '', linearMeasurement: '', squareMeasurement: '',
    }] : [];
    const physical = line.cutArea ? { ...line, quantity: line.cutArea.finished } : line;
    const geometry = line.cutArea?.widthCut
      ? { ...saved, productType: 'longitudinal', width: saved?.width || line.width,
          length: saved?.length || line.length, count: saved?.count || '' }
      : saved;
    const cut = line.cutArea?.widthCut;
    if (cut && line.cutArea && !services.some(row => row.category === 'سنگ مصرفی')) {
      const area = line.cutArea;
      const share = widthCutShare(cut, { contractedQuantity: area.totalFinished, beforeQuantity: area.beforeFinished,
        afterQuantity: new Decimal(area.beforeFinished).plus(area.finished).toFixed() });
      services.push({ category: 'سنگ مصرفی', code: '', description: 'سهم سنگ مصرفی بارگیری',
        length: '', width: cut.width, linearMeasurement: share.length.toFixed(), squareMeasurement: area.material,
        count: '', rate: '', total: '' });
    }
    const billed = line.cutArea && !new Decimal(line.cutArea.finished).eq(line.quantity)
      && !services.some(row => row.category === 'سنگ مصرفی' && parsePrintNumber(row.squareMeasurement));
    const main: ShipmentPrintRow = {
      code: saved?.code && saved.code !== '—' ? saved.code : line.code,
      description: (saved?.description || line.label) + (billed && line.cutArea
        ? ` · قیمت بر مبنای ${invoiceMaterialArea(line.cutArea)} متر مربع سنگ مصرفی` : ''),
      category: saved?.category || 'محصول',
      ...loadedProductMeasurements(physical, geometry, line.cutArea?.pieceCount ?? snapshot.print?.loadedPieceCounts?.[line.key]),
      ...(snapshot.print?.countedMeasurements?.[line.key] ?? countedMeasurements(line, savedRows)),
      index: String(index + 1),
      rate: saved?.rate ? rialRate(saved.rate, multiplier)
        : services.length || new Decimal(line.quantity).isZero() ? ''
          : invoiceNumber(productGross.div(line.quantity).toFixed(0)),
      total: allocated[0] ?? invoiceNumber(productGross.toFixed(0)),
    };
    const rows: ShipmentPrintRow[] = [main, ...services.map((service, serviceIndex) => ({
      ...service, rate: rialRate(service.rate, multiplier), total: allocated[serviceIndex + 1],
    })), ...legacyDetails];
    if (line.salesRounding) {
      const itemized = savedRows.length && contractedGross &&
        savedRows.reduce((sum, row) => sum.plus(parsePrintNumber(row.total) ?? 0), new Decimal(0)).eq(contractedGross);
      if (itemized) reconcilePrintedCharges(rows, productGross, line.unit);
      else {
        // A combined approved amount is not a unit rate for the finished product.
        for (const row of rows) row.rate = '';
        main.description += ' (مبلغ تجمیعی مصوب)';
      }
    }
    if (!independent.isZero()) rows.push(additionalRow('خدمات', 'سهم خدمات مستقل قرارداد', independent));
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
