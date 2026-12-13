import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recoveryEngineInternals, validateLiveStoredFileReferences } from '../systemRecoveryEngine';
import { encryptPerformanceExportArtifact, performanceExportKeyFromEnvironment } from '../personnelPerformanceDisclosureStore';

const applicationRoot = path.join(path.sep, 'srv', 'sabalanerp');
const recoveryRoot = path.join(applicationRoot, 'storage', 'recovery');

assert.throws(
  () => recoveryEngineInternals.sanitizedDatabaseSql('sabalanerp', 'disabled-password', 'test-key'),
  /dedicated recovery clone/,
  'CRM redaction statements may only be prepared for an isolated sanitized clone',
);

assert.deepEqual(
  recoveryEngineInternals.liveStoredFileReferenceCandidates(
    'recovery_operations',
    'manual-backup.sabrec',
    applicationRoot,
    recoveryRoot,
  ),
  [
    path.join(recoveryRoot, 'packages', 'manual-backup.sabrec'),
    path.join(recoveryRoot, 'uploads', 'manual-backup.sabrec'),
  ],
  'recovery operation files must be resolved in recovery storage, not general uploads',
);

const performanceMapping = recoveryEngineInternals.fileRecoveryMappings.find(
  (mapping) => mapping.safetyName === 'performance-exports',
);
assert.deepEqual(
  performanceMapping,
  {
    payloadPath: 'files/performance-exports',
    livePath: recoveryEngineInternals.performanceExportStorageDirectory,
    safetyName: 'performance-exports',
  },
  'performance exports must move through checkpoint, staged promotion, and rollback as one protected component',
);
assert.equal(
  recoveryEngineInternals.performanceExportBackupPath(
    path.join(path.sep, 'checkpoint'),
    path.join(path.sep, 'app', 'storage', 'performance-exports', 'nested', 'export.enc'),
    path.join(path.sep, 'app', 'storage', 'performance-exports'),
  ),
  path.join(path.sep, 'checkpoint', 'files', 'performance-exports', 'nested', 'export.enc'),
);
assert.throws(
  () => recoveryEngineInternals.performanceExportBackupPath(
    path.join(path.sep, 'checkpoint'),
    path.join(path.sep, 'app', 'storage', 'outside.enc'),
    path.join(path.sep, 'app', 'storage', 'performance-exports'),
  ),
  (error: any) => error?.code === 'UNSAFE_RECOVERY_PATH',
  'performance export references outside the protected root must fail closed',
);

assert.deepEqual(
  recoveryEngineInternals.liveStoredFileReferenceCandidates(
    'support_ticket_attachments',
    'evidence.pdf',
    applicationRoot,
    recoveryRoot,
  ),
  [path.join(applicationRoot, 'storage', 'support-tickets', 'evidence.pdf')],
);

assert.deepEqual(
  recoveryEngineInternals.liveStoredFileReferenceCandidates(
    'crm_follow_up_attachments',
    'staged-crm-attachment',
    applicationRoot,
    recoveryRoot,
  ),
  [path.join(applicationRoot, 'storage', 'support-tickets', 'staged-crm-attachment')],
);

const referencedStagedAttachments = new Set(['staged-referenced-evidence.jpg']);
const crmMediaStorageName = 'staged-crm-8a61703a-ab93-444a-b95d-71d77cf8e5fb';
assert.deepEqual(
  recoveryEngineInternals.liveStoredFileReferenceCandidates(
    'crm_follow_up_attachments',
    crmMediaStorageName,
    applicationRoot,
    recoveryRoot,
  ),
  [path.join(applicationRoot, 'storage', 'support-tickets', crmMediaStorageName)],
);
assert.equal(
  recoveryEngineInternals.shouldExcludeSupportTicketCheckpointFile(crmMediaStorageName, new Set([crmMediaStorageName])),
  false,
  'referenced CRM evidence stays in a complete checkpoint, even after access is withdrawn',
);
assert.equal(
  recoveryEngineInternals.shouldExcludeSupportTicketCheckpointFile(crmMediaStorageName, new Set()),
  true,
  'an unsubmitted CRM upload is not a checkpoint dependency',
);
assert.equal(
  recoveryEngineInternals.shouldExcludeSupportTicketCheckpointFile(
    'staged-referenced-evidence.jpg',
    referencedStagedAttachments,
  ),
  false,
  'a staged attachment referenced by the database must be included in the checkpoint',
);
assert.equal(
  recoveryEngineInternals.shouldExcludeSupportTicketCheckpointFile(
    'staged-abandoned-upload.jpg',
    referencedStagedAttachments,
  ),
  true,
  'an abandoned staged upload must remain excluded from the checkpoint',
);
assert.equal(
  recoveryEngineInternals.shouldExcludeSupportTicketCheckpointFile(
    'permanent-evidence.jpg',
    referencedStagedAttachments,
  ),
  false,
  'permanent support attachments must remain included in the checkpoint',
);

const main = async () => {
  let discoverySql = '';
  const fakeClient = {
    $queryRawUnsafe: async (sql: string) => {
      discoverySql = sql;
      return [];
    },
    performanceExportReceipt: { findMany: async () => [] },
    dispatchDocumentArtifact: { findMany: async () => [] },
  } as any;

  await validateLiveStoredFileReferences(fakeClient);
  assert.match(
    discoverySql,
    /table_name\s*<>\s*'recovery_operations'/,
    'expired recovery packages must not be treated as live business-file references',
  );

  const dispatchRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dispatch-live-reference-'));
  const dispatchKey = 'dispatch-documents/issued.pdf';
  const dispatchFile = path.join(dispatchRoot, dispatchKey);
  const dispatchBytes = Buffer.from('restored dispatch artifact');
  const dispatchClient = {
    $queryRawUnsafe: async () => [],
    performanceExportReceipt: { findMany: async () => [] },
    dispatchDocumentArtifact: { findMany: async () => [{ id: 'issued', storageKey: dispatchKey,
      byteLength: BigInt(dispatchBytes.length), sha256: createHash('sha256').update(dispatchBytes).digest('hex') }] },
  } as any;
  try {
    await fs.promises.mkdir(path.dirname(dispatchFile), { recursive: true });
    await fs.promises.writeFile(dispatchFile, dispatchBytes);
    await validateLiveStoredFileReferences(dispatchClient, dispatchRoot);
    await fs.promises.rm(dispatchFile);
    await assert.rejects(() => validateLiveStoredFileReferences(dispatchClient, dispatchRoot),
      (error: any) => error?.code === 'DEPLOYMENT_DISPATCH_ARTIFACT_MISSING');
  } finally {
    await fs.promises.rm(dispatchRoot, { recursive: true, force: true });
  }

  const payloadRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'performance-recovery-reference-'));
  const artifactPath = path.join(recoveryEngineInternals.performanceExportStorageDirectory, 'ready-export.enc');
  const packagedArtifact = recoveryEngineInternals.performanceExportBackupPath(payloadRoot, artifactPath);
  await fs.promises.mkdir(path.dirname(packagedArtifact), { recursive: true });
  const plaintext = Buffer.from('encrypted-export-plaintext');
  const exportKey = performanceExportKeyFromEnvironment();
  await fs.promises.writeFile(packagedArtifact, encryptPerformanceExportArtifact(plaintext, exportKey.key));
  const packageClient = {
    $queryRawUnsafe: async () => [],
    performanceExportReceipt: { findMany: async () => [{ id: 'ready-export', artifactPath, artifactHash: createHash('sha256').update(plaintext).digest('hex'), artifactSize: plaintext.length, artifactKeyId: exportKey.keyId }] },
    dispatchDocumentArtifact: { findMany: async () => [] },
  } as any;
  try {
    await recoveryEngineInternals.validateStoredFileReferences(packageClient, payloadRoot);
    await fs.promises.writeFile(packagedArtifact, Buffer.from('corrupt-export-bytes'));
    await assert.rejects(
      () => recoveryEngineInternals.validateStoredFileReferences(packageClient, payloadRoot),
      (error: any) => error?.code === 'RECOVERY_PERFORMANCE_EXPORT_MISSING',
      'restore validation must reject corrupt or mismatched performance-export bytes',
    );
    await fs.promises.writeFile(packagedArtifact, encryptPerformanceExportArtifact(plaintext, exportKey.key));
    await fs.promises.rm(packagedArtifact);
    await assert.rejects(
      () => recoveryEngineInternals.validateStoredFileReferences(packageClient, payloadRoot),
      (error: any) => error?.code === 'RECOVERY_PERFORMANCE_EXPORT_MISSING',
      'restore validation must reject a package whose database points at a missing performance export',
    );
  } finally {
    await fs.promises.rm(payloadRoot, { recursive: true, force: true });
  }

  console.log('system recovery file reference tests passed');
};

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
