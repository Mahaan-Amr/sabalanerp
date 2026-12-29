import {
  localizeMeasurementText, printDigits, shipmentSeller, shipmentTermsText, shipmentUnitLabel,
} from '../../documents/dispatch/dispatchPrintLayout';
import { partnerCustomerInvoiceDisplayData, type PartnerCustomerInvoiceSnapshot } from './partnerCustomerInvoice';
import { salesInvoiceDisplayData, type IssuedInvoiceSnapshot } from './render';

type Field = [label: string, value: string];
type Detail = { title: string; fields?: Field[] };
type Group = { reference?: string; rows: Detail[] };
type Presentation = {
  date: string;
  loadingNumber: string;
  replacesNumber?: string;
  parties: Detail[];
  groups: Group[];
  totals: Field[];
  amountInWords?: string;
  transport?: Detail[];
  terms?: string[];
  historicalNotice?: string;
};

const field = (label: string, value?: string | number): Field => [
  label, value == null || value === '' ? '—' : printDigits(String(value)),
];

export function presentOrdinaryBuyerInvoice(snapshot: IssuedInvoiceSnapshot): Presentation {
  const { date, groups, totals, transport, amountInWords } = salesInvoiceDisplayData(snapshot);
  const contacts = snapshot.print?.contacts ?? [];
  const uniqueSellers = new Set(contacts.map(({ sellerName, sellerPhone }) => JSON.stringify([sellerName, sellerPhone])));
  const sellerContact = (contact: typeof contacts[number]) =>
    [field('کارشناس فروش', contact.sellerName), field('تلفن فروشنده', contact.sellerPhone)];
  const sellerDetails = uniqueSellers.size === 1 ? sellerContact(contacts[0]) : [];
  const sellerByContract = uniqueSellers.size > 1 ? contacts.map(contact => ({
    title: printDigits(`کارشناس فروش · قرارداد ${contact.contractNumber}`), fields: sellerContact(contact),
  })) : [];
  const projects = contacts.length ? contacts : [...new Map(snapshot.lines.map(line => [
    line.contractNumber, { contractNumber: line.contractNumber, project: line.project, address: '', manager: '', managerPhone: '' },
  ])).values()];

  return {
    date,
    loadingNumber: snapshot.loadingNumber,
    replacesNumber: snapshot.replacesNumber ? printDigits(snapshot.replacesNumber) : undefined,
    parties: [
      { title: 'مشخصات فروشنده', fields: [field('نام', shipmentSeller.name), field('نشانی', shipmentSeller.address),
        field('تلفن ثابت', shipmentSeller.phone), ...sellerDetails] },
      ...sellerByContract,
      { title: 'مشخصات خریدار', fields: [field('نام', snapshot.customerName),
        field('تلفن مشتری', [...new Set(contacts.map(contact => contact.customerPhone).filter(Boolean))].join('، ')),
        field('طرف‌حساب', snapshot.counterparty || snapshot.customerName)] },
      ...projects.map(project => ({
        title: printDigits(`مشخصات پروژه · قرارداد ${project.contractNumber}`),
        fields: [field('پروژه', project.project), field('مدیر پروژه', project.manager),
          field('تلفن مدیر پروژه', project.managerPhone), field('نشانی پروژه', project.address)],
      })),
    ],
    groups: groups.map(({ reference, rows }, lineIndex) => ({
      reference: printDigits(reference),
      rows: rows.map((row, index) => {
        const description = printDigits(localizeMeasurementText(row.description));
        if (row.category === 'توضیحات') return { title: description };
        const category = /[A-Za-z]/.test(row.category) ? (row.index ? 'محصول' : 'خدمات') : row.category;
        const line = snapshot.lines[lineIndex];
        return {
          title: row.index ? `${printDigits(row.index)}. ${description}` : description,
          fields: [field('کد', row.code), field('دسته', category),
            ...(index === 0 ? [field('مقدار بارگیری', `${(line.cutArea?.finished ?? line.quantity).replace('.', '٫')} ${shipmentUnitLabel(line.unit)}`)] : []),
            field('طول (متر)', row.length), field('عرض (متر)', row.width), field('تعداد', row.count),
            field('متر طول', row.linearMeasurement), field('متر مربع', row.squareMeasurement),
            field('نرخ (ریال)', row.rate), field('مبلغ کل (ریال)', row.total)],
        };
      }),
    })),
    totals: totals.map(([label, value]) => field(label, value)),
    amountInWords,
    transport: transport.map(([name, plate, waybill, quantity]) => ({
      title: name, fields: [field('پلاک خودرو', plate), field('شماره بارنامه', waybill), field('اقلام و مقدار بار', quantity)],
    })),
    terms: shipmentTermsText(contacts.length ? contacts.map(contact => contact.contractNumber)
      : snapshot.lines.map(line => line.contractNumber)),
    historicalNotice: !snapshot.print
      ? 'جزئیات تاریخی مقدار سنگ مصرفی و خدمات و نرخ آن‌ها نامشخص است؛ مبالغ مصوب سند حفظ شده‌اند.' : undefined,
  };
}

export function presentPartnerBuyerInvoice(snapshot: PartnerCustomerInvoiceSnapshot): Presentation {
  const { date, parties, rows, totals } = partnerCustomerInvoiceDisplayData(snapshot);
  const [gross, discount, payable] = totals;
  return {
    date,
    loadingNumber: snapshot.loadingNumber,
    parties: [
      ...parties.map(([party, name, phone, address]) => ({
        title: `مشخصات ${party}`, fields: [field('نام', name), field('تلفن', phone), field('نشانی', address)],
      })),
      ...(snapshot.project ? [{ title: 'مشخصات پروژه', fields: [field('پروژه', snapshot.project.title),
        field('نشانی پروژه', snapshot.project.address)] }] : []),
    ],
    groups: [{
      reference: printDigits(`قرارداد ${snapshot.contractNumber}`),
      rows: rows.map(([index, code, description, quantity, unit, rate, total, pieces, material]) => ({
        title: `${index}. ${printDigits(description)}`,
        fields: [field('کد', code), field('مقدار بارگیری', `${quantity} ${unit}`),
          ...(pieces ? [field('تعداد', pieces)] : []),
          ...(material ? [field('متراژ مبنای قیمت', `${material} ${unit}`)] : []),
          field('نرخ (ریال)', rate), field('مبلغ کل (ریال)', total)],
      })),
    }],
    totals: [field('جمع کل', gross), field('تخفیف', discount), field('مبلغ پرداختنی', payable)],
  };
}
