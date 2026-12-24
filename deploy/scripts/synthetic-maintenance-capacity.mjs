import {createHash} from 'node:crypto';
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
  return capacity(qa,review,reports,image,stage,collect);
}

export async function rollbackCapacity(qa,review,reports,image,rawBytes) {
  assert.equal(qa.plan.engineId,'4887ff3b-4889-48d0-9c36-44efbf456917');
  assert.equal(review.witness,'ui');
  assert.ok(Number.isSafeInteger(rawBytes) && rawBytes>=389746 && rawBytes<=1048576);
  return capacity(qa,review,reports,image,'rollback',undefined,rawBytes);
}

async function capacity(qa,review,reports,image,stage,collect,rollbackBytes=0) {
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
  const marker=path.join(coordination,'deployment-maintenance.json');
  if(rollbackBytes){
    for(const [file,expected] of [[session,'667894dd6c891a02f63d0d3758e5d5536211f281cec93dc2e8787b5a6595e790'],
      [marker,'86333a25c41970f6995bf3d62aa9897006cfd8ab0034515b0d65d8265289620b'],
      [docs[0],'12797d575ecc67f7cb309cb8f5baa881a928beafdd30d27bfed349b0b9bde882']])
      assert.equal(createHash('sha256').update(fs.readFileSync(file)).digest('hex'),expected);
  }
  for (const file of [...(rollbackBytes?[]:[session,marker]),...docs.slice(1),path.join(coordination,'runtime-recovery-closed.json'),
    path.join(repository,'.deploy-state/erp-blue-green')]) {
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
  if(rollbackBytes) args.push('--protected-image','sha256:969583fe9b44fa9fa92fad6ac9ea7fff965b207bf85884f1b92011110f1655c7');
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
  const extra=316928+rollbackBytes+(stage==='current' ? 1024**2 : 0);
  witness.rawControlLayerBytes=316928;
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
