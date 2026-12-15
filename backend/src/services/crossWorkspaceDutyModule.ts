import { sellerDispatchDutyAdapter, SELLER_DISPATCH_DUTY_DEFINITIONS } from './crossWorkspaceDutyAdapters/sellerDispatchDutyAdapter';
import { Prisma } from '@prisma/client';
import { LOADING_CANCELLATION_DUTY_DEFINITIONS, loadingCancellationDutyAdapter } from './crossWorkspaceDutyAdapters/loadingCancellationDutyAdapter';
import { PURCHASING_INQUIRY_DUTY_DEFINITIONS, purchasingInquiryDutyAdapter, syncPurchasingInquiryDutyDefinitions } from './crossWorkspaceDutyAdapters/purchasingInquiryDutyAdapter';
import { startBackgroundJob } from './backgroundJobLifecycle';
import type { PrismaClient } from '@prisma/client';
import { CONTRACT_DISPATCH_DUTY_DEFINITIONS, contractDispatchDutyAdapter, syncContractDispatchDutyDefinitions } from './crossWorkspaceDutyAdapters/contractDispatchDutyAdapter';
import { hrWorkItemDutyAdapter } from './crossWorkspaceDutyAdapters/hrWorkItemDutyAdapter';
import {
  SALES_CONTRACT_CORRECTION_DUTY_DEFINITIONS,
  salesContractCorrectionDutyAdapter,
  syncSalesContractCorrectionDutyDefinitions,
} from './crossWorkspaceDutyAdapters/salesContractCorrectionDutyAdapter';
import {
  hrHiringFinanceDutyAdapter,
  HR_HIRING_FINANCE_DUTY_DEFINITIONS,
  syncHrHiringFinanceDutyDefinitions,
} from './crossWorkspaceDutyAdapters/hrHiringFinanceDutyAdapter';
import {
  PARTNER_PRICING_DUTY_DEFINITIONS,
  partnerPricingDutyAdapter,
  syncPartnerPricingDutyDefinitions,
} from './crossWorkspaceDutyAdapters/partnerPricingDutyAdapter';
import type {
  CrossWorkspaceDutyDatabase,
  ClaimCrossWorkspaceDutyInput,
  ReassignCrossWorkspaceDutyInput,
  ListEligibleDutyAssigneesInput,
  CrossWorkspaceDutySourceProjectionInput,
  CrossWorkspaceDutySourceAdapter,
  ReconcileCrossWorkspaceDutyAssignmentInput,
  RespondToCrossWorkspaceDutyInput,
  SynchronizeCrossWorkspaceDutySourceInput,
} from './crossWorkspaceDutyAdapters/types';
import {
  evaluateHrDutyResponse,
  formatHrDutyDeadlineTehran,
  HR_DUTY_DEFINITIONS,
  planHrDutyDeadlineEvents,
  planHrDutyReassignment,
  processHrDutyDeadlines,
  syncHrDutyEnvelopeDefinitions,
} from './crossWorkspaceDutyAdapters/hrWorkItemDutyLifecycle';

const sourceAdapters = new Map<string, CrossWorkspaceDutySourceAdapter>([
  [sellerDispatchDutyAdapter.sourceType, sellerDispatchDutyAdapter],
  [loadingCancellationDutyAdapter.sourceType, loadingCancellationDutyAdapter],
  [contractDispatchDutyAdapter.sourceType, contractDispatchDutyAdapter],
  [purchasingInquiryDutyAdapter.sourceType, purchasingInquiryDutyAdapter],
  [hrWorkItemDutyAdapter.sourceType, hrWorkItemDutyAdapter],
  [salesContractCorrectionDutyAdapter.sourceType, salesContractCorrectionDutyAdapter],
  [hrHiringFinanceDutyAdapter.sourceType, hrHiringFinanceDutyAdapter],
  [partnerPricingDutyAdapter.sourceType, partnerPricingDutyAdapter],
]);

const registeredAdapter = (sourceType: string) => {
  const adapter = sourceAdapters.get(sourceType);
  if (!adapter) throw new Error('DUTY_SOURCE_ADAPTER_NOT_REGISTERED');
  return adapter;
};

const adapterForDuty = async (database: CrossWorkspaceDutyDatabase, dutyId: string) => {
  const duty = await database.crossWorkspaceDuty.findUnique({ where: { id: dutyId }, select: { sourceType: true } });
  if (!duty) throw new Error('DUTY_NOT_AVAILABLE');
  return registeredAdapter(duty.sourceType);
};

export const CROSS_WORKSPACE_DUTY_DEFINITIONS = Object.freeze({
  ...CONTRACT_DISPATCH_DUTY_DEFINITIONS,
  ...SELLER_DISPATCH_DUTY_DEFINITIONS,
  ...LOADING_CANCELLATION_DUTY_DEFINITIONS,
  ...PURCHASING_INQUIRY_DUTY_DEFINITIONS,
  ...HR_DUTY_DEFINITIONS,
  ...SALES_CONTRACT_CORRECTION_DUTY_DEFINITIONS,
  ...HR_HIRING_FINANCE_DUTY_DEFINITIONS,
  ...PARTNER_PRICING_DUTY_DEFINITIONS,
});
export const evaluateCrossWorkspaceDutyResponse = evaluateHrDutyResponse;
export const formatCrossWorkspaceDutyDeadlineTehran = formatHrDutyDeadlineTehran;
export const planCrossWorkspaceDutyDeadlineEvents = planHrDutyDeadlineEvents;
export const planCrossWorkspaceDutyReassignment = planHrDutyReassignment;
export const synchronizeCrossWorkspaceDutyDefinitions = async (
  database: CrossWorkspaceDutyDatabase,
  actorUserId = 'SYSTEM',
) => {
  const purchasing = await syncPurchasingInquiryDutyDefinitions(database, actorUserId);
  const hr = await syncHrDutyEnvelopeDefinitions(database, actorUserId);
  const salesCorrection = await syncSalesContractCorrectionDutyDefinitions(database, actorUserId);
  const hiringFinance = await syncHrHiringFinanceDutyDefinitions(database, actorUserId);
  const partnerPricing = await syncPartnerPricingDutyDefinitions(database, actorUserId);
  const contractDispatch = await syncContractDispatchDutyDefinitions(database, actorUserId);
  return [...purchasing, ...hr, ...salesCorrection, ...hiringFinance, ...partnerPricing, ...contractDispatch];
};

export const synchronizeCrossWorkspaceDutySource = async (
  database: CrossWorkspaceDutyDatabase,
  input: SynchronizeCrossWorkspaceDutySourceInput,
) => registeredAdapter(input.sourceType).synchronize(database, input);

export const loadCrossWorkspaceDutySourceProjection = (
  database: CrossWorkspaceDutyDatabase,
  input: CrossWorkspaceDutySourceProjectionInput,
) => registeredAdapter(input.sourceType).loadInboxProjection(database, input);

/** One read operation only. Source evidence is shared; actor authority is never cached. */
export const createCrossWorkspaceDutySourceProjectionReader = () => {
  const databases = new WeakMap<object, Map<string, ReturnType<typeof loadCrossWorkspaceDutySourceProjection>>>();
  const readers = new Map<string, ReturnType<typeof registeredAdapter>['loadInboxProjection']>();
  return (database: CrossWorkspaceDutyDatabase, input: CrossWorkspaceDutySourceProjectionInput) => {
    let projections = databases.get(database);
    if (!projections) { projections = new Map(); databases.set(database, projections); }
    const key = JSON.stringify([input.sourceType, input.sourceId, input.sourceActionCode, input.sourceVersion]);
    let reading = projections.get(key);
    if (!reading) {
      let reader = readers.get(input.sourceType);
      if (!reader) {
        const adapter = registeredAdapter(input.sourceType);
        reader = adapter.createInboxProjectionReader?.() ?? adapter.loadInboxProjection;
        readers.set(input.sourceType, reader);
      }
      reading = reader(database, input);
      projections.set(key, reading);
    }
    return reading;
  };
};

export const respondToCrossWorkspaceDuty = async (
  database: CrossWorkspaceDutyDatabase,
  input: RespondToCrossWorkspaceDutyInput,
) => {
  if ('$transaction' in database) {
    const adapter = await adapterForDuty(database, input.dutyId);
    if (adapter === loadingCancellationDutyAdapter) {
      const { isRetryableDispatchTransactionError } = await import('./dispatchAllocation');
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await database.$transaction(tx => adapter.respond(tx, input), {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          });
        } catch (error) {
          if (!isRetryableDispatchTransactionError(error)) throw error;
          if (attempt >= 2) throw new Error('DUTY_RESPONSE_CONFLICT');
        }
      }
    }
    return database.$transaction(tx => adapter.respond(tx, input));
  }
  return (await adapterForDuty(database, input.dutyId)).respond(database, input);
};

export const claimCrossWorkspaceDuty = async (
  database: CrossWorkspaceDutyDatabase,
  input: ClaimCrossWorkspaceDutyInput,
) => {
  if ('$transaction' in database) {
    return database.$transaction(async (tx) => (
      (await adapterForDuty(tx, input.dutyId)).claim(tx, input)
    ));
  }
  return (await adapterForDuty(database, input.dutyId)).claim(database, input);
};

export const canClaimCrossWorkspaceDuty = async (
  database: CrossWorkspaceDutyDatabase,
  input: ClaimCrossWorkspaceDutyInput,
) => (await adapterForDuty(database, input.dutyId)).canClaim(database, input);

export const crossWorkspaceDutyClaimRequiresReason = async (
  database: CrossWorkspaceDutyDatabase,
  input: ClaimCrossWorkspaceDutyInput,
) => (await adapterForDuty(database, input.dutyId)).claimRequiresReason(database, input);

export const crossWorkspaceDutyResponseRequiresReason = async (
  database: CrossWorkspaceDutyDatabase,
  input: { dutyId: string; actorUserId: string },
) => (await adapterForDuty(database, input.dutyId)).responseRequiresReason(database, input);

export const canAccessSharedCrossWorkspaceDuty = async (
  database: CrossWorkspaceDutyDatabase,
  input: { dutyId: string; actorUserId: string; includeCompleted?: boolean; now?: Date },
) => (await adapterForDuty(database, input.dutyId)).canAccessSharedDecision(database, input);

export const sharedCrossWorkspaceDutyAccessProvenance = async (
  database: CrossWorkspaceDutyDatabase,
  input: { dutyId: string; actorUserId: string; now?: Date },
) => (await adapterForDuty(database, input.dutyId)).sharedDecisionAccessProvenance?.(database, input) ?? [];

export const reassignCrossWorkspaceDuty = async (
  database: CrossWorkspaceDutyDatabase,
  input: ReassignCrossWorkspaceDutyInput,
) => {
  if ('$transaction' in database) {
    return database.$transaction(async (tx) => (
      (await adapterForDuty(tx, input.dutyId)).reassign(tx, input)
    ));
  }
  return (await adapterForDuty(database, input.dutyId)).reassign(database, input);
};

export const canReassignCrossWorkspaceDuty = async (
  database: CrossWorkspaceDutyDatabase,
  input: { dutyId: string; actorUserId: string; now?: Date },
) => (await adapterForDuty(database, input.dutyId)).canReassign(database, input);

export const listEligibleCrossWorkspaceDutyAssignees = async (
  database: CrossWorkspaceDutyDatabase,
  input: ListEligibleDutyAssigneesInput,
) => (await adapterForDuty(database, input.dutyId)).listEligibleAssignees(database, input);

export const reconcileCrossWorkspaceDutyAssignment = async (
  database: CrossWorkspaceDutyDatabase,
  input: ReconcileCrossWorkspaceDutyAssignmentInput,
) => (await adapterForDuty(database, input.dutyId)).reconcileAssignment(database, input);

export const processCrossWorkspaceDutyDeadlines = processHrDutyDeadlines;

export const startCrossWorkspaceDutyDeadlineMaintenance = (prisma: PrismaClient) => {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await synchronizeCrossWorkspaceDutyDefinitions(prisma);
      await processCrossWorkspaceDutyDeadlines(prisma, { policyVersion: 1 });
    } catch (error) {
      console.error('Cross-workspace duty deadline maintenance failed:', error);
    } finally {
      running = false;
    }
  };
  return startBackgroundJob({ name: 'startCrossWorkspaceDutyDeadlineMaintenance', intervalMs: 60_000, run });
};

export type {
  ClaimCrossWorkspaceDutyInput,
  ReassignCrossWorkspaceDutyInput,
  ListEligibleDutyAssigneesInput,
  ReconcileCrossWorkspaceDutyAssignmentInput,
  RespondToCrossWorkspaceDutyInput,
  SynchronizeCrossWorkspaceDutySourceInput,
};
