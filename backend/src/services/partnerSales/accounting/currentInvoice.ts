type PartnerInvoice = {
  id: string;
  status: string;
  createdAt: Date;
  partnerContext?: { caseId: string } | null;
};

export function newestInvoiceFirst(a: PartnerInvoice, b: PartnerInvoice) {
  return b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id, 'en');
}

// Keep historical voids in the case, but never let them displace a live invoice.
export function currentPartnerInvoices<T extends PartnerInvoice>(records: readonly T[]) {
  const current = new Map<string, T>();
  for (const record of records) {
    const caseId = record.partnerContext?.caseId;
    if (!caseId) continue;
    const previous = current.get(caseId);
    if (!previous || (previous.status === 'VOIDED' && record.status !== 'VOIDED') ||
        ((previous.status === 'VOIDED') === (record.status === 'VOIDED') && newestInvoiceFirst(record, previous) < 0)) {
      current.set(caseId, record);
    }
  }
  return current;
}
