import { toPersianDigits } from "@/lib/numberFormat";

function GuardSepidarInvoiceNumbers({ numbers }: { numbers?: string[] }) {
  if (!numbers?.length) return null;

  return (
    <p className="mt-1 text-sm sds-text-secondary">
      شماره فاکتور سپیدار{" "}
      <span className="inline-flex max-w-full flex-wrap gap-x-2">
        {numbers.map(number => (
          <bdi key={number} dir="ltr" className="min-w-0 [overflow-wrap:anywhere]">{number}</bdi>
        ))}
      </span>
    </p>
  );
}

export default function GuardInvoiceNumbers({ salesInvoiceNumber, sepidarInvoiceNumbers, waybillNumber }: {
  waybillNumber?: string;
  salesInvoiceNumber?: string;
  sepidarInvoiceNumbers?: string[];
}) {
  return (
    <>
      {waybillNumber && (
        <p className="mt-1 text-sm sds-text-secondary">شماره بارنامه <bdi dir="rtl">{toPersianDigits(waybillNumber)}</bdi></p>
      )}
      {salesInvoiceNumber && (
        <p className="mt-1 text-sm sds-text-secondary">
          شماره فاکتور فروش{" "}
          <bdi dir="rtl" className="[overflow-wrap:anywhere]">{toPersianDigits(salesInvoiceNumber)}</bdi>
        </p>
      )}
      <GuardSepidarInvoiceNumbers numbers={sepidarInvoiceNumbers} />
    </>
  );
}
