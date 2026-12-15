export default function GuardDriverPhone({ phone }: { phone?: string | null }) {
  if (phone === undefined) return null;
  return (
    <p className="mt-1 text-sm sds-text-secondary">
      شماره تماس راننده {phone ? <bdi dir="ltr">{phone}</bdi> : "ثبت نشده"}
    </p>
  );
}
