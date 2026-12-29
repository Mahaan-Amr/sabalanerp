type MoneySource = { id: string; amountRials: bigint; financialAccountId: string; postedVoucherId: string | null };
type Allocation = { reversedAt: Date | null; lines: { openItemId: string; amountRials: bigint }[] };
type Account = {
  debitOpenRials: bigint; standaloneCreditRials: bigint; unallocatedCreditRials: bigint;
  activityItems: { checkInstrumentId?: string | null; sourceKind?: string; freeRials?: bigint; designatedRials?: bigint; id: string; kind: string; originalRials: bigint; remainingRials: bigint }[];
  receipts: (MoneySource & {
    componentKind: string; source: { type: string; id: string }; checkInstrumentId: string | null;
    sourceParentId: string | null; freeRials?: bigint; designatedRials?: bigint; refundableRials: bigint; effectiveAmountRials: bigint; remainingRials: bigint;
    adjustments: { ledgerVoucherId: string; deltaRials: bigint }[]; allocations: Allocation[];
  })[];
  creditAllocations: (Allocation & { creditItemId: string })[];
  refunds: (MoneySource & { refundOfId: string | null; reversalVoucherId?: string | null })[];
};
type Ledger = { netRials: bigint | null; flows: { voucherId: string; financialAccountId: string; amountRials: bigint }[] };
type Check = { id: string; status: string; amountRials: bigint; clearedRials: bigint; unpaidRials: bigint; replacedRials?: bigint; settlementIds: string[] };
type Issue = { code: string; recordId: string | null; expectedRials: bigint; actualRials: bigint | null };

export function reconcileCustomer(account: Account, ledger: Ledger, checks: Check[]) {
  const issues: Issue[] = [];
  const compare = (code: string, recordId: string | null, expectedRials: bigint, actualRials: bigint | null) => {
    if (expectedRials !== actualRials) issues.push({ code, recordId, expectedRials, actualRials });
  };
  const unusedRials = account.standaloneCreditRials + account.unallocatedCreditRials;
  const unavailable = [...account.receipts, ...account.activityItems.filter(row => row.kind === 'CREDIT')]
    .reduce((sum, row) => sum + (row.freeRials == null ? row.designatedRials ?? 0n : row.remainingRials - row.freeRials), 0n);
  const allocatableRials = unusedRials - unavailable;
  const targets = new Map<string, bigint>();
  const spent = new Map<string, bigint>();
  const refunds = new Map<string | null, bigint>();
  const byCheck = new Map(checks.map(check => [check.id, check]));
  const flows = new Map<string, bigint>();
  const byVoucher = new Map<string, bigint>();
  const key = (voucher: string | null, bank: string) => JSON.stringify([voucher, bank]);
  for (const flow of ledger.flows) {
    const id = key(flow.voucherId, flow.financialAccountId);
    flows.set(id, (flows.get(id) ?? 0n) + flow.amountRials);
    byVoucher.set(flow.voucherId, (byVoucher.get(flow.voucherId) ?? 0n) + flow.amountRials);
  }
  const expectedFlows = new Map<string, { amount: bigint; id: string }>();
  function expectFlow(row: MoneySource, amount: bigint, voucher = row.postedVoucherId) {
    const id = key(voucher, row.financialAccountId);
    expectedFlows.set(id, { id: row.id, amount: (expectedFlows.get(id)?.amount ?? 0n) + amount });
  }
  let appliedRials = 0n;
  let refundedRials = 0n;
  for (const row of account.refunds) {
    expectFlow(row, -row.amountRials);
    if (row.reversalVoucherId) {
      expectFlow(row, row.amountRials, row.reversalVoucherId);
      continue;
    }
    refundedRials += row.amountRials;
    refunds.set(row.refundOfId, (refunds.get(row.refundOfId) ?? 0n) + row.amountRials);
  }
  // Mirror settlements close the transfer documents, without allocating any additional customer money.
  const mirrors = new Set(account.activityItems.filter(item =>
    item.sourceKind === 'REVERSE_DISCOUNT' || item.sourceKind === 'TRANSFER_IN_REVERSAL' || item.sourceKind === 'TRANSFER_OUT_REVERSAL').map(item => item.id));
  function apply(source: string, allocation: Allocation) {
    if (allocation.reversedAt) return;
    for (const line of allocation.lines) {
      if (!mirrors.has(source) && !mirrors.has(line.openItemId)) appliedRials += line.amountRials;
      spent.set(source, (spent.get(source) ?? 0n) + line.amountRials);
      targets.set(line.openItemId, (targets.get(line.openItemId) ?? 0n) + line.amountRials);
    }
  }
  for (const row of account.creditAllocations) apply(row.creditItemId, row);
  for (const row of account.receipts) for (const allocation of row.allocations) apply(row.id, allocation);
  let creditRefunds = 0n;
  let debt = 0n;
  let freeTotal = 0n;
  for (const item of account.activityItems) {
    if (item.kind === 'CREDIT') {
      freeTotal += item.remainingRials;
      creditRefunds += item.originalRials - (spent.get(item.id) ?? 0n) - item.remainingRials;
    } else {
      debt += item.remainingRials;
      compare('DEBT', item.id, item.originalRials - (targets.get(item.id) ?? 0n), item.remainingRials);
      targets.delete(item.id);
    }
    if (item.remainingRials < 0n) compare('OVERDRAWN', item.id, 0n, item.remainingRials);
  }
  compare('CREDIT_REFUND', null, refunds.get(null) ?? 0n, creditRefunds);
  for (const receipt of account.receipts) {
    const free = receipt.effectiveAmountRials - (spent.get(receipt.id) ?? 0n) - (refunds.get(receipt.id) ?? 0n);
    freeTotal += free;
    compare('FREE', receipt.id, free, receipt.remainingRials);
    if (free < 0n) compare('OVERDRAWN', receipt.id, 0n, free);
    if (receipt.componentKind === 'CHECK' || receipt.source.type === 'CHECK_INSTRUMENT') {
      const check = byCheck.get(receipt.checkInstrumentId ?? receipt.source.id);
      if (!check) {
        compare('CHECK', receipt.id, receipt.amountRials, null);
        continue;
      }
      compare('CHECK', receipt.id, receipt.amountRials, check.amountRials);
      const overdue = account.activityItems.filter(item => ['BOUNCED_CHECK', 'CHECK_OBLIGATION'].includes(item.sourceKind ?? '') && item.checkInstrumentId === check.id)
        .reduce((sum, item) => sum + item.originalRials, 0n);
      compare('CHECK_EFFECTIVE', check.id, check.status === 'CANCELLED' ? 0n : check.amountRials - check.unpaidRials - (check.replacedRials ?? 0n) + overdue, receipt.effectiveAmountRials);
      const collectedFree = check.clearedRials - (spent.get(receipt.id) ?? 0n) - (refunds.get(receipt.id) ?? 0n);
      const spendable = receipt.freeRials ?? free - (receipt.designatedRials ?? 0n);
      compare('REFUNDABLE', receipt.id, collectedFree <= 0n || spendable <= 0n ? 0n : collectedFree < spendable ? collectedFree : spendable, receipt.refundableRials);
      compare('COLLECTION', check.id, check.clearedRials, check.settlementIds.reduce((sum, id) => sum + (byVoucher.get(id) ?? 0n), 0n));
    } else {
      // Historical splits inherit the parent's voucher and reclassify the financial account.
      if (!receipt.sourceParentId) expectFlow(receipt, receipt.amountRials);
      for (const correction of receipt.adjustments) expectFlow(receipt, correction.deltaRials, correction.ledgerVoucherId);
    }
  }
  for (const [key, row] of expectedFlows) compare('BANK', row.id, row.amount, flows.get(key) ?? 0n);
  // Report only the local source, never expose an out-of-scope target ID.
  if (targets.size) {
    const checkTarget = (id: string, allocation: Allocation) => {
      if (!allocation.reversedAt && allocation.lines.some(line => targets.has(line.openItemId)))
        compare('TARGET', id, 0n, null);
    };
    for (const row of account.creditAllocations) checkTarget(row.creditItemId, row);
    for (const row of account.receipts) for (const allocation of row.allocations) checkTarget(row.id, allocation);
  }
  compare('DEBT_TOTAL', null, debt, account.debitOpenRials);
  compare('FREE_TOTAL', null, freeTotal, unusedRials);
  compare('LEDGER', null, account.debitOpenRials - unusedRials, ledger.netRials);
  return { ledgerRials: ledger.netRials, appliedRials, refundedRials, allocatableRials, issues };
}

type FinancialRecord = { updatedAt?: Date } & Pick<import('@prisma/client').AccountingFinancialRecord,
  'id' | 'contractId' | 'customerId' | 'kind' | 'amount' | 'sepidarAmount' | 'currency' | 'systemInvoiceNumber' | 'systemInvoiceDate' | 'status'>;
type CommercialDebt = { updatedAt?: Date } & Pick<import('@prisma/client').AccountingReceivable,
  'id' | 'contractId' | 'customerId' | 'invoiceRecordId' | 'originalAmount' | 'remainingAmount' | 'paidAmount' | 'currency' | 'status'>;

function exactRials(amount: FinancialRecord['amount'], currency: string) {
  const factor = ['ریال', 'IRR'].includes(currency) ? 1 : ['تومان', 'TOMAN', 'IRT'].includes(currency) ? 10 : 0;
  const rials = amount.mul(factor);
  return factor && rials.isInteger() ? BigInt(rials.toFixed(0)) : null;
}

type Recognition = {
  status: 'CONFLICT' | 'UNPROVEN' | 'EXACT'; itemId: string; invoiceNumber: string | null; voucherId: string | null;
  ledgerRials: bigint | null; originalRials: bigint | null; remainingRials: bigint | null;
};

type AccountProjection = Awaited<ReturnType<typeof import('./accountingCustomerTreasuryPrisma').projectCustomerAccountPrisma>>;

export async function readCustomerReconciliation(
  tx: import('@prisma/client').Prisma.TransactionClient,
  account: AccountProjection | null, checks: Check[],
  customerId: string, bookId: string | undefined, asOf: Date,
  records: FinancialRecord[], receivables: CommercialDebt[],
) {
  const unavailable = [...records, ...receivables].filter(row => row.updatedAt && row.updatedAt > asOf
    && (!row.customerId || row.customerId === customerId) && (!('kind' in row) || row.kind === 'INVOICE_CANDIDATE'));
  const historical = new Set(unavailable.map(row => row.id));
  const debts = receivables.filter(row => !historical.has(row.id));
  const invoices = new Map(records.filter(row => !historical.has(row.id) && row.kind === 'INVOICE_CANDIDATE'
    && (!row.systemInvoiceDate || row.systemInvoiceDate <= asOf)
    && (!row.customerId || row.customerId === customerId)).map(row => [row.id, row]));
  if (!bookId || !account) {
    const { recognition, commercial } = matchCommercialDebts(customerId, invoices, debts, historical, [], []);
    return commercial.length ? { recognition, commercial, ledgerRows:null, ledgerRials: null, appliedRials: 0n, refundedRials: 0n,
      allocatableRials: 0n, issues: [] } : null;
  }
  const profile = account.profile;
  const rules = await tx.accountingCustomerPostingRule.findMany({
    where: { legalEntityId: profile.legalEntityId, effectiveFrom: { lte: asOf } },
    select: { receivableAccountId: true, customerAdvanceAccountId: true },
  });
  const controlIds = [...new Set(rules.flatMap(rule => [rule.receivableAccountId, rule.customerAdvanceAccountId]))];
  const vouchers = new Set([
    ...account.receipts.flatMap(row => [row.postedVoucherId, ...row.adjustments.map(change => change.ledgerVoucherId)]),
    ...account.refunds.flatMap(row => [row.postedVoucherId, row.reversalVoucherId]), ...checks.flatMap(check => check.settlementIds),
  ].filter((id): id is string => !!id));
  // Original and reversing entries both contribute at their respective cutoffs.
  const posted: import('@prisma/client').Prisma.AccountingLedgerVoucherWhereInput = {
    bookId, status: { in: ['POSTED', 'REVERSED'] }, postedAt: { lte: asOf }, documentDate: { lte: asOf },
  };
  const [control, lines] = await Promise.all([
    tx.accountingLedgerLine.findMany({
      where: { partyId: profile.accountingPartyId, accountId: { in: controlIds }, voucher: posted },
      select: { id:true, voucherId:true, debitRials:true, creditRials:true, voucher:{select:{documentDate:true,referenceNumber:true}} },
    }),
    tx.accountingLedgerLine.findMany({
      where: { voucherId: { in: [...vouchers] }, voucher: posted, financialAccountId: { not: null } },
      select: { voucherId: true, financialAccountId: true, debitRials: true, creditRials: true },
    }),
  ]);
  const balance = (row: Pick<typeof control[number],'debitRials'|'creditRials'>) => BigInt(row.debitRials?.toString() ?? '0') - BigInt(row.creditRials?.toString() ?? '0');
  const items = account.activityItems.filter(item => item.sourceKind === 'OPENING' || (item.invoiceId && item.kind === 'RECEIVABLE'));
  const vouchersById = new Map((await tx.accountingLedgerVoucher.findMany({
    where: { ...posted, id: { in: items.flatMap(item => item.ledgerVoucherId ? [item.ledgerVoucherId] : []) } },
    select: { id: true, sourceId: true, sourceVersion: true, sourceType: true, status: true, documentDate: true,
      lines: { where: { partyId: profile.accountingPartyId, accountId: { in: rules.map(rule => rule.receivableAccountId) } },
        select: { debitRials: true, creditRials: true } } },
  })).map(row => [row.id, row]));
  const byVoucher = new Map<string, bigint>();
  for (const item of items) if (item.ledgerVoucherId) {
    byVoucher.set(item.ledgerVoucherId, (byVoucher.get(item.ledgerVoucherId) ?? 0n)
      + (item.kind === 'CREDIT' ? -item.originalRials : item.originalRials));
  }
  const recognition: Recognition[] = items.map(item => {
    const voucher = vouchersById.get(item.ledgerVoucherId ?? '');
    const postedTotal = voucher?.lines.length ? voucher.lines.reduce((sum, line) => sum + balance(line), 0n) : null;
    const ledgerRials = voucher && postedTotal === byVoucher.get(voucher.id) ? item.originalRials : null;
    const opening = item.sourceKind === 'OPENING';
    const record = item.financialRecordId ? invoices.get(item.financialRecordId) : undefined;
    const conflict = (item.financialRecordId && (!record || record.status === 'VOIDED'
      || (item.contractId && item.contractId !== record.contractId)
      || (record.systemInvoiceDate && voucher && record.systemInvoiceDate > voucher.documentDate)))
      || voucher?.status !== 'POSTED' || ledgerRials !== item.originalRials
      || (opening ? voucher.sourceType !== 'CUSTOMER_ACCOUNT_OPERATION' || !item.openingLineKey
        : voucher.sourceType !== 'CONTROL_TRANSFER' || voucher.sourceId !== item.controlEvidence.id
          || voucher.sourceVersion !== item.controlEvidence.version);
    return { status: conflict ? 'CONFLICT' : opening ? 'UNPROVEN' : 'EXACT', itemId: item.id,
      invoiceNumber: opening ? record?.systemInvoiceNumber ?? null : item.invoiceNumber, voucherId: item.ledgerVoucherId,
      originalRials: item.originalRials, remainingRials: item.remainingRials, ledgerRials };
  });
  const ledgerRows = controlIds.length ? control.map(row=>({ id:row.id, voucherId:row.voucherId, at:row.voucher.documentDate,
    label:row.voucher.referenceNumber ?? row.voucherId, amountRials:balance(row) })) : null;
  return { ledgerRows, ...matchCommercialDebts(customerId, invoices, debts, historical, items, recognition), ...reconcileCustomer(account, {
    netRials: ledgerRows?.reduce((sum,row)=>sum+row.amountRials,0n) ?? null,
    flows: lines.map(line => ({ voucherId: line.voucherId, financialAccountId: line.financialAccountId!, amountRials: balance(line) })),
  }, checks) };
}

function matchCommercialDebts(customerId: string, invoices: Map<string, FinancialRecord>, receivables: CommercialDebt[], historical: Set<string>,
  items: AccountProjection['activityItems'], recognition: Recognition[]) {
  const active = receivables.filter(row => row.status !== 'VOIDED' && (!row.customerId || row.customerId === customerId));
  const sources: { debt?: CommercialDebt; invoice?: FinancialRecord }[] = active.map(debt => ({
    debt, invoice: debt.invoiceRecordId ? invoices.get(debt.invoiceRecordId) : undefined,
  }));
  const withDebt = new Set(sources.map(source => source.invoice?.id));
  for (const invoice of invoices.values()) {
    if (!withDebt.has(invoice.id) && ['ISSUED', 'POSTED', 'APPROVED_FOR_ISSUE'].includes(invoice.status)) sources.push({ invoice });
  }
  const identity = (invoice: FinancialRecord) => invoice.systemInvoiceNumber?.trim()
    ? JSON.stringify([invoice.contractId, invoice.systemInvoiceNumber.trim()]) : invoice.id;
  const counts = new Map<string, number>();
  for (const { invoice } of sources) if (invoice) {
    const key = identity(invoice);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const posted = new Map(recognition.map(row => [row.itemId, row]));
  // Resolve both identifiers before assigning any posted amount to a claimant.
  const claims = new Map<string, number>();
  const matches = sources.map(({ debt, invoice }) => {
    const number = invoice?.systemInvoiceNumber?.trim();
    const candidates = invoice ? items.filter(item => item.financialRecordId === invoice.id
      || (item.invoiceId && number && item.invoiceNumber?.trim() === number && item.contractId === invoice.contractId)) : [];
    for (const item of candidates) claims.set(item.id, (claims.get(item.id) ?? 0) + 1);
    return { debt, invoice, candidates };
  });
  const commercial = matches.map(({ debt, invoice, candidates }) => {
    const originalRials = debt ? exactRials(debt.originalAmount, debt.currency) : null;
    const remainingRials = debt ? exactRials(debt.remainingAmount, debt.currency) : null;
    const paidRials = debt ? exactRials(debt.paidAmount, debt.currency) : null;
    const invoiceRials = invoice ? exactRials(invoice.amount, invoice.currency) : null;
    const sepidarRials = invoice?.sepidarAmount != null ? exactRials(invoice.sepidarAmount, invoice.currency) : null;
    const overpaidRials = paidRials != null && originalRials != null && paidRials > originalRials ? paidRials - originalRials : 0n;
    const ambiguous = candidates.length > 1 || candidates.some(item => claims.get(item.id)! > 1)
      || (invoice && (counts.get(identity(invoice)) ?? 0) > 1);
    const mismatch = invoice && (invoice.status === 'VOIDED' || (debt && invoice.contractId !== debt.contractId)
      || candidates.some(item => (item.financialRecordId && item.financialRecordId !== invoice.id)
        || (item.invoiceId && item.invoiceNumber?.trim() && invoice.systemInvoiceNumber?.trim()
          && item.invoiceNumber.trim() !== invoice.systemInvoiceNumber.trim())));
    // Keep a disputed posting visible once on its own.
    if (ambiguous || mismatch) for (const item of candidates) posted.get(item.id)!.status = 'CONFLICT';
    const linked = !ambiguous && !mismatch && candidates.length === 1 ? posted.get(candidates[0].id) : undefined;
    const opening = candidates[0]?.sourceKind === 'OPENING';
    const flags: string[] = [];
    if (!debt) flags.push('MISSING_RECEIVABLE');
    if (!invoice?.systemInvoiceDate || !invoice.systemInvoiceNumber?.trim()) flags.push('MISSING_INVOICE');
    if (!candidates.length) flags.push('NO_POSTING');
    if (invoice?.sepidarAmount == null) flags.push('MISSING_SEPIDAR');
    const incomplete = flags.length;
    if (overpaidRials > 0n) flags.push('OVERPAID');
    if ((invoice && invoiceRials == null) || (invoice?.sepidarAmount != null && sepidarRials == null)
      || (debt && (originalRials == null || remainingRials == null || paidRials == null))) flags.push('UNREPRESENTABLE_AMOUNT');
    // Both source amounts share the invoice currency. Compare before converting to whole rials.
    if (invoice?.sepidarAmount != null && !invoice.sepidarAmount.eq(invoice.amount)) flags.push('SEPIDAR_MISMATCH');
    if (invoiceRials != null && originalRials != null && invoiceRials !== originalRials) flags.push('INVOICE_MISMATCH');
    if (originalRials != null && remainingRials != null && paidRials != null && (paidRials < 0n || remainingRials < 0n
      || paidRials + remainingRials !== originalRials)) flags.push('BALANCE_MISMATCH');
    if (mismatch) flags.push('SOURCE_MISMATCH');
    if (ambiguous) flags.push('AMBIGUOUS');
    if (linked && (linked.status === 'CONFLICT' || (debt && (linked.originalRials !== (opening ? remainingRials : originalRials)
      || (!opening && linked.remainingRials !== remainingRials))))) flags.push('LEDGER_MISMATCH');
    const status: Recognition['status'] = flags.length > incomplete ? 'CONFLICT'
      : linked && debt && !flags.includes('MISSING_INVOICE') ? 'EXACT' : 'UNPROVEN';
    if (linked) linked.status = status;
    const verified = linked && status !== 'CONFLICT' && linked.ledgerRials != null;
    const row = { status, itemId: debt?.id ?? invoice!.id, voucherId: linked?.voucherId ?? null,
      invoiceNumber: invoice?.systemInvoiceNumber ?? null, originalRials, remainingRials, ledgerRials: verified ? linked.ledgerRials : null };
    if (debt) recognition.push(row);
    return { ...row, flags, invoiceRials, paidRials, overpaidRials, sepidarRials,
      linkedItemId: linked?.itemId ?? null, verifiedRemainingRials: verified ? linked.remainingRials : null };
  });
  for (const itemId of historical) commercial.push({
    itemId, status: 'UNPROVEN', flags: ['HISTORY_UNAVAILABLE'], invoiceNumber: null, voucherId: null,
    originalRials: null, remainingRials: null, paidRials: null, invoiceRials: null, sepidarRials: null,
    overpaidRials: 0n, ledgerRials: null, linkedItemId: null, verifiedRemainingRials: null,
  });
  return { recognition, commercial };
}

export function customerCommercialSources(scope: import('./partnerSales/accounting/readScope').AccountingReadScope,
  customerId: string, contractIds: string[], asOf: Date) {
  return Promise.all([
    scope.database.accountingFinancialRecord.findMany({ where: scope.financial({ OR: [{ customerId }, { customerId: null, contractId: { in: contractIds } }], createdAt: { lte: asOf } }),
        select: { id: true, contractId: true, customerId: true, kind: true, status: true, amount: true, currency: true, systemInvoiceNumber: true,
          systemInvoiceDate: true, sepidarAmount: true, createdAt: true, updatedAt: true, financiallyApprovedAt: true }, orderBy: { createdAt: 'desc' } }),
    scope.database.accountingReceivable.findMany({ where: scope.receivable({ OR: [{ customerId }, { customerId: null, contractId: { in: contractIds } }], createdAt: { lte: asOf } }),
        select: { id: true, contractId: true, invoiceRecordId: true, customerId: true, createdAt: true, updatedAt: true, originalAmount: true, remainingAmount: true, paidAmount: true, currency: true, dueDate: true, status: true }, orderBy: { dueDate: 'asc' } }),
  ]);
}
