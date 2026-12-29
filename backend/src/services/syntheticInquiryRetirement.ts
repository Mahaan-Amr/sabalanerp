import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import bcrypt from 'bcryptjs';
import type { PrismaClient } from '@prisma/client';
import type { ProtectedDatabaseRoleRecovery } from './protectedDatabaseRoleRecovery';
import { assertSeedCheckpoint, syntheticIdentity } from './syntheticMaintenanceIdentity';
import { captureInquiryBusinessProof, inspectInquiryBaseline, inquiryBaselineCreateSql } from './inquiryMigrationPlan';
import { prepareInquiryRetirementRestore, verifyArchivedInquiry } from './inquiryRetirementArchive';
import { FilesystemRemoteCheckpointStore } from './deploymentCheckpointStorage';
import { RECOVERY_COORDINATION_DIR, RECOVERY_ROOT } from './recoveryRuntime';
import { archiveInquiryForRetirement, createRecoveryPackage, validateRecoveryPackage } from './systemRecoveryEngine';
import { sha256File } from './recoveryCrypto';
import { assertRuntimeControlOwnership } from './runtimeControlOwnership';

const remoteRoot = '/app/deployment-remote';
const directory = (operation: string) => path.join(RECOVERY_ROOT, 'synthetic-inquiry', operation);
const rollback = (operation: string) => 'inquiry-retirement/' + operation + '.rollback.encrypted';
function requireState(ok: unknown): asserts ok {
  if (!ok) throw new Error('SYNTHETIC_INQUIRY_RETIREMENT_UNPROVEN');
}
async function absent(file: string) {
  try { await fs.lstat(file); } catch (e: any) { if (e.code === 'ENOENT') return; throw e; }
  throw new Error('SYNTHETIC_INQUIRY_CUSTODY_CONFLICT');
}

export async function inspectSyntheticInquiry() {
  const identity = syntheticIdentity();
  requireState(identity && RECOVERY_ROOT === '/app/storage/recovery');
  assertRuntimeControlOwnership();
  if (identity.stage === 'current') {
    await absent(directory(identity.operation));
    for (const dir of [path.dirname(directory(identity.operation)),path.join(remoteRoot,'inquiry-retirement')]) {
      const entry = await fs.lstat(dir).catch(error => {
        if (error?.code === 'ENOENT') return undefined;
        throw error;
      });
      if (entry) requireState(entry.isDirectory() && await fs.realpath(dir) === dir);
    }
    await absent(path.join(RECOVERY_COORDINATION_DIR,'inquiry-retirement.json'));
    await absent(path.join(RECOVERY_ROOT,'packages',identity.operation + '.sabrec'));
    for (const name of [rollback(identity.operation), 'inquiry-retirement/' + identity.operation + '.sqlite.encrypted']) {
      const file = path.join(remoteRoot,name);
      for (const suffix of ['', '.json', '.uploading']) await absent(file + suffix);
    }
  } else {
    await verifySyntheticArchive();
  }
}

export async function verifySyntheticArchive() {
  const identity = syntheticIdentity();
  requireState(identity);
  const receipt = await verifyArchivedInquiry(RECOVERY_COORDINATION_DIR,remoteRoot);
  const operation = receipt.deploymentId;
  requireState(/^deploy-\d{8}T\d{6}Z-[a-f0-9]{16}-release$/.test(operation)
    && (identity.stage !== 'current' || operation === identity.operation));
  await prepareInquiryRetirementRestore(RECOVERY_COORDINATION_DIR,remoteRoot,receipt);
  for (const file of [path.join(directory(operation),'rollback.sabrec'),path.join(remoteRoot,rollback(operation))]) {
    const stat = await fs.lstat(file);
    requireState(stat.isFile() && stat.nlink === 1 && await fs.realpath(file) === file
      && await sha256File(file) === receipt.rollbackCheckpointSha256);
  }
  return receipt;
}

// This is an actual pre-adoption SQLite database. Never insert an Inquiry
// migration row or import a live volume. Only the original publisher writes evidence.
export async function retireSyntheticInquiry(input: {
  prisma: PrismaClient; roles: ProtectedDatabaseRoleRecovery; boundary: () => Promise<unknown>;
  localKey: string; remotePublicKey: string; reserve: number; localReserve: number;
}) {
  const identity = syntheticIdentity();
  requireState(identity?.stage === 'current');
  const operation = identity.operation;
  const guard = async () => {
    assertRuntimeControlOwnership();
    requireState(syntheticIdentity()?.operation === operation);
    await input.boundary();
    await assertSeedCheckpoint(input.prisma);
  };
  await guard();
  await inspectSyntheticInquiry();
  const root = directory(operation);
  await fs.mkdir(path.dirname(root),{recursive:true,mode:0o700});
  requireState(await fs.realpath(path.dirname(root)) === path.dirname(root));
  await fs.mkdir(root,{mode:0o700});
  const file = path.join(root,'inquiry.db');
  const handle = await fs.open(file,'wx',0o600);
  await handle.close();
  const hash = await bcrypt.hash(randomBytes(32).toString('hex'),12);
  requireState(/^\$2[aby]\$12\$[./a-zA-Z0-9]{53}$/.test(hash));
  const created = spawnSync('sqlite3',['-batch','-bail',file],{
    input: `PRAGMA foreign_keys=ON;\nBEGIN IMMEDIATE;\n${inquiryBaselineCreateSql}
      INSERT INTO "Admin" ("id","email","passwordHash","updatedAt")
        VALUES ('${operation}','retired@qa.invalid','${hash}',CURRENT_TIMESTAMP);
      INSERT INTO "Product" ("id","rowNumber","name","updatedAt")
        VALUES ('${identity.prefixPin}','439','Synthetic Inquiry',CURRENT_TIMESTAMP);
      COMMIT;\n`, timeout:30000, stdio:['pipe','ignore','pipe'],
  });
  requireState(created.status === 0 && !(await inspectInquiryBaseline(file)).adopted);
  const business = await captureInquiryBusinessProof(file);
  requireState(business.length === 3 && business.every(r => r.rows === (r.table === 'User' ? 0 : 1)));
  await guard();
  const source = await createRecoveryPackage({
    operationId:operation, packageType:'COMPLETE', inquiryMode:'legacy-inquiry', syntheticInquiry:true,
    recipients:[{keyId:'local-rollback',passphrase:input.localKey},{keyId:'remote-recovery',publicKeyPem:input.remotePublicKey}],
    prisma:input.prisma, protectedDatabaseRoles:input.roles, syntheticSeed:true, allowPendingCrmFollowUpMedia:true,
    onProgress:guard,
  });
  requireState(source.destination === path.join(root,'rollback.sabrec'));
  const verified = await validateRecoveryPackage({
    sourcePath:source.destination, expectedChecksum:source.sha256, passphrase:input.localKey,
    prisma:input.prisma, protectedDatabaseRoles:input.roles, verifyRestore:true, syntheticSeed:true,
  });
  requireState(verified.compatibility.compatible && isDeepStrictEqual(verified.inquiryBusinessProof,business));
  await guard();
  const remote = new FilesystemRemoteCheckpointStore(remoteRoot);
  await remote.assertAvailable(input.reserve + source.size + (await fs.stat(file)).size + 65536);
  const uploaded = await remote.uploadVerified(source.destination,rollback(operation),source.sha256);
  requireState(uploaded.checksum === source.sha256);
  await guard();
  const published = await archiveInquiryForRetirement({
    deploymentId:operation, checksum:source.sha256, archivePath:source.destination, manifest:verified.manifest,
    localKey:input.localKey, remotePublicKey:input.remotePublicKey, remoteRoot,
  });
  await guard();
  const receipt = await verifySyntheticArchive();
  requireState(isDeepStrictEqual(receipt,published) && receipt.rollbackCheckpointSha256 === source.sha256);
  const stat = await fs.statfs(RECOVERY_ROOT,{bigint:true});
  requireState(stat.bavail * stat.bsize >= BigInt(input.localReserve));
  await remote.assertAvailable(input.reserve);
  return receipt;
}
