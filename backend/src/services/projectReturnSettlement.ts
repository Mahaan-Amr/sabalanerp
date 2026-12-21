import type { Prisma } from '@prisma/client';
import type { CustomerTreasuryActor } from './accountingCustomerTreasury';
import { requireAllocationReservationWithin } from './accountingCustomerAllocationFence';
import { customerCompoundCommandWithin } from './accountingCustomerCommand';
import { requireSettlementSource, allocateCustomerCreditPrisma, projectCustomerAccountPrisma, reverseCustomerAllocationPrisma } from './accountingCustomerTreasuryPrisma';
import { hashAccountingEvidence } from './accountingLedgerFoundation';
import { StoneReturnAllocationError } from './stoneReturnAllocationRules';
import type { ProjectReturnReview } from './projectReturnAllocations';
import { parseExactQuantityAtoms as atoms, formatExactQuantityAtoms as format } from './exactQuantity';
import { deliverReturnWithin, undoDeliveryWithin } from './projectReturnDelivery';
import { requireCustomerReversalManager } from './accountingCustomerTreasury';

export function splitReturnCredit(final: bigint, redelivery: bigint, debt: bigint) {
  if (final < 0n || redelivery < 0n || debt < 0n) throw new RangeError();
  const free = final > debt ? final - debt : 0n;
  const offset = debt < final + redelivery ? debt : final + redelivery;
  return { offset, free, designated: final + redelivery - offset - free };
}

type Tx = Prisma.TransactionClient;
type Review = ProjectReturnReview;
type Row = Review['items'][number]['rows'][number];
export type ReturnShare = Row & {
  itemId: string; unit: string; amountRials: string; finalQuantity: string;
  sellerConsultation: string; redeliveryRials: string;
};
export type ReturnGroup = {
  draftId: string; caseId: string; profileId: string; contractId: string; referenceInvoiceId: string | null;
  rows: ReturnShare[]; amountRials: string; offsetRials: string; freeRials: string; designatedRials: string;
  allocations: { openItemId: string; amountRials: string }[];
};
type Context = {
  actor: CustomerTreasuryActor; bookId: string; periodId: string; fiscalYearId: string;
  documentDate: Date; receivableLedgerId: string; customerAdvanceLedgerId: string;
};
function conflict(): never {
  throw new StoneReturnAllocationError(409, 'مرجع فروش، حساب، هماهنگی فروشنده و ماندهٔ مرجوعی را بررسی کنید.');
}

export function priceReturnSplit(total: bigint, quantity: string, redelivery = '0') {
  const count = atoms(quantity), again = atoms(redelivery);
  if (again < 0n || again > count || count <= 0n || total < 0n) return conflict();
  return { finalQuantity: format(count - again), redeliveryRials: ((total * again + count / 2n) / count).toString() };
}

export async function planProjectReturnWithin(tx: Tx, review: Review, preview = false) {
  if (review.allocationStatus !== 'ALLOCATION_COMPLETE' || !review.draft) return conflict();
  const groups = new Map<string, ReturnGroup>();
  for (const item of review.items) {
    if (!item.rows.length) continue;
    if (!item.sellerConsultation || !item.draftAmountRials || item.allocationError) return conflict();
    for (const [index, row] of item.rows.entries()) {
      if (!row.netRateRials || !row.selectedServices) return conflict();
      const party = 'financialParty' in row ? row.financialParty : { kind: 'CUSTOMER', id: review.receipt.customerId };
      const partner = 'partnerCaseId' in row && row.partnerCaseId;
      const contractId = partner ? (await tx.partnerSaleCase.findUnique({ where: { id: partner },
        select: { internalRecordId: true } }))?.internalRecordId : row.contractId;
      if (!contractId || !!partner !== (party.kind === 'PARTNER')) return conflict();
      const profiles = await tx.accountingCustomerProfile.findMany({ where: {
        partySourceKind: party.kind, partySourceId: party.id, activeTo: null }, select: { id: true } });
      if (profiles.length !== 1) return conflict();
      const profileId = profiles[0].id;
      if (!preview) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'customer-account:' + party.id}))`;
        await requireAllocationReservationWithin(tx, profileId);
      }
      const referenceInvoiceId = 'originalInvoiceId' in row ? row.originalInvoiceId : null;
      const key = JSON.stringify([profileId, contractId, referenceInvoiceId, 'financialRecordId' in row && row.financialRecordId]);
      const group: ReturnGroup = groups.get(key) ?? { caseId: review.receipt.id, draftId: review.draft.id, profileId,
        contractId, referenceInvoiceId, amountRials: '0', offsetRials: '0', freeRials: '0', designatedRials: '0', rows: [], allocations: [] };
      const total = item.priceLines.filter(line => line.sourceIndex === index).reduce((sum, line) =>
        sum + BigInt(line.amount) + line.services.reduce((subtotal, service) => subtotal + BigInt(service.amount), 0n), 0n);
      group.rows.push({ ...row, itemId: item.id, unit: item.unit, sellerConsultation: item.sellerConsultation,
        amountRials: total.toString(), ...priceReturnSplit(total, row.quantity, row.redeliveryQuantity) });
      group.amountRials = (BigInt(group.amountRials) + total).toString();
      groups.set(key, group);
    }
  }
  for (const group of groups.values()) {
    const { activityItems } = await projectCustomerAccountPrisma(tx, { profileId: group.profileId, asOf: new Date() });
    const first = group.rows[0];
    const debts = activityItems.filter(item => item.kind === 'RECEIVABLE' && item.contractId === group.contractId &&
      (group.referenceInvoiceId ? (item.invoiceId ?? item.correctionInvoiceId) === group.referenceInvoiceId :
        item.sourceKind === 'OPENING' && 'financialRecordId' in first && item.financialRecordId === first.financialRecordId));
    if ((group.referenceInvoiceId && debts.filter(item => item.invoiceId === group.referenceInvoiceId).length !== 1) || !BigInt(group.amountRials)) return conflict();
    let remaining = BigInt(group.amountRials);
    for (const debt of debts) {
      const used = debt.remainingRials < remaining ? debt.remainingRials : remaining;
      if (used > 0n) group.allocations.push({ openItemId: debt.id, amountRials: used.toString() });
      remaining -= used;
    }
    const total = BigInt(group.amountRials);
    const again = group.rows.reduce((sum, row) => sum + BigInt(row.redeliveryRials), 0n);
    const split = splitReturnCredit(total - again, again, total - remaining);
    group.offsetRials = split.offset.toString();
    group.designatedRials = split.designated.toString();
    group.freeRials = split.free.toString();
  }
  return [...groups.values()];
}

export async function settleProjectReturnWithin(tx: Tx, group: ReturnGroup, creditItemId: string, context: Context) {
  const { actor, documentDate } = context;
  const { profileId, contractId, draftId } = group;
  const offset = group.allocations.reduce((sum, line) => sum + BigInt(line.amountRials), 0n);
  if (offset !== BigInt(group.offsetRials) || BigInt(group.designatedRials) < 0n || BigInt(group.freeRials) < 0n ||
      offset + BigInt(group.designatedRials) + BigInt(group.freeRials) !== BigInt(group.amountRials)) return conflict();
  const credit = await tx.accountingCustomerOpenItem.findUnique({ where: { id: creditItemId }, include: {
    invoice: true, sourceSettlements: true, allocationLines: true, advanceMovements: true,
  } });
  if (!credit || credit.kind !== 'CREDIT' || credit.sourceKind !== 'PROJECT_RETURN' || credit.profileId !== profileId ||
      credit.contractId !== contractId || (credit.invoice?.referenceInvoiceId ?? null) !== group.referenceInvoiceId ||
      credit.originalRials.toFixed() !== group.amountRials || credit.sourceSettlements.length ||
      credit.advanceMovements.length || credit.allocationLines.length || actor.profile === 'VIEWER') return conflict();
  await requireAllocationReservationWithin(tx, profileId);
  await requireSettlementSource(tx, credit.invoice?.ledgerVoucherId ?? credit.ledgerVoucherId, context.bookId, documentDate);
  const key = 'project-return-offset:' + draftId + ':' + creditItemId;
  const reason = 'تهاتر مرجوعی پروژه و اختصاص مانده برای ارسال مجدد';
  const designations = group.designatedRials === '0' ? [] : [{ creditItemId, contractId, amountRials: group.designatedRials }];
  const payload = { kind: 'ALLOCATION', confirmed: true, draftId, creditItemId, reason, designations,
    sourceAllocations: group.allocations.length ? [{ creditItemId, allocations: group.allocations }] : [] };
  const sourcePlanHash = hashAccountingEvidence(payload);
  await tx.accountingCustomerAllocationIntent.create({ data: { profileId, accountId: profileId, ownerId: actor.id,
    idempotencyKey: key, commandHash: sourcePlanHash, command: payload } });
  return customerCompoundCommandWithin(tx, { idempotencyKey: key, profileId, kind: 'ALLOCATION', actor, payload }, async () => {
    const allocationIds: string[] = [], movementIds: string[] = [];
    if (group.allocations.length) {
      const child = await allocateCustomerCreditPrisma(tx, { ...context, creditItemId, reason, reference: draftId,
        idempotencyKey: key + ':' + creditItemId, sourcePlanHash, correlationId: key, parentCommandKey: key,
        allocations: group.allocations.map(line => ({ ...line, amountRials: BigInt(line.amountRials) })) });
      allocationIds.push(child.id);
    }
    for (const designation of designations) {
      const movement = await tx.accountingCustomerAdvanceMovement.create({ data: {
        kind: 'DESIGNATE', commandKey: key, profileId, contractId, creditItemId, actorId: actor.id, reason,
        occurredAt: documentDate, deltaRials: designation.amountRials,
      } });
      movementIds.push(movement.id);
    }
    return { id: key, allocationIds, movementIds };
  });
}

export async function applyProjectReturnWithin(tx: Tx, plan: ReturnGroup[], credits: { creditItemId: string; delivery?: Awaited<ReturnType<typeof deliverReturnWithin>> }[], context: Context) {
  if (!plan.length || plan.length !== credits.length || new Set(credits.map(row => row.creditItemId)).size !== plan.length) return conflict();
  const effects: Array<{ creditItemId: string; draftId: string;
    command: Awaited<ReturnType<typeof settleProjectReturnWithin>>; delivery: Awaited<ReturnType<typeof deliverReturnWithin>> }> = [];
  for (const [index, group] of plan.entries()) {
    const { creditItemId } = credits[index];
    const command = await settleProjectReturnWithin(tx, group, creditItemId, context);
    const delivery = credits[index].delivery ?? await deliverReturnWithin(tx, group, context.actor.id);
    effects.push({ creditItemId, draftId: group.draftId, command, delivery });
  }
  return effects;
}

export async function reverseProjectReturnWithin(tx: Tx, effects: Awaited<ReturnType<typeof applyProjectReturnWithin>>,
  context: Context, reason: string) {
  requireCustomerReversalManager(context.actor);
  if (!effects.length || reason.trim().length < 8) return conflict();
  const reversals: string[] = [];
  for (const { creditItemId, draftId, command, delivery } of effects) {
    const credit = await tx.accountingCustomerOpenItem.findUniqueOrThrow({ where: { id: creditItemId },
      include: { sourceSettlements: true, allocationLines: true, advanceMovements: true, profile: true } });
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'customer-account:' + credit.profile.partySourceId}))`;
    await requireAllocationReservationWithin(tx, credit.profileId);
    if (credit.sourceKind !== 'PROJECT_RETURN' || credit.allocationLines.length ||
        command.id !== 'project-return-offset:' + draftId + ':' + creditItemId ||
        credit.sourceSettlements.length !== command.allocationIds.length || credit.advanceMovements.length !== command.movementIds.length ||
        credit.sourceSettlements.some(row => !command.allocationIds.includes(row.id) || row.reversedById) ||
        credit.advanceMovements.some(row => !command.movementIds.includes(row.id) || row.commandKey !== command.id)) return conflict();
    for (const row of credit.advanceMovements) {
      await tx.accountingCustomerAdvanceMovement.create({ data: {
        kind: 'RELEASE', commandKey: 'reverse:' + command.id, profileId: credit.profileId, contractId: row.contractId,
        creditItemId, originId: row.id, actorId: context.actor.id, reason, occurredAt: context.documentDate,
        deltaRials: row.deltaRials.negated(),
      } });
    }
    for (const allocationId of command.allocationIds) {
      const result = await reverseCustomerAllocationPrisma(tx, { ...context, allocationId, reason, reference: draftId,
        projectReturnDraftId: draftId, idempotencyKey: 'reverse-project-return:' + allocationId, correlationId: command.id });
      reversals.push(result.id);
    }
    await tx.accountingCustomerCommand.create({ data: {
      kind: 'RETURN_CORRECTION', profileId: credit.profileId, createdBy: context.actor.id,
      idempotencyKey: 'return-correction:' + creditItemId,
      commandHash: hashAccountingEvidence({ draftId, reason, creditItemId, command, delivery }),
      result: { creditItemId, draftId, reason },
    } });
    await undoDeliveryWithin(tx, delivery.flatMap(row => row.evidenceIds), draftId, context.actor.id);
  }
  return reversals;
}

export async function previewProjectReturnWithin(tx: Tx, review: Review) {
  if (review.allocationStatus !== 'ALLOCATION_COMPLETE') return;
  if (review.items.some(item => item.rows.length && !item.sellerConsultation)) {
    return { groups: [], message: 'برای پیش‌نمایش تسویه، نتیجهٔ هماهنگی با فروشنده را ثبت کنید.' };
  }
  try {
    const plan = await planProjectReturnWithin(tx, review, true);
    const used = new Map<string,bigint>();
    const groups: Array<{ contractNumber: string; freeRials: string; designatedRials: string; offsetRials: string;
      rows: Array<Record<string, string>> }> = [];
    for (const group of plan) {
      const delivery = await deliverReturnWithin(tx, group, '', used);
      groups.push({ contractNumber: group.rows[0].contractNumber, freeRials: group.freeRials,
        designatedRials: group.designatedRials, offsetRials: group.offsetRials,
        rows: group.rows.map((row,index) => ({ unit: row.unit, product: review.items.find(item => item.id === row.itemId)!.productName,
          finalQuantity: row.finalQuantity, redeliveryRials: row.redeliveryRials,
          finalRials: (BigInt(row.amountRials) - BigInt(row.redeliveryRials)).toString(),
          reopenedQuantity: delivery[index].reopenedQuantity, pendingRedeliveryQuantity: delivery[index].pendingRedeliveryQuantity })) });
    }
    return { groups };
  } catch (error) {
    if (!(error instanceof StoneReturnAllocationError)) throw error;
    return { groups: [], message: error.message };
  }
}
