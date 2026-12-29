import { isDeepStrictEqual } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { protectedMigrationDirectory } from './protectedMigrationDirectory';
import { reviewProtectedSmsSources } from './protectedSmsMigration';
import { syntheticIdentity } from './syntheticMaintenanceIdentity';
import { sameCatalogDatabase, type ProtectedCatalogSource } from './protectedCatalogPortability';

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
  return checkedReceipt(source, completedEpoch);
}

// A checkpoint and its return must agree on the exact packaged successor.
// A Paper receipt alone does not select SMS, and no flag grants DDL authority.
export async function directDeploymentReceipt(source: ProtectedCatalogSource | undefined) {
  if (source?.migrationName === '20261228170000_sms_tracking') {
    if (syntheticIdentity() || !directMaintenance(process.env.DEPLOYMENT_TARGET_COMMIT)) {
      throw new Error('DIRECT_MAINTENANCE_CATALOG_UNPROVEN');
    }
    const { originalSmsInstallation } = await import('./nativeSmsAuthority');
    const original = originalSmsInstallation();
    // Never infer continuity from an OID change or from the archive itself.
    if (!sameCatalogDatabase(source.database, original.database)
      || !isDeepStrictEqual(source.smsInstallation, original.installation)
      || source.receiptSha256 !== original.installation.receiptSha256) {
      throw new Error('DIRECT_SMS_INSTALLATION_UNPROVEN');
    }
    packagedSmsSources();
    return checkedReceipt(source, '20261228170000_sms_tracking');
  }
  if (source?.smsInstallation !== undefined || process.env.DEPLOYMENT_SMS_INSTALLATION_SHA256 !== undefined) {
    throw new Error('DIRECT_SMS_INSTALLATION_UNPROVEN');
  }
  if (source?.migrationName !== '20261227100000_paper_delivery_receipt') return directCatalogReceipt(source);
  if (syntheticIdentity() || !directMaintenance(process.env.DEPLOYMENT_TARGET_COMMIT)) {
    throw new Error('DIRECT_MAINTENANCE_CATALOG_UNPROVEN');
  }
  packagedSmsSources();
  return checkedReceipt(source, '20261227100000_paper_delivery_receipt');
}

export function packagedSmsSources() {
  const sources = new Map<string, Buffer>();
  for (const entry of fs.readdirSync(protectedMigrationDirectory, { withFileTypes: true })) {
    if (entry.isFile() && entry.name === 'migration_lock.toml') continue;
    if (!entry.isDirectory()) throw new Error('SMS_MIGRATION_SOURCE_INVALID');
    const file = path.join(protectedMigrationDirectory, entry.name, 'migration.sql');
    if (!fs.lstatSync(file).isFile()) throw new Error('SMS_MIGRATION_SOURCE_INVALID');
    sources.set(entry.name, fs.readFileSync(file));
  }
  reviewProtectedSmsSources(sources);
  return sources;
}

function checkedReceipt(source: ProtectedCatalogSource | undefined, expected: string) {
  const isolated = syntheticIdentity();
  if (isolated && (isolated.stage !== 'reader' || source?.database.oid !== isolated.oid
    || source.database.systemIdentifier !== isolated.system)) throw new Error('DIRECT_MAINTENANCE_CATALOG_UNPROVEN');
  if (!source || source.format !== 'sabalan-protected-catalog-source/v1' || source.deploymentId !== process.env.DEPLOYMENT_ID || source.migrationName !== (isolated ? '20261221160100_project_return_posting_runtime_permission' : expected)
    || source.accountingRowsSha256 !== undefined || !/^[a-f0-9]{64}$/.test(source.receiptSha256)
    || source.database.name !== (isolated?.database ?? 'sabalanerp') || source.physicalColumns !== null) {
    throw new Error('DIRECT_MAINTENANCE_CATALOG_UNPROVEN');
  }
  return source.receiptSha256;
}
