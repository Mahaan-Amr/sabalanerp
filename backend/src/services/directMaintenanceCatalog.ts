import { syntheticIdentity } from './syntheticMaintenanceIdentity';
import type { ProtectedCatalogSource } from './protectedCatalogPortability';

// Private control runtime only. This does not opt a serving process into Maintenance.
const completedEpoch = '20261227090000_attendance_day_completion';

export function directMaintenance(target: unknown) {
  const candidate = process.env.SABALAN_DIRECT_TARGET;
  if (candidate === undefined) return false;
  if (!/^[a-f0-9]{40}$/.test(candidate) || target !== candidate || process.env.APP_COMMIT !== candidate
    || process.env.SABALAN_DATABASE_TRANSPORT !== 'native-postgres-v1' || process.env.SYSTEM_RECOVERY_OPERATION_ID
    || process.env.BACKEND_RUNTIME_ROLE !== 'control' || process.env.DEPLOYMENT_TARGET_COMMIT !== candidate
    || process.env.DEPLOYMENT_MODE !== 'release' || process.env.DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY !== 'erp-only'
    || process.env.DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY !== 'erp-only'
    || !/^deploy-\d{8}T\d{6}Z-[a-f0-9]{16}-release$/.test(process.env.DEPLOYMENT_ID || '')) {
    throw new Error('DIRECT_MAINTENANCE_CONTEXT_UNPROVEN');
  }
  return true;
}

export function directCatalogReceipt(source: ProtectedCatalogSource | undefined) {
  const isolated = syntheticIdentity();
  if (isolated && (isolated.stage !== 'reader' || source?.database.oid !== isolated.oid
    || source.database.systemIdentifier !== isolated.system)) throw new Error('DIRECT_MAINTENANCE_CATALOG_UNPROVEN');
  if (!source || source.format !== 'sabalan-protected-catalog-source/v1' || source.deploymentId !== process.env.DEPLOYMENT_ID || source.migrationName !== (isolated ? '20261221160100_project_return_posting_runtime_permission' : completedEpoch)
    || source.accountingRowsSha256 !== undefined || !/^[a-f0-9]{64}$/.test(source.receiptSha256)
    || source.database.name !== (isolated?.database ?? 'sabalanerp') || source.physicalColumns !== null) {
    throw new Error('DIRECT_MAINTENANCE_CATALOG_UNPROVEN');
  }
  return source.receiptSha256;
}
