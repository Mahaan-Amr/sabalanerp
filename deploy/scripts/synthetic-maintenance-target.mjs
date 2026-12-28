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
import {assertStageCapacity,controlBytes,paperControl,paperRuntime} from './synthetic-maintenance-capacity.mjs';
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
  const files=['prepare-qa-runtime-control.mjs','erp_native_release.py','synthetic_maintenance.py','synthetic-maintenance-target.mjs',
    'native_checkpoint.py','erp-edge-qa-runtime.mjs','protected-erp-target.mjs',
    'erp-edge-qa-capacity.mjs','prepare-synthetic-control.mjs','synthetic-maintenance-capacity.mjs','backup-retention-host.mjs','synthetic-layer.py','synthetic-prelease.py','synthetic-remote-stat.mjs','synthetic-diagnostics.json'];
  const sources=files.map(name=>name+':'+sha(readPinnedContent(fileURLToPath(new URL(name,import.meta.url)))));
  return sha(sources.join('\n'));
}

const paperReports='/srv/sabalanerp-qa/'+paperControl.generation;
const paperStages=['current','accounting','reader','day','paper'];
const paperCounts=[439,548,555,556,557,558];
const ledgers={
  439:'6af61eefc035a0e625ddffb53a005ea581082bcf47650582539d55fe974bdd60',
  548:'dfc1b16c2db61e8a535380c3b9cd707fd7bc3bc40db28470820953790a73eafb',
  555:'6231cc883912d72cf442c92192538d67b9d1a9455020ee11f7956ed9eb6f7f03',
  556:'d800ed4ee218927668218adc39f6a23d78f73525ccb740c51449023a2b449616',
  557:'5e56e9f6b1021e9b1e954a66bb82a0398ae4cc63b8e5e3385bd6f3bdab04057d',
  558:'10c11e96e950fe14640bbadd075ac51dfb1c261cf2bc2d4c01d74766df9b69d6',
};

function paperClaim(review,claim,proof) {
  assert.equal(proof.witness,'ui');
  assert.equal(review.prefixFile,paperReports+'/prefix-439.json');
  assert.equal(claim.interrupted,undefined);
  assert.equal(review.claim.file,paperReports+'/synthetic-handoff/claim.json');
  const launch=pinned(paperReports+'/paper-launch.json',claim.launchSha256);
  const freeze=pinned(paperReports+'/paper-freeze.json',claim.paperFreeze);
  assert.equal(launch.format,'sabalan-synthetic-handoff/v1');
  assert.equal(launch.profile,'paper-558');
  assert.equal(launch.initialPin,proof.reviewSha256);
  assert.equal(launch.initialReviewFile,review.initialReviewFile);
  if(review.stage==='runtime') {
    assert.equal(launch.operatorSha256,paperRuntime.migrationOperator);
    assert.equal(launch.target,paperControl.target);
    assert.equal(launch.image,paperControl.image);
    assert.equal(launch.controlInput.sha256,paperControl.input);
    assert.equal(launch.layer.sha256,paperControl.layer);
    assert.equal(review.prefixPin,paperRuntime.prefix);
    assert.equal(review.claim.sha256,paperRuntime.claim);
    assert.equal(claim.launchSha256,paperRuntime.launch);
    assert.equal(claim.paperFreeze,paperRuntime.freeze);
    assert.equal(proof.engineId,paperRuntime.engine);
    assert.equal(claim.initialPin,proof.reviewSha256);
    assert.equal(claim.system,proof.system);
    assert.equal(claim.oid,proof.oid);
  } else {
    assert.equal(launch.operatorSha256,review.operatorSha256);
    for(const key of ['target','image','controlInput','layer']) assert.deepEqual(launch[key],review[key]);
  }
  assert.equal(freeze.format,'sabalan-qa-paper-freeze/v1');
  assert.equal(freeze.releaseAdmission,false);
  assert.equal(freeze.launchSha256,claim.launchSha256);
  assert.equal(freeze.initialPin,proof.reviewSha256);
  for(const key of ['qaPlanSha256','system','oid','postgresId','engineId','volumeIdentity']) assert.equal(freeze[key],proof[key]);
  for(const key of ['target','image']) assert.equal(freeze[key],launch[key]);
  return launch;
}

// The runtime controller owns no migration. Read the original five seals and
// their operator reviews again on every observation, including terminal proof.
function verifyPaperHandoff(review,proof,sql) {
  const dir=paperReports+'/synthetic-handoff/';
  const launch=paperClaim(review,pinned(review.claim.file,review.claim.sha256),proof);
  const completed=pinned(dir+'complete.json',paperRuntime.handoff);
  assert.equal(completed.releaseAdmission,false);
  assert.deepEqual(completed.claim,review.claim);
  assert.equal(completed.prefixFile,review.prefixFile);
  assert.equal(completed.prefixPin,review.prefixPin);
  assert.equal(completed.stages.length,paperStages.length);
  const expected=completed.stages.map((entry,i)=>{
    const stage=paperStages[i], operation=entry.operation;
    assert.match(operation,/^deploy-\d{8}T\d{6}Z-[a-f0-9]{16}-release$/);
    assert.notEqual(operation,review.operation);
    assert.equal(entry.review.file,dir+stage+'-review.json');
    assert.equal(entry.seal.file,dir+stage+'-seal.json');
    const prior=pinned(entry.review.file,entry.review.sha256);
    assert.equal(prior.format,'sabalan-synthetic-stage-review/v1');
    assert.equal(prior.operation,operation);
    assert.equal(prior.stage,stage);
    for(const key of ['initialReviewFile','operatorSha256','target','image','controlInput','layer'])
      assert.deepEqual(prior[key],launch[key]);
    for(const key of ['prefixFile','prefixPin','claim']) assert.deepEqual(prior[key],review[key]);
    const {phase,...report}=pinned(entry.seal.file,entry.seal.sha256);
    assert.equal(phase,'SYNTHETIC_MIGRATIONS_VERIFIED');
    assert.match(report.binding,digest);
    assert.deepEqual(report,{stage,verifiedCount:paperCounts[i+1],prefixPin:review.prefixPin,
      reviewPin:entry.review.sha256,binding:report.binding,releaseAdmission:false});
    const binding=JSON.parse(readPinnedContent(root+'/.deploy-state/synthetic-'+operation+'.json',
      report.binding,{privatePlan:true,maximum:4096}));
    for(const key of ['stage','operation','target','image','prefixPin']) assert.equal(binding[key],prior[key]);
    assert.equal(binding.reviewPin,entry.review.sha256);
    assert.equal(binding.blue,paperControl.blue);
    assert.equal(binding.payload,paperControl.payload);
    assert.equal(binding.previous,proof.backendImage);
    assert.equal(binding.postgres,proof.postgresId);
    assert.equal(binding.plan,proof.qaPlanSha256);
    for(const key of ['system','oid','database']) assert.equal(binding[key],proof[key]);
    return {operation,release:operation.slice(7),target:paperControl.target,report};
  });
  assert.equal(new Set(expected.map(x=>x.operation)).size,paperStages.length);
  const actual=JSON.parse(sql(`BEGIN READ ONLY; SELECT coalesce(json_agg(json_build_object(
    'operation',id,'release',"releaseId",'target',"targetCommit",'report',"reportJson")
    ORDER BY "startedAt"),'[]'::json) FROM public.deployment_operations
    WHERE phase='SYNTHETIC_MIGRATIONS_VERIFIED' AND "completedAt" IS NOT NULL AND "activeKey" IS NULL;
    ROLLBACK;`));
  assert.deepEqual(actual,expected);
}

export function inspectControl(qa,review) {
  const {image,target}=review;
  const {docker,plan}=qa;
  const proof={applicationCommit:plan.applicationCommit,backendImage:qa.backendImage};
  assert.notEqual(image,qa.backendImage);
  assert.notEqual(target,plan.applicationCommit);
  // Bind these only after independent inspection of the fresh offline build.
  const paper=plan.applicationCommit===paperControl.blue;
  const profile=review.stage==='runtime'?paperRuntime:paperControl;
  if(paper) {
    assert.match(profile.target,/^[a-f0-9]{40}$/);
    assert.equal(target,profile.target);
    assert.equal(image,profile.image);
    assert.equal(review.controlInput.sha256,profile.input);
    assert.equal(review.layer.sha256,profile.layer);
    assert.match(profile.payload,digest);
  }
  let build;
  if(review.stage==='runtime') {
    build=pinned(review.buildFile,process.env.SABALAN_QA_ACL_BUILD_SHA256);
    assert.ok(build.format==='qa-runtime-build/v1' && build.releaseAdmission===false && build.reviewed===true);
    assert.equal(build.operator,maintenancePin());
    assert.equal(build.image,image);
    assert.equal(target,paper?paperRuntime.target:'cf716d5dfdf5d8e040cd33af98de490115e0ebcb');
    assert.equal(build.target,target);
    assert.equal(build.payload,paper?paperRuntime.payload:'50291996a95edd337a089ee431726f5e9158aa3c2be7522ac3bbc64b2e373fb1');
    assert.equal(build.engine,plan.engineId);
    assert.equal(build.plan,process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256);
    assert.equal(build.prefix,review.prefixPin);
    assert.equal(build.claim,review.claim.sha256);
    assert.equal(build.operation,review.operation);
    assert.equal(build.input,review.controlInput.sha256);
    assert.equal(build.layer,review.layer.sha256);
    assert.match(build.payload,digest);
    assert.equal(build.rawBytes,paper?paperRuntime.rawBytes:409088);
    assert.equal(build.rawBytes,review.rawBytes);
    assert.match(build.generation,/^(ui|api)-[a-f0-9]{32}$/);
    assert.match(build.freeze,digest);
    if(paper) {
      assert.equal(review.buildFile,paperReports+'/runtime-build.json');
      assert.equal(build.generation,paperControl.generation);
      for(const key of ['engine','freeze','handoff','prefix','claim']) assert.equal(build[key],paperRuntime[key]);
      assert.notEqual(target,paperControl.target);
      assert.notEqual(image,paperControl.image);
    } else if(build.generation.startsWith('ui-')) {
      assert.equal(build.generation,'ui-9a9bac9b5b2740488a7a0c3dcd03832f');
      assert.equal(build.engine,'7cadb6b8-bed9-4603-9856-17fed9f6b1dc');
      assert.equal(build.freeze,'bb26cec71bc816990c01078b900262de3c55d1c9d0bc77ffe98139b87dc7e11f');
    } else {
      assert.notEqual(build.engine,'7cadb6b8-bed9-4603-9856-17fed9f6b1dc');
      // No inherited UI mandate for a future API worker.
      assert.fail('API_GENERATION_REQUIRES_SEPARATE_REVIEW');
    }
    assert.ok(review.prefixFile.startsWith('/srv/sabalanerp-qa/'+build.generation+'/'));
  } else if(!paper) {
    assert.equal(image,'sha256:36b4d228ceccb0f1adee4c564847bfc8e6ed1342a726655b23499ce80235b5cd','Fresh control image has not been admitted');
    assert.equal(review.controlInput.sha256,'049bf67167a0b67b663869124e26ceccb5e8da2be17cdeaf7385640823ed172c','Fresh control input has not been admitted');
    assert.equal(target,'e72a3a787cd6da728c258d319057d8b2c5b06574');
  }
  const rawBytes=controlBytes(plan.applicationCommit,review.stage,image,review);
  const extended=paper || !!build;
  const [control]=JSON.parse(docker(['image','inspect',image]));
  const input=pinned(review.controlInput.file,review.controlInput.sha256);
  assert.equal(input.format,'sabalan-synthetic-control-input/v1');
  assert.equal(input.target,target);
  assert.equal(input.blue,proof.applicationCommit);
  assert.equal(input.image,proof.backendImage);
  assert.equal(input.releaseAdmission,false);
  assert.equal(input.files.length,extended?12:10);
  assert.equal(input.payloadSha256,paper?profile.payload:build?.payload??'ba22f06c6b670f8af2c8595ff31f2c855131fab17af3f4351b655e29ad00c355');
  assert.equal(sha(JSON.stringify(input.files)),input.payloadSha256);
  const [blue]=JSON.parse(docker(['image','inspect',proof.backendImage]));
  assert.equal(blue.Id,proof.backendImage);
  assert.equal(control.Id,image);
  if(extended) {
    assert.equal(blue.RootFS.Layers.length,48);
    assert.equal(input.payloadBytes,paper?profile.payloadBytes:396783);
    assert.equal(input.typescript,'5.9.2');
  }
  assert.deepEqual(control.Config.Entrypoint,['/bin/false']);
  assert.equal(control.Config.Labels['io.sabalan.synthetic.blue'],proof.backendImage);
  assert.equal(control.Config.Labels['io.sabalan.synthetic.payload'],input.payloadSha256);
  assert.equal(control.Config.Labels['io.sabalan.performance.source-hash'],input.sourceHash);
  assert.equal(control.RootFS.Layers.length,blue.RootFS.Layers.length+1);
  assert.deepEqual(control.RootFS.Layers.slice(0,-1),blue.RootFS.Layers);
  // Engine Size can be compressed. The installed diffID commits to the raw tar.
  assert.match(review.layer.sha256,digest);
  const bytes=qaPrivateFile(review.layer.file,review.layer.sha256,1024**2);
  const raw=bytes[0]===31 && bytes[1]===139 ? gunzipSync(bytes,{maxOutputLength:rawBytes}) : bytes;
  assert.equal('sha256:'+sha(raw),control.RootFS.Layers.at(-1));
  const measured=JSON.parse(execFileSync('python3',['-I','-B',fileURLToPath(new URL('./synthetic-layer.py',import.meta.url)),
    JSON.stringify(input.files),...(extended?[String(rawBytes)]:[])],{input:raw,env:nativeEnvironment,stdio:['pipe','pipe','pipe'],timeout:10000}));
  assert.deepEqual(measured,{layerBytes:rawBytes,payloadBytes:input.payloadBytes,files:extended?12:10});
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

export function socketView(pg) {
  assert.match(pg.Id,digest);
  assert.ok(Number.isSafeInteger(pg.State.Pid) && pg.State.Pid>1 && pg.State.Running);
  const source='/var/lib/docker/rootfs/overlayfs/'+pg.Id+'/run/postgresql';
  const proc='/proc/'+pg.State.Pid+'/root/run/postgresql';
  assert.equal(fs.realpathSync(source),source);
  const identity=(file,directory)=>{
    const info=fs.lstatSync(file,{bigint:true});
    assert.ok(directory?info.isDirectory():info.isSocket());
    return [String(info.dev),String(info.ino)];
  };
  const measure=dir=>({socketDirectory:identity(dir,true),socket:identity(dir+'/.s.PGSQL.5432',false)});
  const view=measure(proc);
  assert.deepEqual(measure(source),view);
  return {source,...view};
}

// Private read-only path. Only the two pinned historical identities can be inspected.
const interrupted=Symbol('interrupted'), stoppedPlan=Symbol('stoppedPlan');
async function observe(reviewFile,reviewPin,mode,inspection) {
  assertProtectedLock(root);
  assert.ok(['identity','grant','checkpoint','check','sealed','restored'].includes(mode));
  const review=pinned(reviewFile,reviewPin);
  assert.equal(review.format,'sabalan-synthetic-stage-review/v1');
  const historical=inspection===interrupted || inspection===stoppedPlan;
  const expected=inspection===interrupted?'8df20183247be6f92ba4aef136dca5b243cb8aaf3e4a7b3581bfe176539ae060':
    inspection===stoppedPlan?priorOperator:maintenancePin();
  assert.equal(expected,review.operatorSha256);
  const {stage,operation,target,image,prefixFile,prefixPin}=review;
  const claim=pinned(review.claim.file,review.claim.sha256);
  if(stage==='runtime') assert.ok(!claim.interrupted && !historical);
  if(claim.interrupted) {
    sameCustody();
    assert.equal(claim.interrupted.identityPin,identityPin);
    assert.equal(claim.interrupted.stopPin,stopPin);
    assert.notEqual(operation,failedOperation);
    assert.notEqual(claim.interrupted.previousPhysical,review.physical.sha256);
    assert.equal(failedBinding().prefixPin,prefixPin);
    if(!historical) {
      assert.equal(claim.interrupted.planReceipt,planReceipt);
      assert.equal(claim.interrupted.planIdentity,planIdentity);
      assert.notEqual(operation,planOperation);
      assert.notEqual(review.physical.sha256,claim.interrupted.planPhysical);
      assert.equal(planBinding().prefixPin,prefixPin);
      if(stage==='current' && mode==='identity') assertIdleRuntimeLock();
    }
  }
  const witness=pinned(review.capacity.witness.file,review.capacity.witness.sha256);

  assert.equal(witness.physicalSha256,review.physical.sha256);
  assert.ok(witness.sufficient && !witness.estimate);
  for(const key of ['local','remote','forecast']) {
    const row=pinned(review.capacity[key].file,review.capacity[key].sha256);
    assert.ok(row.ok && row.sufficient);
  }

  assert.match(operation,/^deploy-\d{8}T\d{6}Z-[a-f0-9]{16}-release$/);
  assert.match(target,/^[a-f0-9]{40}$/);
  assert.match(image,/^sha256:[a-f0-9]{64}$/);
  const proof=pinned(prefixFile,prefixPin);
  const paper=proof.applicationCommit===paperControl.blue;
  if(paper) {
    assert.ok(!historical && (stage==='runtime' || paperStages.includes(stage)));
    if(stage!=='runtime') paperClaim(review,claim,proof);
  } else {
    assert.ok(['current','accounting','reader','runtime'].includes(stage));
  }
  assert.equal(witness.rawControlLayerBytes,controlBytes(proof.applicationCommit,stage,image,review));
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
  if(stage==='runtime') assert.equal(proof.witness,'ui');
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
  if(paper && stage==='runtime') verifyPaperHandoff(review,proof,sql);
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
  const index=stage==='runtime'?paperStages.length:paperStages.indexOf(stage);
  const count=paper?paperCounts[index]:{current:439,accounting:548,reader:555,runtime:556}[stage];
  const live=JSON.parse(sql(`BEGIN READ ONLY;
    SELECT json_build_object('system',(pg_control_system()).system_identifier::text,'oid',oid::text,
      'owner',session_user,'count',(SELECT count(*) FROM public._prisma_migrations),
      'valid',(SELECT bool_and(finished_at IS NOT NULL AND rolled_back_at IS NULL AND checksum IS NOT NULL) FROM public._prisma_migrations),
      'ledger',(SELECT encode(sha256(convert_to(string_agg(migration_name||':'||checksum,chr(10)
        ORDER BY migration_name COLLATE "C"),'UTF8')),'hex') FROM public._prisma_migrations),
      'sealed',EXISTS(SELECT FROM public.deployment_operations WHERE id='${operation}' AND "targetCommit"='${target}'
        AND phase='SYNTHETIC_MIGRATIONS_VERIFIED' AND "completedAt" IS NOT NULL AND "activeKey" IS NULL
        AND "reportJson"->>'prefixPin'='${prefixPin}' AND "reportJson"->>'reviewPin'='${reviewPin}'
        AND "reportJson"->>'stage'='${stage}' AND "reportJson"->'releaseAdmission'='false'::jsonb),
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
  if(paper) {
    assert.ok(live.count===count || (mode==='check' && stage!=='runtime' && live.count===paperCounts[index+1]));
    assert.equal(live.ledger,ledgers[live.count]);
    if(live.sealed) {
      assert.equal(live.count,paperCounts[index+1]);
      assert.equal(live.operations,index+1);
      assert.equal(live.active,0);
    }
    if(live.count===paperCounts[index+1] && ['reader','day','paper'].includes(stage)) {
      const receipt=JSON.parse(sql(`BEGIN READ ONLY; SELECT json_build_object(
        'id',logs::jsonb->>'deploymentId','release',logs::jsonb->>'releaseId',
        'sql',logs::jsonb->>'sqlSha256' = checksum,'steps',applied_steps_count,
        'format',logs::jsonb->>'format','database',logs::jsonb->'catalogDatabase')
        FROM public._prisma_migrations ORDER BY migration_name COLLATE "C" DESC LIMIT 1; ROLLBACK;`));
      assert.deepEqual(receipt,{id:operation,release:operation.slice(7),sql:true,steps:1,
        format:'sabalan-protected-current-release/v2',
        database:{name:erpQaDatabase,oid:proof.oid,systemIdentifier:proof.system}});
    }
  }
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
    const prior=paper?paperStages.slice(0,index):{current:[],accounting:['current'],reader:['current','accounting'],runtime:['current','accounting','reader']}[stage];
    assert.equal(live.operations,prior.length);
    if(prior.length) {
      const completed=JSON.parse(sql(`BEGIN READ ONLY; SELECT coalesce(json_agg(json_build_object(
        'stage',"reportJson"->>'stage','pin',"reportJson"->>'prefixPin','target',"targetCommit")
        ORDER BY "startedAt"),'[]'::json) FROM public.deployment_operations
        WHERE phase='SYNTHETIC_MIGRATIONS_VERIFIED' AND "completedAt" IS NOT NULL AND "activeKey" IS NULL;
        ROLLBACK;`));
      const migrationTarget=stage==='runtime'
        ? (paper?paperControl.target:'e72a3a787cd6da728c258d319057d8b2c5b06574')
        : target;
      assert.deepEqual(completed,prior.map(previous=>({stage:previous,pin:prefixPin,target:migrationTarget})));
    }
    if(!historical) {
      const capacity=await assertStageCapacity(qa,{...initial,physical:review.physical,rawBytes:review.rawBytes},dir,image,stage);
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
  }
  const delivery=sha(JSON.stringify([proof.qaPlanSha256,prefixPin,pg.Id,pg.State.StartedAt,bridge.Id,proof.volumeIdentity]));
  const binding={format:'sabalan-synthetic-maintenance/v1',stage,operation,target,image,previous:qa.backendImage,
    system:live.system,oid:live.oid,database:erpQaDatabase,owner:live.owner,plan:proof.qaPlanSha256,
    postgres:pg.Id,blue:plan.applicationCommit,delivery,prefixPin,reviewPin,payload:input.payloadSha256};
  const {socket,socketDirectory}=socketView(pg);
  binding.socket=socket;
  if(historical) {
    assert.equal(stage,'current');
    assert.equal(mode,'identity');
    assert.equal(operation,inspection===stoppedPlan?planOperation:failedOperation);
    assert.equal(pg.State.Pid,62014);
    assert.deepEqual(socketDirectory,['187','528107']);
    assert.deepEqual(binding,inspection===stoppedPlan?planBinding():failedBinding());
    assert.equal(sql(`BEGIN READ ONLY; SELECT count(*) FROM pg_locks WHERE locktype='advisory'; ROLLBACK;`),'0');
    assert.equal(sql(`BEGIN READ ONLY; SELECT count(*) FROM pg_stat_activity
      WHERE application_name LIKE 'sabalan-lock-%'; ROLLBACK;`),'0');
    assert.equal(docker(['ps','-aq','--no-trunc','--filter','ancestor='+image]).trim(),'');
    assertProtectedLock(root);
    return;
  }
  const result={binding,dir,postgresPid:pg.State.Pid,socket,socketDirectory};
  if(paper) Object.assign(result,{count:live.count,sealed:live.sealed});
  if(mode==='sealed'||mode==='restored') {
    assert.equal(stage,'runtime');
    assert.equal(live.operations,paper?6:4);
    assert.equal(live.active,0);
    const terminal=mode==='sealed'?'SYNTHETIC_RUNTIME_VERIFIED':'SYNTHETIC_RUNTIME_RESTORED';
    const terminalResult=JSON.parse(sql(`BEGIN READ ONLY;
      SELECT json_build_object('phase',phase,'proof',"reportJson",'checkpoint',"checkpointJson"->>'checksum')
        FROM public.deployment_operations WHERE id='${operation}' AND "targetCommit"='${target}'
        AND "completedAt" IS NOT NULL AND "activeKey" IS NULL AND phase='${terminal}';
      ROLLBACK;`));
    assert.equal(terminalResult.phase,terminal);
    assert.equal(terminalResult.proof.syntheticRuntime.operation,operation);
    assert.equal(terminalResult.proof.syntheticRuntime.releaseAdmission,false);
    assert.equal(!!terminalResult.proof.syntheticRuntimeRestore,mode==='restored');
    result.terminal=terminalResult;
  }
  if(stage==='runtime' && mode==='check') {
    assert.equal(live.count,paper?558:556);
    assert.ok((paper?[5,6]:[3,4]).includes(live.operations));
  }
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
const failedOperation='deploy-20261224T125711Z-50766431b61164e1-release';
const identityPin='b3eeadb852fb14694b317650a21deb384388f9ffc1b795728127879744fd5a5d';
const stopPin='f4d8bf35d51f5c158155f09be755713cdaa5d239c6482dc84f029cc21789ac16';

function failedBinding() {
  const identity=path.join(root,'.deploy-state','synthetic-'+failedOperation+'.json');
  return JSON.parse(readPinnedContent(identity,identityPin,{privatePlan:true,maximum:65536}));
}

const uiRoot='/srv/sabalanerp-qa/ui-64cb7491bd874964ab705bfaed0c321c';
const failedContainer='53d8c95e712b65c7988262986b01ce54aa2ca6a3fab8555df795ecbfa297e9d5';
const postgresId='9f3822ff72bf13fd42ff2a6695d990ff18cba1ec73e6b2291ef88ae3b649ccc6';

function verifyIncident(old,review) {
  const custody=uiRoot+'/synthetic/fd9/';
  const incident=custody+'stop-review/';
  const receipt=pinned(incident+'receipt.json',stopPin);
  assert.equal(receipt.format,'qa-private-current-stop/v1');
  const pins={
    review:'e8c63ef495f28ebc75088bef46fcefd10fb7224d0479efb9a49455ba71a165a7',
    claim:'1a801414229b7aeeff10f955f809e86551dea470405c80318ca9e9f49df9ba2d',
    prefix:'bc6184600b9af7d64321b05290e5b55dbe6ffaf4fc928bef6704778639003ea7',
    binding:identityPin,
    daemon:'70bf59d5460d2fa2e5e097d0823e3bbb7a015107da4bf07d58a09a4564e70e55',
    events:'26c256054f35b9798a8895f5166e16fe1f48f18499ebae4c1de7c8fe08cf0fc2',
    stderr:'49e6b5a2e54540b89ae06a7686a9bff7c68c88f8ad2e64f9938044c068c2bf15',
    exit:'dc6a1cc04f6ef8742a503c7797a0d370421fe2e1254c8df75d06bfca88e13b75'
  };
  assert.deepEqual(receipt.pins,pins);
  assert.equal(old.reviewPin,pins.review);
  assert.equal(review.claim.sha256,pins.claim);
  assert.equal(old.prefixPin,pins.prefix);
  assert.equal(receipt.controlContainer,failedContainer);
  assert.equal(receipt.operation,failedOperation);
  assert.equal(receipt.code,'OCI_BIND_EINVAL');
  assert.equal(receipt.completed,439);
  assert.equal(receipt.operations,0);
  assert.equal(receipt.advisoryLocks,0);
  assert.equal(receipt.FD9,true);
  assert.equal(receipt.releaseAdmission,false);
  assert.equal(old.postgres,postgresId);
  assert.equal(receipt.original,'/proc/62014/root/run/postgresql');
  assert.equal(receipt.equivalent,'/var/lib/docker/rootfs/overlayfs/'+postgresId+'/run/postgresql');
  assert.deepEqual([receipt.device,receipt.inode],['187','528107']);
  assert.deepEqual(receipt.socket,['187','157591']);
  assert.deepEqual(receipt.socket,old.socket);
  const owner=pinned(custody+'owner.json','b2f58da0eea70b77bd09fd8cbe2a82fa885e88045875bc2ce13f19559afb6914');
  assert.equal(String(owner.pid),'70336');
  assert.equal(String(owner.birth),'1551932');
  pinned(uiRoot+'/private-cgroup2/daemon.json','7c53150bfb9da3e7193aa135cab33e6803f441c0fb87e6cef361298863fd271d');
  pinned(uiRoot+'/upload.json','2eba0478fd6ff9fac2b84c725ca0b11cdbe3c459a20514e006df5fa002754ce7');
  const exit=pinned(custody+'exit.json',pins.exit);
  assert.equal(exit.code,1);
  assert.equal(exit.lock,true);
  const stderr=custody+'launcher.stderr';
  assert.equal(fs.lstatSync(stderr).mode&0o777,0o600);
  assert.ok(readPinnedContent(stderr,pins.stderr).toString().includes('SYNTHETIC_HANDOFF_STOPPED:current-execute'));
  const events=qaPrivateFile(incident+'events',pins.events,16*1024**2).toString().trim().split('\n');
  assert.equal(events.length,39);
  const trace=[];
  for(const line of events) {
    const row=JSON.parse(line);
    if(row.Actor.ID===failedContainer) {
      assert.equal(row.Type,'container');
      trace.push([row.Action,line.match(/"timeNano"\s*:\s*(\d{19})\b/)[1]]);
    }
  }
  assert.deepEqual(trace,[['create','1798117077517380144'],['attach','1798117077519935905'],['destroy','1798117077632151157']]);
  assert.deepEqual(receipt.actions,trace.map(([action])=>action));
  const log=qaPrivateFile(incident+'daemon-log',pins.daemon,128*1024**2).toString();
  assert.ok(log.includes(failedContainer) && log.includes('OCI runtime create failed')
    && log.includes('invalid argument') && log.includes(receipt.original));
}

export function sameCustody() {
  assertProtectedLock(root);
  const proc='/proc/70336';
  assert.equal(fs.statSync(proc).uid,0);
  assert.equal(fs.readFileSync(proc+'/comm','utf8').trim(),'python3');
  assert.match(fs.readFileSync(proc+'/fdinfo/9','utf8'),/^mnt_id:\s+830$/m);
  assert.equal(fs.readFileSync('/proc/58705/stat','utf8').split(') ').at(-1).split(' ')[19],'1464667');
  for(const [pid,mnt,net] of [['70336',4026532848,4026531833],['58705',4026532942,4026532866],['self',4026532942,4026532866]]) {
    for(const [type,ino] of Object.entries({mnt,net,pid:4026532850}))
      assert.equal(fs.statSync('/proc/'+pid+'/ns/'+type).ino,ino);
  }
  assert.equal(fs.readFileSync(proc+'/stat','utf8').split(') ').at(-1).split(' ')[19],'1551932');
  const held=/^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+70336\s+07:02:156487\s+0\s+EOF$/m;
  for(const owner of [proc,'/proc/self']) assert.match(fs.readFileSync(owner+'/fdinfo/9','utf8'),held);
}

const priorOperator='9b7520e301ea9b09f3b85ec58617777a54c12634acccc61f0d57822a54c6f83e';
const planReceipt='5102ec57054fd3219d20879449683e9cd1b169963d9b08df614d4c7a64089d3a';
const planOperation='deploy-20261224T130756Z-696bfdc7a5133b65-release';
const planIdentity='9192a64f2e2f0ba0265f8804556ad7494dc5cdb15ec3b8bb68c9c019b7b9c132';
const planAccess='2a38fb99ef3f30f231657cc1507ac40dbc3538d635ecf16ec18646bd68d10d1e';
const planContainer='dafea84909cd1e7102613ba37c253ae3a906acc130677a6804d1515f168f280c';

function planBinding() {
  const identity=path.join(root,'.deploy-state','synthetic-'+planOperation+'.json');
  return JSON.parse(readPinnedContent(identity,planIdentity,{privatePlan:true,maximum:4096}));
}

function assertIdleRuntimeLock() {
  // Never open, replace, acquire or truncate the preserved runtime lock.
  const file='/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data/deployment-runtime-control.lock';
  const measure=()=>{
    assert.equal(fs.realpathSync(file),file);
    const info=fs.lstatSync(file,{bigint:true});
    assert.ok(info.isFile() && info.uid===0n && info.nlink===1n && info.size===0n && (info.mode&0o7777n)===0o600n);
    assert.equal(info.dev,1794n);
    assert.equal(info.ino,158224n);
    return [info.ctimeNs,info.mtimeNs];
  };
  const before=measure();
  const locks=fs.readFileSync('/proc/locks','utf8');
  assert.match(locks,/\bFLOCK\s+ADVISORY\s+WRITE\s+70336\s+0*7:0*2:156487\b/);
  assert.doesNotMatch(locks,/\b0*7:0*2:158224\b/);
  assert.deepEqual(measure(),before);
}

async function inspectPlanStop(launch,reports,previous,expected) {
  const channel=uiRoot+'/synthetic/prelease-channel/';
  const receipt=pinned(channel+'stop-review/receipt.json',planReceipt);
  assert.equal(receipt.format,'qa-private-plan-stop/v1');
  for(const [key,value] of Object.entries({operation:planOperation,phase:'current-execute',
    command:'synthetic-migrations --plan',exitCode:1,completed:439,operations:0,advisoryLocks:0,
    FD9:true,releaseAdmission:false,controlContainer:planContainer})) assert.equal(receipt[key],value);
  assert.deepEqual(receipt.runtimeLock,{inode:'158224',bytes:0,held:false});
  const pins=receipt.pins;
  assert.equal(pins.previous,stopPin);
  assert.equal(pins.binding,planIdentity);
  assert.equal(pins.launch,'6fcfa115f123cabba6d4e1055abefb87325c9bfcb2ca758e442a3be59ed06d2a');
  assert.equal(pins.claim,'a063df953b46b176263c68a133f96153edf151a463deb340ffd017266f7e9207');
  assert.equal(pins.events,'8b6440e01e321e398b57781f1e5f7e579250ecff5792490e169eb3d1a4ad32eb');
  assert.equal(pins.stderr,'6fa8edba849094fcf7b0cd0ddee969030c64bb75c489d842d353b6ba32ec760a');
  const stderr=channel+'launcher.stderr';
  assert.equal(fs.lstatSync(stderr).mode&0o777,0o600);
  const text=readPinnedContent(stderr,pins.stderr).toString();
  assert.ok(text.includes('SYNTHETIC_CONTROL:synthetic-migrations:plan:control-exit')
    && text.includes('SYNTHETIC_HANDOFF_STOPPED:current-execute'));
  pinned(channel+'exit.json',pins.exit);
  pinned(channel+'plan-access-stop.json',planAccess);
  const events=qaPrivateFile(channel+'stop-review/events',pins.events,16*1024**2).toString().trim().split('\n');
  assert.equal(events.length,50);
  const actions=[];
  for(const line of events) {
    const row=JSON.parse(line);
    if(row.Actor.ID!==planContainer) continue;
    assert.equal(row.Type,'container');
    if(row.Action==='die') assert.equal(String(row.Actor.Attributes.exitCode),'1');
    actions.push({action:row.Action,timeNano:line.match(/"timeNano"\s*:\s*(\d{19})\b/)[1]});
  }
  assert.deepEqual(actions,receipt.actions);
  assert.deepEqual(actions.map(row=>row.action),['create','attach','start','die','destroy']);
  const prior=pinned(reports+'/launch-prelease.json',pins.launch);
  assert.equal(prior.format,'sabalan-synthetic-prelease/v1');
  assert.equal(prior.operatorSha256,priorOperator);
  assert.equal(prior.recovery,failedOperation);
  assert.equal(prior.launcherSha256,'513fbc4db036835f9b02dc2d5fe91309710d449fb88c307c4c9114f6a4ba83d0');
  for(const key of ['initialReviewFile','initialPin','image','target','controlInput','layer','windowsSha256'])
    assert.deepEqual(launch[key],prior[key]);
  const dir=reports+'/synthetic-prelease';
  assert.deepEqual(fs.readdirSync(dir).sort(),expected.map(x=>x+'.json').sort());
  const claim=pinned(dir+'/claim.json',pins.claim);
  assert.equal(claim.launchSha256,pins.launch);
  assert.deepEqual(claim.interrupted,previous);
  const binding=planBinding();
  assert.equal(binding.reviewPin,pins.review);
  assert.equal(binding.operation,planOperation);
  const file=dir+'/current-review.json';
  const review=pinned(file,pins.review);
  assert.deepEqual(review.claim,{file:dir+'/claim.json',sha256:pins.claim});
  assert.deepEqual(review.physical,{file:dir+'/current-physical.json',sha256:pins.physical});
  const physical=pinned(review.physical.file,pins.physical);
  assert.equal(physical.qaPlanSha256,binding.plan);
  assert.equal(physical.witness,'ui');
  assert.equal(physical.sufficient,true);
  assert.notEqual(pins.physical,previous.previousPhysical);
  assert.equal(review.prefixPin,previous.prefixPin);
  assert.equal(review.prefixFile,reports+'/prefix-439.json');
  for(const key of ['initialReviewFile','image','target','controlInput','layer'])
    assert.deepEqual(review[key],prior[key]);
  assert.ok(!fs.readdirSync(reports).some(name=>name.includes(planOperation)));
  assert.equal(fs.lstatSync(path.join(root,'.deploy-state','native-accounting-grant-'+planOperation+'.json'),
    {throwIfNoEntry:false}),undefined);
  await observe(file,pins.review,'identity',stoppedPlan);
  assertIdleRuntimeLock();
  return {planReceipt,planIdentity,planAccess,planClaim:pins.claim,planReview:pins.review,planPhysical:pins.physical};
}

export async function inspectInterrupted(launch,reports) {
  sameCustody();
  assert.equal(reports,uiRoot+'/synthetic/reports');
  const priorLaunchFile=reports+'/launch-ui.json';
  const old=failedBinding();
  assert.equal(old.operation,failedOperation);
  const directory=path.join(reports,'synthetic-handoff');
  const file=path.join(directory,'current-review.json');
  const review=pinned(file,old.reviewPin);
  verifyIncident(old,review);
  assert.equal(review.claim.file,path.join(directory,'claim.json'));
  const claim=pinned(review.claim.file,review.claim.sha256);
  const prior=pinned(priorLaunchFile,claim.launchSha256);
  assert.equal(prior.format,'sabalan-synthetic-handoff/v1');
  assert.equal(prior.launcherSha256,'870842f127a225beae41aec512ce7b7e6d00713fc7565d6b6a02b0a185ad9f15');
  assert.equal(prior.operatorSha256,review.operatorSha256);
  for(const key of ['initialReviewFile','initialPin','image','target','controlInput','layer','windowsSha256'])
    assert.deepEqual(launch[key],prior[key]);
  for(const key of ['initialReviewFile','image','target','controlInput','layer'])
    assert.deepEqual(review[key],prior[key]);
  assert.equal(review.prefixFile,path.join(reports,'prefix-439.json'));
  assert.equal(review.prefixPin,old.prefixPin);
  assert.equal(review.physical.file,path.join(directory,'current-physical.json'));
  const previous=pinned(review.physical.file,review.physical.sha256);
  assert.equal(previous.qaPlanSha256,old.plan);
  assert.equal(previous.sufficient,true);
  assert.equal(previous.witness,'ui');
  const expected=['claim','current-review','current-physical','current-local','current-forecast','current-remote','current-witness'];
  assert.deepEqual(fs.readdirSync(directory).sort(),expected.map(x=>x+'.json').sort());
  const coord='/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data';
  assertIdleRuntimeLock();
  for(const item of ['deployment-maintenance.json','deployment-checkpoint.json',
    'inquiry-retirement.json','pending-restore.json','runtime-recovery-closed.json','customer-allocation-active-retention.json'])
    assert.equal(fs.lstatSync(path.join(coord,item),{throwIfNoEntry:false}),undefined);
  for(const name of ['active-deployment-session.json','active-deployment.jsonl'])
    assert.equal(fs.lstatSync(path.join(reports,name),{throwIfNoEntry:false}),undefined);
  assert.ok(!fs.readdirSync(reports).some(name=>name.includes(failedOperation)));
  assert.equal(fs.lstatSync(path.join(root,'.deploy-state','native-accounting-grant-'+failedOperation+'.json'),
    {throwIfNoEntry:false}),undefined);
  await observe(file,old.reviewPin,'identity',interrupted);
  sameCustody();
  const previousClaim={prefixPin:old.prefixPin,previousPhysical:review.physical.sha256,identityPin,stopPin,
    previousReview:old.reviewPin,previousClaim:review.claim.sha256};
  const second=await inspectPlanStop(launch,reports,previousClaim,expected);
  sameCustody();
  return {...previousClaim,...second};
}

// Produce a review under the original FD9. No database or controller mutation.
async function prepareRuntime(file,pin) {
  assertProtectedLock(root);
  const review=pinned(file,pin);
  assert.equal(review.format,'sabalan-synthetic-stage-review/v1');
  assert.equal(review.operatorSha256,maintenancePin());
  assert.equal(review.stage,'runtime');
  assert.notEqual(review.target,paperControl.target,'PAPER_ACL_REQUIRES_SEPARATE_CONTROL_REVIEW');
  assert.match(review.operation,/^deploy-\d{8}T\d{6}Z-[a-f0-9]{16}-release$/);
  assert.equal(review.capacity,undefined);
  const prefix=pinned(review.prefixFile,review.prefixPin);
  const initial=pinned(review.initialReviewFile,prefix.reviewSha256);
  const qa=observeQaSeedPrefix(root,initial.envFile,true);
  assert.equal(qa.postgres.Id,initial.postgresId);
  assert.equal(qa.identity.systemIdentifier,initial.system);
  inspectControl(qa,review);
  if(qa.plan.applicationCommit===paperControl.blue) {
    assert.equal(prefix.applicationCommit,paperControl.blue);
    assert.equal(prefix.engineId,qa.plan.engineId);
    assert.equal(prefix.postgresId,qa.postgres.Id);
    assert.equal(prefix.backendImage,qa.backendImage);
    assert.equal(prefix.system,qa.identity.systemIdentifier);
    assert.equal(prefix.qaPlanSha256,qa.target.qaPlanSha256);
    verifyPaperHandoff(review,prefix,qa.sql);
    const ready=JSON.parse(qa.sql(`BEGIN READ ONLY; SELECT json_build_object(
      'ops',(SELECT count(*) FROM public.deployment_operations),
      'oid',(SELECT oid::text FROM pg_database WHERE datname=current_database()),
      'valid',count(*)=558 AND count(DISTINCT migration_name)=558 AND
        bool_and(finished_at IS NOT NULL AND rolled_back_at IS NULL AND checksum IS NOT NULL),
      'ledger',encode(sha256(convert_to(string_agg(migration_name||':'||checksum,chr(10)
        ORDER BY migration_name COLLATE "C"),'UTF8')),'hex'))
      FROM public._prisma_migrations; ROLLBACK;`));
    assert.deepEqual(ready,{ops:5,oid:prefix.oid,valid:true,ledger:ledgers[558]});
  }
  const reports=path.dirname(review.prefixFile);
  assert.equal(fs.realpathSync(reports),reports);
  assert.equal(review.prefixFile,path.join(reports,'prefix-439.json'));
  const env=qaPrivateFile(initial.envFile,qa.plan.environmentSha256,1024**2).toString();
  assert.deepEqual([...env.matchAll(/^DEPLOYMENT_REPORT_DIR_HOST=(.+?)\r?$/gm)].map(x=>x[1]),[reports]);
  const dir=path.join(reports,review.operation+'-capacity');
  fs.mkdirSync(dir,{mode:0o700});
  function save(key,row) {
    const file=path.join(dir,key+'.json'), bytes=Buffer.from(JSON.stringify(row)+'\n');
    fs.writeFileSync(file,bytes,{flag:'wx',mode:0o400});
    assert.deepEqual(pinned(file,sha(bytes)),JSON.parse(bytes));
    return {file,sha256:sha(bytes)};
  }
  review.capacity={};
  await assertStageCapacity(qa,{...initial,physical:review.physical,rawBytes:review.rawBytes},reports,
    review.image,'runtime',rows=>{
      for(const [key,value] of Object.entries(rows)) review.capacity[key]=save(key,value);
    });
  assertProtectedLock(root);
  console.log(JSON.stringify(save('review',review)));
}

if(path.resolve(process.argv[1]??'')===fileURLToPath(import.meta.url)) {
  try {
    assert.equal(process.argv.length,5);
    if(process.argv[4]==='runtime-review') await prepareRuntime(process.argv[2],process.argv[3]);
    else await observe(...process.argv.slice(2));
  }
  catch(error) {
    const location=error.stack?.match(/^\s+at .*file:\/\/.*\/(synthetic-maintenance-(?:target|capacity)\.mjs):(\d+):\d+/m);
    console.error('SYNTHETIC_TARGET:'+(location?location[1]+':'+location[2]:'unknown'));
    process.exitCode=1;
  }
}
