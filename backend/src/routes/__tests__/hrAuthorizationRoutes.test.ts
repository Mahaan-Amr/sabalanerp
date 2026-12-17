import assert from 'node:assert/strict';
import type { RequestHandler } from 'express';
import { prisma } from '../../lib/prisma';
import { getAccountingFeaturePermission, FEATURES, FEATURE_WORKSPACE_MAP } from '../../middleware/featureCatalog';
import router, { viewAuthorizationContext } from '../hr-authorization';

const registeredRoutes = (router as unknown as {
  stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: RequestHandler }> } }>;
}).stack.flatMap((layer) => layer.route
  ? Object.entries(layer.route.methods)
    .filter(([, enabled]) => enabled)
    .map(([method]) => `${method.toUpperCase()} ${layer.route!.path}`)
  : []);

for (const route of [
  'GET /me',
  'GET /context',
  'GET /effective-access/:userId',
  'POST /workspace-grants',
  'POST /workspace-grants/:id/revoke',
  'POST /feature-grants',
  'POST /feature-grants/:id/revoke',
  'POST /user-access/:userId',
  'POST /business-authorities',
  'POST /business-authorities/:id/revoke',
  'POST /responsibilities',
  'POST /responsibilities/:id/end',
  'POST /destinations',
]) assert.ok(registeredRoutes.includes(route), `missing HR authorization route: ${route}`);

for (const guardedRoute of ['/context', '/effective-access/:userId', '/user-access/:userId', '/workspace-grants', '/feature-grants']) {
  const layer = (router as unknown as { stack: Array<{ route?: { path: string; stack: unknown[] } }> }).stack
    .find((candidate) => candidate.route?.path === guardedRoute);
  assert.ok(layer && layer.route!.stack.length >= 2, `${guardedRoute} must retain server-side authorization middleware`);
}

const contextLayer = (router as unknown as {
  stack: Array<{ route?: { path: string; stack: Array<{ handle: RequestHandler }> } }>;
}).stack.find((candidate) => candidate.route?.path === '/context');
assert.equal(
  contextLayer?.route?.stack[0]?.handle,
  viewAuthorizationContext,
  'authorization context must use the canonical HR feature grant instead of a system-role gate',
);

for (const historicalMutation of ['/business-authorities', '/business-authorities/:id/revoke', '/responsibilities', '/responsibilities/:id/end', '/destinations']) {
  const layer = (router as unknown as { stack: Array<{ route?: { path: string; stack: Array<{ handle: RequestHandler }> } }> }).stack
    .find((candidate) => candidate.route?.path === historicalMutation);
  assert.equal(layer?.route?.stack[0]?.handle.name, 'legacyAuthorizationReadOnly', `${historicalMutation} must be a read-only historical endpoint`);
}

const verifyContractPermissionsRemainSavableDuringCatalogDrift = async () => {
const userAccessLayer = (router as unknown as {
  stack: Array<{ route?: { path: string; stack: Array<{ handle: RequestHandler }> } }>;
}).stack.find((candidate) => candidate.route?.path === '/user-access/:userId');
assert.ok(userAccessLayer, 'missing user access mutation handler');
const userAccessHandler = userAccessLayer.route!.stack.at(-1)!.handle;
const originalTransaction = prisma.$transaction;
const catalogUpserts: string[] = [];

try {
  (prisma as any).$transaction = async (operation: (tx: any) => Promise<unknown>) => operation({
    user: { findUniqueOrThrow: async () => ({ id: 'qa-user', role: 'USER', isActive: true }) },
    // Reproduces a production catalog that has not yet been fully backfilled.
    hrFeatureCatalog: {
      findMany: async () => [],
      upsert: async ({ where }: any) => { catalogUpserts.push(where.code); return {}; },
    },
    workspacePermission: {
      findMany: async () => [], deleteMany: async () => ({ count: 0 }), upsert: async () => ({}),
    },
    roleWorkspacePermission: { findMany: async () => [] },
    roleFeaturePermission: { findMany: async () => [] },
    featurePermission: {
      findMany: async () => [], deleteMany: async () => ({ count: 0 }), upsert: async () => ({}),
    },
    hrWorkspaceAccessGrant: {
      findMany: async () => [], update: async () => ({}), create: async () => ({}),
    },
    hrFeatureAccessGrant: {
      findMany: async () => [], update: async () => ({}), create: async () => ({}),
    },
    hrAuthorizationAuditEvent: { create: async () => ({}) },
  });

  await new Promise<void>((resolve, reject) => {
    const req = {
      params: { userId: 'qa-user' },
      body: {
        role: 'USER',
        workspaceLevels: { hr: 'edit' },
        features: [{ key: 'RECORD_PRELIMINARY_DECISION', level: 'edit' }],
        reason: 'تست ذخیره دسترسی',
      },
      user: { id: 'admin-user', role: 'ADMIN' },
    } as any;
    const res = {
      json: (body: any) => {
        try {
          assert.equal(body.success, true);
          resolve();
        } catch (error) { reject(error); }
      },
    } as any;
    userAccessHandler(req, res, (error?: unknown) => error ? reject(error) : resolve());
  });
  assert.deepEqual(new Set(catalogUpserts), new Set([
    'RECRUITMENT_CASES', 'VIEW_INITIAL_INTERVIEW_REPORT', 'RECORD_PRELIMINARY_DECISION',
  ]), 'missing contract features must be repaired before their grants are written');
} finally {
  (prisma as any).$transaction = originalTransaction;
}
};

const verifyAccountingOperationsAreSavedWithWorkspaceEdit = async () => {
  const handler = (router as unknown as {
    stack: Array<{ route?: { path: string; stack: Array<{ handle: RequestHandler }> } }>;
  }).stack.find(layer => layer.route?.path === '/user-access/:userId')!.route!.stack.at(-1)!.handle;
  const workspace = { workspace: 'accounting', permissionLevel: 'edit', isActive: true };
  const features = Object.values(FEATURES).filter(feature => FEATURE_WORKSPACE_MAP[feature] === 'accounting')
    .map(key => {
      const definition = getAccountingFeaturePermission(key);
      assert.ok(definition, `missing access editor definition for ${key}`);
      return { key, level: definition.level };
    });
  assert.equal(features.find(({ key }) => key === FEATURES.ACCOUNTING_STONE_RETURNS)?.level, 'edit');
  const inherited = new Set<string>([
    FEATURES.ACCOUNTING_DASHBOARD_VIEW,
    FEATURES.ACCOUNTING_BIOMETRIC_DIAGNOSTICS_VIEW,
    FEATURES.ACCOUNTING_PARTNER_TERMS_MANAGE,
  ]);
  const saved = new Map<string, string>([
    [FEATURES.ACCOUNTING_ACTIONS_MANAGE, 'view'],
    [FEATURES.ACCOUNTING_STONE_RETURNS, 'view'],
  ]);
  const empty = { findMany: async () => [] };
  const originalTransaction = prisma.$transaction;
  try {
    (prisma as any).$transaction = async (operation: (tx: any) => Promise<unknown>) => operation({
      user: { findUniqueOrThrow: async () => ({ id: 'qa-accountant', role: 'USER', isActive: true }) },
      workspacePermission: {
        findMany: async () => [workspace],
        deleteMany: async () => ({ count: 0 }),
        upsert: async () => assert.fail('Accounting workspace access should never need to change'),
      },
      roleWorkspacePermission: empty,
      roleFeaturePermission: empty,
      featurePermission: {
        findMany: async () => Array.from(saved, ([feature, permissionLevel]) => ({
          feature, workspace: 'accounting', permissionLevel, isActive: true,
        })),
        deleteMany: async () => ({ count: 0 }),
        upsert: async ({ create }: any) => {
          assert.equal(create.userId, 'qa-accountant');
          assert.equal(create.workspace, 'accounting');
          saved.set(create.feature, create.permissionLevel);
        },
      },
      hrFeatureCatalog: empty,
      hrWorkspaceAccessGrant: empty,
      hrFeatureAccessGrant: empty,
      hrAuthorizationAuditEvent: { create: async () => ({}) },
    });

    await new Promise<void>((resolve, reject) => {
      handler({
        params: { userId: 'qa-accountant' },
        user: { id: 'qa-admin', role: 'ADMIN' },
        body: {
          role: 'USER', workspaceLevels: { accounting: 'edit' }, preserveFeatureInheritance: true,
          managedFeatures: features.map(({ key }) => key), features, reason: 'ثبت مجوزهای حسابداری',
        },
      } as any, { json: () => resolve() } as any, reject);
    });
    assert.deepEqual(saved, new Map(features.filter(({ key }) => !inherited.has(key)).map(({ key, level }) => [key, level])));
  } finally {
    (prisma as any).$transaction = originalTransaction;
  }
};

const verifyActiveWorkspaceGrantsCannotFallOutOfTheContextWindow = async () => {
  const contextLayer = (router as unknown as {
    stack: Array<{ route?: { path: string; stack: Array<{ handle: RequestHandler }> } }>;
  }).stack.find((candidate) => candidate.route?.path === '/context');
  assert.ok(contextLayer, 'missing authorization context handler');
  const contextHandler = contextLayer.route!.stack.at(-1)!.handle;
  const emptyModels = [
    'hrWorkspaceCatalog', 'hrFeatureCatalog', 'hrAuthorityCatalog', 'hrResponsibilityTypeCatalog',
    'hrFeatureAccessGrant', 'hrBusinessAuthorityGrant', 'hrNamedResponsibility',
    'hrResponsibilityDestination', 'hrSeparationOfDutyConstraint', 'hrAuthorizationAuditEvent',
  ] as const;
  const originals = new Map<string, unknown>();
  for (const model of emptyModels) {
    originals.set(model, (prisma as any)[model].findMany);
    (prisma as any)[model].findMany = async () => [];
  }
  originals.set('user', (prisma as any).user.findMany);
  originals.set('hrWorkspaceAccessGrant', (prisma as any).hrWorkspaceAccessGrant.findMany);
  (prisma as any).user.findMany = async () => [{ id: 'qa-user', username: 'qa_hr_manager', firstName: 'نگار', lastName: 'احمدی', role: 'USER' }];
  (prisma as any).hrWorkspaceAccessGrant.findMany = async (args: any) => args?.where?.status === 'ACTIVE'
    ? [{ id: 'active-old-grant', userId: 'qa-user', workspaceCode: 'HUMAN_RESOURCES', level: 'EDIT', status: 'ACTIVE', effectiveFrom: new Date('2025-01-01') }]
    : Array.from({ length: 500 }, (_, index) => ({ id: `recent-revoked-${index}`, userId: 'other-user', status: 'REVOKED' }));

  try {
    await new Promise<void>((resolve, reject) => {
      const req = { user: { id: 'admin-user', role: 'ADMIN' } } as any;
      const res = { json: (body: any) => {
        try {
          assert.ok(body.data.workspaceGrants.some(({ id }: { id: string }) => id === 'active-old-grant'));
          resolve();
        } catch (error) { reject(error); }
      } } as any;
      contextHandler(req, res, (error?: unknown) => error ? reject(error) : resolve());
    });
  } finally {
    for (const model of emptyModels) (prisma as any)[model].findMany = originals.get(model);
    (prisma as any).user.findMany = originals.get('user');
    (prisma as any).hrWorkspaceAccessGrant.findMany = originals.get('hrWorkspaceAccessGrant');
  }
};

void verifyContractPermissionsRemainSavableDuringCatalogDrift()
  .then(verifyAccountingOperationsAreSavedWithWorkspaceEdit)
  .then(verifyActiveWorkspaceGrantsCannotFallOutOfTheContextWindow)
  .then(() => console.log('HR authorization administration route tests passed.'))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
