import { customerPosition } from './customerPosition';
import { customerMeasures } from './customerMeasures';
import { ordinaryAccountingScope } from './partnerSales/accounting/readScope';
import { customerCommercialSources, readCustomerReconciliation } from './customerReconciliation';
import { requiresTripRecognition } from './salesDispatchInvoice/recognitionOwner';
import { returnCreditBacking } from './customerCheckDishonour';
import { pendingOpeningSources, requireVerifiedOpeningSource, usageKind } from './customerOpeningUsage';
import { advanceBalance, designatedSourceRials } from './customerAdvanceBalance';
import { partnerOwner } from './accountingPartnerWorkspace';
import { resolveCustomerWorkspace } from './accountingCustomerIdentity';
import { customerRefundKinds, customerRefundTotal } from './accountingCustomerRefund';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma, PrismaClient, type AccountingBankImportMapping, type AccountingBankStatementLine } from '@prisma/client';

const lockSettlementContracts = async (tx: Prisma.TransactionClient, openItemIds: string[]) => {
  const items = await tx.accountingCustomerOpenItem.findMany({ where: { id: { in: openItemIds } }, select: { contractId: true } });
  const ids = [...new Set(items.map(item => item.contractId).filter((id): id is string => Boolean(id)))].sort();
  if (ids.length) await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "sales_contracts" WHERE "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR UPDATE`);
};
import { statementFrozenPrint, statementInvoiceMovements, statementReturnItemIds } from './customerStatementSales';
import { statementPeriodEnd, statementInvoiceLinks, customerStatement, statementHtml, statementWorkbook } from './customerStatement';
import {
  AccountingCustomerTreasuryError,
  requireCustomerReversalManager,
  hashCustomerTreasuryEvidence,
  type CustomerSaleRecognitionCommand,
  type CustomerTreasuryActor,
  validateCustomerSaleEvidence,
} from './accountingCustomerTreasury';
import { createAccountingLedgerApplication, hashAccountingEvidence, IRR_ROUNDING_RULE_V1 } from './accountingLedgerFoundation';
import { createAccountingLedgerPrismaRepository } from './accountingLedgerPrismaRepository';
import { guardPhysicalExitIntegrityHash } from './physicalGateExit';
import { hasValidPersistedSalesShipmentEvidenceHash, mapPersistedEvidence, shipmentQuantitySourceFields, shipmentQuantityEvidenceHashMatches } from './shipmentQuantityProjectionStore';
import { exactQuantityText, formatExactQuantityAtoms, parseExactQuantityAtoms } from './exactQuantity';
import { excessShipmentReturnEvidenceFailure } from './shipmentQuantityProjection';
import { allocateOriginalReturnAmounts, calculateStoneReturnTaxProvenance } from './stoneReturnOriginalAmounts';
import { stoneReturnRatesDiffer } from './stoneReturnNegotiatedAmounts';
import { generatePdfBufferFromHtml } from '../utils/pdf';
import { collectedCustomerCheckRials, effectiveCustomerReceiptRials, customerCheckAt } from './accountingCustomerReceiptBalance';
import { requireNewCustomerSaleAfterOpening } from './accountingCustomerSaleOpeningGuard';
import { requireCustomerReceiptSourceDate } from './accountingCustomerReceiptSource';
import { assertCustomerFinanceTransaction } from './customerFinanceTransaction';
import { invoiceReturnDiscount } from './projectReturnDiscount';
import { requireAllocationReservationWithin } from './accountingCustomerAllocationFence';

type Database = PrismaClient | Prisma.TransactionClient;
const customerTransaction = <T>(database: Database, operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> =>
  '$transaction' in database ? database.$transaction(operation, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 }) : operation(database);
const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item));
const toBigInt = (value: Prisma.Decimal | bigint | number | string) => BigInt(value.toString());
export const requireSettlementSource = async (tx: Prisma.TransactionClient, voucherId: string | null, bookId: string, at: Date) => {
  const voucher = voucherId ? await tx.accountingLedgerVoucher.findUnique({ where: { id: voucherId } }) : null;
  if (!voucher || voucher.status !== 'POSTED' || voucher.bookId !== bookId || voucher.documentDate > at)
    throw new AccountingCustomerTreasuryError('SETTLEMENT_SOURCE_INVALID', 'منشأ قطعی با دفتر و تاریخ تخصیص منطبق نیست.', 409);
};
export const requireCustomerConsumptionDate = async (tx: Prisma.TransactionClient, source: { receiptId?: string; creditItemId?: string }, at: Date) => {
  if (await tx.accountingCustomerAdvanceMovement.findFirst({ where: { ...source, occurredAt: { gt: at } }, select: { id: true } }))
    throw new AccountingCustomerTreasuryError('SOURCE_CONSUMPTION_DATE_INVALID', 'تاریخ فرمان نباید پیش از گردش پیش‌دریافت باشد.', 409);
  const allocations = await tx.accountingSettlementAllocation.findMany({ where: source.receiptId
    ? { treasuryTransactionId: source.receiptId }
    : { OR: [{ creditItemId: source.creditItemId }, { lines: { some: { openItemId: source.creditItemId } } }] }, select: { ledgerVoucherId: true } });
  const refunds = source.receiptId ? await tx.accountingTreasuryTransaction.findMany({ where: { refundOfId: source.receiptId, kind: { in: customerRefundKinds } }, select: { postedVoucherId: true } }) : [];
  const voucherIds = [...allocations.map(row => row.ledgerVoucherId), ...refunds.map(row => row.postedVoucherId)].filter((id): id is string => Boolean(id));
  if (await tx.accountingLedgerVoucher.findFirst({ where: { id: { in: voucherIds }, status: 'POSTED', documentDate: { gt: at } }, select: { id: true } }))
    throw new AccountingCustomerTreasuryError('SOURCE_CONSUMPTION_DATE_INVALID', 'تاریخ فرمان نباید پیش از مصرف یا برگشت مصرف مرتبط با منبع باشد.', 409);
};
const sanitizeProviderResponse = (value: unknown): Prisma.InputJsonValue => {
  const redact = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(redact);
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item as Record<string, unknown>)
      .filter(([key]) => !/(secret|private|credential|password|token|authorization|api[-_]?key)/i.test(key))
      .map(([key, nested]) => [key, redact(nested)]));
    return item;
  };
  return json(redact(value));
};
export const ledgerApp = (database: Database, now: Date) => createAccountingLedgerApplication(
  createAccountingLedgerPrismaRepository(database, true),
  { now: () => now, nextReference: () => `ACC-${now.getUTCFullYear()}-${randomUUID()}` },
);
export const lineEvidence = (type: string, id: string, version: number, payload: unknown) => ({
  type, id, version, payload, hash: hashAccountingEvidence(payload),
});
export const ledgerLine = (input: { accountId: string; debitRials?: bigint; creditRials?: bigint; partyId?: string;
  financialAccountId?: string; evidence: ReturnType<typeof lineEvidence>; description: string }) => ({
  accountId: input.accountId, partyId: input.partyId, financialAccountId: input.financialAccountId,
  debitRials: input.debitRials ?? 0n, creditRials: input.creditRials ?? 0n, description: input.description,
  dimensions: [], originalAmount: (input.debitRials ?? input.creditRials ?? 0n).toString(), originalCurrency: 'IRR',
  rawAmountBeforeRounding: (input.debitRials ?? input.creditRials ?? 0n).toString(), roundingRuleVersion: IRR_ROUNDING_RULE_V1,
  evidence: input.evidence,
});

type ProvisionCustomerProfileInput = {
  legalEntityId: string; relationshipId: string; relationshipVersion: number; partySourceId: string;
  displayName: string; approvedAt: Date; evidence: unknown; actor: CustomerTreasuryActor;
};

export const provisionCustomerAccountingProfileWithin = async (tx: Database, input: ProvisionCustomerProfileInput) => {
  if (input.actor.profile === 'VIEWER') throw new AccountingCustomerTreasuryError('ACCOUNTING_WRITE_FORBIDDEN', 'مجوز ایجاد حساب مالی مشتری فعال نیست.', 403);
  const evidenceHash = hashCustomerTreasuryEvidence(input.evidence);
  const existingRelationship = await tx.accountingCustomerRelationship.findUnique({
    where: { sourceType_sourceId_sourceVersion: { sourceType: 'SALES_CONTRACT', sourceId: input.relationshipId, sourceVersion: input.relationshipVersion } },
    include: { profile: true },
  });
  if (existingRelationship) return existingRelationship.profile;
  let party = await tx.accountingParty.findUnique({ where: { legalEntityId_sourceKind_sourceId: {
    legalEntityId: input.legalEntityId, sourceKind: 'CUSTOMER', sourceId: input.partySourceId,
  } } });
  if (!party) party = await tx.accountingParty.create({ data: { legalEntityId: input.legalEntityId, sourceKind: 'CUSTOMER',
    sourceId: input.partySourceId, displayName: input.displayName.trim(), activeFrom: input.approvedAt } });
  const role = await tx.accountingPartyRoleAssignment.findFirst({ where: { partyId: party.id, role: 'CUSTOMER', effectiveTo: null } });
  if (!role) await tx.accountingPartyRoleAssignment.create({ data: { partyId: party.id, role: 'CUSTOMER', effectiveFrom: input.approvedAt, createdBy: input.actor.id } });
  const profile = await tx.accountingCustomerProfile.upsert({
    where: { legalEntityId_partySourceKind_partySourceId: { legalEntityId: input.legalEntityId, partySourceKind: 'CUSTOMER', partySourceId: input.partySourceId } },
    create: { legalEntityId: input.legalEntityId, accountingPartyId: party.id, partySourceKind: 'CUSTOMER',
      partySourceId: input.partySourceId, displayName: input.displayName.trim(), openingBalanceRials: '0', activeFrom: input.approvedAt, createdBy: input.actor.id },
    update: {},
  });
  await tx.accountingCustomerRelationship.create({ data: { profileId: profile.id, sourceType: 'SALES_CONTRACT', sourceId: input.relationshipId,
    sourceVersion: input.relationshipVersion, approvedAt: input.approvedAt, evidenceHash, createdBy: input.actor.id } });
  return profile;
};

export const provisionCustomerAccountingProfile = async (database: PrismaClient, input: ProvisionCustomerProfileInput) => database.$transaction(
  (tx) => provisionCustomerAccountingProfileWithin(tx, input), { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
);

export const provisionApprovedSalesContractCustomer = async (tx: Database, input: { contractId: string; approvedAt: Date; actorId: string }) => {
  const [book, contract] = await Promise.all([
    tx.accountingBook.findFirst({ where: { isPrimary: true }, orderBy: { createdAt: 'asc' }, select: { legalEntityId: true } }),
    tx.salesContract.findFirst({ where: { id: input.contractId, partnerKind:null,partnerCaseId:null,partnerCaseLink:null,customer:{partnerOwnerProfileId:null} }, select: { id: true, customerId: true,
      customer: { select: { firstName: true, lastName: true, companyName: true } } } }),
  ]);
  // Sales keeps ownership of approval. During a fresh installation there may
  // not yet be an Accounting Legal Entity; setup/backfill will provision the
  // profile later without turning Accounting readiness into a Sales gate.
  if (!book) return null;
  if (!contract) throw new AccountingCustomerTreasuryError('SALES_CONTRACT_NOT_FOUND', 'قرارداد فروش پیدا نشد.', 404);
  const displayName = contract.customer.companyName?.trim() || `${contract.customer.firstName} ${contract.customer.lastName}`.trim();
  return provisionCustomerAccountingProfileWithin(tx, { legalEntityId: book.legalEntityId, relationshipId: contract.id,
    relationshipVersion: 1, partySourceId: contract.customerId,
    displayName, approvedAt: input.approvedAt, evidence: { contractId: contract.id, customerId: contract.customerId,
      approvedAt: input.approvedAt.toISOString(), approvalActorId: input.actorId },
    actor: { id: input.actorId, profile: 'ACCOUNTANT' },
  });
};

export const backfillApprovedSalesContractCustomers = async (database: PrismaClient, input: { actorId: string }) => database.$transaction(async (tx) => {
  const contracts = await tx.salesContract.findMany({ where: { partnerKind:null,partnerCaseId:null,partnerCaseLink:null,customer:{partnerOwnerProfileId:null}, OR: [{ status: { in: ['APPROVED', 'SIGNED', 'PRINTED'] } },
    { status: 'PENDING_APPROVAL', commercialFlowVersion: 1, partnerKind: null, partnerCaseId: null,
      customerCreditAmountRials: { gt: 0 }, customerCreditRevision: { equals: tx.salesContract.fields.commercialRevision },
      salesApprovalRevision: { equals: tx.salesContract.fields.commercialRevision } }] },
    select: { id: true, updatedAt: true }, orderBy: { createdAt: 'asc' } });
  const profiles: Array<unknown> = [];
  for (const contract of contracts) profiles.push(await provisionApprovedSalesContractCustomer(tx, {
    contractId: contract.id, approvedAt: contract.updatedAt, actorId: input.actorId,
  }));
  return { scanned: contracts.length, provisioned: profiles.filter(Boolean).length };
}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });

export const cancelCustomerAccountingRelationship = async (database: PrismaClient, input: {
  relationshipId: string; relationshipVersion: number; cancelledAt: Date; actor: CustomerTreasuryActor;
}) => database.accountingCustomerRelationship.updateMany({ where: { sourceType: 'SALES_CONTRACT', sourceId: input.relationshipId,
  sourceVersion: input.relationshipVersion, cancelledAt: null }, data: { cancelledAt: input.cancelledAt } });

export const createControlTransferPolicyPrisma = async (database: PrismaClient, input: {
  contractId: string; version: number; carriage: 'CUSTOMER_APPOINTED' | 'SABALAN_APPOINTED' | 'CONTRACTUAL_EXCEPTION';
  recognitionPoint: 'GUARD_EXIT' | 'DESTINATION_ACCEPTANCE' | 'EXPLICIT_EXCEPTION'; exceptionReason?: string;
  exceptionTerms?: Array<{ productRowId: string; quantity: string; netRials: string; costRials: string }>;
  exceptionOccurredAt?: Date;
  effectiveFrom: Date; effectiveTo?: Date; actor: CustomerTreasuryActor;
}) => {
  const validPair = (input.carriage === 'CUSTOMER_APPOINTED' && input.recognitionPoint === 'GUARD_EXIT')
    || (input.carriage === 'SABALAN_APPOINTED' && input.recognitionPoint === 'DESTINATION_ACCEPTANCE')
    || (input.carriage === 'CONTRACTUAL_EXCEPTION' && input.recognitionPoint === 'EXPLICIT_EXCEPTION'
      && (input.exceptionReason?.trim().length ?? 0) >= 8 && (input.exceptionTerms?.length ?? 0) > 0
      && input.exceptionOccurredAt instanceof Date && !Number.isNaN(input.exceptionOccurredAt.getTime()));
  if (!validPair || !Number.isInteger(input.version) || input.version < 1) throw new AccountingCustomerTreasuryError('INVALID_CONTROL_TRANSFER_POLICY', 'سیاست انتقال کنترل یا نسخه آن معتبر نیست.', 400);
  const evidenceHash = hashCustomerTreasuryEvidence({ contractId: input.contractId, version: input.version, carriage: input.carriage,
    recognitionPoint: input.recognitionPoint, exceptionReason: input.exceptionReason?.trim() || null,
    exceptionTerms: input.exceptionTerms ?? null,
    exceptionOccurredAt: input.exceptionOccurredAt ?? null,
    effectiveFrom: input.effectiveFrom, effectiveTo: input.effectiveTo ?? null });
  return database.accountingControlTransferPolicy.create({ data: { contractId: input.contractId, version: input.version,
    carriage: input.carriage, recognitionPoint: input.recognitionPoint, exceptionReason: input.exceptionReason?.trim(),
    exceptionTerms: input.exceptionTerms == null ? undefined : json(input.exceptionTerms),
    exceptionOccurredAt: input.exceptionOccurredAt,
    effectiveFrom: input.effectiveFrom, effectiveTo: input.effectiveTo, evidenceHash, createdBy: input.actor.id } });
};

export const publishDestinationAcceptanceEvidencePrisma = async (database: PrismaClient, input: {
  sourceId: string; sourceVersion: number; contractId: string; contractVersion: number; pricingVersionId: string; occurredAt: Date;
  productRows: Array<{ id: string; quantity: string }>; actorId: string;
}) => {
  const [delivery, pricingVersion] = await Promise.all([
    database.delivery.findUnique({ where: { id: input.sourceId }, include: { products: true } }),
    database.contractApprovedPricingVersion.findUnique({ where: { id: input.pricingVersionId } }),
  ]);
  const productRows = delivery?.products.map((row) => ({ id: row.productRowId ?? '',
    quantity: (row.deliveredQuantity ?? row.quantity).toFixed(3) })) ?? [];
  if (!delivery || delivery.contractId !== input.contractId || delivery.status !== 'DELIVERED'
    || !delivery.customerConfirmation || !delivery.deliveredAt || delivery.deliveredAt.getTime() !== input.occurredAt.getTime()
    || input.sourceVersion !== 1 || productRows.length === 0 || productRows.some((row) => !row.id)
    || productRows.length !== input.productRows.length
    || productRows.some((row) => !input.productRows.some((candidate) => candidate.id === row.id
      && new Prisma.Decimal(candidate.quantity).eq(row.quantity)))
    || !pricingVersion || pricingVersion.contractId !== input.contractId || pricingVersion.approvedAt > input.occurredAt) {
    throw new AccountingCustomerTreasuryError('DESTINATION_ACCEPTANCE_SOURCE_INVALID', 'پذیرش مقصد، ردیف‌های تحویل یا نسخه قیمت‌گذاری با منبع فروش سازگار نیست.', 409);
  }
  const payload = { sourceId: input.sourceId, sourceVersion: input.sourceVersion, contractId: input.contractId,
    contractVersion: input.contractVersion, pricingVersionId: input.pricingVersionId,
    occurredAt: input.occurredAt, productRows };
  const evidenceHash = hashCustomerTreasuryEvidence(payload);
  const persisted = await database.accountingDestinationAcceptanceEvidence.upsert({
    where: { sourceId_sourceVersion: { sourceId: input.sourceId, sourceVersion: input.sourceVersion } },
    create: { sourceId: input.sourceId, sourceVersion: input.sourceVersion, contractId: input.contractId,
      contractVersion: input.contractVersion, pricingVersionId: input.pricingVersionId,
      occurredAt: input.occurredAt, productRows: json(productRows),
      evidenceHash, createdBy: input.actorId },
    update: {},
  });
  if (persisted.evidenceHash !== evidenceHash) throw new AccountingCustomerTreasuryError('EVIDENCE_IDENTITY_COLLISION', 'هویت شاهد پذیرش مقصد قبلاً با محتوای متفاوت ثبت شده است.', 409);
  return persisted;
};

export const publishInventoryValuationEvidencePrisma = async (database: PrismaClient, input: {
  shipmentQuantityEvidenceId: string; valuationVersion: number;
  valuationMethod: 'SPECIFIC_IDENTIFICATION';
  inventoryDocumentId: string; unitCostRials: bigint; actorId: string;
}) => database.$transaction(async (tx) => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`inventory-valuation:${input.shipmentQuantityEvidenceId}`}))`;
  const source = await tx.shipmentQuantityEvidence.findUnique({ where: { id: input.shipmentQuantityEvidenceId },
    include: { contractItem: { include: { product: true } },partnerLineage:true } });
  let partnerContractId:string|undefined;
  if (source?.sourceKind==='PARTNER_CASE' && source.partnerLineage && source.partnerCaseId &&
      source.partnerLineage.caseId===source.partnerCaseId && source.partnerLineage.productRowId===source.productRowId &&
      source.partnerLineage.unit===source.unit && ['PHYSICAL_EXIT','MANUAL_OUTAGE_EXIT'].includes(source.kind)) {
    const identity=shipmentQuantitySourceFields(source);
    if ('sourceKind' in identity && shipmentQuantityEvidenceHashMatches({...identity,id:source.id,productRowId:source.productRowId,
      unit:source.unit,kind:source.kind,quantity:exactQuantityText(source.quantity),effectiveAt:source.effectiveAt.toISOString(),
      recordedAt:source.recordedAt.toISOString(),sourceType:source.sourceType,sourceId:source.sourceId,sourceVersion:source.sourceVersion,
      integrityHash:source.integrityHash,metadata:source.metadata as Record<string,unknown>})) partnerContractId=source.partnerLineage.internalRecordId;
  }
  const totalCost = source ? source.quantity.mul(input.unitCostRials.toString()) : null;
  if (!source || source.returnEvidenceId != null || (!partnerContractId && (!source.contractId ||
      !hasValidPersistedSalesShipmentEvidenceHash(source) || !source.contractItem?.product.stoneTypeCode))
    || !['PHYSICAL_EXIT', 'MANUAL_OUTAGE_EXIT', 'DISPATCH_CORRECTION_POSTED', 'LEGACY_DISPATCHED'].includes(source.kind)
    || input.valuationMethod !== 'SPECIFIC_IDENTIFICATION'
    || !Number.isInteger(input.valuationVersion) || input.valuationVersion < 1 || input.inventoryDocumentId.trim().length < 3
    || input.unitCostRials < 0n || !totalCost?.isInteger()) {
    throw new AccountingCustomerTreasuryError('INVENTORY_VALUATION_SOURCE_INVALID', 'ارزش‌گذاری فقط برای خروج قطعی و سالم موجودی قابل انتشار است.', 409);
  }
  const evidence = { shipmentQuantityEvidenceId: source.id, valuationVersion: input.valuationVersion,
    valuationMethod: input.valuationMethod, inventoryDocumentId: input.inventoryDocumentId.trim(),
    contractId: partnerContractId ?? source.contractId!, productRowId: source.productRowId, quantity: source.quantity.toFixed(3),
    unitCostRials: input.unitCostRials, totalCostRials: BigInt(totalCost.toFixed(0)), effectiveAt: source.effectiveAt };
  const evidenceHash = hashCustomerTreasuryEvidence(evidence);
  const persisted = await tx.inventoryValuationEvidence.upsert({ where: {
    shipmentQuantityEvidenceId_valuationVersion: { shipmentQuantityEvidenceId: source.id, valuationVersion: input.valuationVersion },
  }, create: { ...evidence, quantity: evidence.quantity, unitCostRials: input.unitCostRials.toString(),
    totalCostRials: evidence.totalCostRials.toString(), evidenceHash, createdBy: input.actorId }, update: {} });
  if (persisted.evidenceHash !== evidenceHash) throw new AccountingCustomerTreasuryError('EVIDENCE_IDENTITY_COLLISION', 'نسخه ارزش‌گذاری انبار قبلاً با محتوای متفاوت ثبت شده است.', 409);
  return persisted;
}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

export const publishInventoryCostEvidencePrisma = async (database: PrismaClient, input: {
  legalEntityId: string; valuationEvidenceId: string;
}) => database.$transaction(async (tx) => {
  const valuationIdentity = await tx.inventoryValuationEvidence.findUnique({ where: { id: input.valuationEvidenceId },
    select: { shipmentQuantityEvidenceId: true } });
  if (!valuationIdentity) throw new AccountingCustomerTreasuryError('INVENTORY_VALUATION_NOT_FOUND', 'شاهد قطعی ارزش‌گذاری انبار پیدا نشد.', 404);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`inventory-valuation:${valuationIdentity.shipmentQuantityEvidenceId}`}))`;
  const valuation = await tx.inventoryValuationEvidence.findUnique({ where: { id: input.valuationEvidenceId } });
  if (!valuation) throw new AccountingCustomerTreasuryError('INVENTORY_VALUATION_NOT_FOUND', 'شاهد قطعی ارزش‌گذاری انبار پیدا نشد.', 404);
  const latest = await tx.inventoryValuationEvidence.findFirst({ where: {
    shipmentQuantityEvidenceId: valuation.shipmentQuantityEvidenceId }, orderBy: { valuationVersion: 'desc' } });
  if (latest?.id !== valuation.id || valuation.valuationMethod !== 'SPECIFIC_IDENTIFICATION') {
    throw new AccountingCustomerTreasuryError('INVENTORY_VALUATION_SUPERSEDED', 'فقط آخرین نسخه ارزش‌گذاری شناسایی ویژه برای انتشار معتبر است.', 409);
  }
  const payload = { valuationEvidenceId: valuation.id, valuationMethod: valuation.valuationMethod,
    valuationVersion: valuation.valuationVersion, inventoryDocumentId: valuation.inventoryDocumentId,
    unitCostRials: valuation.unitCostRials.toString(), valuationEvidenceHash: valuation.evidenceHash };
  const evidence = { legalEntityId: input.legalEntityId, sourceType: 'INVENTORY_VALUATION_EVIDENCE', sourceId: valuation.id,
    sourceVersion: valuation.valuationVersion, contractId: valuation.contractId, productRowId: valuation.productRowId,
    quantity: valuation.quantity.toFixed(3), costRials: toBigInt(valuation.totalCostRials),
    effectiveAt: valuation.effectiveAt, payload };
  const evidenceHash = hashCustomerTreasuryEvidence(evidence);
  const persisted = await tx.accountingInventoryCostEvidence.upsert({
    where: { sourceType_sourceId_sourceVersion: { sourceType: evidence.sourceType, sourceId: evidence.sourceId,
      sourceVersion: evidence.sourceVersion } },
    create: { ...evidence, costRials: evidence.costRials.toString(), payload: json(payload), evidenceHash }, update: {},
  });
  if (persisted.evidenceHash !== evidenceHash) throw new AccountingCustomerTreasuryError('EVIDENCE_IDENTITY_COLLISION', 'هویت شاهد بهای موجودی قبلاً با محتوای متفاوت ثبت شده است.', 409);
  return persisted;
}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

export const createCustomerPostingRulePrisma = async (database: PrismaClient, input: { legalEntityId: string; code: string;
  version: number; receivableAccountId: string; revenueAccountId: string; outputTaxAccountId: string;
  inventoryAccountId: string; costAccountId: string; bankClearingAccountId: string; customerAdvanceAccountId: string;
  effectiveFrom: Date; effectiveTo?: Date; actor: CustomerTreasuryActor;
}) => {
  if (input.actor.profile !== 'ACCOUNTING_MANAGER') throw new AccountingCustomerTreasuryError('POSTING_RULE_FORBIDDEN', 'تعریف قاعده ثبت فقط برای مدیر حسابداری مجاز است.', 403);
  const accounts = [input.receivableAccountId, input.revenueAccountId, input.outputTaxAccountId, input.inventoryAccountId,
    input.costAccountId, input.bankClearingAccountId, input.customerAdvanceAccountId];
  if (new Set(accounts).size !== accounts.length) throw new AccountingCustomerTreasuryError('POSTING_RULE_ACCOUNT_INVALID', 'هر نقش قاعده ثبت باید حساب معین مستقل داشته باشد.', 400);
  const accountRows = await database.accountingLedgerAccount.findMany({ where: { id: { in: accounts },
    book: { legalEntityId: input.legalEntityId } } });
  const byId = new Map(accountRows.map((account) => [account.id, account]));
  const validRole = (id: string, expected: { side: 'DEBIT' | 'CREDIT'; role: 'ASSET' | 'LIABILITY' | 'REVENUE' | 'EXPENSE';
    party?: 'REQUIRED'; financial?: 'REQUIRED' }) => { const account = byId.get(id); return account?.level === 'MOIN'
      && account.normalSide === expected.side && account.statementRole === expected.role
      && (expected.party == null || account.partyRequirement === expected.party)
      && (expected.financial == null || account.financialAccountRequirement === expected.financial)
      && account.effectiveFrom <= input.effectiveFrom && account.retiredAt == null
      && (account.effectiveTo == null || account.effectiveTo >= input.effectiveFrom); };
  const semanticAccountsValid = validRole(input.receivableAccountId, { side: 'DEBIT', role: 'ASSET', party: 'REQUIRED' })
    && validRole(input.revenueAccountId, { side: 'CREDIT', role: 'REVENUE' })
    && validRole(input.outputTaxAccountId, { side: 'CREDIT', role: 'LIABILITY' })
    && validRole(input.inventoryAccountId, { side: 'DEBIT', role: 'ASSET' })
    && validRole(input.costAccountId, { side: 'DEBIT', role: 'EXPENSE' })
    && validRole(input.bankClearingAccountId, { side: 'DEBIT', role: 'ASSET', financial: 'REQUIRED' })
    && validRole(input.customerAdvanceAccountId, { side: 'CREDIT', role: 'LIABILITY', party: 'REQUIRED' });
  if (!semanticAccountsValid) throw new AccountingCustomerTreasuryError('POSTING_RULE_ACCOUNT_INVALID', 'سطح، ماهیت، نقش و تفصیلی حساب‌های قاعده ثبت معتبر نیست.', 400);
  const payload = { ...input, actor: undefined };
  return database.accountingCustomerPostingRule.create({ data: { legalEntityId: input.legalEntityId, code: input.code.trim(),
    version: input.version, receivableAccountId: input.receivableAccountId, revenueAccountId: input.revenueAccountId,
    outputTaxAccountId: input.outputTaxAccountId, inventoryAccountId: input.inventoryAccountId, costAccountId: input.costAccountId,
    bankClearingAccountId: input.bankClearingAccountId, customerAdvanceAccountId: input.customerAdvanceAccountId,
    effectiveFrom: input.effectiveFrom, effectiveTo: input.effectiveTo, evidenceHash: hashCustomerTreasuryEvidence(payload), createdBy: input.actor.id } });
};

export const recognizeCustomerSalePrisma = async (database: PrismaClient, command: CustomerSaleRecognitionCommand & {
  postingRule: { id: string; version: number };
}) => database.$transaction(async (tx) => {
  if (command.actor.profile === 'VIEWER') throw new AccountingCustomerTreasuryError('ACCOUNTING_WRITE_FORBIDDEN', 'مجوز ثبت عملیات مالی ندارید.', 403);
  const commandHash = hashCustomerTreasuryEvidence({ ...command, actor: undefined, idempotencyKey: undefined, correlationId: undefined });
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${command.contractId}:${command.evidence.id}:${command.evidence.version}`}))`;
  if (await requiresTripRecognition(tx, command.contractId) || (command.evidence.type === 'GUARD_EXIT' &&
    await tx.guardPhysicalExit.findFirst({ where: { id: command.evidence.id, OR: [
      { snapshot: { path: ['salesInvoiceId'], not: Prisma.AnyNull } },
      { method: 'MANAGER_RECORDED_PAST_EXIT' },
    ] }, select: { id: true } }))) {
    throw new AccountingCustomerTreasuryError('DISPATCH_SETTLEMENT_REQUIRED', 'فروش خروج از مسیر تطبیق فاکتور سفر ثبت می‌شود.', 409);
  }
  const existing = await tx.accountingCommercialCustomerInvoice.findUnique({ where: { contractId_contractVersion_controlEvidenceId_controlEvidenceVersion: {
    contractId: command.contractId, contractVersion: command.contractVersion, controlEvidenceId: command.evidence.id,
    controlEvidenceVersion: command.evidence.version,
  } }, include: { openItems: true } });
  if (existing) {
    if (!existing.commandHash || existing.commandHash !== commandHash) {
      throw new AccountingCustomerTreasuryError('SOURCE_COMMAND_CONFLICT', 'شاهد انتقال کنترل قبلاً با فرمان اقتصادی متفاوت ثبت شده است.', 409);
    }
    const [voucher, taxInvoice] = await Promise.all([
      tx.accountingLedgerVoucher.findUniqueOrThrow({ where: { id: existing.ledgerVoucherId } }),
      existing.taxInvoiceId ? tx.accountingTaxInvoice.findUniqueOrThrow({ where: { id: existing.taxInvoiceId } }) : null,
    ]);
    if (voucher.bookId !== command.bookId || voucher.status !== 'POSTED' || existing.status !== 'POSTED'
      || existing.openItems.length !== 1 || existing.openItems[0].profileId !== existing.profileId
      || !existing.openItems[0].originalRials.equals(existing.grossRials)) {
      throw new AccountingCustomerTreasuryError('SOURCE_COMMAND_CONFLICT', 'سند و قلم قطعی فروش نیازمند تطبیق است.', 409);
    }
    return { kind: 'POSTED' as const, invoice: existing, openItem: existing.openItems[0], voucher, taxInvoice };
  }
  if (!command.commercialInvoiceNumber?.trim() || command.commercialInvoiceNumber !== command.commercialInvoiceNumber.trim()) {
    throw new AccountingCustomerTreasuryError('INVALID_INVOICE_NUMBER', 'شماره فاکتور را بدون فاصله اضافی وارد کنید.', 400);
  }
  const book = await tx.accountingBook.findUnique({ where: { id: command.bookId }, select: { legalEntityId: true } });
  if (!book) throw new AccountingCustomerTreasuryError('BOOK_NOT_FOUND', 'دفتر حسابداری پیدا نشد.', 404);
  const profile = await tx.accountingCustomerProfile.findUnique({ where: { legalEntityId_partySourceKind_partySourceId: {
    legalEntityId: book.legalEntityId, partySourceKind: 'CUSTOMER', partySourceId: command.partySourceId,
  } } });
  if (!profile) throw new AccountingCustomerTreasuryError('CUSTOMER_PROFILE_REQUIRED', 'حساب مالی مشتری برای رابطه فروش فعال نشده است.', 409);
  if (await tx.accountingCommercialCustomerInvoice.findUnique({ where: { number: command.commercialInvoiceNumber.trim() }, select: { id: true } })
    || await tx.accountingLedgerVoucher.findFirst({ where: { bookId: command.bookId, sourceType: 'CONTROL_TRANSFER',
      sourceId: command.evidence.id, status: { in: ['POSTED', 'REVERSED'] } }, select: { id: true } })) {
    throw new AccountingCustomerTreasuryError('SALE_ALREADY_RECOGNIZED', 'فاکتور یا شاهد فروش قبلاً در دفتر ثبت شده است.', 409);
  }
  const relationship = await tx.accountingCustomerRelationship.findFirst({ where: { profileId: profile.id,
    sourceType: 'SALES_CONTRACT', sourceId: command.contractId, sourceVersion: command.contractVersion, cancelledAt: null } });
  if (!relationship) throw new AccountingCustomerTreasuryError('ACTIVE_CUSTOMER_RELATIONSHIP_REQUIRED', 'رابطه فروش تأییدشده و فعال برای این حساب مشتری پیدا نشد.', 409);
  const postingRule = await tx.accountingCustomerPostingRule.findUnique({ where: { id: command.postingRule.id } });
  if (!postingRule || postingRule.legalEntityId !== book.legalEntityId || postingRule.version !== command.postingRule.version) {
    throw new AccountingCustomerTreasuryError('CUSTOMER_POSTING_RULE_REQUIRED', 'نسخه معتبر و مؤثر قاعده ثبت مشتری پیدا نشد.', 409);
  }
  const persistedPolicy = await tx.accountingControlTransferPolicy.findUnique({ where: { contractId_version: {
    contractId: command.contractId, version: command.policy.version,
  } } });
  let policyFailure = !persistedPolicy || persistedPolicy.id !== command.policy.id
    || persistedPolicy.carriage !== command.policy.carriage || persistedPolicy.recognitionPoint !== command.policy.recognitionPoint
    ? { code: 'CONTROL_TRANSFER_POLICY_MISSING', message: 'نسخه معتبر و مؤثر سیاست انتقال کنترل برای این قرارداد پیدا نشد.' }
    : null;
  let authoritativeEvidence = command.evidence;
  const authoritativeNetRials = new Map<string, bigint>();
  const quantityKey = (value: Prisma.Decimal | string) => new Prisma.Decimal(value).toFixed(3);
  const pricingAmountToRials = (amount: Prisma.Decimal, currency: string) => {
    const factor = currency === 'تومان' || currency.toUpperCase() === 'TOMAN' ? new Prisma.Decimal(10) : new Prisma.Decimal(1);
    if (!['تومان', 'ریال', 'IRR', 'TOMAN'].includes(currency.toUpperCase() === 'TOMAN' ? 'TOMAN' : currency)) {
      throw new AccountingCustomerTreasuryError('UNSUPPORTED_PRICING_CURRENCY', 'واحد پول شاهد قیمت‌گذاری برای ثبت حسابداری پشتیبانی نمی‌شود.', 409);
    }
    const rials = amount.mul(factor);
    if (!rials.isInteger()) throw new AccountingCustomerTreasuryError('NON_WHOLE_RIAL_PRICING', 'مبلغ شاهد قیمت‌گذاری به ریال کامل تبدیل نمی‌شود.', 409);
    return BigInt(rials.toFixed(0));
  };
  if (!policyFailure && persistedPolicy?.recognitionPoint === 'GUARD_EXIT') {
    const exit = await tx.guardPhysicalExit.findUnique({ where: { id: command.evidence.id }, include: {
      allocationRevision: { include: { lines: { include: { pricedAllocationEvent: { include: { pricingVersion: true } } } } } },
    } });
    const sourceLines = exit?.allocationRevision.lines.filter((line) => line.sourceKind === 'SALES_CONTRACT'
      && line.sourceContractId === command.contractId) ?? [];
    if (!exit || guardPhysicalExitIntegrityHash(exit.snapshot) !== exit.integrityHash || sourceLines.length === 0) {
      authoritativeEvidence = { ...command.evidence, hash: undefined };
    } else {
      const quantities = new Map<string, Prisma.Decimal>();
      let pricingComplete = true;
      for (const line of sourceLines) {
        quantities.set(line.productRowId, (quantities.get(line.productRowId) ?? new Prisma.Decimal(0)).add(line.quantity));
        if (!line.pricedAllocationEvent || line.pricedAllocationEvent.pricingVersion.contractId !== command.contractId) {
          pricingComplete = false;
          break;
        }
        const priced = pricingAmountToRials(line.pricedAllocationEvent.netAmount, line.pricedAllocationEvent.pricingVersion.currency);
        authoritativeNetRials.set(line.productRowId, (authoritativeNetRials.get(line.productRowId) ?? 0n) + priced);
      }
      const evidenceWithoutHash = { id: exit.id, version: 1, type: 'GUARD_EXIT', occurredAt: exit.occurredAt,
        contractId: command.contractId, contractVersion: command.contractVersion,
        productRows: [...quantities].map(([id, quantity]) => ({ id, quantity: quantity.toFixed(3) })) };
      authoritativeEvidence = pricingComplete
        ? { ...evidenceWithoutHash, hash: hashCustomerTreasuryEvidence(evidenceWithoutHash) }
        : { ...evidenceWithoutHash, hash: undefined };
    }
  } else if (!policyFailure && persistedPolicy?.recognitionPoint === 'DESTINATION_ACCEPTANCE') {
    const accepted = await tx.accountingDestinationAcceptanceEvidence.findUnique({ where: { sourceId_sourceVersion: {
      sourceId: command.evidence.id, sourceVersion: command.evidence.version } } });
    const productRows = accepted?.productRows as Array<{ id: string; quantity: string }> | undefined;
    const payload = accepted && productRows ? { sourceId: accepted.sourceId, sourceVersion: accepted.sourceVersion,
      contractId: accepted.contractId, contractVersion: accepted.contractVersion, pricingVersionId: accepted.pricingVersionId,
      occurredAt: accepted.occurredAt, productRows } : null;
    authoritativeEvidence = accepted && payload && accepted.evidenceHash === hashCustomerTreasuryEvidence(payload)
      ? { id: accepted.sourceId, version: accepted.sourceVersion, type: 'DESTINATION_ACCEPTANCE', occurredAt: accepted.occurredAt,
        contractId: accepted.contractId, contractVersion: accepted.contractVersion, productRows: productRows!, hash: accepted.evidenceHash }
      : { ...command.evidence, hash: undefined };
  } else if (!policyFailure && persistedPolicy?.recognitionPoint === 'EXPLICIT_EXCEPTION') {
    const terms = persistedPolicy.exceptionTerms as Array<{ productRowId: string; quantity: string; netRials: string; costRials: string }> | null;
    const evidenceWithoutHash = { id: persistedPolicy.id, version: persistedPolicy.version, type: 'CONTRACTUAL_EXCEPTION',
      occurredAt: persistedPolicy.exceptionOccurredAt!, contractId: command.contractId, contractVersion: command.contractVersion,
      productRows: (terms ?? []).map((term) => ({ id: term.productRowId, quantity: term.quantity })) };
    for (const term of terms ?? []) authoritativeNetRials.set(term.productRowId, BigInt(term.netRials));
    authoritativeEvidence = { ...evidenceWithoutHash, hash: hashCustomerTreasuryEvidence(evidenceWithoutHash) };
  }
  const recognizedAt = authoritativeEvidence.occurredAt;
  if (!policyFailure && authoritativeEvidence.hash && authoritativeNetRials.size === 0
    && persistedPolicy?.recognitionPoint !== 'EXPLICIT_EXCEPTION') {
    const pricingVersionId = persistedPolicy?.recognitionPoint === 'DESTINATION_ACCEPTANCE'
      ? (await tx.accountingDestinationAcceptanceEvidence.findUnique({ where: { sourceId_sourceVersion: {
        sourceId: authoritativeEvidence.id, sourceVersion: authoritativeEvidence.version } }, select: { pricingVersionId: true } }))?.pricingVersionId
      : undefined;
    const pricingVersion = pricingVersionId
      ? await tx.contractApprovedPricingVersion.findUnique({ where: { id: pricingVersionId }, include: { rows: true } })
      : null;
    if (pricingVersion && pricingVersion.contractId === command.contractId && pricingVersion.approvedAt <= recognizedAt) for (const line of command.lines) {
      const row = pricingVersion.rows.find((item) => item.productRowId === line.productRowId);
      if (!row || row.contractedQuantity.lte(0)) continue;
      const allocated = row.canonicalAllInTotal.mul(new Prisma.Decimal(line.quantity)).div(row.contractedQuantity);
      authoritativeNetRials.set(line.productRowId, pricingAmountToRials(allocated, pricingVersion.currency));
    }
  }
  if (!policyFailure && persistedPolicy && (recognizedAt < persistedPolicy.effectiveFrom
    || (persistedPolicy.effectiveTo != null && recognizedAt > persistedPolicy.effectiveTo))) {
    policyFailure = { code: 'CONTROL_TRANSFER_POLICY_MISSING', message: 'نسخه معتبر و مؤثر سیاست انتقال کنترل برای این قرارداد پیدا نشد.' };
  }
  if (recognizedAt < postingRule.effectiveFrom || (postingRule.effectiveTo != null && recognizedAt > postingRule.effectiveTo)) {
    throw new AccountingCustomerTreasuryError('CUSTOMER_POSTING_RULE_REQUIRED', 'نسخه معتبر و مؤثر قاعده ثبت مشتری پیدا نشد.', 409);
  }
  const effectiveCommand = { ...command, evidence: authoritativeEvidence };
  const failure = policyFailure ?? validateCustomerSaleEvidence(effectiveCommand);
  if (failure) {
    const exception = await tx.accountingExceptionCase.upsert({ where: { sourceType_sourceId_sourceVersion_code: {
      sourceType: command.evidence.type, sourceId: command.evidence.id, sourceVersion: command.evidence.version, code: failure.code,
    } }, create: { code: failure.code, messagePersian: failure.message, assignedProfile: 'ACCOUNTANT', sourceType: command.evidence.type,
      sourceId: command.evidence.id, sourceVersion: command.evidence.version,
      evidenceHash: command.evidence.hash ?? hashCustomerTreasuryEvidence(command.evidence) }, update: {} });
    return { kind: 'EXCEPTION' as const, exception };
  }
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`customer-account:${profile.partySourceId}`}))`;
  await requireNewCustomerSaleAfterOpening(tx, { profileId: profile.id, customerId: profile.partySourceId,
    contractId: command.contractId, recognizedAt, invoiceNumber: command.commercialInvoiceNumber, financialRecordId: command.financialRecordId });
  const exceptionTerms = persistedPolicy?.recognitionPoint === 'EXPLICIT_EXCEPTION'
    ? persistedPolicy.exceptionTerms as Array<{ productRowId: string; quantity: string; netRials: string; costRials: string }> : null;
  const commandProductRows = command.lines.map((line) => line.productRowId);
  const evidenceProductRows = authoritativeEvidence.productRows.map((line) => line.id);
  const costEvidenceIds = command.lines.map((line) => line.costEvidenceId).filter((id): id is string => Boolean(id));
  if (new Set(commandProductRows).size !== commandProductRows.length
    || new Set(evidenceProductRows).size !== evidenceProductRows.length
    || new Set(costEvidenceIds).size !== costEvidenceIds.length
    || commandProductRows.length !== evidenceProductRows.length
    || commandProductRows.some((id) => !evidenceProductRows.includes(id))) {
    throw new AccountingCustomerTreasuryError('SALE_LINE_COVERAGE_MISMATCH', 'ردیف‌های فروش باید پوشش یکتا و کامل شواهد انتقال کنترل را حفظ کنند.', 409);
  }
  const costEvidenceSources = costEvidenceIds.length ? await tx.accountingInventoryCostEvidence.findMany({
    where: { id: { in: costEvidenceIds }, sourceType: 'INVENTORY_VALUATION_EVIDENCE' }, select: { sourceId: true },
  }) : [];
  const valuationShipments = costEvidenceSources.length ? await tx.inventoryValuationEvidence.findMany({
    where: { id: { in: costEvidenceSources.map(({ sourceId }) => sourceId) } }, select: { shipmentQuantityEvidenceId: true },
  }) : [];
  for (const shipmentId of [...new Set(valuationShipments.map(({ shipmentQuantityEvidenceId }) => shipmentQuantityEvidenceId))].sort()) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`inventory-valuation:${shipmentId}`}))`;
  }
  for (const line of command.lines) {
    const expectedNet = authoritativeNetRials.get(line.productRowId);
    if (expectedNet == null || expectedNet !== line.netRials) throw new AccountingCustomerTreasuryError('AUTHORITATIVE_PRICE_REQUIRED', 'مبلغ ردیف با شاهد تغییرناپذیر قیمت‌گذاری فروش سازگار نیست.', 409);
    if (exceptionTerms) {
      const term = exceptionTerms.find((item) => item.productRowId === line.productRowId);
      if (!term || quantityKey(term.quantity) !== quantityKey(line.quantity) || BigInt(term.costRials) !== line.costRials) {
        throw new AccountingCustomerTreasuryError('CONTRACTUAL_EXCEPTION_TERMS_MISMATCH', 'ردیف فروش با شروط اقتصادی مصوب استثنای قراردادی سازگار نیست.', 409);
      }
    } else {
      if (!line.costEvidenceId) throw new AccountingCustomerTreasuryError('INVENTORY_COST_EVIDENCE_REQUIRED', 'شاهد تغییرناپذیر بهای موجودی برای ردیف فروش الزامی است.', 409);
      const costEvidence = await tx.accountingInventoryCostEvidence.findUnique({ where: { id: line.costEvidenceId } });
      const valuation = costEvidence?.sourceType === 'INVENTORY_VALUATION_EVIDENCE'
        ? await tx.inventoryValuationEvidence.findUnique({ where: { id: costEvidence.sourceId } }) : null;
      const latestValuation = valuation ? await tx.inventoryValuationEvidence.findFirst({ where: {
        shipmentQuantityEvidenceId: valuation.shipmentQuantityEvidenceId }, orderBy: { valuationVersion: 'desc' } }) : null;
      if (!costEvidence || costEvidence.legalEntityId !== book.legalEntityId || costEvidence.contractId !== command.contractId
        || costEvidence.productRowId !== line.productRowId || quantityKey(costEvidence.quantity) !== quantityKey(line.quantity)
        || toBigInt(costEvidence.costRials) !== line.costRials || costEvidence.effectiveAt > recognizedAt
        || !valuation || valuation.valuationMethod !== 'SPECIFIC_IDENTIFICATION' || latestValuation?.id !== valuation.id
        || costEvidence.evidenceHash !== hashCustomerTreasuryEvidence({ legalEntityId: costEvidence.legalEntityId,
          sourceType: costEvidence.sourceType, sourceId: costEvidence.sourceId, sourceVersion: costEvidence.sourceVersion,
          contractId: costEvidence.contractId, productRowId: costEvidence.productRowId, quantity: costEvidence.quantity.toFixed(3),
          costRials: toBigInt(costEvidence.costRials), effectiveAt: costEvidence.effectiveAt, payload: costEvidence.payload })) {
        throw new AccountingCustomerTreasuryError('INVENTORY_COST_EVIDENCE_REQUIRED', 'شاهد تغییرناپذیر بهای موجودی با ردیف فروش سازگار نیست.', 409);
      }
    }
  }
  return postCustomerSaleWithin(tx, command, profile, postingRule, authoritativeEvidence, commandHash);
}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });

export async function issueCustomerTaxWithin(tx: Prisma.TransactionClient, input: {
  taxInvoiceId: string; invoiceId: string; legalEntityId: string; voucherId: string; recognizedAt: Date;
  netRials: bigint; taxRials: bigint; lines: CustomerSaleRecognitionCommand['lines'];
}) {
  const { taxInvoiceId, invoiceId, recognizedAt, netRials, taxRials } = input;
  const now = new Date();
  const taxChannel = await tx.accountingTaxSubmissionChannel.findFirst({ where: { legalEntityId: input.legalEntityId,
    effectiveFrom: { lte: recognizedAt }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: recognizedAt } }],
    healthStatus: 'ACTIVE' }, orderBy: { effectiveFrom: 'desc' } });
  const taxInvoice = await tx.accountingTaxInvoice.create({ data: { id: taxInvoiceId, commercialInvoiceId: invoiceId,
    ledgerVoucherId: input.voucherId, internalSerial: `tax-${randomUUID()}`, documentKind: 'ORIGINAL', protocolVersion: 'TAXPAYER-V1',
    netRials: netRials.toString(), taxRials: taxRials.toString(), status: 'QUEUED', issuedAt: recognizedAt,
    lines: { create: input.lines.map((line) => ({ sourceLineId: line.id, taxRuleId: line.taxRule.id, taxRuleVersion: line.taxRule.version,
      productRowId: line.productRowId, quantity: line.quantity, costRials: line.costRials.toString(),
      citation: line.taxRule.citation, rawBaseAmount: line.netRials.toString(),
      rawTaxAmount: `${line.taxRials}.00000000`, roundedTaxRials: line.taxRials.toString(), exempt: line.taxRule.exempt,
      allocationEvidence: json({ rateBasisPoints: line.taxRule.rateBasisPoints, quantity: line.quantity, rounding: 'HALF_UP_IRR',
        ...(line.costEvidenceId && { costEvidenceId: line.costEvidenceId }) }) })) } },
  });
  const payloadHash = hashCustomerTreasuryEvidence({ taxInvoiceId, internalSerial: taxInvoice.internalSerial, netRials, taxRials, protocolVersion: 'TAXPAYER-V1' });
  await tx.accountingTaxOutboxMessage.create({ data: { taxInvoiceId, channelId: taxChannel?.id, payloadHash,
    protocolVersion: 'TAXPAYER-V1', requestIdentity: `tax-request-${taxInvoiceId}`,
    status: taxChannel ? 'PENDING' : 'NEEDS_CHANNEL', availableAt: now } });
  return taxInvoice;
}

// Evidence admission is owned separately by legacy manual sales and trip settlement.
// Dispatch metadata is never read from a client command.
type AssessedLine = CustomerSaleRecognitionCommand['lines'][number];
export type CommercialSaleLine = AssessedLine | (Omit<AssessedLine, 'taxRule'> & { taxRule:null });
export type CustomerSalePosting = Omit<CustomerSaleRecognitionCommand, 'policy' | 'lines'> & {
  lines: readonly CommercialSaleLine[];
  policy: CustomerSaleRecognitionCommand['policy'] | { id: 'ADR-0159'; version:1; recognitionPoint:'GUARD_EXIT'; reviewedPolicies: unknown[] }
};
export async function postCustomerSaleWithin(tx: Prisma.TransactionClient, command: CustomerSalePosting,
  profile: import('@prisma/client').AccountingCustomerProfile, postingRule: import('@prisma/client').AccountingCustomerPostingRule,
  authoritativeEvidence: CustomerSaleRecognitionCommand['evidence'], commandHash: string,
  dispatch?: { invoiceId: string; exitHash: string; recordedBy: string; reason: string; ruleId: string; taxDeferred?:boolean }) {
  const recognizedAt = authoritativeEvidence.occurredAt;
  const book = { legalEntityId: profile.legalEntityId };
  const netRials = command.lines.reduce((total, line) => total + line.netRials, 0n);
  const taxRials = command.lines.reduce((total, line) => total + line.taxRials, 0n);
  const costRials = command.lines.reduce((total, line) => total + line.costRials, 0n);
  const assessed: AssessedLine[] = [];
  for (const line of command.lines) {
    if (dispatch?.taxDeferred && line.taxRule===null && line.taxRials===0n) continue;
    if (!line.taxRule || dispatch?.taxDeferred)
      throw new AccountingCustomerTreasuryError('TAX_RULE_MISMATCH','وضعیت مالیاتی ردیف‌ها منطبق نیست.',400);
    assessed.push(line);
    const persistedRule = await tx.accountingTaxRule.findUnique({ where: { legalEntityId_code_version: {
      legalEntityId: book.legalEntityId, code: line.taxRule.id, version: line.taxRule.version,
    } } });
    const components = persistedRule?.components as Record<string, unknown> | undefined;
    const persistedRate = Number(components?.rateBasisPoints);
    if (!persistedRule || recognizedAt < persistedRule.effectiveFrom
      || (persistedRule.effectiveTo != null && recognizedAt > persistedRule.effectiveTo)
      || persistedRule.citation !== line.taxRule.citation || persistedRule.exempt !== line.taxRule.exempt
      || !Number.isInteger(persistedRate) || persistedRate !== line.taxRule.rateBasisPoints) {
      throw new AccountingCustomerTreasuryError('TAX_RULE_MISMATCH', 'نسخه معتبر و مؤثر قاعده مالیاتی برای ردیف پیدا نشد.', 400);
    }
    const expected = persistedRule.exempt ? 0n : (line.netRials * BigInt(persistedRate) + 5_000n) / 10_000n;
    if (expected !== line.taxRials) throw new AccountingCustomerTreasuryError('TAX_RULE_MISMATCH', 'مالیات ردیف با قاعده مؤثر سازگار نیست.', 400);
  }
  const taxParty = dispatch && taxRials && (await tx.accountingLedgerAccount.findUniqueOrThrow({ where:{ id:postingRule.outputTaxAccountId } })).partyRequirement === 'REQUIRED';
  const sourceId = dispatch ? 'trip:' + hashAccountingEvidence([authoritativeEvidence.id, command.contractId]) : authoritativeEvidence.id;
  const sourcePayload = { ...(dispatch && { dispatch, assessedLines: command.lines.map(({ costRials, ...line }) => line) }), policy: command.policy, evidence: authoritativeEvidence, contractId: command.contractId,
    ...(command.financialRecordId && { financialRecordId: command.financialRecordId }),
    contractVersion: command.contractVersion, lineCostEvidenceIds: Object.fromEntries(command.lines
      .filter(line => line.costEvidenceId).map(line => [line.id, line.costEvidenceId])) };
  const source = { type: 'CONTROL_TRANSFER', id: sourceId, version: authoritativeEvidence.version,
    payload: sourcePayload, hash: hashAccountingEvidence(sourcePayload) };
  const evidence = lineEvidence('CONTROL_TRANSFER', sourceId, authoritativeEvidence.version, sourcePayload);
  const lines = [
    ledgerLine({ accountId: postingRule.receivableAccountId, debitRials: netRials + taxRials, partyId: profile.accountingPartyId, evidence, description: 'مطالبات فروش مشتری' }),
    ledgerLine({ accountId: postingRule.revenueAccountId, creditRials: netRials, evidence, description: 'درآمد فروش انتقال‌یافته' }),
    ...(taxRials > 0n ? [ledgerLine({ accountId: postingRule.outputTaxAccountId, creditRials: taxRials, ...(taxParty && { partyId: profile.accountingPartyId }), evidence, description: 'مالیات و عوارض فروش' })] : []),
    ...(costRials > 0n ? [ledgerLine({ accountId: postingRule.costAccountId, debitRials: costRials, evidence, description: 'بهای تمام‌شده فروش' }),
      ledgerLine({ accountId: postingRule.inventoryAccountId, creditRials: costRials, evidence, description: 'خروج موجودی انتقال‌یافته' })] : []),
  ];
  const now = new Date();
  const app = ledgerApp(tx, now);
  const draft = await app.createManualDraft({ bookId: command.bookId, fiscalYearId: command.fiscalYearId, periodId: command.periodId,
    idempotencyKey: command.idempotencyKey, correlationId: command.correlationId, description: `ثبت فروش قرارداد ${command.contractId}`,
    documentDate: recognizedAt, occurredAt: recognizedAt, source, actor: command.actor, lines });
  const voucher = await app.postVoucher({ voucherId: draft.id, actor: command.actor, reason: 'ثبت انتقال کنترل و آثار فروش مشتری' });
  const invoiceId = `customer-invoice-${randomUUID()}`;
  const taxInvoiceId = `tax-invoice-${randomUUID()}`;
  const taxInvoice = dispatch ? null : await issueCustomerTaxWithin(tx, { taxInvoiceId, invoiceId, legalEntityId: book.legalEntityId,
    voucherId: voucher.id, recognizedAt, netRials, taxRials, lines: assessed });
  const invoice = await tx.accountingCommercialCustomerInvoice.create({ data: { id: invoiceId, profileId: profile.id,
    contractId: command.contractId, contractVersion: command.contractVersion, dispatchInvoiceId: dispatch?.invoiceId, number: command.commercialInvoiceNumber,
    ledgerVoucherId: voucher.id, taxInvoiceId, controlPolicyId: command.policy.id, controlPolicyVersion: command.policy.version,
    controlEvidenceType: authoritativeEvidence.type, controlEvidenceId: authoritativeEvidence.id,
    controlEvidenceVersion: authoritativeEvidence.version, controlEvidenceHash: authoritativeEvidence.hash!, commandHash, netRials: netRials.toString(),
    taxRials: taxRials.toString(), grossRials: (netRials + taxRials).toString(), issuedAt: recognizedAt, dueAt: command.dueAt } });
  const openItem = await tx.accountingCustomerOpenItem.create({ data: { profileId: profile.id, invoiceId: invoice.id,
    contractId: command.contractId, kind: 'RECEIVABLE', originalRials: (netRials + taxRials).toString(), dueAt: command.dueAt, postedAt: voucher.postedAt! } });
  if (dispatch) await tx.accountingExceptionCase.create({ data: {
    code: 'DISPATCH_COST_PENDING', sourceType: 'COMMERCIAL_INVOICE', sourceVersion: 1, sourceId: invoice.id,
    evidenceHash: commandHash, assignedProfile:'ACCOUNTING_MANAGER', messagePersian:dispatch.taxDeferred ? 'شاهد بهای موجودی لازم است. بررسی مالیات این فروش جداگانه انجام شود.' : 'شاهد بهای موجودی و تکمیل صورتحساب مالیاتی خروج لازم است.',
  } });
  return { kind: 'POSTED' as const, invoice, openItem, voucher, taxInvoice };
}

export type CustomerReturnRecognitionInput = {
  originalInvoiceId: string; commercialCreditNumber: string; bookId: string; fiscalYearId: string; periodId: string;
  returnedAt: Date; evidenceIds: string[]; lines: Array<{ id: string; originalLineId: string; evidenceId: string; productRowId: string; quantity: string;
    netRials: bigint; taxRials: bigint; costRials: bigint; taxRule: { id: string; version: number; citation: string; rateBasisPoints: number; exempt: boolean } }>;
  postingRule: { id: string; version: number };
  idempotencyKey: string; correlationId: string; actor: CustomerTreasuryActor;
};

export type StoneReturnPostingContext = {
  returnDiscount?: import('./projectReturnDiscount').ReturnDiscount;
  caseId: string;
  finalizedAt: Date;
  customerId: string;
  unit: string;
  receiptEventId: string;
  receiptEvidenceHash: string;
  draftId: string;
  draftVersion: number;
  draftHash: string;
  attributionReason: string | null;
  shares: ReadonlyArray<{
    id: string; evidenceId: string; dispatchEvidenceId: string; contractItemId: string; originalTaxLineId: string;
  }>;
};

export type NegotiatedCustomerReturnCredit = {
  caseId: string;
  agreedGrossRials: bigint;
  lines: ReadonlyArray<{ lineId: string; agreedUnitRateRials: string; rateDifferenceReason?: string }>;
};

/** The caller owns commit, rollback, serializable isolation, and apportionment of the case credit across invoices. */
export const recognizeCustomerReturnWithin = async (
  tx: Prisma.TransactionClient, input: CustomerReturnRecognitionInput, creditTerms?: NegotiatedCustomerReturnCredit,
  stoneReturn?: StoneReturnPostingContext,
) => {
  const negotiatedCredit = creditTerms && {
    caseId: creditTerms.caseId.trim(),
    agreedGrossRials: creditTerms.agreedGrossRials,
    lines: creditTerms.lines.map((line) => ({
      lineId: line.lineId,
      agreedUnitRateRials: line.agreedUnitRateRials.trim(),
      rateDifferenceReason: line.rateDifferenceReason?.trim() || null,
    })).sort((left, right) => left.lineId.localeCompare(right.lineId)),
  };
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`customer-return:${input.originalInvoiceId}`}))`;
  const original = await tx.accountingCommercialCustomerInvoice.findUnique({ where: { id: input.originalInvoiceId },
    include: { profile: { select: { accountingPartyId: true, legalEntityId: true, partySourceId: true, partySourceKind: true } } } });
  if (!original || original.status !== 'POSTED') throw new AccountingCustomerTreasuryError('ORIGINAL_INVOICE_REQUIRED', 'صورتحساب فروش قطعی مرجع پیدا نشد.', 404);
  const returnCommandHash = hashCustomerTreasuryEvidence({ originalInvoiceId: input.originalInvoiceId,
    commercialCreditNumber: input.commercialCreditNumber, bookId: input.bookId, fiscalYearId: input.fiscalYearId,
    periodId: input.periodId, returnedAt: input.returnedAt, evidenceIds: [...input.evidenceIds].sort(),
    lines: [...input.lines].sort((left, right) => left.id.localeCompare(right.id)), postingRule: input.postingRule,
    ...(stoneReturn ? { stoneReturn } : {}),

    ...(negotiatedCredit ? { negotiatedCredit } : {}) });
  const priorVoucher = await tx.accountingLedgerVoucher.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
  if (priorVoucher) {
    const accepted = await tx.accountingCommercialCustomerInvoice.findUnique({ where: { ledgerVoucherId: priorVoucher.id } });
    if (accepted?.referenceInvoiceId === original.id && accepted.commandHash === returnCommandHash) return accepted;
    throw new AccountingCustomerTreasuryError('IDEMPOTENCY_KEY_REUSED', 'کلید تکرار برگشت برای فرمان متفاوتی استفاده شده است.', 409);
  }
  const prior = await tx.accountingCommercialCustomerInvoice.findFirst({ where: { referenceInvoiceId: original.id,
    number: input.commercialCreditNumber } });
  if (prior) {
    if (prior.commandHash === returnCommandHash) return prior;
    throw new AccountingCustomerTreasuryError('IDEMPOTENCY_KEY_REUSED', 'شماره اصلاح فروش برای فرمان متفاوتی استفاده شده است.', 409);
  }
  if (!input.lines.length || input.evidenceIds.length !== input.lines.length
    || new Set(input.evidenceIds).size !== input.evidenceIds.length
    || new Set(input.lines.map((line) => line.evidenceId)).size !== input.lines.length
    || input.lines.some((line) => !input.evidenceIds.includes(line.evidenceId))) {
    throw new AccountingCustomerTreasuryError('RETURN_LINES_REQUIRED', 'ردیف و شاهد برگشت کامل و یکتا نیست.', 400);
  }
  const termsByLineId = new Map(negotiatedCredit?.lines.map((line) => [line.lineId, line]));
  if (negotiatedCredit && (!negotiatedCredit.caseId || (stoneReturn && negotiatedCredit.caseId !== stoneReturn.caseId)
    || negotiatedCredit.agreedGrossRials < 0n || (!stoneReturn && negotiatedCredit.agreedGrossRials === 0n)
    || negotiatedCredit.lines.length !== input.lines.length || termsByLineId.size !== input.lines.length
    || new Set(input.lines.map((line) => line.id)).size !== input.lines.length
    || input.lines.some((line) => !termsByLineId.has(line.id))
    || negotiatedCredit.lines.some((line) => !/^\d+(?:\.\d+)?$/.test(line.agreedUnitRateRials)))) {
    throw new AccountingCustomerTreasuryError('NEGOTIATED_RETURN_CREDIT_INVALID', 'مبلغ توافقی و مشخصات نرخ برای همه ردیف‌های برگشت الزامی است.', 400);
  }
  const evidenceRows = await tx.shipmentQuantityEvidence.findMany({ where: { id: { in: input.evidenceIds } } });
  if (await tx.shipmentQuantityEvidence.findFirst({where:{kind:'DISPATCH_CORRECTION_POSTED',returnEvidenceId:{in:input.evidenceIds}}}))
    throw new AccountingCustomerTreasuryError('RETURN_EVIDENCE_ALREADY_CONSUMED', 'شاهد برگشت در اصلاح ارسال مصرف شده است.', 409);
  const consumed = await tx.accountingReturnEvidenceConsumption.count({ where: { evidenceId: { in: input.evidenceIds } } });
  if (consumed > 0) throw new AccountingCustomerTreasuryError('RETURN_EVIDENCE_ALREADY_CONSUMED', 'این شاهد برگشت پیش‌تر در اصلاح مالی دیگری مصرف شده است.', 409);
  const byId = new Map(evidenceRows.map((row) => [row.id, row]));
  const shares = new Map(stoneReturn?.shares.map(share => [share.id, share]));
  const dispatchRows = stoneReturn ? await tx.shipmentQuantityEvidence.findMany({
    where: { id: { in: stoneReturn.shares.map(share => share.dispatchEvidenceId) } },
  }) : [];
  const dispatchById = new Map(dispatchRows.map(row => [row.id, row]));
  if (stoneReturn && (shares.size !== input.lines.length || stoneReturn.shares.length !== shares.size)) {
    throw new AccountingCustomerTreasuryError('RETURN_LINES_REQUIRED', 'شاهد سهم‌های مرجوعی کامل و یکتا نیست.', 400);
  }
  for (const line of input.lines) {
    const evidenceRow = byId.get(line.evidenceId);
    const share = shares.get(line.id);
    const dispatch = share && dispatchById.get(share.dispatchEvidenceId);
    const common = evidenceRow && evidenceRow.contractId === original.contractId
      && evidenceRow.dispatchEvidenceId && evidenceRow.productRowId === line.productRowId
      && hasValidPersistedSalesShipmentEvidenceHash(evidenceRow);
    const valid = common && (stoneReturn
      ? evidenceRow.kind === 'EXCESS_RETURN_FINALIZED' && share && share.evidenceId === evidenceRow.id
        && share.id === evidenceRow.sourceId && share.dispatchEvidenceId === evidenceRow.dispatchEvidenceId
        && share.contractItemId === evidenceRow.contractItemId && stoneReturn.unit === evidenceRow.unit
        && exactQuantityText(evidenceRow.quantity) === line.quantity
        && (evidenceRow.metadata as Prisma.JsonObject)?.returnCaseId === stoneReturn.caseId
        && (evidenceRow.metadata as Prisma.JsonObject)?.actorId === input.actor.id
        && dispatch && hasValidPersistedSalesShipmentEvidenceHash(dispatch)
        && dispatch.contractId === evidenceRow.contractId && dispatch.contractItemId === evidenceRow.contractItemId
        && dispatch.productRowId === evidenceRow.productRowId && dispatch.unit === evidenceRow.unit
        && !excessShipmentReturnEvidenceFailure(mapPersistedEvidence(evidenceRow), mapPersistedEvidence(dispatch))
      : evidenceRow.kind === 'GUARD_RETURN_VERIFIED' && evidenceRow.quantity.toFixed(3) === line.quantity);
    if (!valid) {
      throw new AccountingCustomerTreasuryError('VERIFIED_RETURN_EVIDENCE_REQUIRED',
        stoneReturn ? 'شاهد قطعی تخصیص با ردیف اصلاح فروش سازگار نیست.' : 'شاهد تغییرناپذیر برگشت گارد با ردیف اصلاح فروش سازگار نیست.', 409);
    }
  }
  const book = await tx.accountingBook.findUnique({ where: { id: input.bookId } });
  if (!book) throw new AccountingCustomerTreasuryError('BOOK_NOT_FOUND', 'دفتر حسابداری پیدا نشد.', 404);
  const [postingRule, originalTaxInvoice] = await Promise.all([
    tx.accountingCustomerPostingRule.findUnique({ where: { id: input.postingRule.id } }),
    original.taxInvoiceId ? tx.accountingTaxInvoice.findUnique({ where: { id: original.taxInvoiceId }, include: { lines: true } }) : null,
  ]);
  if (!postingRule || postingRule.version !== input.postingRule.version || postingRule.legalEntityId !== book.legalEntityId
    || input.returnedAt < postingRule.effectiveFrom || (postingRule.effectiveTo != null && input.returnedAt > postingRule.effectiveTo)) {
    throw new AccountingCustomerTreasuryError('CUSTOMER_POSTING_RULE_REQUIRED', 'نسخه معتبر و مؤثر قاعده ثبت مشتری پیدا نشد.', 409);
  }
  if (!originalTaxInvoice) throw new AccountingCustomerTreasuryError('ORIGINAL_TAX_INVOICE_REQUIRED', 'ردیف‌های اقتصادی صورتحساب مرجع پیدا نشد.', 409);
  if (stoneReturn) {
    const voucher = await tx.accountingLedgerVoucher.findUnique({ where: { id: original.ledgerVoucherId } });
    if (!voucher || voucher.status !== 'POSTED' || voucher.bookId !== book.id || book.legalEntityId !== original.profile.legalEntityId
      || original.profile.partySourceKind !== 'CUSTOMER' || original.profile.partySourceId !== stoneReturn.customerId
      || original.referenceInvoiceId !== null || originalTaxInvoice.documentKind !== 'ORIGINAL'
      || originalTaxInvoice.commercialInvoiceId !== original.id || originalTaxInvoice.ledgerVoucherId !== voucher.id) {
      throw new AccountingCustomerTreasuryError('ORIGINAL_TAX_INVOICE_REQUIRED', 'زنجیره صورتحساب مرجع و دفتر ثبت مرجوعی معتبر نیست.', 409);
    }
  }
  const withdrawn = (await tx.projectReturnCreditReversal.findMany()).map(row => row.creditInvoiceId);
  const priorReturned = await tx.accountingReturnEvidenceConsumption.groupBy({ by: ['originalLineId'],
    where: { originalInvoiceId: original.id, creditInvoiceId: { notIn: withdrawn } }, _sum: { quantity: true } });
  const returnedByLine = new Map(priorReturned.map(row => [row.originalLineId, row._sum.quantity?.toFixed() ?? '0']));
  const cumulativeByLine = new Map(returnedByLine);
  const proportionalWholeRials = (amount: Prisma.Decimal, returned: string, originalQuantity: Prisma.Decimal) => {
    const result = amount.mul(new Prisma.Decimal(returned)).div(originalQuantity);
    if (!result.isInteger()) throw new AccountingCustomerTreasuryError('RETURN_AMOUNT_NOT_WHOLE_RIAL', 'سهم مبلغ برگشت به ریال کامل تبدیل نمی‌شود.', 409);
    return BigInt(result.toFixed(0));
  };
  const derivedLines = input.lines.map((line) => {
    const source = originalTaxInvoice.lines.find((item) => item.sourceLineId === line.originalLineId
      && item.productRowId === line.productRowId);
    if (!source || source.quantity.lte(0) || new Prisma.Decimal(line.quantity).lte(0)
      || new Prisma.Decimal(line.quantity).gt(source.quantity)) {
      throw new AccountingCustomerTreasuryError('RETURN_EXCEEDS_ORIGINAL_LINE', 'کمیت برگشت با ردیف صورتحساب مرجع سازگار نیست.', 409);
    }
    let amounts: { netRials: bigint; taxRials: bigint; costRials: bigint };
    const prior = cumulativeByLine.get(line.originalLineId) ?? '0';
    if (stoneReturn) {
      try {
        amounts = allocateOriginalReturnAmounts({
          quantity: source.quantity.toFixed(), netRials: source.rawBaseAmount.toFixed(),
          taxRials: source.roundedTaxRials.toFixed(), costRials: source.costRials.toFixed(),
        }, prior, line.quantity);
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        throw new AccountingCustomerTreasuryError('RETURN_EXCEEDS_ORIGINAL_LINE', 'جمع برگشت‌ها از کمیت ردیف صورتحساب مرجع بیشتر است.', 409);
      }
      cumulativeByLine.set(line.originalLineId, formatExactQuantityAtoms(parseExactQuantityAtoms(prior) + parseExactQuantityAtoms(line.quantity)));
    } else {
      amounts = {
        netRials: proportionalWholeRials(source.rawBaseAmount, line.quantity, source.quantity),
        taxRials: proportionalWholeRials(source.roundedTaxRials, line.quantity, source.quantity),
        costRials: proportionalWholeRials(source.costRials, line.quantity, source.quantity),
      };
    }
    const { netRials, taxRials, costRials } = amounts;
    const terms = termsByLineId.get(line.id);
    if (line.netRials !== netRials || line.taxRials !== taxRials || line.costRials !== costRials
      || line.taxRule.id !== source.taxRuleId || line.taxRule.version !== source.taxRuleVersion
      || line.taxRule.citation !== source.citation || line.taxRule.exempt !== source.exempt
      || (stoneReturn && shares.get(line.id)?.originalTaxLineId !== source.id)
      || ((stoneReturn || terms) && line.taxRule.rateBasisPoints !== (source.allocationEvidence as Prisma.JsonObject)?.rateBasisPoints)) {
      throw new AccountingCustomerTreasuryError('RETURN_ECONOMICS_MISMATCH', 'مبالغ برگشت باید دقیقاً از ردیف صورتحساب مرجع مشتق شوند.', 409);
    }
    if (!stoneReturn && terms && !terms.rateDifferenceReason && stoneReturnRatesDiffer(terms.agreedUnitRateRials, [{
      originalInvoicedQuantity: source.quantity.toFixed(), originalLineNetRials: source.rawBaseAmount.toFixed(),
    }])) {
      throw new AccountingCustomerTreasuryError('NEGOTIATED_RETURN_RATE_REASON_REQUIRED', 'دلیل تفاوت نرخ توافقی با نرخ خالص فروش اولیه الزامی است.', 400);
    }
    const taxProvenance = stoneReturn ? calculateStoneReturnTaxProvenance({
      quantity: source.quantity.toFixed(), rawBaseAmount: source.rawBaseAmount.toFixed(),
      recordedRawTaxAmount: source.rawTaxAmount.toFixed(), roundedTaxRials: source.roundedTaxRials.toFixed(),
      rateBasisPoints: line.taxRule.rateBasisPoints, exempt: source.exempt,
    }, prior, line.quantity) : null;
    return { ...line, netRials, taxRials, costRials, originalTaxLineId: source.id, ...(taxProvenance && { taxProvenance }) };
  });
  for (const line of stoneReturn ? [] : derivedLines) {
    const source = originalTaxInvoice.lines.find((item) => item.sourceLineId === line.originalLineId)!;
    const priorQuantity = priorReturned.find((item) => item.originalLineId === line.originalLineId)?._sum.quantity ?? new Prisma.Decimal(0);
    const currentQuantity = derivedLines.filter((item) => item.originalLineId === line.originalLineId)
      .reduce((total, item) => total.add(item.quantity), new Prisma.Decimal(0));
    if (new Prisma.Decimal(priorQuantity).add(currentQuantity).gt(source.quantity)) {
      throw new AccountingCustomerTreasuryError('RETURN_EXCEEDS_ORIGINAL_LINE', 'جمع برگشت‌ها از کمیت ردیف صورتحساب مرجع بیشتر است.', 409);
    }
  }
  const netRials = derivedLines.reduce((total, line) => total + line.netRials, 0n);
  const taxRials = derivedLines.reduce((total, line) => total + line.taxRials, 0n);
  const costRials = derivedLines.reduce((total, line) => total + line.costRials, 0n);
  const priorCredits = await tx.accountingCommercialCustomerInvoice.aggregate({ where: { referenceInvoiceId: original.id, id: { notIn: withdrawn },
    status: 'CREDIT_NOTE' }, _sum: { grossRials: true } });
  const standardGrossRials = netRials + taxRials;
  if (toBigInt(priorCredits._sum.grossRials ?? 0) + standardGrossRials > toBigInt(original.grossRials)) {
    throw new AccountingCustomerTreasuryError('RETURN_EXCEEDS_INVOICE', 'جمع برگشت‌ها از صورتحساب مرجع بیشتر است.', 409);
  }
  // Stone returns carry their net terms from the validated posting context.
  // The direct guard recognition route has no price editor and must apply the same share here.
  const grossCredit = negotiatedCredit?.agreedGrossRials ?? standardGrossRials;
  const returnDiscount = stoneReturn ? undefined : await invoiceReturnDiscount(tx, original.id,
    grossCredit, 0n, 'guard:' + input.idempotencyKey);
  const customerCreditRials = grossCredit - BigInt(returnDiscount?.shareRials ?? '0');
  const commercialDifferenceRials = customerCreditRials - standardGrossRials;
  if (negotiatedCredit && (standardGrossRials + costRials + (commercialDifferenceRials > 0n ? commercialDifferenceRials : 0n)) >= 10n ** 20n) {
    throw new AccountingCustomerTreasuryError('NEGOTIATED_RETURN_CREDIT_INVALID', 'جمع سند برگشت از ظرفیت مبلغ سند حسابداری بیشتر است.', 400);
  }
  const negotiatedEvidence = negotiatedCredit && {
    caseId: negotiatedCredit.caseId, originalInvoiceId: original.id, originalTaxInvoiceId: originalTaxInvoice.id,
    agreedGrossRials: customerCreditRials, standardGrossRials, commercialDifferenceRials,
    lines: derivedLines.map((line) => ({
      ...termsByLineId.get(line.id), originalLineId: line.originalLineId, originalTaxLineId: line.originalTaxLineId,
      returnEvidenceId: line.evidenceId, quantity: line.quantity, netRials: line.netRials, taxRials: line.taxRials,
      costRials: line.costRials, taxRule: line.taxRule,
    })),
  };
  const payload = { ...(returnDiscount && { returnDiscount }), originalInvoiceId: original.id, evidence: evidenceRows.map((row) => ({ id: row.id,
    sourceType: row.sourceType, sourceId: row.sourceId, sourceVersion: row.sourceVersion, integrityHash: row.integrityHash })),
    ...(stoneReturn ? { stoneReturn, originalTaxInvoiceId: originalTaxInvoice.id, originalAmounts: derivedLines } : {}),
    ...(negotiatedEvidence ? { negotiatedCredit: negotiatedEvidence } : {}) };
  const evidenceType = stoneReturn ? 'EXCESS_RETURN_FINALIZED' : 'VERIFIED_CUSTOMER_RETURN';
  const evidence = lineEvidence(evidenceType, input.idempotencyKey, 1, payload);
  const app = ledgerApp(tx, stoneReturn?.finalizedAt ?? new Date());
  const draft = await app.createManualDraft({ bookId: input.bookId, fiscalYearId: input.fiscalYearId, periodId: input.periodId,
    idempotencyKey: input.idempotencyKey, correlationId: input.correlationId, description: `برگشت از فروش ${original.number}`,
    documentDate: input.returnedAt, occurredAt: input.returnedAt,
    source: { type: evidenceType, id: input.idempotencyKey, version: 1, payload, hash: hashAccountingEvidence(payload) },
    actor: input.actor, lines: [
      ...(!stoneReturn || netRials > 0n ? [
        ledgerLine({ accountId: postingRule.revenueAccountId, debitRials: netRials, evidence, description: 'برگشت درآمد فروش' }),
      ] : []),
      ...(taxRials > 0n ? [ledgerLine({ accountId: postingRule.outputTaxAccountId, debitRials: taxRials, evidence, description: 'برگشت مالیات فروش' })] : []),
      // The existing revenue account carries the separately evidenced commercial adjustment in the same voucher.
      ...(negotiatedEvidence && commercialDifferenceRials !== 0n ? [ledgerLine({
        accountId: postingRule.revenueAccountId,
        ...(commercialDifferenceRials > 0n ? { debitRials: commercialDifferenceRials } : { creditRials: -commercialDifferenceRials }),
        evidence: lineEvidence('CUSTOMER_RETURN_COMMERCIAL_DIFFERENCE', input.idempotencyKey, 1, negotiatedEvidence),
        description: 'اختلاف مبلغ توافقی برگشت با مبلغ مرجع',
      })] : []),
      ...(returnDiscount && !negotiatedEvidence && commercialDifferenceRials < 0n ? [
        ledgerLine({ accountId: postingRule.revenueAccountId, creditRials: -commercialDifferenceRials,
          evidence, description: 'سهم تخفیف تسویه در برگشت فروش' }),
      ] : []),
      ...(customerCreditRials > 0n ? [
        ledgerLine({ accountId: postingRule.receivableAccountId, creditRials: customerCreditRials,
          partyId: original.profile.accountingPartyId, evidence, description: 'بستانکاری مشتری بابت برگشت' }),
      ] : []),
      ...(costRials > 0n ? [ledgerLine({ accountId: postingRule.inventoryAccountId, debitRials: costRials, evidence, description: 'بازگشت موجودی تأییدشده' }),
        ledgerLine({ accountId: postingRule.costAccountId, creditRials: costRials, evidence, description: 'برگشت بهای تمام‌شده' })] : []),
    ] });
  const voucher = await app.postVoucher({ voucherId: draft.id, actor: input.actor, reason: 'ثبت اصلاح مالی پس از شاهد قطعی برگشت' });
  const invoiceId = `customer-credit-${randomUUID()}`;
  const taxInvoiceId = `tax-return-${randomUUID()}`;
  const taxChannel = await tx.accountingTaxSubmissionChannel.findFirst({ where: { legalEntityId: book.legalEntityId,
    effectiveFrom: { lte: input.returnedAt }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: input.returnedAt } }], healthStatus: 'ACTIVE' },
    orderBy: { effectiveFrom: 'desc' } });
  await tx.accountingTaxInvoice.create({ data: { id: taxInvoiceId, commercialInvoiceId: invoiceId, ledgerVoucherId: voucher.id,
    internalSerial: `tax-return-${randomUUID()}`, referenceTaxInvoiceId: original.taxInvoiceId, documentKind: 'RETURN',
    protocolVersion: 'TAXPAYER-V1', netRials: netRials.toString(), taxRials: taxRials.toString(), status: 'QUEUED', issuedAt: input.returnedAt,
    lines: { create: derivedLines.map((line) => ({ sourceLineId: line.id, productRowId: line.productRowId,
      quantity: line.quantity, costRials: line.costRials.toString(), taxRuleId: line.taxRule.id,
      taxRuleVersion: line.taxRule.version, citation: line.taxRule.citation,
      rawBaseAmount: line.taxProvenance?.rawBaseAmount ?? line.netRials.toString(),
      rawTaxAmount: line.taxProvenance?.rawTaxAmount ?? `${line.taxRials}.00000000`,
      roundedTaxRials: line.taxRials.toString(), exempt: line.taxRule.exempt,
      allocationEvidence: json({ returnEvidenceId: line.evidenceId, rateBasisPoints: line.taxRule.rateBasisPoints,
        ...(line.taxProvenance && { returnRounding: line.taxProvenance.allocation }),
        ...(stoneReturn || negotiatedCredit ? { originalLineId: line.originalLineId, originalTaxLineId: line.originalTaxLineId } : {}),
      }) })) } } });
  const credit = await tx.accountingCommercialCustomerInvoice.create({ data: { id: invoiceId, profileId: original.profileId,
    referenceInvoiceId: original.id, contractId: original.contractId, contractVersion: original.contractVersion,
    number: input.commercialCreditNumber, ledgerVoucherId: voucher.id, taxInvoiceId, controlPolicyId: original.controlPolicyId,
    controlPolicyVersion: original.controlPolicyVersion, controlEvidenceType: stoneReturn ? 'EXCESS_RETURN_FINALIZED' : 'GUARD_RETURN_VERIFIED',
    controlEvidenceId: input.evidenceIds.join(','), controlEvidenceVersion: 1,
    controlEvidenceHash: hashCustomerTreasuryEvidence(payload), commandHash: returnCommandHash,
    netRials: netRials.toString(), taxRials: taxRials.toString(),
    grossRials: standardGrossRials.toString(), issuedAt: input.returnedAt, dueAt: input.returnedAt, status: 'CREDIT_NOTE' } });
  await tx.accountingReturnEvidenceConsumption.createMany({ data: derivedLines.map((line) => ({ evidenceId: line.evidenceId,
    creditInvoiceId: credit.id, originalInvoiceId: original.id, originalLineId: line.originalLineId,
    productRowId: line.productRowId, quantity: line.quantity })) });
  if (customerCreditRials > 0n) {
    await tx.accountingCustomerOpenItem.create({ data: { profileId: original.profileId, invoiceId: credit.id,
      contractId: original.contractId, kind: 'CREDIT', originalRials: customerCreditRials.toString(), dueAt: input.returnedAt,
      postedAt: voucher.postedAt! } });
  }
  const payloadHash = hashCustomerTreasuryEvidence({ taxInvoiceId, originalTaxInvoiceId: original.taxInvoiceId, netRials, taxRials });
  await tx.accountingTaxOutboxMessage.create({ data: { taxInvoiceId, channelId: taxChannel?.id, payloadHash,
    protocolVersion: 'TAXPAYER-V1', requestIdentity: `tax-request-${taxInvoiceId}`,
    status: taxChannel ? 'PENDING' : 'NEEDS_CHANNEL', availableAt: new Date() } });
  return credit;
};

export const recognizeCustomerReturnPrisma = (database: PrismaClient, input: CustomerReturnRecognitionInput) =>
  customerTransaction(database, (tx) => recognizeCustomerReturnWithin(tx, input));

type CustomerReceiptInput = {
  profileId: string; contractId?: string; bookId: string; fiscalYearId: string; periodId: string; amountRials: bigint;
  occurredAt: Date; financialAccountId: string; bankAccountLedgerId: string; customerAdvanceLedgerId: string;
  source: { type: string; id: string; version: number; payload: unknown }; idempotencyKey: string; correlationId: string;
  actor: CustomerTreasuryActor;
  componentKind?: 'BANK' | 'CASH' | 'CARD' | 'CHECK'; receiptGroupId?: string; checkInstrumentId?: string;
};
export const recordCustomerReceiptPrisma = (database: Database, input: CustomerReceiptInput) =>
  customerTransaction(database, async tx => {
    const profile=await tx.accountingCustomerProfile.findUnique({where:{id:input.profileId}});
    if (profile?.partySourceKind==='PARTNER') {
      await partnerOwner(tx,profile.partySourceId,{actorId:input.actor.id,write:true});
      if (input.contractId) throw new AccountingCustomerTreasuryError('PARTNER_DESIGNATION_REQUIRED','تخصیص همکار فقط به رکورد فروش داخلی مجاز است.',409);
    }
    return writeCustomerReceiptWithin(tx, input);
  });

export const recordSingleCustomerChequeReceiptPrisma = async (tx: Prisma.TransactionClient,
  prepare: () => Promise<Omit<CustomerReceiptInput, 'componentKind' | 'receiptGroupId'> & { checkInstrumentId: string }>) => {
  assertCustomerFinanceTransaction(tx);
  const input = await prepare();
  return writeCustomerReceiptWithin(tx, { ...input, componentKind: 'CHECK', receiptGroupId: undefined }, input.bankAccountLedgerId);
};

export function requireReceiptAccountKind(method: NonNullable<CustomerReceiptInput['componentKind']>, kind: string | undefined) {
  if (method === 'CHECK') return;
  if (kind !== (method === 'CASH' ? 'CASH' : 'BANK')) {
    throw new AccountingCustomerTreasuryError('FINANCIAL_ACCOUNT_INVALID',
      method === 'CASH' ? 'برای دریافت نقدی صندوق را انتخاب کنید.' : 'برای واریز یا کارت‌خوان حساب بانکی را انتخاب کنید.', 409);
  }
}

const writeCustomerReceiptWithin = async (tx: Prisma.TransactionClient, input: CustomerReceiptInput, sourceAssetLedgerId?: string) => {
  if (input.amountRials <= 0n) throw new AccountingCustomerTreasuryError('INVALID_RECEIPT_AMOUNT', 'مبلغ دریافت باید بیشتر از صفر باشد.', 400);
  const prior = await tx.accountingTreasuryTransaction.findUnique({ where: { idempotencyKey: input.idempotencyKey }, include: { profile: true } });
  const sourceHash = hashCustomerTreasuryEvidence(input.source.payload);
  const witnessKind = input.source.type === 'CASH_RECEIPT' ? 'CASH' : input.source.type === 'BANK_RECEIPT' ? 'BANK' : undefined;
  const componentKind = input.componentKind ?? witnessKind ?? 'BANK';
  if (prior) {
    const priorVoucher = prior.postedVoucherId
      ? await tx.accountingLedgerVoucher.findUnique({ where: { id: prior.postedVoucherId }, include: { lines: true } }) : null;
    const sameCommand = prior.profileId === input.profileId && prior.contractId === (input.contractId ?? null)
      && prior.financialAccountId === input.financialAccountId && toBigInt(prior.amountRials) === input.amountRials
      && prior.sourceType === input.source.type && prior.sourceId === input.source.id
      && prior.sourceVersion === input.source.version && prior.sourceHash === sourceHash
      && prior.occurredAt.getTime() === input.occurredAt.getTime()
      && (prior.componentKind === componentKind
        // Older direct cash witnesses were stored as BANK. Retry the original command without reclassifying it.
        || (!input.componentKind && witnessKind === 'CASH' && prior.componentKind === 'BANK'))
      && prior.receiptGroupId === (input.receiptGroupId ?? null)
      && prior.checkInstrumentId === (input.checkInstrumentId ?? null)
      && prior.sourceAssetLedgerId === (sourceAssetLedgerId ?? null)
      && priorVoucher?.bookId === input.bookId && priorVoucher.fiscalYearId === input.fiscalYearId
      && priorVoucher.periodId === input.periodId && priorVoucher.documentDate.getTime() === input.occurredAt.getTime()
      && priorVoucher.lines.some((line) => line.accountId === input.bankAccountLedgerId
        && (input.componentKind === 'CHECK' ? line.partyId === prior.profile?.accountingPartyId : line.financialAccountId === input.financialAccountId))
      && priorVoucher.lines.some((line) => line.accountId === input.customerAdvanceLedgerId);
    if (!sameCommand) throw new AccountingCustomerTreasuryError('IDEMPOTENCY_KEY_REUSED', 'کلید تکرار دریافت برای فرمان متفاوتی استفاده شده است.', 409);
    return prior;
  }
  const profile = await tx.accountingCustomerProfile.findUnique({ where: { id: input.profileId } });
  if (!profile) throw new AccountingCustomerTreasuryError('CUSTOMER_PROFILE_NOT_FOUND', 'حساب مالی مشتری پیدا نشد.', 404);
  if ((witnessKind && componentKind !== witnessKind) || !['BANK', 'CASH', 'CARD', 'CHECK'].includes(componentKind)) {
    throw new AccountingCustomerTreasuryError('FINANCIAL_ACCOUNT_INVALID', 'روش دریافت با نوع شاهد منطبق نیست.', 409);
  }
  if (componentKind !== 'CHECK') {
    const financial = await tx.accountingFinancialAccount.findUnique({ where: { id: input.financialAccountId } });
    requireReceiptAccountKind(componentKind, financial?.kind);
    if (!financial || financial.legalEntityId !== profile.legalEntityId || financial.currency !== 'IRR'
      || financial.activeFrom > input.occurredAt || (financial.activeTo && financial.activeTo < input.occurredAt))
      throw new AccountingCustomerTreasuryError('FINANCIAL_ACCOUNT_INVALID', 'حساب دریافت وجه در تاریخ عملیات معتبر نیست.', 409);
  } else {
    const check = input.checkInstrumentId ? await tx.accountingCheckInstrument.findUnique({ where: { id: input.checkInstrumentId } }) : null;
    if (!check || check.profileId !== profile.id || check.legalEntityId !== profile.legalEntityId || toBigInt(check.amountRials) !== input.amountRials
      || check.status !== 'RECEIVED' || input.source.type !== 'CHECK_INSTRUMENT' || input.source.id !== check.id) throw new AccountingCustomerTreasuryError('RECEIPT_CHECK_INVALID', 'ابزار چکی با دریافت و مشتری منطبق نیست.', 409);
  }
  const evidence = lineEvidence(input.source.type, input.source.id, input.source.version, input.source.payload);
  const app = ledgerApp(tx, new Date());
  const draft = await app.createManualDraft({ bookId: input.bookId, fiscalYearId: input.fiscalYearId, periodId: input.periodId,
    idempotencyKey: `ledger-${input.idempotencyKey}`, correlationId: input.correlationId, description: 'دریافت از مشتری و ثبت بستانکاری تخصیص‌نیافته',
    documentDate: input.occurredAt, occurredAt: input.occurredAt, source: { ...input.source, hash: sourceHash }, actor: input.actor, lines: [
      ledgerLine({ accountId: input.bankAccountLedgerId, debitRials: input.amountRials,
        ...(input.componentKind === 'CHECK' ? { partyId: profile.accountingPartyId } : { financialAccountId: input.financialAccountId }), evidence, description: input.componentKind === 'CHECK' ? 'دریافت ابزار چکی مشتری' : 'ورود وجه به حساب مالی' }),
      ledgerLine({ accountId: input.customerAdvanceLedgerId, creditRials: input.amountRials, partyId: profile.accountingPartyId, evidence, description: 'بستانکاری تخصیص‌نیافته مشتری' }),
    ] });
  const voucher = await app.postVoucher({ voucherId: draft.id, actor: input.actor, reason: 'ثبت قطعی دریافت مشتری' });
  return tx.accountingTreasuryTransaction.create({ data: { profileId: profile.id, contractId: input.contractId,
    financialAccountId: input.financialAccountId, kind: 'CUSTOMER_RECEIPT', direction: 'INBOUND', amountRials: input.amountRials.toString(),
    componentKind, receiptGroupId: input.receiptGroupId, checkInstrumentId: input.checkInstrumentId,
    sourceAssetLedgerId,
    idempotencyKey: input.idempotencyKey, sourceType: input.source.type, sourceId: input.source.id, sourceVersion: input.source.version,
    sourceHash, occurredAt: input.occurredAt, postedVoucherId: voucher.id, createdBy: input.actor.id } });
};

export const recordInternalTreasuryTransferPrisma = async (database: PrismaClient, input: {
  fromFinancialAccountId: string; toFinancialAccountId: string; fromLedgerAccountId: string; toLedgerAccountId: string;
  bookId: string; fiscalYearId: string; periodId: string; amountRials: bigint; occurredAt: Date;
  idempotencyKey: string; correlationId: string; actor: CustomerTreasuryActor;
}) => database.$transaction(async (tx) => {
  if (input.amountRials <= 0n || input.fromFinancialAccountId === input.toFinancialAccountId) {
    throw new AccountingCustomerTreasuryError('INVALID_INTERNAL_TRANSFER', 'انتقال داخلی باید مثبت و میان دو حساب مالی متفاوت باشد.', 400);
  }
  const payload = { fromFinancialAccountId: input.fromFinancialAccountId, toFinancialAccountId: input.toFinancialAccountId,
    fromLedgerAccountId: input.fromLedgerAccountId, toLedgerAccountId: input.toLedgerAccountId,
    bookId: input.bookId, fiscalYearId: input.fiscalYearId, periodId: input.periodId,
    amountRials: input.amountRials, occurredAt: input.occurredAt };
  const sourceHash = hashCustomerTreasuryEvidence(payload);
  const prior = await tx.accountingTreasuryTransaction.findUnique({ where: { idempotencyKey: `${input.idempotencyKey}:out` } });
  if (prior) {
    const pair = await tx.accountingTreasuryTransaction.findMany({
      where: { sourceType: 'INTERNAL_TRANSFER', sourceId: input.idempotencyKey }, orderBy: { direction: 'asc' },
    });
    const sameCommand = pair.length === 2 && pair.every((item) => item.sourceHash === sourceHash
      && toBigInt(item.amountRials) === input.amountRials && item.occurredAt.getTime() === input.occurredAt.getTime())
      && pair.some((item) => item.direction === 'OUTBOUND' && item.financialAccountId === input.fromFinancialAccountId)
      && pair.some((item) => item.direction === 'INBOUND' && item.financialAccountId === input.toFinancialAccountId);
    if (!sameCommand) throw new AccountingCustomerTreasuryError('IDEMPOTENCY_KEY_REUSED', 'کلید تکرار انتقال داخلی برای فرمان متفاوتی استفاده شده است.', 409);
    return pair;
  }
  const [book, fromFinancial, toFinancial] = await Promise.all([
    tx.accountingBook.findUnique({ where: { id: input.bookId } }),
    tx.accountingFinancialAccount.findUnique({ where: { id: input.fromFinancialAccountId } }),
    tx.accountingFinancialAccount.findUnique({ where: { id: input.toFinancialAccountId } }),
  ]);
  if (!book || !fromFinancial || !toFinancial || fromFinancial.legalEntityId !== book.legalEntityId
    || toFinancial.legalEntityId !== book.legalEntityId) throw new AccountingCustomerTreasuryError('INTERNAL_TRANSFER_ENTITY_MISMATCH', 'دو حساب مالی انتقال باید به واحد گزارشگر دفتر تعلق داشته باشند.', 409);
  const evidence = lineEvidence('INTERNAL_TRANSFER', input.idempotencyKey, 1, payload);
  const app = ledgerApp(tx, new Date());
  const draft = await app.createManualDraft({ bookId: input.bookId, fiscalYearId: input.fiscalYearId, periodId: input.periodId,
    idempotencyKey: `ledger-${input.idempotencyKey}`, correlationId: input.correlationId, description: 'انتقال داخلی میان حساب‌های مالی',
    documentDate: input.occurredAt, occurredAt: input.occurredAt,
    source: { type: evidence.type, id: evidence.id, version: evidence.version, payload, hash: evidence.hash }, actor: input.actor, lines: [
      ledgerLine({ accountId: input.toLedgerAccountId, debitRials: input.amountRials, financialAccountId: toFinancial.id, evidence, description: 'ورود انتقال داخلی' }),
      ledgerLine({ accountId: input.fromLedgerAccountId, creditRials: input.amountRials, financialAccountId: fromFinancial.id, evidence, description: 'خروج انتقال داخلی' }),
    ] });
  const voucher = await app.postVoucher({ voucherId: draft.id, actor: input.actor, reason: 'ثبت انتقال داخلی بدون طبقه‌بندی جریان نقد خارجی' });
  await tx.accountingTreasuryTransaction.createMany({ data: [
    { financialAccountId: fromFinancial.id, kind: 'INTERNAL_TRANSFER', direction: 'OUTBOUND', amountRials: input.amountRials.toString(),
      idempotencyKey: `${input.idempotencyKey}:out`, sourceType: 'INTERNAL_TRANSFER', sourceId: input.idempotencyKey,
      sourceVersion: 1, sourceHash, occurredAt: input.occurredAt, postedVoucherId: voucher.id, createdBy: input.actor.id },
    { financialAccountId: toFinancial.id, kind: 'INTERNAL_TRANSFER', direction: 'INBOUND', amountRials: input.amountRials.toString(),
      idempotencyKey: `${input.idempotencyKey}:in`, sourceType: 'INTERNAL_TRANSFER', sourceId: input.idempotencyKey,
      sourceVersion: 2, sourceHash, occurredAt: input.occurredAt, postedVoucherId: voucher.id, createdBy: input.actor.id },
  ] });
  return tx.accountingTreasuryTransaction.findMany({ where: { sourceType: 'INTERNAL_TRANSFER', sourceId: input.idempotencyKey }, orderBy: { direction: 'asc' } });
}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });

export async function lockCustomerReceiptWithin(tx: Prisma.TransactionClient, receiptId: string) {
  const source = await tx.accountingTreasuryTransaction.findUnique({
    where: { id: receiptId },
    select: { profile: { select: { partySourceId: true } } },
  });
  if (source?.profile) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`customer-account:${source.profile.partySourceId}`}))`;
  }
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${receiptId}))`;
  return source?.profile?.partySourceId;
}


export const allocateCustomerReceiptPrisma = async (database: Database, input: {
  treasuryTransactionId: string; allocations: Array<{ openItemId: string; amountRials: bigint }>;
  sourcePlanHash?: string;
  parentCommandKey?: string;
  bookId: string; fiscalYearId: string; periodId: string; customerAdvanceLedgerId: string; receivableLedgerId: string;
  documentDate: Date; reason?: string; reference?: string; idempotencyKey: string; correlationId: string; actor: CustomerTreasuryActor;
}, allocationId?: string) => customerTransaction(database, async (tx) => {
  const lockedCustomer = await lockCustomerReceiptWithin(tx, input.treasuryTransactionId);
  const receipt = await tx.accountingTreasuryTransaction.findUnique({ where: { id: input.treasuryTransactionId }, include: {
    allocations: { where: { reversesId: null, reversedById: null }, include: { lines: true } }, profile: true,
    adjustments: { include: { ledgerVoucher: true } }, checkInstrument: true, sourceResolution: true,
  } });
  if (!receipt || receipt.kind !== 'CUSTOMER_RECEIPT' || !receipt.profile || receipt.profile.partySourceId !== lockedCustomer) {
    throw new AccountingCustomerTreasuryError('RECEIPT_NOT_FOUND', 'دریافت مشتری پیدا نشد.', 404);
  }
  if (receipt.profile.partySourceKind==='PARTNER' && !allocationId) await partnerOwner(tx,receipt.profile.partySourceId,{actorId:input.actor.id,write:true});
  await lockSettlementContracts(tx, input.allocations.map(item => item.openItemId));
  const payload = { treasuryTransactionId: receipt.id, ...(input.sourcePlanHash ? { sourcePlanHash: input.sourcePlanHash } : {}),
    allocations: [...input.allocations].map((item) => ({ openItemId: item.openItemId, amountRials: item.amountRials }))
      .sort((left, right) => left.openItemId.localeCompare(right.openItemId)),
    bookId: input.bookId, fiscalYearId: input.fiscalYearId, periodId: input.periodId,
    customerAdvanceLedgerId: input.customerAdvanceLedgerId, receivableLedgerId: input.receivableLedgerId,
    documentDate: input.documentDate, ...(input.reason ? { reason: input.reason.trim(), reference: input.reference?.trim() } : {}) };
  const prior = await tx.accountingSettlementAllocation.findUnique({ where: { idempotencyKey: input.idempotencyKey },
    include: { lines: true } });
  if (prior) {
    const priorVoucher = prior.ledgerVoucherId
      ? await tx.accountingLedgerVoucher.findUnique({ where: { id: prior.ledgerVoucherId } }) : null;
    if (prior.treasuryTransactionId !== input.treasuryTransactionId
      || priorVoucher?.sourceHash !== hashAccountingEvidence(payload)) {
      throw new AccountingCustomerTreasuryError('IDEMPOTENCY_KEY_REUSED', 'کلید تکرار تخصیص برای فرمان متفاوتی استفاده شده است.', 409);
    }
    return prior;
  }
  await requireAllocationReservationWithin(tx, receipt.profile.id, input);
  const requestedTotal = input.allocations.reduce((total, item) => total + item.amountRials, 0n);
  await requireVerifiedOpeningSource(tx, receipt.profile.id, 'receipt:' + receipt.id);
  await requireCustomerConsumptionDate(tx, { receiptId: receipt.id }, input.documentDate);
  await requireCustomerReceiptSourceDate(tx, receipt, input.documentDate);
  await requireSettlementSource(tx, receipt.postedVoucherId, input.bookId, input.documentDate);
  if (receipt.adjustments.some(row => row.occurredAt > input.documentDate)) throw new AccountingCustomerTreasuryError('SETTLEMENT_SOURCE_INVALID', 'تخصیص نباید پیش از اصلاح دریافت ثبت شود.', 409);
  if (new Set(input.allocations.map(item => item.openItemId)).size !== input.allocations.length) {
    throw new AccountingCustomerTreasuryError('DUPLICATE_ALLOCATION_ITEM', 'هر بدهی فقط یک بار در تخصیص انتخاب شود.', 400);
  }
  const refunded = await customerRefundTotal(tx, receipt.id);
  const used = receipt.allocations.flatMap((item) => item.lines).reduce((total, item) => total + toBigInt(item.amountRials), 0n);
  if (receipt.sourceType === 'CHECK_INSTRUMENT' && !receipt.checkInstrumentId) throw new AccountingCustomerTreasuryError('CHECK_SOURCE_REVIEW_REQUIRED', 'منشأ و سهم دریافت چکی قدیمی باید پیش از تخصیص تطبیق شوند؛ از حدس سهم ابزار استفاده نمی‌شود.', 409);
  if (receipt.sourceResolution) throw new AccountingCustomerTreasuryError('RECEIPT_SOURCE_RESOLVED', 'این دریافت تطبیق شده است؛ یکی از ابزارهای تأییدشده آن را انتخاب کنید.', 409);
  if (receipt.componentKind === 'CHECK' && (!receipt.checkInstrument || ['BOUNCED', 'RETURNED', 'CANCELLED', 'REPLACED'].includes(receipt.checkInstrument.status))) throw new AccountingCustomerTreasuryError('CHECK_CREDIT_UNAVAILABLE', 'اعتبار ابزار چکی برای تخصیص معتبر نیست.', 409);
  if (requestedTotal <= 0n || used + requestedTotal + refunded + await designatedSourceRials(tx, { receiptId: receipt.id }) > effectiveCustomerReceiptRials(receipt)) throw new AccountingCustomerTreasuryError('RECEIPT_OVER_ALLOCATED', 'جمع تخصیص‌ها از مانده دریافت بیشتر است.', 409);
  const items = await tx.accountingCustomerOpenItem.findMany({ where: { id: { in: input.allocations.map((item) => item.openItemId) } }, include: {
    invoice: true,
    allocationLines: { where: { allocation: { reversesId: null, reversedById: null } } },
  } });
  for (const requested of input.allocations) {
    const item = items.find(({ id }) => id === requested.openItemId);
    if (!item) throw new AccountingCustomerTreasuryError('OPEN_ITEM_NOT_FOUND', 'قلم باز پیدا نشد.', 404);
    if (item.kind !== 'RECEIVABLE') throw new AccountingCustomerTreasuryError('CREDIT_ITEM_DIRECT_ALLOCATION_FORBIDDEN', 'اعتبار برگشت از فروش با دریافت تخصیص نمی‌یابد.', 409);
    if (item.profileId !== receipt.profileId) throw new AccountingCustomerTreasuryError('CROSS_CUSTOMER_ALLOCATION', 'تخصیص بین دو مشتری مجاز نیست.', 409);
    await requireSettlementSource(tx, item.invoice?.ledgerVoucherId ?? item.ledgerVoucherId, input.bookId, input.documentDate);
    const allocated = item.allocationLines.reduce((total, line) => total + toBigInt(line.amountRials), 0n);
    if (requested.amountRials <= 0n || allocated + requested.amountRials > toBigInt(item.originalRials)) throw new AccountingCustomerTreasuryError('OPEN_ITEM_OVER_ALLOCATED', 'مبلغ تخصیص از مانده قلم باز بیشتر است.', 409);
  }
  const evidence = lineEvidence('SETTLEMENT_ALLOCATION', input.idempotencyKey, 1, payload);
  const app = ledgerApp(tx, new Date());
  const draft = await app.createManualDraft({ bookId: input.bookId, fiscalYearId: input.fiscalYearId, periodId: input.periodId,
    idempotencyKey: input.idempotencyKey, correlationId: input.correlationId, description: 'تخصیص دریافت مشتری به اقلام باز',
    documentDate: input.documentDate, occurredAt: input.documentDate,
    source: { type: evidence.type, id: evidence.id, version: evidence.version, payload, hash: evidence.hash }, actor: input.actor, lines: [
      ledgerLine({ accountId: input.customerAdvanceLedgerId, debitRials: requestedTotal, partyId: receipt.profile.accountingPartyId, evidence, description: 'کاهش بستانکاری تخصیص‌نیافته' }),
      ledgerLine({ accountId: input.receivableLedgerId, creditRials: requestedTotal, partyId: receipt.profile.accountingPartyId, evidence, description: 'تسویه مطالبات مشتری' }),
    ] });
  const voucher = await app.postVoucher({ voucherId: draft.id, actor: input.actor, reason: input.reason?.trim() || 'ثبت قطعی تخصیص دریافت به مطالبات' });
  return tx.accountingSettlementAllocation.create({ data: { id: allocationId, treasuryTransactionId: receipt.id, idempotencyKey: input.idempotencyKey, ledgerVoucherId: voucher.id,
    parentCommandKey: input.parentCommandKey, sourcePlanHash: input.sourcePlanHash,
    reason: input.reason?.trim(), createdBy: input.actor.id, lines: { create: input.allocations.map((item) => ({ openItemId: item.openItemId, amountRials: item.amountRials.toString() })) } }, include: { lines: true } });
});

export const allocateCustomerCreditPrisma = async (database: Database, input: {
  creditItemId: string; allocations: Array<{ openItemId: string; amountRials: bigint }>;
  sourcePlanHash?: string;
  parentCommandKey?: string;
  bookId: string; fiscalYearId: string; periodId: string; receivableLedgerId: string;
  documentDate: Date; reason: string; reference: string; idempotencyKey: string; correlationId: string; actor: CustomerTreasuryActor;
}, allocationId?: string) => customerTransaction(database, async tx => {
  assertCustomerFinanceTransaction(tx);
  // A deferred lineage constraint rejects orphan credit allocations at commit.
  // Never return a provisional success to a caller without the confirmed parent.
  if (!input.sourcePlanHash || !input.parentCommandKey)
    throw new AccountingCustomerTreasuryError('ALLOCATION_INTENT_REQUIRED', 'تخصیص اعتبار مستقل به تأیید برنامه تخصیص نیاز دارد.', 409);
  const creditOwner = await tx.accountingCustomerOpenItem.findUnique({
    where: { id: input.creditItemId },
    select: { kind: true, profile: { select: { partySourceId: true } } },
  });
  if (!creditOwner || creditOwner.kind !== 'CREDIT') {
    throw new AccountingCustomerTreasuryError('CREDIT_NOT_FOUND', 'بستانکاری مستقل پیدا نشد.', 404);
  }
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`customer-account:${creditOwner.profile.partySourceId}`}))`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${input.creditItemId}))`;
  const credit = await tx.accountingCustomerOpenItem.findUnique({ where: { id: input.creditItemId }, include: {
    invoice: true,
    profile: true, sourceSettlements: { where: { reversesId: null, reversedById: null }, include: { lines: true } },
    allocationLines: { where: { allocation: { reversesId: null, reversedById: null } } },
  } });
  if (!credit || credit.kind !== 'CREDIT' || credit.profile.partySourceId !== creditOwner.profile.partySourceId) {
    throw new AccountingCustomerTreasuryError('CREDIT_NOT_FOUND', 'بستانکاری مستقل پیدا نشد.', 404);
  }
  await lockSettlementContracts(tx, input.allocations.map(line => line.openItemId));
  const payload = { ...input, actor: undefined, allocations: [...input.allocations].sort((a, b) => a.openItemId.localeCompare(b.openItemId)) };
  const prior = await tx.accountingSettlementAllocation.findUnique({ where: { idempotencyKey: input.idempotencyKey }, include: { lines: true } });
  if (prior) {
    const voucher = prior.ledgerVoucherId ? await tx.accountingLedgerVoucher.findUnique({ where: { id: prior.ledgerVoucherId } }) : null;
    if (prior.creditItemId !== credit.id || voucher?.sourceHash !== hashAccountingEvidence(payload)) throw new AccountingCustomerTreasuryError('IDEMPOTENCY_KEY_REUSED', 'کلید تخصیص برای اطلاعات دیگری استفاده شده است.', 409);
    return prior;
  }
  await requireAllocationReservationWithin(tx, credit.profile.id, input);
  const total = input.allocations.reduce((sum, line) => sum + line.amountRials, 0n);
  await requireVerifiedOpeningSource(tx, credit.profile.id, 'item:' + credit.id);
  await requireCustomerConsumptionDate(tx, { creditItemId: credit.id }, input.documentDate);
  await requireSettlementSource(tx, credit.invoice?.ledgerVoucherId ?? credit.ledgerVoucherId, input.bookId, input.documentDate);
  const used = credit.sourceSettlements.flatMap(allocation => allocation.lines).reduce((sum, line) => sum + toBigInt(line.amountRials), 0n)
    + credit.allocationLines.reduce((sum, line) => sum + toBigInt(line.amountRials), 0n);
  if (total <= 0n || total + used + await designatedSourceRials(tx, { creditItemId: credit.id }) > toBigInt(credit.originalRials)) throw new AccountingCustomerTreasuryError('CREDIT_OVER_ALLOCATED', 'تخصیص از مانده بستانکاری بیشتر است.', 409);
  if (new Set(input.allocations.map(line => line.openItemId)).size !== input.allocations.length) throw new AccountingCustomerTreasuryError('DUPLICATE_ALLOCATION_ITEM', 'هر بدهی فقط یک بار انتخاب شود.', 400);
  const items = await tx.accountingCustomerOpenItem.findMany({ where: { id: { in: input.allocations.map(line => line.openItemId) } }, include: {
    invoice: true,
    allocationLines: { where: { allocation: { reversesId: null, reversedById: null } } },
  } });
  for (const line of input.allocations) {
    const item = items.find(item => item.id === line.openItemId);
    const allocated = item?.allocationLines.reduce((sum, row) => sum + toBigInt(row.amountRials), 0n) ?? 0n;
    if (!item || item.kind !== 'RECEIVABLE' || item.profileId !== credit.profileId || line.amountRials <= 0n
      || allocated + line.amountRials > toBigInt(item.originalRials)) throw new AccountingCustomerTreasuryError('CREDIT_SETTLEMENT_INVALID', 'بدهی و سقف تخصیص با مشتری و اعتبار منطبق نیست.', 409);
    if (credit.sourceKind === 'DISCOUNT' && (item.sourceKind !== 'SALE' || !item.invoice || item.invoice.referenceInvoiceId
      || item.invoice.status !== 'POSTED' || item.invoice.profileId !== credit.profileId))
      throw new AccountingCustomerTreasuryError('DISCOUNT_RESTRICTED', 'تخفیف فقط به فاکتور فروش همین مشتری تخصیص می‌یابد.', 409);
    await requireSettlementSource(tx, item!.invoice?.ledgerVoucherId ?? item!.ledgerVoucherId, input.bookId, input.documentDate);
  }
  const evidence = lineEvidence('SETTLEMENT_ALLOCATION', input.idempotencyKey, 1, payload);
  const app = ledgerApp(tx, new Date());
  const draft = await app.createManualDraft({ bookId: input.bookId, fiscalYearId: input.fiscalYearId, periodId: input.periodId,
    idempotencyKey: input.idempotencyKey, correlationId: input.correlationId, description: 'تخصیص بستانکاری مستقل مشتری',
    documentDate: input.documentDate, occurredAt: input.documentDate, source: evidence, actor: input.actor,
    lines: [ledgerLine({ accountId: input.receivableLedgerId, debitRials: total, partyId: credit.profile.accountingPartyId, evidence, description: 'مصرف بستانکاری مستقل' }),
      ledgerLine({ accountId: input.receivableLedgerId, creditRials: total, partyId: credit.profile.accountingPartyId, evidence, description: 'تسویه بدهی مشتری' })] });
  const voucher = await app.postVoucher({ voucherId: draft.id, actor: input.actor, reason: input.reason });
  return tx.accountingSettlementAllocation.create({ data: { id: allocationId, creditItemId: credit.id, idempotencyKey: input.idempotencyKey,
    parentCommandKey: input.parentCommandKey, sourcePlanHash: input.sourcePlanHash,
    ledgerVoucherId: voucher.id, reason: input.reason, createdBy: input.actor.id,
    lines: { create: input.allocations.map(line => ({ openItemId: line.openItemId, amountRials: line.amountRials.toString() })) } }, include: { lines: true } });
});

export async function committedCreditAllocationIds(tx: Prisma.TransactionClient, profileId: string, allocationIds: string[]) {
  if (!allocationIds.length) return new Set<string>();
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT allocation.id FROM public.accounting_settlement_allocations AS allocation
    JOIN public.accounting_customer_allocation_intents AS intent
      ON intent."idempotencyKey" = allocation."parentCommandKey" AND intent."commandHash" = allocation."sourcePlanHash"
      AND intent."ownerId" = allocation."createdBy" AND intent.state = 'COMMITTED'
    JOIN public.accounting_customer_commands AS command
      ON command."idempotencyKey" = intent."idempotencyKey" AND command.kind = 'ALLOCATION'
      AND command."profileId" = intent."profileId" AND command."createdBy" = intent."ownerId"
      AND command."commandHash" = intent."commandHash" AND command.result = intent.result
    WHERE allocation.id IN (SELECT jsonb_array_elements_text(${JSON.stringify(allocationIds)}::jsonb))
      AND allocation."creditItemId" IS NOT NULL AND allocation."treasuryTransactionId" IS NULL
      AND intent."profileId" = ${profileId}
      AND jsonb_typeof(intent.result -> 'allocationIds') = 'array'
      AND intent.result -> 'allocationIds' @> jsonb_build_array(allocation.id)
  `;
  return new Set(rows.map(row => row.id));
}

export const reverseCustomerAllocationPrisma = async (database: Database, input: {
  projectReturnDraftId?: string; allocationId: string; reason: string; reference?: string; bookId: string; fiscalYearId: string; periodId: string;
  customerAdvanceLedgerId: string; receivableLedgerId: string; documentDate: Date;
  idempotencyKey: string; correlationId: string; actor: CustomerTreasuryActor;
}, releaseLine?: { openItemId: string; amountRials: bigint }) => customerTransaction(database, async (tx) => {
  requireCustomerReversalManager(input.actor);
  if (input.reason.trim().length < 8) throw new AccountingCustomerTreasuryError('REVERSAL_REASON_REQUIRED', 'دلیل برگشت تخصیص الزامی است.', 400);
  const source = await tx.accountingSettlementAllocation.findUnique({
    where: { id: input.allocationId },
    select: {
      transaction: { select: { profile: { select: { partySourceId: true } } } },
      creditSource: { select: { profile: { select: { partySourceId: true } } } },
    },
  });
  const lockedCustomer = (source?.transaction?.profile ?? source?.creditSource?.profile)?.partySourceId;
  if (lockedCustomer) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`customer-account:${lockedCustomer}`}))`;
  }
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${input.allocationId}))`;
  const original = await tx.accountingSettlementAllocation.findUnique({ where: { id: input.allocationId }, include: {
    lines: true, transaction: { include: { profile: true } }, creditSource: { include: { profile: true } }, reversedBy: true,
  } });
  const profile = original?.transaction?.profile ?? original?.creditSource?.profile;
  if (!original || original.reversesId || !profile || profile.partySourceId !== lockedCustomer) throw new AccountingCustomerTreasuryError('ALLOCATION_NOT_FOUND', 'تخصیص پیدا نشد.', 404);
  if (profile.partySourceKind==='PARTNER') await partnerOwner(tx,profile.partySourceId,{actorId:input.actor.id,write:true});
  if (await tx.accountingCustomerOpenItem.findFirst({ where: { id: { in: original.lines.map(row => row.openItemId) }, sourceKind: { in: ['TRANSFER_OUT', 'TRANSFER_IN_REVERSAL', 'PROJECT_RETURN_REVERSAL'] } } }))
    throw new AccountingCustomerTreasuryError('TRANSFER_REVERSAL_FORBIDDEN', 'انتقال بین مشتریان با برگشت تخصیص قابل تغییر نیست.', 409);
  if (original.creditSource?.sourceKind === 'DISCOUNT' && await tx.accountingCustomerOpenItem.findFirst({
    where: { id: { in: original.lines.map(row => row.openItemId) }, sourceKind: 'REVERSE_DISCOUNT' },
  })) throw new AccountingCustomerTreasuryError('DISCOUNT_REVERSED', 'برگشت قطعی تخفیف قابل آزادسازی نیست.', 409);
  if (original.creditSource?.sourceKind==='SETTLEMENT_DISCOUNT') throw new AccountingCustomerTreasuryError('DISCOUNT_LINKED','از برگشت تخفیف تسویه همان فاکتور استفاده کنید.');
  if (original.creditSource?.sourceKind==='DISPATCH_CORRECTION')
    throw new AccountingCustomerTreasuryError('CORRECTION_OFFSET', 'تهاتر سند اصلاحی تنها با اصلاح فاکتور قابل تغییر است.', 409);
  if (original.idempotencyKey.startsWith('project-return-offset:') &&
      (!input.projectReturnDraftId || original.parentCommandKey !== 'project-return-offset:' + input.projectReturnDraftId + ':' + original.creditItemId)) {
    throw new AccountingCustomerTreasuryError('RETURN_CORRECTION_REQUIRED', 'تهاتر مرجوعی فقط همراه اصلاح همان پرونده قابل برگشت است.', 409);
  }
  const groupedCredit = original.creditItemId !== null && original.treasuryTransactionId === null;
  if (original.creditItemId !== null || original.treasuryTransactionId === null) {
    // Admission for a new allocation is independent of the right to correct
    // an already acknowledged allocation with immutable, matching lineage.
    if (!groupedCredit || !(await committedCreditAllocationIds(tx, profile.id, [original.id])).has(original.id)) {
      throw new AccountingCustomerTreasuryError('ALLOCATION_LINEAGE_REQUIRED', 'مرجع تخصیص اعتبار تأیید نشد.', 409);
    }
    if (input.actor.profile === 'VIEWER') throw new AccountingCustomerTreasuryError('ACCOUNTING_WRITE_FORBIDDEN', 'مجوز ثبت عملیات مالی ندارید.', 403);
  }
  if (original.transaction && original.transaction.kind !== 'CUSTOMER_RECEIPT') throw new AccountingCustomerTreasuryError('REFUND_REVERSAL_REQUIRES_CORRECTION', 'اصلاح استرداد باید همراه با برگشت سند پرداخت انجام شود.', 409);
  const payload = { ...(releaseLine ? { releaseLine } : {}), reversesAllocationId: original.id, reason: input.reason.trim(), ...(input.reference ? { reference: input.reference.trim() } : {}), originalLines: original.lines.map((line) => ({ openItemId: line.openItemId, amountRials: line.amountRials.toString() })) };
  const evidence = lineEvidence('SETTLEMENT_ALLOCATION_REVERSAL', original.id, 1, payload);
  // A direct treasury command supplies account IDs. Only the exact opposite
  // entries of the posted settlement may reopen this customer's debts.
  const total = original.lines.reduce((sum, line) => sum + toBigInt(line.amountRials), 0n);
  const sourceAccountId = groupedCredit ? input.receivableLedgerId : input.customerAdvanceLedgerId;
  const originalVoucher = original.ledgerVoucherId ? await tx.accountingLedgerVoucher.findUnique({
    where: { id: original.ledgerVoucherId },
    select: { lines: { select: { accountId: true, partyId: true, debitRials: true, creditRials: true } } },
  }) : null;
  if (!originalVoucher || originalVoucher.lines.length !== 2 || total <= 0n
    || !originalVoucher.lines.every(line => line.partyId === profile.accountingPartyId)
    || !originalVoucher.lines.some(line => line.accountId === sourceAccountId && toBigInt(line.debitRials) === total)
    || !originalVoucher.lines.some(line => line.accountId === input.receivableLedgerId && toBigInt(line.creditRials) === total)) {
    throw new AccountingCustomerTreasuryError('ALLOCATION_REVERSAL_ACCOUNTS_CHANGED', 'حساب‌ها یا مبلغ برگشت با سند تخصیص منطبق نیست.', 409);
  }
  const groupedReceipt = original.treasuryTransactionId !== null
    && (original.parentCommandKey !== null || original.sourcePlanHash !== null);
  if (original.reversedBy && (releaseLine || groupedCredit || groupedReceipt)) {
    const voucher = original.reversedBy.ledgerVoucherId ? await tx.accountingLedgerVoucher.findUnique({
      where: { id: original.reversedBy.ledgerVoucherId },
    }) : null;
    if (original.reversedBy.idempotencyKey !== input.idempotencyKey || original.reversedBy.createdBy !== input.actor.id
      || voucher?.status !== 'POSTED' || voucher.bookId !== input.bookId || voucher.fiscalYearId !== input.fiscalYearId
      || voucher.periodId !== input.periodId || voucher.documentDate.getTime() !== input.documentDate.getTime()
      || voucher.sourceHash !== evidence.hash) {
      throw new AccountingCustomerTreasuryError('ALLOCATION_REVERSAL_CONFLICT', 'این تخصیص قبلاً با درخواست دیگری برگشت داده شده است.', 409);
    }
  }
  if (original.reversedBy) return original.reversedBy;
  await requireAllocationReservationWithin(tx, profile.id);
  if (original.transaction?.checkInstrumentId && await tx.accountingCheckInstrumentEvent.findFirst({
    where: { checkInstrumentId: original.transaction.checkInstrumentId,
      evidence: { path: ['obligationId'], not: Prisma.AnyNull } }, select: { id: true },
  })) throw new AccountingCustomerTreasuryError('CHECK_OBLIGATION_LINKED',
    'تخصیص چک برگشتی به تعهد جداگانه پیوند دارد و با برگشت ساده قابل اصلاح نیست.', 409);
  // A return refund or transfer can depend on a direct payment or a payment further
  // along its cheque replacement chain. Reversing either would free it twice.
  if (original.transaction) {
    const paidReturns = await tx.accountingCustomerOpenItem.findMany({ where: {
      profileId: profile.id, kind: 'CREDIT', invoice: { referenceInvoiceId: { not: null } },
      OR: [
        { allocationLines: { some: { allocation: { reversesId: null, reversedById: null, transaction: { kind: 'CUSTOMER_REFUND' } } } } },
        { sourceSettlements: { some: { reversesId: null, reversedById: null,
          lines: { some: { openItem: { sourceKind: 'TRANSFER_OUT' } } } } } },
      ],
    }, select: { sourceKind: true, invoice: { select: { referenceInvoiceId: true } } } });
    if (paidReturns.length) {
      const refundedInvoices = new Set(paidReturns.map(item => item.invoice!.referenceInvoiceId));
      const account = await projectCustomerAccountPrisma(tx, { profileId: profile.id, asOf: new Date() });
      const protectedItems = new Set<string>();
      const seen = new Set<string>();
      const chequeTargets = new Set(account.receipts.filter(row => row.checkInstrumentId)
        .flatMap(row => row.allocations.filter(a => !a.reversedAt).flatMap(a => a.lines.map(line => line.openItemId))));
      for (const item of account.activityItems) {
        const invoiceId = item.invoiceId ?? item.correctionInvoiceId;
        if (invoiceId && refundedInvoices.has(invoiceId) && (chequeTargets.has(item.id) ||
            paidReturns.some(row => row.sourceKind === 'PROJECT_RETURN' && row.invoice?.referenceInvoiceId === invoiceId))) protectedItems.add(item.id);
      }
      for (const itemId of protectedItems) {
        for (const source of account.receipts) {
          if (!source.checkInstrumentId || seen.has(source.id)) continue;
          if (!source.allocations.some(a => !a.reversedAt && a.lines.some(line => line.openItemId === itemId))) continue;
          seen.add(source.id);
          for (const item of account.activityItems) if (item.checkInstrumentId === source.checkInstrumentId) protectedItems.add(item.id);
        }
      }
      if (original.lines.some(line => protectedItems.has(line.openItemId)))
        throw new AccountingCustomerTreasuryError('RETURN_REFUND_LINKED', 'ابتدا استرداد یا انتقال وابسته به تسویه را تعیین تکلیف کنید.', 409);
    }
  }
  await requireSettlementSource(tx, original.ledgerVoucherId, input.bookId, input.documentDate);
  await lockSettlementContracts(tx, original.lines.map(line => line.openItemId));
  const app = ledgerApp(tx, new Date());
  const draft = await app.createManualDraft({ bookId: input.bookId, fiscalYearId: input.fiscalYearId, periodId: input.periodId,
    idempotencyKey: input.idempotencyKey, correlationId: input.correlationId, description: 'برگشت تخصیص دریافت مشتری',
    documentDate: input.documentDate, occurredAt: input.documentDate,
    source: { type: evidence.type, id: evidence.id, version: evidence.version, payload, hash: evidence.hash }, actor: input.actor, lines: [
      ledgerLine({ accountId: input.receivableLedgerId, debitRials: total, partyId: profile.accountingPartyId, evidence, description: 'بازگشایی مطالبات مشتری' }),
      ledgerLine({ accountId: sourceAccountId, creditRials: total, partyId: profile.accountingPartyId, evidence, description: 'بازگرداندن بستانکاری تخصیص‌نیافته' }),
    ] });
  const voucher = await app.postVoucher({ voucherId: draft.id, actor: input.actor, reason: input.reason.trim() });
  const reversal = await tx.accountingSettlementAllocation.create({ data: { treasuryTransactionId: original.treasuryTransactionId, creditItemId: original.creditItemId,
    reversesId: original.id, reason: input.reason.trim(), idempotencyKey: input.idempotencyKey, ledgerVoucherId: voucher.id,
    createdBy: input.actor.id, lines: { create: original.lines.map((line) => ({ openItemId: line.openItemId, amountRials: line.amountRials })) } } });
  await tx.accountingSettlementAllocation.update({ where: { id: original.id }, data: { reversedById: reversal.id } });
  return reversal;
});

export const projectCustomerAccountsPrisma = async (database: Database, input: { profileIds: string[]; asOf: Date; backingDate?: Date }) => {
  if (!input.profileIds.length) return [];
  const advances = await database.accountingCustomerAdvanceMovement.findMany({
    where: { profileId: { in: input.profileIds }, occurredAt: { lte: input.asOf }, createdAt: { lte: input.asOf } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  const sourceResolutions = await database.accountingCustomerReceiptResolution.findMany({ where: { receipt: { profileId: { in: input.profileIds } }, createdAt: { lte: input.asOf }, occurredAt: { lte: input.asOf } } });
  const resolvedIds = new Set(sourceResolutions.map(row => row.receiptId));
  const reviews = await database.accountingCustomerOpeningReview.findMany({ where: { profileId: { in: input.profileIds }, createdAt: { lte: input.asOf } } });
  const confirmations = reviews.length ? await database.accountingCustomerCommand.findMany({ where: {
    profileId: { in: input.profileIds }, kind: usageKind, createdAt: { lte: input.asOf },
  }, select: { result: true } }) : [];
  const attributions = await database.accountingCustomerOpeningAttribution.findMany({ where: { openingReviewId: { in: reviews.map(row => row.id) }, createdAt: { lte: input.asOf } }, orderBy: { sequence: 'desc' } });
  const [profiles, allItems, allReceipts, allRefunds] = await Promise.all([
    database.accountingCustomerProfile.findMany({ where: { id: { in: input.profileIds } } }),
    database.accountingCustomerOpenItem.findMany({ where: { profileId: { in: input.profileIds }, postedAt: { lte: input.asOf } }, include: {
      invoice: true, allocationLines: { where: { createdAt: { lte: input.asOf }, allocation: { reversesId: null } },
        include: { allocation: { include: { reversedBy: true } } } },
      sourceSettlements: { where: { reversesId: null, createdAt: { lte: input.asOf } }, include: { lines: true, reversedBy: true } },
    }, orderBy: { dueAt: 'asc' } }),
    database.accountingTreasuryTransaction.findMany({ where: { profileId: { in: input.profileIds }, kind: 'CUSTOMER_RECEIPT', occurredAt: { lte: input.asOf }, createdAt: { lte: input.asOf } }, include: {
      allocations: { where: { reversesId: null, createdAt: { lte: input.asOf } }, include: { lines: true, reversedBy: true } },
      adjustments: { where: { createdAt: { lte: input.asOf }, occurredAt: { lte: input.asOf } }, include: { ledgerVoucher: true } },
      checkInstrument: { include: { events: { orderBy: { sequence: 'asc' } } } },
    } }),
    database.accountingTreasuryTransaction.findMany({ where: { profileId: { in: input.profileIds }, kind: { in: customerRefundKinds }, occurredAt: { lte: input.asOf }, createdAt: { lte: input.asOf } } }),
  ]);
  const correctedReturns = new Set(allItems.some(row => row.sourceKind === 'PROJECT_RETURN') ?
    (await database.accountingCustomerCommand.findMany({ where: {
      profileId: { in: input.profileIds }, kind: 'RETURN_CORRECTION', createdAt: { lte: input.asOf },
    }, select: { idempotencyKey: true } })).map(row => row.idempotencyKey) : []);
  const legacyChecks = await database.accountingCheckInstrument.findMany({ where: { id: { in: allReceipts.filter(receipt => receipt.sourceType === 'CHECK_INSTRUMENT' && !receipt.checkInstrumentId).map(receipt => receipt.sourceId) } }, include: { events: { orderBy: { sequence: 'asc' } } } });
  const voucherIds = [...new Set([
    ...allItems.map(row => row.invoice?.ledgerVoucherId ?? row.ledgerVoucherId),
    ...allItems.flatMap(row => row.sourceSettlements.flatMap(allocation => [allocation.ledgerVoucherId, allocation.reversedBy?.ledgerVoucherId])),
    ...allReceipts.map(row => row.postedVoucherId), ...allRefunds.map(row => row.postedVoucherId),
    ...allReceipts.flatMap(row => row.allocations.flatMap(a => [a.ledgerVoucherId, a.reversedBy?.ledgerVoucherId])),
  ].filter((id): id is string => Boolean(id)))];
  const vouchers = await database.accountingLedgerVoucher.findMany({ where: { id: { in: voucherIds } }, select: {
    id: true, documentDate: true, postedAt: true, sourceType: true, sourceId: true,
  } });
  const discounts = new Map(vouchers.filter(v=>v.sourceType.startsWith("SETTLEMENT_DISCOUNT")).map(v=>[v.id,v.sourceId]));
  const correctedInvoices = new Map(vouchers.filter(v => v.sourceType === 'DISPATCH_CORRECTION').map(v => [v.id, v.sourceId]));
  const mixedVoucherIds = allReceipts.flatMap(row => row.receiptGroupId && !row.sourceParentId && row.postedVoucherId ? [row.postedVoucherId] : []);
  const payers = new Map<string, string>();
  if (mixedVoucherIds.length) {
    const evidence = await database.accountingLedgerVoucher.findMany({
      where: { id: { in: mixedVoucherIds } }, select: { id: true, sourcePayload: true },
    });
    for (const { id, sourcePayload } of evidence) {
      const payer = (sourcePayload as { payerName?: unknown } | null)?.payerName;
      if (typeof payer === 'string') payers.set(id, payer);
    }
  }
  const accountingDate = (id: string | null | undefined, fallback: Date) => vouchers.find(v => v.id === id)?.documentDate ?? fallback;
  const reversalDetails = (row: { createdAt: Date; ledgerVoucherId: string | null } | null) =>
    row && row.createdAt <= input.asOf
      ? { reversedAt: accountingDate(row.ledgerVoucherId, row.createdAt), reversalVoucherId: row.ledgerVoucherId }
      : { reversedAt: null, reversalVoucherId: null };
  return profiles.map(profile => {
  const held = pendingOpeningSources(reviews.find(row => row.profileId === profile.id), confirmations);
  const advanceMovements = advances.filter(row => row.profileId === profile.id).map(row => ({
    ...row, deltaRials: toBigInt(row.deltaRials), reservedDeltaRials: toBigInt(row.reservedDeltaRials),
  }));
  const items = allItems.filter(row => row.profileId === profile.id);
  const receipts = allReceipts.filter(row => row.profileId === profile.id && !resolvedIds.has(row.id) && (!row.sourceParentId || resolvedIds.has(row.sourceParentId)));
  const offsets = new Map(allRefunds.filter(row => row.profileId === profile.id && row.kind === 'CUSTOMER_REFUND_REVERSAL').map(row => [row.sourceId, row]));
  const refunds = allRefunds.filter(row => row.kind === 'CUSTOMER_REFUND' && row.profileId === profile.id && (!row.refundOfId || !resolvedIds.has(row.refundOfId) || offsets.has(row.id)) && (!row.sourceParentId || resolvedIds.has(row.sourceParentId)));
  const activeAt = <T extends { reversedBy: { createdAt: Date } | null }>(item: T) => !item.reversedBy || item.reversedBy.createdAt > input.asOf;
  const checkObligations = new Map(receipts.flatMap(receipt => receipt.checkInstrument?.events.flatMap(event => {
    const evidence = event.evidence as { obligationId?: string } | null;
    return evidence?.obligationId && event.ledgerVoucherId
      ? [[evidence.obligationId, { voucherId: event.ledgerVoucherId, checkInstrumentId: event.checkInstrumentId }] as const] : [];
  }) ?? []));
  const replacementHistory = receipts.flatMap(receipt => receipt.checkInstrument?.events.flatMap(event => {
    const evidence = event.evidence as { kind?: string; amountRials: string; disposition: string; obligationId: string | null;
      reference: string; shares: Array<{ receiptId: string; amountRials: string; applied: string }> } | null;
    if (event.occurredAt > input.asOf || evidence?.kind !== 'CHECK_REPLACE') return [];
    return [{ receiptId: receipt.id, checkInstrumentId: event.checkInstrumentId, occurredAt: event.occurredAt,
      ledgerVoucherId: event.ledgerVoucherId, sequence: event.sequence, actorId: event.actorId,
      disposition: evidence.disposition, amountRials: BigInt(evidence.amountRials), reference: evidence.reference,
      obligationId: evidence.obligationId, shares: evidence.shares.map(row => ({ receiptId: row.receiptId,
        amountRials: BigInt(row.amountRials), appliedRials: BigInt(row.applied) })) }];
  }) ?? []);
  const pledged = new Map<string, bigint>();
  for (const event of replacementHistory) for (const row of event.shares)
    pledged.set(row.receiptId, (pledged.get(row.receiptId) ?? 0n) + row.amountRials);
  const backingDate = input.backingDate ?? input.asOf;
  const returns = items.filter(item => item.kind === 'CREDIT' &&
    !correctedReturns.has('return-correction:' + item.id) && (item.invoice?.referenceInvoiceId || item.sourceKind === 'PROJECT_RETURN'))
    .sort((a, b) => a.postedAt.getTime() - b.postedAt.getTime() || a.id.localeCompare(b.id));
  const correctionInvoice = (item: typeof items[number]) =>
    item.sourceKind === 'DISPATCH_CORRECTION' && item.ledgerVoucherId ? correctedInvoices.get(item.ledgerVoucherId) : undefined;
  const debts = new Map(items.filter(item => item.kind === 'RECEIVABLE').map(item => [item.id, item.invoiceId ?? correctionInvoice(item)]));
  const caps = returnCreditBacking(returns.map(item => ({ id: item.id, referenceInvoiceId: item.invoice?.referenceInvoiceId ?? null,
    requireBacking: item.sourceKind === 'PROJECT_RETURN',
    offsetRials: item.sourceSettlements.filter(row => activeAt(row) && row.idempotencyKey.startsWith('project-return-offset:'))
      .flatMap(row => row.lines).reduce((sum, line) => sum + toBigInt(line.amountRials), 0n),
    originalRials: toBigInt(item.originalRials) })), !returns.length ? [] : receipts.map(receipt => {
    const cheque = receipt.componentKind === 'CHECK' || receipt.sourceType === 'CHECK_INSTRUMENT';
    const collected = cheque ? receipt.checkInstrument ? collectedCustomerCheckRials(receipt.checkInstrument, backingDate) : 0n
      : receipt.occurredAt <= backingDate ? effectiveCustomerReceiptRials(receipt, backingDate) : 0n;
    const lines = receipt.allocations.filter(activeAt).flatMap(allocation => allocation.lines.map(line => ({
      id: line.id, at: line.createdAt, openItemId: line.openItemId, amountRials: toBigInt(line.amountRials),
      dated: accountingDate(allocation.ledgerVoucherId, allocation.createdAt) <= backingDate,
    }))).sort((a,b) => a.at.getTime() - b.at.getTime() || a.id.localeCompare(b.id));
    return { checkId: cheque ? receipt.checkInstrumentId ?? receipt.id : null, collected, lines: lines.map(line => ({
      invoiceId: debts.get(line.openItemId), amountRials: line.amountRials, dated: line.dated,
      obligationCheckId: checkObligations.get(line.openItemId)?.checkInstrumentId,
    })) };
  }));
  const activityItems = items.map((item) => { const allocated = item.allocationLines.filter((line) => activeAt(line.allocation))
    .reduce((total, line) => total + toBigInt(line.amountRials), 0n)
    + item.sourceSettlements.filter(activeAt).flatMap(allocation => allocation.lines).reduce((total, line) => total + toBigInt(line.amountRials), 0n);
    const review = reviews.find(row => row.profileId === item.profileId);
    const link = (review?.evidence as { itemLinks?: Array<{ lineKey: string; itemId: string }> } | undefined)?.itemLinks?.find(row => row.itemId === item.id);
    const attribution = link ? attributions.find(row => row.openingReviewId === review!.id && row.lineKey === link.lineKey) : undefined;
    const reviewedLine = link ? (review?.evidence as { review?: { lines?: Array<{ key: string; financialRecordId?: string }> } } | undefined)?.review?.lines?.find(row => row.key === link.lineKey) : undefined;
    const obligation = checkObligations.get(item.id);
    const balance = advanceBalance(advanceMovements.filter(row => row.creditItemId === item.id), toBigInt(item.originalRials) - allocated);
    if (held.has('item:' + item.id)) balance.freeRials = 0n;
    const backed = (caps.get(item.id) ?? toBigInt(item.originalRials)) - allocated;
    const refundableRials = item.kind !== 'CREDIT' || item.sourceKind === 'DISCOUNT' || backed <= 0n ? 0n : backed < balance.freeRials ? backed : balance.freeRials;
    const transferReversed = item.sourceKind === 'TRANSFER_OUT' && item.allocationLines.some(line =>
      line.allocation.ledgerVoucherId === item.ledgerVoucherId && !activeAt(line.allocation));
    return { id: item.id, kind: item.kind, ...(transferReversed ? { transferReversed } : {}),
      checkInstrumentId: obligation && obligation.voucherId === item.ledgerVoucherId ? obligation.checkInstrumentId : null,
      discountInvoiceId:item.ledgerVoucherId ? discounts.get(item.ledgerVoucherId) : undefined, correctionInvoiceId: correctionInvoice(item), sourceKind: item.sourceKind, description: item.description, openingLineKey: link?.lineKey,
      attribution, financialRecordId: attribution ? attribution.financialRecordId : reviewedLine?.financialRecordId ?? null,
      postedAt: item.postedAt, occurredAt: accountingDate(item.invoice?.ledgerVoucherId ?? item.ledgerVoucherId, item.postedAt), invoiceId: item.invoiceId, invoiceNumber: item.invoice?.number ?? item.description ?? 'ثبت مستقل', contractId: attribution ? attribution.contractId : item.contractId, dueAt: item.dueAt,
      ...balance, refundableRials,
      originalRials: toBigInt(item.originalRials), remainingRials: toBigInt(item.originalRials) - allocated,
      ledgerVoucherId: item.invoice?.ledgerVoucherId ?? item.ledgerVoucherId, taxInvoiceId: item.invoice?.taxInvoiceId ?? null,
      controlEvidence: { type: item.invoice?.controlEvidenceType ?? item.sourceKind, id: item.invoice?.controlEvidenceId ?? item.id,
        version: item.invoice?.controlEvidenceVersion ?? 1, hash: item.invoice?.controlEvidenceHash ?? '' },
      agingDays: Math.max(0, Math.floor((input.asOf.getTime() - item.dueAt.getTime()) / 86_400_000)) }; });
  const openItems = activityItems.filter((item) => item.remainingRials > 0n);
  const refundedReceipt = (id: string) => refunds.filter(row => row.refundOfId === id && !offsets.has(row.id)).reduce((sum, row) => sum + toBigInt(row.amountRials), 0n);
  const unallocatedCreditRials = receipts.reduce((total, receipt) => total + effectiveCustomerReceiptRials(receipt, input.asOf) - refundedReceipt(receipt.id)
    - receipt.allocations.filter(activeAt).flatMap((allocation) => allocation.lines)
      .reduce((allocated, line) => allocated + toBigInt(line.amountRials), 0n), 0n);
  return { profile: { ...profile, openingBalanceRials: toBigInt(profile.openingBalanceRials) },
    refunds: refunds.map(row => ({ ...row, reversalVoucherId: offsets.get(row.id)?.postedVoucherId ?? null,
      reversedAt: offsets.get(row.id)?.occurredAt ?? null, occurredAt: accountingDate(row.postedVoucherId, row.occurredAt), amountRials: toBigInt(row.amountRials) })),
    receivableRials: openItems.reduce((total, item) => total + (item.kind === 'CREDIT' ? -item.remainingRials : item.remainingRials), 0n),
    pendingOpeningLines: [...new Set(held.values())],
    debitOpenRials: openItems.filter(item => item.kind === 'RECEIVABLE').reduce((sum, item) => sum + item.remainingRials, 0n),
    standaloneCreditRials: openItems.filter(item => item.kind === 'CREDIT').reduce((sum, item) => sum + item.remainingRials, 0n),
    unallocatedCreditRials, openItems, activityItems, advanceMovements, replacementHistory,
    receiptHistory: allReceipts.filter(receipt => receipt.profileId === profile.id && resolvedIds.has(receipt.id)).map(receipt => ({
      id: receipt.id, sourceParentId: null, contractId: receipt.contractId, amountRials: toBigInt(receipt.amountRials), effectiveAmountRials: effectiveCustomerReceiptRials(receipt, input.asOf),
      occurredAt: accountingDate(receipt.postedVoucherId, receipt.occurredAt), postedVoucherId: receipt.postedVoucherId,
      resolutionOccurredAt: sourceResolutions.find(row => row.receiptId === receipt.id)!.occurredAt,
      adjustments: receipt.adjustments.filter(row => row.ledgerVoucher.status === 'POSTED').map(row => ({ id: row.id, kind: row.kind, deltaRials: toBigInt(row.deltaRials), occurredAt: row.occurredAt,
        ledgerVoucherId: row.ledgerVoucherId, reason: row.reason, reference: row.reference })),
      allocations: receipt.allocations.map(allocation => ({ id: allocation.id, occurredAt: accountingDate(allocation.ledgerVoucherId, allocation.createdAt), ledgerVoucherId: allocation.ledgerVoucherId,
        ...reversalDetails(allocation.reversedBy), lines: allocation.lines.map(line => ({ openItemId: line.openItemId, amountRials: toBigInt(line.amountRials) })) })),
    })),
    creditAllocations: items.flatMap(item => item.sourceSettlements.map(allocation => ({ settlementDiscount:item.sourceKind==='SETTLEMENT_DISCOUNT', id: allocation.id, creditItemId: item.id,
      occurredAt: accountingDate(allocation.ledgerVoucherId, allocation.createdAt), ledgerVoucherId: allocation.ledgerVoucherId,
      ...reversalDetails(allocation.reversedBy),
      lines: allocation.lines.map(line => ({ openItemId: line.openItemId, amountRials: toBigInt(line.amountRials) })) }))),
    receipts: receipts.map((receipt) => {
      const allocatedRials = receipt.allocations.filter(activeAt).flatMap(allocation => allocation.lines).reduce((sum, line) => sum + toBigInt(line.amountRials), 0n);
      const effectiveAmountRials = effectiveCustomerReceiptRials(receipt, input.asOf);
      const remainingRials = effectiveAmountRials - allocatedRials - refundedReceipt(receipt.id);
      const cheque = receipt.checkInstrument ?? legacyChecks.find(check => check.id === receipt.sourceId);
      const isCheck = receipt.componentKind === 'CHECK' || receipt.sourceType === 'CHECK_INSTRUMENT';
      const cleared = cheque ? collectedCustomerCheckRials(cheque, input.asOf) : 0n;
      const cashFree = isCheck ? cleared - allocatedRials - refundedReceipt(receipt.id) : remainingRials;
      const balance = advanceBalance(advanceMovements.filter(row => row.receiptId === receipt.id), remainingRials);
      if (held.has('receipt:' + receipt.id)) balance.freeRials = 0n;
      const refundableRials = cashFree <= 0n || balance.freeRials <= 0n ? 0n : cashFree < balance.freeRials ? cashFree : balance.freeRials;
      return { id: receipt.id, contractId: receipt.contractId, financialAccountId: receipt.financialAccountId,
      payerName: payers.get(receipt.postedVoucherId ?? ''),
      componentKind: receipt.componentKind, receiptGroupId: receipt.receiptGroupId, checkInstrumentId: receipt.checkInstrumentId, sourceParentId: receipt.sourceParentId,
      sourceAssetLedgerId: receipt.sourceAssetLedgerId,
      resolutionOccurredAt: receipt.sourceParentId ? sourceResolutions.find(row => row.receiptId === receipt.sourceParentId)?.occurredAt : undefined,
      amountRials: toBigInt(receipt.amountRials), occurredAt: accountingDate(receipt.postedVoucherId, receipt.occurredAt), postedVoucherId: receipt.postedVoucherId,
      effectiveAmountRials, remainingRials, refundableRials, ...balance,
      pledgedRials: pledged.get(receipt.id) ?? 0n,
      adjustments: receipt.adjustments.filter(row => row.ledgerVoucher.status === 'POSTED').map(row => ({ id: row.id, kind: row.kind,
        deltaRials: toBigInt(row.deltaRials), occurredAt: row.occurredAt, ledgerVoucherId: row.ledgerVoucherId, reason: row.reason, reference: row.reference })),
      refundedRials: refundedReceipt(receipt.id),
      source: { type: receipt.sourceType, id: receipt.sourceId, version: receipt.sourceVersion, hash: receipt.sourceHash },
      allocatedRials,
      allocations: receipt.allocations.map((allocation) => ({ id: allocation.id, createdAt: allocation.createdAt, occurredAt: accountingDate(allocation.ledgerVoucherId, allocation.createdAt),
        ...reversalDetails(allocation.reversedBy), ledgerVoucherId: allocation.ledgerVoucherId,
        lines: allocation.lines.map((line) => ({ openItemId: line.openItemId, amountRials: toBigInt(line.amountRials) })) })) };
    }),
  };
  });
};

export const projectCustomerAccountPrisma = async (database: Database, input: { profileId: string; asOf: Date; backingDate?: Date }) => {
  const [projection] = await projectCustomerAccountsPrisma(database, { profileIds: [input.profileId], asOf: input.asOf, backingDate: input.backingDate });
  if (!projection) throw new AccountingCustomerTreasuryError('CUSTOMER_PROFILE_NOT_FOUND', 'حساب مالی مشتری پیدا نشد.', 404);
  return projection;
};

/** One chronological projection owns the on-screen and exported customer balance. */
export const customerStatementMovements = (account: Awaited<ReturnType<typeof projectCustomerAccountPrisma>>) => {
  const statementReceipts = [...account.receipts, ...account.receiptHistory];
  const transferTargets = new Set(account.activityItems.filter(item => ['REVERSE_DISCOUNT','TRANSFER_OUT','TRANSFER_IN_REVERSAL','PROJECT_RETURN_REVERSAL'].includes(item.sourceKind)).map(item => item.id));
  const labels: Record<string, string> = { DISCOUNT:'تخفیف مشتری', REVERSE_DISCOUNT:'برگشت تخفیف مشتری', SETTLEMENT_DISCOUNT:'تخفیف تسویه', SETTLEMENT_DISCOUNT_REVERSAL:'برگشت تخفیف تسویه', DISPATCH_CORRECTION: 'اصلاح فروش خروج', PROJECT_RETURN_REVERSAL: 'اصلاح مرجوعی', PROJECT_RETURN: 'مرجوعی پروژه', CHECK_OBLIGATION: 'جایگزینی چک', BOUNCED_CHECK: 'عدم پرداخت چک', TRANSFER_IN_REVERSAL: 'برگشت انتقال ورودی', TRANSFER_OUT_REVERSAL: 'برگشت انتقال خروجی', TRANSFER_IN: 'انتقال اعتبار ورودی', TRANSFER_OUT: 'انتقال اعتبار خروجی', OPENING: 'مانده افتتاحیه', DEBIT: 'ثبت بدهکاری', CREDIT: 'ثبت بستانکاری', SET_BALANCE: 'تنظیم مانده' };
  const rows: Array<{ id: string; label: string; at: string; debit: bigint; credit: bigint; voucherId: string | null; contractId: string | null }> = [
    ...account.activityItems.map(item => ({ id: item.id, label: item.sourceKind === 'SALE' || item.discountInvoiceId ? item.invoiceNumber : `${labels[item.sourceKind] ?? 'ثبت مستقل'} · ${item.description ?? ''}`,
      at: item.occurredAt.toISOString(), debit: item.kind === 'CREDIT' ? 0n : item.originalRials, credit: item.kind === 'CREDIT' ? item.originalRials : 0n, voucherId: item.ledgerVoucherId, contractId: item.contractId })),
    ...statementReceipts.map(row => ({ id: row.id, label: row.sourceParentId ? 'تطبیق ابزار دریافت قدیمی' : 'دریافت وجه', at: (row.sourceParentId ? row.resolutionOccurredAt! : row.occurredAt).toISOString(), debit: 0n, credit: row.sourceParentId ? 0n : row.amountRials, voucherId: row.postedVoucherId, contractId: row.contractId })),
    ...statementReceipts.flatMap(row => row.adjustments.map(adjustment => ({ id: adjustment.id, label: adjustment.kind === 'CANCEL_RECEIPT' ? 'لغو دریافت' : adjustment.kind === 'CHECK_NONPAYMENT' ? 'عدم پرداخت چک' : 'اصلاح دریافت',
      at: adjustment.occurredAt.toISOString(), debit: adjustment.deltaRials < 0n ? -adjustment.deltaRials : 0n,
      credit: adjustment.deltaRials > 0n ? adjustment.deltaRials : 0n, voucherId: adjustment.ledgerVoucherId, contractId: row.contractId }))),
    ...account.refunds.flatMap(row => row.reversedAt ? [{ id: row.id + ':offset', label: 'برگشت استرداد', at: row.reversedAt.toISOString(), debit: 0n, credit: row.amountRials, voucherId: row.reversalVoucherId, contractId: row.contractId }] : []),
    ...account.refunds.map(row => ({ id: row.id, label: 'استرداد وجه', at: row.occurredAt.toISOString(), debit: row.amountRials, credit: 0n, voucherId: row.postedVoucherId, contractId: row.contractId })),
    ...[...statementReceipts.flatMap(row => row.allocations.map(allocation => ({ ...allocation, contractId: row.contractId, label: 'تخصیص دریافت' }))),
      ...account.creditAllocations.filter(a=>!a.settlementDiscount).map(allocation => ({ ...allocation, contractId: null, label: 'تخصیص اعتبار مستقل' }))].filter(a => !a.lines.some(line => transferTargets.has(line.openItemId))).flatMap(a => {
      const total = a.lines.reduce((sum, line) => sum + line.amountRials, 0n);
      return [{ id: a.id, label: a.label, at: a.occurredAt.toISOString(), debit: total, credit: total, voucherId: a.ledgerVoucherId, contractId: a.contractId },
        ...(a.reversedAt ? [{ id: `${a.id}:reverse`, label: 'برگشت تخصیص', at: a.reversedAt.toISOString(), debit: total, credit: total, voucherId: a.reversalVoucherId, contractId: a.contractId }] : [])];
    }),
  ];
  let balance = 0n;
  return rows.sort((a,b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)).map(row => {
    balance += row.debit - row.credit;
    return { ...row, debit: row.debit.toString(), credit: row.credit.toString(), balance: balance.toString() };
  });
};

const customerProfileSearch = (search?: string): Prisma.AccountingCustomerProfileWhereInput | undefined => {
  const query = search?.trim();
  return query ? { OR: [
    { displayName: { contains: query, mode: 'insensitive' } },
    { partySourceId: { contains: query, mode: 'insensitive' } },
  ] } : undefined;
};

export const searchTreasuryCustomerProfilesPrisma = (database: Database, search?: string) =>
  database.accountingCustomerProfile.findMany({
    where: { ...customerProfileSearch(search),partySourceKind:'CUSTOMER' }, orderBy: [{ displayName: 'asc' }, { id: 'asc' }], take: 25,
    select: { id: true, displayName: true },
  });

export const listCustomerAccountsPrisma = (database: PrismaClient, input: { asOf: Date; search?: string }) =>
  database.$transaction(async tx => {
    const profiles = await tx.accountingCustomerProfile.findMany({
      where: { ...customerProfileSearch(input.search),partySourceKind:'CUSTOMER' }, orderBy: [{ displayName: 'asc' }, { id: 'asc' }], take: 200,
      select: { id: true },
    });
    const projections = await projectCustomerAccountsPrisma(tx, { profileIds: profiles.map(row => row.id), asOf: input.asOf });
    const byId = new Map(projections.map(projection => [projection.profile.id, projection]));
    return profiles.map(({ id }) => {
      const { profile, receivableRials, unallocatedCreditRials, openItems } = byId.get(id)!;
      return { id, displayName: profile.displayName, partySourceId: profile.partySourceId,
        activeFrom: profile.activeFrom, receivableRials, unallocatedCreditRials, openItemCount: openItems.length,
        oldestDueAt: openItems[0]?.dueAt ?? null };
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 });

const treasuryBankPageSize = 100;

export const listTreasuryBankLinesPrisma = async (database: PrismaClient, bankLinePage = 1) => {
  if (!Number.isSafeInteger(bankLinePage) || bankLinePage < 1 || bankLinePage > 1_000_000) {
    throw new AccountingCustomerTreasuryError('BANK_PAGE_INVALID', 'شماره صفحه ردیف‌های بانکی معتبر نیست.', 400);
  }
  const [bankLines, bankLineCount] = await database.$transaction([
    database.accountingBankStatementLine.findMany({
      orderBy: [{ bookedAt: 'desc' }, { id: 'desc' }], take: treasuryBankPageSize, skip: (bankLinePage - 1) * treasuryBankPageSize,
      include: { matches: { orderBy: { createdAt: 'desc' } } },
    }),
    database.accountingBankStatementLine.count(),
  ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  return { bankLines, bankLinePage, bankLineCount, bankLinesHasMore: bankLinePage * treasuryBankPageSize < bankLineCount };
};

export const listTreasurySummaryPrisma = async (database: PrismaClient, checkId?: string) => {
  const [transactions, bankMappings, bankFileImports, bankFileChoices, bankExceptions, checks, cashCounts, pettyCash] = await Promise.all([
    database.accountingTreasuryTransaction.findMany({ where: { sourceResolution: null, legacyRefundId: null, NOT:{profile:{partySourceKind:'PARTNER'}} }, orderBy: { occurredAt: 'desc' }, take: 100,
      include: { profile: { select: { displayName: true } }, allocations: { include: { lines: true } } } }),
    database.accountingBankImportMapping.findMany({ orderBy: { createdAt: 'desc' },
      select: { id: true, financialAccountId: true, adapterType: true, version: true, effectiveFrom: true, effectiveTo: true } }),
    database.accountingBankFileImportRun.findMany({ orderBy: { createdAt: 'desc' }, take: 20,
      select: { id: true, financialAccountId: true, adapterType: true, mappingVersion: true, fileHash: true,
        outputHash: true, totalRows: true, imported: true, rejected: true, results: true, createdAt: true } }),
    database.accountingBankFileImportRun.findMany({ where: { imported: { gt: 0 } }, orderBy: { createdAt: 'desc' },
      select: { id: true, financialAccountId: true, fileHash: true, mappingVersion: true, imported: true, createdAt: true } }),
    database.accountingExceptionCase.findMany({ where: { sourceType: 'BANK_STATEMENT_FILE', status: 'OPEN' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, code: true, messagePersian: true, sourceId: true, sourceVersion: true,
        assignedProfile: true, assignedUserId: true, createdAt: true } }),
    database.accountingCheckInstrument.findMany({ where: {id:checkId, OR:[{profileId:null},{profileId:{notIn:(await database.accountingCustomerProfile.findMany({where:{partySourceKind:'PARTNER'},select:{id:true}})).map(row=>row.id)}}]}, orderBy: { dueAt: 'asc' }, take: 100,
      include: { events: { orderBy: { sequence: 'asc' } }, receipt: { select: { kind: true } } } }),
    database.accountingCashCount.findMany({ orderBy: { countedAt: 'desc' }, take: 50 }),
    database.accountingPettyCashAdvance.findMany({ orderBy: { settlementDueAt: 'asc' }, take: 100 }),
  ]);
  return {
    transactions, bankMappings, bankFileImports, bankFileChoices, bankExceptions, cashCounts, pettyCash,
    checks: checks.map(({ receipt, ...check }) => ({
      ...check,
      standaloneEventBlocker: receipt?.kind === 'CUSTOMER_RECEIPT' ? 'CHECK_COORDINATED_COMMAND_REQUIRED' as const : null,
    })),
  };
};

export const listTreasuryOverviewPrisma = async (database: PrismaClient, input: { bankLinePage?: number; checkId?: string } = {}) => {
  const [bank, summary] = await Promise.all([
    listTreasuryBankLinesPrisma(database, input.bankLinePage),
    listTreasurySummaryPrisma(database, input.checkId),
  ]);
  return { ...summary, ...bank };
};

export const listTaxOverviewPrisma = async (database: PrismaClient) => {
  const [invoices, channels, reconciliations, rules] = await Promise.all([
    database.$queryRaw<Array<Prisma.AccountingTaxInvoiceGetPayload<{}> & {
      outboxMessages: { id: string; status: string }[];
      latestAttemptAt: Date | null;
      latestErrorCode: string | null;
    }>>`
      WITH invoices AS (
        SELECT * FROM accounting_tax_invoices ORDER BY "issuedAt" DESC LIMIT 100
      )
      SELECT invoice.*,
        COALESCE((
          SELECT json_agg(json_build_object('id', message.id, 'status', message.status)
                          ORDER BY message."createdAt", message.id)
          FROM accounting_tax_outbox_messages message WHERE message."taxInvoiceId" = invoice.id
        ), '[]'::json) AS "outboxMessages",
        (
          SELECT max(attempt."attemptedAt")
          FROM accounting_tax_outbox_messages message
          JOIN accounting_tax_submission_attempts attempt ON attempt."outboxMessageId" = message.id
          WHERE message."taxInvoiceId" = invoice.id
        ) AS "latestAttemptAt",
        (
          SELECT attempt."errorCode"
          FROM accounting_tax_outbox_messages message
          JOIN accounting_tax_submission_attempts attempt ON attempt."outboxMessageId" = message.id
          WHERE message."taxInvoiceId" = invoice.id AND attempt."errorCode" IS NOT NULL
          ORDER BY attempt."attemptedAt" DESC, attempt."attemptNumber" DESC, attempt.id DESC
          LIMIT 1
        ) AS "latestErrorCode"
      FROM invoices invoice
      ORDER BY invoice."issuedAt" DESC
    `,
    database.accountingTaxSubmissionChannel.findMany({ orderBy: { effectiveFrom: 'desc' }, take: 50,
      select: { id: true, legalEntityId: true, kind: true, providerName: true, safeKeyVersion: true,
        effectiveFrom: true, effectiveTo: true, healthStatus: true, createdAt: true } }),
    database.accountingVatReconciliation.findMany({ orderBy: { createdAt: 'desc' }, take: 50 }),
    database.accountingTaxRule.findMany({ orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }], take: 100 }),
  ]);
  return { invoices, channels, reconciliations, rules };
};

export const readTaxInvoiceAttemptsPrisma = async (database: PrismaClient, id: string) => {
  const invoice = await database.accountingTaxInvoice.findUnique({
    where: { id },
    select: {
      id: true,
      internalSerial: true,
      outboxMessages: {
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        include: { attempts: { orderBy: { attemptNumber: 'desc' } } },
      },
    },
  });
  if (!invoice) {
    throw new AccountingCustomerTreasuryError('TAX_INVOICE_NOT_FOUND', 'صورتحساب مالیاتی پیدا نشد.', 404);
  }
  return invoice;
};

type StatementQuery = import('./customerStatement').StatementFilters & { kind?: string; search?: string; actorId?:string; profileId: string; asOf: Date; from?: Date; through?: Date };

export async function readCustomerStatement(database: Database, input: StatementQuery) {
  const resolved = await resolveCustomerWorkspace(database, input.profileId,input.actorId ? {actorId:input.actorId} : undefined);
  const {profile} = resolved;
  if (!profile || profile.id !== input.profileId)
    throw new AccountingCustomerTreasuryError('CUSTOMER_PROFILE_NOT_FOUND', 'پرونده مالی مشتری پیدا نشد.', 404);
  const projection = await projectCustomerAccountPrisma(database, input);
  const end = statementPeriodEnd(input);
  // Measures use the chosen snapshot, while later settlements must not clear period-end debts.
  const period = end < input.asOf ? await projectCustomerAccountPrisma(database,{...input,asOf:end}) : projection;
  const movements = customerStatementMovements(projection);
  const [contracts, vouchers, checks, invoices] = await Promise.all([
    database.salesContract.findMany({ where: { customerId: projection.profile.partySourceId, partnerKind: null, partnerCaseId: null,
      id: { in: movements.flatMap(row => row.contractId ? [row.contractId] : []) } },
      select: { id: true, contractNumber: true, contractData: true } }),
    database.accountingLedgerVoucher.findMany({ where: { id: { in: movements.flatMap(row => row.voucherId ? [row.voucherId] : []) } },
      select: { id: true, referenceNumber: true, statutoryNumber: true, sourceType: true, sourceHash: true, sourcePayload: true } }),
    database.accountingCheckInstrument.findMany({ where: { profileId: input.profileId },
      select: { id: true, serialNumber: true, bankName: true, amountRials: true, dueAt: true,
        events: { where: { occurredAt: { lte: end } }, select: { sequence: true, eventType: true, occurredAt: true, evidence: true } } } }),
    database.accountingCommercialCustomerInvoice.findMany({
      where:{profileId:input.profileId,id:{in:projection.activityItems.flatMap(item=>item.invoiceId ? [item.invoiceId] : [])}},
      select:{id:true,number:true,contractId:true,ledgerVoucherId:true,referenceInvoiceId:true,
        dispatchInvoice:{select:{id:true,number:true,snapshot:true,sourceHash:true}}},
    }),
  ]);
  const contractById = new Map(contracts.map(row => [row.id, row]));
  const voucherById = new Map(vouchers.map(row => [row.id, row.statutoryNumber == null ? (/^ACC-/i.test(row.referenceNumber) ? '' : row.referenceNumber) : String(row.statutoryNumber)]));
  const checkById = new Map(checks.map(row => [row.id, row]));
  const status: Record<string, string> = { RECEIVED: 'دریافت‌شده', DEPOSITED: 'واگذار به بانک', BOUNCED: 'برگشتی',
    CLEARED: 'وصول‌شده', PARTIAL_SETTLED: 'بخشی وصول، بخشی پرداخت‌نشده', CANCELLED: 'باطل', REPLACED: 'جایگزین', RETURNED: 'عودت', ENDORSED: 'پشت‌نویسی', ASSIGNED: 'واگذار شده' };
  const receipts = [...projection.receipts, ...projection.receiptHistory];
  const receiptByMovement = new Map<string, typeof receipts[number]>();
  const contractsByAllocation = new Map<string, string[]>();
  const itemContracts = new Map(projection.activityItems.map(item => [item.id, item.contractId]));
  for (const receipt of receipts) {
    receiptByMovement.set(receipt.id, receipt);
    for (const adjustment of receipt.adjustments) receiptByMovement.set(adjustment.id, receipt);
    for (const allocation of receipt.allocations) receiptByMovement.set(allocation.id, receipt);
  }
  for (const allocation of [...receipts.flatMap(row => row.allocations), ...projection.creditAllocations]) {
    contractsByAllocation.set(allocation.id, allocation.lines.flatMap(line => itemContracts.get(line.openItemId) ?? []));
  }
  const receiptById = new Map(receipts.map(row => [row.id, row]));
  for (const refund of projection.refunds) {
    const source = refund.refundOfId && receiptById.get(refund.refundOfId);
    if (source) {
      receiptByMovement.set(refund.id, source);
      if (refund.reversalVoucherId) receiptByMovement.set(refund.id + ':offset', source);
    }
  }
  const links = statementInvoiceLinks(invoices,projection.activityItems,projection.creditAllocations,voucherById);
  const items = new Map(period.activityItems.map(item => [item.id,item]));
  const refunds = new Set(projection.refunds.flatMap(row=>[row.id,row.id+':offset']));
  const details = movements.map(row => {
    const id = row.id.replace(/:reverse$/, '');
    const receipt = receiptByMovement.get(id);
    const receiptVoucherId = receipt?.postedVoucherId ?? null;
    const check = receipt && 'checkInstrumentId' in receipt
      ? checkById.get(receipt.checkInstrumentId ?? (receipt.source.type === 'CHECK_INSTRUMENT' ? receipt.source.id : '')) : undefined;
    const snapshot = check && customerCheckAt(check, end);
    const cheque = check ? [check.bankName, check.serialNumber, 'سررسید', check.dueAt.toLocaleDateString('fa-IR', { timeZone: 'UTC' }),
      snapshot && status[snapshot.status]].filter(Boolean).join(' ') : '';
    const linked = [...new Set([row.contractId, receipt?.contractId, ...contractsByAllocation.get(id) ?? []])]
      .flatMap(key => key && contractById.has(key) ? [contractById.get(key)!] : []);
    const item = items.get(id);
    const link = links.get(id);
    const kind = link?.kind ?? (refunds.has(id) ? 'REFUND' : receipt?.id === id ? 'RECEIPT' : 'CORRECTION');
    const label = link?.originalDiscount ? row.label + ' · بابت ' + link.originalDiscount
      : kind === 'RETURN' ? 'برگشت فروش · ' + row.label : kind === 'SALE' ? 'فروش · ' + row.label
      : kind === 'RECEIPT' && (check || (receipt && 'componentKind' in receipt && receipt.componentKind === 'CHECK')) ? 'دریافت چک' : row.label;
    return { ...row, ...link, kind, label, invoiceId:link?.invoiceId ?? null, dispatchNumber:link?.dispatchNumber ?? '',
      unpaidRials:item?.kind === 'RECEIVABLE' ? String(item.remainingRials) : null,
      contractId: linked.length === 1 ? linked[0].id : null,
      contract: linked.map(contract => contract.contractNumber).join('، '),
      project: linked.flatMap(contract => {
        const name = (contract.contractData as { project?: { projectName?: unknown } } | null)?.project?.projectName;
        return typeof name === 'string' && name.trim() ? [name.trim()] : [];
      }).join('، '),
      cheque, receiptVoucherId, receipt: voucherById.get(receiptVoucherId ?? '') ?? '', voucher: voucherById.get(row.voucherId ?? '') ?? '' };
  });
  const position = await customerPosition(database,resolved,projection,input);
  const [records, debts] = resolved.sourceKind === 'CUSTOMER'
    ? await customerCommercialSources(await ordinaryAccountingScope(database), resolved.customerId,
      position.contracts.filter(row => row.createdAt <= end).map(row => row.id), end)
    : [[], []];
  const periodAudit = await readCustomerReconciliation(database, period, position.checkBalances, resolved.customerId,
    resolved.book?.id, end, records, debts);
  const audit = period === projection ? periodAudit : await readCustomerReconciliation(database, projection,
    position.checkBalances, resolved.customerId, resolved.book?.id, input.asOf, [], []);
  const measures = customerMeasures(projection,position.contracts,position.checkBalances,audit?.ledgerRows ?? null,input.asOf);
  const periodNet = periodAudit?.ledgerRials;
  const returnIds = statementReturnItemIds(vouchers,input.profileId);
  const products = returnIds.length ? await database.projectReturnVersionItem.findMany({
    where:{id:{in:returnIds}}, select:{id:true,productName:true},
  }) : [];
  const frozen = new Map<string,Awaited<ReturnType<typeof statementFrozenPrint>>>();
  for (const {dispatchInvoice} of invoices) {
    if (dispatchInvoice && !frozen.has(dispatchInvoice.id))
      frozen.set(dispatchInvoice.id,await statementFrozenPrint(database,dispatchInvoice));
  }
  const expanded = statementInvoiceMovements(details,invoices.map(invoice=>({
    ...invoice,frozenPrint:frozen.get(invoice.dispatchInvoice?.id ?? ''),
  })),vouchers,input.profileId,
    new Map(products.map(product=>[product.id,product.productName])));
  const codes = resolved.book ? await database.accountingDimensionMember.findMany({
    where:{ dimensionType:{bookId:resolved.book.id, sourceKind:profile.partySourceKind},
      sourceId:profile.partySourceId,code:{not:null}, effectiveFrom:{lte:end},
      OR:[{effectiveTo:null},{effectiveTo:{gt:end}}] },select:{code:true},take:2
  }) : [];
  return customerStatement(projection.profile.displayName, expanded, { ...input, asOf: end },
    { accountCode:codes.length===1 ? codes[0].code ?? '' : '', at:input.asOf.toISOString(), measures, commercial: periodAudit?.commercial, ledgerClosing:periodNet?.toString() ?? null });
}

export const exportCustomerStatementPrisma = async (database: PrismaClient, input: StatementQuery & {
  format: 'xlsx' | 'pdf'; actorId: string;
}) => {
  const report = await database.$transaction(tx => readCustomerStatement(tx, input), { isolationLevel: 'RepeatableRead' });
  const sourceHash = hashCustomerTreasuryEvidence({ profileId: input.profileId, asOf: input.asOf, report });
  const requestIdentity = hashCustomerTreasuryEvidence({ profileId: input.profileId, asOf: input.asOf, format: input.format, sourceHash });
  const prior = await database.accountingCustomerStatementExport.findUnique({ where: { requestIdentity } });
  if (prior) return { bytes: Buffer.from(prior.content),
    mimeType: input.format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf', extension: input.format };
  const bytes = input.format === 'xlsx' ? statementWorkbook(report)
    : await generatePdfBufferFromHtml({ htmlContent: statementHtml(report), landscape:report.detailed, margin:{top:"10mm",bottom:"15mm",left:"8mm",right:"8mm"}, displayHeaderFooter:true, headerTemplate:"<span></span>",footerTemplate:'<div style="width:100%;text-align:center;font-size:10px;font-family:Tahoma" dir="rtl">صفحه <span class="pageNumber"></span> از <span class="totalPages"></span></div>' });
  await database.accountingCustomerStatementExport.create({ data: { requestIdentity, profileId: input.profileId,
    asOf: input.asOf, format: input.format, dataset: json(report), sourceHash,
    contentHash: createHash('sha256').update(bytes).digest('hex'), content: bytes, createdBy: input.actorId } });
  return { bytes, mimeType: input.format === 'xlsx'
    ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf', extension: input.format };
};

export const createBankImportMappingPrisma = async (database: PrismaClient, input: { financialAccountId: string;
  adapterType: 'API' | 'CSV' | 'XLSX'; version: number; columnMapping: { sourceIdentityField: string; bookedAtField: string;
    amountField: string; directionField: string; descriptionField: string; inboundValues: string[]; outboundValues: string[] };
  effectiveFrom: Date; effectiveTo?: Date; actor: CustomerTreasuryActor;
}) => {
  const normalizedMapping = { ...input.columnMapping,
    inboundValues: [...new Set(input.columnMapping.inboundValues.map((value) => value.trim()).filter(Boolean))].sort(),
    outboundValues: [...new Set(input.columnMapping.outboundValues.map((value) => value.trim()).filter(Boolean))].sort() };
  const fields = [input.columnMapping.sourceIdentityField, input.columnMapping.bookedAtField, input.columnMapping.amountField,
    input.columnMapping.directionField, input.columnMapping.descriptionField];
  if (input.actor.profile !== 'ACCOUNTING_MANAGER' || !['API', 'CSV', 'XLSX'].includes(input.adapterType)
    || !Number.isInteger(input.version) || input.version < 1 || fields.some((field) => !field.trim())
    || normalizedMapping.inboundValues.length === 0 || normalizedMapping.outboundValues.length === 0
    || normalizedMapping.inboundValues.some((value) => normalizedMapping.outboundValues.includes(value))) {
    throw new AccountingCustomerTreasuryError('BANK_MAPPING_INVALID', 'نسخه و نگاشت منبع بانکی معتبر نیست.', 400);
  }
  const evidenceHash = hashCustomerTreasuryEvidence({ ...input, columnMapping: normalizedMapping, actor: undefined });
  return database.accountingBankImportMapping.create({ data: { financialAccountId: input.financialAccountId,
    adapterType: input.adapterType, version: input.version, columnMapping: json(normalizedMapping),
    effectiveFrom: input.effectiveFrom, effectiveTo: input.effectiveTo, evidenceHash, createdBy: input.actor.id } });
};

type BankStatementLineInput = {
  financialAccountId: string; adapterType: 'API' | 'CSV' | 'XLSX' | 'MANUAL'; mappingVersion: number; sourceIdentity: string;
  bookedAt: Date; amountRials: bigint; direction: 'INBOUND' | 'OUTBOUND'; description: string; evidence: unknown;
};

export const normalizeBankStatementLine = (input: BankStatementLineInput, mapping?: AccountingBankImportMapping | null) => {
  let normalized = { sourceIdentity: input.sourceIdentity, bookedAt: input.bookedAt, amountRials: input.amountRials,
    direction: input.direction, description: input.description };
  let mappingId: string | undefined;
  if (input.adapterType !== 'MANUAL') {
    const rawRecord = input.evidence && typeof input.evidence === 'object' && !Array.isArray(input.evidence)
      ? (input.evidence as Record<string, unknown>).rawRecord : null;
    const columns = mapping?.columnMapping as { sourceIdentityField?: string; bookedAtField?: string; amountField?: string;
      directionField?: string; descriptionField?: string; inboundValues?: string[]; outboundValues?: string[] } | null;
    if (!mapping || !columns || !rawRecord) {
      throw new AccountingCustomerTreasuryError('BANK_MAPPING_NOT_EFFECTIVE', 'نگاشت نسخه‌دار و مؤثر برای منبع بانکی پیدا نشد.', 409);
    }
    const rawAmount = String(rawRecord[String(columns.amountField)] ?? '').trim();
    const rawDirection = String(rawRecord[String(columns.directionField)] ?? '').trim();
    const mappedDate = new Date(String(rawRecord[String(columns.bookedAtField)] ?? ''));
    if (!/^\d+$/.test(rawAmount)) throw new AccountingCustomerTreasuryError('BANK_SOURCE_ROW_INVALID', 'مبلغ ردیف بانکی نامعتبر است؛ مبلغ را به ریال و بدون جداکننده وارد کنید.', 400);
    if (Number.isNaN(mappedDate.getTime())) throw new AccountingCustomerTreasuryError('BANK_SOURCE_ROW_INVALID', 'تاریخ ردیف بانکی نامعتبر است؛ تاریخ و ساعت معتبر بانک لازم است.', 400);
    if (mapping.effectiveFrom > mappedDate || (mapping.effectiveTo != null && mapping.effectiveTo < mappedDate)) {
      throw new AccountingCustomerTreasuryError('BANK_MAPPING_NOT_EFFECTIVE', 'نگاشت نسخه‌دار در تاریخ ردیف بانکی مؤثر نیست.', 409);
    }
    const direction = columns.inboundValues?.includes(rawDirection) ? 'INBOUND'
      : columns.outboundValues?.includes(rawDirection) ? 'OUTBOUND' : null;
    if (!direction) throw new AccountingCustomerTreasuryError('BANK_SOURCE_DIRECTION_INVALID', 'جهت ردیف بانکی در نگاشت نسخه‌دار تعریف نشده است.', 400);
    normalized = { sourceIdentity: String(rawRecord[String(columns.sourceIdentityField)] ?? '').trim(), bookedAt: mappedDate,
      amountRials: BigInt(rawAmount), direction, description: String(rawRecord[String(columns.descriptionField)] ?? '').trim() };
    mappingId = mapping.id;
  }
  if (normalized.amountRials <= 0n || !normalized.sourceIdentity || !normalized.description || !['INBOUND', 'OUTBOUND'].includes(normalized.direction)) {
    throw new AccountingCustomerTreasuryError('INVALID_BANK_LINE_AMOUNT', 'مبلغ ردیف بانکی باید مثبت و جهت آن معتبر باشد.', 400);
  }
  return { financialAccountId: input.financialAccountId, adapterType: input.adapterType,
    mappingVersion: input.mappingVersion, mappingId, ...normalized,
    amountRials: normalized.amountRials.toString(), evidence: json(input.evidence),
    sourceHash: hashCustomerTreasuryEvidence(input.evidence) };
};

type NormalizedBankLine = ReturnType<typeof normalizeBankStatementLine>;
type ComparableBankLine = Pick<AccountingBankStatementLine, 'bookedAt' | 'direction' | 'description' | 'adapterType' | 'mappingVersion' | 'sourceHash'>
  & { amountRials: Prisma.Decimal.Value };

export const assertBankStatementLineMatches = (prior: ComparableBankLine, normalized: NormalizedBankLine,
  allowOverlappingFileOccurrence = false) => {
  if (prior.bookedAt.getTime() !== normalized.bookedAt.getTime() || !new Prisma.Decimal(prior.amountRials).eq(normalized.amountRials)
    || prior.direction !== normalized.direction || prior.description !== normalized.description
    || (!allowOverlappingFileOccurrence && (prior.adapterType !== normalized.adapterType
      || prior.mappingVersion !== normalized.mappingVersion || prior.sourceHash !== normalized.sourceHash))) {
    throw new AccountingCustomerTreasuryError('BANK_SOURCE_IDENTITY_CONFLICT', 'شناسه منبع ردیف بانکی با محتوای متفاوت تکرار شده است.', 409);
  }
};

export const importBankStatementLineWithTx = async (tx: Prisma.TransactionClient, input: BankStatementLineInput) => {
  const mapping = input.adapterType === 'MANUAL' ? null : await tx.accountingBankImportMapping.findUnique({
    where: { financialAccountId_adapterType_version: {
      financialAccountId: input.financialAccountId, adapterType: input.adapterType, version: input.mappingVersion,
    } },
  });
  const normalized = normalizeBankStatementLine(input, mapping);
  const prior = await tx.accountingBankStatementLine.findUnique({ where: { financialAccountId_sourceIdentity: {
    financialAccountId: input.financialAccountId, sourceIdentity: normalized.sourceIdentity,
  } } });
  if (prior) {
    assertBankStatementLineMatches(prior, normalized);
    return prior;
  }
  return tx.accountingBankStatementLine.create({ data: normalized });
};

export const importBankStatementLinePrisma = async (database: PrismaClient, input: BankStatementLineInput) =>
  database.$transaction((tx) => importBankStatementLineWithTx(tx, input),
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

export async function requireNoConfirmedBankMatch(tx: Prisma.TransactionClient, treasuryTransactionId: string) {
  const match = await tx.accountingBankReconciliationMatch.findFirst({ where: { treasuryTransactionId, status: 'CONFIRMED' } });
  if (match) throw new AccountingCustomerTreasuryError('BANK_MATCH_CONFIRMED', 'ابتدا تطبیق قطعی بانک را برگشت دهید.', 409);
}

// Both proposal and confirmation must use the current posted value, including any
// offsets recorded after a proposal was made. Serializable isolation protects
// the reciprocal reads of matches and adjustments during concurrent writes.
async function bankCandidates(tx: Prisma.TransactionClient, line: AccountingBankStatementLine, id?: string) {
  const candidates = await tx.accountingTreasuryTransaction.findMany({ where: {
    id, financialAccountId: line.financialAccountId, sourceResolution: null, legacyRefundId: null,
    direction: line.direction, kind: { not: 'CUSTOMER_REFUND_REVERSAL' },
    OR: [{ amountRials: line.amountRials }, { adjustments: { some: {} } }],
    occurredAt: { gte: new Date(line.bookedAt.getTime() - 3 * 86_400_000), lte: new Date(line.bookedAt.getTime() + 3 * 86_400_000) },
  }, include: { adjustments: { include: { ledgerVoucher: { select: { status: true, documentDate: true } } } } } });
  const refunds = candidates.filter(row => row.kind === 'CUSTOMER_REFUND').map(row => row.id);
  const offsets = refunds.length ? await tx.accountingTreasuryTransaction.findMany({ where: {
    kind: 'CUSTOMER_REFUND_REVERSAL', sourceId: { in: refunds },
  }, select: { sourceId: true } }) : [];
  const reversed = new Set(offsets.map(row => row.sourceId));
  return candidates.filter(row => !reversed.has(row.id) && effectiveCustomerReceiptRials(row) === toBigInt(line.amountRials));
}

export const proposeBankMatchesPrisma = async (database: PrismaClient, bankStatementLineId: string) => database.$transaction(async (tx) => {
  const line = await tx.accountingBankStatementLine.findUnique({ where: { id: bankStatementLineId } });
  if (!line) throw new AccountingCustomerTreasuryError('BANK_LINE_NOT_FOUND', 'ردیف صورتحساب بانکی پیدا نشد.', 404);
  const candidates = await bankCandidates(tx, line);
  return Promise.all(candidates.map((candidate) => tx.accountingBankReconciliationMatch.upsert({ where: {
    bankStatementLineId_treasuryTransactionId: { bankStatementLineId: line.id, treasuryTransactionId: candidate.id },
  }, create: { bankStatementLineId: line.id, treasuryTransactionId: candidate.id, status: 'PROPOSED',
    score: candidate.occurredAt.toDateString() === line.bookedAt.toDateString() ? 100 : 80 }, update: {} })));
}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

export const confirmBankMatchPrisma = async (database: PrismaClient, input: { matchId: string; actor: CustomerTreasuryActor; reason: string }) => database.$transaction(async (tx) => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${input.matchId}))`;
  const match = await tx.accountingBankReconciliationMatch.findUnique({ where: { id: input.matchId } });
  if (!match) throw new AccountingCustomerTreasuryError('BANK_MATCH_NOT_FOUND', 'پیشنهاد تطبیق بانکی پیدا نشد.', 404);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${match.bankStatementLineId}))`;
  await lockCustomerReceiptWithin(tx, match.treasuryTransactionId);
  const line = await tx.accountingBankStatementLine.findUniqueOrThrow({ where: { id: match.bankStatementLineId } });
  if (!(await bankCandidates(tx, line, match.treasuryTransactionId)).length)
    throw new AccountingCustomerTreasuryError('BANK_MATCH_STALE', 'تراکنش دیگر با ردیف بانکی منطبق نیست.', 409);
  const confirmed = await tx.accountingBankReconciliationMatch.findFirst({ where: { bankStatementLineId: match.bankStatementLineId, status: 'CONFIRMED' } });
  if (confirmed && confirmed.id !== match.id) throw new AccountingCustomerTreasuryError('BANK_LINE_ALREADY_MATCHED', 'این ردیف بانکی قبلاً قطعی تطبیق داده شده است.', 409);
  return tx.accountingBankReconciliationMatch.update({ where: { id: match.id }, data: { status: 'CONFIRMED', confirmedBy: input.actor.id,
    confirmedAt: new Date(), confirmationReason: input.reason.trim() || 'تأیید تطبیق بانکی' } });
}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

export const reverseBankMatchPrisma = async (database: PrismaClient, input: { matchId: string; actor: CustomerTreasuryActor; reason: string }) => database.$transaction(async (tx) => {
  const match = await tx.accountingBankReconciliationMatch.findUnique({ where: { id: input.matchId } });
  if (!match) throw new AccountingCustomerTreasuryError('BANK_MATCH_NOT_FOUND', 'تطبیق بانکی پیدا نشد.', 404);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${match.bankStatementLineId}))`;
  if (match.status !== 'CONFIRMED') throw new AccountingCustomerTreasuryError('BANK_MATCH_NOT_CONFIRMED', 'فقط تطبیق قطعی قابل برگشت است.', 409);
  if (input.reason.trim().length < 8) throw new AccountingCustomerTreasuryError('BANK_MATCH_REVERSAL_REASON_REQUIRED', 'دلیل برگشت تطبیق باید روشن و قابل حسابرسی باشد.', 400);
  return tx.accountingBankReconciliationMatch.update({ where: { id: match.id }, data: { status: 'REVERSED',
    reversedBy: input.actor.id, reversedAt: new Date(), reversalReason: input.reason.trim() } });
}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

const checkTransitions: Record<string, ReadonlySet<string>> = {
  RECEIVED: new Set(['ENDORSED', 'DEPOSITED', 'RETURNED', 'CANCELLED']),
  ENDORSED: new Set(['ASSIGNED', 'DEPOSITED', 'RETURNED']),
  ASSIGNED: new Set(['RETURNED']),
  DEPOSITED: new Set(['CLEARED', 'BOUNCED']),
  BOUNCED: new Set(['DEPOSITED', 'RETURNED', 'REPLACED']),
};

const normalizeChequeIdentity = (value: string) => value.normalize('NFKC').trim().replace(/\s+/g, ' ')
  .replace(/[۰-۹]/g, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
  .replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
  .replace(/ي/g, 'ی').replace(/ك/g, 'ک').toLowerCase();

export function normalizeSayadId(value: string) {
  const normalized = normalizeChequeIdentity(value);
  return /^[0-9]{16}$/.test(normalized) ? normalized : undefined;
}

export const createReceivableCheckPrisma = async (database: Database, input: {
  legalEntityId: string; profileId: string; sayadId?: string; serialNumber: string; bankName: string; amountRials: bigint;
  dueAt: Date; custodianId?: string; evidence: unknown; actor: CustomerTreasuryActor; occurredAt?: Date;
  rejectDuplicateCustodyIdentity?: boolean;
}) => customerTransaction(database, async (tx) => {
  if (input.amountRials <= 0n) throw new AccountingCustomerTreasuryError('INVALID_CHECK_AMOUNT', 'مبلغ چک باید بیشتر از صفر باشد.', 400);
  const canonicalSayadId = input.sayadId && normalizeSayadId(input.sayadId);
  const sayadId = canonicalSayadId || input.sayadId;
  if (canonicalSayadId) {
    // Older Treasury entries can contain localized digits. Keep their evidence intact
    // and use the canonical value for new writes so the existing unique key covers races.
    const [existing] = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "accounting_check_instruments"
      WHERE "legalEntityId" = ${input.legalEntityId}
        AND translate(regexp_replace(normalize("sayadId", NFKC), '^[[:space:]]+|[[:space:]]+$', '', 'g'),
          '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789') = ${canonicalSayadId}
      LIMIT 1
    `;
    if (existing) throw new AccountingCustomerTreasuryError('CHECK_ALREADY_EXISTS', 'این چک قبلاً در خزانه ثبت شده است.', 409);
  }
  const serial = normalizeChequeIdentity(input.serialNumber);
  const bank = normalizeChequeIdentity(input.bankName);
  // Without a Sayad ID, Treasury evidence is the legal entity, bank, serial, face amount and due date.
  const day = new Date(input.dueAt);
  day.setUTCHours(0, 0, 0, 0);
  const end = new Date(day);
  end.setUTCDate(end.getUTCDate() + 1);
  const candidates = await tx.accountingCheckInstrument.findMany({ where: {
    legalEntityId: input.legalEntityId, direction: 'RECEIVABLE', amountRials: input.amountRials.toString(),
    dueAt: { gte: day, lt: end },
    ...(input.rejectDuplicateCustodyIdentity ? {} : { receipt: { is: { kind: 'CUSTOMER_RECEIPT', componentKind: 'CHECK',
      receiptGroupId: null, sourceParentId: null, sourceAssetLedgerId: { not: null } } } }),
    ...(sayadId ? { sayadId: null } : {}),
  }, select: { serialNumber: true, bankName: true } });
  if (candidates.some(check => normalizeChequeIdentity(check.serialNumber) === serial && normalizeChequeIdentity(check.bankName) === bank)) {
    throw new AccountingCustomerTreasuryError('CHECK_ALREADY_EXISTS', 'این چک قبلاً در خزانه ثبت شده است.', 409);
  }
  const evidenceHash = hashCustomerTreasuryEvidence(input.evidence);
  const instrument = await tx.accountingCheckInstrument.create({ data: { legalEntityId: input.legalEntityId, profileId: input.profileId,
    direction: 'RECEIVABLE', sayadId, serialNumber: input.serialNumber, bankName: input.bankName,
    amountRials: input.amountRials.toString(), dueAt: input.dueAt, status: 'RECEIVED', custodianId: input.custodianId,
    evidenceHash, createdBy: input.actor.id } });
  await tx.accountingCheckInstrumentEvent.create({ data: { checkInstrumentId: instrument.id, sequence: 1, eventType: 'RECEIVED',
    occurredAt: input.occurredAt ?? new Date(), actorId: input.actor.id, toCustodianId: input.custodianId, evidence: json(input.evidence), evidenceHash } });
  return instrument;
});

export const transitionReceivableCheckPrisma = async (database: PrismaClient, input: { checkId: string; nextStatus: string;
  occurredAt: Date; fromCustodianId?: string; toCustodianId?: string; postingRuleVersion?: number; ledgerVoucherId?: string;
  evidence: unknown; actor: CustomerTreasuryActor;
}) => database.$transaction(async (tx) => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${input.checkId}))`;
  const instrument = await tx.accountingCheckInstrument.findUnique({ where: { id: input.checkId }, include: { events: true } });
  if (!instrument) throw new AccountingCustomerTreasuryError('CHECK_NOT_FOUND', 'چک دریافتنی پیدا نشد.', 404);
  const customerReceipt = await tx.accountingTreasuryTransaction.findFirst({ where: { kind: 'CUSTOMER_RECEIPT', checkInstrumentId: instrument.id } });
  if (customerReceipt) throw new AccountingCustomerTreasuryError('CHECK_COORDINATED_COMMAND_REQUIRED', 'ابزار مرتبط با دریافت مشتری باید از فرمان هماهنگ پرونده مالی بررسی شود؛ تغییر مستقل وضعیت مجاز نیست.', 409);
  const appliedCheck = await tx.accountingSettlementAllocationLine.findMany({ where: { allocation: {
    reversesId: null, reversedById: null, transaction: { sourceType: 'CHECK_INSTRUMENT', sourceId: instrument.id },
  } }, select: { openItemId: true } });
  await lockSettlementContracts(tx, appliedCheck.map(line => line.openItemId));
  if (!checkTransitions[instrument.status]?.has(input.nextStatus)) throw new AccountingCustomerTreasuryError('INVALID_CHECK_TRANSITION', 'تغییر وضعیت چک با سابقه فعلی آن سازگار نیست.', 409);
  const nextSequence = instrument.events.length + 1;
  if (['ASSIGNED', 'DEPOSITED', 'CLEARED', 'BOUNCED', 'REPLACED'].includes(input.nextStatus)) {
    if (!Number.isInteger(input.postingRuleVersion) || input.postingRuleVersion! < 1 || !input.ledgerVoucherId) {
      throw new AccountingCustomerTreasuryError('CHECK_POSTING_REQUIRED', 'برای این رویداد چک، نسخه قاعده و سند قطعی مرتبط الزامی است.', 409);
    }
    const voucher = await tx.accountingLedgerVoucher.findUnique({ where: { id: input.ledgerVoucherId } });
    if (!voucher || voucher.status !== 'POSTED' || voucher.sourceType !== 'CHECK_INSTRUMENT'
      || voucher.sourceId !== instrument.id || voucher.sourceVersion !== nextSequence) {
      throw new AccountingCustomerTreasuryError('CHECK_POSTING_INVALID', 'سند قطعی چک با هویت و نسخه رویداد سازگار نیست.', 409);
    }
  }
  const evidenceHash = hashCustomerTreasuryEvidence(input.evidence);
  await tx.accountingCheckInstrumentEvent.create({ data: { checkInstrumentId: instrument.id, sequence: nextSequence,
    eventType: input.nextStatus, occurredAt: input.occurredAt, actorId: input.actor.id, fromCustodianId: input.fromCustodianId,
    toCustodianId: input.toCustodianId, postingRuleVersion: input.postingRuleVersion, ledgerVoucherId: input.ledgerVoucherId,
    evidence: json(input.evidence), evidenceHash } });
  return tx.accountingCheckInstrument.update({ where: { id: instrument.id }, data: { status: input.nextStatus,
    custodianId: input.toCustodianId === undefined ? instrument.custodianId : input.toCustodianId } });
}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

export const recordCashCountPrisma = async (database: PrismaClient, input: { financialAccountId: string; custodianId: string;
  cashCountId: string; countedAt: Date; expectedRials: bigint; countedRials: bigint; ledgerVoucherId?: string; evidence: unknown; actor: CustomerTreasuryActor;
}) => database.$transaction(async (tx) => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`cash-count:${input.cashCountId}`}))`;
  const prior = await tx.accountingCashCount.findUnique({ where: { id: input.cashCountId } });
  if (prior) {
    const sameCommand = prior.financialAccountId === input.financialAccountId && prior.custodianId === input.custodianId
      && prior.countedAt.getTime() === input.countedAt.getTime() && toBigInt(prior.expectedRials) === input.expectedRials
      && toBigInt(prior.countedRials) === input.countedRials && prior.ledgerVoucherId === (input.ledgerVoucherId ?? null)
      && prior.evidenceHash === hashCustomerTreasuryEvidence(input.evidence);
    if (!sameCommand) throw new AccountingCustomerTreasuryError('EVIDENCE_IDENTITY_COLLISION', 'هویت شمارش صندوق قبلاً با محتوای متفاوت ثبت شده است.', 409);
    return prior;
  }
  const varianceRials = input.countedRials - input.expectedRials;
  if (varianceRials !== 0n && !input.ledgerVoucherId) throw new AccountingCustomerTreasuryError('CASH_VARIANCE_POSTING_REQUIRED', 'کسری یا اضافه صندوق باید با سند حسابداری مستقل ثبت شود.', 409);
  if (varianceRials !== 0n) {
    const voucher = await tx.accountingLedgerVoucher.findUnique({ where: { id: input.ledgerVoucherId! }, include: { lines: true } });
    const linkedAmount = voucher?.lines.filter((line) => line.financialAccountId === input.financialAccountId)
      .reduce((total, line) => total + toBigInt(line.debitRials) - toBigInt(line.creditRials), 0n);
    if (!voucher || voucher.status !== 'POSTED' || voucher.sourceType !== 'CASH_COUNT'
      || voucher.sourceId !== input.cashCountId || voucher.sourceVersion !== 1 || linkedAmount !== varianceRials) {
      throw new AccountingCustomerTreasuryError('CASH_VARIANCE_POSTING_INVALID', 'سند قطعی و منطبق با مبلغ کسری یا اضافه صندوق پیدا نشد.', 409);
    }
  }
  return tx.accountingCashCount.create({ data: { id: input.cashCountId, financialAccountId: input.financialAccountId, custodianId: input.custodianId,
    countedAt: input.countedAt, expectedRials: input.expectedRials.toString(), countedRials: input.countedRials.toString(),
    varianceRials: varianceRials.toString(), ledgerVoucherId: input.ledgerVoucherId,
    evidenceHash: hashCustomerTreasuryEvidence(input.evidence), createdBy: input.actor.id } });
}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

export const issuePettyCashAdvancePrisma = async (database: PrismaClient, input: { financialAccountId: string; custodianId: string;
  costCenterId: string; amountRials: bigint; limitRials: bigint; issuedAt: Date; settlementDueAt: Date;
  supportingEvidence: unknown; bookId: string; fiscalYearId: string; periodId: string; cashLedgerId: string;
  pettyCashAdvanceLedgerId: string; idempotencyKey: string; correlationId: string; actor: CustomerTreasuryActor;
}) => database.$transaction(async (tx) => {
  if (input.amountRials <= 0n || input.amountRials > input.limitRials) throw new AccountingCustomerTreasuryError('PETTY_CASH_LIMIT_EXCEEDED', 'مبلغ تنخواه باید مثبت و در سقف مصوب امین باشد.', 409);
  const payload = { financialAccountId: input.financialAccountId, custodianId: input.custodianId,
    costCenterId: input.costCenterId, amountRials: input.amountRials, limitRials: input.limitRials,
    issuedAt: input.issuedAt, settlementDueAt: input.settlementDueAt, supportingEvidence: input.supportingEvidence,
    bookId: input.bookId, fiscalYearId: input.fiscalYearId, periodId: input.periodId,
    cashLedgerId: input.cashLedgerId, pettyCashAdvanceLedgerId: input.pettyCashAdvanceLedgerId };
  const sourceHash = hashCustomerTreasuryEvidence(payload);
  const prior = await tx.accountingTreasuryTransaction.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
  if (prior) {
    if (prior.sourceHash !== sourceHash || prior.financialAccountId !== input.financialAccountId
      || toBigInt(prior.amountRials) !== input.amountRials || prior.occurredAt.getTime() !== input.issuedAt.getTime()) {
      throw new AccountingCustomerTreasuryError('IDEMPOTENCY_KEY_REUSED', 'کلید تکرار تنخواه برای فرمان متفاوتی استفاده شده است.', 409);
    }
    return tx.accountingPettyCashAdvance.findUniqueOrThrow({ where: { treasuryTransactionId: prior.id } });
  }
  const evidence = lineEvidence('PETTY_CASH_ADVANCE', input.idempotencyKey, 1, payload);
  const app = ledgerApp(tx, new Date());
  const draft = await app.createManualDraft({ bookId: input.bookId, fiscalYearId: input.fiscalYearId, periodId: input.periodId,
    idempotencyKey: `ledger-${input.idempotencyKey}`, correlationId: input.correlationId, description: 'پرداخت تنخواه به امین',
    documentDate: input.issuedAt, occurredAt: input.issuedAt,
    source: { type: 'PETTY_CASH_ADVANCE', id: input.idempotencyKey, version: 1, payload, hash: hashAccountingEvidence(payload) },
    actor: input.actor, lines: [
      ledgerLine({ accountId: input.pettyCashAdvanceLedgerId, debitRials: input.amountRials, evidence, description: 'تنخواه پرداختی به امین' }),
      ledgerLine({ accountId: input.cashLedgerId, creditRials: input.amountRials, financialAccountId: input.financialAccountId, evidence, description: 'خروج وجه تنخواه' }),
    ] });
  const voucher = await app.postVoucher({ voucherId: draft.id, actor: input.actor, reason: 'ثبت قطعی پرداخت تنخواه' });
  const treasury = await tx.accountingTreasuryTransaction.create({ data: { financialAccountId: input.financialAccountId,
    kind: 'PETTY_CASH_ADVANCE', direction: 'OUTBOUND', amountRials: input.amountRials.toString(), idempotencyKey: input.idempotencyKey,
    sourceType: 'PETTY_CASH_ADVANCE', sourceId: input.idempotencyKey, sourceVersion: 1,
    sourceHash, occurredAt: input.issuedAt, postedVoucherId: voucher.id, createdBy: input.actor.id } });
  return tx.accountingPettyCashAdvance.create({ data: { financialAccountId: input.financialAccountId,
    treasuryTransactionId: treasury.id, custodianId: input.custodianId,
    costCenterId: input.costCenterId, amountRials: input.amountRials.toString(), limitRials: input.limitRials.toString(),
    issuedAt: input.issuedAt, settlementDueAt: input.settlementDueAt, supportingEvidence: json(input.supportingEvidence),
    status: 'OPEN', createdBy: input.actor.id } });
}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });

export const settlePettyCashAdvancePrisma = async (database: PrismaClient, input: { advanceId: string; ledgerVoucherId: string;
  settledRials: bigint; settledAt: Date; evidence: unknown; actor: CustomerTreasuryActor;
}) => database.$transaction(async (tx) => {
  const advance = await tx.accountingPettyCashAdvance.findUnique({ where: { id: input.advanceId }, include: { settlement: true } });
  if (!advance) throw new AccountingCustomerTreasuryError('PETTY_CASH_NOT_FOUND', 'تنخواه پیدا نشد.', 404);
  if (advance.settlement) return advance.settlement;
  if (input.settledRials !== toBigInt(advance.amountRials)) throw new AccountingCustomerTreasuryError('PETTY_CASH_SETTLEMENT_MISMATCH', 'مبلغ تسویه باید با مانده تنخواه برابر باشد.', 409);
  const voucher = await tx.accountingLedgerVoucher.findUnique({ where: { id: input.ledgerVoucherId } });
  if (!voucher || voucher.status !== 'POSTED' || voucher.sourceType !== 'PETTY_CASH_SETTLEMENT'
    || voucher.sourceId !== advance.id || voucher.sourceVersion !== 1 || voucher.debitTotalRials.toString() !== input.settledRials.toString()) {
    throw new AccountingCustomerTreasuryError('PETTY_CASH_SETTLEMENT_POSTING_INVALID', 'سند قطعی تسویه تنخواه با مبلغ و هویت تنخواه سازگار نیست.', 409);
  }
  const settlement = await tx.accountingPettyCashSettlement.create({ data: { advanceId: advance.id,
    ledgerVoucherId: voucher.id, settledRials: input.settledRials.toString(), evidence: json(input.evidence),
    evidenceHash: hashCustomerTreasuryEvidence(input.evidence), settledAt: input.settledAt, createdBy: input.actor.id } });
  await tx.accountingPettyCashAdvance.update({ where: { id: advance.id }, data: { status: 'SETTLED', settledAt: input.settledAt } });
  return settlement;
}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

export const configureTaxSubmissionChannelPrisma = async (database: PrismaClient, input: { legalEntityId: string;
  kind: 'DIRECT' | 'TRUSTED_COMPANY'; providerName?: string; safeKeyVersion: string; secretReference: string;
  effectiveFrom: Date; effectiveTo?: Date; actor: CustomerTreasuryActor;
}) => {
  if (input.actor.profile !== 'ACCOUNTING_MANAGER') throw new AccountingCustomerTreasuryError('TAX_CHANNEL_FORBIDDEN', 'تنظیم کانال مالیاتی فقط برای مدیر حسابداری مجاز است.', 403);
  if (!input.secretReference.startsWith('vault://') || input.secretReference.length < 12) {
    throw new AccountingCustomerTreasuryError('TAX_SECRET_REFERENCE_REQUIRED', 'فقط ارجاع امن مخزن راز برای کانال مالیاتی پذیرفته می‌شود.', 400);
  }
  const channel = await database.accountingTaxSubmissionChannel.create({ data: { legalEntityId: input.legalEntityId,
    kind: input.kind, providerName: input.providerName?.trim(), safeKeyVersion: input.safeKeyVersion,
    secretReference: input.secretReference, effectiveFrom: input.effectiveFrom, effectiveTo: input.effectiveTo,
    healthStatus: 'ACTIVE', createdBy: input.actor.id } });
  return { id: channel.id, legalEntityId: channel.legalEntityId, kind: channel.kind, providerName: channel.providerName,
    safeKeyVersion: channel.safeKeyVersion, effectiveFrom: channel.effectiveFrom, effectiveTo: channel.effectiveTo,
    healthStatus: channel.healthStatus };
};

export const createAccountingTaxRulePrisma = async (database: PrismaClient, input: { legalEntityId: string; code: string;
  version: number; effectiveFrom: Date; effectiveTo?: Date; citation: string; invoiceType: string; invoicePattern: string;
  exempt: boolean; exemptionReason?: string; rateBasisPoints: number; allocationRule: string; roundingRule: string;
  actor: CustomerTreasuryActor;
}) => {
  if (input.actor.profile !== 'ACCOUNTING_MANAGER') throw new AccountingCustomerTreasuryError('TAX_RULE_FORBIDDEN', 'تعریف قاعده مالیاتی فقط برای مدیر حسابداری مجاز است.', 403);
  if (!input.code.trim() || !Number.isInteger(input.version) || input.version < 1 || input.citation.trim().length < 3
    || !input.invoiceType.trim() || !input.invoicePattern.trim() || !input.allocationRule.trim() || !input.roundingRule.trim()
    || !Number.isInteger(input.rateBasisPoints) || input.rateBasisPoints < 0 || input.rateBasisPoints > 10000
    || (input.exempt && (input.exemptionReason?.trim().length ?? 0) < 3)
    || (input.effectiveTo != null && input.effectiveTo < input.effectiveFrom)) {
    throw new AccountingCustomerTreasuryError('TAX_RULE_INVALID', 'نسخه، نرخ، استناد یا بازه اثر قاعده مالیاتی معتبر نیست.', 400);
  }
  const code = input.code.trim();
  return database.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${input.legalEntityId}:${code}:tax-rule`}))`;
    const overlap = await tx.accountingTaxRule.findFirst({ where: { legalEntityId: input.legalEntityId, code,
      effectiveFrom: { lte: input.effectiveTo ?? new Date('9999-12-31T23:59:59.999Z') },
      OR: [{ effectiveTo: null }, { effectiveTo: { gte: input.effectiveFrom } }] } });
    if (overlap) throw new AccountingCustomerTreasuryError('TAX_RULE_EFFECTIVE_RANGE_OVERLAP', 'بازه اثر این قاعده مالیاتی با نسخه موجود هم‌پوشانی دارد.', 409);
    return tx.accountingTaxRule.create({ data: { legalEntityId: input.legalEntityId, code, version: input.version,
      effectiveFrom: input.effectiveFrom, effectiveTo: input.effectiveTo, citation: input.citation.trim(),
      invoiceType: input.invoiceType.trim(), invoicePattern: input.invoicePattern.trim(), exempt: input.exempt,
      exemptionReason: input.exemptionReason?.trim(), components: { rateBasisPoints: input.exempt ? 0 : input.rateBasisPoints },
      allocationRule: input.allocationRule.trim(), roundingRule: input.roundingRule.trim(), createdBy: input.actor.id } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
};

export const bindTaxOutboxChannelPrisma = async (database: PrismaClient, input: { outboxMessageId: string; channelId: string }) => database.$transaction(async (tx) => {
  const [message, channel] = await Promise.all([
    tx.accountingTaxOutboxMessage.findUnique({ where: { id: input.outboxMessageId }, include: { taxInvoice: true } }),
    tx.accountingTaxSubmissionChannel.findUnique({ where: { id: input.channelId } }),
  ]);
  const voucher = message?.taxInvoice.ledgerVoucherId
    ? await tx.accountingLedgerVoucher.findUnique({ where: { id: message.taxInvoice.ledgerVoucherId }, include: { book: true } }) : null;
  if (!message || !channel || !voucher || channel.legalEntityId !== voucher.book.legalEntityId || channel.healthStatus !== 'ACTIVE'
    || message.taxInvoice.issuedAt < channel.effectiveFrom
    || (channel.effectiveTo != null && message.taxInvoice.issuedAt > channel.effectiveTo)) {
    throw new AccountingCustomerTreasuryError('TAX_CHANNEL_NOT_EFFECTIVE', 'کانال مالیاتی مؤثر برای این صورتحساب پیدا نشد.', 409);
  }
  if (message.status === 'UNKNOWN') throw new AccountingCustomerTreasuryError('TAX_SUBMISSION_OUTCOME_UNKNOWN',
    'نتیجه ارسال مالیاتی نامشخص است؛ پیش از ارسال دوباره باید نتیجه از سرویس مالیاتی بررسی شود.', 409);
  const bound = await tx.accountingTaxOutboxMessage.updateMany({ where: { id: message.id,
    status: { in: ['PENDING', 'RETRY_PENDING', 'NEEDS_CHANNEL'] } }, data: { channelId: channel.id, status: 'PENDING' } });
  if (bound.count !== 1) throw new AccountingCustomerTreasuryError('TAX_SUBMISSION_ALREADY_STARTED',
    'کانال درخواست در حال ارسال یا ارسال‌شده قابل تغییر نیست.', 409);
  return tx.accountingTaxOutboxMessage.findUniqueOrThrow({ where: { id: message.id } });
});

export const publishVatInputEvidencePrisma = async (database: PrismaClient, input: { legalEntityId: string; fiscalYearId: string;
  periodId: string; kind: 'PURCHASE_CREDIT' | 'CORRECTION' | 'PAYMENT' | 'CARRYFORWARD' | 'PENALTY' | 'NON_CREDITABLE';
  amountRials: bigint; sourceType: string; sourceId: string; sourceVersion: number; payload: unknown; occurredAt: Date;
}) => { const source = input.sourceType === 'ACCOUNTING_LEDGER_LINE'
  ? await database.accountingLedgerLine.findUnique({ where: { id: input.sourceId }, include: { account: true, voucher: { include: { book: true } } } }) : null;
const sourceAmount = source ? toBigInt(source.debitRials) - toBigInt(source.creditRials) : 0n;
const allowedRoles: Record<typeof input.kind, string[]> = { PURCHASE_CREDIT: ['ASSET'], CORRECTION: ['ASSET', 'LIABILITY'],
  PAYMENT: ['ASSET', 'LIABILITY'], CARRYFORWARD: ['ASSET'], PENALTY: ['EXPENSE'], NON_CREDITABLE: ['EXPENSE'] };
if (!source || input.sourceVersion !== source.evidenceVersion || source.voucher.status !== 'POSTED'
  || source.voucher.book.legalEntityId !== input.legalEntityId || source.voucher.fiscalYearId !== input.fiscalYearId
  || source.voucher.periodId !== input.periodId || sourceAmount !== input.amountRials
  || source.voucher.documentDate.getTime() !== input.occurredAt.getTime()
  || source.account.level !== 'MOIN' || !allowedRoles[input.kind].includes(source.account.statementRole)
  || source.evidenceType !== `VAT_INPUT_${input.kind}`
  || source.evidenceHash !== hashAccountingEvidence(source.evidencePayload)) {
  throw new AccountingCustomerTreasuryError('VAT_INPUT_SOURCE_INVALID', 'شاهد ورودی ارزش افزوده با ردیف سند قطعی و دوره مالی سازگار نیست.', 409);
}
const evidence = { legalEntityId: input.legalEntityId, fiscalYearId: input.fiscalYearId, periodId: input.periodId,
  kind: input.kind, amountRials: input.amountRials, sourceType: input.sourceType, sourceId: input.sourceId,
  sourceVersion: input.sourceVersion, occurredAt: input.occurredAt, payload: input.payload };
const evidenceHash = hashCustomerTreasuryEvidence(evidence);
const persisted = await database.accountingVatInputEvidence.upsert({ where: { sourceType_sourceId_sourceVersion: {
  sourceType: input.sourceType, sourceId: input.sourceId, sourceVersion: input.sourceVersion,
} }, create: { ...input, amountRials: input.amountRials.toString(), payload: json(input.payload),
  evidenceHash }, update: {} });
if (persisted.evidenceHash !== evidenceHash) throw new AccountingCustomerTreasuryError('EVIDENCE_IDENTITY_COLLISION', 'هویت شاهد ارزش افزوده قبلاً با محتوای متفاوت ثبت شده است.', 409);
return persisted; };

export const reconcileVatPeriodPrisma = async (database: PrismaClient, input: { legalEntityId: string; fiscalYearId: string;
  periodId: string; actor: CustomerTreasuryActor;
}) => database.$transaction(async (tx) => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${input.legalEntityId}:${input.fiscalYearId}:${input.periodId}:vat`}))`;
  const vouchers = await tx.accountingLedgerVoucher.findMany({ where: { fiscalYearId: input.fiscalYearId,
    periodId: input.periodId, status: 'POSTED', book: { legalEntityId: input.legalEntityId } }, select: { id: true, contentHash: true } });
  const invoices = await tx.accountingTaxInvoice.findMany({ where: { NOT: { documentKind: 'RETURN', status: 'CANCELLED' }, ledgerVoucherId: { in: vouchers.map(({ id }) => id) } }, include: { lines: true } });
  const inputs = await tx.accountingVatInputEvidence.findMany({ where: { legalEntityId: input.legalEntityId,
    fiscalYearId: input.fiscalYearId, periodId: input.periodId } });
  if (inputs.some((item) => item.evidenceHash !== hashCustomerTreasuryEvidence({ legalEntityId: item.legalEntityId,
    fiscalYearId: item.fiscalYearId, periodId: item.periodId, kind: item.kind, amountRials: toBigInt(item.amountRials),
    sourceType: item.sourceType, sourceId: item.sourceId, sourceVersion: item.sourceVersion,
    occurredAt: item.occurredAt, payload: item.payload }))) {
    throw new AccountingCustomerTreasuryError('VAT_INPUT_EVIDENCE_INVALID', 'اثر انگشت یکی از شواهد ورودی ارزش افزوده معتبر نیست.', 409);
  }
  const vatInput = (kind: string) => inputs.filter((item) => item.kind === kind)
    .reduce((total, item) => total + toBigInt(item.amountRials), 0n);
  const eligiblePurchaseTaxRials = vatInput('PURCHASE_CREDIT');
  const correctionRials = vatInput('CORRECTION');
  const paymentRials = vatInput('PAYMENT');
  const carryforwardRials = vatInput('CARRYFORWARD');
  const penaltyRials = vatInput('PENALTY');
  const nonCreditableRials = vatInput('NON_CREDITABLE');
  const signOf = (documentKind: string) => ['RETURN', 'CREDIT_NOTE', 'CANCELLATION'].includes(documentKind) ? -1n : 1n;
  const salesTaxRials = invoices.reduce((total, invoice) => total + signOf(invoice.documentKind) * toBigInt(invoice.taxRials), 0n);
  const exemptRials = invoices.reduce((total, invoice) => total + signOf(invoice.documentKind)
    * invoice.lines.filter((line) => line.exempt).reduce((subtotal, line) => subtotal + toBigInt(line.rawBaseAmount), 0n), 0n);
  const taxpayerInvoiceStates = invoices.map((invoice) => ({ id: invoice.id, status: invoice.status,
    externalUniqueTaxId: invoice.externalUniqueTaxId ?? null })).sort((left, right) => left.id.localeCompare(right.id));
  const taxpayerStateSnapshot = { invoices: taxpayerInvoiceStates, capturedAt: new Date().toISOString() };
  const ledgerControlHash = hashCustomerTreasuryEvidence({ voucherHashes: vouchers.map(({ contentHash }) => contentHash).sort(),
    salesTaxRials, exemptRials, eligiblePurchaseTaxRials, correctionRials, paymentRials, carryforwardRials,
    penaltyRials, nonCreditableRials, inputEvidence: inputs.map((item) => ({ id: item.id, hash: item.evidenceHash })) });
  const sourceHash = hashCustomerTreasuryEvidence({ ledgerControlHash, taxpayerInvoiceStates });
  const prior = await tx.accountingVatReconciliation.findFirst({ where: { legalEntityId: input.legalEntityId,
    fiscalYearId: input.fiscalYearId, periodId: input.periodId }, orderBy: { revision: 'desc' } });
  if (prior?.sourceHash === sourceHash) return prior;
  return tx.accountingVatReconciliation.create({ data: { legalEntityId: input.legalEntityId,
    fiscalYearId: input.fiscalYearId, periodId: input.periodId, revision: (prior?.revision ?? 0) + 1,
    supersedesId: prior?.id, sourceHash, salesTaxRials: salesTaxRials.toString(),
    eligiblePurchaseTaxRials: eligiblePurchaseTaxRials.toString(), correctionRials: correctionRials.toString(),
    paymentRials: paymentRials.toString(), carryforwardRials: carryforwardRials.toString(),
    penaltyRials: penaltyRials.toString(), exemptRials: exemptRials.toString(),
    nonCreditableRials: nonCreditableRials.toString(), taxpayerStateSnapshot: json(taxpayerStateSnapshot),
    ledgerControlHash, status: 'RECONCILED', createdBy: input.actor.id } });
}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

export const recordTaxSubmissionAttemptPrisma = async (database: PrismaClient, input: { outboxMessageId: string;
  requestHash: string; claimStartedAt: Date; status: 'SUCCEEDED' | 'FAILED' | 'UNKNOWN'; safeResponse?: unknown; receiptNumber?: string; errorCode?: string;
  externalUniqueTaxId?: string;
}) => database.$transaction(async (tx) => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${input.outboxMessageId}))`;
  const message = await tx.accountingTaxOutboxMessage.findUnique({ where: { id: input.outboxMessageId }, include: { attempts: true } });
  if (!message) throw new AccountingCustomerTreasuryError('TAX_OUTBOX_NOT_FOUND', 'درخواست ارسال صورتحساب مالیاتی پیدا نشد.', 404);
  const succeeded = message.attempts.find(attempt => attempt.requestHash === input.requestHash && attempt.status === 'SUCCEEDED');
  if (succeeded) return succeeded;
  if (message.status === 'SENT') throw new AccountingCustomerTreasuryError('TAX_OUTBOX_ALREADY_SENT', 'این درخواست مالیاتی قبلاً ارسال شده است.', 409);
  if (message.status !== 'PROCESSING' || message.claimedAt?.getTime() !== input.claimStartedAt.getTime()) {
    throw new AccountingCustomerTreasuryError('TAX_SUBMISSION_OWNERSHIP_LOST', 'مالکیت ارسال مالیاتی تغییر کرده است.', 409);
  }
  if (!message.channelId) throw new AccountingCustomerTreasuryError('TAX_CHANNEL_REQUIRED', 'درخواست مالیاتی هنوز به کانال مؤثر متصل نشده است.', 409);
  if (input.status === 'SUCCEEDED' && !input.externalUniqueTaxId?.trim()) {
    throw new AccountingCustomerTreasuryError('EXTERNAL_TAX_ID_REQUIRED', 'شناسه یکتای مالیاتی برای ارسال موفق الزامی است.', 400);
  }
  const attemptedAt = new Date();
  const attempt = await tx.accountingTaxSubmissionAttempt.create({ data: { outboxMessageId: message.id,
    attemptNumber: message.attempts.length + 1, requestHash: input.requestHash, status: input.status,
    safeResponse: input.safeResponse == null ? undefined : sanitizeProviderResponse(input.safeResponse), receiptNumber: input.receiptNumber,
    errorCode: input.errorCode, attemptedAt, completedAt: attemptedAt } });
  await tx.accountingTaxOutboxMessage.update({ where: { id: message.id }, data: input.status === 'SUCCEEDED'
    ? { status: 'SENT', claimedAt: null }
    : input.status === 'UNKNOWN' ? { status: 'UNKNOWN', claimedAt: null }
    : { status: 'RETRY_PENDING', claimedAt: null, availableAt: new Date(attemptedAt.getTime() + 60_000) } });
  if (input.status === 'SUCCEEDED') await tx.accountingTaxInvoice.update({ where: { id: message.taxInvoiceId }, data: {
    status: 'SUBMITTED', externalUniqueTaxId: input.externalUniqueTaxId!.trim(),
  } });
  return attempt;
}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

export type TaxpayerSubmissionAdapter = (input: { channelKind: 'DIRECT' | 'TRUSTED_COMPANY'; providerName?: string;
  credential: string; requestIdentity: string; protocolVersion: string; payload: unknown;
}) => Promise<{ externalUniqueTaxId: string; receiptNumber?: string; safeResponse?: unknown }>;

export const processNextTaxOutboxMessagePrisma = async (database: PrismaClient, dependencies: {
  resolveSecret: (reference: string, safeKeyVersion: string) => Promise<string>;
  submit: TaxpayerSubmissionAdapter; now?: () => Date;
}) => {
  const now = dependencies.now?.() ?? new Date();
  const staleBefore = new Date(now.getTime() - 5 * 60_000);
  const claimed = await database.$transaction(async (tx) => {
    const stale = await tx.accountingTaxOutboxMessage.findMany({ where: { status: 'PROCESSING',
      OR: [{ claimedAt: { lt: staleBefore } }, { claimedAt: null }] }, take: 100 });
    for (const interrupted of stale) {
      await tx.accountingTaxOutboxMessage.updateMany({ where: { id: interrupted.id, status: 'PROCESSING',
        claimedAt: interrupted.claimedAt }, data: { status: 'UNKNOWN', claimedAt: null } });
    }
    const candidate = await tx.accountingTaxOutboxMessage.findFirst({ where: {
      channelId: { not: null }, status: { in: ['PENDING', 'RETRY_PENDING'] }, availableAt: { lte: now },
    }, orderBy: { availableAt: 'asc' } });
    if (!candidate) return null;
    const result = await tx.accountingTaxOutboxMessage.updateMany({ where: { id: candidate.id,
      status: { in: ['PENDING', 'RETRY_PENDING'] }, availableAt: { lte: now } }, data: { status: 'PROCESSING', claimedAt: now } });
    return result.count === 1 ? candidate : null;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  if (!claimed) return null;
  const message = await database.accountingTaxOutboxMessage.findUniqueOrThrow({ where: { id: claimed.id },
    include: { taxInvoice: { include: { lines: true } } } });
  const channel = await database.accountingTaxSubmissionChannel.findUniqueOrThrow({ where: { id: message.channelId! } });
  const voucher = message.taxInvoice.ledgerVoucherId
    ? await database.accountingLedgerVoucher.findUnique({ where: { id: message.taxInvoice.ledgerVoucherId }, include: { book: true } }) : null;
  if (!voucher || voucher.book.legalEntityId !== channel.legalEntityId || channel.healthStatus !== 'ACTIVE') {
    await database.accountingTaxOutboxMessage.update({ where: { id: message.id }, data: { status: 'NEEDS_CHANNEL' } });
    throw new AccountingCustomerTreasuryError('TAX_CHANNEL_NOT_EFFECTIVE', 'کانال مالیاتی به واحد گزارشگر صورتحساب تعلق ندارد یا فعال نیست.', 409);
  }
  const payload = { internalSerial: message.taxInvoice.internalSerial, documentKind: message.taxInvoice.documentKind,
    referenceTaxInvoiceId: message.taxInvoice.referenceTaxInvoiceId, issuedAt: message.taxInvoice.issuedAt,
    netRials: message.taxInvoice.netRials.toString(), taxRials: message.taxInvoice.taxRials.toString(),
    lines: message.taxInvoice.lines.map((line) => ({ sourceLineId: line.sourceLineId, productRowId: line.productRowId,
      quantity: line.quantity.toString(), taxRuleId: line.taxRuleId, taxRuleVersion: line.taxRuleVersion,
      rawBaseAmount: line.rawBaseAmount.toString(), roundedTaxRials: line.roundedTaxRials.toString(), exempt: line.exempt })) };
  const requestHash = hashCustomerTreasuryEvidence({ requestIdentity: message.requestIdentity, payload });
  let providerRequestStarted = false;
  try {
    const credential = await dependencies.resolveSecret(channel.secretReference, channel.safeKeyVersion);
    // The committed PROCESSING claim pins the immutable invoice/payload,
    // request identity and channel before the external call. Completed attempt
    // evidence remains append-only; it is never rewritten to track progress.
    const current = await database.accountingTaxOutboxMessage.findUniqueOrThrow({ where: { id: message.id } });
    if (current.status !== 'PROCESSING' || current.claimedAt?.getTime() !== now.getTime()) {
      throw new AccountingCustomerTreasuryError('TAX_SUBMISSION_OWNERSHIP_LOST', 'مالکیت ارسال مالیاتی تغییر کرده است.', 409);
    }
    providerRequestStarted = true;
    const result = await dependencies.submit({ channelKind: channel.kind as 'DIRECT' | 'TRUSTED_COMPANY',
      providerName: channel.providerName ?? undefined, credential, requestIdentity: message.requestIdentity,
      protocolVersion: message.protocolVersion, payload });
    return await recordTaxSubmissionAttemptPrisma(database, { outboxMessageId: message.id, requestHash, claimStartedAt: now, status: 'SUCCEEDED',
      externalUniqueTaxId: result.externalUniqueTaxId, receiptNumber: result.receiptNumber, safeResponse: result.safeResponse });
  } catch (error) {
    if (!(error instanceof AccountingCustomerTreasuryError && error.code === 'TAX_SUBMISSION_OWNERSHIP_LOST')) {
      await recordTaxSubmissionAttemptPrisma(database, { outboxMessageId: message.id, requestHash,
        claimStartedAt: now,
        status: providerRequestStarted ? 'UNKNOWN' : 'FAILED',
        errorCode: providerRequestStarted ? 'TAX_SUBMISSION_OUTCOME_UNKNOWN' : 'TAX_SUBMISSION_NOT_STARTED',
        safeResponse: { category: providerRequestStarted ? 'PROVIDER_OUTCOME_UNKNOWN' : 'LOCAL_PREPARATION_FAILURE' } });
    }
    throw error;
  }
};
