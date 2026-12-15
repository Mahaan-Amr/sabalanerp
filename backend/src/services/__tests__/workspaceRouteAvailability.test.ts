import assert from 'node:assert/strict';
import { resolveWorkspaceRouteAvailability } from '../workspaceRouteAvailability';

const emptyClient = {
  workspacePermission: { findMany: async () => [], findUnique: async () => null },
  roleWorkspacePermission: { findMany: async () => [], findUnique: async () => null },
  featurePermission: { findMany: async () => [], findUnique: async () => null },
  roleFeaturePermission: { findMany: async () => [], findUnique: async () => null },
  hrWorkspaceAccessGrant: { findMany: async () => [] },
  hrFeatureAccessGrant: { findMany: async () => [] },
  partnerProfile: { findUnique: async () => null },
};

const clientWith = (workspace: string) => ({
  ...emptyClient,
  workspacePermission: {
    ...emptyClient.workspacePermission,
    findMany: async () => [{ id: 'grant', userId: 'operator', workspace, permissionLevel: 'view', isActive: true, expiresAt: null }],
  },
  hrWorkspaceAccessGrant: {
    findMany: async () => workspace === 'hr' ? [{
      id: 'hr-grant', userId: 'operator', workspaceCode: 'HUMAN_RESOURCES', level: 'VIEW',
      status: 'ACTIVE', effectiveFrom: new Date('2020-01-01'), effectiveTo: null, reason: 'explicit test grant',
    }] : [],
  },
});

const clientWithHrFeature = (featureCode: string) => ({
  ...clientWith('hr'),
  hrFeatureAccessGrant: {
    findMany: async () => [{
      id: 'hr-feature-grant', userId: 'operator', featureCode, level: 'ADMIN', status: 'ACTIVE',
      effectiveFrom: new Date('2020-01-01'), effectiveTo: null, reason: 'explicit test grant',
    }],
  },
});

const run = async () => {
  const workspaces = ['sales', 'crm', 'hr', 'accounting', 'inventory', 'security', 'bi', 'logistics'];
  for (const workspace of workspaces) {
    const admin = await resolveWorkspaceRouteAvailability(emptyClient as never, {
      userId: 'admin', role: 'ADMIN', path: `/dashboard/${workspace}`,
    });
    assert.equal(admin.allowed, true);
    for (const role of ['USER', 'MANAGER']) {
      const denied = await resolveWorkspaceRouteAvailability(emptyClient as never, {
        userId: role.toLowerCase(), role, path: `/dashboard/${workspace}`,
      });
      assert.equal(denied.allowed, false, `${role} without a grant must be denied from ${workspace}`);
      assert.match(denied.reason || '', /مدیر همان فضای کاری/);
    }
  }
  const unrelated = await resolveWorkspaceRouteAvailability(emptyClient as never, {
    userId: 'user', role: 'USER', path: '/dashboard/profile',
  });
  assert.equal(unrelated.allowed, true);
  for (const path of ['/dashboard/accounting/dispatch', '/dashboard/logistics/loadings', '/dashboard/logistics/loadings/loading-1']) {
    const managerial = await resolveWorkspaceRouteAvailability(emptyClient as never, { userId: 'manager', role: 'MANAGER', path });
    const ordinary = await resolveWorkspaceRouteAvailability(emptyClient as never, { userId: 'user', role: 'USER', path });
    assert.equal(managerial.allowed, true);
    assert.equal(ordinary.allowed, false);
  }
  for (const featureCode of [
    'EVALUATE_DIRECT_REPORTS',
    'VIEW_PERFORMANCE_EVALUATIONS',
    'MANAGE_PERFORMANCE_PROFILES',
  ]) {
    const performance = await resolveWorkspaceRouteAvailability(clientWithHrFeature(featureCode) as never, {
      userId: 'operator', role: 'USER', path: '/dashboard/hr/personnel/performance',
    });
    assert.equal(performance.allowed, true, `${featureCode} must admit its holder to the performance workspace`);
  }
  const personnelWithoutPersonnelGrant = await resolveWorkspaceRouteAvailability(
    clientWithHrFeature('EVALUATE_DIRECT_REPORTS') as never,
    { userId: 'operator', role: 'USER', path: '/dashboard/hr/personnel' },
  );
  assert.equal(personnelWithoutPersonnelGrant.allowed, false,
    'a performance action grant must not broaden access to general personnel records');
  for (const [workspace, path, purposes] of [
    ['sales', '/dashboard/sales/partners', ['MANAGEMENT']],
    ['sales', '/dashboard/sales/partner-inquiries', ['RESPONDER']],
    ['hr', '/dashboard/hr/partners', ['ONBOARDING']],
  ] as const) {
    const client = { ...clientWith(workspace), $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({}) };
    const inherited = await resolveWorkspaceRouteAvailability(client as never, {
      userId: 'operator', role: 'USER', path,
    }, async () => ({ authorizationRevision: 1, grants: [] }));
    assert.equal(inherited.allowed, false, `${path} must reject inherited workspace membership`);
    const admitted = await resolveWorkspaceRouteAvailability(client as never, {
      userId: 'operator', role: 'USER', path,
    }, async () => ({ authorizationRevision: 1, grants: [{ purpose: purposes[0] }] as never }));
    assert.equal(admitted.allowed, true, `${path} must accept an explicit Partner-domain grant`);
  }
  // Approval and draft management are independent permissions. The review detail
  // belongs to the former; the list remains protected by the latter.
  const approverOnly = { ...clientWith('accounting'), featurePermission: {
    ...emptyClient.featurePermission,
    findMany: async () => [
      { id: 'approve', userId: 'operator', workspace: 'accounting', feature: 'accounting_records_approve_void', permissionLevel: 'edit', isActive: true, expiresAt: null },
      { id: 'no-manage', userId: 'operator', workspace: 'accounting', feature: 'accounting_invoice_candidates_manage', permissionLevel: 'none', isActive: true, expiresAt: null },
    ],
  } };
  const review = await resolveWorkspaceRouteAvailability(approverOnly as never, {
    userId: 'operator', role: 'USER', path: '/dashboard/accounting/invoice-candidates/record-1',
  });
  const list = await resolveWorkspaceRouteAvailability(approverOnly as never, {
    userId: 'operator', role: 'USER', path: '/dashboard/accounting/invoice-candidates',
  });
  assert.equal(review.allowed, true, 'authorized approver must be able to open exact invoice review');
  assert.equal(list.allowed, false, 'approval alone must not grant candidate-list management');
  const managerOnly = { ...clientWith('accounting'), featurePermission: {
    ...emptyClient.featurePermission,
    findMany: async () => [
      { id: 'no-approve', userId: 'operator', workspace: 'accounting', feature: 'accounting_records_approve_void', permissionLevel: 'none', isActive: true, expiresAt: null },
      { id: 'manage', userId: 'operator', workspace: 'accounting', feature: 'accounting_invoice_candidates_manage', permissionLevel: 'edit', isActive: true, expiresAt: null },
    ],
  } };
  const managerReview = await resolveWorkspaceRouteAvailability(managerOnly as never, {
    userId: 'operator', role: 'USER', path: '/dashboard/accounting/invoice-candidates/record-1',
  });
  const managerList = await resolveWorkspaceRouteAvailability(managerOnly as never, {
    userId: 'operator', role: 'USER', path: '/dashboard/accounting/invoice-candidates',
  });
  assert.equal(managerReview.allowed, false, 'candidate management must not grant approval review access');
  assert.equal(managerList.allowed, true, 'candidate manager must retain list access');
  console.log('Workspace direct-route authority matrix tests passed.');
};

void run();
