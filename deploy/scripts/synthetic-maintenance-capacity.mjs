/** Read-only stage storage gates derived from the prefix owner at ae800605. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {assertProtectedLock} from './erp-protected-routing-owner.mjs';
import {nativeEnvironment,qaPrivateFile} from './erp-edge-qa-runtime.mjs';
import {assertBackupRetentionCapabilities,readOriginalBackupRetentionSettings} from './backup-retention-host.mjs';
import {assertRetainedCheckpointPairs} from '../../scripts/deployment-storage.mjs';
import {manifestFrom} from './qualified-erp-artifacts.mjs';
import {witnessForecast} from './erp-edge-qa-capacity.mjs';


const repository = '/opt/sabalanerp';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = '/var/lib/docker';
const remoteRoot = '/srv/sabalanerp-qa/remote';


// Pinned to the clean offline 1f5e2ca9 build and its one additional COPY layer.
export const paperControl=Object.freeze({
  blue:'c7cc8358d2a742f1d1623508d14060eabdbc0585',
  generation:'ui-eca4d68611ea5580eca4d68611ea5580',
  target:'1f5e2ca922ae2f0604b59f82e0c28310d951b7ac',
  payload:'baa4aad7b5f33110a6ef0e0a9ae2ada1d969bb16440fa98b3bd8d28b4b7683ab',
  payloadBytes:414669,
  image:'sha256:d5e5c09f904bc654adbb98b3035c308d1068a5202585828a846e4442756106b9',
  input:'c3b4abe73383d0a067804136cfb14e67c4ed6b16f387a3fea2ae6dec0628ecca',
  layer:'dd9ad26941e3375f7f950ba4ab2020c49b179672c34bf1844d288b5eec1cc91c', rawBytes:427008,
});

// Separate runtime-only overlay. The five migration stages retain their own
// image pins. Changing one controller never authorizes the other.
export const paperRuntime=Object.freeze({
  target:'0ac42bd9cf7de758a3bd114c83c138172e861511',
  payload:'7d1fb97a64ed2fff781c3fb6c1562a77d6d966227d18c5ca5e48ba1b55fe3094',
  payloadBytes:415858,
  engine:'8e9f41e1-b686-4908-93f6-2f860384e816',
  freeze:'d121f0d04b2adb8d1a4f06e5596fa1a19a9ff6fbc8d03fdb8eff5961a76f07a1',
  launch:'4546dc22131b9725ab963cf23ed6f7c21f4d843bc66c2776b47b3894106cc752',
  claim:'106179bb88025d7d6ed1f4efb7e257d074138421c71cf99e19c6637f563348fe',
  prefix:'8def2c643f3fc2a62412b39c360af78757a359ffe6e0838d5b1bd47a4fff7007',
  migrationOperator:'f7dd55ca99c8d4fbd319fbe1f74007387206294272512ae675142f2f715725ef',
  image:'sha256:20ccbc9e0938624914d746aaa2dc7b7076b740c1c419ce7db8407873e8c7a6b5',
  input:'82661ddc6f9ce99c742283700b600d9bfe094ba62cf491d8f5f17511cc0ef0b4',
  layer:'0e0c238c1ede8317b44d92658be0db2782901749ff99a96cff065b3fc5819fef', rawBytes:427520,
  handoff:'f80c2c80c6acace6c36f5b2bd3e368de720e14c3a0a7fe73ece99167ce6674cc',
});

export function controlBytes(blue,stage,image,review) {
  if(blue!==paperControl.blue) {
    assert.equal(blue,'f0957f6366df809c5e1ef52571d3385f98a383c9');
    return stage==='runtime'?review.rawBytes:320000;
  }
  const control=stage==='runtime'?paperRuntime:paperControl;
  assert.match(control.image,/^sha256:[a-f0-9]{64}$/);
  assert.equal(image,control.image);
  for(const key of ['layer','input','payload']) assert.match(control[key],/^[a-f0-9]{64}$/);
  const bytes=control.rawBytes;
  assert.ok(Number.isSafeInteger(bytes) && bytes>control.payloadBytes && bytes<=1048576);
  if(stage==='runtime') {
    assert.match(control.handoff,/^[a-f0-9]{64}$/);
    assert.notEqual(image,paperControl.image);
    assert.equal(review.rawBytes,bytes);
  }
  return bytes;
}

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

export async function assertStageCapacity(qa,review,reports,image,stage,collect) {
  assertProtectedLock(repository);
  assert.equal(qa.target.qaPlanSha256,review.qaPlanSha256);
  const settings=readOriginalBackupRetentionSettings(qaPrivateFile(review.envFile,qa.plan.environmentSha256,1024**2));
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
  for (const file of [session,...docs.slice(1),path.join(coordination,'runtime-recovery-closed.json'),
    path.join(repository,'.deploy-state/erp-blue-green'),path.join(coordination,'deployment-maintenance.json')]) {
    assert.equal(fs.lstatSync(file,{throwIfNoEntry:false}),undefined);
  }
  if(stage==='current') assert.equal(fs.lstatSync(docs[0],{throwIfNoEntry:false}),undefined);
  else assert.ok(fs.lstatSync(docs[0]).isFile());
  assert.ok(node('backup-retention-host.mjs',['--inspect',review.envFile]).inspected);
  await assertRetainedCheckpointPairs(recovery+'/packages',remoteRoot,{minimum:2});
  const args=['--mode','plan','--stage','maintenance','--project','sabalanerp','--lock-fd','9',
    '--lock-file',repository+'/.deploy-state/deployment.lock','--storage-root',root,'--required-bytes','0',
    '--repository-root',repository,'--postgres-root',volume('postgres_data'),'--recovery-root',recovery,
    '--report-root',reports,'--journal-root',reports,'--audit',reports+'/storage-cleanup-local.jsonl',
    '--checkpoint-root',recovery+'/packages','--checkpoint-root',remoteRoot,
    '--protected-image',image,'--protected-image',qa.backendImage,'--protected-image',qa.postgres.Image];
  for (const doc of [...docs,session]) args.push('--document',doc);
  for (const name of ['backend_storage_contracts','backend_storage_hr_hiring','backend_storage_accounting_contracts',
    'backend_storage_dispatch_documents','backend_storage_support_tickets','backend_storage_performance_exports',
    'backend_uploads','recovery_coordination']) args.push('--source-root',volume(name));
  const local=node('storage-preflight.mjs',args);
  assert.ok(local.ok && local.stage==='maintenance' && local.sufficient && local.mode==='plan');
  // The maintenance plan is an independent gate. Only the forecast already
  // includes Green, so account for its transfer exactly once in the peak.
  const {file,sha256}=review.manifest;
  const manifest=manifestFrom(qaPrivateFile(file,sha256,65536),sha256);
  const roles=review.witness==='ui'?['frontend']:['frontend','backend'];
  const bytesGreen=roles.reduce((n,key)=>n+manifest.images[key].archiveGraph.archiveBytes,0);
  const forecast=node('storage-preflight.mjs',['--mode','forecast','--stage','forecast',...args.slice(4),
    '--forecast-image-bytes',String(bytesGreen)]);
  assert.ok(forecast.ok && forecast.stage==='forecast' && forecast.sufficient && forecast.mode==='forecast');
  const witness=witnessForecast(review,{...forecast,capacity:[...forecast.capacity,...local.capacity],
    remoteRequiredBytes:Math.max(local.remoteRequiredBytes,forecast.remoteRequiredBytes)},{transferIncluded:true});
  assertBackupRetentionCapabilities(backup(settings,'compatibility'),settings.storageRoot);
  assert.ok(witness.sufficient && !witness.estimate);
  // Keep the full verified raw COPY tar in addition to the five packages.
  const raw=controlBytes(qa.plan.applicationCommit,stage,image,review);
  assert.ok(Number.isSafeInteger(raw) && raw>=320000 && raw<=1048576);
  // The initializer reserves five points. This generation needs five stages,
  // a separate Inquiry capture and capacity for subsequent runtime ACL work.
  const additional=qa.plan.applicationCommit===paperControl.blue?2*witness.history/5:0;
  assert.ok(Number.isSafeInteger(additional) && additional>=0);
  const extra=raw+(stage==='current' ? 1024**2 : 0)+additional;
  assert.ok(Number.isSafeInteger(extra) && Number.isSafeInteger(witness.remoteRequiredBytes+extra));
  witness.rawControlLayerBytes=raw;
  witness.extraBytes=extra;
  assert.ok(witness.engineFree>=witness.enginePeak+extra
    && (!witness.stateOnEngine || witness.stateFree>=witness.enginePeak+extra)
    && witness.dUsable>=witness.dPeak+(witness.onLoop?0:extra));
  const bytes=String(witness.remoteRequiredBytes+extra);
  const remote=node('storage-preflight.mjs',['--verify-backup','qa','forecast',bytes],backup(settings,'forecast '+bytes));
  assert.ok(remote.sufficient && remote.requiredBytes>=Number(bytes));
  assertProtectedLock(repository);
  collect?.({local,forecast,witness,remote});
  return [local,remote];
}
