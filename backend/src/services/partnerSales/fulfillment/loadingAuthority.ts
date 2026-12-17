import type { Prisma } from '@prisma/client';
import { IdSchema, partnerError } from '@sabalanerp/partner-sales-contracts';
import { createAuditedFulfillmentProjection, createAuditedPartnerAuthorization } from '../authorization/audited';
import { createPartnerAuthorizationV2 } from '../authorization/service';
import { prismaAuthorizationSource } from '../authorization/prisma';
import { resolvePartnerScopedAuthority } from '../authorization/centralAuthority';
import { getEffectiveUserAccess } from '../../effectiveAccessService';
import { hasManagerialLoadingAuthority } from '../../managerialLoadingAuthority';
import { resolveNarrowFeatureAccess } from '../../narrowFeatureAccess';

export type PartnerLoadingActor = { actorId: string; correlationId: string; reason?: string };
export const validPartnerLoadingActor = (input: PartnerLoadingActor) => IdSchema.safeParse(input.actorId).success &&
  IdSchema.safeParse(input.correlationId).success && (input.reason === undefined ||
    typeof input.reason === 'string' && input.reason.length <= 2000);
export class PartnerLoadingCommandError extends Error {
  constructor(readonly error: ReturnType<typeof partnerError>) { super(error.message); }
}

/** Commands run under the operations and Case locks. SNAPSHOT_READ is for
 * loading projections. Both retain workspace and narrow feature checks. */
export async function authorizePartnerLoading(tx: Prisma.TransactionClient, input: PartnerLoadingActor,
  caseId: string, operation: 'READ' | 'SNAPSHOT_READ' | 'DISCOVER_CREATE' | 'CREATE' | 'ALLOCATE' | 'FINALIZE' | 'CORRECT_MEASUREMENT' | 'RESERVE' | 'RELEASE' | 'DELETE_DRAFT' | 'CANCEL_DRAFT' | 'CANCEL_FINALIZED' | 'GUARD_READ' | 'GUARD_RELEASE' | 'GUARD_RECEIPT_WRITE' | 'MANAGER_GUARD_READ' | 'MANAGER_GUARD_WRITE') {
  if (!validPartnerLoadingActor(input)) return { ok: false as const, error: partnerError('INVALID_PAYLOAD') };
  const write = operation !== 'READ' && operation !== 'SNAPSHOT_READ' && operation !== 'GUARD_READ' && operation !== 'MANAGER_GUARD_READ';
  const binding = { actorId: input.actorId, purpose: 'FULFILLMENT', channel: 'API' } as const;
  // Discovery checks the same Case write capability. The audited READ
  // authorizes disclosure, and the actual CREATE records the actor's reason.
  const root = { kind: 'CASE', id: caseId } as const;
  const authorization = operation === 'SNAPSHOT_READ'
    ? await createAuditedFulfillmentProjection(tx, input.actorId, input)(caseId)
    : operation === 'DISCOVER_CREATE'
      ? await createPartnerAuthorizationV2(prismaAuthorizationSource(tx, resolvePartnerScopedAuthority), binding).authorize('FULFILLMENT_WRITE', root)
      : await createAuditedPartnerAuthorization(tx, binding, input).authorize(write ? 'FULFILLMENT_WRITE' : 'FULFILLMENT_READ', root);
  if (!authorization.ok) return authorization;
  const denied = { ok: false as const, error: partnerError('FORBIDDEN') };
  const actor = await tx.user.findUnique({ where: { id: input.actorId }, select: { role: true, isActive: true } });
  if (!actor?.isActive) return denied;
  if (operation === 'MANAGER_GUARD_READ' || operation === 'MANAGER_GUARD_WRITE') {
    return hasManagerialLoadingAuthority(actor.role) ? authorization : denied;
  }
  const effective = await getEffectiveUserAccess(tx, { userId: input.actorId, userRole: actor.role });
  const workspaceName = operation === 'GUARD_READ' || operation === 'GUARD_RELEASE' || operation === 'GUARD_RECEIPT_WRITE' ? 'security' : 'logistics';
  const workspace = effective.workspaces.find(row => row.workspace === workspaceName)?.permission;
  const feature = { READ: 'logistics_loadings_view', SNAPSHOT_READ: 'logistics_loadings_view', CREATE: 'logistics_loadings_create', DISCOVER_CREATE: 'logistics_loadings_create',
    ALLOCATE: 'logistics_loadings_edit', DELETE_DRAFT: 'logistics_loadings_edit', CANCEL_DRAFT: 'logistics_loadings_cancel', CANCEL_FINALIZED: 'logistics_loadings_cancel',
    FINALIZE: 'logistics_loadings_finalize', CORRECT_MEASUREMENT: 'logistics_corrections_create',
    RESERVE: 'logistics_drivers_manage', RELEASE: 'logistics_drivers_manage', GUARD_READ: null, GUARD_RELEASE: null, GUARD_RECEIPT_WRITE: null }[operation];
  if (!(write ? ['edit', 'admin'] : ['view', 'edit', 'admin']).includes(workspace || '') ||
      (feature && !(await resolveNarrowFeatureAccess(tx, { userId: input.actorId, role: actor.role, workspace: workspaceName, feature,
        requiredPermission: write ? 'edit' : 'view' })).allowed)) return denied;
  return authorization;
}
