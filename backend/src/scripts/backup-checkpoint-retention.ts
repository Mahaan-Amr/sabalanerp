import assert from 'node:assert/strict';
import fs from 'node:fs';
import {enforceFilesystemRemoteRetention} from '../services/deploymentCheckpointStorage';
import {assertOriginalBackupStorageLock,backupRetentionTarget,canonicalRetentionBytes,parseBackupRetentionRequest,retentionSha256} from '../services/deploymentBackupRetention';
import { PROTECTED_CATALOG_RETENTION_PROTOCOL } from '../services/deploymentCheckpointPolicy';
import { LEGACY_INQUIRY_RECOVERY_FORMAT, RECOVERY_FORMAT_VERSION } from '../services/systemRecoveryPolicy';
async function main(){
 if (process.argv.length === 3 && process.argv[2] === '--compatibility') {
   const target = process.env.SABALAN_BACKUP_TARGET;
   const { root } = backupRetentionTarget(target);
   assertOriginalBackupStorageLock(target);
   assert.equal(await fs.promises.realpath(root), root);
   assert.ok((await fs.promises.lstat(root)).isDirectory());
   process.stdout.write(JSON.stringify({
     format: 'sabalan-backup-retention-capabilities/v1', storageRoot: root,
     retentionProtocol: 'sabalan-original-backup-retention-result/v1',
     checkpointFormats: [LEGACY_INQUIRY_RECOVERY_FORMAT, RECOVERY_FORMAT_VERSION],
     protectedCatalogRetention: PROTECTED_CATALOG_RETENTION_PROTOCOL,
   }) + '\n');
   return;
 }
 assert.equal(process.argv.length,2);const target=process.env.SABALAN_BACKUP_TARGET;const root=backupRetentionTarget(target).root;const lock=assertOriginalBackupStorageLock(target);let total=0;const chunks:Buffer[]=[];
 for await(const chunk of process.stdin){total+=chunk.length;assert.ok(total<=1024*1024);chunks.push(Buffer.from(chunk));}
 const request=parseBackupRetentionRequest(Buffer.concat(chunks));assert.equal(await fs.promises.realpath(root),root);
 assertOriginalBackupStorageLock(target);const result=await enforceFilesystemRemoteRetention(root,request.deploymentId,undefined,{protectedCheckpointIds:request.protectedCheckpointIds});assertOriginalBackupStorageLock(target);
 const response={format:'sabalan-original-backup-retention-result/v1',requestSha256:retentionSha256(canonicalRetentionBytes(request)),requestId:request.requestId,deploymentId:request.deploymentId,storageRoot:root,originalPid:process.pid,originalStorageLock:lock,
  plan:result.plan,audit:result.audit,retainedPoints:result.retainedPoints.map(row=>({id:row.id,checksum:row.checksum,size:row.size,metadataSha256:row.metadataSha256}))};
 const raw=canonicalRetentionBytes(response);assert.ok(raw.length<=4*1024*1024);process.stdout.write(Buffer.concat([raw,Buffer.from('\n')]));
}
main().catch(()=>{process.stderr.write('ORIGINAL_BACKUP_RETENTION_FAILED\n');process.exitCode=1;});
