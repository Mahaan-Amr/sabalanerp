/** Host-side, non-publishing prefix preparation. No service is created here. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {assertProtectedLock} from './erp-protected-routing-owner.mjs';
import {erpQaDatabase,nativeEnvironment,observeQaPrefixTarget,qaPrivateFile} from './erp-edge-qa-runtime.mjs';
import {assertBackupRetentionCapabilities,readOriginalBackupRetentionSettings} from './backup-retention-host.mjs';
import {assertRetainedCheckpointPairs} from '../../scripts/deployment-storage.mjs';
import {witnessForecast} from './erp-edge-qa-capacity.mjs';
import {manifestFrom} from './qualified-erp-artifacts.mjs';
import {inspect,pinOperator,write} from './erp-edge-qa-initialize.mjs';

const repository = '/opt/sabalanerp';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = '/var/lib/docker';
const remoteRoot = '/srv/sabalanerp-qa/remote';
const digest = /^[a-f0-9]{64}$/;
let phase = 'inputs';

function node(script,args,input) {
  assertProtectedLock(repository);
  const stdout = execFileSync(process.execPath,[path.join(here,script),...args],{cwd:repository,
    env:{...nativeEnvironment,DEPLOYMENT_QA_REHEARSAL_PLAN_FILE:process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_FILE,
      DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256:process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256},
    input,maxBuffer:8*1024**2,stdio:['pipe','pipe','pipe','ignore','ignore','ignore','ignore','ignore','ignore',9]});
  assertProtectedLock(repository);
  return JSON.parse(stdout);
}

function backup(settings,command) {
  assert.equal(settings.storageRoot,'/srv/sabalanerp-qa-recovery/checkpoints');
  assert.equal(settings.user,'sabalan-qa-backup-ops');
  assert.match(command,/^(compatibility|forecast [1-9][0-9]*)$/);
  const env = {...nativeEnvironment};
  if (process.env.WSL_INTEROP) env.WSL_INTEROP=process.env.WSL_INTEROP;
  assertProtectedLock(repository);
  return execFileSync('/usr/bin/ssh',['-o','BatchMode=yes','-o','IdentitiesOnly=yes','-o','StrictHostKeyChecking=yes',
    '-o','ConnectTimeout=15','-o','ForwardAgent=no','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=3',
    '-o','UserKnownHostsFile='+settings.knownHosts,'-i',settings.key,settings.user+'@'+settings.host,command],
    {env,timeout:75000,maxBuffer:1024**2,stdio:['ignore','pipe','pipe']});
}

async function capacity(qa,review,settings,reports,controlImage) {
  phase='storage-roots';
  const volume = suffix=>{
    const name='sabalanerp_'+suffix;
    const [row]=JSON.parse(qa.docker(['volume','inspect',name]));
    assert.equal(row.Name,name);
    assert.equal(row.Driver,'local');
    assert.equal(row.Labels['com.docker.compose.project'],'sabalanerp');
    assert.equal(row.Labels['com.docker.compose.volume'],suffix);
    assert.ok(!Object.keys(row.Options??{}).length);
    assert.equal(row.Mountpoint,root+'/volumes/'+name+'/_data');
    assert.equal(fs.realpathSync(row.Mountpoint),row.Mountpoint);
    return row.Mountpoint;
  };
  const recovery=volume('backend_recovery'), coordination=volume('recovery_coordination');
  assert.equal(settings.setting('DEPLOYMENT_REMOTE_MOUNT_HOST'),remoteRoot);
  assert.equal(settings.host,qa.plan.backupHost);
  assert.notEqual(settings.host,qa.plan.productionBackupHost);
  const session=path.join(reports,'active-deployment-session.json');
  const docs=['deployment-checkpoint.json','pending-restore.json','customer-allocation-active-retention.json']
    .map(name=>path.join(coordination,name));
  for (const file of [session,...docs,path.join(coordination,'runtime-recovery-closed.json'),
    path.join(repository,'.deploy-state/erp-blue-green'),...(controlImage?[]:[path.join(reports,'prefix-started.json')])]) {
    assert.equal(fs.lstatSync(file,{throwIfNoEntry:false}),undefined);
  }
  assert.ok(node('backup-retention-host.mjs',['--inspect',review.envFile]).inspected);
  phase='retained-pairs';
  await assertRetainedCheckpointPairs(recovery+'/packages',remoteRoot,{minimum:2});
  const mode=controlImage?'forecast':'plan',stage=controlImage?'forecast':'maintenance';
  const args=['--mode',mode,'--stage',stage,'--project','sabalanerp','--lock-fd','9',
    '--lock-file',repository+'/.deploy-state/deployment.lock','--storage-root',root,'--required-bytes','0',
    '--repository-root',repository,'--postgres-root',volume('postgres_data'),'--recovery-root',recovery,
    '--report-root',reports,'--journal-root',reports,'--audit',reports+'/storage-cleanup-local.jsonl',
    '--checkpoint-root',recovery+'/packages','--checkpoint-root',remoteRoot,
    '--protected-image',qa.backendImage,'--protected-image',qa.postgres.Image];
  if (controlImage) {
    const {file,sha256}=review.manifest;
    const manifest=manifestFrom(qaPrivateFile(file,sha256,65536),sha256);
    const roles=review.witness==='ui'?['frontend']:['frontend','backend'];
    const bytes=roles.reduce((sum,key)=>sum+manifest.images[key].archiveGraph.archiveBytes,0);
    args.push('--protected-image',controlImage,'--forecast-image-bytes',String(bytes));
  }
  for (const doc of [...docs,session]) args.push('--document',doc);
  for (const name of ['backend_storage_contracts','backend_storage_hr_hiring','backend_storage_accounting_contracts',
    'backend_storage_dispatch_documents','backend_storage_support_tickets','backend_storage_performance_exports',
    'backend_uploads','recovery_coordination']) args.push('--source-root',volume(name));
  phase='local-plan';
  const local=node('storage-preflight.mjs',args);
  assert.ok(local.ok && local.stage===stage && local.sufficient && local.mode===mode);
  phase='physical-plan';
  const witness=witnessForecast(review,local,{transferIncluded:Boolean(controlImage)});
  phase='independent-forecast';
  assertBackupRetentionCapabilities(backup(settings,'compatibility'),settings.storageRoot);
  const bytes=String(witness.remoteRequiredBytes);
  const remote=node('storage-preflight.mjs',['--verify-backup','qa','forecast',bytes],backup(settings,'forecast '+bytes));
  return {local,remote,witness};
}

// Produce a fresh review for the separate synthetic Maintenance owner.
// Never invoke a stage, acquire a lease or change the sealed initializer review.
async function stageReview(args) {
  phase='stage-input';
  assert.equal(args.length,9);
  const [stage,initialReviewFile,initialPin,prefixPin,target,image,operatorSha256,file,sha256]=args;
  assert.ok(['current','accounting','reader'].includes(stage));
  for (const pin of [initialPin,prefixPin,operatorSha256,sha256]) assert.match(pin,digest);
  assert.match(target,/^[a-f0-9]{40}$/);
  assert.match(image,/^sha256:[a-f0-9]{64}$/);
  const initial=JSON.parse(qaPrivateFile(initialReviewFile,initialPin,65536));
  assert.equal(initial.format,'sabalan-qa-prefix-review/v1');
  const qa=inspect(initial);
  const settings=readOriginalBackupRetentionSettings(qaPrivateFile(initial.envFile,qa.plan.environmentSha256,1024**2));
  const reports=settings.setting('DEPLOYMENT_REPORT_DIR_HOST');
  const directory=fs.lstatSync(reports);
  assert.ok(directory.isDirectory() && directory.uid===0 && (directory.mode&0o077)===0 && fs.realpathSync(reports)===reports);
  const prefixFile=path.join(reports,'prefix-439.json');
  const prefix=JSON.parse(qaPrivateFile(prefixFile,prefixPin,65536));
  assert.equal(prefix.format,'sabalan-qa-seeded-prefix/v1');
  assert.equal(prefix.reviewSha256,initialPin);
  assert.equal(prefix.completed,439);
  assert.equal(prefix.operations,0);
  assert.equal(prefix.releaseAdmission,false);
  for (const key of ['witness','qaPlanSha256','engineId','system','oid','postgresId','operatorSha256','volumeIdentity']) {
    assert.equal(prefix[key],initial[key]);
  }
  assert.notEqual(image,qa.backendImage);
  assert.notEqual(target,qa.plan.applicationCommit);
  const [control]=JSON.parse(qa.docker(['image','inspect',image]));
  assert.equal(control.Id,image);
  assert.equal(control.Config.Labels['io.sabalan.performance.source-commit'],target);
  assert.deepEqual(Object.keys(control.Config.Volumes??{}),[]);
  const result=await capacity(qa,{...initial,physical:{file,sha256}},settings,reports,image);
  assert.ok(!result.witness.estimate && result.witness.sufficient && result.remote.sufficient);
  inspect(initial);
  const dir=fs.mkdtempSync(path.join(reports,'stage-'+stage+'-'));
  const operation='deploy-'+new Date().toISOString().replace(/[-:]|\.\d{3}/g,'')+'-'+randomBytes(8).toString('hex')+'-release';
  const review={format:'sabalan-synthetic-stage-review/v1',stage,operation,target,image,prefixFile,prefixPin,
    initialReviewFile,operatorSha256,capacity:{}};
  for (const [key,value] of Object.entries(result)) {
    const name=path.join(dir,key+'.json');
    review.capacity[key]={file:name,sha256:write(name,value)};
  }
  assertProtectedLock(repository);
  const reviewFile=path.join(dir,'review.json');
  console.log(JSON.stringify({reviewFile,reviewSha256:write(reviewFile,review),operation,releaseAdmission:false}));
}

function inputs(args) {
  assert.equal(args.length,11);
  const [witness,envFile,system,oid,operatorSha256,fixtureFile,fixtureSha256,physicalFile,physicalPin,manifestFile,manifestPin]=args;
  assertProtectedLock(repository);
  assert.ok(['ui','api'].includes(witness));
  assert.match(system,/^[1-9][0-9]+$/);
  assert.match(oid,/^[1-9][0-9]+$/);
  for (const pin of [operatorSha256,fixtureSha256,physicalPin,manifestPin]) assert.match(pin,digest);
  assert.equal(operatorSha256,pinOperator());
  const qa=observeQaPrefixTarget(repository,envFile);
  const settings=readOriginalBackupRetentionSettings(qaPrivateFile(envFile,qa.plan.environmentSha256,1024**2));
  const reports=settings.setting('DEPLOYMENT_REPORT_DIR_HOST');
  const directory=fs.lstatSync(reports);
  assert.ok(directory.isDirectory() && directory.uid===0 && (directory.mode&0o077)===0 && fs.realpathSync(reports)===reports);
  const input={format:'sabalan-qa-prefix-inputs/v1',qaPlanSha256:qa.target.qaPlanSha256,witness,
    envFile,system,oid,operatorSha256,fixtureFile,fixtureSha256,
    physical:{file:physicalFile,sha256:physicalPin},manifest:{file:manifestFile,sha256:manifestPin}};
  qaPrivateFile(fixtureFile,fixtureSha256,128*1024);
  qaPrivateFile(physicalFile,physicalPin,65536);
  qaPrivateFile(manifestFile,manifestPin,65536);
  const file=path.join(reports,'inputs-'+randomBytes(12).toString('hex')+'.json');
  console.log(JSON.stringify({file,sha256:write(file,input),releaseAdmission:false}));
}

async function prepare(mode,file,pin) {
  if (mode==='stage-review') return stageReview(process.argv.slice(3));
  if (mode==='inputs') return inputs(process.argv.slice(3));
  assert.equal(process.argv.length,5);
  assert.ok(['forecast','prepare'].includes(mode));
  assert.match(pin,digest);
  assertProtectedLock(repository);
  const input=JSON.parse(qaPrivateFile(file,pin,65536));
  assert.equal(input.format,'sabalan-qa-prefix-inputs/v1');
  assert.equal(input.operatorSha256,pinOperator());
  assert.equal(process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256,input.qaPlanSha256);
  const qa=observeQaPrefixTarget(repository,input.envFile);
  const raw=qaPrivateFile(input.envFile,qa.plan.environmentSha256,1024**2);
  const settings=readOriginalBackupRetentionSettings(raw);
  const reports=settings.setting('DEPLOYMENT_REPORT_DIR_HOST');
  assert.equal(fs.realpathSync(reports),reports);
  const stat=fs.lstatSync(reports);
  assert.ok(stat.isDirectory() && stat.uid===0 && (stat.mode&0o077)===0);
  assert.match(input.fixtureSha256,digest);
  const fixture=JSON.parse(qaPrivateFile(input.fixtureFile,input.fixtureSha256,128*1024));
  assert.equal(fixture.title,'Synthetic Green ERP contract');
  const pg=qa.postgres;
  const volume=fs.statSync(root+'/volumes/sabalanerp_postgres_data/_data',{bigint:true});
  const review={format:'sabalan-qa-prefix-review/v1',inputsSha256:pin,database:erpQaDatabase,witness:input.witness,
    envFile:input.envFile,qaPlanSha256:input.qaPlanSha256,engineId:qa.plan.engineId,postgresId:pg.Id,
    postgresImage:pg.Image,backendImage:qa.backendImage,startedAt:pg.State.StartedAt,
    volumeIdentity:String(volume.dev)+':'+String(volume.ino),networkId:pg.NetworkSettings.Networks.sabalanerp_app_network.NetworkID,
    system:input.system,oid:input.oid,operatorSha256:input.operatorSha256,fixtureFile:input.fixtureFile,
    fixtureSha256:input.fixtureSha256,physical:input.physical,manifest:input.manifest};
  phase='empty-generation';
  inspect(review);
  assert.equal(qa.sql("BEGIN READ ONLY; SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace; ROLLBACK;"),'0');
  const result=await capacity(qa,review,settings,reports);
  const summary={...result.witness,remoteFree:result.remote.availableBytes,
    sufficient:result.witness.sufficient && result.remote.sufficient};
  if (mode==='forecast') {
    console.log(JSON.stringify(summary));
    if (!summary.sufficient) process.exitCode=3;
    return;
  }
  phase='seal';
  assert.ok(summary.sufficient && !summary.estimate);
  inspect(review);
  qaPrivateFile(file,pin,65536);
  // A review is distinct from the one-shot database claim. Bind every
  // measurement and credential file to a new private review directory.
  const directory=fs.mkdtempSync(path.join(reports,'prefix-review-'));
  review.capacity={};
  for (const [key,value] of Object.entries(result)) {
    const target=path.join(directory,key+'.json');
    review.capacity[key]={file:target,sha256:write(target,value)};
  }
  const password=randomBytes(32).toString('base64url')+'\n';
  review.passwordFile=path.join(directory,'actor-password');
  review.passwordSha256=createHash('sha256').update(password).digest('hex');
  const fd=fs.openSync(review.passwordFile,'wx',0o400);
  try {fs.writeFileSync(fd,password);fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
  qaPrivateFile(review.passwordFile,review.passwordSha256,4096);
  assertProtectedLock(repository);
  const reviewFile=path.join(directory,'review.json');
  const reviewSha256=write(reviewFile,review);
  console.log(JSON.stringify({reviewFile,reviewSha256,...summary}));
}

prepare(...process.argv.slice(2)).catch(()=>{
  console.error('ERP_EDGE_QA_PREPARATION_UNPROVEN:'+phase);
  process.exitCode=1;
});
