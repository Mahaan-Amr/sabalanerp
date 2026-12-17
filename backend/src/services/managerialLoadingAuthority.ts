export const hasManagerialLoadingAuthority = (role?: string) => role === 'ADMIN' || role === 'MANAGER';

export function managerialLoadingReason(role: string | undefined, explanation: string | undefined, action: string) {
  return explanation?.trim() || (hasManagerialLoadingAuthority(role) ? `${action} با اختیار مدیریتی` : undefined);
}

const accountingLoadingFeatures = new Set([
  'accounting_dispatch_candidates_view',
  'accounting_dispatch_candidates_manage',
  'accounting_dispatch_confirmation_manage',
]);

export const isAccountingDispatchFeature = (workspace: string, feature: string) =>
  workspace === 'accounting' && accountingLoadingFeatures.has(feature);

export const isManagerialLoadingFeature = (workspace: string, feature: string) =>
  isAccountingDispatchFeature(workspace, feature) ||
  (workspace === 'logistics' && (feature.startsWith('logistics_loadings_') || feature === 'logistics_corrections_create'));
