import { isDeepStrictEqual } from 'node:util';
import { directMaintenance } from '../services/directMaintenanceCatalog';
import fs from 'node:fs';
import { recoverUnit, restoreUnit, requireBoundary } from '../../scripts/clamav-checkpoint.mjs';
import path from 'node:path';
import { disconnectDatabase, prisma } from '../lib/prisma';
import { Prisma } from '@prisma/client';
import { bindConfigurationCheckpoint, readSecret } from '../services/deploymentCheckpointStorage';
import { decryptRecoveryArchive, sha256File } from '../services/recoveryCrypto';
import { configuredInquiryRecoveryMode, recoveryPackageInquiryScope } from '../services/systemRecoveryPolicy';
import { stageAndPromoteRecovery, validateRecoveryPackage } from '../services/systemRecoveryEngine';
import { assertProtectedRoleCheckpointBoundary, configuredProtectedDatabaseRoleRecovery } from '../services/protectedDatabaseRoleRecovery';
import { RECOVERY_COORDINATION_DIR, setRecoveryRuntimeState } from '../services/recoveryRuntime';
import { checkpointMetadataTransport, readCanonicalCheckpointMetadata } from '../services/deploymentCheckpointMetadataIdentity';
import { type CatalogDatabaseIdentity, sameCatalogDatabase } from '../services/protectedCatalogPortability';

type CheckpointMetadata = {
  deploymentId: string;
  localPath: string;
  checksum: string;
  localVerified: boolean;
  remoteVerified: boolean;
  sourceDatabase?: CatalogDatabaseIdentity;
  rollbackReleaseSet: Record<'backend' | 'frontend' | 'nginx' | 'postgres', string> & { inquiry?: string; clamav?: string };
};

const main = async () => {
  const metadataPath = path.join(RECOVERY_COORDINATION_DIR, 'deployment-checkpoint.json');
  const rawMetadata = JSON.parse(await fs.promises.readFile(metadataPath, 'utf8'));
  const metadata = rawMetadata as CheckpointMetadata;
  const direct = directMaintenance(process.env.DEPLOYMENT_TARGET_COMMIT);
  if (direct && (rawMetadata.targetCommit !== process.env.DEPLOYMENT_TARGET_COMMIT
    || rawMetadata.deploymentId !== process.env.DEPLOYMENT_ID || rawMetadata.accountingRowsSha256 !== undefined
    || typeof rawMetadata.directCatalogReceiptSha256 !== 'string'
    || !/^[a-f0-9]{64}$/.test(rawMetadata.directCatalogReceiptSha256))) {
    throw new Error('DIRECT_ROLLBACK_SCOPE_UNPROVEN');
  }
  if (!direct && rawMetadata.directCatalogReceiptSha256 !== undefined) throw new Error('DIRECT_ROLLBACK_CONTEXT_REQUIRED');
  const verifySmsOwner = async () => {
    if (rawMetadata.smsInstallation === undefined && process.env.DEPLOYMENT_SMS_INSTALLATION_SHA256 === undefined) return;
    if (!direct || !metadata.sourceDatabase) throw new Error('DIRECT_SMS_ROLLBACK_UNPROVEN');
    const { originalSmsInstallation } = await import('../services/nativeSmsAuthority');
    const original = originalSmsInstallation();
    const canonical = readCanonicalCheckpointMetadata(rawMetadata);
    if (!isDeepStrictEqual(rawMetadata.smsInstallation, original.installation)
      || rawMetadata.directCatalogReceiptSha256 !== original.installation.receiptSha256
      || !sameCatalogDatabase(metadata.sourceDatabase, original.database)
      || canonical.metadata.restoreVerified !== true || canonical.metadata.manifestReadable !== true) {
      throw new Error('DIRECT_SMS_ROLLBACK_UNPROVEN');
    }
    const owner = await prisma.deploymentOperation.findUnique({
      where: { id: metadata.deploymentId }, select: { checkpointJson: true },
    });
    const saved = owner?.checkpointJson;
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)
      || checkpointMetadataTransport(saved).canonicalMetadataSha256 !== canonical.sha256) {
      throw new Error('DIRECT_SMS_ROLLBACK_MANIFEST_CHANGED');
    }
  };
  await verifySmsOwner();
  if (!metadata.localVerified || !metadata.remoteVerified || !metadata.localPath || !metadata.checksum) {
    throw Object.assign(new Error('The deployment checkpoint is not proven safe for automatic rollback.'), {
      code: 'DEPLOYMENT_ROLLBACK_CHECKPOINT_UNVERIFIED',
    });
  }
  // The checkpoint reference is historical. A rollback is permitted to
  // consume the latest verified configuration, never to publish the old one.
  const configuration = await bindConfigurationCheckpoint({
    deploymentId: metadata.deploymentId, releaseId: rawMetadata.releaseId,
    targetCommit: rawMetadata.targetCommit, phase: 'ROLLBACK_STARTED',
  }, rawMetadata.protectedConfiguration);
  if (configuration.checkpoint || rawMetadata.canonicalMetadata?.protectedConfiguration !== undefined) {
    const canonical = readCanonicalCheckpointMetadata(rawMetadata);
    if (!configuration.checkpoint || metadata.deploymentId !== process.env.DEPLOYMENT_ID
      || rawMetadata.releaseId !== process.env.DEPLOYMENT_RELEASE_ID
      || rawMetadata.targetCommit !== process.env.DEPLOYMENT_TARGET_COMMIT
      || rawMetadata.restoreVerified !== true || rawMetadata.manifestReadable !== true) {
      throw new Error('DEPLOYMENT_CONFIGURATION_ROLLBACK_UNPROVEN');
    }
    await assertProtectedRoleCheckpointBoundary({ prisma, coordinationDir: RECOVERY_COORDINATION_DIR,
      id: metadata.deploymentId, phase: 'ROLLBACK_STARTED', checksum: metadata.checksum });
    const owner = await prisma.deploymentOperation.findUnique({
      where: { id: metadata.deploymentId }, select: { checkpointJson: true },
    });
    const saved = owner?.checkpointJson;
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)
      || checkpointMetadataTransport(saved).canonicalMetadataSha256 !== canonical.sha256) {
      throw new Error('DEPLOYMENT_CONFIGURATION_MANIFEST_MISMATCH');
    }
  }
  if (await sha256File(metadata.localPath) !== metadata.checksum) {
    throw Object.assign(new Error('The local rollback checkpoint checksum changed.'), { code: 'DEPLOYMENT_ROLLBACK_CHECKSUM_MISMATCH' });
  }
  const localKey = await readSecret('DEPLOYMENT_LOCAL_ROLLBACK_KEY');
  const roleRecovery = configuredProtectedDatabaseRoleRecovery();
  if (configuration.checkpoint && !roleRecovery) throw new Error('DEPLOYMENT_CONFIGURATION_BOUNDARY_REQUIRED');
  const protectedDatabaseRoles = roleRecovery && {
    ...roleRecovery,
    assertBoundary: async () => {
      await assertProtectedRoleCheckpointBoundary({ prisma, coordinationDir: RECOVERY_COORDINATION_DIR,
        id: metadata.deploymentId, phase: 'ROLLBACK_STARTED', checksum: metadata.checksum });
      await configuration.assertCurrent();
    },
  };
  await protectedDatabaseRoles?.assertBoundary();
  const validated = await validateRecoveryPackage({ sourcePath: metadata.localPath, passphrase: localKey, prisma,
    protectedDatabaseRoles: protectedDatabaseRoles ?? null });
  const sourceTopology = recoveryPackageInquiryScope(validated.manifest);
  if (sourceTopology !== configuredInquiryRecoveryMode()
    || Boolean(metadata.rollbackReleaseSet.inquiry) !== (sourceTopology === 'legacy-inquiry')) {
    throw new Error('Rollback release and checkpoint Inquiry topology differ.');
  }
  const clamavUnit = path.join(RECOVERY_COORDINATION_DIR, `clamav-checkpoint-${metadata.deploymentId}`);
  if (validated.manifest.components.some((item) => item.path.startsWith(`recovery-coordination/clamav-checkpoint-${metadata.deploymentId}/`))) {
    const session = JSON.parse(await fs.promises.readFile(path.join(process.env.DEPLOYMENT_REPORT_DIR || '/app/deployment-reports', 'active-deployment-session.json'), 'utf8'));
    const maintenance = JSON.parse(await fs.promises.readFile(path.join(RECOVERY_COORDINATION_DIR, 'deployment-maintenance.json'), 'utf8'));
    const active = await prisma.deploymentOperation.findUnique({ where: { activeKey: 'production' } });
    requireBoundary({ session, active, maintenance, id: metadata.deploymentId, token: process.env.DEPLOYMENT_LEASE_TOKEN || '', phase: 'ROLLBACK_STARTED' });
    await recoverUnit({
      unit: clamavUnit, id: metadata.deploymentId, checkpoint: { ...metadata, manifest: validated.manifest },
      readArchive: (destination) => decryptRecoveryArchive(metadata.localPath, destination, localKey),
    });
    // Recheck the live lease after potentially large archive IO, before any bank mutation.
    const liveSession = JSON.parse(await fs.promises.readFile(path.join(process.env.DEPLOYMENT_REPORT_DIR || '/app/deployment-reports', 'active-deployment-session.json'), 'utf8'));
    const liveMaintenance = JSON.parse(await fs.promises.readFile(path.join(RECOVERY_COORDINATION_DIR, 'deployment-maintenance.json'), 'utf8'));
    const liveActive = await prisma.deploymentOperation.findUnique({ where: { activeKey: 'production' } });
    requireBoundary({ session: liveSession, active: liveActive, maintenance: liveMaintenance, id: metadata.deploymentId, token: process.env.DEPLOYMENT_LEASE_TOKEN || '', phase: 'ROLLBACK_STARTED' });
    await restoreUnit({ bank: '/app/recovery-sources/clamav', unit: clamavUnit, id: metadata.deploymentId, checkpoint: { ...metadata, manifest: validated.manifest }, beforeMutation: async () => {
      await configuration.assertCurrent();
      const currentSession = JSON.parse(await fs.promises.readFile(path.join(process.env.DEPLOYMENT_REPORT_DIR || '/app/deployment-reports', 'active-deployment-session.json'), 'utf8'));
      const currentMaintenance = JSON.parse(await fs.promises.readFile(path.join(RECOVERY_COORDINATION_DIR, 'deployment-maintenance.json'), 'utf8'));
      const currentActive = await prisma.deploymentOperation.findUnique({ where: { activeKey: 'production' } });
      requireBoundary({ session: currentSession, active: currentActive, maintenance: currentMaintenance, id: metadata.deploymentId, token: process.env.DEPLOYMENT_LEASE_TOKEN || '', phase: 'ROLLBACK_STARTED' });
    } });
  }
  setRecoveryRuntimeState('MAINTENANCE', metadata.deploymentId, 'Automatic deployment rollback is in progress.');
  const nativeCatalogRollback = direct || (process.env.SABALAN_DATABASE_TRANSPORT === 'native-postgres-v1'
    && !process.env.SYSTEM_RECOVERY_OPERATION_ID && rawMetadata.accountingRowsSha256 !== undefined);
  if (nativeCatalogRollback && (!protectedDatabaseRoles || !metadata.sourceDatabase
    || (!direct && !/^[a-f0-9]{64}$/.test(rawMetadata.accountingRowsSha256)))) {
    throw new Error('NATIVE_ACCOUNTING_ROLLBACK_SCOPE_UNPROVEN');
  }
  const transferRollbackLease = async (stage: import('@prisma/client').PrismaClient) => {
    if (!protectedDatabaseRoles) throw new Error('NATIVE_ACCOUNTING_ROLE_BOUNDARY_REQUIRED');
    await protectedDatabaseRoles.assertBoundary();
    const operation = await prisma.deploymentOperation.findUnique({ where: { id: metadata.deploymentId } });
    if (!operation || operation.activeKey !== 'production' || operation.phase !== 'ROLLBACK_STARTED'
      || operation.completedAt || operation.leaseToken !== process.env.DEPLOYMENT_LEASE_TOKEN
      || operation.releaseId !== rawMetadata.releaseId || operation.targetCommit !== rawMetadata.targetCommit
      || !operation.checkpointJson || typeof operation.checkpointJson !== 'object'
      || Array.isArray(operation.checkpointJson)
      || operation.checkpointJson.checksum !== metadata.checksum
      || (direct && operation.checkpointJson.directCatalogReceiptSha256 !== rawMetadata.directCatalogReceiptSha256)
      || operation.checkpointJson.accountingRowsSha256 !== rawMetadata.accountingRowsSha256
      || operation.checkpointJson.localVerified !== true || operation.checkpointJson.remoteVerified !== true
      || operation.checkpointJson.restoreVerified !== true || operation.checkpointJson.manifestReadable !== true) {
      throw new Error('NATIVE_ACCOUNTING_ROLLBACK_LEASE_CHANGED');
    }
    // The dump contains this same operation at SERVICES_DRAINED. Preserve its
    // identity and token. Never acquire a new lease or clear a competing owner.
    await stage.$transaction(async tx => {
      const [scope] = await tx.$queryRaw<{ valid: boolean }[]>`
        SELECT current_database() ~ '^sabalan_restore_[a-f0-9]{12}$'
          AND (pg_control_system()).system_identifier::text = ${metadata.sourceDatabase!.systemIdentifier}
          AND EXISTS (SELECT FROM pg_database WHERE datname=current_database() AND datconnlimit=0
            AND oid::text <> ${metadata.sourceDatabase!.oid})
          AND ${operation.leaseExpiresAt}::timestamp > clock_timestamp() AT TIME ZONE 'UTC' + interval '30 seconds' AS valid`;
      if (!scope?.valid) throw new Error('NATIVE_ACCOUNTING_ROLLBACK_STAGE_UNPROVEN');
      const changed = await tx.deploymentOperation.updateMany({
        where: { id: operation.id, activeKey: 'production', phase: 'SERVICES_DRAINED', completedAt: null,
          owner: operation.owner, releaseId: operation.releaseId, targetCommit: operation.targetCommit,
          leaseToken: operation.leaseToken, startedAt: operation.startedAt },
        data: { phase: operation.phase, leaseExpiresAt: operation.leaseExpiresAt, heartbeatAt: operation.heartbeatAt,
          checkpointJson: operation.checkpointJson as Prisma.InputJsonObject, reportJson: operation.reportJson ?? Prisma.DbNull },
      });
      if (changed.count !== 1) throw new Error('NATIVE_ACCOUNTING_ROLLBACK_SOURCE_CHANGED');
    });
    await protectedDatabaseRoles.assertBoundary();
  };
  await configuration.assertCurrent();
  const result = await stageAndPromoteRecovery({
    operationId: `rollback-${metadata.deploymentId}`,
    sourcePath: metadata.localPath,
    passphrase: localKey,
    packageType: 'COMPLETE',
    checksum: metadata.checksum,
    actorId: 'deployment-service',
    actorDisplay: 'Automated deployment service',
    authorizationMode: 'BREAK_GLASS',
    breakGlassReason: `Automatic rollback for deployment ${metadata.deploymentId}`,
    applyMigrations: false,
    preservePackage: true,
    protectedDatabaseRoles,
    protectedCatalogRollback: {
      deploymentId: metadata.deploymentId,
      sourceDatabase: metadata.sourceDatabase,
      smsInstallation: rawMetadata.smsInstallation,
      assertBoundary: async () => {
        await verifySmsOwner();
        await configuration.assertCurrent();
        const { metadata: canonical } = readCanonicalCheckpointMetadata(rawMetadata);
        const [current] = await prisma.$queryRaw<CatalogDatabaseIdentity[]>`SELECT current_database() AS name,
          (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid,
          (SELECT system_identifier::text FROM pg_control_system()) AS "systemIdentifier"`;
        if (!canonical.sourceDatabase || !current || !sameCatalogDatabase(current, canonical.sourceDatabase)
          || canonical.deploymentId !== metadata.deploymentId || canonical.checksum !== metadata.checksum
          || canonical.restoreVerified !== true || canonical.localVerified !== true || canonical.remoteVerified !== true) {
          throw new Error('Protected catalog restore checkpoint database identity changed.');
        }
        await assertProtectedRoleCheckpointBoundary({ prisma, coordinationDir: RECOVERY_COORDINATION_DIR,
          id: metadata.deploymentId, phase: 'ROLLBACK_STARTED', checksum: metadata.checksum });
      },
    },
    prepareProtectedStage: nativeCatalogRollback ? transferRollbackLease : process.env.SYSTEM_RECOVERY_OPERATION_ID ? async stage => {
      await protectedDatabaseRoles?.assertBoundary();
      const operation = await prisma.deploymentOperation.findUnique({ where: { id: metadata.deploymentId } });
      if (!operation || operation.activeKey !== 'production' || operation.phase !== 'ROLLBACK_STARTED'
        || operation.leaseToken !== process.env.DEPLOYMENT_LEASE_TOKEN) throw new Error('ROLLBACK_LEASE_CHANGED');
      await stage.deploymentOperation.updateMany({ where: { activeKey: 'production' }, data: { activeKey: null } });
      const trusted = { ...operation, checkpointJson: operation.checkpointJson ?? Prisma.DbNull,
        reportJson: operation.reportJson ?? Prisma.DbNull };
      await stage.deploymentOperation.upsert({ where: { id: operation.id }, create: trusted, update: trusted });
    } : undefined,
    onProgress: async (progress) => console.log(JSON.stringify({ event: 'rollback-progress', progress })),
  });
  if ((protectedDatabaseRoles || result.journal.protectedCatalogRestore) && !result.verifyPromotedRoles) {
    throw new Error('ROLLBACK_PROMOTED_ROLES_UNPROVEN');
  }
  await result.verifyPromotedRoles?.();
  await configuration.assertCurrent();
  console.log(JSON.stringify({ ok: true, result, rollbackReleaseSet: metadata.rollbackReleaseSet }));
};

main()
  .catch((error: any) => {
    console.error(JSON.stringify({ ok: false, code: error?.code || 'DEPLOYMENT_ROLLBACK_FAILED', message: error?.message }));
    process.exitCode = 1;
  })
  .finally(() => disconnectDatabase());
