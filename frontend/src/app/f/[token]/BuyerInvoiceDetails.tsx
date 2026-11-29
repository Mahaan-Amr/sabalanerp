import { ErpBadge, ErpCard, ErpDisclosure, ErpListContent, ErpSection, type ErpAction } from '@/components/erp';
import { FaCreditCard, FaFileInvoice, FaMapMarkerAlt, FaUser } from 'react-icons/fa';
import { dispatchCaseReference } from '@/features/dispatch-case/dispatchCasePresentation';
import type { BuyerInvoiceConfirmationView, BuyerInvoicePresentation } from '@/lib/api';

const payable = 'مبلغ پرداختنی';
const invoiceStatus = {
  PENDING: { label: 'در انتظار تأیید', tone: 'warning' },
  CONFIRMED: { label: 'تأیید شده', tone: 'success' },
  DISCREPANCY: { label: 'مغایرت ثبت شده', tone: 'danger' },
} as const;
const listFields = new Set(['کد', 'مقدار بارگیری', 'نرخ (ریال)', 'مبلغ کل (ریال)']);
type ProductRow = BuyerInvoicePresentation['groups'][number]['rows'][number];
const productField = (row: ProductRow, label: string) => row.fields?.find(([key]) => key === label)?.[1] ?? '—';

function InvoiceFields({ fields, emphasis }: { fields: BuyerInvoicePresentation['totals']; emphasis?: string }) {
  return (
    <dl className="space-y-2">
      {fields.map(([label, value]) => (
        <div key={label} className={`flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm ${label === emphasis ? 'sds-border-subtle border-t pt-2' : ''}`}>
          <dt className="sds-text-secondary">{label}</dt>
          <dd className={`min-w-0 break-words font-semibold ${label === emphasis ? 'sds-text-accent' : ''}`} dir="auto">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export default function BuyerInvoiceDetails({ invoice, status, download }: {
  invoice: BuyerInvoicePresentation; status: BuyerInvoiceConfirmationView['status']; download?: ErpAction;
}) {
  const buyer = invoice.parties.find(party => party.title === 'مشخصات خریدار');
  const otherParties = invoice.parties.filter(party => party !== buyer);
  const review = invoiceStatus[status];
  const summary = [
    { title: 'اطلاعات فاکتور', icon: FaFileInvoice, content: <InvoiceFields fields={[
      ['شماره فاکتور', invoice.invoiceNumber.replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)])],
      ['تاریخ صدور', invoice.date],
      ['بارگیری', dispatchCaseReference(invoice.loadingNumber)],
      ...(invoice.replacesNumber ? [['جایگزین فاکتور', invoice.replacesNumber] as [string, string]] : []),
    ]} /> },
    { title: 'جمع‌بندی مالی (ریال)', icon: FaCreditCard, content: <>
      <InvoiceFields fields={invoice.totals} emphasis={payable} />
      {invoice.amountInWords && <p className="sds-border-subtle sds-text-secondary border-t pt-3 text-sm"><strong>مبلغ به حروف</strong> · {invoice.amountInWords}</p>}
    </> },
    ...(buyer ? [{ title: buyer.title, icon: FaUser, content: <InvoiceFields fields={buyer.fields ?? []} /> }] : []),
    { title: 'وضعیت تأیید خریدار', icon: FaFileInvoice, content: <ErpBadge tone={review.tone}>{review.label}</ErpBadge> },
    ...otherParties.map(party => ({
      title: party.title,
      icon: party.title.startsWith('مشخصات پروژه') ? FaMapMarkerAlt : FaUser,
      content: <InvoiceFields fields={party.fields ?? []} />,
    })),
  ];
  return (
    <>
      <ErpSection title="خلاصهٔ فاکتور" actions={download ? [download] : undefined}>
        <div className="grid gap-4 md:grid-cols-2">
          {summary.map(({ title, icon: Icon, content }, index) => (
            <ErpCard className="min-w-0 space-y-3 p-4" key={`${title}-${index}`}>
              <h3 className="sds-text-secondary flex items-center gap-2 font-semibold">
                <Icon aria-hidden className="sds-text-accent shrink-0" />
                {title}
              </h3>
              {content}
            </ErpCard>
          ))}
        </div>
      </ErpSection>
      <ErpSection title="مشخصات کالا و خدمات">
        <div className="space-y-5">
          {invoice.historicalNotice && <p className="sds-text-secondary text-sm">{invoice.historicalNotice}</p>}
          {invoice.groups.map((group, index) => (
            <section className="sds-border-subtle space-y-3 border-b pb-4 last:border-b-0 last:pb-0" key={index}>
              {group.reference && <h3 className="sds-text-secondary text-sm font-semibold">{group.reference}</h3>}
              <ErpListContent rows={group.rows.map((row, position) => ({ ...row, position }))}
                rowKey={row => String(row.position)} columns={[
                  { id: 'description', header: 'شرح', priority: 'primary', cell: row => (
                    <div className="space-y-2">
                      <h4 className="break-words font-semibold">{row.title}</h4>
                      {Boolean(row.fields?.some(([label, value]) => !listFields.has(label) && value !== '—')) && (
                        <dl className="sds-text-secondary flex flex-wrap gap-x-4 gap-y-1 text-xs">
                          {row.fields?.filter(([label, value]) => !listFields.has(label) && value !== '—').map(([label, value]) => (
                            <div key={label} className="flex gap-1"><dt>{label}</dt><dd>{value}</dd></div>
                          ))}
                        </dl>
                      )}
                    </div>
                  ) },
                  { id: 'code', header: 'کد', cell: row => <bdi>{productField(row, 'کد')}</bdi> },
                  { id: 'quantity', header: 'مقدار بارگیری', cell: row => productField(row, 'مقدار بارگیری') },
                  { id: 'rate', header: 'نرخ (ریال)', cell: row => productField(row, 'نرخ (ریال)') },
                  { id: 'amount', header: 'مبلغ کل (ریال)', cell: row => productField(row, 'مبلغ کل (ریال)') },
                ]} />
            </section>
          ))}
        </div>
      </ErpSection>
      {Boolean(invoice.transport?.length) && (
        <ErpDisclosure title="مشخصات راننده و سهم بار">
          <ul className="space-y-3">
            {invoice.transport?.map((driver, index) => (
              <li className="space-y-2" key={index}>
                <h3 className="font-semibold">{driver.title}</h3>
                {driver.fields && <InvoiceFields fields={driver.fields} />}
              </li>
            ))}
          </ul>
        </ErpDisclosure>
      )}
      {Boolean(invoice.terms?.length) && (
        <ErpDisclosure title="توضیحات">
          <ul className="sds-text-secondary list-disc space-y-2 ps-5 text-sm leading-7">
            {invoice.terms?.map(term => <li key={term}>{term}</li>)}
          </ul>
        </ErpDisclosure>
      )}
    </>
  );
}
