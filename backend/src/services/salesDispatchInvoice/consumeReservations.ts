import { randomUUID } from 'node:crypto';
import type { Prisma, AccountingCustomerPostingRule } from '@prisma/client';
import { activeReservations } from './reservations';
import { AccountingCustomerTreasuryError, type CustomerTreasuryActor } from '../accountingCustomerTreasury';
import { requireAllocationReservationWithin } from '../accountingCustomerAllocationFence';
import { hashAccountingEvidence } from '../accountingLedgerFoundation';
import { customerCompoundCommandWithin } from '../accountingCustomerCommand';
import { allocateCustomerCreditPrisma, allocateCustomerReceiptPrisma } from '../accountingCustomerTreasuryPrisma';

type Tx = Prisma.TransactionClient;
export type DispatchContext = {
  invoiceId: string; exitId: string; profileId: string; actor: CustomerTreasuryActor;
  bookId: string; periodId: string; fiscalYearId: string; rule: AccountingCustomerPostingRule;
  documentDate: Date;
};
export type DispatchShare = { receiptId?: string; creditItemId?: string; allocationId: string;
  allocations: { openItemId: string; amountRials: bigint }[] };

export async function consumeReservations(tx: Tx, input: DispatchContext & {targets: Map<string, string>; groupMovementIds?: Set<string>}) {
  const { invoiceId, profileId, actor, documentDate } = input;
  await requireAllocationReservationWithin(tx, profileId);
  const rows = await activeReservations(tx, invoiceId);
  if (!rows.length) return;
  const groups = new Map<string,DispatchShare>();
  for (const row of rows) {
    const openItemId = input.targets.get(row.contractId);
    if (!openItemId || row.profileId !== profileId) throw new AccountingCustomerTreasuryError('RESERVATION_OWNER',
      'منشأ رزرو با حساب یا قرارداد فاکتور سازگار نیست.',409);
    const id = row.receiptId ?? row.creditItemId!;
    let group = groups.get(id);
    if (!group) {
      group = { allocationId:randomUUID(), allocations:[], ...(row.receiptId ? { receiptId:id } : { creditItemId:id }) };
      groups.set(id, group);
    }
    const line = group.allocations.find(item => item.openItemId === openItemId);
    if (line) line.amountRials += row.amountRials;
    else group.allocations.push({ openItemId, amountRials:row.amountRials });
  }
  const reason = 'مصرف رزرو فاکتور هنگام خروج قطعی';
  await postDispatchShares(tx,input,groups,reason,{reservations:rows},async ()=>{
    const movementIds:string[] = [];
    // The movements and their settlement vouchers commit together. The standard
    // treasury writer sees exactly the released portion and verifies availability.
    for (const { amountRials, ...row } of rows) {
      const commandKey = groups.get(row.receiptId ?? row.creditItemId!)!.allocationId;
      const delta = (-amountRials).toString();
      const movement = await tx.accountingCustomerAdvanceMovement.create({ data:{
        ...row, invoiceId, actorId:actor.id, commandKey, reason, occurredAt:documentDate, kind:'CONSUME',
        deltaRials:delta, reservedDeltaRials:delta,
      } });
      movementIds.push(movement.id);
      input.groupMovementIds?.add(movement.id);
    }
    return movementIds;
  });
}

// Corrections and the initial consumption both use the same parent intent,
// exact source distribution and deferred database checks as manual allocation.
export async function postDispatchShares(tx:Tx,input:DispatchContext,groups:Map<string,DispatchShare>,reason:string,
  evidence:Record<string,unknown>,applyMovements?:()=>Promise<string[]>) {
  const { invoiceId, exitId, profileId, actor, rule, documentDate } = input;
  const key = randomUUID();
  const payload = { kind:'ALLOCATION', confirmed:true, exitId, invoiceId, documentDate, reason,
    sourceAllocations:[...groups.values()], ...evidence };
  const sourcePlanHash = hashAccountingEvidence(payload);
  const command = JSON.parse(JSON.stringify(payload, (_,v) => typeof v === 'bigint' ? v.toString() : v));
  await tx.accountingCustomerAllocationIntent.create({ data:{ profileId, accountId:profileId, ownerId:actor.id,
    idempotencyKey:key, commandHash:sourcePlanHash, command } });
  await customerCompoundCommandWithin(tx, { idempotencyKey:key, profileId, kind:'ALLOCATION', actor, payload }, async () => {
    const movementIds = await applyMovements?.() ?? [];
    const allocationIds:string[] = [];
    for (const [id, group] of groups) {
      const common = { actor, sourcePlanHash, idempotencyKey:key + ':' + id, correlationId:key, parentCommandKey:key,
        reference:invoiceId, documentDate, reason, allocations:group.allocations, receivableLedgerId:rule.receivableAccountId,
        bookId:input.bookId, periodId:input.periodId, fiscalYearId:input.fiscalYearId };
      const child = group.creditItemId
        ? await allocateCustomerCreditPrisma(tx, { ...common, creditItemId:id }, group.allocationId)
        : await allocateCustomerReceiptPrisma(tx, { ...common, treasuryTransactionId:id,
          customerAdvanceLedgerId:rule.customerAdvanceAccountId }, group.allocationId);
      allocationIds.push(child.id);
    }
    return { id:key, allocationIds, movementIds };
  });
}
