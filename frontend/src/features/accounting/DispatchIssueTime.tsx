const issueClock = new Intl.DateTimeFormat("fa-IR", {
  timeZone: "Asia/Tehran", hourCycle: "h23", hour: "2-digit", minute: "2-digit",
});

export function DispatchIssueTime({ issuedAt }: { issuedAt?: string }) {
  if (!issuedAt || !Number.isFinite(Date.parse(issuedAt))) return null;
  return <span className="block whitespace-nowrap text-xs sds-text-secondary">
    ساعت صدور <time dateTime={issuedAt} dir="ltr">{issueClock.format(new Date(issuedAt))}</time>
  </span>;
}
