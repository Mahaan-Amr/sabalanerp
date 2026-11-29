import { escapePrint, printDigits, printSection, shipmentHeader, shipmentHtml, shipmentTable, shipmentUnitLabel } from '../dispatch/dispatchPrintLayout';
import { invoiceNumber, rialsInWords } from '../../services/salesDispatchInvoice/render';
import { generatePdfBufferFromHtml } from '../../utils/pdf';

export type ProjectReturnInvoiceData = {
  number: string;
  issuedAt: Date;
  buyer: { name: string; nationalCode?: string | null; phone?: string | null; address?: string | null; city?: string | null };
  sellers: string[];
  projects: Array<{ name: string; address?: string | null; postalCode?: string | null }>;
  visit: { driverName: string; driverSource: string; vehicleType: string; plate: string } | null;
  rows: Array<{ name: string; references: string[]; thickness?: string; width: string | null; length: string | null;
    count: string | null; quantity: string; unit: string; rate: string; amount: string }>;
};

const title = 'صورتحساب برگشت از فروش کالا و خدمات';
const blank = '—';
const driverTypes: Record<string, string> = {
  INTERNAL: 'راننده داخلی', EXTERNAL: 'راننده بیرونی', CUSTOMER_PICKUP: 'راننده متفرقه', PERSONAL_PICKUP: 'خودروی شخصی',
};

const field = (label: string, value?: string | null) => `<div><strong>${label}</strong> ${escapePrint(value || blank)}</div>`;
const grid = (fields: string[]) => `<div class="grid">${fields.join('')}</div>`;
const decimal = (value: string | null | undefined) => value == null ? blank : printDigits(value.replace('.', '٫'));
const money = (value: string) => {
  const [whole, fraction] = value.split('.');
  return invoiceNumber(whole) + (fraction ? `٫${printDigits(fraction)}` : '');
};

export function renderProjectReturnInvoice(data: ProjectReturnInvoiceData) {
  const header = shipmentHeader({ title, number: data.number, numberLabel: 'شماره سریال', loadingNumber: '',
    date: data.issuedAt.toLocaleDateString('fa-IR', { timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit' }) });
  const seller = printSection('مشخصات فروشنده', grid([
    field('نام', 'سنگ سبلان'), field('نشانی', 'بلوار دکتر حسابی'), field('تلفن ثابت', '۰۷۱۹۱۰۱۰۹۰۰'),
    field('کارشناس فروش', data.sellers.join('، ')),
  ]), 'contact-section');
  const buyer = printSection('مشخصات خریدار و پروژه', grid([
    field('نام شخص حقیقی / حقوقی', data.buyer.name), field('شماره ثبت / شماره ملی', data.buyer.nationalCode),
    field('شماره تلفن', data.buyer.phone), field('شهر', data.buyer.city),
    `<div class="address">${field('نشانی خریدار', data.buyer.address)}</div>`,
    ...data.projects.map(project => field('پروژه و نشانی', [project.name, project.address, project.postalCode].filter(Boolean).join(' · '))),
  ]), 'contact-section');

  const columns = [
    ['ردیف', 4], ['پالت', 5], ['شرح کالا / خدمت', 23], ['قطر / ضخامت (سانتی‌متر)', 9], ['عرض (متر)', 6],
    ['طول کل (متر)', 7], ['تعداد', 6], ['مقدار و واحد', 11], ['نرخ واحد (ریال)', 14], ['مبلغ کل (ریال)', 15],
  ] as const;
  const items = printSection('مشخصات کالا یا خدمات برگشتی',
    `<table class="items"><colgroup>${columns.map(([, width]) => `<col style="width:${width}%">`).join('')}</colgroup>
    <thead><tr>${columns.map(([label]) => `<th>${label}</th>`).join('')}</tr></thead>
    ${data.rows.map((row, index) => `<tbody><tr><td class="ref" colspan="${columns.length}">${escapePrint(printDigits(row.references.join(' · ')))}</td></tr>
    <tr>${[decimal(String(index + 1)), blank, row.name, decimal(row.thickness), decimal(row.width),
      decimal(row.length), decimal(row.count), `${decimal(row.quantity)} ${shipmentUnitLabel(row.unit)}`, money(row.rate), money(row.amount)]
      .map((value, column) => `<td${column === 2 ? ' class="desc"' : ''}>${escapePrint(value)}</td>`).join('')}</tr></tbody>`).join('')}</table>`);
  const total = data.rows.reduce((sum, row) => sum + BigInt(row.amount), 0n).toString();
  const summary = `<div class="settlement-panel">${printSection('توضیحات',
    '<p class="shipment-terms">این صورتحساب بر اساس تخصیص کامل اقلام سالم صادر شده است.</p>', 'terms-section')}
    <div class="summary"><p><strong>مبلغ به حروف</strong><br>${rialsInWords(total)} ریال</p>
    ${shipmentTable(['شرح', 'مبلغ (ریال)'], [['جمع کل صورتحساب برگشت', money(total)]])}</div></div>`;
  const transport = printSection('مشخصات راننده و خودروی مرجوعی',
    shipmentTable(['نام راننده', 'نوع راننده', 'نوع خودرو', 'پلاک خودرو'], [[
      data.visit?.driverName || blank, (data.visit && driverTypes[data.visit.driverSource]) || blank,
      data.visit?.vehicleType || blank, printDigits(data.visit?.plate || blank),
    ]]), 'contact-section');
  const signatures = '<div class="shipment-end return-signatures"><section class="signature">مهر و امضای فروشنده</section>'
    + '<section class="signature">مهر و امضای خریدار</section></div>';
  return shipmentHtml(title, header + seller + buyer + items + summary + transport + signatures)
    .replace('</style>', '.meta bdi{overflow-wrap:anywhere}.items tbody{break-inside:avoid}.return-signatures{grid-template-columns:1fr 1fr;break-inside:avoid}</style>');
}

export function generateProjectReturnInvoice(data: ProjectReturnInvoiceData) {
  return generatePdfBufferFromHtml({ htmlContent: renderProjectReturnInvoice(data), displayHeaderFooter: false });
}
