import assert from 'node:assert/strict';
import { getEffectiveUserAccess } from '../effectiveAccessService';
import { FEATURES, FEATURE_WORKSPACE_MAP } from '../../middleware/featureCatalog';
import { evaluateHrAuthorization } from '../hrAuthorizationPolicy';
import { activeHrActionPermissionsForUser, loadHrAuthorizationSnapshot } from '../hrAuthorizationService';
import { HR_QA_ACCESS_MATRIX, HR_REDESIGN_CATALOG } from '../hrRedesignDataContracts';

const at = new Date('2026-08-20T10:00:00.000Z');

const client = {
  workspacePermission: {
    findMany: async () => [{
      id: 'accounting-direct', workspace: 'accounting', permissionLevel: 'edit',
      isActive: true, expiresAt: null,
    }],
  },
  roleWorkspacePermission: {
    findMany: async () => [{
      id: 'hr-role', workspace: 'hr', permissionLevel: 'view', isActive: true,
    }],
  },
  featurePermission: {
    findMany: async () => [{
      id: 'accounting-feature', workspace: 'accounting', feature: 'accounting_contracts_view',
      permissionLevel: 'view', isActive: true, expiresAt: null,
    }],
  },
  roleFeaturePermission: {
    findMany: async () => [
      { id: 'hr-role-dashboard', workspace: 'hr', feature: 'DASHBOARD', permissionLevel: 'view', isActive: true },
      { id: 'hr-role-personnel', workspace: 'hr', feature: 'PERSONNEL', permissionLevel: 'view', isActive: true },
    ],
  },
  hrWorkspaceAccessGrant: {
    findMany: async () => [{
      id: 'hr-direct', workspaceCode: 'HUMAN_RESOURCES', level: 'ADMIN', status: 'ACTIVE',
      effectiveFrom: new Date('2026-08-01T00:00:00.000Z'), effectiveTo: null,
    }],
  },
  hrFeatureAccessGrant: {
    findMany: async () => [{
      id: 'hr-personnel-direct', featureCode: 'PERSONNEL', level: 'EDIT', status: 'ACTIVE',
      effectiveFrom: new Date('2026-08-01T00:00:00.000Z'), effectiveTo: null, reason: 'QA access',
    }],
  },
};

const run = async () => {
  const access = await getEffectiveUserAccess(client as never, {
    userId: 'qa-hr-manager',
    userRole: 'USER',
    at,
  });
  assert.deepEqual(access.workspaces, [
    { workspace: 'accounting', permission: 'edit' },
    { workspace: 'hr', permission: 'admin' },
  ]);
  assert.deepEqual(access.features.filter(({ workspace }) => workspace === 'hr'), [
    { feature: 'PERSONNEL', permission: 'edit', workspace: 'hr' },
    { feature: 'DASHBOARD', permission: 'view', workspace: 'hr' },
  ]);
  assert.deepEqual(
    access.features.find(({ feature }) => feature === 'accounting_contracts_view'),
    { feature: 'accounting_contracts_view', permission: 'view', workspace: 'accounting' },
  );
  assert.deepEqual(
    access.provenance.features.find(({ feature }) => feature === 'accounting_contracts_view'),
    { feature: 'accounting_contracts_view', permission: 'view', workspace: 'accounting', source: 'DIRECT_FEATURE', grantId: 'accounting-feature' },
  );
  const dispatchViewFeature = 'accounting_dispatch_candidates_view';
  assert.equal(access.features.some(({ feature }) => feature === dispatchViewFeature), false,
    'an Accounting workspace editor without the dispatch grant must see it unchecked');

  const operationEditorAccess = await getEffectiveUserAccess({
    ...client,
    featurePermission: { findMany: async () => [
      { workspace: 'accounting', feature: 'accounting_actions_manage', permissionLevel: 'view', isActive: true },
      { workspace: 'accounting', feature: 'accounting_receivables_manage', permissionLevel: 'edit', isActive: true },
    ] },
  } as never, { userId: 'accounting-editor', userRole: 'USER', at, forPermissionEditor: true });
  assert.equal(operationEditorAccess.features.some(({ feature }) => feature === 'accounting_invoice_candidates_manage'), false,
    'the workspace level alone must not select invoice issuance');
  assert.equal(operationEditorAccess.features.some(({ feature }) => feature === 'accounting_actions_manage'), false,
    'a legacy view grant must not select an edit-only operation');
  assert.equal(operationEditorAccess.features.find(({ feature }) => feature === 'accounting_receivables_manage')?.permission, 'edit');

  const accountingFeatures = Object.values(FEATURES).filter(feature => FEATURE_WORKSPACE_MAP[feature] === 'accounting');
  const inheritedAccountingFeatures = [
    FEATURES.ACCOUNTING_STONE_RETURNS, FEATURES.ACCOUNTING_DASHBOARD_VIEW,
    FEATURES.ACCOUNTING_BIOMETRIC_DIAGNOSTICS_VIEW, FEATURES.ACCOUNTING_PARTNER_TERMS_MANAGE,
  ];
  const workspaceOnly = await getEffectiveUserAccess({
    ...client, featurePermission: { findMany: async () => [] },
  } as never, { userId: 'accounting-editor', userRole: 'USER', at, forPermissionEditor: true });
  assert.deepEqual(
    new Set(workspaceOnly.features.filter(({ workspace }) => workspace === 'accounting').map(({ feature }) => feature)),
    new Set(inheritedAccountingFeatures),
    `only the workspace-inherited permissions should be checked out of all ${accountingFeatures.length} Accounting permissions`,
  );
  const returnsViewer = await getEffectiveUserAccess({
    ...client, featurePermission: { findMany: async () => [{
      workspace: 'accounting', feature: FEATURES.ACCOUNTING_STONE_RETURNS, permissionLevel: 'view', isActive: true,
    }] },
  } as never, { userId: 'accounting-editor', userRole: 'USER', at, forPermissionEditor: true });
  assert.equal(returnsViewer.features.some(({ feature }) => feature === FEATURES.ACCOUNTING_STONE_RETURNS), false,
    'view-only stone returns access must not be shown as permission to process returns');

  const dispatchViewGrant = {
    id: 'dispatch-view-direct', workspace: 'accounting', feature: dispatchViewFeature,
    permissionLevel: 'view', isActive: true, expiresAt: null,
  };
  const dispatchAccess = await getEffectiveUserAccess({
    ...client,
    featurePermission: { findMany: async () => [dispatchViewGrant] },
  } as never, { userId: 'accounting-dispatch-reader', userRole: 'ACCOUNTING', at });
  assert.deepEqual(dispatchAccess.provenance.features.find(({ feature }) => feature === dispatchViewFeature), {
    workspace: 'accounting', feature: dispatchViewFeature, permission: 'view',
    source: 'DIRECT_FEATURE', grantId: dispatchViewGrant.id,
  });

  const workspaceAdmin = await getEffectiveUserAccess({
    ...client,
    workspacePermission: { findMany: async () => [{
      id: 'accounting-admin', workspace: 'accounting', permissionLevel: 'admin', isActive: true, expiresAt: null,
    }] },
    featurePermission: { findMany: async () => [{
      id: 'accounting-view-narrowing', workspace: 'accounting', feature: 'accounting_contracts_view',
      permissionLevel: 'view', isActive: true, expiresAt: null,
    }] },
  } as never, { userId: 'accounting-admin', userRole: 'USER', at });
  assert.deepEqual(workspaceAdmin.features.find(({ feature }) => feature === 'accounting_contracts_view'), {
    feature: 'accounting_contracts_view', permission: 'admin', workspace: 'accounting',
  }, 'a direct workspace ADMIN remains complete inside that workspace');

  const workspaceMatrix = await getEffectiveUserAccess({
    ...client,
    workspacePermission: { findMany: async () => [] },
    roleWorkspacePermission: { findMany: async () => ['sales', 'crm', 'accounting', 'inventory', 'security', 'bi', 'logistics'].map((workspace) => ({
      id: `role-${workspace}`, workspace, permissionLevel: 'edit', isActive: true, expiresAt: null,
    })) },
    featurePermission: { findMany: async () => [] },
    roleFeaturePermission: { findMany: async () => [] },
    hrWorkspaceAccessGrant: { findMany: async () => [{
      id: 'matrix-hr', workspaceCode: 'HUMAN_RESOURCES', level: 'EDIT', status: 'ACTIVE',
      effectiveFrom: new Date('2026-08-01T00:00:00.000Z'), effectiveTo: null, reason: 'matrix',
    }] },
    hrFeatureAccessGrant: { findMany: async () => [{
      id: 'matrix-hr-personnel', featureCode: 'PERSONNEL', level: 'EDIT', status: 'ACTIVE',
      effectiveFrom: new Date('2026-08-01T00:00:00.000Z'), effectiveTo: null, reason: 'matrix',
    }] },
  } as never, { userId: 'matrix-user', userRole: 'USER', at });
  assert.deepEqual(
    [...workspaceMatrix.workspaces.map(({ workspace }) => workspace)].sort(),
    ['accounting', 'bi', 'crm', 'hr', 'inventory', 'logistics', 'sales', 'security'],
    'the canonical resolver projects all eight commercial workspaces through one matrix',
  );
  assert.equal(workspaceMatrix.provenance.workspaces.length, 8);

  const managerClient = {
    ...client,
    workspacePermission: { findMany: async () => [] },
    roleWorkspacePermission: { findMany: async () => [] },
    featurePermission: { findMany: async () => [] },
    roleFeaturePermission: { findMany: async () => [] },
    hrFeatureAccessGrant: { findMany: async () => [] },
  };
  const managerAccess = await getEffectiveUserAccess(managerClient as never, {
    userId: 'hr-manager',
    userRole: 'MANAGER',
    at,
  });
  assert.deepEqual(
    managerAccess.features.find(({ feature }) => feature === 'PERSONNEL'),
    { feature: 'PERSONNEL', permission: 'admin', workspace: 'hr' },
    'an internal MANAGER with active canonical HR ADMIN access receives the broad-manager feature projection',
  );
  assert.equal(
    new Set(managerAccess.features.map(({ feature }) => feature)).size,
    managerAccess.features.length,
    'broad manager projection must not duplicate HR action permissions',
  );

  const directOverrideClient = {
    ...client,
    workspacePermission: { findMany: async () => [] },
    roleWorkspacePermission: {
      findMany: async () => [{ id: 'hr-role-admin', workspace: 'hr', permissionLevel: 'admin', isActive: true }],
    },
    featurePermission: { findMany: async () => [] },
    roleFeaturePermission: {
      findMany: async () => [{ id: 'hr-role-personnel', workspace: 'hr', feature: 'PERSONNEL', permissionLevel: 'admin', isActive: true }],
    },
    hrWorkspaceAccessGrant: {
      findMany: async () => [{
        id: 'hr-direct-view', workspaceCode: 'HUMAN_RESOURCES', level: 'VIEW', status: 'ACTIVE',
        effectiveFrom: new Date('2026-08-01T00:00:00.000Z'), effectiveTo: null, reason: 'direct view',
      }],
    },
    hrFeatureAccessGrant: {
      findMany: async () => [{
        id: 'hr-personnel-view', featureCode: 'PERSONNEL', level: 'VIEW', status: 'ACTIVE',
        effectiveFrom: new Date('2026-08-01T00:00:00.000Z'), effectiveTo: null, reason: 'direct view',
      }],
    },
  };
  const directOverride = await getEffectiveUserAccess(directOverrideClient as never, {
    userId: 'direct-viewer', userRole: 'USER', at,
  });
  assert.deepEqual(directOverride.workspaces, [{ workspace: 'hr', permission: 'view' }]);
  assert.deepEqual(directOverride.features, [{ feature: 'PERSONNEL', permission: 'view', workspace: 'hr' }]);

  const serverSnapshot = await loadHrAuthorizationSnapshot({
    ...directOverrideClient,
    user: {
      findUnique: async () => ({ id: 'direct-viewer', role: 'USER', isActive: true }),
    },
    crossWorkspaceDuty: { findMany: async () => [] },
  } as never, 'direct-viewer');
  assert.equal(
    evaluateHrAuthorization(serverSnapshot, {
      workspaceLevel: 'ADMIN',
      feature: { code: 'PERSONNEL', level: 'ADMIN' },
    }, at).allowed,
    false,
    'server authorization must use the same direct-over-role effective precedence as discovery and profile data',
  );

  const expiredDirectClient = {
    ...directOverrideClient,
    hrWorkspaceAccessGrant: {
      findMany: async () => [{
        id: 'expired-workspace', workspaceCode: 'HUMAN_RESOURCES', level: 'ADMIN', status: 'ACTIVE',
        effectiveFrom: new Date('2026-01-01T00:00:00.000Z'), effectiveTo: new Date('2026-08-19T00:00:00.000Z'), reason: 'expired',
      }],
    },
    hrFeatureAccessGrant: {
      findMany: async () => [{
        id: 'expired-feature', featureCode: 'PERSONNEL', level: 'ADMIN', status: 'ACTIVE',
        effectiveFrom: new Date('2026-01-01T00:00:00.000Z'), effectiveTo: new Date('2026-08-19T00:00:00.000Z'), reason: 'expired',
      }],
    },
  };
  const inheritedFallback = await getEffectiveUserAccess(expiredDirectClient as never, {
    userId: 'role-admin', userRole: 'USER', at,
  });
  assert.deepEqual(inheritedFallback.workspaces, [{ workspace: 'hr', permission: 'admin' }]);
  assert.deepEqual(inheritedFallback.features, [{ feature: 'PERSONNEL', permission: 'admin', workspace: 'hr' }]);
  const inheritedServerSnapshot = await loadHrAuthorizationSnapshot({
    ...expiredDirectClient,
    user: {
      findUnique: async () => ({ id: 'role-admin', role: 'USER', isActive: true }),
    },
    crossWorkspaceDuty: { findMany: async () => [] },
  } as never, 'role-admin');
  assert.equal(
    evaluateHrAuthorization(inheritedServerSnapshot, {
      workspaceLevel: 'ADMIN',
      feature: { code: 'PERSONNEL', level: 'ADMIN' },
    }, at).allowed,
    true,
    'expired direct grants must fall back to active role defaults in server authorization',
  );
  const revokedFallback = await getEffectiveUserAccess({
    ...expiredDirectClient,
    hrWorkspaceAccessGrant: { findMany: async () => [{
      workspaceCode: 'HUMAN_RESOURCES', level: 'ADMIN', status: 'REVOKED',
      effectiveFrom: new Date('2026-08-01'), effectiveTo: null, reason: 'revoked',
    }] },
    hrFeatureAccessGrant: { findMany: async () => [{
      featureCode: 'PERSONNEL', level: 'ADMIN', status: 'REVOKED',
      effectiveFrom: new Date('2026-08-01'), effectiveTo: null, reason: 'revoked',
    }] },
  } as never, { userId: 'role-admin', userRole: 'USER', at });
  assert.deepEqual(revokedFallback.workspaces, [{ workspace: 'hr', permission: 'admin' }]);
  assert.deepEqual(revokedFallback.features, [{ feature: 'PERSONNEL', permission: 'admin', workspace: 'hr' }]);

  const datedClient = {
    ...managerClient,
    user: { findUnique: async () => ({ id: 'dated-user', role: 'USER', isActive: true }) },
    crossWorkspaceDuty: { findMany: async () => [] },
    hrWorkspaceAccessGrant: { findMany: async () => [{
      workspaceCode: 'HUMAN_RESOURCES', level: 'VIEW', status: 'ACTIVE',
      effectiveFrom: new Date('2027-01-01'), effectiveTo: new Date('2027-02-01'), reason: 'dated',
    }] },
    hrFeatureAccessGrant: { findMany: async () => [{
      featureCode: 'PERSONNEL', level: 'VIEW', status: 'ACTIVE',
      effectiveFrom: new Date('2027-01-01'), effectiveTo: new Date('2027-02-01'), reason: 'dated',
    }] },
  };
  const futureEffectiveAt = new Date('2027-01-15');
  const futureSnapshot = await loadHrAuthorizationSnapshot(datedClient as never, 'dated-user', futureEffectiveAt);
  assert.equal(
    evaluateHrAuthorization(futureSnapshot, {
      workspaceLevel: 'VIEW', feature: { code: 'PERSONNEL', level: 'VIEW' },
    }, futureEffectiveAt).allowed,
    true,
    'future-starting grants must be projected against the supplied evaluation time',
  );
  const expiredEvaluationAt = new Date('2027-02-15');
  const expiredSnapshot = await loadHrAuthorizationSnapshot(datedClient as never, 'dated-user', expiredEvaluationAt);
  assert.equal(
    evaluateHrAuthorization(expiredSnapshot, {
      workspaceLevel: 'VIEW', feature: { code: 'PERSONNEL', level: 'VIEW' },
    }, expiredEvaluationAt).allowed,
    false,
    'future-expired grants must not survive projection at the supplied evaluation time',
  );

  const danglingHrFeature = await getEffectiveUserAccess({
    ...directOverrideClient,
    roleWorkspacePermission: { findMany: async () => [] },
    hrWorkspaceAccessGrant: { findMany: async () => [] },
  } as never, { userId: 'finance-only', userRole: 'USER', at });
  assert.deepEqual(
    danglingHrFeature.features.filter(({ workspace }) => workspace === 'hr'),
    [],
    'an HR feature grant is not effective without an effective HR workspace layer',
  );

  const workspaceCappedFeature = await getEffectiveUserAccess({
    ...directOverrideClient,
    hrFeatureAccessGrant: { findMany: async () => [{
      featureCode: 'PERSONNEL', level: 'EDIT', status: 'ACTIVE',
      effectiveFrom: new Date('2026-08-01'), effectiveTo: null, reason: 'direct edit',
    }] },
  } as never, { userId: 'workspace-viewer', userRole: 'USER', at });
  assert.deepEqual(
    workspaceCappedFeature.features,
    [{ feature: 'PERSONNEL', permission: 'view', workspace: 'hr' }],
    'effective HR feature level cannot exceed the effective HR workspace level',
  );

  for (const [username, contract] of Object.entries(HR_QA_ACCESS_MATRIX)) {
    const matrixClient = {
      workspacePermission: { findMany: async () => contract.destinationWorkspace === 'ACCOUNTING'
        ? [{ workspace: 'accounting', permissionLevel: 'edit', isActive: true, expiresAt: null }]
        : [] },
      roleWorkspacePermission: { findMany: async () => [] },
      featurePermission: { findMany: async () => [] },
      roleFeaturePermission: { findMany: async () => [] },
      hrWorkspaceAccessGrant: { findMany: async () => contract.workspaceLevel
        ? [{ workspaceCode: 'HUMAN_RESOURCES', level: contract.workspaceLevel, status: 'ACTIVE', effectiveFrom: new Date('2026-08-01'), effectiveTo: null, reason: 'QA matrix' }]
        : [] },
      hrFeatureAccessGrant: { findMany: async () => Object.entries(contract.features).map(([featureCode, level]) => ({
        featureCode, level, status: 'ACTIVE', effectiveFrom: new Date('2026-08-01'), effectiveTo: null, reason: 'QA matrix',
      })) },
    };
    const matrixAccess = await getEffectiveUserAccess(matrixClient as never, { userId: username, userRole: 'USER', at });
    assert.equal(
      matrixAccess.workspaces.some(({ workspace }) => workspace === 'hr'),
      contract.workspaceLevel !== null,
      `${username}: HR workspace visibility must match the approved QA matrix`,
    );
    assert.equal(
      matrixAccess.workspaces.some(({ workspace }) => workspace === 'accounting'),
      contract.destinationWorkspace === 'ACCOUNTING',
      `${username}: Accounting visibility must remain independent from HR`,
    );
    const projectedHrFeatures = new Set(matrixAccess.features.filter(({ workspace }) => workspace === 'hr').map(({ feature }) => feature));
    for (const { code } of HR_REDESIGN_CATALOG.workspaceFeatures) {
      assert.equal(
        projectedHrFeatures.has(code),
        Object.prototype.hasOwnProperty.call(contract.features, code),
        `${username}: ${code} positive/negative visibility must match the approved QA matrix`,
      );
    }
  }

  const hrManagerFeatures = new Set(Object.keys(HR_QA_ACCESS_MATRIX.qa_hr_manager.features));
  for (const required of [
    'RECORD_PRELIMINARY_DECISION', 'MANAGE_INITIAL_INTERVIEW_CRITERIA',
    'ARCHIVE_RECRUITMENT_CASE', 'MANAGE_HR_WORK', 'MANAGE_RECRUITMENT_CASE',
    'MANAGE_PERSONNEL_SCHEDULE',
  ]) assert.equal(hrManagerFeatures.has(required), true, `qa_hr_manager must receive ${required}`);
  for (const forbidden of [
    'DASHBOARD',
    'MANAGE_PRE_EMPLOYMENT_REQUIREMENTS', 'MANAGE_COMPENSATION', 'MANAGE_PAYROLL',
    'MANAGE_FINANCE_EVIDENCE', 'RECORD_FINAL_MANAGEMENT_DECISION',
    'AUTHORITY_RESPONSIBILITY_ADMINISTRATION', 'USER_ADMINISTRATION',
  ]) assert.equal(hrManagerFeatures.has(forbidden), false, `qa_hr_manager must not receive ${forbidden}`);

  const recoveryAuthority = {
    ...client,
    user: { findUnique: async () => ({ id: 'recovery-owner', role: 'USER', isActive: true }) },
    crossWorkspaceDuty: { findMany: async () => [] },
    hrWorkspaceAccessGrant: { findMany: async () => [] },
    roleWorkspacePermission: { findMany: async () => [] },
    roleFeaturePermission: { findMany: async () => [] },
    hrFeatureAccessGrant: { findMany: async () => [{ id: 'explicit-retention', featureCode: 'MANAGE_PERFORMANCE_RETENTION',
      level: 'ADMIN', status: 'ACTIVE', effectiveFrom: new Date(0), effectiveTo: null, reason: 'Independent recovery retention authority' }] },
  };
  assert.deepEqual(await activeHrActionPermissionsForUser(recoveryAuthority as never, 'recovery-owner', at),
    ['MANAGE_PERFORMANCE_RETENTION'], 'an explicitly authorizable historical retention grant remains usable for recovery');
  for (const override of [{ status: 'REVOKED' }, { level: 'EDIT' }]) {
    const denied = { ...recoveryAuthority, hrFeatureAccessGrant: { findMany: async () => (
      (await recoveryAuthority.hrFeatureAccessGrant.findMany()).map(grant => ({ ...grant, ...override }))
    ) } };
    assert.deepEqual(await activeHrActionPermissionsForUser(denied as never, 'recovery-owner', at), []);
  }
  console.log('Effective access service tests passed.');
};

void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
