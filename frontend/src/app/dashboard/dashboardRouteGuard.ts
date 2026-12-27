export function deniesDashboardWorkspaceRoute(input: {
  workspaceAccessLoading: boolean;
  currentWorkspace: string | null;
  taskScopedDutyRoute: boolean;
  accessibleWorkspaceIds: readonly string[];
  routeAllowed: boolean | null;
}) {
  return Boolean(!input.workspaceAccessLoading
    && input.currentWorkspace
    && !input.taskScopedDutyRoute
    && input.routeAllowed !== true
    && !input.accessibleWorkspaceIds.includes(input.currentWorkspace));
}

export function resolveDashboardEntry(role: string, workspaces: readonly { id: string; path: string }[], lastWorkspace: string | null) {
  const managerial = role === 'ADMIN' || role === 'MANAGER';
  // Selecting the main dashboard clears the saved workspace, even for one-workspace managers.
  if (managerial && lastWorkspace === null) return { destination: undefined, managerial };
  const preferred = workspaces.find(workspace => workspace.id === lastWorkspace);
  const target = workspaces.length === 1 ? workspaces[0] : preferred ?? (managerial ? undefined : workspaces[0]);
  return { destination: target?.path, managerial };
}
