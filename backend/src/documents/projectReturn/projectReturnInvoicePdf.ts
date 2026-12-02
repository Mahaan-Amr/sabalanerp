import { escapePrint, printDigits, printSection, shipmentHeader, shipmentHtml, shipmentUnitLabel } from '../dispatch/dispatchPrintLayout';
import { invoiceNumber, rialsInWords } from '../../services/salesDispatchInvoice/render';
import type { ProjectReturnPriceLine } from '../../services/projectReturnPricing';
import { generatePdfBufferFromHtml } from '../../utils/pdf';

export type ProjectReturnInvoiceData = {
  number: string;
  issuedAt: Date;
  buyer: { name: string; nationalCode?: string | null; phone?: string | null; address?: string | null; city?: string | null };
  sellers: string[];
  projects: Array<{ name: string; address?: string | null; postalCode?: string | null }>;
  visit: { driverName: string; driverSource: string; vehicleType: string; plate: string } | null;
  rows: Array<ProjectReturnPriceLine & { name: string; code: string; references: string[];
    thickness?: string; width: string | null; rate: string }>;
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
  const contacts = printSection('مشخصات خریدار، فروشنده و راننده', grid([
    field('خریدار', data.buyer.name), field('شماره ثبت / شماره ملی', data.buyer.nationalCode),
    field('تلفن خریدار', data.buyer.phone), field('شهر', data.buyer.city),
    field('فروشنده', 'سنگ سبلان'), field('کارشناس فروش', data.sellers.join('، ')),
    field('تلفن فروشنده', '۰۷۱۹۱۰۱۰۹۰۰'), field('نشانی فروشنده', 'بلوار دکتر حسابی'),
    field('راننده', data.visit?.driverName), field('نوع راننده', data.visit && driverTypes[data.visit.driverSource]),
    field('نوع خودرو', data.visit?.vehicleType), field('پلاک خودرو', printDigits(data.visit?.plate || blank)),
    `<div class="return-address">${field('نشانی خریدار', data.buyer.address)}</div>`,
    ...data.projects.map(project => `<div class="return-address">${field('پروژه و نشانی',
      [project.name, project.address, project.postalCode].filter(Boolean).join(' · '))}</div>`),
  ]), 'return-contacts');

  const columns = [
    ['ردیف', 4], ['شرح کالا / خدمت', 27], ['ضخامت (سانتی‌متر)', 8], ['طول قطعه (متر)', 8],
    ['عرض مادر (متر)', 8], ['تعداد', 5], ['مقدار و واحد', 13], ['نرخ واحد (ریال)', 12], ['مبلغ (ریال)', 15],
  ] as const;
  const items = printSection('مشخصات کالا یا خدمات برگشتی',
    `<table class="items"><colgroup>${columns.map(([, width]) => `<col style="width:${width}%">`).join('')}</colgroup>
    <thead><tr>${columns.map(([label]) => `<th>${label}</th>`).join('')}</tr></thead>
    ${data.rows.map((row, index) => {
      const mandatory = row.mandatoryPercents.length
        ? ` · حکمی ${row.mandatoryPercents.map(percent => `${decimal(percent)}٪`).join('، ')}` : '';
      const references = row.references.length
        ? `<tr><td class="ref" colspan="${columns.length}">${escapePrint(printDigits(row.references.join(' · ')))}</td></tr>` : '';
      const values = [decimal(row.thickness), decimal(row.length), decimal(row.width), decimal(row.count),
        `${decimal(row.quantity)} ${shipmentUnitLabel(row.unit)}`, money(row.rate), money(row.amount)];
      return `<tbody>${references}<tr><th scope="rowgroup" rowspan="${1 + row.services.length}">${decimal(String(index + 1))}</th>
      <td class="desc">${escapePrint(row.name + mandatory)} <small><bdi dir="ltr">${escapePrint(row.code)}</bdi></small></td>
      ${values.map(value => `<td>${escapePrint(value)}</td>`).join('')}</tr>
      ${row.services.map(service => `<tr class="return-service"><td class="desc">${escapePrint(service.name)}</td>
        <td colspan="4">${blank}</td><td>${escapePrint(`${decimal(service.quantity)} ${shipmentUnitLabel(service.unit)}`)}</td>
        <td>${money(service.rate)}</td><td>${money(service.amount)}</td></tr>`).join('')}</tbody>`;
    }).join('')}</table>`);
  const total = data.rows.reduce((sum, row) => sum + BigInt(row.amount)
    + row.services.reduce((subtotal, service) => subtotal + BigInt(service.amount), 0n), 0n).toString();
  const summary = `<section class="return-total">
    <div><strong>جمع کل</strong><strong>${money(total)} ریال</strong></div>
    <p><strong>مبلغ به حروف</strong> ${rialsInWords(total)} ریال</p>
  </section>`;
  const signatures = '<div class="shipment-end return-signatures"><section class="signature">مهر و امضای فروشنده</section>'
    + '<section class="signature">مهر و امضای خریدار</section></div>';
  return shipmentHtml(title, header + contacts + items + summary + signatures)
    .replace('@page { size: A4; margin: 10mm 8mm }', '@page { size: A5 landscape; margin: 5mm }')
    .replace('</style>', `
      body { font-size: 9px; line-height: 1.4 }
      header { margin-bottom: 1mm }
      header img, header .seller-brand { width: 26mm }
      header h1 { font-size: 14px }
      .meta { min-width: 29mm; padding: 1mm 2mm; font-size: 8px }
      section { margin-bottom: 1mm }
      h2 { font-size: 9px; padding: .6mm 2mm }
      table, th { font-size: 8px }
      .meta bdi { overflow-wrap: anywhere }
      .return-contacts .grid { grid-template-columns: repeat(4, minmax(0, 1fr)); gap: .5mm 2mm; padding: 1mm 2mm }
      .return-address { grid-column: span 2 }
      .items tbody { break-inside: avoid }
      .items .ref { padding: .6mm 1.5mm }
      .items th, .items td { padding: .35mm .55mm }
      .items small { display: block; font-size: 7px }
      .items .return-service td { background: #f4f7f7 }
      .items .return-service .desc { padding-inline-start: 4mm }
      .return-total { break-inside: avoid }
      .return-total div { display: flex; justify-content: space-between; padding: 1.5mm 2mm; background: #e8f0ef }
      .return-total p { margin: 1mm 2mm }
      .return-signatures { grid-template-columns: 1fr 1fr; break-inside: avoid }
      .return-signatures .signature { min-height: 8mm; padding: 1mm 2mm }
    </style>`);
}

export function generateProjectReturnInvoice(data: ProjectReturnInvoiceData) {
  return generatePdfBufferFromHtml({ htmlContent: renderProjectReturnInvoice(data), widthMm: 210, heightMm: 148, displayHeaderFooter: false });
}
