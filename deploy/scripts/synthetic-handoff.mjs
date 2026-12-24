#!/usr/bin/env node
/** One invocation per isolated generation. The caller owns FD9 past the final handoff. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createInterface} from 'node:readline';
import {assertProtectedLock} from './erp-protected-routing-owner.mjs';
import {assertProtectedErpRemoteMount} from './protected-erp-target.mjs';
import {readPinnedContent} from './prebuilt-release-plan.mjs';
import {inspect,pinOperator,write} from './erp-edge-qa-initialize.mjs';
import {nativeEnvironment,observeQaSeedPrefix,qaPrivateFile} from './erp-edge-qa-runtime.mjs';
import {physicalObservation} from './erp-edge-qa-capacity.mjs';
import {controlEnvironment,inspectControl,maintenancePin} from './synthetic-maintenance-target.mjs';
import {assertStageCapacity} from './synthetic-maintenance-capacity.mjs';

const root='/opt/sabalanerp', here=path.dirname(fileURLToPath(import.meta.url));
const target='ff3f768a0d8649584eba98e3a086e6a3eb6f1474';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const lock=()=>assertProtectedLock(root);
const source=name=>sha(readPinnedContent(path.join(here,name)));
const read=(file,pin)=>{
  assert.match(pin,digest);
  return JSON.parse(qaPrivateFile(file,pin,65536));
};
const absent=file=>assert.equal(fs.lstatSync(file,{throwIfNoEntry:false}),undefined);
let phase='input';
function emit(value) {
  lock();
  fs.writeSync(1,JSON.stringify(value)+'\n');
}
function child(program,args) {
  lock();
  const result=execFileSync(program,args,{cwd:root,maxBuffer:16*1024**2,
    env:{...nativeEnvironment,DEPLOYMENT_QA_REHEARSAL_PLAN_FILE:process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_FILE,
      DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256:process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256},
    stdio:['ignore','pipe','pipe','ignore','ignore','ignore','ignore','ignore','ignore',9]});
  lock();
  return JSON.parse(result);
}

function dependencies(qa,initial,launch) {
  const {image}=launch;
  assert.match(launch.layer.sha256,digest);
  assert.match(image,/^sha256:[a-f0-9]{64}$/);
  assert.equal(launch.target,target);
  assert.match(launch.controlInput.sha256,digest);
  const input=inspectControl(qa,launch);
  const raw=qaPrivateFile(initial.envFile,qa.plan.environmentSha256,1024**2).toString();
  const {environment,mounts}=controlEnvironment(qa,initial,raw);
  for(const [key,value] of Object.entries({BACKEND_RUNTIME_ROLE:'control',SABALAN_BACKUP_TARGET:'qa',
    SABALAN_QA_PLAN_SHA256:initial.qaPlanSha256,NODE_ENV:'production',
    DEPLOYMENT_CHECKPOINT_RUNTIME_USER:'sabalan_application_runtime'})) assert.equal(environment[key],value);
  for(const [key,value] of Object.entries(environment)) {
    assert.match(key,/^[A-Z][A-Z0-9_]*$/);
    assert.doesNotMatch(key,/^(DOCKER_|LD_|COMPOSE_|PATH$|NODE_OPTIONS$|NODE_PATH$)/);
    assert.equal(typeof value,'string');
  }
  for(const mount of mounts) {
    assert.doesNotMatch(mount.source+mount.target,/[,\r\n]/);
    if(mount.type==='bind') assert.equal(fs.realpathSync(mount.source),mount.source);
  }
  assert.ok(fs.statSync('/proc/'+qa.postgres.State.Pid+'/root/run/postgresql/.s.PGSQL.5432').isSocket());
  const [bridge]=JSON.parse(qa.docker(['network','inspect','sabalanerp_app_network']));
  assert.ok(bridge.Internal && bridge.Id===initial.networkId && bridge.Driver==='bridge');
  assert.deepEqual(Object.keys(bridge.Containers),[qa.postgres.Id]);
  assert.deepEqual(Object.keys(qa.postgres.NetworkSettings.Networks),['sabalanerp_app_network']);
  assert.equal(qa.postgres.RestartCount,0);
  assert.equal(child('python3',['-B','-E','-s','-c',
    'import sys; sys.path.insert(0,sys.argv[1]); import erp_native_release, synthetic_maintenance; '+
    'synthetic_maintenance.InheritedHost().check(); print("true")',here]),true);

  // No mounts, credentials, database or network. Verify the actual layer bytes.
  const probe=String.raw`
    const fs=require('fs'), crypto=require('crypto'), assert=require('assert/strict');
    const rows=JSON.parse(fs.readFileSync(0,'utf8'));
    for(const row of rows) {
      assert.match(row.file,/^(?:\.allocation-build-commit|dist\/(?:scripts|services)\/[a-zA-Z0-9-]+\.js)$/);
      const file='/app/'+row.file;
      assert.equal(fs.realpathSync(file),file);
      const bytes=fs.readFileSync(file);
      assert.equal(bytes.length,row.bytes);
      assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),row.sha256);
    }
    for(const script of ['control','retention-local','checkpoint','synthetic-migrations','owned-migrations'])
      fs.accessSync('/app/dist/scripts/deployment-'+script+'.js',fs.constants.R_OK);
    require.resolve('@prisma/client');
    console.log('verified');`;
  assert.equal(qa.docker(['run','--rm','-i','--pull','never','--network','none','--read-only',
    '--cap-drop','ALL','--security-opt','no-new-privileges','--entrypoint','/bin/sh',image,
    '-ec','command -v flock >/dev/null && exec node -e "$1"','probe',probe],JSON.stringify(input.files)).trim(),'verified');
  const reports=[...raw.matchAll(/^DEPLOYMENT_REPORT_DIR_HOST=([a-zA-Z0-9._/-]+)\r?$/gm)];
  assert.equal(reports.length,1);
  const dir=reports[0][1], stat=fs.lstatSync(dir);
  assert.ok(dir.startsWith('/srv/sabalanerp-qa/') && stat.isDirectory() && stat.uid===0 && !(stat.mode&0o077));
  assert.equal(fs.realpathSync(dir),dir);
  for(const name of ['active-deployment.jsonl','prefix-started.json','prefix-439.json','prefix-acl.json','synthetic-handoff'])
    absent(path.join(dir,name));
  absent('/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data/inquiry-retirement.json');
  return dir;
}

async function receive(lines) {
  let timer;
  try {
    const response=await Promise.race([lines.next(),new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(new Error('input timeout')),15*60*1000);
    })]);
    lock();
    assert.ok(!response.done && response.value.length<100000);
    return JSON.parse(response.value);
  } finally {clearTimeout(timer);}
}

async function physical(lines,stage,initial,dir,seen) {
  const nonce=randomBytes(32).toString('hex'), issuedAt=Date.now();
  emit({format:'sabalan-synthetic-physical-request/v1',stage,nonce,issuedAt,witness:initial.witness,
    qaPlanSha256:initial.qaPlanSha256,observerSha256:source('erp-edge-qa-physical.ps1')});
  const row=await receive(lines);
  assert.equal(row.format,'sabalan-synthetic-physical-response/v1');
  assert.equal(row.stage,stage);
  assert.equal(row.nonce,nonce);
  const bytes=Buffer.from(row.body,'base64');
  assert.equal(bytes.toString('base64'),row.body);
  assert.equal(sha(bytes),row.sha256);
  assert.ok(!seen.has(row.sha256));
  const file=path.join(dir,stage+'-physical.json');
  const fd=fs.openSync(file,'wx',0o400);
  try {fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
  const physical={file,sha256:row.sha256};
  const {proof}=physicalObservation({...initial,physical});
  assert.ok(proof.observedAt>issuedAt && Date.now()-issuedAt<15*60*1000);
  seen.add(row.sha256);
  return physical;
}

async function run(file,pin) {
  assert.equal(process.argv.length,4);
  assert.equal(process.cwd(),root);
  process.umask(0o077);
  lock();
  const launch=read(file,pin);
  assert.equal(launch.format,'sabalan-synthetic-handoff/v1');
  const {initialReviewFile,initialPin,image,controlInput,operatorSha256}=launch;
  const initial=read(initialReviewFile,initialPin);
  assert.equal(initial.format,'sabalan-qa-prefix-review/v1');
  assert.equal(initial.qaPlanSha256,process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256);
  const verify=()=>{
    lock();
    read(file,pin);
    read(initialReviewFile,initialPin);
    assert.equal(pinOperator(),initial.operatorSha256);
    assert.equal(maintenancePin(),operatorSha256);
    assert.equal(source('synthetic-handoff.mjs'),launch.launcherSha256);
    assert.equal(source('synthetic-physical.ps1'),launch.windowsSha256);
  };
  verify();
  phase='dependencies';
  const empty=inspect(initial);
  physicalObservation(initial);
  await assertProtectedErpRemoteMount('/srv/sabalanerp-qa/remote',empty.plan.backupHost,true);
  const reports=dependencies(empty,initial,launch);
  assert.equal(empty.sql("BEGIN READ ONLY; SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace; ROLLBACK;"),'0');
  phase='preflight';
  await assertStageCapacity(empty,initial,reports,image,'current');
  inspect(initial);
  verify();
  const dir=path.join(reports,'synthetic-handoff');
  const save=(name,value)=>{
    lock();
    const file=path.join(dir,name+'.json');
    return {file,sha256:write(file,value)};
  };
  phase='claim';
  fs.mkdirSync(dir,{mode:0o700});
  const claim=save('claim',{launchSha256:pin,initialPin,system:initial.system,oid:initial.oid});
  phase='initialize';
  const prefix=child(process.execPath,[path.join(here,'erp-edge-qa-initialize.mjs'),initialReviewFile,initialPin]);
  assert.equal(prefix.format,'sabalan-qa-seeded-prefix/v1');
  assert.equal(prefix.releaseAdmission,false);
  const prefixFile=path.join(reports,'prefix-439.json'), prefixPin=prefix.sha256;
  const proof=read(prefixFile,prefixPin);
  assert.equal(proof.reviewSha256,initialPin);
  assert.equal(proof.completed,439);
  assert.equal(proof.operations,0);
  emit({phase:'prefix',prefixFile,prefixPin,releaseAdmission:false});
  const seen=new Set([initial.physical.sha256]), stages=[];
  const channel=createInterface({input:process.stdin,terminal:false});
  try {
    const lines=channel[Symbol.asyncIterator]();
    for(const [stage,count] of [['current',548],['accounting',555],['reader',556]]) {
      phase=stage+'-physical';
      const observation=await physical(lines,stage,initial,dir,seen);
      phase=stage+'-review';
      verify();
      const qa=observeQaSeedPrefix(root,initial.envFile,true);
      assert.equal(qa.postgres.Id,initial.postgresId);
      assert.equal(qa.identity.systemIdentifier,initial.system);
      inspectControl(qa,launch);
      const capacity={};
      await assertStageCapacity(qa,{...initial,physical:observation},reports,image,stage,rows=>{
        for(const [key,value] of Object.entries(rows)) capacity[key]=save(stage+'-'+key,value);
      });
      const operation='deploy-'+new Date().toISOString().replace(/[-:]|\.\d{3}/g,'')+'-'+randomBytes(8).toString('hex')+'-release';
      const review=save(stage+'-review',{format:'sabalan-synthetic-stage-review/v1',stage,operation,
        target,image,controlInput,layer:launch.layer,operatorSha256,initialReviewFile,prefixFile,prefixPin,
        physical:observation,capacity,claim});
      emit({phase:'review',stage,operation,reviewFile:review.file,reviewPin:review.sha256});
      phase=stage+'-review-readback';
      assert.deepEqual(await receive(lines),{stage,reviewPin:review.sha256});
      verify();
      read(review.file,review.sha256);
      physicalObservation({...initial,physical:observation});
      phase=stage+'-execute';
      const sealed=child('python3',['-B',path.join(here,'erp_native_release.py'),'synthetic-stage',review.file,review.sha256]);
      phase=stage+'-readback';
      verify();
      assert.equal(sealed.phase,'SYNTHETIC_MIGRATIONS_VERIFIED');
      assert.equal(sealed.stage,stage);
      assert.equal(sealed.prefixPin,prefixPin);
      assert.equal(sealed.reviewPin,review.sha256);
      assert.equal(sealed.verifiedCount,count);
      assert.equal(sealed.releaseAdmission,false);
      assert.match(sealed.binding,digest);
      const live=observeQaSeedPrefix(root,initial.envFile,true);
      assert.equal(live.postgres.Id,initial.postgresId);
      assert.equal(live.identity.systemIdentifier,initial.system);
      const result=JSON.parse(live.sql(`BEGIN READ ONLY;
        SELECT json_build_object('count',count(*),'unique',count(distinct migration_name),
          'valid',bool_and(finished_at IS NOT NULL AND rolled_back_at IS NULL),
          'ops',(SELECT count(*) FROM deployment_operations),
          'verified',(SELECT count(*) FROM deployment_operations WHERE "activeKey" IS NULL
            AND "completedAt" IS NOT NULL AND phase='SYNTHETIC_MIGRATIONS_VERIFIED'
            AND "targetCommit"='${target}' AND "reportJson"->>'prefixPin'='${prefixPin}'),
          'latest',(SELECT "reportJson"->>'reviewPin' FROM deployment_operations WHERE id='${operation}'))
        FROM public._prisma_migrations; ROLLBACK;`));
      assert.deepEqual(result,{count,unique:count,valid:true,ops:stages.length+1,verified:stages.length+1,latest:review.sha256});
      if(stage==='reader') {
        const plan=path.join(reports,operation+'.blue-plan.json');
        assert.deepEqual(JSON.parse(readPinnedContent(plan)),{protectedMigrationPlanVerified:true,pending:[]});
      }
      stages.push({operation,review,seal:save(stage+'-seal',sealed)});
      emit({stage,phase:sealed.phase,verifiedCount:count,releaseAdmission:false});
    }
    const handoff=save('complete',{claim,prefixFile,prefixPin,stages,releaseAdmission:false});
    emit({phase:'handoff',handoff,releaseAdmission:false});
  } finally {channel.close();process.stdin.pause();}
}

try {await run(...process.argv.slice(2));}
catch {console.error('SYNTHETIC_HANDOFF_STOPPED:'+phase);process.exitCode=1;}
