// QA-only, inside the reviewed retained control image. No production authority.
import fs from 'node:fs';
import {createHash, randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {isDeepStrictEqual as equal} from 'node:util';
import {checkHistoricalRollback,checkApplied,checkLedger,checkDatabaseBoundary,checkNativeInputs} from './native-copy-evidence.mjs';

const modules=createRequire('/app/package.json');
const service=name=>modules('./dist/services/'+name);
const hash=b=>createHash('sha256').update(b).digest('hex');
const read=fs.readFileSync;
const env=process.env;
let phase='isolation', disconnect;
function proof(ok){if(!ok) throw Error('QA_COPY_HOLD');}
function file(p,mode=0o400){
  const s=fs.lstatSync(p);
  proof(s.isFile() && s.uid===0 && s.nlink===1 && (s.mode&511)===mode && fs.realpathSync(p)===p);
  return s;
}
function secret(name,mode){
  const path='/qa-private/'+name;
  proof(file(path,mode).size<65536);
  return read(path,'utf8');
}
const report='/qa-evidence/verified.json', sourceDir='/qa-checkpoint';
async function run(){
  const action=process.argv[2];
  const finalizing=action==='finalize';
  proof(['check','restore','finalize'].includes(action) && process.getuid()===0 && process.cwd()==='/app' &&
    env.NODE_ENV==='test' && env.BACKEND_RUNTIME_ROLE==='control' && env.BACKEND_CONTROL_LOCK_FD==='9' &&
    fs.readlinkSync('/proc/self/fd/9')==='/app/recovery-coordination/deployment-runtime-control.lock' &&
    fs.readdirSync('/sys/class/net').join()==='lo' && env.DEPLOYMENT_REMOTE_MOUNT===sourceDir &&
    env.INQUIRY_RECOVERY_MODE==='erp-only' && !fs.existsSync(report));
  const planFile='/qa-config/plan.json';
  file(planFile);
  proof(hash(read(planFile))===env.QA_COPY_SHA256);
  const plan=JSON.parse(read(planFile));
  proof(plan.qaOnly===true && plan.productionAdmission===false && plan.action===action &&
    plan.qaTargetPlanSha256===env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256 &&
    plan.format==='sabalan-qa-native-copy/v1' && plan.target.name==='sabalanerp');
  const src=sourceDir+'/deploy-20261228T175252Z-f7d5949766506ebe-release.sabrec';
  const archive=sourceDir+'/inquiry-retirement/deploy-20261216T072957Z-831d96d66885f8e7-release.sqlite.encrypted';
  for(const p of [src,src+'.json',archive,archive+'.json']) file(p);
  const spec=checkNativeInputs(read(src+'.json'),read(archive+'.json'));
  proof(equal(plan.inputs,spec) && file(src).size===spec.expectedBytes && hash(read(archive))===spec.archiveSha256);
  const source=JSON.parse(read(src+'.json')), runSide='/qa-evidence/run.json';
  const checkSide=()=>{
    file(runSide,0o600);
    proof(hash(read(runSide))===plan.runSha256 && equal(JSON.parse(read(runSide)),{...source,remotePath:src}));
  };
  checkSide();
  const boot=read('/proc/sys/kernel/random/boot_id','utf8').trim();
  proof(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(boot) && hash(boot)!==source.sourceKernelBootIdSha256);
  const password=secret('control',0o600),marker=secret('marker',0o600);
  proof(/^[0-9a-f]{96}$/.test(password) && hash(marker)===plan.target.markerSha256);
  env.DATABASE_URL='postgresql://sabalanerp:'+password+'@localhost:5432/sabalanerp?host=%2Frun%2Fsabalan-postgres&schema=public&connection_limit=2&pool_timeout=10';
  env.DEPLOYMENT_DRILL_DATABASE_MARKER=marker;
  env.PRODUCTION_DATABASE_URL='postgresql://cluster-'+source.sourceDatabase.systemIdentifier+'.invalid/'+source.sourceDatabase.oid;
  env.INQUIRY_RECOVERY_COORDINATED='false';
  env.INQUIRY_RECOVERY_SOURCE_DIR='/app/recovery-sources/inquiry';
  env.DEPLOYMENT_REPORT_DIR='/qa-evidence/reports';
  env.DEPLOYMENT_REMOTE_RECOVERY_PRIVATE_KEY_FILE='/qa-private/recovery.pem';
  service('deploymentDrillPolicy').assertIsolatedRecoveryDrill(env);
  const query=(sql,db)=>{
    const cli=service('nativePostgresCli').nativePostgresCliConnection(env.DATABASE_URL,db);
    return execFileSync('psql',[cli.url,'-XAt','-v','ON_ERROR_STOP=1','-c',sql],{
      env:{...env,...cli.environment},stdio:['ignore','pipe','pipe'],timeout:30000,encoding:'utf8'}).trim();
  };
  let origin=plan.target;
  if(finalizing){
    const old='/qa-config/original.json';
    file(old);
    proof(hash(read(old))==='422e97ac5e8c197b989f3d8306446e15ce5fea4dfc7d6acd57768df6331f52b0');
    const previous=JSON.parse(read(old));
    origin=previous.target;
    proof(equal(plan.target,{...origin,oid:'119501'}) && previous.qaTargetPlanSha256===plan.qaTargetPlanSha256 &&
      previous.runSha256===plan.runSha256 && previous.action==='restore' && origin.oid==='67358' &&
      read('/qa-evidence/bootstrap.started','utf8')===plan.runSha256);
  }
  function boundary(promoted=finalizing){
    checkSide();
    const current=JSON.parse(query(`SELECT json_build_object('name',d.datname,'oid',d.oid::text,'owner',r.rolname,
      'systemIdentifier',(SELECT system_identifier::text FROM pg_control_system()),'local',inet_server_addr() IS NULL,
      'admitted',r.rolname=session_user AND r.rolname=current_user AND r.rolsuper AND r.rolcanlogin,
      'version',split_part(current_setting('server_version'),' ',1),'locale',d.datcollate)
      FROM pg_database d JOIN pg_roles r ON r.oid=d.datdba WHERE d.datname=current_database()`));
    current.markerSha256=hash(query('SELECT marker FROM public.deployment_drill_environment_marker WHERE singleton=true','postgres'));
    checkDatabaseBoundary(origin,source.sourceDatabase,current,promoted);
    if(finalizing)proof(current.oid===plan.target.oid);
    return current.oid;
  }
  phase='target';
  boundary();
  if(!finalizing)proof(query("SELECT count(*) FROM information_schema.tables WHERE table_schema='public'")==='0');
  const root='/app/prisma/migrations';
  const names=fs.readdirSync(root,{withFileTypes:true}).filter(e=>e.isDirectory()).map(e=>e.name).sort();
  phase='ledger';
  const ledger=checkLedger(names.map(n=>[n,read(root+'/'+n+'/migration.sql')]));
  const applied=(promoted=false)=>{
    const rolled=query(`SELECT encode(sha256(convert_to(row_to_json(m)::text,'UTF8')),'hex') FROM _prisma_migrations m WHERE rolled_back_at IS NOT NULL`);
    if(promoted)checkHistoricalRollback(rolled.split('\n'));else proof(!rolled);
    return checkApplied(JSON.parse(query(`SELECT json_agg(json_build_object('name',migration_name,'checksum',checksum,
    'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C") FROM "_prisma_migrations" WHERE rolled_back_at IS NULL`)));
  };
  phase='modules';
  const engine=service('systemRecoveryEngine');
  const journal=await engine.readRestoreJournal();
  if(finalizing){
    proof(journal?.phase==='DATABASE_PROMOTED' && journal.checksum===spec.expectedSha256 &&
      journal.currentDatabase==='sabalanerp' && journal.safetyDatabase==='sabalan_safety_477c8441361c' &&
      journal.stagedDatabase==='sabalan_restore_654eea4e2d61' && journal.preservePackage===true &&
      hash(read('/app/recovery-coordination/pending-restore.json'))==='38e4370fa62413d7265ad1340789dab4783450ad301222c607f7e00b5dad4fa8' &&
      query("SELECT oid FROM pg_database WHERE datname='sabalan_safety_477c8441361c' AND datconnlimit=0")==='67358' &&
      query("SELECT count(*) FROM pg_database WHERE datname='sabalan_restore_654eea4e2d61'")==='0' &&
      applied(true)===ledger);
  }else proof(!journal);
  if(action==='check') return {phase:'boundary-verified',ledger};
  phase='keys';
  const keys=JSON.parse(secret('application.json'));
  const allowed=['PERSONNEL_PERFORMANCE_ENCRYPTION_KEY_ID','PERSONNEL_PERFORMANCE_ENCRYPTION_KEY_BASE64',
    'PERSONNEL_PERFORMANCE_EXPORT_ENCRYPTION_KEY_ID','PERSONNEL_PERFORMANCE_EXPORT_ENCRYPTION_KEY_BASE64'];
  proof(equal(Object.keys(keys).sort(),allowed.sort()) && allowed.every(k=>typeof keys[k]==='string' && keys[k]));
  Object.assign(env,keys);
  const key=secret('recovery.pem');
  proof(hash(key)==='53f04770a79b7683e4575f2be6aa2d1fd7ee01594bb9a707ffcd7cdb0692e38d');
  service('deploymentDrillApplicationKeys').assertIndependentRecoveryApplicationKeys();
  const db=modules('./dist/lib/prisma');
  disconnect=db.disconnectDatabase;
  const {prisma}=db;
  const verifyFiles=async()=>{
    checkSide();
    proof(await service('recoveryCrypto').sha256File(src)===spec.expectedSha256);
    checkNativeInputs(read(src+'.json'),read(archive+'.json'));
  };
  const roles={source:source.sourceDatabase.name,roles:{runtime:'sabalan_application_runtime',controller:'sabalan_allocation_controller'}};
  let result;
  if(finalizing){
    phase='role-readback';
    const verifier=service('protectedDatabaseRoleRecovery');
    const snapshot=await verifier.captureProtectedDatabaseRoles(env.DATABASE_URL,roles.roles,async()=>{});
    const [acl]=source.manifest.components.filter(c=>c.path==='database/protected-role-acls.json');
    proof(hash(JSON.stringify(snapshot))===acl.sha256 && Buffer.byteLength(JSON.stringify(snapshot))===acl.size);
    result={promoted:true,journal,verifyPromotedRoles:()=>verifier.verifyPromotedProtectedDatabaseRoles(
      env.DATABASE_URL,roles.roles,snapshot,roles.source)};
    await result.verifyPromotedRoles();
  }
  phase='archive';
  await service('inquiryRetirementArchive').verifyIndependentInquiryArchive(sourceDir,source.inquiryRetirementArchive,key);
  await verifyFiles();
  boundary();
  phase='validation';
  const validation=await engine.validateRecoveryPackage({sourcePath:src,passphrase:key,prisma,expectedChecksum:spec.expectedSha256,
    verifyRestore:true,verifyApplicationPayloads:true,verifyBusinessData:true,protectedDatabaseRoles:roles});
  proof(equal(validation.manifest,source.manifest) && validation.compatibility.compatible && validation.businessDataProof);
  await disconnect();
  await verifyFiles();
  boundary();
  if(!finalizing)proof(query("SELECT count(*) FROM information_schema.tables WHERE table_schema='public'")==='0');
  if(!finalizing){
  phase='bootstrap';
  fs.writeFileSync('/qa-evidence/bootstrap.started',plan.runSha256,{flag:'wx',mode:0o600});
  // Match the native seed order. Keep the existing QA verifier in memory
  // only. Never put a role verifier in command-line arguments or evidence.
  const role="rolname='sabalan_application_runtime' AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR "+
    "rolinherit OR rolreplication OR rolbypassrls) AND NOT EXISTS (SELECT FROM pg_auth_members WHERE roleid=r.oid OR member=r.oid)";
  const active=()=>query("SELECT rolpassword FROM pg_authid r WHERE "+role+" AND rolcanlogin");
  const verifier=active();
  proof(/^SCRAM-SHA-256\$[0-9]+:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(verifier));
  const idle=()=>proof(query("SELECT count(*) FROM pg_stat_activity WHERE usename='sabalan_application_runtime'")==='0');
  idle();
  query('ALTER ROLE sabalan_application_runtime NOLOGIN PASSWORD NULL');
  const dormant=()=>proof(query("SELECT count(*) FROM pg_authid r WHERE "+role+" AND NOT rolcanlogin AND rolpassword IS NULL")==='1');
  dormant();
  idle();
  boundary();
  execFileSync('/app/node_modules/.bin/prisma',['migrate','deploy'],{stdio:['ignore','pipe','pipe'],timeout:600000});
  proof(applied()===ledger);
  const {assertQaRestoreBootstrap,BUSINESS_TABLES}=service('qaRestoreBootstrap');
  const counts=Object.fromEntries(BUSINESS_TABLES.map(t=>[t,Number(query('SELECT count(*) FROM "'+t+'"'))]));
  assertQaRestoreBootstrap(names,query('SELECT migration_name FROM "_prisma_migrations" ORDER BY migration_name COLLATE "C"').split('\n'),counts);
  await verifyFiles();
  boundary();
  phase='activate';
  dormant();
  idle();
  const cli=service('nativePostgresCli').nativePostgresCliConnection(env.DATABASE_URL);
  execFileSync('psql',[cli.url,'-XAtq','-v','ON_ERROR_STOP=1'],{env:{...env,...cli.environment},
    input:"ALTER ROLE sabalan_application_runtime LOGIN PASSWORD '"+verifier+"';\n",
    stdio:['pipe','pipe','pipe'],timeout:30000});
  proof(active()===verifier);
  boundary();
  phase='promotion';
  const assertBoundary=async()=>{boundary();};
  result=await engine.stageAndPromoteRecovery({operationId:'qa-production-copy-'+randomUUID(),sourcePath:src,
    passphrase:key,packageType:'COMPLETE',checksum:spec.expectedSha256,actorId:'qa-production-state-copy',
    actorDisplay:'Isolated QA production-state copy',authorizationMode:'BREAK_GLASS',
    breakGlassReason:'QA-only production-state copy of '+spec.checkpoint,applyMigrations:false,preservePackage:true,
    protectedDatabaseRoles:{...roles,assertBoundary},assertIndependentDrillBoundary:assertBoundary,onProgress:async()=>{}});
  } else proof(equal(await engine.readRestoreJournal(),journal));
  phase='promoted';
  const oid=boundary(true);
  proof(result.promoted && result.verifyPromotedRoles && !result.journal.inquiryTransformation &&
    equal(result.journal.inquiryRetirementArchive,source.inquiryRetirementArchive) && applied(true)===ledger);
  await result.verifyPromotedRoles();
  // The separately authenticated role snapshot is database metadata, never a file-store path.
  const components=validation.manifest.components.filter(c=>c.path!=='database/protected-role-acls.json');
  proof(components.length+1===validation.manifest.components.length);
  const fileManifest={...validation.manifest,components};
  phase='files';
  await engine.verifyPromotedRecoveryFiles(fileManifest,[],undefined,validation.inquiryBusinessProof);
  phase='replay';
  let replay;
  await service('systemRecoveryLifecycle').initializeSystemRecovery(prisma,{onVerifiedErasureReplay:e=>{replay=e;}});
  proof(!await engine.readRestoreJournal() && service('recoveryRuntime').getRecoveryRuntimeState().mode==='NORMAL');
  phase='live-files';
  await engine.verifyPromotedRecoveryFiles(fileManifest,replay?.erasedArtifactPaths,undefined,validation.inquiryBusinessProof);
  await engine.validateLiveStoredFileReferences(prisma);
  const payload=await service('deploymentDrillApplicationKeys').verifyRecoveredApplicationPayloads(prisma);
  await service('deploymentRecoveryDataProof').assertRecoveryBusinessProof(prisma,validation.businessDataProof);
  await result.verifyPromotedRoles();
  await verifyFiles();
  proof(oid===boundary(true) && applied(true)===ledger && !await engine.readRestoreJournal());
  const evidence={...spec,oid,ledger,plan:env.QA_COPY_SHA256,replayed:replay?.replayed??0,payloads:payload.payloads,phase:'verified'};
  fs.writeFileSync(report,JSON.stringify(evidence)+'\n',{flag:'wx',mode:0o600});
  return evidence;
}
try {
  let evidence;
  try {evidence=await run();} finally {await disconnect?.();}
  fs.writeSync(1,'QA_COPY_OK '+JSON.stringify(evidence)+'\n');
} catch(e) {
  const frame=String(e.stack).match(/(?:restore-native-copy\.mjs|[a-zA-Z]+\.js):\d+:\d+/)?.[0];
  const code=/^[A-Z][A-Z_0-9]{2,60}$/.test(e.code)?e.code:'HOLD';
  fs.writeSync(1,'QA_COPY_STOP '+JSON.stringify({phase,code,frame})+'\n');
  process.exitCode=1;
}
