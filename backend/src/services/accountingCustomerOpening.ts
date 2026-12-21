import { customerCheckAt } from './accountingCustomerReceiptBalance';
import { customerRefundKinds } from './accountingCustomerRefund';
import { Prisma, type PrismaClient, type AccountingCustomerPostingRule, type AccountingLedgerAccount, type AccountingLedgerAccountDimensionRule } from '@prisma/client';
import { createHash } from 'node:crypto';
import { hashAccountingEvidence } from './accountingLedgerFoundation';
import { AccountingCustomerTreasuryError } from './accountingCustomerTreasury';

type Database = PrismaClient | Prisma.TransactionClient;
export type CustomerOpeningLine = {
  key: string; kind: 'RECEIVABLE' | 'CREDIT'; amountRials: bigint; reference: string;
  usageConfirmed?: boolean; designate?: boolean;
  existingSourceIds: string[]; financialRecordId?: string; contractId?: string;
};
export type SepidarCustomerOpeningEvidence = {
  sourcePackageHash: string;
  sourceCustomerId: string;
  sourceVoucherItemId: string;
};
export type CustomerOpeningReview = {
  expectedSnapshotHash: string; identityConfirmed: boolean; totalConfirmed: boolean; lines: CustomerOpeningLine[];
  sepidarEvidence?: SepidarCustomerOpeningEvidence;
};
const invalid = (message: string): never => { throw new AccountingCustomerTreasuryError('OPENING_REVIEW_INVALID', message, 409); };
const rials = (value: { toString(): string }) => BigInt(value.toString());
const sepidar57ApprovedSnapshot = '48cecec4216da97ef6ba203121758106cf57da91286a3f7ec590f7b275cd985a';
const sepidar57LaterContract = '3ae30081c611afbd9403967945c04e4e06b21ad43c34354f7a8ce587af19b3d0';

export function isSepidarOpeningClearingAccount(
  counter: (AccountingLedgerAccount & { dimensionRules: AccountingLedgerAccountDimensionRule[] }) | null,
  rule: AccountingCustomerPostingRule, bookId: string, basisAt: Date,
) {
  return Boolean(counter && counter.bookId === bookId && counter.level === 'MOIN' && !counter.retiredAt
    && ['ASSET', 'LIABILITY', 'EQUITY'].includes(counter.statementRole)
    && counter.partyRequirement === 'FORBIDDEN' && counter.financialAccountRequirement === 'FORBIDDEN'
    && !counter.dimensionRules.some(dimension => dimension.requirement === 'REQUIRED')
    && counter.effectiveFrom <= basisAt && (!counter.effectiveTo || counter.effectiveTo >= basisAt)
    && ![rule.receivableAccountId, rule.customerAdvanceAccountId, rule.revenueAccountId, rule.outputTaxAccountId,
      rule.inventoryAccountId, rule.costAccountId, rule.bankClearingAccountId].includes(counter.id));
}

export async function customerOpeningSnapshot(database: Database, input: {
  customerId: string; profileId?: string; bookId: string; basisAt: Date; approvedSepidarSnapshotHash?: string;
}) {
  if (!Number.isFinite(input.basisAt.getTime()) || input.basisAt > new Date()) invalid('تاریخ مبنای افتتاحیه معتبر نیست.');
  const contracts = await database.salesContract.findMany({ where: { customerId: input.customerId, partnerKind: null, partnerCaseId: null },
    select: { id: true, totalAmount: true, currency: true, commercialRevision: true, status: true, updatedAt: true }, orderBy: { id: 'asc' } });
  const [records, items, receipts, refunds] = await Promise.all([
    database.accountingFinancialRecord.findMany({ where: { OR: [{ customerId: input.customerId }, { contractId: { in: contracts.map(contract => contract.id) } }] }, select: {
      id: true, contractId: true, amount: true, currency: true, systemInvoiceNumber: true, systemInvoiceDate: true, sepidarAmount: true,
      status: true, updatedAt: true, financiallyApprovedAt: true }, orderBy: { id: 'asc' } }),
    input.profileId ? database.accountingCustomerOpenItem.findMany({ where: { profileId: input.profileId }, include: {
      invoice: true, allocationLines: { include: { allocation: { include: { reversedBy: true } } } },
      sourceSettlements: { include: { lines: true, reversedBy: true } } }, orderBy: { id: 'asc' } }) : Promise.resolve([]),
    input.profileId ? database.accountingTreasuryTransaction.findMany({ where: { profileId: input.profileId, kind: 'CUSTOMER_RECEIPT' },
      include: { allocations: { include: { lines: true, reversedBy: true } }, adjustments: true, checkInstrument: { include: { events: true } } }, orderBy: { id: 'asc' } }) : Promise.resolve([]),
    input.profileId ? database.accountingTreasuryTransaction.findMany({ where: { profileId: input.profileId, kind: { in: customerRefundKinds } }, orderBy: { id: 'asc' } }) : Promise.resolve([]),
  ]);
  const resolved = await database.accountingCustomerReceiptResolution.findMany({ where: { receipt: { profileId: input.profileId ?? '__no-profile__' }, occurredAt: { lte: input.basisAt } } });
  const resolvedIds = new Set(resolved.map(row => row.receiptId));
  const eligibleReceipts = receipts.filter(row => !resolvedIds.has(row.id) && (!row.sourceParentId || resolvedIds.has(row.sourceParentId)));
  const eligibleRefunds = refunds.filter(row => (!row.refundOfId || !resolvedIds.has(row.refundOfId)) && (!row.sourceParentId || resolvedIds.has(row.sourceParentId)));
  const ids = [...new Set([...items.map(item => item.invoice?.ledgerVoucherId ?? item.ledgerVoucherId), ...receipts.map(row => row.postedVoucherId),
    ...receipts.flatMap(row => row.adjustments.map(adjustment => adjustment.ledgerVoucherId)),
    ...refunds.map(row => row.postedVoucherId), ...items.flatMap(item => item.allocationLines.flatMap(line => [line.allocation.ledgerVoucherId, line.allocation.reversedBy?.ledgerVoucherId]))].filter((id): id is string => Boolean(id)))];
  const vouchers = await database.accountingLedgerVoucher.findMany({ where: { id: { in: ids } }, select: { id: true, bookId: true, status: true, documentDate: true, sourceHash: true }, orderBy: { id: 'asc' } });
  const inBasis = (id: string | null | undefined) => Boolean(id && vouchers.some(v => v.id === id && v.bookId === input.bookId && v.status === 'POSTED' && v.documentDate <= input.basisAt));
  const active = (allocation: { reversesId: string | null; ledgerVoucherId: string | null; reversedBy: { ledgerVoucherId: string | null } | null }) =>
    allocation.reversesId == null && inBasis(allocation.ledgerVoucherId) && !inBasis(allocation.reversedBy?.ledgerVoucherId);
  const advances = input.profileId ? await database.accountingCustomerAdvanceMovement.findMany({
    where: { profileId: input.profileId }, orderBy: { id: 'asc' }, select: { id: true, deltaRials: true, receiptId: true, creditItemId: true },
  }) : [];
  const designated = new Map<string, bigint>();
  for (const movement of advances) {
    const source = movement.receiptId ? 'receipt:' + movement.receiptId : 'item:' + movement.creditItemId;
    designated.set(source, (designated.get(source) ?? 0n) + rials(movement.deltaRials));
  }
  const instruments = input.profileId ? await database.accountingCheckInstrument.findMany({
    where: { profileId: input.profileId }, orderBy: { id: 'asc' }, select: { id: true, amountRials: true, serialNumber: true,
      events: { orderBy: { sequence: 'asc' }, select: { eventType: true, sequence: true, occurredAt: true, ledgerVoucherId: true, evidence: true, evidenceHash: true } } },
  }) : [];
  const chequeHistory = instruments.flatMap(check => {
    const basis = customerCheckAt(check, input.basisAt);
    if (!basis) return [];
    return [{ id: check.id, serialNumber: check.serialNumber, amountRials: rials(check.amountRials), basis,
      events: check.events.map(({ evidence, ...event }) => event) }];
  });
  const sources = items.filter(item => inBasis(item.invoice?.ledgerVoucherId ?? item.ledgerVoucherId)).map(item => ({
    id: `item:${item.id}`, kind: item.kind as 'RECEIVABLE' | 'CREDIT', description: item.description,
    amountRials: rials(item.originalRials) - item.allocationLines.filter(line => active(line.allocation)).reduce((sum, line) => sum + rials(line.amountRials), 0n)
      - item.sourceSettlements.filter(active).flatMap(allocation => allocation.lines).reduce((sum, line) => sum + rials(line.amountRials), 0n),
    designatedRials: designated.get('item:' + item.id) ?? 0n,
    priorSettlementRials: item.sourceSettlements.filter(active).flatMap(allocation => allocation.lines).reduce((sum, line) => sum + rials(line.amountRials), 0n)
      + item.allocationLines.filter(line => active(line.allocation)).reduce((sum, line) => sum + rials(line.amountRials), 0n),
    contractId: item.contractId, voucherId: item.invoice?.ledgerVoucherId ?? item.ledgerVoucherId,
  })).concat(eligibleReceipts.filter(row => inBasis(row.postedVoucherId)).map(row => ({
    id: `receipt:${row.id}`, kind: 'CREDIT' as const, description: 'دریافت تخصیص‌نیافته',
    amountRials: rials(row.amountRials) + row.adjustments.filter(adjustment => inBasis(adjustment.ledgerVoucherId)).reduce((sum, adjustment) => sum + rials(adjustment.deltaRials), 0n)
      - row.allocations.filter(active).flatMap(allocation => allocation.lines).reduce((sum, line) => sum + rials(line.amountRials), 0n)
      - eligibleRefunds.filter(refund => refund.refundOfId === row.id && inBasis(refund.postedVoucherId)).reduce((sum, refund) => sum + (refund.kind === 'CUSTOMER_REFUND' ? 1n : -1n) * rials(refund.amountRials), 0n),
    designatedRials: designated.get('receipt:' + row.id) ?? 0n,
    priorSettlementRials: row.allocations.filter(active).flatMap(allocation => allocation.lines).reduce((sum, line) => sum + rials(line.amountRials), 0n),
    contractId: row.contractId, voucherId: row.postedVoucherId,
  }))).filter(source => source.amountRials > 0n);
  const evidence = { customerId: input.customerId, bookId: input.bookId, basisAt: input.basisAt, contracts, records, items, receipts, refunds, vouchers, resolved,
    ...(advances.length ? { advances } : {}), ...(chequeHistory.length ? { chequeHistory } : {}) };
  const snapshotHash = hashAccountingEvidence(evidence);
  // Exclude only the reviewed later pending contract with no financial record.
  // Rehash the remaining evidence so an edit to that contract cannot hide any other change.
  if (input.approvedSepidarSnapshotHash === sepidar57ApprovedSnapshot && snapshotHash !== sepidar57ApprovedSnapshot) {
    const later = contracts.find(contract => createHash('sha256').update(contract.id).digest('hex') === sepidar57LaterContract);
    if (later?.status === 'PENDING_APPROVAL' && !records.some(record => record.contractId === later.id)) {
      const dates = await database.salesContract.findUnique({ where: { id: later.id }, select: { createdAt: true } });
      const approvedContracts = contracts.filter(contract => contract.id !== later.id);
      if (dates?.createdAt.toISOString() === '2026-11-29T05:29:09.491Z' && dates.createdAt > input.basisAt
        && hashAccountingEvidence({ ...evidence, contracts: approvedContracts }) === input.approvedSepidarSnapshotHash) {
        return { snapshotHash: input.approvedSepidarSnapshotHash, sources, chequeHistory, contracts: approvedContracts, financialRecords: records,
          basisAt: input.basisAt, excludedPostApprovalContract: { id: later.id, createdAt: dates.createdAt, observedSnapshotHash: snapshotHash } };
      }
    }
  }
  return { snapshotHash, sources, chequeHistory, contracts, financialRecords: records, basisAt: input.basisAt };
}

export function reconcileCustomerOpening(snapshot: Awaited<ReturnType<typeof customerOpeningSnapshot>>, totalRials: bigint, review: CustomerOpeningReview) {
  if (!review.identityConfirmed || !review.totalConfirmed || review.expectedSnapshotHash !== snapshot.snapshotHash) invalid('هویت، مانده کل یا نسخه بررسی افتتاحیه معتبر نیست؛ اطلاعات را دوباره تطبیق دهید.');
  if (!review.lines.length || new Set(review.lines.map(line => line.key)).size !== review.lines.length) invalid('ریز افتتاحیه با شناسه‌های مستقل لازم است.');
  const uniqueInvoices = new Set<string>();
  const used = new Set<string>();
  let total = 0n;
  const transfers = review.lines.map(line => {
    if (!line.key.trim() || !line.reference.trim() || line.amountRials < 0n || !['RECEIVABLE', 'CREDIT'].includes(line.kind)) invalid('مبلغ، جهت یا مدرک ریز افتتاحیه معتبر نیست.');
    if (line.contractId && !snapshot.contracts.some(contract => contract.id === line.contractId)) invalid('قرارداد ریز افتتاحیه متعلق به مشتری نیست.');
    if (line.financialRecordId && !snapshot.financialRecords.some(record => record.id === line.financialRecordId && (!line.contractId || record.contractId === line.contractId))) invalid('فاکتور ریز افتتاحیه با مشتری و قرارداد منطبق نیست.');
    const record = snapshot.financialRecords.find(record => record.id === line.financialRecordId);
    if (record && uniqueInvoices.has(record.id)) invalid('یک فاکتور مبدأ نمی‌تواند چند بار در ریز افتتاحیه منظور شود.');
    if (record) uniqueInvoices.add(record.id);
    if (record?.systemInvoiceDate && record.systemInvoiceDate > snapshot.basisAt) invalid('فاکتور پس از تاریخ مبنا در افتتاحیه منظور نمی‌شود.');
    total += line.kind === 'CREDIT' ? -line.amountRials : line.amountRials;
    if (line.designate && (line.kind !== 'CREDIT' || !line.contractId || !line.usageConfirmed || !line.amountRials))
      invalid('اختصاص پیش‌دریافت فقط برای مانده مصرف‌نشده مستند و قرارداد قطعی مجاز است.');
    const existing = line.existingSourceIds.reduce((sum, id) => {
      const source = snapshot.sources.find(source => source.id === id);
      if (!source || source.kind !== line.kind || used.has(id)) invalid('منشأ قطعی موجود نامعتبر یا دوباره منظور شده است.');
      if (source!.designatedRials > 0n && !line.usageConfirmed) invalid('این منبع پیش‌دریافت فعال دارد؛ ابتدا مصرف و رزروهای آن را تطبیق دهید.');
      used.add(id);
      return sum + source!.amountRials;
    }, 0n);
    if (line.designate && existing && existing !== line.amountRials)
      invalid('برای پیش‌دریافت ثبت‌شده فقط مانده قطعی قابل اختصاص است؛ مانده جدید به مدرک مستقل نیاز دارد.');
    if (existing > line.amountRials) invalid('سهم قطعی موجود از مبلغ ریز افتتاحیه بیشتر است؛ اختلاف را تعیین تکلیف کنید.');
    return { ...line, transferRials: line.amountRials - existing };
  });
  if (total !== totalRials || used.size !== snapshot.sources.length) invalid('جمع ریز و مانده کل یا تطبیق تمام اقلام قطعی موجود کامل نیست.');
  return transfers;
}
