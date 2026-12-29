import { retireSyntheticInquiry, verifySyntheticArchive } from '../services/syntheticInquiryRetirement';
import { syntheticIdentity, assertSeedCheckpoint, seedDigest } from '../services/syntheticMaintenanceIdentity';
import { directMaintenance, directDeploymentReceipt } from '../services/directMaintenanceCatalog';
import fs from 'node:fs';
import { boundIncidentTarget, verifyUnit } from '../../scripts/clamav-checkpoint.mjs';
import path from 'node:path';
import { disconnectDatabase, prisma } from '../lib/prisma';
import {
  bindConfigurationCheckpoint,
  directorySize,
  enforceLocalCheckpointRetention,
  ensureLocalCapacity,
  estimateCheckpointCapacity,
  FilesystemRemoteCheckpointStore,
  readConfiguredFile,
  readSecret,
  type CheckpointObject,
} from '../services/deploymentCheckpointStorage';
import { archiveInquiryForRetirement, createRecoveryPackage, validateRecoveryPackage } from '../services/systemRecoveryEngine';
import { assertProtectedRoleCheckpointBoundary, configuredProtectedDatabaseRoleRecovery } from '../services/protectedDatabaseRoleRecovery';
import { RECOVERY_COORDINATION_DIR, RECOVERY_ROOT } from '../services/recoveryRuntime';
import { readRecoveryHostIdentity } from '../services/deploymentRecoveryHostIdentity';
import {inspectOriginalHostRemoteRetention} from '../services/deploymentRemoteRetention';
import { recoveryApplicationTopology } from '../services/systemRecoveryPolicy';
import { verifyArchivedInquiry } from '../services/inquiryRetirementArchive';
import {checkpointMetadataTransport, readCanonicalCheckpointMetadata} from '../services/deploymentCheckpointMetadataIdentity';
import { captureProtectedCatalogSource } from '../services/protectedBridgeMigrations';
import { maxCatalogCertificateBytes, maxDormantAclBytes, sameCatalogDatabase } from '../services/protectedCatalogPortability';

const required = (name: string) => {
  const value = String(process.env[name] || '').trim();
  if (!value || /UNCONFIGURED|REPLACE/.test(value)) {
    throw Object.assign(new Error(`${name} is required.`), { code: 'DEPLOYMENT_CONFIGURATION_MISSING' });
  }
  return value;
};

const loadLocalArtifacts = async (packageRoot: string): Promise<CheckpointObject[]> => {
  const entries = await fs.promises.readdir(packageRoot, { withFileTypes: true }).catch(() => []);
  const artifacts: CheckpointObject[] = [];
  for (const entry of entries) {
    if (entry.isFile() && entry.name.startsWith('deploy-') && entry.name.endsWith('.sabrec')) {
      const archivePath = path.join(packageRoot, entry.name);
      const sidecarPath = `${archivePath}.json`;
      const stat = await fs.promises.stat(archivePath);
      if (!fs.existsSync(sidecarPath) && Date.now() - stat.mtimeMs > 24 * 60 * 60 * 1000) {
        await fs.promises.rm(archivePath, { force: true });
      }
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith('.sabrec.json')) continue;
    const metadataPath = path.join(packageRoot, entry.name);
    try {
      const metadata = JSON.parse(await fs.promises.readFile(metadataPath, 'utf8')) as CheckpointObject;
      if (metadata.id && metadata.archivePath && metadata.checksum && Number.isFinite(metadata.size) && Number.isFinite(new Date(metadata.createdAt).getTime())) artifacts.push(metadata);
    } catch {
      // An incomplete or corrupt sidecar is never eligible for automatic deletion.
    }
  }
  return artifacts;
};

const main = async () => {
  const deploymentId = required('DEPLOYMENT_ID');
  const releaseId = required('DEPLOYMENT_RELEASE_ID');
  const targetCommit = required('DEPLOYMENT_TARGET_COMMIT');
  const remoteRoot = required('DEPLOYMENT_REMOTE_MOUNT');
  const protectedDatabaseRoles = configuredProtectedDatabaseRoleRecovery();
  const assertRoleCheckpointBoundary = () => assertProtectedRoleCheckpointBoundary({
    prisma, coordinationDir: RECOVERY_COORDINATION_DIR, id: deploymentId, phase: 'SERVICES_DRAINED',
  });
  const configuration = await bindConfigurationCheckpoint({
    deploymentId, releaseId, targetCommit, phase: 'SERVICES_DRAINED',
  });
  if (configuration.checkpoint) {
    if (!protectedDatabaseRoles) throw new Error('DEPLOYMENT_CONFIGURATION_BOUNDARY_REQUIRED');
    await assertRoleCheckpointBoundary();
  }
  const previousTopology = recoveryApplicationTopology(process.env.DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY);
  const targetTopology = recoveryApplicationTopology(process.env.DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY);
  const retiringInquiry = previousTopology === 'legacy-inquiry' && targetTopology === 'erp-only';
  const isolated = syntheticIdentity();
  const syntheticSeed = isolated?.stage === 'current';
  let retainedArchive = previousTopology === 'erp-only' && !syntheticSeed
    ? isolated ? await verifySyntheticArchive() : await verifyArchivedInquiry(RECOVERY_COORDINATION_DIR, remoteRoot) : undefined;
  const inquiryBytes = previousTopology === 'legacy-inquiry'
    ? await directorySize(process.env.INQUIRY_RECOVERY_SOURCE_DIR || path.join(process.cwd(), 'recovery-sources', 'inquiry')) : 0;
  const clamavUnit = path.join(RECOVERY_COORDINATION_DIR, `clamav-checkpoint-${deploymentId}`);
  const reports = process.env.DEPLOYMENT_REPORT_DIR || '/app/deployment-reports';
  const target = process.env.DEPLOYMENT_CLAMAV_OPERATION === 'incident-recovery'
    ? boundIncidentTarget(JSON.parse(await fs.promises.readFile(path.join(reports, 'active-deployment-session.json'), 'utf8')))
    : undefined;
  if (process.env.DEPLOYMENT_CLAMAV_REPAIR === 'true') await verifyUnit({ unit: clamavUnit, id: deploymentId, target });
  const localKey = await readSecret('DEPLOYMENT_LOCAL_ROLLBACK_KEY');
  const remotePublicKey = await readConfiguredFile('DEPLOYMENT_REMOTE_RECOVERY_PUBLIC_KEY');
  const packagesRoot = path.join(RECOVERY_ROOT, 'packages');
  await fs.promises.mkdir(packagesRoot, { recursive: true });

  const protectedFilesBytes = await Promise.all([
    directorySize(path.join(process.cwd(), 'storage', 'contracts')),
    directorySize(path.join(process.cwd(), 'storage', 'hr-hiring')),
    directorySize(path.join(process.cwd(), 'storage', 'accounting-contracts')),
    directorySize(path.join(process.cwd(), 'storage', 'dispatch-documents')),
    directorySize(path.join(process.cwd(), 'storage', 'support-tickets')),
    directorySize(path.join(process.cwd(), 'storage', 'performance-exports')),
    directorySize(path.join(process.cwd(), 'uploads')),
    inquiryBytes,
    directorySize(RECOVERY_COORDINATION_DIR),
  ]).then((sizes) => sizes.reduce((total, size) => total + size, 0));
  const databaseSizeRows = await prisma.$queryRawUnsafe<Array<{ bytes: bigint }>>('SELECT pg_database_size(current_database()) AS bytes');
  const databaseBytes = Number(databaseSizeRows[0]?.bytes || 0);
  const databaseIdentities = await prisma.$queryRawUnsafe<Array<{name:string;oid:string;systemIdentifier:string}>>(
    `SELECT current_database() AS name, (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid,
       (SELECT system_identifier::text FROM pg_control_system()) AS "systemIdentifier"`);
  const sourceDatabase = databaseIdentities[0];
  if (databaseIdentities.length !== 1 || !sourceDatabase || !/^[1-9][0-9]*$/.test(sourceDatabase.oid)
    || !/^[1-9][0-9]*$/.test(sourceDatabase.systemIdentifier)) throw new Error('DEPLOYMENT_CHECKPOINT_DATABASE_IDENTITY_UNPROVEN');
  const capacity = estimateCheckpointCapacity({ databaseBytes,
    protectedFilesBytes: protectedFilesBytes + maxCatalogCertificateBytes + maxDormantAclBytes });
  const auditPath = path.join(RECOVERY_ROOT, 'audit', 'deployment-retention.jsonl');
  await configuration.assertCurrent();
  const localCapacity = await ensureLocalCapacity({
    root: RECOVERY_ROOT,
    requiredBytes: capacity.requiredLocalBytes + (syntheticSeed ? capacity.requiredRemoteBytes + 1024 ** 2 : 0),
    artifacts: await loadLocalArtifacts(packagesRoot),
    activeDeploymentId: deploymentId,
    auditPath,
  });
  const remote = new FilesystemRemoteCheckpointStore(remoteRoot);
  const preUploadRemoteRetention = await inspectOriginalHostRemoteRetention(remoteRoot, deploymentId, packagesRoot, 'BEFORE_CHECKPOINT');
  const preUploadLocalRetention = await enforceLocalCheckpointRetention(packagesRoot, remoteRoot, deploymentId, preUploadRemoteRetention);
  const remoteCapacity = await remote.assertAvailable(capacity.requiredRemoteBytes + (syntheticSeed ? capacity.requiredRemoteBytes + 1024 ** 2 : 0) + (retiringInquiry ? inquiryBytes + 65536 : 0));

  await assertRoleCheckpointBoundary();
  const protectedCatalogSource = process.env.DEPLOYMENT_INITIAL_SCHEMA_BOOTSTRAP === 'true'
    ? undefined : await captureProtectedCatalogSource(prisma, deploymentId);
  if (protectedCatalogSource && !sameCatalogDatabase(protectedCatalogSource.database, sourceDatabase)) {
    throw new Error('Protected catalog and checkpoint database identities differ.');
  }
  if (isolated) {
    if (!protectedDatabaseRoles || sourceDatabase.name !== isolated.database || sourceDatabase.oid !== isolated.oid
      || sourceDatabase.systemIdentifier !== isolated.system || isolated.operation !== deploymentId
      || (syntheticSeed ? !!protectedCatalogSource : !protectedCatalogSource)
      || (isolated.stage === 'accounting' && !protectedCatalogSource?.accountingRowsSha256)) {
      throw new Error('SYNTHETIC_CHECKPOINT_SOURCE_INVALID');
    }
    if (syntheticSeed) {
      await assertSeedCheckpoint(prisma);
      retainedArchive = await retireSyntheticInquiry({ prisma, roles: protectedDatabaseRoles,
        localKey, remotePublicKey, boundary:assertRoleCheckpointBoundary,
        reserve:capacity.requiredRemoteBytes, localReserve:capacity.requiredLocalBytes });
    }
  }
  const directReceipt = directMaintenance(targetCommit) ? await directDeploymentReceipt(protectedCatalogSource) : undefined;
  if (protectedCatalogSource?.smsInstallation && !directReceipt) throw new Error('DIRECT_SMS_INSTALLATION_UNPROVEN');
  if (protectedCatalogSource) await assertRoleCheckpointBoundary();
  await configuration.assertCurrent();
  const result = await createRecoveryPackage({
    operationId: deploymentId,
    packageType: 'COMPLETE',
    inquiryMode: previousTopology,
    recipients: [
      { keyId: 'local-rollback', passphrase: localKey },
      { keyId: 'remote-recovery', publicKeyPem: remotePublicKey },
    ],
    prisma,
    protectedDatabaseRoles,
    protectedCatalogSource, syntheticSeed,
    allowPendingCrmFollowUpMedia: true,
    onProgress: async (progress) => console.log(JSON.stringify({ event: 'checkpoint-progress', progress })),
  });
  const localValidation = await validateRecoveryPackage({ sourcePath: result.destination, expectedChecksum: result.sha256,
    passphrase: localKey, prisma, verifyRestore: true, protectedDatabaseRoles, protectedCatalogSource, syntheticSeed });
  if (protectedDatabaseRoles || protectedCatalogSource) await assertRoleCheckpointBoundary();
  if (!localValidation.compatibility.compatible) throw new Error('DEPLOYMENT_CHECKPOINT_INCOMPATIBLE');

  const objectKey = `${releaseId}/${deploymentId}.sabrec`;
  // The local package has already passed decrypt, manifest, compatibility, and
  // restore validation. uploadVerified performs a full streaming read-back of
  // the remote object and requires it to be byte-identical to that package.
  // Decrypting the identical remote bytes again would add another complete
  // off-server transfer without proving a different safety property.
  const uploaded = await remote.uploadVerified(result.destination, objectKey, result.sha256);
  const inquiryRetirementArchive = retiringInquiry ? await archiveInquiryForRetirement({ deploymentId,
    checksum: result.sha256, archivePath: result.destination, manifest: localValidation.manifest,
    localKey, remotePublicKey, remoteRoot,
  }) : retainedArchive;
  if (protectedDatabaseRoles || protectedCatalogSource) await assertRoleCheckpointBoundary();

  // Missing host metadata never blocks the protected local checkpoint, but it
  // cannot qualify this point as an independent retention replacement.
  let sourceHost: ReturnType<typeof readRecoveryHostIdentity> | undefined;
  try { sourceHost = readRecoveryHostIdentity(); } catch { /* Explicitly unqualified below. */ }
  await configuration.assertCurrent();
  const metadata = {
    ...(configuration.checkpoint && { protectedConfiguration: configuration.checkpoint }),
    captureMethod:'PROTECTED_MAINTENANCE_COMPLETE',
    id: deploymentId,
    deploymentId,
    releaseId,
    targetCommit,
    sourceDatabase,
    ...(isolated && { syntheticBinding: process.env.SABALAN_SYNTHETIC_MAINTENANCE_SHA256,
      ...(syntheticSeed && { syntheticSeedDigest: seedDigest, syntheticPrefixSha256: isolated.prefixPin }) }),
    ...(directReceipt && { directCatalogReceiptSha256: directReceipt }),
    ...(protectedCatalogSource?.smsInstallation && { smsInstallation: protectedCatalogSource.smsInstallation }),
    ...(protectedCatalogSource?.accountingRowsSha256 && {
      accountingRowsSha256: protectedCatalogSource.accountingRowsSha256,
    }),
    createdAt: new Date().toISOString(),
    archivePath: result.destination,
    localPath: result.destination,
    remotePath: uploaded.objectPath,
    remoteFingerprint: uploaded.fingerprint,
    checksum: uploaded.checksum,
    size: uploaded.size,
    remoteVerified: true,
    localVerified: true,
    localRestoreVerified: true,
    // Legacy protected-maintenance field means local restore validation only.
    // Retention requires the independent drill, never this scalar.
    restoreVerified: true,
    independentRestoreVerified: false,
    sourceHostIdentityObservation: sourceHost ? 'OBSERVED' : 'UNAVAILABLE',
    ...(sourceHost ? { sourceMachineUuidSha256: sourceHost.machineUuidSha256,
      sourceKernelBootIdSha256: sourceHost.kernelBootIdSha256 } : {}),
    manifestReadable: Boolean(localValidation.manifest),
    compatibility: { local: localValidation.compatibility, remote: localValidation.compatibility },
    capacity: { estimate: capacity, localAvailableBytes: localCapacity.availableBytes, remoteAvailableBytes: remoteCapacity.availableBytes },
    manifest: result.manifest,
    ...(inquiryRetirementArchive ? { inquiryRetirementArchive } : {}),
    rollbackReleaseSet: {
      backend: required('DEPLOYMENT_PREVIOUS_BACKEND_IMAGE'),
      frontend: required('DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE'),
      ...(previousTopology === 'legacy-inquiry' ? { inquiry: required('DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE') } : {}),
      nginx: required('DEPLOYMENT_PREVIOUS_NGINX_IMAGE'),
      postgres: required('DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE'),
      ...(process.env.DEPLOYMENT_PREVIOUS_CLAMAV_IMAGE ? { clamav: required('DEPLOYMENT_PREVIOUS_CLAMAV_IMAGE') } : {}),
    },
  };

  if (process.env.DEPLOYMENT_CLAMAV_REPAIR === 'true') {
    await verifyUnit({ unit: clamavUnit, id: deploymentId, target, checkpoint: { ...metadata, manifest: localValidation.manifest } });
  }

  const transportMetadata=checkpointMetadataTransport(metadata);
  const localMetadataPath = `${result.destination}.json`;
  const coordinationMetadataPath = path.join(RECOVERY_COORDINATION_DIR, 'deployment-checkpoint.json');
  const remoteMetadataKey = `${objectKey}.json`;
  const remoteMetadataPath = path.join(remoteRoot, remoteMetadataKey);
  await fs.promises.writeFile(localMetadataPath, `${JSON.stringify({ ...transportMetadata, metadataPath: localMetadataPath }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await fs.promises.mkdir(path.dirname(remoteMetadataPath), { recursive: true });
  await fs.promises.writeFile(remoteMetadataPath, `${JSON.stringify({ ...transportMetadata, localPath: undefined, archivePath: undefined }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  const readBackMetadata = await remote.readMetadata(remoteMetadataKey);
  if (readBackMetadata.checksum !== uploaded.checksum || readBackMetadata.deploymentId !== deploymentId) {
    throw Object.assign(new Error('Remote checkpoint manifest read-back did not match the uploaded checkpoint.'), {
      code: 'DEPLOYMENT_REMOTE_MANIFEST_MISMATCH',
    });
  }
  if (protectedCatalogSource?.smsInstallation) {
    if (!directReceipt || await directDeploymentReceipt(protectedCatalogSource) !== directReceipt) {
      throw new Error('DIRECT_SMS_INSTALLATION_UNPROVEN');
    }
  }
  if (configuration.checkpoint || protectedCatalogSource?.smsInstallation) {
    for (const copy of [readBackMetadata, JSON.parse(await fs.promises.readFile(localMetadataPath, 'utf8'))]) {
      if (readCanonicalCheckpointMetadata(copy).sha256 !== transportMetadata.canonicalMetadataSha256) {
        throw new Error('DEPLOYMENT_CONFIGURATION_MANIFEST_MISMATCH');
      }
    }
  }
  await configuration.assertCurrent();
  const remoteRetention = await inspectOriginalHostRemoteRetention(remoteRoot, deploymentId, packagesRoot, 'BEFORE_CHECKPOINT');
  const localRetention = await enforceLocalCheckpointRetention(packagesRoot, remoteRoot, deploymentId, remoteRetention);
  if (configuration.checkpoint) await assertRoleCheckpointBoundary();
  await configuration.assertCurrent();
  await fs.promises.writeFile(coordinationMetadataPath, `${JSON.stringify({ ...transportMetadata, metadataPath: localMetadataPath }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    await prisma.deploymentOperation.update({ where: { id: deploymentId }, data: { checkpointJson: metadata as any } });
  } catch (error: any) {
    if (process.env.DEPLOYMENT_INITIAL_SCHEMA_BOOTSTRAP !== 'true' || error?.code !== 'P2021') throw error;
  }
  await configuration.assertCurrent();
  console.log(JSON.stringify({ ok: true, checkpoint: metadata, preUploadRemoteRetention, preUploadLocalRetention, remoteRetention, localRetention }));
};

main()
  .catch((error: any) => {
    console.error(JSON.stringify({ ok: false, code: error?.code || 'DEPLOYMENT_CHECKPOINT_FAILED', message: error?.message }));
    process.exitCode = 1;
  })
  .finally(() => disconnectDatabase());
