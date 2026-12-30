import { recordPendingProduct } from './customerAdvanceBalance';
import { internalContracts } from './accountingPartnerWorkspace';
import { customerCompoundCommandWithin } from './accountingCustomerCommand';
import { advanceShares } from './customerAdvanceRelease';
import { readLogisticsReportContractQuantities } from './shipmentQuantityProjectionStore';
import { amountInToman } from './sellerCommitments/money';
import { isCommerciallyFinal } from './ordinaryContractLifecycle';
import { awaitingExitValue } from './customerAdvanceBalance';
import { Prisma } from '@prisma/client';
import { hashAccountingEvidence } from './accountingLedgerFoundation';
import { AccountingCustomerTreasuryError, type CustomerTreasuryActor } from './accountingCustomerTreasury';
import { projectCustomerAccountPrisma, requireCustomerConsumptionDate, requireSettlementSource } from './accountingCustomerTreasuryPrisma';
import { requireCustomerReceiptSourceDate } from './accountingCustomerReceiptSource';
import { requireAllocationReservationWithin } from './accountingCustomerAllocationFence';

type Projection = Awaited<ReturnType<typeof projectCustomerAccountPrisma>>;
type Contract = Prisma.SalesContractGetPayload<{ select: typeof contractSelect }> & {internal?:{needsReview:boolean;awaitingExitRials:bigint;hash:string}};
const contractSelect = {
  id: true, commercialRevision: true, commercialFlowVersion: true, status: true, isInactive: true,
  salesApprovalRevision: true, customerAcceptanceRevision: true, totalAmount: true, currency: true,
} as const;
export type Designation = {
  originId?: string; release?: boolean;
  receiptId?: string; creditItemId?: string; contractId: string; version: string; amountRials: bigint;
};

export function allocationVersion(account: Projection) {
  return hashAccountingEvidence({
    profile: account.profile.id,
    items: account.activityItems.map(row => [row.id, row.contractId, row.ledgerVoucherId, row.kind, row.remainingRials, row.freeRials]).sort(),
    receipts: account.receipts.map(row => [row.id, row.checkInstrumentId, row.source.hash, row.remainingRials, row.freeRials, row.refundableRials]).sort(),
    movements: account.advanceMovements.map(row => row.id),
  });
}

export async function previewAdvances(tx: Prisma.TransactionClient, contracts: Contract[], account: Pick<Projection,"advanceMovements">, snapshot: string, asOf: Date, pending?: Map<string,string[]>) {
  const eligible = contracts.filter(isCommerciallyFinal);
  const contractIds = eligible.filter(row=>!row.internal).map(row => row.id);
  const result = new Map<string, { grossRials: bigint; awaitingExitRials: bigint; designatedRials: bigint; version: string; needsReview: boolean }>();
  if (!eligible.length) return result;
  const items = await tx.contractItem.findMany({ where: { contractId: { in: contractIds }, retiredAt: null },
    orderBy: { id: 'asc' }, select: { id: true, contractId: true, totalPrice: true, productType: true, ...(pending ? {product:{select:{namePersian:true}}} : {}) } });
  const facts = items.length ? await readLogisticsReportContractQuantities(tx, contractIds, asOf.toISOString()) : null;
  const quantities = new Map(facts?.projection.rows.map(row => [row.contractItemId, row]));
  for (const contract of eligible) {
    const total = contract.totalAmount && amountInToman(contract.totalAmount, contract.currency)?.mul(10);
    if (!total || !total.isInteger() || total.isNegative()) continue;
    const gross = BigInt(total.toFixed(0));
    let needsReview = contract.internal?.needsReview ?? false;
    const lines = items.filter(item => item.contractId === contract.id && item.productType?.toLowerCase() !== 'service').map(item => {
      const row = quantities.get(item.id);
      if (!row?.quantities || row.health !== 'CURRENT') needsReview = true;
      if (pending && row?.quantities && row.health === 'CURRENT') {
        recordPendingProduct(pending, contract.id, item.product?.namePersian, row.unit, row.quantities);
      }
      return { id: item.id, gross: item.totalPrice.toFixed(), contracted: row?.quantities?.contracted ?? '1',
        approvedGrossContracted: row?.quantities?.approvedGrossContracted,
        dispatched: row?.quantities?.physicallyDispatched ?? '0' };
    });
    const awaitingExitRials = contract.internal?.awaitingExitRials ?? awaitingExitValue(gross, lines);
    const designatedRials = account.advanceMovements.filter(row => row.contractId === contract.id).reduce((sum, row) => sum + row.deltaRials, 0n);
    const version = hashAccountingEvidence({ snapshot, lines, needsReview, ...(contract.internal && {internal:contract.internal}), contractId: contract.id, revision: contract.commercialRevision,
      status: contract.status, gross, awaitingExitRials, designatedRials });
    result.set(contract.id, { grossRials:gross, awaitingExitRials, designatedRials, version, needsReview });
  }
  return result;
}

const stale = (): never => { throw new AccountingCustomerTreasuryError('ADVANCE_CHANGED',
  'مانده، مالکیت یا نسخه قرارداد تغییر کرده است. پیش‌نمایش تخصیص را دوباره بررسی کنید.', 409); };

type Plan = {
  actor: CustomerTreasuryActor; profileId: string; customerId: string; sourcePlanHash: string;
  correlationId: string; occurredAt: Date; bookId: string; reason: string; designations: Designation[]; allocationVersion?: string;
};

/** Opening approval is itself the immutable command. No second allocation or posting. */
export async function designateOpeningWithin(tx: Prisma.TransactionClient, input: Omit<Plan, 'sourcePlanHash' | 'designations'>,
  openingEvidenceHash: string, shares: Omit<Designation, 'version' | 'release' | 'originId'>[]) {
  await requireAllocationReservationWithin(tx, input.profileId);
  const account = await projectCustomerAccountPrisma(tx, { profileId: input.profileId, asOf: new Date() });
  const contracts = await tx.salesContract.findMany({ where: { id: { in: shares.map(row => row.contractId) },
    customerId: input.customerId, partnerKind: null, partnerCaseId: null, partnerCaseLink: null }, select: contractSelect });
  const previews = await previewAdvances(tx, contracts, account, allocationVersion(account), new Date());
  const designations = shares.map(row => ({ ...row, version: previews.get(row.contractId)?.version ?? stale() }));
  const command = { kind: 'ALLOCATION', confirmed: true, openingEvidenceHash, sourceAllocations: [],
    designations: designations.map(row => ({ ...row, amountRials: row.amountRials.toString() })) };
  const sourcePlanHash = hashAccountingEvidence(command);
  const { profileId, actor, correlationId: idempotencyKey } = input;
  await tx.accountingCustomerAllocationIntent.create({ data: {
    profileId, accountId: profileId, ownerId: actor.id, idempotencyKey, commandHash: sourcePlanHash, command,
  } });
  const result = await customerCompoundCommandWithin(tx, { profileId, kind: 'ALLOCATION', idempotencyKey, actor, payload: command },
    async () => ({ id: idempotencyKey, allocationIds: [], movementIds: await designateWithin(tx, { ...input, sourcePlanHash, designations }) }));
  await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
  return result.movementIds;
}

export async function designateWithin(tx: Prisma.TransactionClient, input: Plan) {
  await requireAllocationReservationWithin(tx, input.profileId, input);
  const ids = [...new Set(input.designations.map(row => row.contractId))].sort();
  if (ids.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM sales_contracts WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`);
  const profile=await tx.accountingCustomerProfile.findUniqueOrThrow({where:{id:input.profileId}});
  const contracts = profile.partySourceKind==='PARTNER' ? await internalContracts(tx,profile.partySourceId,new Date())
    : await tx.salesContract.findMany({ where: { id: { in: ids }, customerId: input.customerId,
    partnerKind: null, partnerCaseId: null, partnerCaseLink: null }, select: contractSelect });
  const account = await projectCustomerAccountPrisma(tx, { profileId: input.profileId, asOf: new Date() });
  const snapshot = allocationVersion(account);
  if (input.allocationVersion !== undefined && snapshot !== input.allocationVersion) return stale();
  const previews = await previewAdvances(tx, contracts, account, snapshot, new Date());
  const remaining = new Map<string, bigint>();
  const result: string[] = [];
  for (const row of input.designations) {
    const contract = contracts.find(item => item.id === row.contractId);
    if (row.originId) {
      const share = advanceShares(account.advanceMovements).find(item => item.origin.id === row.originId);
      if (!share || snapshot !== input.allocationVersion || row.amountRials <= 0n ||
        share.remaining - share.reserved < row.amountRials || share.origin.receiptId !== (row.receiptId ?? null)
        || share.origin.creditItemId !== (row.creditItemId ?? null)
        || account.advanceMovements.some(item => item.occurredAt > input.occurredAt &&
          (item.id === row.originId || item.originId === row.originId))) return stale();
      const { receiptId, creditItemId, contractId } = share.origin;
      if (row.release ? contractId !== row.contractId || row.version !== snapshot
        : contractId === row.contractId || previews.get(row.contractId)?.version !== row.version) return stale();
      const common = { receiptId, creditItemId, profileId: input.profileId, actorId: input.actor.id,
        occurredAt: input.occurredAt, reason: input.reason.trim(), commandKey: input.correlationId };
      const outgoing = await tx.accountingCustomerAdvanceMovement.create({ data: {
        ...common, contractId, originId: row.originId, deltaRials: (-row.amountRials).toString(),
        kind: row.release ? 'RELEASE' : 'TRANSFER_OUT',
      } });
      result.push(outgoing.id);
      if (!row.release) {
        const incoming = await tx.accountingCustomerAdvanceMovement.create({ data: {
          ...common, contractId: row.contractId, originId: outgoing.id, deltaRials: row.amountRials.toString(), kind: 'TRANSFER_IN',
        } });
        result.push(incoming.id);
      }
      continue;
    }
    if (!contract || previews.get(contract.id)?.version !== row.version || !row.version) return stale();
    const source = { receiptId: row.receiptId, creditItemId: row.creditItemId };
    await requireCustomerConsumptionDate(tx, source, input.occurredAt);
    let free: bigint;
    if (row.receiptId) {
      const receipt = account.receipts.find(item => item.id === row.receiptId);
      if (!receipt || receipt.adjustments.some(item => item.occurredAt > input.occurredAt)) return stale();
      await requireCustomerReceiptSourceDate(tx, receipt, input.occurredAt);
      await requireSettlementSource(tx, receipt.postedVoucherId, input.bookId, input.occurredAt);
      if (receipt.source.type === 'CHECK_INSTRUMENT' || receipt.componentKind === 'CHECK') {
        const check = receipt.checkInstrumentId && await tx.accountingCheckInstrument.findUnique({ where: { id: receipt.checkInstrumentId } });
        if (!check || ['BOUNCED', 'RETURNED', 'CANCELLED', 'REPLACED'].includes(check.status)) return stale();
      }
      free = receipt.freeRials;
    } else {
      const credit = account.openItems.find(item => item.id === row.creditItemId && item.kind === 'CREDIT');
      if (!credit || credit.sourceKind === 'DISCOUNT') return stale();
      await requireSettlementSource(tx, credit.ledgerVoucherId, input.bookId, input.occurredAt);
      free = credit.freeRials;
    }
    const key = row.receiptId ? 'r:' + row.receiptId : 'c:' + row.creditItemId;
    const next = (remaining.get(key) ?? free) - row.amountRials;
    if (next < 0n || row.amountRials <= 0n) return stale();
    remaining.set(key, next);
    const movement = await tx.accountingCustomerAdvanceMovement.create({ data: {
      ...source, profileId: input.profileId, contractId: row.contractId, kind: 'DESIGNATE', commandKey: input.correlationId,
      reason: input.reason.trim(), actorId: input.actor.id, occurredAt: input.occurredAt, deltaRials: row.amountRials.toString(),
    } });
    result.push(movement.id);
  }
  return result;
}
