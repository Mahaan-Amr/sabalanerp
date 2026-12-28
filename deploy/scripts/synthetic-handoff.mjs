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
import {controlEnvironment,inspectControl,maintenancePin,socketView} from './synthetic-maintenance-target.mjs';
import {verifyRemoteStat} from './synthetic-remote-stat.mjs';
import {assertStageCapacity} from './synthetic-maintenance-capacity.mjs';

const root='/opt/sabalanerp', here=path.dirname(fileURLToPath(import.meta.url));
const historicalTarget='e72a3a787cd6da728c258d319057d8b2c5b06574';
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
  const interop={};
  if(program==='python3' && process.env.WSL_INTEROP) {
    const file=process.env.WSL_INTEROP;
    assert.match(file,/^\/run\/WSL\/[0-9]+_interop$/);
    assert.ok(fs.lstatSync(file).isSocket() && fs.realpathSync(file)===file);
    interop.WSL_INTEROP=file;
  }
  const result=execFileSync(program,args,{cwd:root,maxBuffer:16*1024**2,
    env:{...nativeEnvironment,...interop,DEPLOYMENT_QA_REHEARSAL_PLAN_FILE:process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_FILE,
      DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256:process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256},
    stdio:['ignore','pipe','pipe','ignore','ignore','ignore','ignore','ignore','ignore',9]});
  lock();
  return JSON.parse(result);
}

function dependencies(qa,initial,launch,target) {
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
  socketView(qa.postgres);
  const [bridge]=JSON.parse(qa.docker(['network','inspect','sabalanerp_app_network']));
  assert.ok(bridge.Internal && bridge.Id===initial.networkId && bridge.Driver==='bridge');
  assert.deepEqual(Object.keys(bridge.Containers),[qa.postgres.Id]);
  assert.deepEqual(Object.keys(qa.postgres.NetworkSettings.Networks),['sabalanerp_app_network']);
  assert.equal(qa.postgres.RestartCount,0);
  assert.equal(child('python3',['-B','-E','-s','-c',
    'import sys; sys.path.insert(0,sys.argv[1]); import erp_native_release, synthetic_maintenance; '+
    'synthetic_maintenance.InheritedHost().check(); print("true")',here]),true);

  phase='reports';
  const reports=[...raw.matchAll(/^DEPLOYMENT_REPORT_DIR_HOST=([a-zA-Z0-9._/-]+)\r?$/gm)];
  assert.equal(reports.length,1);
  const dir=reports[0][1], stat=fs.lstatSync(dir);
  assert.ok(dir.startsWith('/srv/sabalanerp-qa/') && stat.isDirectory() && stat.uid===0 && !(stat.mode&0o077));
  assert.equal(fs.realpathSync(dir),dir);
  const reserved=['prefix-started.json','prefix-439.json','prefix-acl.json','synthetic-handoff'];
  for(const name of ['active-deployment.jsonl','active-deployment-session.json',...reserved])
    absent(path.join(dir,name));
  absent('/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data/inquiry-retirement.json');
  return {dir,probe:()=>probeSocket(qa,image,input)};
}

function probeSocket(qa,image,input) {
  lock();
  // The only mount is the verified, read-only socket directory. No DB connection.
  phase='socket-probe';
  const probe=String.raw`
    const fs=require('fs'), crypto=require('crypto'), assert=require('assert/strict');
    const {rows,socket,socketDirectory}=JSON.parse(fs.readFileSync(0,'utf8'));
    const dir='/run/sabalan-postgres';
    const mounts=fs.readFileSync('/proc/self/mountinfo','utf8').split('\n').map(s=>s.split(' ')).filter(m=>m[4]===dir);
    assert.equal(mounts.length,1);
    assert.ok(mounts[0][5].split(',').includes('ro'));
    for(const [file,expected] of [[dir,socketDirectory],[dir+'/.s.PGSQL.5432',socket]]) {
      const info=fs.lstatSync(file,{bigint:true});
      assert.ok(file===dir?info.isDirectory():info.isSocket());
      assert.equal(fs.realpathSync(file),file);
      assert.deepEqual([String(info.dev),String(info.ino)],expected);
    }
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
  const view=socketView(qa.postgres);
  assert.equal(qa.docker(['run','--rm','-i','--pull','never','--network','none','--read-only',
    '--cap-drop','ALL','--security-opt','no-new-privileges','--mount',
    'type=bind,source='+view.source+',target=/run/sabalan-postgres,readonly','--entrypoint','/bin/sh',image,
    '-ec','command -v flock >/dev/null && exec node -e "$1"','probe',probe],JSON.stringify({
      rows:input.files,socket:view.socket,socketDirectory:view.socketDirectory})).trim(),'verified');
  assert.deepEqual(socketView(qa.postgres),view);
  lock();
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

// Only single-site assertions are attributed to their source assertion.
// Shared failures retain the exact reporting boundary, never an inferred cause.
function controlFailure(error) {
  const rules=JSON.parse(readPinnedContent(path.join(here,'synthetic-diagnostics.json')));
  const stderr=Buffer.isBuffer(error.stderr)?error.stderr.toString('utf8'):'';
  const matches=[...stderr.matchAll(/^SYNTHETIC_DIAG:([a-z-]+):([A-Z0-9_]{3,90})$/gm)];
  if(matches.length!==1) return;
  const [,script,code]=matches[0];
  if(script==='common' || !Object.hasOwn(rules,script)) return;
  const rule=rules[script];
  if(Object.hasOwn(rule.lines??{},code)) return {code,location:'deployment-synthetic-migrations.ts:'+rule.lines[code]};
  if(code==='CONTROL_CHILD_EXIT' || code==='CONTROL_CHILD_TIMEOUT') {
    const line=script==='retention-host'?313:script==='owned-migrations'?301:282;
    return {code,location:'synthetic_maintenance.py:'+line};
  }
  if(rule.codes.includes(code) || rules.common.includes(code)) return {code,location:rule.location};
}


const paperReports='/srv/sabalanerp-qa/ui-28726f5e99284ac48864cb1d524987e5';
const paperLaunch=paperReports+'/paper-launch.json', paperFreeze=paperReports+'/paper-freeze.json';
const paperOperator='27254c6aa9e17c0a0f61d466190133c2bf1c7ecb70ea2f88a15621a8dfe2489f';
const day='20261227090000_attendance_day_completion', paper='20261227100000_paper_delivery_receipt';
const ledgers={
  548:'dfc1b16c2db61e8a535380c3b9cd707fd7bc3bc40db28470820953790a73eafb',
  555:'6231cc883912d72cf442c92192538d67b9d1a9455020ee11f7956ed9eb6f7f03',
  556:'d800ed4ee218927668218adc39f6a23d78f73525ccb740c51449023a2b449616',
  557:'5e56e9f6b1021e9b1e954a66bb82a0398ae4cc63b8e5e3385bd6f3bdab04057d',
  558:'10c11e96e950fe14640bbadd075ac51dfb1c261cf2bc2d4c01d74766df9b69d6'
};

function paperCustody() {
  lock();
  assert.equal(process.env.WSL_DISTRO_NAME,'sabalan-qa-558-28726f5e9928');
  assert.equal(process.env.WSL_INTEROP,undefined);
  assert.equal(process.env.SABALAN_API_FREEZE_SHA256,undefined);
  assert.equal(process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_FILE,'/srv/sabalanerp-qa/ui-558.json');
  const owner=process.ppid, proc='/proc/'+owner;
  assert.ok(owner>1 && fs.statSync(proc).uid===0);
  const fd=fs.fstatSync(9,{bigint:true});
  const match=/^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+(\d+)\s+([0-9a-f]+:[0-9a-f]+:\d+)\s+0\s+EOF$/m;
  const [ours,theirs]=['/proc/self',proc].map(dir=>fs.readFileSync(dir+'/fdinfo/9','utf8').match(match));
  assert.ok(ours && theirs);
  assert.equal(ours[1],String(owner));
  assert.deepEqual(ours.slice(1),theirs.slice(1));
  assert.ok(ours[2].endsWith(':'+fd.ino));
  const birth=fs.readFileSync(proc+'/stat','utf8').split(') ').at(-1).split(' ')[19];
  assert.match(birth,/^[0-9]+$/);
  const ns=['mnt','net','pid'].map(name=>{
    const ref=fs.readlinkSync('/proc/self/ns/'+name);
    assert.equal(fs.readlinkSync(proc+'/ns/'+name),ref);
    return ref;
  });
  const mounts=fs.readFileSync('/proc/self/mountinfo','utf8').split('\n').filter(row=>row.includes(' - fuse.sshfs '));
  assert.ok(mounts.some(row=>row.split(' ')[4]==='/srv/sabalanerp-qa/remote'));
  return {owner,birth,ns,lock:ours[2],boot:sha(fs.readFileSync('/proc/sys/kernel/random/boot_id')),
    mounts:sha(mounts.sort().join('\n'))};
}

function paperInputs(requestFile,requestSha256) {
  const custody=paperCustody();
  const request=read(requestFile,requestSha256);
  const {initialReviewFile,initialPin,target,image,controlInput,layer,qaPlanSha256}=request;
  assert.deepEqual(request,{format:'sabalan-qa-paper-request/v1',initialReviewFile,initialPin,target,
    image,controlInput,layer,qaPlanSha256,releaseAdmission:false});
  assert.equal(qaPlanSha256,process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256);
  const plan=read(process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_FILE,qaPlanSha256);
  assert.equal(plan.applicationCommit,'c7cc8358d2a742f1d1623508d14060eabdbc0585');
  assert.equal(plan.applicationTree,'b13108d63dc4ddae578943bd429cda4fdd1468b3');
  assert.equal(plan.hostname,'sabalan-qa-558');
  assert.equal(plan.networkNamespace,'sabalanerp-qa');
  assert.equal(plan.networkNamespaceIdentity,custody.ns[1]);
  assert.notEqual(plan.backupHost,plan.productionBackupHost);
  const initial=read(initialReviewFile,initialPin);
  assert.equal(initial.format,'sabalan-qa-prefix-review/v1');
  assert.equal(initial.envFile,'/srv/sabalanerp-qa/ui-558.env');
  assert.equal(initial.witness,'ui');
  assert.equal(initial.operatorSha256,paperOperator);
  assert.equal(pinOperator(),paperOperator);
  assert.equal(initial.qaPlanSha256,qaPlanSha256);
  assert.equal(initial.engineId,plan.engineId);
  assert.match(target,/^[a-f0-9]{40}$/);
  assert.notEqual(target,plan.applicationCommit);
  const launch={format:'sabalan-synthetic-handoff/v1',profile:'paper-558',initialReviewFile,initialPin,target,
    image,controlInput,layer,operatorSha256:maintenancePin(),launcherSha256:source('synthetic-handoff.mjs'),
    windowsSha256:source('synthetic-physical.ps1')};
  const {system,oid,postgresId,engineId,volumeIdentity}=initial;
  const binding={format:'sabalan-qa-paper-freeze/v1',requestFile,requestSha256,initialPin,qaPlanSha256,
    target,image,system,oid,postgresId,engineId,volumeIdentity,custody,releaseAdmission:false};
  return {launch,binding,initial};
}

function empty(qa) {
  assert.equal(qa.sql("BEGIN READ ONLY; SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace; ROLLBACK;"),'0');
}

async function prepare(requestFile,requestSha256) {
  assert.equal(process.argv.length,5);
  assert.equal(process.cwd(),root);
  process.umask(0o077);
  phase='paper-freeze';
  absent(paperLaunch);
  absent(paperFreeze);
  const inputs=paperInputs(requestFile,requestSha256);
  const {launch,binding,initial}=inputs;
  const qa=inspect(initial);
  empty(qa);
  physicalObservation(initial);
  await assertProtectedErpRemoteMount('/srv/sabalanerp-qa/remote',qa.plan.backupHost,true);
  const {dir}=dependencies(qa,initial,launch,launch.target);
  assert.equal(dir,paperReports);
  await assertStageCapacity(qa,initial,dir,launch.image,'current');
  assert.deepEqual(paperInputs(requestFile,requestSha256),inputs);
  empty(inspect(initial));
  const launchSha256=write(paperLaunch,launch);
  const issuedAt=Date.now();
  lock();
  const freezeSha256=write(paperFreeze,{...binding,launchSha256,issuedAt});
  emit({phase:'paper-freeze',launchFile:paperLaunch,launchSha256,freezeSha256,releaseAdmission:false});
}

function paperGate(file,pin,launch,freezePin,beforeClaim) {
  assert.equal(file,paperLaunch);
  const freeze=read(paperFreeze,freezePin);
  const {requestFile,requestSha256,issuedAt}=freeze;
  const expected=paperInputs(requestFile,requestSha256);
  assert.deepEqual(expected.launch,launch);
  assert.deepEqual(freeze,{...expected.binding,launchSha256:pin,issuedAt});
  assert.ok(Number.isSafeInteger(issuedAt) && issuedAt<=Date.now());
  if(beforeClaim) assert.ok(Date.now()-issuedAt<900000);
}

async function run(file,pin) {
  assert.equal(process.argv.length,4);
  assert.equal(process.cwd(),root);
  process.umask(0o077);
  lock();
  const launch=read(file,pin);
  assert.equal(launch.format,'sabalan-synthetic-handoff/v1');
  assert.equal(launch.recovery,undefined);
  const isPaper=launch.profile==='paper-558';
  const target=isPaper?launch.target:historicalTarget;
  const freeze=isPaper?process.env.SABALAN_PAPER_FREEZE_SHA256:process.env.SABALAN_API_FREEZE_SHA256;
  let beforeClaim=true;
  const {initialReviewFile,initialPin,image,controlInput,operatorSha256}=launch;
  const initial=read(initialReviewFile,initialPin);
  assert.equal(initial.format,'sabalan-qa-prefix-review/v1');
  assert.equal(initial.qaPlanSha256,process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256);
  const verify=()=>{
    lock();
    read(file,pin);
    if(isPaper) paperGate(file,pin,launch,freeze,beforeClaim);
    read(initialReviewFile,initialPin);
    assert.equal(pinOperator(),initial.operatorSha256);
    assert.equal(maintenancePin(),operatorSha256);
    assert.equal(source('synthetic-handoff.mjs'),launch.launcherSha256);
    assert.equal(source('synthetic-physical.ps1'),launch.windowsSha256);
  };
  verify();
  phase='dependencies';
  const qaStart=inspect(initial);
  physicalObservation(initial);
  await assertProtectedErpRemoteMount('/srv/sabalanerp-qa/remote',qaStart.plan.backupHost,true);
  const {dir:reports,probe}=dependencies(qaStart,initial,launch,target);
  empty(qaStart);
  phase='preflight';
  await assertStageCapacity(qaStart,initial,reports,image,'current');
  inspect(initial);
  verify();
  probe();
  phase='remote-stat';
  const mount=verifyRemoteStat(qaStart,image,[]);
  verify();
  const dir=path.join(reports,'synthetic-handoff');
  const save=(name,value)=>{
    lock();
    const file=path.join(dir,name+'.json');
    return {file,sha256:write(file,value)};
  };
  if(isPaper) {
    phase='paper-preclaim';
    assert.equal(reports,paperReports);
    physicalObservation(initial);
    empty(inspect(initial));
  } else {
    phase='api-freeze';
    assert.equal(initial.witness,'api');
    assert.match(freeze,digest);
    const verifier=path.join(here,'held_api_freeze.py');
    assert.equal(source('held_api_freeze.py'),read('/srv/sabalanerp-qa/api-admission/review/api-freeze.json',freeze).operatorSha256);
    const verdict=execFileSync('python3',['-IB',verifier,freeze,pin],{cwd:root,encoding:'utf8',
      env:{...nativeEnvironment,WSL_DISTRO_NAME:process.env.WSL_DISTRO_NAME,
        DEPLOYMENT_QA_REHEARSAL_PLAN_FILE:process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_FILE,
        DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256:process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256},
      stdio:['ignore','pipe','pipe','ignore','ignore','ignore','ignore','ignore','ignore',9]});
    assert.equal(verdict,'API_PRECLAIM_VERIFIED '+freeze+'\n');
  }
  verify();
  phase='claim';
  fs.mkdirSync(dir,{mode:0o700});
  beforeClaim=false;
  const claim=save('claim',{...(isPaper?{paperFreeze:freeze}:{apiFreeze:freeze}),launchSha256:pin,initialPin,system:initial.system,oid:initial.oid});
  const prefixFile=path.join(reports,'prefix-439.json');
  phase='initialize';
  const prefix=child(process.execPath,[path.join(here,'erp-edge-qa-initialize.mjs'),initialReviewFile,initialPin]);
  assert.equal(prefix.format,'sabalan-qa-seeded-prefix/v1');
  assert.equal(prefix.releaseAdmission,false);
  const prefixPin=prefix.sha256;
  const proof=read(prefixFile,prefixPin);
  assert.equal(proof.reviewSha256,initialPin);
  assert.equal(proof.completed,439);
  assert.equal(proof.operations,0);
  emit({phase:'prefix',prefixFile,prefixPin,releaseAdmission:false});
  const seen=new Set([initial.physical.sha256]), stages=[];
  const channel=createInterface({input:process.stdin,terminal:false});
  try {
    const lines=channel[Symbol.asyncIterator]();
    const sequence=[['current',548],['accounting',555],['reader',556]];
    if(isPaper) sequence.push(['day',557],['paper',558]);
    for(const [stage,count] of sequence) {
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
      if(stage==='current') {
        phase='remote-readback';
        assert.deepEqual(verifyRemoteStat(qa,image,[operation]),mount);
      }
      phase=stage+'-execute';
      let sealed;
      try {
        sealed=child('python3',['-B',path.join(here,'erp_native_release.py'),'synthetic-stage',review.file,review.sha256]);
      } catch(error) {
        const diagnostic=controlFailure(error);
        if(diagnostic) {
          console.error(JSON.stringify(diagnostic));
          save(stage+'-control-error',diagnostic);
        }
        throw error;
      }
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
      if(isPaper) {
        const ledger=live.sql(`BEGIN READ ONLY;
          SELECT encode(sha256(convert_to(string_agg(migration_name||':'||checksum,chr(10)
              ORDER BY migration_name COLLATE "C"),'UTF8')),'hex')
          FROM public._prisma_migrations; ROLLBACK;`);
        assert.equal(ledger,ledgers[count]);
      }
      if(stage==='reader' || stage==='day' || stage==='paper') {
        const pending=isPaper && stage==='reader'?[day,paper]:stage==='day'?[paper]:[];
        const plan=path.join(reports,operation+'.blue-plan.json');
        assert.deepEqual(JSON.parse(readPinnedContent(plan)),{protectedMigrationPlanVerified:true,pending});
      }
      if(isPaper) verify();
      stages.push({operation,review,seal:save(stage+'-seal',sealed)});
      emit({stage,phase:sealed.phase,verifiedCount:count,releaseAdmission:false});
    }
    if(isPaper) verify();
    const handoff=save('complete',{claim,prefixFile,prefixPin,stages,releaseAdmission:false});
    emit({phase:'handoff',handoff,releaseAdmission:false});
  } finally {channel.close();process.stdin.pause();}
}

try {
  if(process.argv[2]==='--freeze-paper') await prepare(...process.argv.slice(3));
  else await run(...process.argv.slice(2));
}
catch(error) {
  const location=error.stack?.match(/^\s+at .*file:\/\/.*\/(synthetic-(?:handoff|maintenance-target|maintenance-capacity|remote-stat)\.mjs):(\d+):\d+/m);
  const stderr=Buffer.isBuffer(error.stderr)?error.stderr.toString('utf8'):'';
  for(const line of stderr.split('\n')) {
    if(/^(?:SYNTHETIC_TARGET:(?:synthetic-maintenance-(?:target|capacity)\.mjs:\d+|unknown)|NATIVE_EDGE_SOURCE_UNPROVEN (?:erp_native_release|synthetic_maintenance|native_checkpoint|native_advisory|native_host_packages|native_provision|docker_engine_controller)\.py:\d+|SYNTHETIC_CONTROL:(?:synthetic-migrations|control|checkpoint|retention-local):(?:plan|apply|readback|seal|run|prepare|acquire|transition|maintenance-on|heartbeat):(?:socket-bind|engine-create|control-exit))$/.test(line)) console.error(line);
  }
  console.error('SYNTHETIC_HANDOFF_STOPPED:'+phase+':'+(location?location[1]+':'+location[2]:'unknown'));
  process.exitCode=1;
}
