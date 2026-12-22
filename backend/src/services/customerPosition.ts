import type { Prisma } from '@prisma/client';
import type { resolveCustomerWorkspace } from './accountingCustomerIdentity';
import type { projectCustomerAccountPrisma } from './accountingCustomerTreasuryPrisma';
import { allocationVersion, previewAdvances } from './customerAdvance';
import { internalContracts } from './accountingPartnerWorkspace';
import { commercialDeadlinePassed, isCommerciallyFinal } from './ordinaryContractLifecycle';
import { customerCheckAt } from './accountingCustomerReceiptBalance';

const amount = (value: { toString(): string }) => BigInt(value.toString());

export async function customerPosition(tx: Prisma.TransactionClient,
  resolved: Awaited<ReturnType<typeof resolveCustomerWorkspace>>,
  projection: Awaited<ReturnType<typeof projectCustomerAccountPrisma>> | null, input: { asOf: Date }) {
    const version = projection ? allocationVersion(projection) : undefined;
    const contracts = resolved.sourceKind==='PARTNER' ? await internalContracts(tx,resolved.customerId,input.asOf)
      : await tx.salesContract.findMany({ where: { customerId: resolved.customerId, partnerKind: null, partnerCaseId: null, partnerCaseLink: null, createdAt: { lte: input.asOf } },
      select: { id: true, contractNumber: true, titlePersian: true, totalAmount: true, currency: true, status: true, isInactive: true,
        firstFinancialRecordAt: true, commercialExpiresAt: true, dispatchExpiryExempt: true,
        createdAt: true, updatedAt: true, commercialFlowVersion: true, commercialRevision: true, salesApprovalRevision: true, customerAcceptanceRevision: true,
        customerCreditAmountRials: true, customerCreditPromisedDate: true }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }] });
    // A later ordinary contract edit invalidates the current commercial snapshot
    // for this cutoff. Keep the identity for ledger links but omit its preview.
    const datedContracts = contracts.map(contract => ({ ...contract,
      historyUnavailable: 'updatedAt' in contract && contract.updatedAt > input.asOf,
    }));
    const advances = await previewAdvances(tx, datedContracts.filter(row => !row.historyUnavailable), projection ?? {advanceMovements:[]}, version ?? "", input.asOf);
    const chequeSelect = {
      id: true, serialNumber: true, sayadId: true, bankName: true, amountRials: true, clearedRials: true,
      unpaidRials: true, receipt: { select: { id: true } }, dueAt: true, status: true, direction: true,
      _count: { select: { events: true } },
      events: { select: { sequence: true, createdAt: true, eventType: true, occurredAt: true, evidence: true, ledgerVoucherId: true } },
    } satisfies Prisma.AccountingCheckInstrumentSelect;
    type WorkspaceCheque = Prisma.AccountingCheckInstrumentGetPayload<{ select: typeof chequeSelect }>;
    const treasuryChecks = await (resolved.profile ? tx.accountingCheckInstrument.findMany({
        where: { profileId: resolved.profile.id, OR: [
          { sepidarOpening: null, events: { some: { eventType: 'RECEIVED', occurredAt: { lte: input.asOf } } } },
          { sepidarOpening: null, events: { none: { eventType: 'RECEIVED' } }, createdAt: { lte: input.asOf } },
          { sepidarOpening: { openingEvent: { occurredAt: { lte: input.asOf } } } },
        ] },
        select: { ...chequeSelect,
          events: { ...chequeSelect.events, where: { occurredAt: { lte: input.asOf } } },
        }, orderBy: { dueAt: 'asc' },
      }) : Promise.resolve<WorkspaceCheque[]>([]));
    const checks = treasuryChecks.flatMap(({ events, _count, ...check }: WorkspaceCheque) => {
      // Legacy instruments may predate the event log. Never fall back to a
      // present-day status when a later event exists beyond the report cutoff.
      const snapshot = _count.events ? customerCheckAt({ amountRials: check.amountRials, events }, input.asOf)
        : { status: check.status, clearedRials: amount(check.clearedRials), unpaidRials: amount(check.unpaidRials), replacedRials: 0n, sequence: null };
      if (!snapshot) return [];
      const settlementIds = events.flatMap(event => event.ledgerVoucherId &&
        (event.eventType === 'CLEARED' || (event.evidence as { kind?: string } | null)?.kind === 'CHECK_SETTLE')
        ? [event.ledgerVoucherId] : []);
      return [{ check, snapshot, settlementIds, history: events.map(({ sequence, eventType, occurredAt, createdAt, ledgerVoucherId }) =>
        ({ sequence, eventType, occurredAt, createdAt, ledgerVoucherId })) }];
    });
    return { version, contracts:datedContracts.map(contract=>({...contract,
      currentFinal: isCommerciallyFinal(contract) && !commercialDeadlinePassed(contract, input.asOf),
      advance:advances.get(contract.id)})), checks,
      checkBalances: checks.map(({check,snapshot,settlementIds})=>({id:check.id, direction:check.direction, serialNumber:check.serialNumber,
        dueAt:check.dueAt, amountRials:amount(check.amountRials), ...snapshot, settlementIds})) };
}
