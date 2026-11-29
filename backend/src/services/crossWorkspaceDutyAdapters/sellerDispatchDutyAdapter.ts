import type { CrossWorkspaceDutySourceAdapter } from './types';
import { readAccountingDispatchContinuity } from '../accountingDispatchContinuity';
import { readSellerDispatchLoading, sellerDispatchAction, sellerDispatchLoadingContext, sellerDispatchSource, synchronizeSellerDispatchDuty } from '../sellerDispatchWork';

export const SELLER_DISPATCH_DUTY_DEFINITIONS = {
  [sellerDispatchAction]: {
    sourceActionCode: sellerDispatchAction, envelopeCode: sellerDispatchAction, envelopeVersion: 1,
    destinationWorkspaceCode: 'SALES', accountabilityModel: 'INDIVIDUAL_EXECUTION' as const,
    workspaceAdminOverrideDenied: true, allowedFields: ['title', 'description'],
    allowedEvidence: [], allowedActionCodes: [], responseSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
};

const unavailable = async () => { throw new Error('DUTY_NOT_ACTIONABLE'); };
const no = async () => false;
export const sellerDispatchDutyAdapter: CrossWorkspaceDutySourceAdapter = {
  sourceType: sellerDispatchSource,
  synchronize: (db, input) => synchronizeSellerDispatchDuty(db, input.sourceId, input.actorUserId),
  respond: unavailable, claim: unavailable, reassign: unavailable,
  canClaim: no, claimRequiresReason: no, responseRequiresReason: no, canAccessSharedDecision: no, canReassign: no,
  listEligibleAssignees: async () => [], reconcileAssignment: async () => null,
  loadInboxProjection: async (db, input) => {
    const mode = await readAccountingDispatchContinuity(db);
    const loading = await readSellerDispatchLoading(db, input.sourceId);
    return {
      title: loading ? sellerDispatchLoadingContext(loading).title : 'رسیدگی به بارگیری',
      description: 'تأیید بارگیری، صدور فاکتور و مجوز خروج',
      destinationHref: `/dashboard/sales/duties/dispatch/${encodeURIComponent(input.sourceId)}`,
      sourceIsCurrent: !!loading && !!mode.activatedAt && mode.revision === input.sourceVersion,
    };
  },
};
