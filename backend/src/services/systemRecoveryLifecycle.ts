import { startBackgroundJob } from './backgroundJobLifecycle';
import { PrismaClient } from '@prisma/client';
import {
  finalizePromotedRecovery,
  finishInterruptedProtectedCatalogCleanup,
  resumeInquiryAfterRecovery,
  readRestoreJournal,
  removeRecoveryPackage,
  rollbackInterruptedRecovery,
  verifyPromotedCatalogRestore,
  withSystemRecoveryDatabaseClient,
} from './systemRecoveryEngine';
import { isRestrictedRecoveryRuntime, RECOVERY_FRESHNESS_MS } from './systemRecoveryPolicy';
import { setRecoveryRuntimeState } from './recoveryRuntime';
import { publishNotificationEvent } from './notificationService';
import { replayPerformanceErasureAfterRestore } from './personnelPerformanceErasureStore';
import { OWNER_BACKUP_REQUESTED } from './systemRecoveryBackupRequest';
import { OWNER_HANDOFF_REQUESTED } from './systemRecoveryOwnerHandoff';

const pendingOwnerBackup = {
  status: 'CREATING', source: 'CREATED', progress: 0, storageName: null,
  auditEvents: { some: { eventType: OWNER_BACKUP_REQUESTED } },
};
const pendingOwnerRequest = { OR: [pendingOwnerBackup, {
  status: 'RESTORING', progress: 0, auditEvents: { some: { eventType: OWNER_HANDOFF_REQUESTED } },
}] };

const replayPerformanceErasureFromSafetyDatabase = async (prisma: PrismaClient, safetyDatabase: string) => {
  // System Recovery deliberately reads its alternate pre-restore database and
  // the engine-owned helper guarantees that temporary client closes in finally.
  return withSystemRecoveryDatabaseClient(safetyDatabase, (safety) => replayPerformanceErasureAfterRestore(prisma, safety));
};

type RecoveryInitializationOptions = {
  onVerifiedErasureReplay?: (evidence: Awaited<ReturnType<typeof replayPerformanceErasureAfterRestore>>) => void;
};

const recoverInterruptedRestore = async (prisma: PrismaClient, options: RecoveryInitializationOptions) => {
  const journal = await readRestoreJournal();
  if (!journal) {
    await resumeInquiryAfterRecovery();
    setRecoveryRuntimeState('NORMAL');
    await prisma.recoveryOperation.updateMany({
      where: { status: { in: ['CREATING', 'VALIDATING', 'RESTORING'] }, NOT: pendingOwnerRequest },
      data: { status: 'FAILED', errorCode: 'PROCESS_INTERRUPTED', errorMessage: 'The recovery worker was interrupted before completion.' },
    });
    return;
  }
  if (isRestrictedRecoveryRuntime()) {
    setRecoveryRuntimeState('MAINTENANCE', journal.operationId, 'The protected owner must finish the pending restore.');
    return false;
  }
  setRecoveryRuntimeState('MAINTENANCE', journal.operationId, 'Completing recovery startup checks.');
  const databases = await prisma.$queryRawUnsafe<Array<{ datname: string }>>(
    `SELECT datname FROM pg_database WHERE datname IN ('${journal.stagedDatabase.replace(/'/g, "''")}', '${journal.safetyDatabase.replace(/'/g, "''")}')`,
  );
  const names = new Set(databases.map((row) => row.datname));
  const promoted = journal.phase === 'DATABASE_PROMOTED' || (names.has(journal.safetyDatabase) && !names.has(journal.stagedDatabase));
  if (promoted) {
    const certificate = await verifyPromotedCatalogRestore(prisma, journal);
    if (certificate && !names.has(journal.safetyDatabase)) {
      await finishInterruptedProtectedCatalogCleanup(prisma, journal, certificate);
    } else {
      const replay = await replayPerformanceErasureFromSafetyDatabase(prisma, journal.safetyDatabase);
      options.onVerifiedErasureReplay?.(replay);
      await finalizePromotedRecovery(prisma, journal);
    }
  }
  else await rollbackInterruptedRecovery(journal);
  await resumeInquiryAfterRecovery();
  setRecoveryRuntimeState('NORMAL');
};

const cleanupExpiredPackages = async (prisma: PrismaClient) => {
  const now = new Date();
  await prisma.recoveryOperation.updateMany({
    where: { ...pendingOwnerRequest, expiresAt: { lte: now } },
    data: { status: 'EXPIRED' },
  });
  const expired = await prisma.recoveryOperation.findMany({
    where: { expiresAt: { lte: now }, storageName: { not: null }, status: { notIn: ['RESTORING'] } },
    select: { id: true, source: true, storageName: true },
  });
  for (const item of expired) {
    await removeRecoveryPackage(item.source, item.storageName);
    await prisma.recoveryOperation.update({
      where: { id: item.id },
      data: { status: 'EXPIRED', storageName: null },
    });
  }
};

const notifyStaleBackup = async (prisma: PrismaClient) => {
  const latest = await prisma.recoveryOperation.findFirst({
    where: { packageType: 'COMPLETE', downloadedAt: { not: null } },
    orderBy: { downloadedAt: 'desc' },
    select: { downloadedAt: true },
  });
  if (latest?.downloadedAt && Date.now() - latest.downloadedAt.getTime() < RECOVERY_FRESHNESS_MS) return;
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const duplicate = await prisma.notification.findFirst({
    where: { type: 'RECOVERY_BACKUP_STALE', createdAt: { gte: since } },
  });
  if (duplicate) return;
  const admins = await prisma.user.findMany({ where: { role: 'ADMIN', isActive: true, erasedAt: null }, select: { id: true } });
  if (!admins.length) return;
  await publishNotificationEvent(prisma, {
    type: 'RECOVERY_BACKUP_STALE',
    deduplicationKey: `recovery-backup-stale:${new Date().toISOString().slice(0, 10)}`,
    recipientIds: admins.map((admin) => admin.id),
    resourceType: 'RecoveryCoverage',
    actionUrl: '/dashboard/admin/system-recovery',
  });
};

export const initializeSystemRecovery = async (prisma: PrismaClient, options: RecoveryInitializationOptions = {}) => {
  try {
    if (await recoverInterruptedRestore(prisma, options) === false) return;
    await cleanupExpiredPackages(prisma);
    await notifyStaleBackup(prisma);
  } catch (error) {
    setRecoveryRuntimeState('MAINTENANCE', undefined, 'Recovery startup verification failed. Server operator intervention is required.');
    console.error('System recovery initialization failed:', error);
  }
};

export const startSystemRecoveryMaintenance = (prisma: PrismaClient) => {
  return startBackgroundJob({ name: 'recovery-retention', intervalMs: 60 * 60 * 1000,
    initialDelayMs: 60 * 60 * 1000,
    run: async () => { await cleanupExpiredPackages(prisma); await notifyStaleBackup(prisma); },
  });
};
