import { directMaintenance } from '../services/directMaintenanceCatalog';
import fs from 'node:fs';
import path from 'node:path';
import { protectedMigrationDirectory } from '../services/protectedMigrationDirectory';
import { createHash } from 'node:crypto';
import { prisma, disconnectDatabase } from '../lib/prisma';

const fail = (code: string): never => { throw Object.assign(new Error(code), { code }); };
const required = (key: string) => {
  const value = process.env[key];
  if (!value || value.length > 256) fail('PROTECTED_MIGRATION_OWNER_REQUIRED');
  return value!;
};

async function main() {
  // The ordinary migration dispatcher never selects this path. A private
  // host must supply the mounted grant and collect the post-commit result.
  if (process.argv.length === 3 && process.argv[2] === '--apply-native-sms-tracking') {
    if (!directMaintenance(process.env.DEPLOYMENT_TARGET_COMMIT)
      || process.env.SABALAN_SYNTHETIC_MAINTENANCE_SHA256 !== undefined
      || !/^[a-f0-9]{64}$/.test(required('DEPLOYMENT_SMS_GRANT_SHA256'))
      || process.env.DEPLOYMENT_SMS_INSTALLATION_SHA256 !== undefined
      || !fs.fstatSync(1).isFIFO()) fail('SMS_INSTALLATION_CONTEXT_INVALID');
    const owner = { deploymentId: required('DEPLOYMENT_ID'), releaseId: required('DEPLOYMENT_RELEASE_ID'),
      leaseToken: required('DEPLOYMENT_LEASE_TOKEN') };
    const { assertProtectedBridgeMigrationAuthority } = await import('../services/protectedBridgeMigrations');
    const { installNativeSmsUnderLease } = await import('../services/protectedSmsMigration');
    await assertProtectedBridgeMigrationAuthority(prisma, owner);
    const result = await installNativeSmsUnderLease();
    await assertProtectedBridgeMigrationAuthority(prisma, owner);
    // Never return generic migration success. The host must independently
    // verify the committed receipt before advancing the lease.
    process.stdout.write(JSON.stringify(result) + '\n');
    return;
  }
  const smsPlan = process.argv.length === 3 && process.argv[2] === '--verify-native-sms-plan';
  const paper = process.argv.length === 3 && process.argv[2] === '--apply-native-paper-receipt';
  const reader = process.argv.length === 3 && process.argv[2] === '--apply-native-reader';
  const nativeAccounting = process.argv.length === 3 && process.argv[2] === '--apply-native-accounting';
  const verifyCurrent = process.argv.length === 3 && process.argv[2] === '--verify-current';
  const verifyPlan = process.argv.length === 3 && process.argv[2] === '--verify-plan';
  const inspectAccounting = process.argv.length === 3 && process.argv[2] === '--inspect-accounting-source';
  if (!smsPlan && !paper && !reader && !nativeAccounting && !inspectAccounting && !verifyCurrent && !verifyPlan && process.argv.length !== 2) fail('PROTECTED_MIGRATION_ARGUMENTS_UNSUPPORTED');
  const direct = directMaintenance(process.env.DEPLOYMENT_TARGET_COMMIT);
  // No generic DDL command is admitted for a direct release.
  if (smsPlan && (!direct || process.env.SABALAN_SYNTHETIC_MAINTENANCE_SHA256 !== undefined)) fail('SMS_PLAN_CONTEXT_INVALID');
  if (reader || (paper && !direct) || (direct && !smsPlan && !paper && !verifyPlan && !verifyCurrent)) fail('DIRECT_DDL_FORBIDDEN');
  const owner = smsPlan || verifyCurrent || verifyPlan || inspectAccounting ? null : {
    deploymentId: required('DEPLOYMENT_ID'), releaseId: required('DEPLOYMENT_RELEASE_ID'), leaseToken: required('DEPLOYMENT_LEASE_TOKEN'),
  };
  const migrations = verifyCurrent ? null : await import('../services/protectedBridgeMigrations');
  if (owner && migrations) await migrations.assertProtectedBridgeMigrationAuthority(prisma, owner);
  const directory = protectedMigrationDirectory;
  const files = new Map(fs.readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => {
    if (!/^\d{14}_[a-zA-Z0-9_]+$/.test(entry.name)) fail('PROTECTED_MIGRATION_SOURCE_NAME_INVALID');
    return [entry.name, fs.readFileSync(path.join(directory, entry.name, 'migration.sql'))] as const;
  }));
  if (inspectAccounting && migrations) {
    console.log(JSON.stringify(await migrations.inspectAccountingSource(prisma, files)));
    return;
  }
  const history = await prisma.$queryRaw<Array<{ name: string; checksum: string; finished: Date | null; rolledBack: Date | null }>>`
    SELECT migration_name AS name,checksum,finished_at AS finished,rolled_back_at AS "rolledBack" FROM public._prisma_migrations`;
  const applied = new Set<string>();
  for (const row of history) {
    if (row.rolledBack) continue;
    const bytes = files.get(row.name);
    if (!row.finished || applied.has(row.name) || !bytes || createHash('sha256').update(bytes).digest('hex') !== row.checksum) {
      fail('PROTECTED_MIGRATION_HISTORY_REQUIRES_INSPECTION');
    }
    applied.add(row.name);
  }
  const sms = '20261228170000_sms_tracking';
  if (smsPlan || ((verifyPlan || verifyCurrent) && files.has(sms))) {
    if (!direct || process.env.SABALAN_SYNTHETIC_MAINTENANCE_SHA256 !== undefined) fail('SMS_PLAN_CONTEXT_INVALID');
    const { reviewProtectedSmsSources, verifySmsPredecessor } = await import('../services/protectedSmsMigration');
    if (!applied.has(sms)) {
      if (verifyCurrent) fail('PROTECTED_MIGRATION_CURRENT_LEDGER_INCOMPLETE');
      const plan = await verifySmsPredecessor(files, applied);
      console.log(JSON.stringify({ ...plan, ...(verifyPlan && { protectedMigrationPlanVerified: true }),
        maintenanceRequired: true }));
      return;
    }
    // The dedicated predecessor command must never authorize a retry.
    if (smsPlan || applied.size !== files.size) fail('SMS_MIGRATION_HISTORY_CHANGED');
    reviewProtectedSmsSources(files);
    const { verifyInstalledSmsCatalog } = await import('../services/protectedBridgeMigrations');
    await verifyInstalledSmsCatalog(prisma);
    console.log(JSON.stringify(verifyPlan ? { protectedMigrationPlanVerified: true, pending: [] }
      : { protectedMigrationLedgerCurrent: true, appliedCount: applied.size }));
    return;
  }
  if (direct || applied.has('20261223080000_attendance_reader_diagnostics')) {
    const bridge = migrations ?? await import('../services/protectedBridgeMigrations');
    if (paper && direct && owner) {
      await bridge.applyPaperReceipt(prisma, owner, files, applied);
      console.log(JSON.stringify({ protectedMigrationsCompleted: true, pendingCount: 0 }));
      return;
    }
    const pending = await bridge.verifyPaperReceipt(prisma, files, applied);
    if (pending.length && !verifyPlan) fail('DIRECT_CATALOG_CHANGED');
    if (nativeAccounting) fail('DIRECT_DDL_FORBIDDEN');
    console.log(JSON.stringify(verifyPlan ? { protectedMigrationPlanVerified: true, pending }
      : verifyCurrent ? { protectedMigrationLedgerCurrent: true, appliedCount: applied.size }
        : { protectedMigrationsCompleted: true, pendingCount: 0 }));
    return;
  }
  if (!nativeAccounting && applied.size === files.size
    && process.env.SABALAN_DATABASE_TRANSPORT === 'native-postgres-v1'
    && process.env.BACKEND_RUNTIME_ROLE === 'control') {
    const reader = migrations ?? await import('../services/protectedBridgeMigrations');
    await reader.verifyCompletedAccountingRelease(prisma, files, applied);
    if (owner) await reader.assertProtectedBridgeMigrationAuthority(prisma, owner);
    console.log(JSON.stringify(verifyCurrent ? { protectedMigrationLedgerCurrent: true, appliedCount: applied.size }
      : verifyPlan ? { protectedMigrationPlanVerified: true, pending: [] }
        : { protectedMigrationsCompleted: true, pendingCount: 0 }));
    return;
  }
  if (!migrations) {
    if ([...files.keys()].some(name => !applied.has(name))) fail('PROTECTED_MIGRATION_CURRENT_LEDGER_INCOMPLETE');
    console.log(JSON.stringify({ protectedMigrationLedgerCurrent: true, appliedCount: applied.size }));
    return;
  }
  // Native accounting has a stricter, read-only plan. The mutation command
  // must still establish independent release authority after checkpointing.
  if (verifyPlan && process.env.SABALAN_DATABASE_TRANSPORT === 'native-postgres-v1'
    && process.env.BACKEND_RUNTIME_ROLE === 'control' && process.env.DEPLOYMENT_MODE === 'release'
    && process.env.DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY === 'erp-only'
    && process.env.DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY === 'erp-only'
    && migrations.hasPendingAccountingMigration(files, applied)) {
    console.log(JSON.stringify(await migrations.verifyNativeAccountingPlan(prisma, files)));
    return;
  }
  if (nativeAccounting && owner) {
    const result = await migrations.applyNativeAccountingRelease(prisma, owner, files, applied);
    await migrations.assertProtectedBridgeMigrationAuthority(prisma, owner);
    if (result.appliedCount !== 7 || result.totalCount !== 116) fail('PROTECTED_ACCOUNTING_PARTIAL_EPOCH');
    console.log(JSON.stringify({ protectedMigrationsCompleted: true, pendingCount: result.appliedCount }));
    return;
  }
  const { planProtectedCurrentRelease, applyProtectedCurrentRelease,
    assertProtectedBridgeMigrationAuthority } = migrations;
  // The entire pinned current release is compiled before the first DDL.
  // The old Oct14 migration is historical native history on the retained
  // production state; it is not retroactively given a bridge receipt.
  const { pending, release } = planProtectedCurrentRelease(files, applied);
  if (!owner) {
    await migrations.preflightProtectedCurrentRelease(prisma, release, applied);
    console.log(JSON.stringify({ protectedMigrationPlanVerified: true, pending }));
    return;
  }
  const result = await applyProtectedCurrentRelease(prisma, owner, release, applied);
  console.log(JSON.stringify({ protectedCurrentRelease: result }));
  await assertProtectedBridgeMigrationAuthority(prisma, owner);
  console.log(JSON.stringify({ protectedMigrationsCompleted: true, pendingCount: pending.length }));
}

main().catch((error: any) => {
  console.error(JSON.stringify({ ok: false, code: error?.code || 'PROTECTED_MIGRATION_FAILED' }));
  process.exitCode = 1;
}).finally(disconnectDatabase);
