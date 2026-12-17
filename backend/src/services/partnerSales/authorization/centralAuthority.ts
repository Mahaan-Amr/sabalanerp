import { partnerOperationFeature } from './operationFeature';
import type { Prisma } from '@prisma/client';
import { PartnerActionV2Schema, PermissionContextSchema, type PartnerActionV2 } from '@sabalanerp/partner-sales-contracts';
import { readFencedScopedActions, readScopedActions, resolveScopedActions } from '../../effectiveAccessService';
import type { ResolvePartnerAuthority } from './prisma';
import { readFencedScopedActionSchedule } from '../../effectiveAuthorization/scopedActions';
import type { AuthorizationEvidence, AuthorizationRoot } from './contracts';
import { resolvePartnerWorkspaceAuthority } from './workspaceAuthority';
import type { PartnerPermissionReadClient } from './fencedPermissionReads';

/** A vocabulary adapter to central Effective Authorization, not another grant
 * resolver. Domain restrictions and scope-to-current-root checks remain policy. */
export const resolvePartnerScopedAuthority: ResolvePartnerAuthority<PartnerActionV2> = (tx, input) =>
  resolvePartnerScopedAuthorityInPurpose(tx, input);

/** The recovery authorization source locks the actor and resource. Recovery
 * checks grants under the central fence without changing the grant inventory. */
export const resolvePartnerTechnicalRecoveryAuthority: ResolvePartnerAuthority<PartnerActionV2> = (tx, input) =>
  resolvePartnerScopedAuthorityInPurpose(tx, input, undefined, readFencedScopedActions);

export const readFulfillmentScopedAuthority: ResolvePartnerAuthority<PartnerActionV2> = (tx, input) =>
  resolvePartnerScopedAuthorityInPurpose(tx, input, undefined, readScopedActions);

export const readResponderScopedAuthority: ResolvePartnerAuthority<PartnerActionV2> = (tx, input) =>
  resolvePartnerScopedAuthorityInPurpose(tx, input, 'RESPONDER');

/** Purpose restriction only omits unused workspace bridges. Explicit grants,
 * denials, current revisions, root locks and per-decision audit remain unchanged. */
export const resolvePartnerAccountingScopedAuthority: ResolvePartnerAuthority<PartnerActionV2> = (tx, input) =>
  resolvePartnerScopedAuthorityInPurpose(tx, input, 'ACCOUNTING');

/** Accounting list projections hold the shared Case, Profile and User fences.
 * The same policy runs behind the shared central revision lock. */
export const readPartnerAccountingScopedAuthority = (tx: Prisma.TransactionClient,
  input: { actorId: string; root: AuthorizationRoot }, permissionClient: PartnerPermissionReadClient,
  version: { revision: number }):
  ReturnType<ResolvePartnerAuthority<PartnerActionV2>> =>
  resolvePartnerScopedAuthorityInPurpose(tx, input, 'ACCOUNTING',
    (tx, actorId, domain) => readFencedScopedActions(tx, actorId, domain, version), permissionClient);

async function resolvePartnerScopedAuthorityInPurpose(tx: Prisma.TransactionClient,
  input: { actorId: string; root: AuthorizationRoot }, purpose?: 'ACCOUNTING' | 'RESPONDER',
  resolveActions = purpose === 'RESPONDER' ? readScopedActions : resolveScopedActions,
  permissionClient?: PartnerPermissionReadClient) {
  const current = await resolveActions(tx, input.actorId, 'PARTNER');
  const workspace = await resolvePartnerWorkspaceAuthority(tx, input.actorId, purpose,
    { fencedPermissionReads: purpose === 'ACCOUNTING', permissionClient });
  const explicit = await readExplicitPartnerDecisions(tx, input.actorId);
  return combinePartnerAuthority(current, workspace, explicit);
}

/** Evaluate the workspace bridge and explicit grants using each Case's decision
 * clock, with raw permission rows loaded behind the shared revision fence. */
export async function readPartnerAccountingAuthoritySchedule(tx: Prisma.TransactionClient, actorId: string,
  permissionClient: PartnerPermissionReadClient, version: { revision: number }, signal?: AbortSignal) {
  const scheduled = await readFencedScopedActionSchedule(tx, actorId, 'PARTNER', version, signal);
  return async (at: Date) => {
    const current = scheduled(at);
    const workspace = await resolvePartnerWorkspaceAuthority(tx, actorId, 'ACCOUNTING',
      { fencedPermissionReads: true, permissionClient, at });
    return combinePartnerAuthority(current, workspace, current.explicit);
  };
}

function combinePartnerAuthority(current: Awaited<ReturnType<typeof resolveScopedActions>>,
  workspace: Awaited<ReturnType<typeof resolvePartnerWorkspaceAuthority>>, explicit: Set<string>) {
  const grants: AuthorizationEvidence<PartnerActionV2>['grants'] = [];
  for (const grant of current.grants) {
    const action = PartnerActionV2Schema.safeParse(grant.action);
    const kind = PermissionContextSchema.shape.root.shape.kind.safeParse(grant.rootKind);
    const purpose = PermissionContextSchema.shape.purpose.safeParse(grant.purpose);
    if (action.success && kind.success && purpose.success) grants.push({ ...grant, action: action.data, rootKind: kind.data, purpose: purpose.data });
  }
  for (const grant of workspace.grants) {
    // Explicit DENY and narrowed ALLOW own every action, including responder
    // route admission. A workspace bridge supplies only absent authority.
    if (explicit.has(decisionKey(grant))) continue;
    const action = PartnerActionV2Schema.safeParse(grant.action);
    const kind = PermissionContextSchema.shape.root.shape.kind.safeParse(grant.rootKind);
    const purpose = PermissionContextSchema.shape.purpose.safeParse(grant.purpose);
    if (action.success && kind.success && purpose.success) {
      for (const scoped of bridgeWithinExplicitReadScope(grant, current.grants, explicit)) {
        if (!grants.some(item => item.action === action.data && item.rootKind === kind.data &&
            item.purpose === purpose.data && item.scope === scoped.scope && item.boundRootId === scoped.boundRootId)) {
          grants.push({ ...scoped, action: action.data, rootKind: kind.data, purpose: purpose.data });
        }
      }
    }
  }
  return { authorizationRevision: current.authorizationRevision, grants: grants.filter(grant => {
    const feature = partnerOperationFeature(grant.action, grant.purpose);
    return !feature || !workspace.disabledFeatures?.includes(feature);
  }) };
}

/** Route admission uses the existing responder feature bridge. Other Partner
 * entry points keep their scoped grants; resource assignment checks stay in policy. */
export async function readPartnerRouteAuthority(tx: Prisma.TransactionClient, actorId: string, _domain: string) {
  const current = await readScopedActions(tx, actorId, 'PARTNER');
  const workspace = await resolvePartnerWorkspaceAuthority(tx, actorId);
  const explicit = await readExplicitPartnerDecisions(tx, actorId);
  return { ...current, grants: [...current.grants,
    ...workspace.grants.filter(grant => grant.purpose === 'RESPONDER' && ['ASSIGNED', 'COMPANY'].includes(grant.scope)
      && !explicit.has(decisionKey(grant)))].filter(grant => {
      const action = PartnerActionV2Schema.safeParse(grant.action);
      const purpose = PermissionContextSchema.shape.purpose.safeParse(grant.purpose);
      const feature = action.success && purpose.success ? partnerOperationFeature(action.data, purpose.data) : undefined;
      return !feature || !workspace.disabledFeatures?.includes(feature);
    }) };
}

/** A shared mutation cannot expand an explicit restricted resource audience.
 * Missing write authority inherits that audience; explicit write decisions
 * remain owned by the central resolver above. */
function bridgeWithinExplicitReadScope(grant: { action: string; rootKind: string; purpose: string; scope: 'ASSIGNED' | 'COMPANY' },
  current: Awaited<ReturnType<typeof readScopedActions>>['grants'], explicit: Set<string>) {
  const readAction = grant.purpose === 'ACCOUNTING' && grant.action !== 'ACCOUNTING_READ' ? 'ACCOUNTING_READ'
    : grant.purpose === 'CRM' && grant.action === 'CUSTOMER_WRITE' ? 'CUSTOMER_READ'
    : grant.purpose === 'FULFILLMENT' && grant.action !== 'FULFILLMENT_READ' ? 'FULFILLMENT_READ'
    : grant.purpose === 'MANAGEMENT' && grant.action === 'CASE_COMMERCIAL_RENEW' ? 'CASE_READ' : undefined;
  if (!readAction || !explicit.has(decisionKey({ ...grant, action: readAction }))) {
    return [{ ...grant, boundRootId: undefined, expiresAt: undefined }];
  }
  return current.filter(row => row.action === readAction && row.rootKind === grant.rootKind && row.purpose === grant.purpose)
    .map(row => ({ ...grant, scope: row.scope, boundRootId: row.boundRootId, expiresAt: row.expiresAt }));
}

const decisionKey = (row: { action: string; rootKind: string; purpose: string }) =>
  JSON.stringify([row.action, row.rootKind, row.purpose]);
async function readExplicitPartnerDecisions(tx: Prisma.TransactionClient, actorId: string) {
  const rows = await tx.$queryRaw<Array<{ action: string; rootKind: string; purpose: string }>>`
    SELECT g.action, g."rootKind", g.purpose
    FROM effective_action_grants g JOIN users u ON u.id = ${actorId}
    WHERE g.domain = 'PARTNER' AND g."revokedAt" IS NULL
      AND g."effectiveFrom" <= clock_timestamp()
      AND (g."expiresAt" IS NULL OR g."expiresAt" > clock_timestamp())
      AND ((g."principalKind" = 'USER' AND g."principalId" = u.id)
        OR (g."principalKind" = 'ROLE' AND g."principalId" = u.role::text))`;
  return new Set(rows.map(decisionKey));
}
