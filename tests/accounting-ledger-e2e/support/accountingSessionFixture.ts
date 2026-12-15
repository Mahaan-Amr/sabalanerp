import type { Page } from '@playwright/test';

/** Public HTTP session boundary for UI contract tests. No real login or ledger write occurs. */
export async function installAccountingSessionFixture(page: Page, role: 'ADMIN' | 'USER' = 'ADMIN') {
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    const user = { id: 'accounting-ui-fixture', firstName: 'حسابدار', lastName: 'آزمون', role, isActive: true };
    const data = path.endsWith('/dashboard/profile')
      ? { ...user, username: user.id, permissions: { features: [], workspaces: [{ workspace: 'accounting', permissionLevel: 'admin' }] } }
      : path.endsWith('/auth/me') ? user
      : path.endsWith('/dashboard/route-availability') ? { allowed: true }
      : path.endsWith('/auth/login') ? { user, mustChangePassword: false }
      : path.endsWith('/workspace-permissions/user-workspaces') ? [{ workspace: 'accounting', permission: 'admin' }]
      : { items: [], total: 0, notifications: [], unreadCount: 0 };
    return route.fulfill({ json: { success: true, data, ...(path.endsWith('/auth/me') || path.endsWith('/auth/login') ? { session: { id: 'accounting_fixture_session' } } : {}) } });
  });
}
