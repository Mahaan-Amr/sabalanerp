import assert from 'node:assert/strict';
import { deniesDashboardWorkspaceRoute, resolveDashboardEntry } from './dashboardRouteGuard';

const denied = deniesDashboardWorkspaceRoute({
  workspaceAccessLoading: false,
  currentWorkspace: 'sales',
  taskScopedDutyRoute: false,
  accessibleWorkspaceIds: [],
  routeAllowed: true,
});

assert.equal(denied, false,
  'مجوز صریح مسیر فروش همکار باید نبود دسترسی عمومی فضای فروش را برای همان صفحه پوشش دهد');

assert.equal(deniesDashboardWorkspaceRoute({
  workspaceAccessLoading: false,
  currentWorkspace: 'sales',
  taskScopedDutyRoute: false,
  accessibleWorkspaceIds: [],
  routeAllowed: false,
}), true, 'مسیر ردشده بدون دسترسی عمومی باید بسته بماند');

assert.equal(deniesDashboardWorkspaceRoute({
  workspaceAccessLoading: false,
  currentWorkspace: 'sales',
  taskScopedDutyRoute: false,
  accessibleWorkspaceIds: [],
  routeAllowed: null,
}), true, 'پیش از دریافت تصمیم سرور، مسیر فاقد دسترسی عمومی باید بسته بماند');
const sales = { id: 'sales', path: '/dashboard/sales' };
const crm = { id: 'crm', path: '/dashboard/crm' };
for (const role of ['ADMIN', 'MANAGER', 'USER']) {
  const managerial = role !== 'USER';
  assert.deepEqual(resolveDashboardEntry(role, [sales], null), { destination: managerial ? undefined : sales.path, managerial });
  assert.deepEqual(resolveDashboardEntry(role, [sales], 'sales'), { destination: sales.path, managerial });
  assert.deepEqual(resolveDashboardEntry(role, [sales], 'crm'), { destination: sales.path, managerial });
  assert.deepEqual(resolveDashboardEntry(role, [sales, crm], 'crm'), { destination: crm.path, managerial });
  for (const last of [null, 'missing']) {
    assert.deepEqual(resolveDashboardEntry(role, [sales, crm], last), { destination: managerial ? undefined : sales.path, managerial });
  }
  assert.deepEqual(resolveDashboardEntry(role, [], null), { destination: undefined, managerial });
}
console.log('Dashboard route guard tests passed.');
