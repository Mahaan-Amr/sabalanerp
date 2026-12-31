import { customerDispatchTrips } from './customerDispatchTrips';
import { customerSalesTerms } from './customerSalesTerms';
import { customerPosition } from './customerPosition';
import { customerExitedSales } from './customerExitedSales';
import { customerMeasures } from './customerMeasures';
import { replaceCheckWithin, type Replacement } from './customerCheckReplacement';
import { advanceShares } from './customerAdvanceRelease';
import { partnerOwner } from './accountingPartnerWorkspace';
import { customerName, resolveCustomerWorkspace } from './accountingCustomerIdentity';
export { resolveCustomerWorkspace } from './accountingCustomerIdentity';
import { randomUUID } from 'node:crypto';
import { customerCommercialSources, readCustomerReconciliation } from './customerReconciliation';
import { Prisma, type PrismaClient } from '@prisma/client';
import { AccountingCustomerTreasuryError, type CustomerTreasuryActor } from './accountingCustomerTreasury';
import { projectCustomerAccountPrisma, projectCustomerAccountsPrisma, customerStatementMovements, recordCustomerReceiptPrisma, allocateCustomerReceiptPrisma, allocateCustomerCreditPrisma, reverseCustomerAllocationPrisma, committedCreditAllocationIds, requireSettlementSource, requireCustomerConsumptionDate } from './accountingCustomerTreasuryPrisma';
import { designateOpeningWithin, designateWithin, type Designation } from './customerAdvance';
import { requireAllocationReservationWithin } from './accountingCustomerAllocationFence';
import { reverseCustomerRefund } from './accountingCustomerRefundReversal';
import { collectedCustomerCheckRials } from './accountingCustomerReceiptBalance';
import { resolveCustomerReceiptWithin, type CustomerResolvedReceiptShare } from './accountingCustomerReceiptResolution';
import { requireCustomerReceiptSourceDate } from './accountingCustomerReceiptSource';
import { createAccountingLedgerApplication, hashAccountingEvidence, IRR_ROUNDING_RULE_V1 } from './accountingLedgerFoundation';
import { createAccountingLedgerPrismaRepository } from './accountingLedgerPrismaRepository';
import { withAccountingReadScope } from './partnerSales/accounting/readScope';
import { customerCreditBalance } from './specialCustomerCredit';
import { customerOpeningSnapshot, isSepidarOpeningClearingAccount, reconcileCustomerOpening, type CustomerOpeningReview } from './accountingCustomerOpening';
import { requireSepidarCustomerOpeningWithin } from './sepidarCustomerOpeningAdmission';
import { recordCustomerReceiptPartsWithin, type CustomerReceiptPart } from './accountingCustomerReceiptParts';
import { reverseReceiptConsumptionWithin, correctCustomerReceiptWithin, type CustomerReceiptAllocationReversal } from './accountingCustomerReceiptCorrection';
import { recordCustomerCheckBankWithin } from './accountingCustomerCheckBank';
import { customerCompoundCommandWithin } from './accountingCustomerCommand';
import { recordCustomerCheckEndorsementWithin } from './accountingCustomerCheckEndorsement';
import { listCustomerChequeReceiptCandidates, recordCustomerChequeReceiptWithin, resolveCustomerChequeWorkspaceDateWithin, type CustomerChequeReceipt } from './accountingCustomerChequeReceipt';

type Database = PrismaClient | Prisma.TransactionClient;
const fail = (code: string, message: string, status = 409): never => { throw new AccountingCustomerTreasuryError(code, message, status); };
const amount = (value: { toString(): string }) => BigInt(value.toString());
// Reading a CRM-only account must not create an accounting identity or an approval relationship.
export async function ensureCustomerWorkspaceProfile(database: Database, id: string, actor: CustomerTreasuryActor, effectiveFrom = new Date()) {
  if (actor.profile === 'VIEWER') return fail('ACCOUNTING_WRITE_FORBIDDEN', 'مجوز ثبت عملیات مالی ندارید.', 403);
  const resolved = await resolveCustomerWorkspace(database, id,{actorId:actor.id,write:true});
  if (!resolved.book) return fail('ACCOUNTING_SETUP_REQUIRED', 'ابتدا دفتر حسابداری را راه‌اندازی کنید.');
  if (resolved.profile) return resolved.profile;
  if (resolved.sourceKind==='CUSTOMER' && (!resolved.customer || resolved.customer.cardDeletedAt)) return fail('HISTORICAL_CUSTOMER', 'برای مشتری حذف‌شده پرونده مالی جدید ایجاد نمی‌شود.');
  const identity = { legalEntityId: resolved.book.legalEntityId, sourceKind: resolved.sourceKind, sourceId: resolved.customerId };
  const party = await database.accountingParty.upsert({ where: { legalEntityId_sourceKind_sourceId: identity },
    create: { ...identity, displayName: resolved.displayName, activeFrom: effectiveFrom }, update: {} });
  if (!await database.accountingPartyRoleAssignment.findFirst({ where: { partyId: party.id, role: 'CUSTOMER', effectiveTo: null } })) {
    await database.accountingPartyRoleAssignment.create({ data: { partyId: party.id, role: 'CUSTOMER', effectiveFrom, createdBy: actor.id } });
  }
  const profile = await database.accountingCustomerProfile.upsert({ where: { legalEntityId_partySourceKind_partySourceId: {
    legalEntityId: identity.legalEntityId, partySourceKind: identity.sourceKind, partySourceId: identity.sourceId,
  } }, create: { legalEntityId: identity.legalEntityId, partySourceKind: identity.sourceKind, partySourceId: identity.sourceId,
    accountingPartyId: party.id, displayName: resolved.displayName, activeFrom: effectiveFrom, createdBy: actor.id }, update: {} });
  await createAccountingLedgerPrismaRepository(database, true).appendAudit({ action: 'CUSTOMER_ACCOUNT_CREATED', result: 'SUCCEEDED',
    actorId: actor.id, effectiveProfile: actor.profile, entityType: 'CUSTOMER_ACCOUNT', entityId: profile.id,
    correlationId: randomUUID(), reason: 'ایجاد پرونده بدون مانده برای عملیات صریح حسابدار', payloadHash: hashAccountingEvidence(identity) });
  return profile;
}

type PageInput = { actorId?:string; search?: string; page?: number; pageSize?: number; asOf: Date };
export async function customerWorkspacePage(tx: Prisma.TransactionClient, input: PageInput, maxPageSize=50) {
  if ((input.page != null && !Number.isNaN(input.page) && (!Number.isSafeInteger(input.page) || input.page < 1))
    || (input.pageSize != null && !Number.isNaN(input.pageSize) && (!Number.isSafeInteger(input.pageSize) || input.pageSize < 1))) return fail('INVALID_PAGINATION', 'شماره صفحه معتبر نیست.', 400);
  const page = Math.max(1, Math.floor(input.page || 1));
  const pageSize = Math.min(maxPageSize, Math.max(1, Math.floor(input.pageSize || 25)));
  const search = input.search?.trim();
  const where: Prisma.CrmCustomerWhereInput = { partnerOwnerProfileId: null, ...(search ? { OR: ['firstName', 'lastName', 'companyName', 'nationalCode'].map(key => ({ [key]: { contains: search, mode: 'insensitive' } })) } : {}) };

    const [customers, total, book] = await Promise.all([
      tx.crmCustomer.findMany({ where, select: { id: true, firstName: true, lastName: true, companyName: true, trustCategory: true, cardDeletedAt: true },
        orderBy: [{ lastName: 'asc' }, { id: 'asc' }], skip: (page - 1) * pageSize, take: pageSize }),
      tx.crmCustomer.count({ where }), tx.accountingBook.findFirst({ where: { isPrimary: true }, orderBy: { createdAt: 'asc' } }),
    ]);
    const partners = input.actorId ? await tx.partnerCommercialAccount.findMany({where:{
      saleRecords:{some:{case:{state:'COMMITTED',committedAt:{lte:input.asOf}}}},
      ...(search && {OR:[{profile:{user:{firstName:{contains:search,mode:'insensitive'}}}},
        {profile:{user:{lastName:{contains:search,mode:'insensitive'}}}},
        {saleRecords:{some:{recordNumber:{contains:search,mode:'insensitive'}}}}]}),
    },select:{id:true},orderBy:{id:'asc'}}) : [];
    const visible: Array<{id:string;displayName:string}>=[];
    for (const partner of partners) {
      try {
        const owner=await partnerOwner(tx,partner.id,{actorId:input.actorId!});
        const seller=owner.profile.user;
        visible.push({id:partner.id,displayName:'همکار '+seller.firstName+' '+seller.lastName});
      } catch (error) {
        if (!(error instanceof AccountingCustomerTreasuryError && error.status===403)) throw error;
      }
    }
    const offset=Math.max(0,(page-1)*pageSize-total);
    const pagePartners=visible.slice(offset,offset+pageSize-customers.length);
    const profiles = book ? await tx.accountingCustomerProfile.findMany({ where: { legalEntityId: book.legalEntityId, OR:[
      {partySourceKind:'CUSTOMER',partySourceId:{in:customers.map(row=>row.id)}},
      {partySourceKind:'PARTNER',partySourceId:{in:pagePartners.map(row=>row.id)}}] } }) : [];
    const projections = await projectCustomerAccountsPrisma(tx, { profileIds: profiles.map(row => row.id), asOf: input.asOf });
    return {customers,profiles,projections,pagePartners,total:total+visible.length,page,pageSize};
}

export async function listCustomerWorkspaceAccounts(database: PrismaClient, input: PageInput) {
  return database.$transaction(async tx => {
    const {customers,profiles,projections,pagePartners,total,page,pageSize} = await customerWorkspacePage(tx,input);
    const items = customers.map(customer => {
      const profile = profiles.find(row => row.partySourceKind==='CUSTOMER' && row.partySourceId === customer.id);
      const projection = profile ? projections.find(row => row.profile.id === profile.id) : null;
      const receivable = projection?.receivableRials ?? 0n;
      const unallocated = projection?.unallocatedCreditRials ?? 0n;
      return { id: profile?.id ?? `customer:${customer.id}`, customerId: customer.id, displayName: customerName(customer),
        sourceKind:'CUSTOMER' as 'CUSTOMER'|'PARTNER', trustCategory: customer.trustCategory, historical: Boolean(customer.cardDeletedAt), receivableRials: receivable,
        unallocatedCreditRials: unallocated, netBalanceRials: receivable - unallocated, openItemCount: projection?.openItems.length ?? 0,
        hasActivity: Boolean(projection && (projection.activityItems.length || projection.receipts.length)) };
    });
    for (const partner of pagePartners) {
      const profile=profiles.find(row=>row.partySourceKind==='PARTNER' && row.partySourceId===partner.id);
      const projection=projections.find(row=>row.profile.id===profile?.id);
      const receivableRials=projection?.receivableRials ?? 0n;
      const unallocatedCreditRials=projection?.unallocatedCreditRials ?? 0n;
      items.push({id:profile?.id ?? 'partner:'+partner.id,customerId:partner.id,displayName:profile?.displayName ?? partner.displayName,
        sourceKind:'PARTNER',trustCategory:'NORMAL',historical:false,receivableRials,unallocatedCreditRials,netBalanceRials:receivableRials-unallocatedCreditRials,
        openItemCount:projection?.openItems.length ?? 0,hasActivity:Boolean(projection && (projection.activityItems.length || projection.receipts.length))});
    }
    return { items, total, page, pageSize };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 });
}

// Older clients use these fields to choose forms. Authorization is enforced
// separately by the accounting routes and command handlers.
function customerOperations(book: unknown) {
  const availability = book ? { status: 'AVAILABLE' } as const
    : { status: 'CLOSED', message: 'دفتر حسابداری اصلی در دسترس نیست.' } as const;
  return { sourceShareWrites: availability, receiptCancellation: availability,
    chequeLifecycleWrites: availability, chequeReceiptWrites: availability };
}

export async function readCustomerWorkspace(database: PrismaClient, input: { id: string; asOf: Date; userId: string; openingBasisAt?: Date }) {
  return withAccountingReadScope(database, { userId: input.userId }, async scope => {
    const tx = scope.database;
    const resolved = await resolveCustomerWorkspace(tx, input.id,{actorId:input.userId});
    let partyWritable=true;
    if (resolved.sourceKind==='PARTNER') {
      try { await partnerOwner(tx,resolved.customerId,{actorId:input.userId,write:true}); }
      catch (error) {
        if (!(error instanceof AccountingCustomerTreasuryError && error.status===403)) throw error;
        partyWritable=false;
      }
    }
    const projection = resolved.profile ? await projectCustomerAccountPrisma(tx, { profileId: resolved.profile.id, asOf: input.asOf }) : null;
    const available = new Map(advanceShares(projection?.advanceMovements ?? []).map(share =>
      [share.origin.id, share.remaining - share.reserved]));
    const {version, contracts, checks, checkBalances} = await customerPosition(tx,resolved,projection,input);
    const creditAllocations = projection?.creditAllocations.filter(row=>!row.settlementDiscount) ?? [];
    const creditReversals = resolved.profile
      ? await committedCreditAllocationIds(tx, resolved.profile.id, creditAllocations.filter(row => !row.reversedAt).map(row => row.id))
      : new Set<string>();
    const contractIds = contracts.map(row => row.id);
    const [[financialRecords, receivables], payments, chequeReceiptCandidates, salesTerms] = await Promise.all([
      customerCommercialSources(scope, resolved.customerId, contractIds, input.asOf),
      tx.accountingPaymentStatus.findMany({ where: scope.payment({ OR: [{ contractId: { in: contractIds } }, { receivable: { customerId: resolved.customerId } }], createdAt: { lte: input.asOf } }),
        select: { id: true, contractId: true, method: true, createdAt: true, amount: true, currency: true, status: true, checkStatus: true, checkNumber: true, checkDueDate: true, occurredAt: true }, orderBy: { createdAt: 'desc' } }),
      resolved.profile ? listCustomerChequeReceiptCandidates(tx, resolved.profile.id, resolved.profile.legalEntityId, input.asOf) : [],
      customerSalesTerms(tx, resolved.sourceKind === "PARTNER" ? [] : contracts.filter(row => !row.historyUnavailable).map(row => row.id), input.asOf),
    ]);
    const audit = await readCustomerReconciliation(tx, projection,
      checkBalances,
      resolved.customerId, resolved.book?.id, input.asOf, financialRecords, receivables);
    const {ledgerRows,...report} = audit ?? {ledgerRows:null};
    const reconciliation = audit ? report as Omit<typeof audit,"ledgerRows"> : null;
    const receivableRials = projection?.receivableRials ?? 0n;
    const unallocatedCreditRials = projection?.unallocatedCreditRials ?? 0n;
    const credit = resolved.customer && !resolved.customer.cardDeletedAt ? await customerCreditBalance(tx, resolved.customerId) : null;
    const openingReview = resolved.profile ? await tx.accountingCustomerOpeningReview.findUnique({ where: { profileId: resolved.profile.id } }) : null;
    const openingAttributions = openingReview ? await tx.accountingCustomerOpeningAttribution.findMany({ where: { openingReviewId: openingReview.id }, orderBy: [{ lineKey: 'asc' }, { sequence: 'desc' }] }) : [];
    const opening = resolved.book && resolved.sourceKind==='CUSTOMER' ? await customerOpeningSnapshot(tx, { customerId: resolved.customerId, profileId: resolved.profile?.id,
      bookId: resolved.book.id, basisAt: input.openingBasisAt ?? openingReview?.basisAt ?? input.asOf }) : null;
    const statement = projection ? customerStatementMovements(projection) : [];
    // History follows posting time, while statements retain their accounting dates.
    const voucherIds = [...new Set(statement.flatMap(row => row.voucherId ? [row.voucherId] : []))];
    const postings = voucherIds.length ? await tx.accountingLedgerVoucher.findMany({
      where: { id: { in: voucherIds } }, select: { id: true, postedAt: true },
    }) : [];
    const posted = new Map(postings.map(row => [row.id, row.postedAt]));
    const movements = statement.map(row => ({ ...row, recordedAt: row.voucherId ? posted.get(row.voucherId) : null }));
    return { ...projection,
      sourceKind:resolved.sourceKind,partyWritable,...customerOperations(resolved.book), movements, credit, profile: projection?.profile ?? null, customerId: resolved.customerId, displayName: resolved.displayName,
      customer: resolved.customer, bookId: resolved.book?.id ?? null, receivableRials, unallocatedCreditRials,
      debitOpenRials: projection?.debitOpenRials ?? 0n, standaloneCreditRials: projection?.standaloneCreditRials ?? 0n,
      refundableRials: (projection?.receipts ?? []).reduce((sum, receipt) => sum + receipt.refundableRials, 0n) + (projection?.openItems ?? []).filter(row => row.kind === 'CREDIT').reduce((sum, row) => sum + row.refundableRials, 0n),
      advanceMovements: projection?.advanceMovements.map(row => ({ ...row, availableRials: available.get(row.id) ?? 0n })) ?? [], allocationVersion: version,
      dispatchTrips: await customerDispatchTrips(tx,contracts,resolved.sourceKind==='PARTNER',resolved.profile?.id,input.asOf),
      exitedSales: await customerExitedSales(tx, projection, input.asOf),
      contracts: contracts.map(row => ({ ...row, salesTerms: salesTerms.get(row.id) })), measures:customerMeasures(projection,contracts,checkBalances,ledgerRows,input.asOf),
      netBalanceRials: receivableRials - unallocatedCreditRials,
      financialRecords: financialRecords.filter(row => row.updatedAt <= input.asOf && (!row.systemInvoiceDate || row.systemInvoiceDate <= input.asOf)),
      receivables: receivables.filter(row => row.updatedAt <= input.asOf), payments, chequeReceiptCandidates,
      reconciliation,
      treasuryChecks: checks.map(({ check, snapshot, history }) => ({ ...check, history, status: snapshot.status, replacedRials: snapshot.replacedRials,
        clearedRials: new Prisma.Decimal(snapshot.clearedRials.toString()),
        unpaidRials: new Prisma.Decimal(snapshot.unpaidRials.toString()), events: snapshot.sequence === null ? [] : [{ sequence: snapshot.sequence }] })),
      openingReview, openingAttributions, openingChequeHistory: opening?.chequeHistory ?? [], openingSnapshotHash: opening?.snapshotHash, openingSources: opening?.sources ?? [], creditAllocations: creditAllocations.map(row => ({ ...row, reversalAvailable: !projection?.activityItems.some(item=>item.id===row.creditItemId && item.sourceKind==='DISPATCH_CORRECTION') && creditReversals.has(row.id) && !row.lines.some(line => projection?.activityItems.some(item => item.id === line.openItemId && ['REVERSE_DISCOUNT','TRANSFER_OUT','TRANSFER_IN_REVERSAL','PROJECT_RETURN_REVERSAL'].includes(item.sourceKind))) })),
      openItems: projection?.openItems ?? [], activityItems: projection?.activityItems ?? [], receipts: projection?.receipts ?? [], receiptHistory: projection?.receiptHistory ?? [], refunds: projection?.refunds ?? [] };
  }, { ordinaryOnly: true });
}

export type CustomerAccountOperation = {
  kind: 'DISCOUNT' | 'REVERSE_DISCOUNT' | 'OPENING' | 'DEBIT' | 'CREDIT' | 'SET_BALANCE' | 'REFUND' | 'REVERSE_REFUND' | 'TRANSFER' | 'REVERSE_TRANSFER';
  transferVoucherId?: string;
  destinationId?: string; customerRequest?: string; managerApproved?: boolean;
  refundId?: string; amountRials: bigint;
  periodId: string; postingRuleId: string; counterAccountId?: string; financialAccountId?: string; bankLedgerId?: string;
  receiptId?: string; creditItemId?: string; occurredAt: Date; reason: string; reference: string; confirmed: boolean;
  expectedBalanceRials?: bigint; idempotencyKey: string; actor: CustomerTreasuryActor;
  openingReview?: CustomerOpeningReview;
};

export async function readCustomerWorkspaceContext(database: PrismaClient, id: string, scope?: { operation: string; supplierPartyId?: string }, actorId?:string) {
  const { book } = await resolveCustomerWorkspace(database, id,actorId ? { actorId } : undefined);
  const { receiptCancellation, sourceShareWrites, chequeLifecycleWrites, chequeReceiptWrites } = customerOperations(book);
  if (!book) return { sourceShareWrites, receiptCancellation, chequeReceiptWrites, chequeLifecycleWrites, periods: [], rules: [], accounts: [], financialAccounts: [], bankFinancialAccounts: [], chequeFinancialAccounts: [] };
  // Retained browsers request the original full context without operation parameters.
  const needsSuppliers = !scope || scope.operation === 'CHECK_ENDORSE';
  const [periods, rules, accounts, financialAccountCandidates, suppliers, supplierItems] = await Promise.all([
    database.accountingPostingPeriod.findMany({ where: { fiscalYear: { bookId: book.id }, status: 'OPEN' }, include: { fiscalYear: { select: { titlePersian: true } } }, orderBy: { startsAt: 'desc' } }),
    database.accountingCustomerPostingRule.findMany({ where: { legalEntityId: book.legalEntityId }, orderBy: { effectiveFrom: 'desc' } }),
    database.accountingLedgerAccount.findMany({ where: { bookId: book.id, level: 'MOIN', retiredAt: null }, select: { id: true, code: true, titlePersian: true, financialAccountRequirement: true, partyRequirement: true, statementRole: true, normalSide: true, effectiveFrom: true, effectiveTo: true,
      dimensionRules: { where: { requirement: 'REQUIRED' }, select: { id: true } } }, orderBy: { code: 'asc' } }),
    database.accountingFinancialAccount.findMany({
      where: { legalEntityId: book.legalEntityId, OR: [{ activeTo: null }, { currency: 'IRR' }] },
      select: { id: true, titlePersian: true, currency: true, kind: true, activeFrom: true, activeTo: true },
      orderBy: { titlePersian: 'asc' },
    }),
    needsSuppliers ? database.accountingParty.findMany({ where: { legalEntityId: book.legalEntityId, activeTo: null, roles: { some: { role: 'SUPPLIER', effectiveTo: null } } }, select: { id: true, displayName: true }, orderBy: { displayName: 'asc' } }) : [],
    !scope || (needsSuppliers && scope.supplierPartyId) ? database.accountingSupplierOpenItem.findMany({
      where: { invoice: { bookId: book.id }, supplierPartyId: scope?.supplierPartyId },
      select: { id: true, supplierPartyId: true, amountRials: true, invoice: { select: { supplierInvoiceNumber: true } },
        allocations: { where: { reversalOfId: null, reversal: null }, select: { amountRials: true } } },
    }) : [],
  ]);
  const financialAccounts = financialAccountCandidates.filter(row => row.activeTo === null);
  const bankFinancialAccounts = financialAccountCandidates.filter(row => row.kind === 'BANK' && row.currency === 'IRR');
  const chequeFinancialAccounts = financialAccountCandidates.filter(row => row.currency === 'IRR' && periods.some(period =>
    row.activeFrom <= period.endsAt && (!row.activeTo || row.activeTo >= period.startsAt)));
  return { sourceShareWrites, receiptCancellation, chequeReceiptWrites, chequeLifecycleWrites, periods, rules, accounts, financialAccounts, bankFinancialAccounts, chequeFinancialAccounts, suppliers, supplierOpenItems: supplierItems.map(row => ({ id: row.id, supplierPartyId: row.supplierPartyId,
    invoiceNumber: row.invoice.supplierInvoiceNumber, remainingRials: amount(row.amountRials) - row.allocations.reduce((sum, line) => sum + amount(line.amountRials), 0n) })).filter(row => row.remainingRials > 0n) };
}

/** Read-only reconciliation of a previously committed grouped allocation.
 * UNKNOWN is not proof of failure: the original transaction may still be in flight. */
export async function readCustomerAllocationCommandStatus(database: PrismaClient, id: string, input: Parameters<typeof recordCustomerWorkspaceTreasury>[2]) {
  if (input.actor.profile === 'VIEWER') return fail('ACCOUNTING_WRITE_FORBIDDEN', 'مجوز ثبت عملیات مالی ندارید.', 403);
  if (input.kind !== 'ALLOCATION' || !input.sourceAllocations || input.idempotencyKey.length < 8) {
    return fail('INVALID_OPERATION', 'اطلاعات درخواست تخصیص معتبر نیست.', 400);
  }
  const resolved = await resolveCustomerWorkspace(database, id,{ actorId:input.actor.id,write:true });
  if (!resolved.profile) return { status: 'UNKNOWN' as const };
  const prior = await database.accountingCustomerCommand.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
  if (!prior || prior.profileId !== resolved.profile.id || prior.kind !== input.kind || prior.createdBy !== input.actor.id
    || prior.commandHash !== hashAccountingEvidence({ ...input, actor: undefined })) {
    return { status: 'UNKNOWN' as const };
  }
  return { status: 'COMMITTED' as const, result: prior.result };
}

export async function recordCustomerWorkspaceTreasury(database: PrismaClient, id: string, input: {
  kind: 'RECEIPT' | 'ALLOCATION' | 'REVERSE_ALLOCATION' | 'RELEASE_INVOICE' | 'CORRECT_RECEIPT' | 'CANCEL_RECEIPT' | 'CHECK_DEPOSIT' | 'CHECK_REPLACE' | 'CHECK_SETTLE' | 'RESOLVE_RECEIPT' | 'CHECK_ENDORSE' | 'CHECK_RECIPIENT_RETURN'; amountRials: bigint; occurredAt: Date;
  periodId: string; postingRuleId: string; financialAccountId?: string; bankLedgerId?: string; receiptId?: string; creditItemId?: string;
  allocationId?: string; allocations: Array<{ openItemId: string; amountRials: bigint }>;
  parts?: Array<CustomerReceiptPart & { existingCheckId?: string }>;
  cheque?: CustomerChequeReceipt;
  disposition?: string; replacements?: Replacement[];
  replacesCancellationVoucherId?: string;
  resolvedShares?: CustomerResolvedReceiptShare[];
  supplierPartyId?: string;
  designations?: Designation[]; allocationVersion?: string;
  sourceAllocations?: Array<{ receiptId?: string; creditItemId?: string; allocations: Array<{ openItemId: string; amountRials: bigint }> }>;
  expectedAmountRials?: bigint; reversals?: CustomerReceiptAllocationReversal[];
  expectedSequence?: number; collectionLedgerId?: string; unpaidRials?: bigint; feeRials?: bigint; feeLedgerAccountId?: string;
  reason: string; reference: string; confirmed: boolean; idempotencyKey: string; actor: CustomerTreasuryActor;
}) {
  if (!['RECEIPT', 'ALLOCATION', 'REVERSE_ALLOCATION', 'RELEASE_INVOICE', 'CORRECT_RECEIPT', 'CANCEL_RECEIPT', 'CHECK_DEPOSIT', 'CHECK_REPLACE', 'CHECK_SETTLE', 'RESOLVE_RECEIPT', 'CHECK_ENDORSE', 'CHECK_RECIPIENT_RETURN'].includes(input.kind)) return fail('INVALID_OPERATION', 'نوع عملیات خزانه معتبر نیست.', 400);
  if (!input.confirmed || input.reason.trim().length < 8 || !input.reference.trim()) return fail('ACCOUNTING_EVIDENCE_REQUIRED', 'دلیل، مرجع مستندات و تأیید ثبت قطعی الزامی است.', 400);
  if (input.actor.profile === 'VIEWER') return fail('ACCOUNTING_WRITE_FORBIDDEN', 'مجوز ثبت عملیات مالی ندارید.', 403);
  if (!Number.isFinite(input.occurredAt.getTime()) || input.occurredAt > new Date() || input.idempotencyKey.length < 8) return fail('INVALID_OPERATION_DATE', 'تاریخ عملیات و کلید مستقل فرمان معتبر باشند.', 400);
  if (input.designations && (input.kind !== 'ALLOCATION' || !input.sourceAllocations))
    return fail('INVALID_OPERATION', 'پیش‌دریافت فقط در درخواست تخصیص قابل ثبت است.', 400);
  const replacementId = input.replacesCancellationVoucherId;
  if (replacementId !== undefined && (typeof replacementId !== 'string' || !replacementId.trim() || input.kind !== 'RECEIPT'
    || input.cheque || input.parts || input.sourceAllocations || input.allocations.length || input.receiptId || input.creditItemId))
    return fail('INVALID_RECEIPT_REPLACEMENT', 'مرجع لغو فقط برای یک دریافت بانکی مستقل معتبر است.', 400);
  const cheque = input.cheque;
  if (cheque && (input.kind !== 'RECEIPT' || input.parts !== undefined || input.sourceAllocations !== undefined
    || input.receiptId !== undefined || input.creditItemId !== undefined || input.bankLedgerId !== undefined || input.allocations.length)) {
    return fail('INVALID_CHECK_RECEIPT', 'در این فرمان فقط یک چک ثبت می‌شود.', 400);
  }
  const chequeLifecycle = ['CHECK_DEPOSIT', 'CHECK_REPLACE', 'CHECK_SETTLE', 'CHECK_ENDORSE', 'CHECK_RECIPIENT_RETURN'].includes(input.kind);
  const record = () => database.$transaction(async tx => {
    const resolved = await resolveCustomerWorkspace(tx, id,{ actorId:input.actor.id,write:true });
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`customer-account:${resolved.customerId}`}))`;
    const profile = await ensureCustomerWorkspaceProfile(tx, id, input.actor, input.occurredAt);
    const occurredAt = input.receiptId && (chequeLifecycle || (input.kind === 'ALLOCATION' && !input.sourceAllocations))
      ? await resolveCustomerChequeWorkspaceDateWithin(tx, { profileId: profile.id, receiptId: input.receiptId,
        occurredAt: input.occurredAt, expectedSequence: chequeLifecycle ? input.expectedSequence : undefined })
      : input.occurredAt;
    const [rule, period] = await Promise.all([
      tx.accountingCustomerPostingRule.findUnique({ where: { id: input.postingRuleId } }),
      tx.accountingPostingPeriod.findUnique({ where: { id: input.periodId }, include: { fiscalYear: true } }),
    ]);
    if (!rule || !period || rule.legalEntityId !== profile.legalEntityId || period.fiscalYear.bookId !== resolved.book?.id
      || rule.effectiveFrom > occurredAt || (rule.effectiveTo && rule.effectiveTo < occurredAt)) return fail('INVALID_ACCOUNTING_CONTEXT', 'دوره یا قاعده حسابداری مشتری معتبر نیست.');
    const context = { bookId: resolved.book!.id, fiscalYearId: period.fiscalYearId, periodId: period.id,
      idempotencyKey: input.idempotencyKey, correlationId: input.idempotencyKey, actor: input.actor };
    if (input.kind === 'CHECK_REPLACE') {
      if (!input.receiptId || !input.expectedSequence || !input.replacements?.length || !input.disposition || input.allocations.length)
        return fail('INVALID_CHECK_REPLACEMENT', 'چک، وضعیت اصل و دریافت‌های جایگزین را مشخص کنید.');
      return replaceCheckWithin(tx, { ...context, kind: input.kind, receiptId: input.receiptId, profileId: profile.id,
        replacements: input.replacements, amountRials: input.amountRials, expectedSequence: input.expectedSequence,
        disposition: input.disposition, receivableLedgerId: rule.receivableAccountId, customerAdvanceLedgerId: rule.customerAdvanceAccountId,
        occurredAt, reason: input.reason.trim(), reference: input.reference.trim() });
    }
    if (input.kind === 'CHECK_ENDORSE' || input.kind === 'CHECK_RECIPIENT_RETURN') {
      if (!input.receiptId || input.expectedSequence == null || input.amountRials !== 0n) return fail('CHECK_ENDORSEMENT_EVIDENCE_REQUIRED', 'دریافت و نسخه گردش ابزار را انتخاب کنید.');
      return recordCustomerCheckEndorsementWithin(tx, { ...context, kind: input.kind, profileId: profile.id, receiptId: input.receiptId,
        expectedSequence: input.expectedSequence, supplierPartyId: input.supplierPartyId, allocations: input.allocations,
        occurredAt, reason: input.reason.trim(), reference: input.reference.trim() });
    }
    if (input.kind === 'RESOLVE_RECEIPT') {
      if (!input.receiptId || input.expectedAmountRials == null || !input.parts || !input.resolvedShares) return fail('RECEIPT_RESOLUTION_REQUIRED', 'دریافت، مبلغ مورد انتظار، ابزارها و سهم‌های قبلی لازم است.');
      return resolveCustomerReceiptWithin(tx, { ...context, profileId: profile.id, receiptId: input.receiptId, expectedAmountRials: input.expectedAmountRials,
        parts: input.parts, shares: input.resolvedShares, customerAdvanceLedgerId: rule.customerAdvanceAccountId, receivableLedgerId: rule.receivableAccountId,
        occurredAt: input.occurredAt, reason: input.reason.trim(), reference: input.reference.trim() });
    }
    if (input.kind === 'CHECK_DEPOSIT' || input.kind === 'CHECK_SETTLE') {
      if (!input.receiptId || !input.financialAccountId || input.expectedSequence == null) return fail('CHECK_BANK_EVIDENCE_REQUIRED', 'دریافت، نسخه ابزار و حساب بانکی برای عملیات چک لازم است.');
      return recordCustomerCheckBankWithin(tx, { ...context, kind: input.kind, profileId: profile.id, receiptId: input.receiptId,
        ...(input.feeRials !== undefined ? { feeRials: input.feeRials, feeLedgerAccountId: input.feeLedgerAccountId } : {}),
        ...(input.allocationVersion !== undefined ? { allocationVersion: input.allocationVersion } : {}),
        amountRials: input.amountRials, unpaidRials: input.unpaidRials ?? 0n, expectedSequence: input.expectedSequence,
        financialAccountId: input.financialAccountId, bankLedgerId: input.bankLedgerId, collectionLedgerId: input.collectionLedgerId,
        reversals: input.reversals ?? [], receivableLedgerId: rule.receivableAccountId, customerAdvanceLedgerId: rule.customerAdvanceAccountId,
        postingRuleVersion: rule.version, occurredAt, reason: input.reason.trim(), reference: input.reference.trim() });
    }
    if (input.kind === 'CORRECT_RECEIPT' || input.kind === 'CANCEL_RECEIPT') {
      if (!input.receiptId || input.expectedAmountRials == null) return fail('RECEIPT_CORRECTION_EVIDENCE_REQUIRED', 'دریافت و مبلغ مؤثر مورد انتظار برای اصلاح لازم است.');
      return correctCustomerReceiptWithin(tx, { ...context, profileId: profile.id, receiptId: input.receiptId, kind: input.kind,
        amountRials: input.amountRials, expectedAmountRials: input.expectedAmountRials, reversals: input.reversals ?? [],
        customerAdvanceLedgerId: rule.customerAdvanceAccountId, receivableLedgerId: rule.receivableAccountId,
        occurredAt: input.occurredAt, reason: input.reason.trim(), reference: input.reference.trim() });
    }
    if (input.kind === 'RECEIPT') {
      if (cheque) return recordCustomerChequeReceiptWithin(tx, { ...context, cheque,
        profileId: profile.id, legalEntityId: profile.legalEntityId, financialAccountId: input.financialAccountId ?? '',
        customerAdvanceLedgerId: rule.customerAdvanceAccountId,
        disallowedAssetLedgerIds: [rule.receivableAccountId, rule.inventoryAccountId],
        amountRials: input.amountRials, occurredAt: input.occurredAt, reason: input.reason.trim(), reference: input.reference.trim() });
      if (input.parts) return customerCompoundCommandWithin(tx, { profileId: profile.id, kind: input.kind, idempotencyKey: input.idempotencyKey,
        actor: input.actor, payload: { ...input, actor: undefined } }, () => recordCustomerReceiptPartsWithin(tx, { ...context, profileId: profile.id, legalEntityId: profile.legalEntityId,
        customerAdvanceLedgerId: rule.customerAdvanceAccountId, receivableLedgerId: rule.receivableAccountId, parts: input.parts!,
        amountRials: input.amountRials, occurredAt: input.occurredAt, reason: input.reason.trim(), reference: input.reference.trim() }));
      const financial = input.financialAccountId ? await tx.accountingFinancialAccount.findUnique({ where: { id: input.financialAccountId } }) : null;
      if (!financial || financial.legalEntityId !== profile.legalEntityId || financial.currency !== 'IRR'
        || financial.activeFrom > input.occurredAt || (financial.activeTo && financial.activeTo < input.occurredAt) || !input.bankLedgerId) return fail('FINANCIAL_ACCOUNT_INVALID', 'حساب دریافت وجه معتبر نیست.');
      if (replacementId) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'receipt-replacement:' + replacementId}))`;
        const cancellation = await tx.accountingCustomerReceiptAdjustment.findUnique({ where: { ledgerVoucherId: replacementId },
          include: { receipt: true, ledgerVoucher: true } });
        if (!cancellation || cancellation.kind !== 'CANCEL_RECEIPT' || cancellation.ledgerVoucher.status !== 'POSTED'
          || cancellation.ledgerVoucher.bookId !== context.bookId || cancellation.occurredAt > input.occurredAt
          || cancellation.receipt.componentKind !== 'BANK' || cancellation.receipt.kind !== 'CUSTOMER_RECEIPT'
          || !cancellation.receipt.profileId || -amount(cancellation.deltaRials) !== input.amountRials)
          return fail('INVALID_RECEIPT_REPLACEMENT', 'سند لغو دریافت بانکی، تاریخ و مبلغ جایگزین را بررسی کنید.');
        await resolveCustomerWorkspace(tx, cancellation.receipt.profileId,{actorId:input.actor.id,write:true});
        const existing = await tx.accountingLedgerVoucher.findFirst({ where: { bookId: context.bookId,
          sourceType: 'CUSTOMER_ACCOUNT_RECEIPT', sourceId: { not: input.idempotencyKey },
          sourcePayload: { path: ['replacesCancellationVoucherId'], equals: replacementId } }, select: { id: true } });
        if (existing) return fail('RECEIPT_ALREADY_REPLACED', 'برای این سند لغو قبلاً دریافت جایگزین ثبت شده است.');
      }
      return recordCustomerReceiptPrisma(tx, { ...context, profileId: profile.id, amountRials: input.amountRials,
        occurredAt: input.occurredAt, financialAccountId: financial.id, bankAccountLedgerId: input.bankLedgerId,
        customerAdvanceLedgerId: rule.customerAdvanceAccountId,
        source: { type: 'CUSTOMER_ACCOUNT_RECEIPT', id: input.idempotencyKey, version: 1,
          payload: { customerId: resolved.customerId, reason: input.reason.trim(), reference: input.reference.trim(),
            ...(replacementId ? { replacesCancellationVoucherId: replacementId } : {}) } } });
    }
    if (input.kind === 'ALLOCATION') {
      if (input.sourceAllocations) {
        // The customer lock above is shared with prepare and cancel. The SQL
        // parent-command trigger records completion in this same transaction.
        const sourcePlanHash = hashAccountingEvidence({ ...input, actor: undefined });
        const intent = await tx.accountingCustomerAllocationIntent.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
        if (!intent || intent.profileId !== profile.id ||
          intent.ownerId !== input.actor.id || intent.commandHash !== sourcePlanHash) {
          return fail('ALLOCATION_INTENT_REQUIRED', 'درخواست تخصیص مطابق اطلاعات تأییدشده پیدا نشد.');
        }
        if (intent.state === 'COMMITTED' && intent.result !== null) return intent.result as { id: string; allocationIds: string[] };
        if (intent.state !== 'PENDING') return fail('ALLOCATION_INTENT_NOT_PENDING', 'این درخواست تخصیص دیگر در انتظار ثبت نیست.');
        return customerCompoundCommandWithin(tx, { profileId: profile.id, kind: input.kind, idempotencyKey: input.idempotencyKey,
          actor: input.actor, payload: { ...input, actor: undefined } }, async () => {
        const plan = input.sourceAllocations!;
        if ((!plan.length && !input.designations?.length) || input.receiptId || input.creditItemId || input.allocations.length
          || plan.some(row => Boolean(row.receiptId) === Boolean(row.creditItemId))
          || new Set(plan.map(row => row.receiptId ?? row.creditItemId)).size !== plan.length) return fail('ALLOCATION_SOURCE_REQUIRED', 'سهم منابع باید مستقل و بدون تکرار باشد.');
        if (input.designations && (period.status !== 'OPEN' || occurredAt < period.startsAt || occurredAt > period.endsAt))
          return fail('PERIOD_NOT_OPEN', 'دوره مالی برای تاریخ تخصیص باز نیست.');
        const movementIds = input.designations || input.allocationVersion ? await designateWithin(tx, {
          ...context, sourcePlanHash, profileId: profile.id, customerId: resolved.customerId, reason: input.reason,
          occurredAt, designations: input.designations ?? [], allocationVersion: input.allocationVersion,
        }) : [];
        // Every child carries the entire confirmed plan: a retry cannot append another source.
        const results: Array<Awaited<ReturnType<typeof allocateCustomerCreditPrisma>>> = [];
        for (const row of plan) {
          const command = { ...context, sourcePlanHash, parentCommandKey: input.idempotencyKey,
            idempotencyKey: `${input.idempotencyKey}:${row.receiptId ?? row.creditItemId}`,
            allocations: row.allocations, documentDate: input.occurredAt, reason: input.reason.trim(), reference: input.reference.trim(),
            receivableLedgerId: rule.receivableAccountId };
          if (row.creditItemId) {
            const credit = await tx.accountingCustomerOpenItem.findUnique({ where: { id: row.creditItemId } });
            if (credit?.profileId !== profile.id) return fail('CREDIT_NOT_FOUND', 'بستانکاری متعلق به این مشتری نیست.', 404);
            results.push(await allocateCustomerCreditPrisma(tx, { ...command, creditItemId: row.creditItemId }));
          } else {
            const receipt = await tx.accountingTreasuryTransaction.findUnique({ where: { id: row.receiptId! } });
            if (receipt?.profileId !== profile.id) return fail('RECEIPT_NOT_FOUND', 'دریافت متعلق به این مشتری نیست.', 404);
            results.push(await allocateCustomerReceiptPrisma(tx, { ...command, treasuryTransactionId: row.receiptId!, customerAdvanceLedgerId: rule.customerAdvanceAccountId }));
          }
        }
        return { id: input.idempotencyKey, allocationIds: results.map(result => result.id), ...(movementIds.length ? { movementIds } : {}) };
        });
      }
      if (Boolean(input.receiptId) === Boolean(input.creditItemId)) return fail('ALLOCATION_SOURCE_REQUIRED', 'یک دریافت یا بستانکاری مستقل انتخاب کنید.');
      if (input.creditItemId) {
        const credit = await tx.accountingCustomerOpenItem.findUnique({ where: { id: input.creditItemId } });
        if (credit?.profileId !== profile.id) return fail('CREDIT_NOT_FOUND', 'بستانکاری متعلق به این مشتری نیست.', 404);
        return allocateCustomerCreditPrisma(tx, { ...context, creditItemId: credit!.id, allocations: input.allocations, documentDate: input.occurredAt,
          reason: input.reason.trim(), reference: input.reference.trim(), receivableLedgerId: rule.receivableAccountId });
      }
      const receipt = await tx.accountingTreasuryTransaction.findUnique({ where: { id: input.receiptId || '' } });
      if (receipt?.profileId !== profile.id) return fail('RECEIPT_NOT_FOUND', 'دریافت متعلق به این مشتری نیست.', 404);
      return allocateCustomerReceiptPrisma(tx, { ...context, treasuryTransactionId: receipt!.id, allocations: input.allocations,
        documentDate: occurredAt, reason: input.reason.trim(), reference: input.reference.trim(), customerAdvanceLedgerId: rule.customerAdvanceAccountId, receivableLedgerId: rule.receivableAccountId });
    }
    const allocation = await tx.accountingSettlementAllocation.findUnique({ where: { id: input.allocationId || '' }, include: { transaction: true, creditSource: true } });
    if ((allocation?.transaction?.profileId ?? allocation?.creditSource?.profileId) !== profile.id) return fail('ALLOCATION_NOT_FOUND', 'تخصیص متعلق به این مشتری نیست.', 404);
    if (input.kind === 'RELEASE_INVOICE') {
      const line = input.allocations[0];
      if (!allocation?.transaction || input.allocations.length !== 1 || !line?.openItemId ||
          line.amountRials <= 0n || line.amountRials !== input.amountRials || input.sourceAllocations)
        return fail('INVALID_INVOICE_RELEASE', 'یک سهم معتبر از دریافت فاکتور را انتخاب کنید.', 400);
      const target = await tx.accountingCustomerOpenItem.findFirst({
        where: { id: line.openItemId, profileId: profile.id, kind: 'RECEIVABLE',
          OR: [{ invoiceId: { not: null } }, { sourceKind: 'DISPATCH_CORRECTION' }] }, select: { id: true },
      });
      if (!target) return fail('INVALID_INVOICE_RELEASE', 'فاکتور متعلق به این حساب نیست.', 409);
      const reversal = await reverseReceiptConsumptionWithin(tx, { ...context, occurredAt, profileId: profile.id,
        receiptId: allocation.transaction.id, reversals: [{ allocationId: allocation.id, lines: [line] }],
        reason: input.reason.trim(), reference: input.reference.trim(), customerAdvanceLedgerId: rule.customerAdvanceAccountId,
        receivableLedgerId: rule.receivableAccountId }, true);
      if (!reversal) return fail('INVALID_INVOICE_RELEASE', 'آزادسازی ثبت نشد.', 409);
      return { id: reversal.id };
    }
    return reverseCustomerAllocationPrisma(tx, { ...context, allocationId: allocation!.id, reason: input.reason.trim(), reference: input.reference.trim(), documentDate: input.occurredAt,
      customerAdvanceLedgerId: rule.customerAdvanceAccountId, receivableLedgerId: rule.receivableAccountId });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
  const result = cheque ? await retryChequeReceipt(record) : await record();
  if (input.kind === 'ALLOCATION' && input.sourceAllocations !== undefined
    && Array.isArray((result as { allocationIds?: unknown })?.allocationIds)) {
    // PostgreSQL checks grouped child lineage at commit. A transaction
    // adapter can return the callback value even after a deferred constraint
    // abort; never acknowledge a result without its durable parent command.
    const committed = await database.accountingCustomerCommand.findUnique({ where: { idempotencyKey: input.idempotencyKey }, select: { id: true } });
    if (!committed) throw new AccountingCustomerTreasuryError('ALLOCATION_COMMIT_UNCONFIRMED',
      'ثبت قطعی تخصیص تأیید نشد. وضعیت درخواست را بررسی کنید.', 409);
  }
  return result;
}

async function retryChequeReceipt<T>(record: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try { return await record(); }
    catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || !['P2034', 'P2002'].includes(error.code)) throw error;
      if (attempt === 3) return fail('CHECK_RECEIPT_CONFLICT', 'ثبت همزمان چک انجام شد؛ اطلاعات را دوباره بررسی کنید.');
    }
  }
}

export type SepidarNativeOpeningExecution = {
  execution: 'native-protected-host';
  executedBy: 'system:sepidar-opening';
  authorizedBy: string;
  authority: 'sabalan-accounting-ticket:SUP-20261128-A98D35';
  releaseId: string;
  deploymentId: string;
  manifestSha256: string;
};

const sepidarOpeningExecutorId = 'system:sepidar-opening';

function requireOrdinaryCounterpart(code:string|undefined) {
  if (code === '411002') fail('DISCOUNT_RESTRICTED', 'از مسیر تخفیف مشتری استفاده کنید.');
}

export async function recordCustomerAccountOperation(database: PrismaClient, id: string, input: CustomerAccountOperation,
  nativeExecution?: SepidarNativeOpeningExecution) {
  const discount = input.kind === 'DISCOUNT' || input.kind === 'REVERSE_DISCOUNT';
  if (discount && (input.actor.profile !== 'ACCOUNTING_MANAGER' || input.managerApproved !== true))
    return fail('DISCOUNT_MANAGER_REQUIRED', 'تخفیف مشتری به تأیید مدیر حسابداری نیاز دارد.', 403);
  if (['TRANSFER', 'REVERSE_TRANSFER'].includes(input.kind) && (input.actor.profile !== 'ACCOUNTING_MANAGER' || input.managerApproved !== true))
    return fail('TRANSFER_MANAGER_REQUIRED', 'انتقال اعتبار به تأیید صریح مدیر حسابداری نیاز دارد.', 403);
  if (!discount && !['TRANSFER', 'REVERSE_TRANSFER', 'OPENING', 'DEBIT', 'CREDIT', 'SET_BALANCE', 'REFUND', 'REVERSE_REFUND'].includes(input.kind)) return fail('INVALID_OPERATION', 'نوع عملیات مالی معتبر نیست.', 400);
  if (input.actor.profile === 'VIEWER') return fail('ACCOUNTING_WRITE_FORBIDDEN', 'مجوز ثبت عملیات مالی ندارید.', 403);
  if (!input.confirmed || input.reason.trim().length < 8 || !input.reference.trim() || input.idempotencyKey.length < 8) return fail('ACCOUNTING_EVIDENCE_REQUIRED', 'دلیل، مرجع مستندات و تأیید ثبت قطعی الزامی است.', 400);
  if (!Number.isFinite(input.occurredAt.getTime()) || input.occurredAt > new Date()) return fail('INVALID_OPERATION_DATE', 'تاریخ عملیات باید معتبر و تا امروز باشد.', 400);
  if (discount && (input.amountRials <= 0n || input.amountRials >= 10n ** 20n || input.reason.trim().length > 500
    || input.counterAccountId || input.receiptId || input.bankLedgerId || input.financialAccountId || input.openingReview
    || input.destinationId || input.refundId || input.transferVoucherId
    || (input.kind === 'REVERSE_DISCOUNT' ? typeof input.creditItemId !== 'string' || !input.creditItemId : input.creditItemId)))
    return fail('INVALID_CUSTOMER_DISCOUNT', 'مبلغ، دلیل و مرجع تخفیف مشتری را بررسی کنید.', 400);
  const reversing = input.kind === 'REVERSE_TRANSFER';
  if (reversing && (!input.transferVoucherId || input.amountRials <= 0n || input.destinationId || input.receiptId || input.creditItemId || input.openingReview))
    return fail('TRANSFER_REVERSAL_INVALID', 'برای برگشت فقط سند انتقال اصلی و کل مبلغ آن را انتخاب کنید.', 400);
  const transfer = input.kind === 'TRANSFER';
  if (transfer && (!input.customerRequest?.trim() || !input.destinationId?.trim() || input.openingReview))
    return fail('TRANSFER_REQUEST_REQUIRED', 'درخواست مستند مشتری و حساب مقصد الزامی است.', 400);
  const openingReview = input.kind === 'OPENING' ? input.openingReview : undefined;
  const sepidar = input.openingReview?.sepidarEvidence;
  const sourceId = /^[1-9][0-9]*$/;
  if (nativeExecution && (!sepidar || nativeExecution.execution !== 'native-protected-host'
    || nativeExecution.executedBy !== sepidarOpeningExecutorId
    || nativeExecution.authority !== 'sabalan-accounting-ticket:SUP-20261128-A98D35'
    || nativeExecution.authorizedBy !== input.actor.id || nativeExecution.releaseId !== process.env.DEPLOYMENT_RELEASE_ID
    || !/^[a-f0-9]{64}$/.test(nativeExecution.manifestSha256))) {
    return fail('SEPIDAR_OPENING_EVIDENCE_INVALID', 'مدرک منشأ انتقال افتتاحیه سپیدار معتبر نیست.', 400);
  }
  const executor = nativeExecution ? { ...input.actor, id: sepidarOpeningExecutorId } : input.actor;
  if (sepidar && (input.kind !== 'OPENING' || typeof sepidar.sourcePackageHash !== 'string' || !/^[0-9a-f]{64}$/.test(sepidar.sourcePackageHash)
    || typeof sepidar.sourceCustomerId !== 'string' || !sourceId.test(sepidar.sourceCustomerId)
    || typeof sepidar.sourceVoucherItemId !== 'string' || !sourceId.test(sepidar.sourceVoucherItemId)
    || input.idempotencyKey !== input.idempotencyKey.trim() || Boolean(input.financialAccountId || input.bankLedgerId || input.receiptId || input.creditItemId))) {
    return fail('SEPIDAR_OPENING_EVIDENCE_INVALID', 'مدرک منشأ انتقال افتتاحیه سپیدار معتبر نیست.', 400);
  }
  const record = () => database.$transaction(async tx => {
    const resolved = await resolveCustomerWorkspace(tx, id,{ actorId:input.actor.id,write:true });
    if (discount && (resolved.sourceKind !== 'CUSTOMER' || !resolved.customer?.isActive || resolved.customer.cardDeletedAt))
      return fail('DISCOUNT_CUSTOMER_REQUIRED', 'برای تخفیف یک مشتری فعال انتخاب کنید.');
    const incoming = reversing ? await tx.accountingCustomerOpenItem.findFirst({ where: {
      ledgerVoucherId: input.transferVoucherId, sourceKind: 'TRANSFER_IN', kind: 'CREDIT',
    } }) : null;
    if (reversing && !incoming) return fail('TRANSFER_REVERSAL_INVALID', 'انتقال اصلی یافت نشد.');
    const destinationId = incoming?.profileId ?? input.destinationId;
    const destination = transfer || reversing ? await resolveCustomerWorkspace(tx, destinationId!) : null;
    if (destination && (destination.customerId === resolved.customerId || destination.book?.id !== resolved.book?.id
      || [destination, resolved].some(row => !row.customer?.isActive || row.customer.cardDeletedAt)))
      return fail('TRANSFER_CUSTOMER_INVALID', 'دو مشتری فعال و متفاوت در یک دفتر انتخاب کنید.');
    for (const customerId of (destination ? [resolved.customerId, destination.customerId].sort() : [resolved.customerId]))
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`customer-account:${customerId}`}))`;
    const payload = customerAccountOperationEvidence(resolved.customerId, input);
    const hash = hashAccountingEvidence(payload);
    if (openingReview) {
      const prior = await tx.accountingCustomerOpeningReview.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (prior) {
        if (prior.profileId !== resolved.profile?.id || prior.commandHash !== hash || prior.createdBy !== input.actor.id) {
          return fail('IDEMPOTENCY_KEY_REUSED', 'این درخواست قبلاً با اطلاعات دیگری ثبت شده است.');
        }
        const evidence = prior.evidence as { voucherIds: string[] };
        return { profileId: prior.profileId, voucherId: evidence.voucherIds[0] ?? null, openingReviewId: prior.id };
      }
    }
    const profile = await ensureCustomerWorkspaceProfile(tx, id, executor, input.occurredAt);
    const [period, rule] = await Promise.all([
      tx.accountingPostingPeriod.findUnique({ where: { id: input.periodId }, include: { fiscalYear: true } }),
      tx.accountingCustomerPostingRule.findUnique({ where: { id: input.postingRuleId } }),
    ]);
    if (!period || !rule || period.fiscalYear.bookId !== resolved.book?.id || rule.legalEntityId !== profile.legalEntityId
      || rule.effectiveFrom > input.occurredAt || (rule.effectiveTo && rule.effectiveTo < input.occurredAt)) return fail('INVALID_ACCOUNTING_CONTEXT', 'دوره یا قاعده حسابداری این مشتری معتبر نیست.');
    if (openingReview) {
      if (await tx.accountingCustomerOpeningReview.findUnique({ where: { profileId: profile.id } })
        || await tx.accountingCustomerOpenItem.findFirst({ where: { profileId: profile.id, sourceKind: 'OPENING' } })) return fail('OPENING_ALREADY_RECORDED', 'مانده افتتاحیه قبلاً ثبت شده؛ از اصلاح مستند استفاده کنید.');
      if (period.status !== 'OPEN' || input.occurredAt < period.startsAt || input.occurredAt > period.endsAt) return fail('PERIOD_NOT_OPEN', 'دوره مالی برای تاریخ مبنا باز نیست.');
      await requireAllocationReservationWithin(tx, profile.id);
      const snapshot = await customerOpeningSnapshot(tx, { customerId: resolved.customerId, profileId: profile.id, bookId: resolved.book!.id,
        basisAt: input.occurredAt, approvedSepidarSnapshotHash: nativeExecution ? openingReview.expectedSnapshotHash : undefined });
      const transfers = reconcileCustomerOpening(snapshot, input.amountRials, openingReview);
      if (!input.counterAccountId || [rule.receivableAccountId, rule.customerAdvanceAccountId].includes(input.counterAccountId)) return fail('COUNTER_ACCOUNT_REQUIRED', 'حساب مقابل افتتاحیه معتبر و متفاوت انتخاب کنید.');
      const counterpart = await tx.accountingLedgerAccount.findUnique({ where: { id: input.counterAccountId }, include: { dimensionRules: true } });
      if (!counterpart || counterpart.bookId !== resolved.book!.id || counterpart.retiredAt) return fail('COUNTER_ACCOUNT_REQUIRED', 'حساب مقابل افتتاحیه متعلق به دفتر و فعال باشد.');
      requireOrdinaryCounterpart(counterpart.code);
      if (counterpart.statementRole === 'ASSET' && counterpart.partyRequirement === 'REQUIRED') return fail('INSTRUMENT_SOURCE_REQUIRED', 'افتتاحیه ابزار دریافتنی باید با منشأ ابزار تطبیق شود؛ اعتبار مستقل جای دریافت چک نیست.');
      const sepidarAdmission = sepidar ? {
        ...sepidar, bookId: resolved.book!.id, profileId: profile.id, actorId: input.actor.id, occurredAt: input.occurredAt,
        counterAccountId: counterpart.id, commandHash: hash, idempotencyKey: input.idempotencyKey,
      } : undefined;
      if (sepidarAdmission) {
        if (!isSepidarOpeningClearingAccount(counterpart, rule, resolved.book!.id, input.occurredAt)) {
          return fail('SEPIDAR_CLEARING_ACCOUNT_INVALID', 'حساب واسط افتتاحیه سپیدار باید معین ترازنامه‌ای مستقل، فعال و بدون تفصیلی اجباری باشد.');
        }
        await requireSepidarCustomerOpeningWithin(tx, sepidarAdmission);
        // The customer lock above does not serialize conflicting claims across two different destination profiles.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sepidar-opening-source:${profile.legalEntityId}:${sepidarAdmission.sourceVoucherItemId}`}))`;
        if (await tx.accountingCustomerOpeningReview.findFirst({ where: { profile: { legalEntityId: profile.legalEntityId },
          evidence: { path: ['review', 'sepidarEvidence', 'sourceVoucherItemId'], equals: sepidarAdmission.sourceVoucherItemId },
        }, select: { id: true } })) {
          return fail('SEPIDAR_OPENING_SOURCE_ALREADY_RECORDED', 'مدرک افتتاحیه سپیدار قبلاً منتقل شده است.');
        }
      }
      const app = createAccountingLedgerApplication(createAccountingLedgerPrismaRepository(tx, true), { now: () => new Date(), nextReference: () => `ACC-${randomUUID()}` });
      const voucherIds: string[] = [];
      const itemLinks: Array<{ lineKey: string; itemId: string }> = [];
      for (const transfer of transfers.filter(line => line.transferRials > 0n)) {
        const debit = transfer.kind === 'RECEIVABLE';
        const executionPayload = { ...payload, transfer, ...(nativeExecution ? { execution: nativeExecution } : {}) };
        const lineEvidence = { type: 'CUSTOMER_ACCOUNT_OPERATION', id: `${input.idempotencyKey}:${transfer.key}`, version: 1,
          payload: executionPayload, hash: hashAccountingEvidence(executionPayload) };
        const line = (accountId: string, isDebit: boolean, partyId?: string) => ({ accountId, partyId,
          debitRials: isDebit ? transfer.transferRials : 0n, creditRials: isDebit ? 0n : transfer.transferRials,
          dimensions: [], description: transfer.reference, originalAmount: transfer.transferRials.toString(), originalCurrency: 'IRR',
          rawAmountBeforeRounding: transfer.transferRials.toString(), roundingRuleVersion: IRR_ROUNDING_RULE_V1, evidence: lineEvidence });
        const draft = await app.createManualDraft({ bookId: resolved.book!.id, fiscalYearId: period.fiscalYearId, periodId: period.id,
          idempotencyKey: `${input.idempotencyKey}:${transfer.key}`, correlationId: input.idempotencyKey, description: input.reason.trim(),
          documentDate: input.occurredAt, occurredAt: input.occurredAt, source: lineEvidence, actor: executor,
          lines: [line(rule.receivableAccountId, debit, profile.accountingPartyId), line(counterpart.id, !debit, counterpart.partyRequirement === 'REQUIRED' ? profile.accountingPartyId : undefined)] });
        const posted = await app.postVoucher({ voucherId: draft.id, actor: executor, reason: input.reason.trim() });
        voucherIds.push(posted.id);
        const item = await tx.accountingCustomerOpenItem.create({ data: { profileId: profile.id, contractId: transfer.contractId, sourceKind: 'OPENING',
          description: transfer.reference, kind: transfer.kind, originalRials: transfer.transferRials.toString(), ledgerVoucherId: posted.id,
          dueAt: input.occurredAt, postedAt: posted.postedAt! } });
        itemLinks.push({ lineKey: transfer.key, itemId: item.id });
      }
      const credits = transfers.filter(line => line.kind === 'CREDIT').map(line => {
        const linked = itemLinks.find(row => row.lineKey === line.key);
        const sources = line.existingSourceIds.map(id => snapshot.sources.find(source => source.id === id)!);
        return { line, sources: [...sources, ...(linked ? [{ id: 'item:' + linked.itemId, amountRials: line.transferRials }] : [])] };
      });
      const pendingUsage = credits.filter(({ line }) => !line.usageConfirmed).map(({ line, sources }) => ({
        lineKey: line.key, sourceIds: sources.map(source => source.id),
      }));
      const shares = credits.flatMap(({ line, sources }) => line.designate ? sources.map(source => ({
        contractId: line.contractId!, amountRials: source.amountRials,
        ...(source.id.startsWith('receipt:') ? { receiptId: source.id.slice(8) } : { creditItemId: source.id.slice(5) }),
      })) : []);
      const movementIds = shares.length ? await designateOpeningWithin(tx, { actor: input.actor, profileId: profile.id,
        customerId: resolved.customerId, bookId: resolved.book!.id, occurredAt: input.occurredAt, correlationId: input.idempotencyKey,
        reason: input.reason }, hash, shares) : [];
      const review = await tx.accountingCustomerOpeningReview.create({ data: { profileId: profile.id, basisAt: input.occurredAt,
        totalRials: input.amountRials.toString(), transferRials: transfers.reduce((sum, line) => sum + (line.kind === 'CREDIT' ? -line.transferRials : line.transferRials), 0n).toString(),
        snapshotHash: snapshot.snapshotHash, evidence: JSON.parse(JSON.stringify({ review: openingReview, voucherIds, itemLinks,
          reason: payload.reason, reference: payload.reference,
          ...(pendingUsage.length ? { pendingUsage } : {}), ...(movementIds.length ? { movementIds } : {}),
          ...(sepidarAdmission ? { sepidarAdmission } : { counterAccountId: counterpart.id, sources: snapshot.sources,
            chequeHistory: snapshot.chequeHistory }),
          ...(nativeExecution ? { sepidarExecution: nativeExecution } : {}),
          ...(snapshot.excludedPostApprovalContract ? { excludedPostApprovalContract: snapshot.excludedPostApprovalContract } : {}),
        }, (_key, value) => typeof value === 'bigint' ? value.toString() : value)),
        // The opening review's admission trigger binds its reviewer to the approved accountant.
        idempotencyKey: input.idempotencyKey, commandHash: hash, createdBy: input.actor.id } });
      await createAccountingLedgerPrismaRepository(tx, true).appendAudit({ action: 'CUSTOMER_OPENING_REVIEWED', result: 'SUCCEEDED', actorId: executor.id,
        effectiveProfile: executor.profile, entityType: 'CUSTOMER_OPENING', entityId: review.id, correlationId: input.idempotencyKey,
        reason: input.reason.trim(), payloadHash: hash, sessionContext: nativeExecution });
      return { profileId: profile.id, voucherId: voucherIds[0] ?? null, openingReviewId: review.id };
    }
    const prior = await tx.accountingLedgerVoucher.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (prior) {
      if (prior.sourceType !== 'CUSTOMER_ACCOUNT_OPERATION' || prior.sourceHash !== hash || prior.status !== 'POSTED') return fail('IDEMPOTENCY_KEY_REUSED', 'این درخواست قبلاً با اطلاعات دیگری ثبت شده است.');
      return { profileId: profile.id, voucherId: prior.id };
    }
    const recipient = destination ? await ensureCustomerWorkspaceProfile(tx, destinationId!, executor, input.occurredAt) : null;
    if (recipient) {
      if (recipient.accountingPartyId === profile.accountingPartyId || recipient.legalEntityId !== profile.legalEntityId)
        return fail('TRANSFER_CUSTOMER_INVALID', 'هویت حساب مقصد معتبر نیست.');
      for (const profileId of [profile.id, recipient.id].sort()) await requireAllocationReservationWithin(tx, profileId);
    }
    if (reversing) {
      if (!incoming || !recipient || !destination) return fail('TRANSFER_REVERSAL_INVALID', 'انتقال اصلی یافت نشد.');
      return reverseTransferWithin(tx, input, { profile, recipient, incoming, bookId: resolved.book!.id,
        fiscalYearId: period.fiscalYearId, payload, hash, from: resolved.displayName, to: destination.displayName });
    }
    const projection = await projectCustomerAccountPrisma(tx, { profileId: profile.id, asOf: new Date(), backingDate: input.occurredAt });
    if (input.kind === 'REVERSE_REFUND') {
      const refund = projection.refunds.find(row => row.id === input.refundId);
      if (!refund || refund.reversalVoucherId || refund.legacyRefundId || refund.amountRials !== input.amountRials)
        return fail('REFUND_CHANGED', 'استرداد فعال و مبلغ آن را دوباره بررسی کنید.');
      return reverseCustomerRefund(tx, input, { profileId: profile.id, partyId: profile.accountingPartyId,
        bookId: resolved.book!.id, fiscalYearId: period.fiscalYearId, refundId: refund.id, payload, hash });
    }
    const balance = projection.receivableRials - projection.unallocatedCreditRials;
    if (input.kind === 'SET_BALANCE' && input.expectedBalanceRials !== balance) return fail('CUSTOMER_BALANCE_CHANGED', 'مانده مشتری تغییر کرده است؛ پرونده را به‌روز کنید و دوباره بررسی کنید.');
    if (input.kind === 'OPENING') {
      if (await tx.accountingCustomerOpeningReview.findUnique({ where: { profileId: profile.id } })
        || await tx.accountingCustomerOpenItem.findFirst({ where: { profileId: profile.id, sourceKind: 'OPENING' } })) return fail('OPENING_ALREADY_RECORDED', 'مانده افتتاحیه قبلاً ثبت شده؛ از تنظیم مانده استفاده کنید.');
      return fail('OPENING_REVIEW_REQUIRED', 'افتتاحیه جدید به بررسی هویت، مانده کل و ریز مستند نیاز دارد.');
    }
    const delta = input.kind === 'SET_BALANCE' ? input.amountRials - balance : input.kind === 'CREDIT' || input.kind === 'DISCOUNT' ? -input.amountRials : input.amountRials;
    if (delta === 0n || ((transfer || input.kind === 'DEBIT' || input.kind === 'CREDIT' || input.kind === 'REFUND') && input.amountRials <= 0n)) return fail('INVALID_AMOUNT', 'مبلغ عملیات باید غیرصفر و دریافت یا استرداد باید مثبت باشد.', 400);
    const value = delta < 0n ? -delta : delta;
    let customerAccount = rule.receivableAccountId;
    let counterAccount = input.counterAccountId;
    if (discount) {
      await requireAllocationReservationWithin(tx, profile.id);
      const account = await tx.accountingLedgerAccount.findFirst({ where: {
        bookId: resolved.book!.id, code: '411002', level: 'MOIN', statementRole: 'REVENUE',
        normalSide: 'DEBIT', contraAccountId: rule.revenueAccountId, retiredAt: null,
      } });
      if (!account || period.isAdjustment) return fail('DISCOUNT_SETUP_REQUIRED', 'معین تخفیفات تسویه فروش یا دوره عادی را بررسی کنید.');
      counterAccount = account.id;
      if (input.kind === 'REVERSE_DISCOUNT') {
        const original = projection.openItems.find(item => item.id === input.creditItemId && item.sourceKind === 'DISCOUNT');
        if (!original || original.kind !== 'CREDIT' || original.originalRials !== value || original.freeRials !== value)
          return fail('DISCOUNT_CHANGED', 'برای برگشت کامل تخفیف ابتدا تخصیص‌های آن را برگشت دهید.');
        await requireCustomerConsumptionDate(tx, { creditItemId: original.id }, input.occurredAt);
        await requireSettlementSource(tx, original.ledgerVoucherId, resolved.book!.id, input.occurredAt);
        const voucher = await tx.accountingLedgerVoucher.findUniqueOrThrow({ where: { id: original.ledgerVoucherId! }, include: { lines: true } });
        if (voucher.sourceType !== 'CUSTOMER_ACCOUNT_OPERATION' || voucher.lines.length !== 2 ||
          !voucher.lines.some(line => line.accountId === account.id && amount(line.debitRials) === value) ||
          !voucher.lines.some(line => line.accountId === customerAccount && line.partyId === profile.accountingPartyId && amount(line.creditRials) === value))
          return fail('DISCOUNT_CHANGED', 'حساب‌های سند اصلی تخفیف را بررسی کنید.');
      }
    }
    if (transfer || input.kind === 'REFUND') {
      if (!transfer) await requireAllocationReservationWithin(tx, profile.id);
      if (transfer && (Boolean(input.receiptId) === Boolean(input.creditItemId)))
        return fail('TRANSFER_SOURCE_REQUIRED', 'یک منبع اعتبار آزاد انتخاب کنید.', 400);
      if (Boolean(input.receiptId) === Boolean(input.creditItemId)) return fail('REFUND_SOURCE_REQUIRED', 'یک دریافت تخصیص‌نیافته یا بستانکاری را برای استرداد انتخاب کنید.', 400);
      await requireCustomerConsumptionDate(tx, { receiptId: input.receiptId, creditItemId: input.creditItemId }, input.occurredAt);
      if (input.receiptId) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${input.receiptId}))`;
        const receipt = projection.receipts.find(row => row.id === input.receiptId);
        if (receipt) {
          const sourceReceipt = await tx.accountingTreasuryTransaction.findUniqueOrThrow({ where: { id: receipt.id } });
          await requireCustomerReceiptSourceDate(tx, sourceReceipt, input.occurredAt);
          await requireSettlementSource(tx, receipt.postedVoucherId, resolved.book!.id, input.occurredAt);
          if (receipt.adjustments.some(row => row.occurredAt > input.occurredAt)) return fail('REFUND_DATE_INVALID', 'استرداد نباید پیش از اصلاح منبع ثبت شود.');
        }
        if (receipt?.componentKind === 'CHECK' || receipt?.source.type === 'CHECK_INSTRUMENT') {
          const check = await tx.accountingCheckInstrument.findUnique({ where: { id: receipt.checkInstrumentId ?? receipt.source.id }, include: { events: { orderBy: { sequence: 'asc' } } } });
          const cleared = check ? collectedCustomerCheckRials(check, input.occurredAt) : 0n;
          if (!check || cleared - receipt.allocatedRials - receipt.refundedRials < value) return fail('CHECK_NOT_REFUNDABLE', 'استرداد نقدی از این منبع فقط تا بخش وصول‌شده و مصرف‌نشده چک مجاز است.');
        }
        if (transfer && (!receipt || receipt.refundableRials < value))
          return fail('TRANSFER_INSUFFICIENT', 'مبلغ از اعتبار آزاد و قابل انتقال بیشتر است.');
        if (!receipt || receipt.freeRials < value) return fail('REFUND_EXCEEDS_CREDIT', 'مبلغ استرداد از وجه قابل استرداد بیشتر است.');
        customerAccount = rule.customerAdvanceAccountId;
      } else {
        const credit = projection.openItems.find(row => row.id === input.creditItemId && row.kind === 'CREDIT');
        if (credit?.sourceKind === 'DISCOUNT') return fail('DISCOUNT_RESTRICTED', 'تخفیف مشتری فقط برای فاکتور فروش خودش قابل استفاده است.');
        if (transfer && (!credit || credit.freeRials < value || !['CREDIT', 'SET_BALANCE', 'OPENING', 'TRANSFER_IN', 'PROJECT_RETURN'].includes(credit.sourceKind)))
          return fail('TRANSFER_INSUFFICIENT', 'اعتبار آزاد و بدون محدودیت برای انتقال کافی نیست.');
        if (!credit || credit.freeRials < value) return fail('REFUND_EXCEEDS_CREDIT', 'مبلغ استرداد از بستانکاری قابل استرداد بیشتر است.');
        if (credit.refundableRials < value) return fail('RETURN_CASH_UNPROVEN', 'استرداد اعتبار برگشت فقط تا مبلغ وصول یا جایگزینی نقدی مستند مجاز است.');
        await requireSettlementSource(tx, credit.ledgerVoucherId, resolved.book!.id, input.occurredAt);
      }
    }
    if (input.kind === 'REFUND') {
      const financial = input.financialAccountId ? await tx.accountingFinancialAccount.findUnique({ where: { id: input.financialAccountId } }) : null;
      if (!financial || financial.currency !== 'IRR' || financial.legalEntityId !== profile.legalEntityId || financial.activeFrom > input.occurredAt || (financial.activeTo && financial.activeTo < input.occurredAt)) return fail('FINANCIAL_ACCOUNT_INVALID', 'حساب پرداخت وجه معتبر نیست.');
      counterAccount = input.bankLedgerId;
    }
    if (recipient) counterAccount = rule.receivableAccountId;
    if (!counterAccount || (!recipient && counterAccount === customerAccount)) return fail('COUNTER_ACCOUNT_REQUIRED', 'حساب مقابل معتبر و متفاوت انتخاب کنید.', 400);
    if (!recipient && input.kind !== 'REFUND' && [rule.receivableAccountId, rule.customerAdvanceAccountId].includes(counterAccount)) return fail('CUSTOMER_COUNTER_ACCOUNT_FORBIDDEN', 'حساب مقابل نباید حساب دریافتنی یا پیش‌دریافت همین مشتری باشد.', 400);
    const counterpart = await tx.accountingLedgerAccount.findUnique({ where: { id: counterAccount } });
    if (!discount) requireOrdinaryCounterpart(counterpart?.code);
    if (!recipient && input.kind !== 'REFUND' && counterpart?.statementRole === 'ASSET' && counterpart.partyRequirement === 'REQUIRED') return fail('INSTRUMENT_SOURCE_REQUIRED', 'برای ابزار چکی از دریافت دارای منشأ ابزار استفاده کنید؛ بستانکاری مستقل مسیر جایگزین نیست.');
    const evidence = { type: 'CUSTOMER_ACCOUNT_OPERATION', id: input.idempotencyKey, version: 1, payload, hash };
    const line = (accountId: string, debit: bigint, credit: bigint, partyId?: string, financialAccountId?: string) => ({
      accountId, partyId, financialAccountId, debitRials: debit, creditRials: credit, dimensions: [], description: input.reason.trim(),
      originalAmount: value.toString(), originalCurrency: 'IRR', rawAmountBeforeRounding: value.toString(), roundingRuleVersion: IRR_ROUNDING_RULE_V1, evidence,
    });
    const debit = input.kind === 'REFUND' || delta > 0n;
    const app = createAccountingLedgerApplication(createAccountingLedgerPrismaRepository(tx, true), { now: () => new Date(), nextReference: () => `ACC-${randomUUID()}` });
    const draft = await app.createManualDraft({ bookId: resolved.book!.id, fiscalYearId: period.fiscalYearId, periodId: period.id,
      idempotencyKey: input.idempotencyKey, correlationId: input.idempotencyKey, description: input.reason.trim(),
      documentDate: input.occurredAt, occurredAt: input.occurredAt, source: evidence, actor: input.actor,
      lines: [line(customerAccount, debit ? value : 0n, debit ? 0n : value, profile.accountingPartyId),
        line(counterAccount, debit ? 0n : value, debit ? value : 0n, recipient?.accountingPartyId ?? (counterpart?.partyRequirement === 'REQUIRED' ? profile.accountingPartyId : undefined),
          input.kind === 'REFUND' ? input.financialAccountId : undefined)] });
    const posted = await app.postVoucher({ voucherId: draft.id, actor: input.actor, reason: input.reason.trim() });
    if (recipient && destination) {
      // The debit is closed by the exact original share in this transaction.
      // Both histories use one voucher. No receipt or cash movement is created.
      const shared = { ledgerVoucherId: posted.id, originalRials: value.toString(), dueAt: input.occurredAt, postedAt: posted.postedAt! };
      const outgoing = await tx.accountingCustomerOpenItem.create({ data: { ...shared,
        profileId: profile.id, kind: 'RECEIVABLE', sourceKind: 'TRANSFER_OUT', description: `به ${destination.displayName} · ${input.reference}` } });
      await tx.accountingCustomerOpenItem.create({ data: { ...shared,
        profileId: recipient.id, kind: 'CREDIT', sourceKind: 'TRANSFER_IN', description: `از ${resolved.displayName} · ${input.reference}` } });
      await allocateOffsetWithin(tx, input, posted, hash, profile.id, outgoing.id, input.idempotencyKey,
        input.receiptId, input.creditItemId);
      // Surface a deferred lineage rejection before returning success to the caller.
      await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
    } else if (input.kind === 'REFUND') {
      const refund = await tx.accountingTreasuryTransaction.create({ data: { profileId: profile.id, financialAccountId: input.financialAccountId!,
        kind: 'CUSTOMER_REFUND', direction: 'OUTBOUND', amountRials: value.toString(), refundOfId: input.receiptId,
        idempotencyKey: input.idempotencyKey, sourceType: evidence.type, sourceId: evidence.id, sourceVersion: 1, sourceHash: hash,
        occurredAt: input.occurredAt, postedVoucherId: posted.id, createdBy: input.actor.id } });
      if (input.creditItemId) await tx.accountingSettlementAllocation.create({ data: { treasuryTransactionId: refund.id,
        idempotencyKey: `${input.idempotencyKey}:credit`, ledgerVoucherId: posted.id, reason: input.reason.trim(), createdBy: input.actor.id,
        lines: { create: { openItemId: input.creditItemId, amountRials: value.toString() } } } });
    } else {
      const item = await tx.accountingCustomerOpenItem.create({ data: { profileId: profile.id, sourceKind: input.kind, description: input.reason.trim(),
        ledgerVoucherId: posted.id, kind: delta > 0n ? 'RECEIVABLE' : 'CREDIT', originalRials: value.toString(), dueAt: input.occurredAt, postedAt: posted.postedAt! } });
      if (input.kind === 'REVERSE_DISCOUNT') {
        await allocateOffsetWithin(tx, input, posted, hash, profile.id, item.id, input.idempotencyKey, undefined, input.creditItemId);
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
      }
    }
    return { profileId: profile.id, voucherId: posted.id };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
  if (!openingReview && !transfer && !reversing && !discount) return record();
  for (let attempt = 0; ; attempt += 1) {
    try { return await record(); }
    catch (error) {
      if (attempt >= 2 || !(error instanceof Prisma.PrismaClientKnownRequestError)
        || (!['P2034', 'P2002'].includes(error.code) && error.meta?.code !== '40001')) throw error;
    }
  }
}

/** Canonical review evidence shared by manifest preparation and posting. */
export function customerAccountOperationEvidence(customerId: string, input: CustomerAccountOperation) {
  return { customerId, kind: input.kind,
    ...(input.kind === 'DISCOUNT' || input.kind === 'REVERSE_DISCOUNT' ? { approvedBy: input.actor.id, managerApproved: input.managerApproved } : {}),
    ...(input.kind === 'TRANSFER' ? { destinationId: input.destinationId, customerRequest: input.customerRequest!.trim(),
      approvedBy: input.actor.id, managerApproved: input.managerApproved } : {}),
    ...(input.kind === 'REVERSE_TRANSFER' ? { transferVoucherId: input.transferVoucherId,
      approvedBy: input.actor.id, managerApproved: input.managerApproved } : {}),
    ...(input.kind === 'REVERSE_REFUND' ? { refundId: input.refundId } : {}), amountRials: input.amountRials, periodId: input.periodId,
    postingRuleId: input.postingRuleId, counterAccountId: input.counterAccountId ?? null, financialAccountId: input.financialAccountId ?? null,
    bankLedgerId: input.bankLedgerId ?? null, receiptId: input.receiptId ?? null, creditItemId: input.creditItemId ?? null,
    occurredAt: input.occurredAt, reason: input.reason.trim(), reference: input.reference.trim(), expectedBalanceRials: input.expectedBalanceRials ?? null,
    ...(input.openingReview ? { openingReview: input.openingReview } : {}),
    ...(input.openingReview?.sepidarEvidence ? { actorId: input.actor.id, idempotencyKey: input.idempotencyKey } : {}) };
}

async function allocateOffsetWithin(tx: Prisma.TransactionClient, input: CustomerAccountOperation,
  posted: { id: string; postedAt?: Date | null }, hash: string, profileId: string, openItemId: string,
  parentCommandKey: string, receiptId?: string, creditItemId?: string) {
  const value = input.amountRials;
  const line = { openItemId, amountRials: value.toString() };
  const source = receiptId ? { receiptId } : { creditItemId: creditItemId! };
  const command = { kind: 'ALLOCATION', confirmed: true,
    ...(input.kind === 'REVERSE_DISCOUNT' ? { discountVoucherId: posted.id, discountEvidenceHash: hash }
      : { transferVoucherId: posted.id, transferEvidenceHash: hash }),
    sourceAllocations: [{ ...source, allocations: [line] }] };
  const sourcePlanHash = hashAccountingEvidence(command);
  await tx.accountingCustomerAllocationIntent.create({ data: {
    profileId, accountId: profileId, ownerId: input.actor.id, idempotencyKey: parentCommandKey,
    commandHash: sourcePlanHash, command,
  } });
  await customerCompoundCommandWithin(tx, { profileId, kind: 'ALLOCATION', idempotencyKey: parentCommandKey,
    actor: input.actor, payload: command }, async () => {
    const allocation = await tx.accountingSettlementAllocation.create({ data: {
      treasuryTransactionId: receiptId, creditItemId, createdAt: posted.postedAt!,
      parentCommandKey, sourcePlanHash, idempotencyKey: `${parentCommandKey}:${receiptId ?? creditItemId}`,
      // Only the allocation reversal owns the unique voucher link. Mirror offsets use their parent evidence.
      ledgerVoucherId: input.kind === 'TRANSFER' ? posted.id : null, reason: input.reason.trim(), createdBy: input.actor.id,
      lines: { create: { ...line, createdAt: posted.postedAt! } } } });
    return { id: parentCommandKey, allocationIds: [allocation.id] };
  });
}

async function reverseTransferWithin(tx: Prisma.TransactionClient, input: CustomerAccountOperation, context: {
  profile: { id: string; accountingPartyId: string }; recipient: { id: string; accountingPartyId: string };
  incoming: { id: string }; bookId: string; fiscalYearId: string; from: string; to: string;
  payload: ReturnType<typeof customerAccountOperationEvidence>; hash: string;
}) {
  const { profile, recipient, incoming, bookId, fiscalYearId, payload, hash } = context;
  const original = await tx.accountingLedgerVoucher.findUnique({ where: { id: input.transferVoucherId! }, include: { lines: true } });
  const outgoing = await tx.accountingCustomerOpenItem.findFirst({ where: { ledgerVoucherId: input.transferVoucherId,
    profileId: profile.id, sourceKind: 'TRANSFER_OUT', kind: 'RECEIVABLE' },
    include: { allocationLines: { include: { allocation: { include: { transaction: true, creditSource: true, lines: true } } } } } });
  const share = outgoing?.allocationLines.find(line => line.allocation.ledgerVoucherId === original?.id && !line.allocation.reversesId);
  const allocation = share?.allocation;
  const value = input.amountRials;
  const evidence = original?.sourcePayload as { kind?: string; receiptId?: string; creditItemId?: string } | null;
  if (!original || original.status !== 'POSTED' || original.bookId !== bookId || original.documentDate > input.occurredAt
    || original.sourceType !== 'CUSTOMER_ACCOUNT_OPERATION' || evidence?.kind !== 'TRANSFER' || original.lines.length !== 2
    || !original.lines.some(line => line.partyId === profile.accountingPartyId && amount(line.debitRials) === value)
    || !original.lines.some(line => line.partyId === recipient.accountingPartyId && amount(line.creditRials) === value)
    || !outgoing || amount(outgoing.originalRials) !== value || !share || amount(share.amountRials) !== value
    || !allocation || allocation.reversedById || allocation.lines.length !== 1 || allocation.parentCommandKey !== original.idempotencyKey
    || (allocation.transaction?.profileId ?? allocation.creditSource?.profileId) !== profile.id
    || (evidence.receiptId ?? null) !== allocation.treasuryTransactionId || (evidence.creditItemId ?? null) !== allocation.creditItemId)
    return fail('TRANSFER_REVERSAL_INVALID', 'سند انتقال فعال و مبلغ کامل آن را بررسی کنید.');
  await requireCustomerConsumptionDate(tx, { creditItemId: incoming.id }, input.occurredAt);
  await requireCustomerConsumptionDate(tx, allocation.treasuryTransactionId ? { receiptId: allocation.treasuryTransactionId }
    : { creditItemId: allocation.creditItemId! }, input.occurredAt);
  const [{ at }] = await tx.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AS at`;
  const destination = await projectCustomerAccountPrisma(tx, { profileId: recipient.id, asOf: new Date(Math.max(Date.now(), at.getTime())) });
  const credit = destination.activityItems.find(row => row.id === incoming.id);
  if (!credit || credit.originalRials !== value || credit.remainingRials !== value || credit.freeRials !== value || credit.reservedRials !== 0n)
    return fail('TRANSFER_DESTINATION_USED', 'بخشی از اعتبار انتقالی مصرف یا رزرو شده است. ابتدا مصرف یا رزرو مقصد را تعیین تکلیف کنید.');

  const source = { type: 'CUSTOMER_ACCOUNT_OPERATION', id: input.idempotencyKey, version: 1, payload, hash };
  const app = createAccountingLedgerApplication(createAccountingLedgerPrismaRepository(tx, true), { now: () => new Date(), nextReference: () => `ACC-${randomUUID()}` });
  const draft = await app.createManualDraft({ bookId, fiscalYearId, periodId: input.periodId, actor: input.actor,
    idempotencyKey: input.idempotencyKey, correlationId: input.idempotencyKey, description: input.reason,
    documentDate: input.occurredAt, occurredAt: input.occurredAt, source,
    lines: original.lines.map(line => ({ accountId: line.accountId, partyId: line.partyId!, dimensions: [], description: input.reason,
      debitRials: amount(line.creditRials), creditRials: amount(line.debitRials), originalAmount: value.toString(),
      originalCurrency: 'IRR', rawAmountBeforeRounding: value.toString(), roundingRuleVersion: IRR_ROUNDING_RULE_V1, evidence: source })) });
  const posted = await app.postVoucher({ voucherId: draft.id, actor: input.actor, reason: input.reason });
  const amountRials = value.toString();
  const reversal = await tx.accountingSettlementAllocation.create({ data: { treasuryTransactionId: allocation.treasuryTransactionId,
    creditItemId: allocation.creditItemId, reversesId: allocation.id, createdAt: posted.postedAt!, reason: input.reason,
    idempotencyKey: input.idempotencyKey, ledgerVoucherId: posted.id, createdBy: input.actor.id,
    lines: { create: { openItemId: outgoing.id, amountRials, createdAt: posted.postedAt! } } } });
  await tx.accountingSettlementAllocation.update({ where: { id: allocation.id }, data: { reversedById: reversal.id } });

  // Close the original debit and credit against their mirrors. Only the original source becomes free.
  const shared = { ledgerVoucherId: posted.id, originalRials: amountRials, dueAt: input.occurredAt, postedAt: posted.postedAt!,
    description: `${context.from} ← ${context.to} · سند ${original.id} · ${input.reference}` };
  const restored = await tx.accountingCustomerOpenItem.create({ data: { ...shared,
    profileId: profile.id, kind: 'CREDIT', sourceKind: 'TRANSFER_OUT_REVERSAL' } });
  const withdrawn = await tx.accountingCustomerOpenItem.create({ data: { ...shared,
    profileId: recipient.id, kind: 'RECEIVABLE', sourceKind: 'TRANSFER_IN_REVERSAL' } });
  await allocateOffsetWithin(tx, input, posted, hash, profile.id, outgoing.id, randomUUID(), undefined, restored.id);
  await allocateOffsetWithin(tx, input, posted, hash, recipient.id, withdrawn.id, randomUUID(), undefined, incoming.id);
  await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
  return { profileId: profile.id, voucherId: posted.id };
}
