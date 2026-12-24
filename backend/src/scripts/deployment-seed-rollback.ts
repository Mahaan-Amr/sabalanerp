/** Single reviewed UI seed rollback. Never a migration or a serving entry point. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {Prisma, type PrismaClient} from '@prisma/client';
import {recoverUnit,restoreUnit} from '../../scripts/clamav-checkpoint.mjs';
import {decryptRecoveryArchive} from '../services/recoveryCrypto';
import {assertRuntimeControlOwnership} from '../services/runtimeControlOwnership';
import {assertSeedCheckpoint,syntheticIdentity,seedDigest} from '../services/syntheticMaintenanceIdentity';
import {verifySyntheticArchive} from '../services/syntheticInquiryRetirement';
import {inspectFailedSyntheticPrefix} from '../services/protectedBridgeMigrations';
import {assertProtectedRoleCheckpointBoundary,configuredProtectedDatabaseRoleRecovery} from '../services/protectedDatabaseRoleRecovery';
import {appendDeploymentHostJournal,validateDeploymentHostJournal} from '../services/deploymentHostJournal';
import {deploymentFailureAction} from '../services/deploymentControl';
import {readCanonicalCheckpointMetadata} from '../services/deploymentCheckpointMetadataIdentity';
import {readSecret} from '../services/deploymentCheckpointStorage';
import {sha256File} from '../services/recoveryCrypto';
import {stageAndPromoteRecovery,validateRecoveryPackage,withSystemRecoveryDatabaseClient} from '../services/systemRecoveryEngine';
import {recoveryPackageInquiryScope,configuredInquiryRecoveryMode} from '../services/systemRecoveryPolicy';

const op='deploy-20261224T132441Z-2d38b52d72d6e166-release';
const release=op.slice(7);
const reports='/app/deployment-reports',coord='/app/recovery-coordination';
const journal=reports+'/active-deployment.jsonl',sessionPath=reports+'/active-deployment-session.json';
const checkpoint=coord+'/deployment-checkpoint.json';
const checksum='30c1cf4fb90e701f13b559213134d59f08d1f1f7a951d319860e41c680780226';
const metadataPin='12797d575ecc67f7cb309cb8f5baa881a928beafdd30d27bfed349b0b9bde882';
const sessionPin='667894dd6c891a02f63d0d3758e5d5536211f281cec93dc2e8787b5a6595e790';
const markerPin='86333a25c41970f6995bf3d62aa9897006cfd8ab0034515b0d65d8265289620b';
const hash=(raw:string|Buffer)=>createHash('sha256').update(raw).digest('hex');
let diagnostic='ROLLBACK_IDENTITY';
function read(file:string,pin:string) {
  const stat=fs.lstatSync(file);
  assert.ok(stat.isFile() && stat.uid===0 && stat.nlink===1 && !(stat.mode&0o077) && fs.realpathSync(file)===file);
  const bytes=fs.readFileSync(file);
  assert.equal(hash(bytes),pin);
  return JSON.parse(bytes.toString());
}

function saveSession(expected:string,data:object) {
  const tmp=sessionPath+'.seed-rollback';
  const fd=fs.openSync(tmp,'wx',0o600);
  try {fs.writeFileSync(fd,JSON.stringify(data)+'\n');fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
  read(sessionPath,expected);
  fs.renameSync(tmp,sessionPath);
  const dir=fs.openSync(reports,'r');
  try {fs.fsyncSync(dir);} finally {fs.closeSync(dir);}
  return hash(fs.readFileSync(sessionPath));
}

async function main() {
  assertRuntimeControlOwnership();
  const identity=syntheticIdentity();
  assert.ok(identity && identity.stage==='current' && identity.operation===op);
  const authPin=process.env.SYNTHETIC_ROLLBACK_AUTHORIZATION!;
  const authority='/run/seed-rollback-authority.json';
  const auth=read(authority,authPin);
  assert.equal(auth.format,'sabalan-ui-seed-rollback-grant/v1');
  assert.equal(auth.operation,op);
  assert.equal(auth.image,process.env.DEPLOYMENT_CONTROL_IMAGE);
  assert.equal(auth.source,process.env.APP_COMMIT);
  assert.equal(auth.binding,process.env.SABALAN_SYNTHETIC_MAINTENANCE_SHA256);
  assert.equal(auth.checkpoint,checksum);
  assert.equal(auth.releaseAdmission,false);
  assert.ok(['live','expired'].includes(auth.lease) && Number.isSafeInteger(auth.pid));
  assert.match(auth.birth,/^\d+\.\d{6}$/);
  assert.match(auth.authorization,/^[a-f0-9]{64}$/);
  const local=()=>{
    assertRuntimeControlOwnership();
    assert.deepEqual(syntheticIdentity(),identity);
    assert.deepEqual(read(authority,authPin),auth);
    assert.ok(Date.now()+30000<auth.deadline);
    const marker=read(coord+'/deployment-maintenance.json',markerPin);
    assert.equal(marker.deploymentId,op);
    assert.equal(marker.releaseId,release);
    read(checkpoint,metadataPin);
  };
  local();
  const original=read(sessionPath,sessionPin);
  assert.ok(original.deploymentId===op && original.releaseId===release && !original.bootstrap
    && original.phase==='MUTATION_STARTED' && original.controlImage===identity.image
    && original.targetCommit===identity.target && hash(original.leaseToken)===auth.oldTokenHash);
  assert.equal(deploymentFailureAction(original.phase,false),'AUTOMATIC_ROLLBACK_ONCE');
  const {metadata:cp}=readCanonicalCheckpointMetadata(read(checkpoint,metadataPin));
  assert.ok(cp.id===op && cp.deploymentId===op && cp.releaseId===release && cp.targetCommit===identity.target
    && cp.syntheticBinding===auth.binding && cp.syntheticSeedDigest===seedDigest && cp.syntheticPrefixSha256===identity.prefixPin
    && cp.localVerified && cp.remoteVerified && cp.localRestoreVerified && cp.restoreVerified && cp.manifestReadable
    && cp.independentRestoreVerified===false && cp.checksum===checksum && cp.sourceDatabase.oid===identity.oid
    && cp.sourceDatabase.systemIdentifier===identity.system && cp.sourceDatabase.name===identity.database
    && cp.rollbackReleaseSet.backend===identity.previous && !cp.rollbackReleaseSet.inquiry
    && cp.localPath==='/app/storage/recovery/packages/'+op+'.sabrec'
    && cp.remotePath==='/app/deployment-remote/'+release+'/'+op+'.sabrec');
  assert.deepEqual(cp.rollbackReleaseSet,original.rollbackReleaseSet);
  const entries=await validateDeploymentHostJournal(journal);
  assert.equal(entries.length,13);
  assert.ok(entries.every(e=>e.deploymentId===op && !e.phase.includes('ROLLBACK')));
  assert.equal(entries.at(-1)?.hash,'62c6cdc6f5c5d3616fe511d008bd684ac155dc9427050d5a8b2730efe43d1517');
  assert.equal(entries.at(-1)?.phase,'MUTATION_STARTED');
  const advisory=async (db:Prisma.TransactionClient)=>{
    local();
    const [row]=await db.$queryRaw<{ok:boolean}[]>`SELECT current_user=session_user AND current_user='sabalan_qa_control'
      AND inet_server_addr() IS NULL AND NOT pg_is_in_recovery() AND NOT EXISTS(SELECT FROM pg_prepared_xacts)
      AND (pg_control_system()).system_identifier::text=${identity.system}
      AND EXISTS(SELECT FROM pg_stat_activity a JOIN pg_locks l USING(pid)
        WHERE a.pid=${auth.pid}::int AND extract(epoch FROM a.backend_start)=${auth.birth}::numeric
          AND a.application_name=${'sabalan-lock-'+op} AND a.datname='postgres' AND a.client_addr IS NULL
          AND a.usename=current_user AND l.database=a.datid AND l.locktype='advisory' AND l.granted
          AND l.mode='ExclusiveLock' AND l.classid=0 AND l.objid=741936425 AND l.objsubid=1) AS ok`;
    assert.equal(row.ok,true);
  };
  const {operation,session,activePin,token,event,localKey,roles}=await withSystemRecoveryDatabaseClient(identity.database,async prisma=>{
    await advisory(prisma);
    diagnostic='ROLLBACK_HISTORY';
    await inspectFailedSyntheticPrefix(prisma,{deploymentId:op,releaseId:release,leaseToken:original.leaseToken});
    diagnostic='ROLLBACK_CHECKPOINT';
    for(const file of [cp.localPath,cp.remotePath]) assert.equal(await sha256File(file),checksum);
    const roles=configuredProtectedDatabaseRoleRecovery();
    assert.ok(roles && roles.source===identity.database);
    const localKey=await readSecret('DEPLOYMENT_LOCAL_ROLLBACK_KEY');
    const event=(phase:string,name:string)=>appendDeploymentHostJournal(journal,
      {deploymentId:op,phase,event:name,details:{authorization:auth.authorization,grant:authPin}});
    diagnostic='ROLLBACK_COMPARE_AND_SWAP';
    const token=randomBytes(32).toString('hex');
    const expires=new Date(auth.deadline);
    await event('MUTATION_STARTED','synthetic-rollback-intent');
    const operation=await prisma.$transaction(async tx=>{
      await advisory(tx);
      const [lock]=await tx.$queryRaw<{held:boolean}[]>`SELECT pg_try_advisory_xact_lock(741936426::bigint) AS held`;
      assert.equal(lock.held,true);
      const [state]=await tx.$queryRaw<{expired:boolean}[]>`SELECT "leaseExpiresAt"<=clock_timestamp() AT TIME ZONE 'UTC' AS expired
        FROM deployment_operations WHERE id=${op} AND "activeKey"='production' AND phase='MUTATION_STARTED'
        AND "completedAt" IS NULL AND "leaseToken"=${original.leaseToken} AND "releaseId"=${release}
        AND "targetCommit"=${identity.target} AND current_database()=${identity.database}
        AND (SELECT oid::text FROM pg_database WHERE datname=current_database())=${identity.oid}
        AND "leaseExpiresAt"=timestamp '2026-12-24 13:47:25.349' FOR UPDATE`;
      assert.equal(state.expired,auth.lease==='expired');
      const before=await tx.deploymentOperation.findUniqueOrThrow({where:{id:op}});
      assert.deepEqual(before.checkpointJson,cp);
      assert.equal(await tx.deploymentOperation.count(),1);
      // Rotate only this exact interrupted owner, exclusively into rollback.
      return tx.deploymentOperation.update({where:{id:op},data:{phase:'ROLLBACK_STARTED',leaseToken:token,
        heartbeatAt:new Date(),leaseExpiresAt:expires}});
    },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
    const session={...original,phase:'ROLLBACK_STARTED',leaseToken:token};
    const activePin=saveSession(sessionPin,session);
    process.env.DEPLOYMENT_LEASE_TOKEN=token;
    await event('ROLLBACK_STARTED','synthetic-rollback-acquired');
    return {operation,session,activePin,token,event,localKey,roles};
  });
  const boundary=async(db?:PrismaClient):Promise<void>=>{
    if(!db) return withSystemRecoveryDatabaseClient(identity.database,boundary);
    await advisory(db);
    read(sessionPath,activePin);
    await assertProtectedRoleCheckpointBoundary({prisma:db,coordinationDir:coord,id:op,phase:'ROLLBACK_STARTED',checksum});
  };
  const protectedDatabaseRoles={...roles,assertBoundary:()=>boundary()};
  await boundary();
  diagnostic='ROLLBACK_VALIDATE';
  assert.deepEqual(await verifySyntheticArchive(),cp.inquiryRetirementArchive);
  await boundary();
  const verified=await withSystemRecoveryDatabaseClient(identity.database,prisma=>validateRecoveryPackage({sourcePath:cp.localPath,expectedChecksum:checksum,
    passphrase:localKey,prisma,protectedDatabaseRoles,syntheticSeed:true,verifyRestore:true}));
  assert.ok(verified.compatibility.compatible);
  assert.deepEqual(verified.manifest,cp.manifest);
  assert.equal(recoveryPackageInquiryScope(verified.manifest),'erp-only');
  assert.equal(configuredInquiryRecoveryMode(),'erp-only');
  assert.deepEqual(verified.manifest.inquiryRetirementArchive,cp.inquiryRetirementArchive);
  await boundary();

  if(verified.manifest.components.some(item=>item.path.startsWith('recovery-coordination/clamav-checkpoint-'+op+'/'))){
    diagnostic='ROLLBACK_CLAMAV';
    const unit=path.join(coord,'clamav-checkpoint-'+op);
    await recoverUnit({unit,id:op,checkpoint:cp,readArchive:(destination:string)=>decryptRecoveryArchive(cp.localPath,destination,localKey)});
    await boundary();
    await restoreUnit({bank:'/app/recovery-sources/clamav',unit,id:op,checkpoint:cp,beforeMutation:()=>boundary()});
  }
  diagnostic='ROLLBACK_STAGE';
  let restoredOid='';
  const operationId='rollback-'+op;
  const result=await stageAndPromoteRecovery({
    operationId,sourcePath:cp.localPath,passphrase:localKey,packageType:'COMPLETE',checksum,
    actorId:'deployment-service',actorDisplay:'Automated deployment service',authorizationMode:'BREAK_GLASS',
    breakGlassReason:'Reviewed isolated seed rollback '+auth.authorization,applyMigrations:false,preservePackage:true,
    protectedDatabaseRoles,
    prepareProtectedStage:async stage=>{
      await boundary();
      await assertSeedCheckpoint(stage);
      const [row]=await stage.$queryRaw<{name:string;oid:string}[]>`SELECT datname AS name,oid::text AS oid
        FROM pg_database WHERE datname=current_database() AND datconnlimit=0 AND datdba=current_user::regrole
        AND (pg_control_system()).system_identifier::text=${identity.system}`;
      assert.match(row.name,/^sabalan_restore_[a-f0-9]{12}$/);
      assert.notEqual(row.oid,identity.oid);
      restoredOid=row.oid;
      assert.equal(await stage.deploymentOperation.count(),1);
      const copied=await stage.deploymentOperation.updateMany({where:{id:op,activeKey:'production',phase:'SERVICES_DRAINED',
        completedAt:null,owner:operation.owner,releaseId:release,targetCommit:identity.target,leaseToken:original.leaseToken,
        startedAt:operation.startedAt},data:{phase:'ROLLBACK_STARTED',leaseToken:token,heartbeatAt:operation.heartbeatAt,
        leaseExpiresAt:operation.leaseExpiresAt,checkpointJson:operation.checkpointJson as Prisma.InputJsonObject,
        reportJson:operation.reportJson===null?Prisma.DbNull:operation.reportJson}});
      assert.equal(copied.count,1);
      await boundary(stage);
      await boundary();
    },
    seedExchange:async(client,stage,safety,promoted)=>{
      diagnostic='ROLLBACK_EXCHANGE';
      local();
      read(sessionPath,activePin);
      const pending=JSON.parse(fs.readFileSync(coord+'/pending-restore.json','utf8'));
      assert.ok(pending.phase==='FILES_PROMOTED' && pending.operationId===operationId && pending.checksum===checksum
        && pending.currentDatabase===identity.database && pending.stagedDatabase===stage && pending.safetyDatabase===safety);
      await client.query('SELECT pg_stat_clear_snapshot()');
      const check=await client.query(`SELECT current_database()='postgres' AND current_user='sabalan_qa_control'
        AND (pg_control_system()).system_identifier::text=$1 AND clock_timestamp()<to_timestamp($2::double precision/1000)-interval '30 seconds'
        AND NOT EXISTS(SELECT FROM pg_prepared_xacts)
        AND EXISTS(SELECT FROM pg_stat_activity a JOIN pg_locks l USING(pid) WHERE a.pid=$3
          AND extract(epoch FROM a.backend_start)=$4::numeric AND a.application_name=$5 AND a.usename=current_user
          AND a.datname='postgres' AND a.client_addr IS NULL AND l.database=a.datid AND l.locktype='advisory'
          AND l.granted AND l.mode='ExclusiveLock' AND l.classid=0 AND l.objid=741936425 AND l.objsubid=1)
        AND EXISTS(SELECT FROM pg_database WHERE oid=$6 AND datname=$7 AND datconnlimit=$8 AND datdba=current_user::regrole)
        AND EXISTS(SELECT FROM pg_database WHERE oid=$9 AND datname=$10 AND datconnlimit=$11 AND datdba=current_user::regrole)
        AND NOT EXISTS(SELECT FROM pg_stat_activity WHERE datid IN ($6,$9)) AS ok`,
        [identity.system,auth.deadline,auth.pid,auth.birth,'sabalan-lock-'+op,identity.oid,promoted?safety:identity.database,
          promoted?0:-1,restoredOid,promoted?identity.database:stage,promoted?-1:0]);
      assert.equal(check.rows[0].ok,true);
    },
    onProgress:async pct=>{await event('ROLLBACK_STARTED','staging-'+pct);}
  });
  diagnostic='ROLLBACK_READBACK';
  assert.ok(result.promoted && result.verifyPromotedRoles && result.journal.phase==='DATABASE_PROMOTED');
  await result.verifyPromotedRoles();
  await withSystemRecoveryDatabaseClient(identity.database,async restored=>{
    await boundary(restored);
    await assertSeedCheckpoint(restored);
    const [pair]=await restored.$queryRaw<{ok:boolean}[]>`SELECT
      EXISTS(SELECT FROM pg_database WHERE datname=current_database() AND oid::text=${restoredOid} AND datconnlimit=-1)
      AND EXISTS(SELECT FROM pg_database WHERE datname=${result.journal.safetyDatabase} AND oid::text=${identity.oid} AND datconnlimit=0) AS ok`;
    assert.equal(pair.ok,true);
    assert.equal(await restored.deploymentOperation.count(),1);
    const closed=await restored.deploymentOperation.updateMany({where:{id:op,phase:'ROLLBACK_STARTED',leaseToken:token,
      activeKey:'production',completedAt:null,leaseExpiresAt:{gt:new Date(Date.now()+30000)}},
      data:{phase:'ROLLED_BACK',activeKey:null,completedAt:new Date()}});
    assert.equal(closed.count,1);
  });
  saveSession(activePin,{...session,phase:'ROLLED_BACK'});
  await event('ROLLED_BACK','isolated-rollback-held');
  process.stdout.write(JSON.stringify({phase:'ROLLED_BACK',restoredOid,safetyDatabase:result.journal.safetyDatabase,
    releaseAdmission:false,maintenance:true})+'\n');
}
main().catch(()=>{process.stderr.write(diagnostic+'\n');process.exitCode=1;});
