type Amount = { toString(): string };
/** Eligibility follows evidenced bank dates, never today's instrument status alone. */
export function collectedCustomerCheckRials(check: { amountRials: Amount; events: Array<{ eventType: string; occurredAt: Date; evidence: unknown }> }, asOf: Date) {
  let total = 0n;
  for (const event of check.events.filter(row => row.occurredAt <= asOf)) {
    const evidence = event.evidence as { kind?: string; amountRials?: string } | null;
    if (evidence?.kind === 'CHECK_SETTLE' && /^\d+$/.test(String(evidence.amountRials))) total += BigInt(evidence.amountRials!);
    else if (event.eventType === 'CLEARED') total = BigInt(check.amountRials.toString());
  }
  const face = BigInt(check.amountRials.toString());
  return total < face ? total : face;
}
// The sequence orders events. A partial bank outcome changes amounts while
// custody remains with the previous holder until the final disposition.
export function replacedCustomerCheckRials(events: Array<{ evidence: unknown }>) {
  return events.reduce((total, event) => {
    const evidence = event.evidence as { kind?: string; amountRials?: string } | null;
    return evidence?.kind === 'CHECK_REPLACE' ? total + BigInt(evidence.amountRials!) : total;
  }, 0n);
}
export function customerCheckAt(check: { amountRials: Amount; events: Array<{
  sequence: number; eventType: string; occurredAt: Date; evidence: unknown;
}> }, asOf: Date) {
  const events = check.events.filter(row => row.occurredAt <= asOf).sort((a, b) => a.sequence - b.sequence);
  if (!events.length) return null;
  let status = 'RECEIVED';
  let unpaidRials = 0n;
  for (const event of events) {
    if (!['PARTIAL_BANK_OUTCOME', 'PARTIAL_REPLACEMENT'].includes(event.eventType))
      status = event.eventType === 'RECIPIENT_RETURNED' ? 'RECEIVED' : event.eventType;
    const evidence = event.evidence as { kind?: string; unpaidRials?: string } | null;
    if (evidence?.kind === 'CHECK_SETTLE' && /^\d+$/.test(String(evidence.unpaidRials)))
      unpaidRials += BigInt(evidence.unpaidRials!);
  }
  const clearedRials = collectedCustomerCheckRials({ amountRials: check.amountRials, events }, asOf);
  const replacedRials = replacedCustomerCheckRials(events);
  if (status === 'BOUNCED') unpaidRials = BigInt(check.amountRials.toString()) - clearedRials - replacedRials;
  if (status === 'RECEIVED' && replacedRials === BigInt(check.amountRials.toString())) status = 'REPLACED';
  return { status, clearedRials, unpaidRials, replacedRials, sequence: events[events.length - 1].sequence };
}

export function effectiveCustomerReceiptRials(receipt: { amountRials: Amount; adjustments: Array<{ deltaRials: Amount; ledgerVoucher: { status: string; documentDate: Date } }> }, asOf = new Date()) {
  return BigInt(receipt.amountRials.toString()) + receipt.adjustments.filter(row => row.ledgerVoucher.status === 'POSTED' && row.ledgerVoucher.documentDate <= asOf)
    .reduce((sum, row) => sum + BigInt(row.deltaRials.toString()), 0n);
}
