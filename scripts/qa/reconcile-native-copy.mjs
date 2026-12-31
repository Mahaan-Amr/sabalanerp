// Finalize only the copied snapshot operation. Production's terminal phase
// is evidence of release, never a reason to mark the QA copy as released.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {checkHistoricalRollback,checkApplied} from './native-copy-evidence.mjs';
const require=createRequire('/app/package.json');
const env=process.env;
const h=bytes=>createHash('sha256').update(bytes).digest('hex');
const root='/qa-evidence/',receipt=root+'lease-reconciliation';
function check(v){if(!v)throw Error('QA_LEASE_HOLD');}
function read(p,mode=0o400){
  const s=fs.lstatSync(p);
  check(fs.realpathSync(p)===p && s.isFile() && s.nlink===1 && s.uid===0 && (s.mode&511)===mode);
  return fs.readFileSync(p);
}
function save(path,doc){
  const fd=fs.openSync(path,'wx',0o600);
  try{fs.writeFileSync(fd,JSON.stringify(doc)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  const dir=fs.openSync(root,'r');
  try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
}
let disconnect;
async function main(){
  const [action,planSha]=process.argv.slice(2);
  check(process.getuid()===0 && env.NODE_ENV==='test' && env.BACKEND_RUNTIME_ROLE==='control' &&
    env.BACKEND_CONTROL_LOCK_FD==='9' && fs.readlinkSync('/proc/self/fd/9')==='/app/recovery-coordination/deployment-runtime-control.lock' &&
    fs.readdirSync('/sys/class/net').join()==='lo' && ['prepare','apply'].includes(action));
  const bytes=read('/qa-config/lease.json');
  check(h(bytes)===planSha);
  const plan=JSON.parse(bytes),raw=read(root+'production-terminal-proof.json'),report=read(root+'verified.json',0o600);
  const p=JSON.parse(raw),r=JSON.parse(report);
  const db=plan.database;
  check(h(raw)===plan.proof && h(report)===plan.report && plan.target===env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256 &&
    p.phase==='COMPLETED' && Date.parse(p.observedAt)<=Date.now() && Date.now()-Date.parse(p.observedAt)<86400000 &&
    p.journalHead==='8ef1a72302254467ce1b80379607a9669819500b556e107e62850af5b224bb82' &&
    p.op===r.checkpoint && p.target===r.previous && p.checksum===r.expectedSha256 && p.systemIdentifier!==db.systemIdentifier &&
    p.oid!==db.databaseOid && db.database==='sabalanerp' && db.operator==='sabalanerp' && r.oid===db.databaseOid &&
    r.qaOnly===true && r.productionAdmission===false && r.phase==='verified' && r.plan===plan.restore &&
    h(read('/qa-config/restore.json'))===plan.restore && plan.boot===h(fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()) &&
    !fs.existsSync(receipt+'.before.json') && !fs.existsSync(receipt+'.after.json'));
  const secret=read('/qa-private/control',0o600).toString();
  const marker=read('/qa-private/marker',0o600).toString();
  env.DATABASE_URL='postgresql://sabalanerp:'+secret+'@localhost:5432/sabalanerp?host=%2Frun%2Fsabalan-postgres&schema=public&connection_limit=2&pool_timeout=10';
  env.PRODUCTION_DATABASE_URL='postgresql://cluster-'+p.systemIdentifier+'.invalid/'+p.oid;
  env.DEPLOYMENT_DRILL_DATABASE_MARKER=marker;
  require('./dist/services/deploymentDrillPolicy').assertIsolatedRecoveryDrill(env);
  const cli=require('./dist/services/nativePostgresCli').nativePostgresCliConnection(env.DATABASE_URL,'postgres');
  const observed=execFileSync('psql',[cli.url,'-XAt','-v','ON_ERROR_STOP=1','-c',
    'select marker from public.deployment_drill_environment_marker where singleton'],{env:{...env,...cli.environment},encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe']}).trim();
  check(observed===marker && h(marker)===plan.marker);
  const {prisma,disconnectDatabase}=require('./dist/lib/prisma');
  disconnect=disconnectDatabase;
  const {activateDeploymentMaintenance,deactivateDeploymentMaintenance,readDeploymentMaintenance}=require('./dist/services/deploymentMaintenance');
  const {readRestoreJournal}=require('./dist/services/systemRecoveryEngine');
  const {assertQaSnapshotOperation}=require('./dist/services/qaRestoredLeaseReconcile');
  const dir=env.RECOVERY_COORDINATION_DIR,owner='qa-reconcile-'+p.op;
  check(!await readRestoreJournal() && !fs.existsSync('/qa-reports/active-deployment-session.json'));
  async function snapshot(tx){
    const [identity]=await tx.$queryRawUnsafe(`SELECT current_database() AS name, current_user AS role,oid::text AS oid,
      (pg_control_system()).system_identifier::text AS cluster, inet_server_addr() IS NULL AS local
      FROM pg_database WHERE datname=current_database() AND datdba=current_user::regrole`);
    check(identity.local && identity.cluster===db.systemIdentifier && identity.oid===r.oid && identity.role===db.operator && identity.name===db.database);
    const rollback=await tx.$queryRawUnsafe(`SELECT encode(sha256(convert_to(row_to_json(m)::text,'UTF8')),'hex') AS hash FROM _prisma_migrations m WHERE rolled_back_at IS NOT NULL`);
    checkHistoricalRollback(rollback.map(x=>x.hash));
    check(checkApplied(await tx.$queryRawUnsafe(`SELECT migration_name AS name,checksum,finished_at IS NOT NULL AS finished,rolled_back_at IS NOT NULL AS "rolledBack" FROM _prisma_migrations WHERE rolled_back_at IS NULL ORDER BY migration_name COLLATE "C"`))===r.ledger);
    const active=await tx.deploymentOperation.findMany({where:{activeKey:{not:null}}});
    const blockers=await tx.deploymentOperation.count({where:{phase:{in:['RECOVERY_REQUIRED','COMPLETED_WITH_NOTIFICATION_FAILURE']}}});
    const row=assertQaSnapshotOperation({expected:{id:p.op,releaseId:p.release,targetCommit:p.target,phase:'SERVICES_DRAINED',
      startedAt:p.started+'Z',heartbeatAt:'2026-12-28T18:00:06.750Z',leaseExpiresAt:'2026-12-28T18:20:06.750Z',leaseTokenSha256:p.tokenHash}},active,blockers,new Date());
    check(row.updatedAt.toISOString()==='2026-12-28T18:00:06.935Z' && Date.parse(p.completed+'Z')>row.heartbeatAt.getTime());
    return row;
  }
  if(action==='prepare'){
    check(!await readDeploymentMaintenance(dir));
    await snapshot(prisma);
    await activateDeploymentMaintenance(dir,{deploymentId:owner,releaseId:p.release,message:'QA restored source lease reconciliation',activatedAt:new Date()});
  }else{
    check(env.QA_RECONCILE_503_PROVEN==='true' && (await readDeploymentMaintenance(dir))?.deploymentId===owner);
    const evidence=await prisma.$transaction(async tx=>{
      const [lock]=await tx.$queryRawUnsafe('SELECT pg_try_advisory_xact_lock(741936425) AS acquired');
      check(lock.acquired);
      const row=await snapshot(tx);
      save(receipt+'.before.json',{qaOnly:true,planSha,originalRow:row});
      const {id,releaseId,targetCommit,leaseToken,startedAt,heartbeatAt,leaseExpiresAt,updatedAt}=row;
      const result=await tx.deploymentOperation.updateMany({where:{id,releaseId,targetCommit,leaseToken,startedAt,heartbeatAt,leaseExpiresAt,updatedAt,
        activeKey:'production',phase:'SERVICES_DRAINED',completedAt:null},
        data:{phase:'ABORTED',activeKey:null,completedAt:new Date(),errorCode:'QA_RESTORED_SOURCE_LEASE_RECONCILED',errorMessage:'QA-only terminal proof '+plan.proof}});
      check(result.count===1);
      const after=await tx.deploymentOperation.findUniqueOrThrow({where:{id}});
      check(after.phase==='ABORTED' && after.activeKey===null && after.completedAt &&
        !await tx.deploymentOperation.count({where:{OR:[{activeKey:{not:null}},{phase:{in:['RECOVERY_REQUIRED','COMPLETED_WITH_NOTIFICATION_FAILURE']}}]}}));
      return {before:h(read(receipt+'.before.json',0o600)),after:h(JSON.stringify(after))};
    },{isolationLevel:'Serializable',timeout:30000});
    save(receipt+'.after.json',{...evidence,qaOnly:true,productionAdmission:false,planSha,source:p.phase,outcome:'ABORTED_SOURCE_COPY'});
    check(!await readRestoreJournal());
    await deactivateDeploymentMaintenance(dir,owner);
  }
  fs.writeSync(1,'QA_LEASE_'+action.toUpperCase()+'\n');
}
try{await main();}catch(e){
  fs.writeSync(1,'QA_LEASE_REFUSED '+(String(e.stack).match(/(?:[a-zA-Z-]+\.m?js):\d+:\d+/)?.[0]??'hold')+'\n');
  process.exitCode=1;
}finally{await disconnect?.();}
