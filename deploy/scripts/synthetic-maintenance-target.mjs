/** Private child of erp_native_release. Observe only, never issue SQL or release authority. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {validateQaRenderedMounts,validateQaRenderedConfig} from './qa-rehearsal-target.mjs';
import {readPinnedContent} from './prebuilt-release-plan.mjs';
import {assertStageCapacity} from './synthetic-maintenance-capacity.mjs';
import {assertProtectedLock} from './erp-protected-routing-owner.mjs';
import {observeQaSeedPrefix,erpQaDatabase,qaPrivateFile,nativeEnvironment} from './erp-edge-qa-runtime.mjs';
import {assertProtectedErpRemoteMount} from './protected-erp-target.mjs';

const root='/opt/sabalanerp', sha=data=>createHash('sha256').update(data).digest('hex');
const digest=/^[a-f0-9]{64}$/;
function pinned(file,pin) {
  assert.match(pin,digest);
  return JSON.parse(qaPrivateFile(file,pin,16*1024**2));
}

export function maintenancePin() {
  const files=['erp_native_release.py','synthetic_maintenance.py','synthetic-maintenance-target.mjs',
    'native_checkpoint.py','erp-edge-qa-runtime.mjs','protected-erp-target.mjs',
    'erp-edge-qa-capacity.mjs','prepare-synthetic-control.mjs','synthetic-maintenance-capacity.mjs','backup-retention-host.mjs','synthetic-layer.py'];
  const sources=files.map(name=>name+':'+sha(readPinnedContent(fileURLToPath(new URL(name,import.meta.url)))));
  return sha(sources.join('\n'));
}

export function inspectControl(qa,review) {
  const {image,target}=review;
  const {docker,plan}=qa;
  const proof={applicationCommit:plan.applicationCommit,backendImage:qa.backendImage};
  assert.notEqual(image,qa.backendImage);
  assert.notEqual(target,plan.applicationCommit);
  assert.equal(image,'sha256:969583fe9b44fa9fa92fad6ac9ea7fff965b207bf85884f1b92011110f1655c7');
  assert.equal(review.controlInput.sha256,'47b9c040fca95d2d347149083b12037be9edf71ae3611fad8f38d440168ef0e9');
  assert.equal(target,'ff3f768a0d8649584eba98e3a086e6a3eb6f1474');
  const [control]=JSON.parse(docker(['image','inspect',image]));
  const input=pinned(review.controlInput.file,review.controlInput.sha256);
  assert.equal(input.format,'sabalan-synthetic-control-input/v1');
  assert.equal(input.target,target);
  assert.equal(input.blue,proof.applicationCommit);
  assert.equal(input.image,proof.backendImage);
  assert.equal(input.releaseAdmission,false);
  assert.equal(input.files.length,10);
  assert.equal(sha(JSON.stringify(input.files)),input.payloadSha256);
  const [blue]=JSON.parse(docker(['image','inspect',proof.backendImage]));
  assert.equal(control.Id,image);
  assert.deepEqual(control.Config.Entrypoint,['/bin/false']);
  assert.equal(control.Config.Labels['io.sabalan.synthetic.blue'],proof.backendImage);
  assert.equal(control.Config.Labels['io.sabalan.synthetic.payload'],input.payloadSha256);
  assert.equal(control.Config.Labels['io.sabalan.performance.source-hash'],input.sourceHash);
  assert.equal(control.RootFS.Layers.length,blue.RootFS.Layers.length+1);
  assert.deepEqual(control.RootFS.Layers.slice(0,-1),blue.RootFS.Layers);
  // Engine Size can be compressed. The installed diffID commits to the raw tar.
  assert.match(review.layer.sha256,digest);
  const bytes=qaPrivateFile(review.layer.file,review.layer.sha256,1024**2);
  const raw=bytes[0]===31 && bytes[1]===139 ? gunzipSync(bytes,{maxOutputLength:316928}) : bytes;
  assert.equal('sha256:'+sha(raw),control.RootFS.Layers.at(-1));
  const measured=JSON.parse(execFileSync('python3',['-I','-B',fileURLToPath(new URL('./synthetic-layer.py',import.meta.url)),
    JSON.stringify(input.files)],{input:raw,env:nativeEnvironment,stdio:['pipe','pipe','pipe'],timeout:10000}));
  assert.deepEqual(measured,{layerBytes:316928,payloadBytes:input.payloadBytes,files:10});
  assert.equal(control.Config.Labels['io.sabalan.performance.source-commit'],target);
  assert.equal(Object.keys(control.Config.Volumes??{}).length,0);
  return input;
}

export function controlEnvironment(qa,initial,raw) {
  const {plan,docker,postgres:pg}=qa;
  const result={};
  // The parent receives the rendered control environment only on its private descriptor.
  const environment={};
  for (const line of raw.split(/\r?\n/)) {
    if(!line || line.startsWith('#')) continue;
    const i=line.indexOf('='), key=line.slice(0,i);
    assert.ok(i>0 && !Object.hasOwn(environment,key));
    let value=line.slice(i+1);
    if(/^(['"]).*\1$/.test(value)) value=value.slice(1,-1);
    environment[key]=value;
  }
  const rendered=JSON.parse(execFileSync('docker',['compose','--profile','deployment','-p','sabalanerp',
    '--env-file',initial.envFile,'-f',path.join(root,'docker-compose.rehearsal.yml'),'config','--format','json'],
    {cwd:root,env:{...nativeEnvironment,...environment,DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256:initial.qaPlanSha256,
      DEPLOYMENT_APPLICATION_TOPOLOGY:'erp-only'},encoding:'utf8',stdio:['ignore','pipe','ignore']}));
  validateQaRenderedConfig(rendered,initial.qaPlanSha256);
  validateQaRenderedMounts(rendered,{qaRoot:plan.qaRoot,repositoryRoot:root,environment});
  const service=rendered.services.deployment;
  assert.equal(service.image,qa.backendImage);
  result.mounts=service.volumes.map(v=>{
    if(v.type==='bind') return {source:v.source,target:v.target,type:'bind',ro:!!v.read_only};
    const name=rendered.volumes[v.source].name ?? 'sabalanerp_'+v.source;
    assert.equal(name,'sabalanerp_'+v.source);
    const [vol]=JSON.parse(docker(['volume','inspect',name]));
    assert.ok(vol.Driver==='local' && !Object.keys(vol.Options??{}).length
      && vol.Mountpoint==='/var/lib/docker/volumes/'+name+'/_data');
    return {source:name,target:v.target,type:'volume',ro:!!v.read_only};
  });
  result.settings=Object.fromEntries(['FRONTEND','NGINX','POSTGRES','CLAMAV'].map(k=>[k,environment['DEPLOYMENT_'+k+'_IMAGE']]));
  assert.equal(service.environment.SMS_IR_API_URL,'http://127.0.0.1:9');
  assert.match(service.environment.SMS_IR_API_KEY,/^qa-disabled-[a-zA-Z0-9]{32,}$/);
  const uri=new URL(service.environment.DATABASE_URL);
  assert.equal(uri.hostname,'postgres');
  assert.equal(uri.pathname,'/'+erpQaDatabase);
  assert.equal(uri.username,'sabalan_qa_control');
  assert.match(uri.password,/^[a-zA-Z0-9_-]{43}$/);
  assert.ok(pg.Config.Env.includes('POSTGRES_PASSWORD='+uri.password));
  uri.hostname='localhost';
  uri.searchParams.set('host','/run/sabalan-postgres');
  result.blueUrl=service.environment.DATABASE_URL;
  result.blueNetwork=initial.networkId;
  result.environment={...service.environment,DATABASE_URL:uri.href};
  for (const key of ['FRONTEND','NGINX','POSTGRES','CLAMAV']) {
    const expected=result.settings[key];
    if(key==='CLAMAV' && !expected) continue;
    assert.match(expected,/^sha256:[a-f0-9]{64}$/);
    const [row]=JSON.parse(docker(['image','inspect',expected]));
    assert.equal(row.Id,expected);
  }
  result.envFile=initial.envFile;
  result.envPin=plan.environmentSha256;
  return result;
}

async function observe(reviewFile,reviewPin,mode) {
  assertProtectedLock(root);
  assert.ok(['identity','grant','checkpoint','check'].includes(mode));
  const review=pinned(reviewFile,reviewPin);
  assert.equal(review.format,'sabalan-synthetic-stage-review/v1');
  assert.equal(maintenancePin(),review.operatorSha256);
  const {stage,operation,target,image,prefixFile,prefixPin}=review;
  const claim=pinned(review.claim.file,review.claim.sha256);
  const witness=pinned(review.capacity.witness.file,review.capacity.witness.sha256);
  assert.equal(witness.rawControlLayerBytes,316928);
  assert.equal(witness.physicalSha256,review.physical.sha256);
  assert.ok(witness.sufficient && !witness.estimate);
  for(const key of ['local','remote','forecast']) {
    const row=pinned(review.capacity[key].file,review.capacity[key].sha256);
    assert.ok(row.ok && row.sufficient);
  }
  assert.ok(['current','accounting','reader'].includes(stage));
  assert.match(operation,/^deploy-\d{8}T\d{6}Z-[a-f0-9]{16}-release$/);
  assert.match(target,/^[a-f0-9]{40}$/);
  assert.match(image,/^sha256:[a-f0-9]{64}$/);
  const proof=pinned(prefixFile,prefixPin);
  const initial=pinned(review.initialReviewFile,proof.reviewSha256);
  assert.equal(initial.format,'sabalan-qa-prefix-review/v1');
  assert.equal(proof.format,'sabalan-qa-seeded-prefix/v1');
  assert.equal(proof.completed,439);
  assert.equal(claim.initialPin,proof.reviewSha256);
  assert.equal(claim.system,proof.system);
  assert.equal(claim.oid,proof.oid);
  assert.equal(witness.qaPlanSha256,proof.qaPlanSha256);
  assert.equal(witness.manifestSha256,initial.manifest.sha256);
  assert.equal(witness.witness,initial.witness);
  assert.equal(proof.witness,initial.witness);
  assert.equal(proof.forecastSha256,initial.capacity.witness.sha256);
  const original=pinned(initial.capacity.witness.file,proof.forecastSha256);
  assert.equal(original.witness,proof.witness);
  assert.equal(original.qaPlanSha256,proof.qaPlanSha256);
  assert.equal(original.manifestSha256,initial.manifest.sha256);
  assert.ok(original.sufficient && !original.estimate);
  assert.equal(proof.operations,0);
  assert.equal(proof.releaseAdmission,false);
  assert.equal(proof.prefixSha256,'6af61eefc035a0e625ddffb53a005ea581082bcf47650582539d55fe974bdd60');
  assert.equal(proof.qaPlanSha256,process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256);
  for(const key of ['system','oid','database','postgresId','postgresImage','backendImage','engineId',
    'operatorSha256','volumeIdentity','fixtureSha256','qaPlanSha256']) assert.equal(initial[key],proof[key]);
  const qa=observeQaSeedPrefix(root,initial.envFile,true);
  const {plan,postgres:pg,docker,sql}=qa;
  assert.equal(qa.target.qaPlanSha256,proof.qaPlanSha256);
  assert.equal(plan.applicationCommit,proof.applicationCommit);
  assert.equal(plan.engineId,proof.engineId);
  assert.equal(pg.Id,proof.postgresId);
  assert.equal(pg.Image,proof.postgresImage);
  assert.equal(pg.RestartCount,0);
  assert.equal(pg.State.StartedAt,initial.startedAt);
  assert.equal(qa.backendImage,proof.backendImage);
  assert.equal(qa.identity.systemIdentifier,proof.system);
  assert.equal(proof.database,erpQaDatabase);
  const input=inspectControl(qa,review);
  const [bridge]=JSON.parse(docker(['network','inspect','sabalanerp_app_network']));
  assert.ok(bridge.Internal && bridge.Id===initial.networkId && bridge.Driver==='bridge');
  assert.deepEqual(Object.keys(bridge.Containers),[pg.Id]);
  assert.deepEqual(Object.keys(pg.NetworkSettings.Networks),['sabalanerp_app_network']);
  assert.equal(pg.NetworkSettings.Networks.sabalanerp_app_network.NetworkID,bridge.Id);
  assert.equal(pg.Mounts.length,1);
  const data=pg.Mounts[0];
  assert.ok(data.Name==='sabalanerp_postgres_data' && data.RW && data.Type==='volume'
    && data.Destination==='/var/lib/postgresql/data' && data.Source==='/var/lib/docker/volumes/sabalanerp_postgres_data/_data');
  assert.equal(fs.realpathSync(data.Source),data.Source);
  const stat=fs.statSync(data.Source,{bigint:true});
  assert.equal(String(stat.dev)+':'+String(stat.ino),proof.volumeIdentity);
  const raw=qaPrivateFile(initial.envFile,plan.environmentSha256,1024**2).toString();
  const reports=[...raw.matchAll(/^DEPLOYMENT_REPORT_DIR_HOST=([a-zA-Z0-9._/-]+)\r?$/gm)];
  assert.equal(reports.length,1);
  const dir=reports[0][1];
  const directory=fs.lstatSync(dir);
  assert.ok(directory.isDirectory() && directory.uid===0 && (directory.mode&0o077)===0);
  assert.equal(fs.lstatSync(path.join(root,'.deploy-state/erp-blue-green'),{throwIfNoEntry:false}),undefined);
  assert.equal(prefixFile,path.join(dir,'prefix-439.json'));
  assert.equal(fs.realpathSync(dir),dir);
  const acl=pinned(path.join(dir,'prefix-acl.json'),proof.aclSha256);
  assert.ok(acl.snapshot && acl.expected && acl.format==='sabalan-qa-prefix-acl/v1');
  assert.equal(acl.prefix,proof.prefixSha256);
  assert.equal(acl.sourceDatabase,erpQaDatabase);
  assert.equal(acl.system,proof.system);
  assert.equal(acl.oid,proof.oid);
  const started=pinned(path.join(dir,'prefix-started.json'),proof.startedSha256);
  for (const k of Object.keys(started)) if(k!=='startedAt') assert.deepEqual(started[k],proof[k]);
  await assertProtectedErpRemoteMount('/srv/sabalanerp-qa/remote',plan.backupHost,true);
  const count={current:439,accounting:548,reader:555}[stage];
  const live=JSON.parse(sql(`BEGIN READ ONLY;
    SELECT json_build_object('system',(pg_control_system()).system_identifier::text,'oid',oid::text,
      'owner',session_user,'count',(SELECT count(*) FROM public._prisma_migrations),
      'valid',(SELECT bool_and(finished_at IS NOT NULL AND rolled_back_at IS NULL) FROM public._prisma_migrations),
      'operations',(SELECT count(*) FROM public.deployment_operations),
      'retirement',(SELECT "checkpointJson"->'inquiryRetirementArchive' FROM public.deployment_operations
        WHERE "reportJson"->>'stage'='current' AND phase='SYNTHETIC_MIGRATIONS_VERIFIED'),
      'active',(SELECT count(*) FROM public.deployment_operations WHERE "activeKey" IS NOT NULL),
      'other',(SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND backend_type='client backend' AND pid<>pg_backend_pid()))
      FROM pg_database WHERE datname=current_database() AND datname='sabalanerp_qa_road_legacy'
        AND current_user=session_user AND current_user='sabalan_qa_control' AND datdba=current_user::regrole
        AND inet_server_addr() IS NULL AND NOT pg_is_in_recovery() AND NOT EXISTS(SELECT FROM pg_prepared_xacts);
    ROLLBACK;`));
  assert.equal(live.system,proof.system);
  assert.equal(live.oid,proof.oid);
  assert.ok(live.valid && live.other===0);
  if(mode!=='check') assert.equal(live.count,count);
  if(stage==='current' && mode!=='check') {
    const snapshot=JSON.parse(sql(`BEGIN READ ONLY; SELECT json_build_object(
      'prefix',encode(sha256(convert_to(string_agg(migration_name||':'||checksum,chr(10)
        ORDER BY migration_name COLLATE "C"),'UTF8')),'hex'),
      'grants',(SELECT json_agg(c.relname||':'||a.privilege_type) FROM pg_class c
        CROSS JOIN LATERAL aclexplode(c.relacl) a WHERE a.grantee='sabalan_application_runtime'::regrole
          AND c.relnamespace='public'::regnamespace AND c.relowner=a.grantor AND NOT a.is_grantable))
      FROM public._prisma_migrations; ROLLBACK;`));
    assert.equal(snapshot.prefix,proof.prefixSha256);
    assert.deepEqual(snapshot.grants.sort(),acl.expected);
  }
  if(mode==='identity') {
    assert.equal(live.active,0);
    const prior={current:[],accounting:['current'],reader:['current','accounting']}[stage];
    assert.equal(live.operations,prior.length);
    if(prior.length) {
      const completed=JSON.parse(sql(`BEGIN READ ONLY; SELECT coalesce(json_agg(json_build_object(
        'stage',"reportJson"->>'stage','pin',"reportJson"->>'prefixPin','target',"targetCommit")
        ORDER BY "startedAt"),'[]'::json) FROM public.deployment_operations
        WHERE phase='SYNTHETIC_MIGRATIONS_VERIFIED' AND "completedAt" IS NOT NULL AND "activeKey" IS NULL;
        ROLLBACK;`));
      assert.deepEqual(completed,prior.map(stage=>({stage,pin:prefixPin,target})));
    }
    const capacity=await assertStageCapacity(qa,{...initial,physical:review.physical},dir,image,stage);
    for(const [index,row] of capacity.entries()) {
      assert.ok(row.ok===true && row.sufficient===true && Number.isSafeInteger(row.requiredBytes)
        && row.requiredBytes>0 && Number.isSafeInteger(row.availableBytes) && row.availableBytes>=row.requiredBytes
        && row.capacity.length>0 && row.capacity.every(x=>x.shortfallBytes===0
          && Number.isSafeInteger(x.requiredBytes) && Number.isSafeInteger(x.availableBytes) && x.availableBytes>=x.requiredBytes));
      const stat=fs.statfsSync(index?'/srv/sabalanerp-qa/remote':'/var/lib/docker',{bigint:true});
      assert.ok(stat.bavail*stat.bsize>=BigInt(row.requiredBytes));
    }
    execFileSync(process.execPath,[fileURLToPath(new URL('./storage-preflight.mjs',import.meta.url)),
      '--verify-backup','qa',capacity[1].mode,String(capacity[1].requiredBytes)],
      {input:JSON.stringify(capacity[1]),env:nativeEnvironment,stdio:'pipe'});
    assert.ok(Number.isSafeInteger(capacity[0].remoteRequiredBytes) && capacity[0].remoteRequiredBytes>0
      && capacity[1].requiredBytes>=capacity[0].remoteRequiredBytes);
  }
  const delivery=sha(JSON.stringify([proof.qaPlanSha256,prefixPin,pg.Id,pg.State.StartedAt,bridge.Id,proof.volumeIdentity]));
  const binding={format:'sabalan-synthetic-maintenance/v1',stage,operation,target,image,previous:qa.backendImage,
    system:live.system,oid:live.oid,database:erpQaDatabase,owner:live.owner,plan:proof.qaPlanSha256,
    postgres:pg.Id,blue:plan.applicationCommit,delivery,prefixPin,reviewPin,payload:input.payloadSha256};
  const statSocket=fs.statSync('/proc/'+pg.State.Pid+'/root/run/postgresql/.s.PGSQL.5432',{bigint:true});
  assert.ok(statSocket.isSocket());
  const socket=[String(statSocket.dev),String(statSocket.ino)];
  binding.socket=socket;
  const result={binding,dir,postgresPid:pg.State.Pid,socket};
  if(mode==='identity') {
    Object.assign(result,controlEnvironment(qa,initial,raw));
  }
  if(mode==='grant'||mode==='checkpoint') {
    assert.equal(live.active,1);
    result.lease=JSON.parse(sql(`BEGIN READ ONLY;
      SELECT json_build_object('checkpoint',"checkpointJson",'target',"targetCommit",'release',"releaseId",
        'tokenSha256',encode(sha256(convert_to("leaseToken",'UTF8')),'hex'),
        'pid',a.pid,'birth',extract(epoch FROM a.backend_start)::numeric(24,6)::text)
      FROM public.deployment_operations o CROSS JOIN pg_stat_activity a JOIN pg_locks l ON a.pid=l.pid
      WHERE o.id='${operation}' AND o."activeKey"='production' AND o.phase='${mode==='grant'?'MUTATION_STARTED':'REMOTE_CHECKPOINT_VERIFIED'}'
        AND o."completedAt" IS NULL AND o."leaseExpiresAt">clock_timestamp()+interval '20 seconds'
        AND a.application_name='sabalan-lock-${operation}' AND a.datname='postgres'
        AND a.client_addr IS NULL AND a.usename=current_user AND l.database=a.datid
        AND l.locktype='advisory' AND l.granted AND l.mode='ExclusiveLock'
        AND l.classid=0 AND l.objid=741936425 AND l.objsubid=1;
      ROLLBACK;`));
  }
  if(stage!=='current' && result.lease) {
    assert.equal(live.retirement?.format,'sabalan-retired-inquiry-archive/v1');
    assert.deepEqual(result.lease.checkpoint.inquiryRetirementArchive,live.retirement);
  }
  assertProtectedLock(root);
  // The host reads a private, unlinked descriptor. No environment or checkpoint is printed.
  const pipe=Number(process.env.SABALAN_OBSERVATION_FD);
  assert.ok(Number.isInteger(pipe) && pipe>2 && pipe!==9 && fs.fstatSync(pipe).isFile());
  fs.writeFileSync(pipe,JSON.stringify(result));
}
if(path.resolve(process.argv[1]??'')===fileURLToPath(import.meta.url)) {
  try {assert.equal(process.argv.length,5);await observe(...process.argv.slice(2));}
  catch {console.error('SYNTHETIC_MAINTENANCE_TARGET_UNPROVEN');process.exitCode=1;}
}
