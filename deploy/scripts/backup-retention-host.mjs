/** Host-only requester for the fixed restricted backup owner. Never an app key mount. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {protectedQaSelectorEnvironment} from './protected-erp-target.mjs';
import {assertQaRemoteMountAtRuntime} from './qa-remote-mount-guard.mjs';
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
const bytes=value=>Buffer.from(JSON.stringify(canonical(value)));
const sha=value=>createHash('sha256').update(value).digest('hex');
const productionStorageRoot='/srv/sabalanerp-recovery/checkpoints';
const qaStorageRoot='/srv/sabalanerp-qa-recovery/checkpoints';

// Each synthetic generation has a fresh local catalog. Its exported holds
// cannot describe the previous generations on the shared QA checkpoint mount.
function qaCheckpointHolds(settings,local) {
 const root=settings.setting('DEPLOYMENT_REMOTE_MOUNT_HOST');
 assertQaRemoteMountAtRuntime(root,settings.host);
 const ids=new Set(local);
 function protect(file) {
  const stat=fs.lstatSync(file);
  assert.ok(stat.isFile() && stat.size>0 && stat.size<=8*1024**2);
  const {id}=JSON.parse(fs.readFileSync(file,'utf8'));
  assert.match(id,/^[a-zA-Z0-9_-]{1,160}$/);
  ids.add(id);
  assert.ok(ids.size<=4096);
 }
 function visit(dir) {
  for(const entry of fs.readdirSync(dir,{withFileTypes:true})) {
   const file=path.join(dir,entry.name);
   if(entry.isDirectory()) {
    if(dir===root && /^online-[a-f0-9]{64}$/.test(entry.name)) protect(path.join(file,'canonical-checkpoint.json'));
    visit(file);
   } else {
    assert.ok(entry.isFile(),'QA_CHECKPOINT_INVENTORY_UNSAFE');
    if(entry.name.endsWith('.sabrec.json')) protect(file);
   }
  }
 }
 visit(root);
 assertQaRemoteMountAtRuntime(root,settings.host);
 return [...ids].sort();
}

export function assertBackupRetentionCapabilities(raw,storageRoot){
 assert.ok([productionStorageRoot,qaStorageRoot].includes(storageRoot));
 assert.ok(Buffer.isBuffer(raw)&&raw.length>0&&raw.length<=65536);
 const capabilities=JSON.parse(raw.toString('utf8'));
 assert.equal(capabilities?.format,'sabalan-backup-retention-capabilities/v1');
 assert.equal(capabilities.storageRoot,storageRoot);
 assert.equal(capabilities.retentionProtocol,'sabalan-original-backup-retention-result/v1');
 assert.deepEqual(capabilities.checkpointFormats,[1,2]);
 assert.equal(capabilities.protectedCatalogRetention,'sabalan-protected-catalog-retention/v1');
}

export function readOriginalBackupRetentionSettings(raw){
 assert.ok(Buffer.isBuffer(raw)&&raw.length>0&&raw.length<=1024*1024);
 const rows=raw.toString('utf8').split(/\r?\n/);
 const setting=name=>{const matching=rows.filter(line=>line.startsWith(name+'='));assert.equal(matching.length,1);let value=matching[0].slice(name.length+1);if(/^(['"]).*\1$/.test(value))value=value.slice(1,-1);assert.ok(value&&!/[\r\n\0]/.test(value));return value;};
 const qa=rows.some(line=>line==='DEPLOYMENT_BACKUP_TARGET=qa');
 if(rows.some(line=>line.startsWith('DEPLOYMENT_BACKUP_TARGET=')))assert.equal(setting('DEPLOYMENT_BACKUP_TARGET'),qa?'qa':'production');
 const host=setting('DEPLOYMENT_BACKUP_HOST'),user=setting('DEPLOYMENT_BACKUP_OPERATIONS_USER');assert.match(host,/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/);
 assert.equal(user,qa?'sabalan-qa-backup-ops':'sabalan-backup-ops');
 if(qa)assert.equal(setting('DEPLOYMENT_BACKUP_USER'),'sabalan-qa-backup');
 const key=setting('DEPLOYMENT_BACKUP_OPERATIONS_SSH_KEY_FILE'),transferKey=setting('DEPLOYMENT_BACKUP_SSH_KEY_FILE'),knownHosts=setting('DEPLOYMENT_BACKUP_KNOWN_HOSTS_FILE');
 for(const file of [key,transferKey,knownHosts])assert.ok(path.posix.isAbsolute(file)&&path.posix.normalize(file)===file);
 assert.notEqual(key,transferKey,'BACKUP_OPERATION_AND_TRANSFER_KEYS_MUST_DIFFER');
 return {host,user,key,transferKey,knownHosts,storageRoot:qa?qaStorageRoot:productionStorageRoot,setting};
}
function privateFile(file,maximum,mode,forbiddenMode=0o077){
 assert.ok(path.isAbsolute(file)&&fs.realpathSync(file)===file);const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{const before=fs.fstatSync(fd,{bigint:true}),named=fs.lstatSync(file,{bigint:true});assert.ok(before.isFile()&&before.uid===0n&&before.nlink===1n&&before.size>0n&&before.size<=BigInt(maximum));
  assert.ok(mode===undefined?(before.mode&BigInt(forbiddenMode))===0n:(before.mode&0o777n)===BigInt(mode));
  const pin=s=>['dev','ino','size','mode','mtimeNs','ctimeNs','nlink'].map(key=>String(s[key])).join(':');assert.equal(pin(before),pin(named));const raw=fs.readFileSync(fd);
  assert.equal(pin(before),pin(fs.fstatSync(fd,{bigint:true})));assert.equal(pin(named),pin(fs.lstatSync(file,{bigint:true})));return raw;
 }finally{fs.closeSync(fd);}
}
export function validateOriginalBackupRetentionResponse(request,raw,settings={storageRoot:productionStorageRoot}){
 assert.ok(Buffer.isBuffer(raw)&&raw.length>0&&raw.length<=4*1024*1024);const response=JSON.parse(raw.toString('utf8'));
 assert.ok(raw.equals(Buffer.concat([bytes(response),Buffer.from('\n')])),'BACKUP_RETENTION_RESPONSE_NOT_CANONICAL');
 assert.equal(response.format,'sabalan-original-backup-retention-result/v1');assert.equal(response.deploymentId,request.deploymentId);assert.equal(response.requestId,request.requestId);assert.equal(response.requestSha256,sha(bytes(request)));
 assert.equal(response.storageRoot,settings.storageRoot);assert.ok(Number.isSafeInteger(response.originalPid)&&response.originalPid>0);
 assert.equal(response.originalStorageLock?.ownerUid,0);assert.equal(response.originalStorageLock?.descriptor,9);for(const key of ['device','inode'])assert.match(response.originalStorageLock[key],/^[1-9][0-9]*$/);
 assert.ok(response.plan&&Array.isArray(response.audit)&&Array.isArray(response.retainedPoints)&&response.retainedPoints.length<=2);
 for(const point of response.retainedPoints){assert.match(point.id,/^[a-zA-Z0-9_-]{1,160}$/);for(const key of ['checksum','metadataSha256'])assert.match(point[key],/^[a-f0-9]{64}$/);assert.ok(Number.isSafeInteger(point.size)&&point.size>=0);}
 return response;
}
function deploymentLock(){
 const file='/opt/sabalanerp/.deploy-state/deployment.lock';assert.equal(fs.realpathSync(file),file);const named=fs.lstatSync(file,{bigint:true}),fd=fs.fstatSync(9,{bigint:true});
 assert.ok(fd.isFile()&&fd.uid===0n&&fd.nlink===1n&&(fd.mode&0o022n)===0n&&fd.dev===named.dev&&fd.ino===named.ino);
 assert.ok([...fs.readFileSync('/proc/self/fdinfo/9','utf8').matchAll(/^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+[0-9a-f]+:[0-9a-f]+:(\d+)\s+0\s+EOF\s*$/gm)].some(row=>row[1]===String(fd.ino)));
 return String(fd.dev)+':'+String(fd.ino);
}
async function main(){
 if(process.argv[2]==='--verify-capabilities'){
  assert.equal(process.argv.length,4);
  assertBackupRetentionCapabilities(fs.readFileSync(0),process.argv[3]);
  return;
 }
 assert.equal(process.platform,'linux');assert.equal(process.getuid(),0);assert.equal(process.cwd(),'/opt/sabalanerp');
 const inspect=process.argv[2]==='--inspect';let envFile,deploymentId,stage,receiptFile,protectedIdsFile;
 if(inspect){assert.equal(process.argv.length,4);envFile=process.argv[3];}else{[envFile,deploymentId,stage,receiptFile,protectedIdsFile]=process.argv.slice(2);assert.equal(process.argv.length,7);assert.match(deploymentId,/^[a-zA-Z0-9_-]{8,160}$/);assert.ok(['BEFORE_CHECKPOINT','AFTER_CHECKPOINT'].includes(stage));}
 const settings=readOriginalBackupRetentionSettings(privateFile(path.resolve(envFile),1024*1024));
 const {host,user,key,transferKey,knownHosts,setting}=settings;
 let qaPlanSha256;
 if(user==='sabalan-qa-backup-ops'){
  const planFile=process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_FILE;
  qaPlanSha256=process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256;
  assert.ok(typeof planFile==='string'&&path.isAbsolute(planFile));
  assert.match(qaPlanSha256??'',/^[a-f0-9]{64}$/);
  assert.equal(execFileSync(process.execPath,[fileURLToPath(new URL('./qa-rehearsal-target.mjs',import.meta.url)),planFile,qaPlanSha256,process.cwd(),path.resolve(envFile)],
   {env:protectedQaSelectorEnvironment(process.env),encoding:'utf8',timeout:60_000,stdio:['ignore','pipe','ignore']}).trim(),'docker-compose.rehearsal.yml');
 }
 const keySha=sha(privateFile(key,65536)),transferKeySha=sha(privateFile(transferKey,65536)),knownSha=sha(privateFile(knownHosts,1024*1024,undefined,0o022));
 assert.notEqual(keySha,transferKeySha,'BACKUP_OPERATION_AND_TRANSFER_KEYS_MUST_DIFFER');
 const ownerFile=fileURLToPath(new URL('./backup-retention-ssh-owner.mjs',import.meta.url)),ownerRaw=privateFile(ownerFile,65536,undefined,0o022);
 const ssh=fs.lstatSync('/usr/bin/ssh');assert.ok(ssh.isFile()&&ssh.uid===0&&(ssh.mode&0o022)===0&&(ssh.mode&0o111)!==0);
 if(inspect){deploymentLock();process.stdout.write(JSON.stringify({format:'sabalan-host-backup-retention-prerequisites/v1',inspected:true,sshStarted:false,mutation:false})+'\n');return;}
 const protectedRaw=privateFile(protectedIdsFile,1024*1024,0o400),protectedCheckpointIds=JSON.parse(protectedRaw.toString());assert.ok(Array.isArray(protectedCheckpointIds)&&protectedCheckpointIds.length<=4096&&new Set(protectedCheckpointIds).size===protectedCheckpointIds.length);for(const id of protectedCheckpointIds)assert.match(id,/^[a-zA-Z0-9_-]{1,160}$/);
 const reportRoot=fs.realpathSync(setting('DEPLOYMENT_REPORT_DIR_HOST'));assert.ok(path.isAbsolute(receiptFile)&&path.dirname(receiptFile)===reportRoot&&fs.realpathSync(reportRoot)===reportRoot);const directory=fs.lstatSync(reportRoot);assert.ok(directory.isDirectory()&&directory.uid===0&&(directory.mode&0o022)===0);assert.equal(fs.existsSync(receiptFile),false);
 const lock=deploymentLock();
 const capabilities=execFileSync('/usr/bin/ssh',['-o','BatchMode=yes','-o','IdentitiesOnly=yes','-o','StrictHostKeyChecking=yes',
  '-o','ConnectTimeout=15','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=3','-o','UserKnownHostsFile='+knownHosts,
  '-i',key,user+'@'+host,'compatibility'],{timeout:75_000,maxBuffer:65536,stdio:['ignore','pipe','ignore']});
 assertBackupRetentionCapabilities(capabilities,settings.storageRoot);
 assert.equal(deploymentLock(),lock);
 assert.equal(sha(privateFile(key,65536)),keySha);
 assert.equal(sha(privateFile(knownHosts,1024*1024,undefined,0o022)),knownSha);
 const request={format:'sabalan-restricted-backup-retention-request/v1',deploymentId,requestId:randomBytes(32).toString('hex'),
  protectedCheckpointIds:qaPlanSha256?qaCheckpointHolds(settings,protectedCheckpointIds):protectedCheckpointIds};
 if(qaPlanSha256) assert.deepEqual(qaCheckpointHolds(settings,protectedCheckpointIds),request.protectedCheckpointIds);
 assert.equal(deploymentLock(),lock);
 const inherited=Array.from({length:10},()=> 'ignore');inherited[0]='pipe';inherited[1]='pipe';inherited[2]='pipe';inherited[9]=9;
 const child=spawn(process.execPath,[ownerFile,host,user,key,knownHosts],{stdio:inherited});
 const stdout=[];let outputBytes=0,errorBytes=0,failure=null,outEof=false,errEof=false;child.on('error',error=>{failure??=error;});child.stdin.on('error',error=>{failure??=error;});
 child.stdout.on('data',raw=>{outputBytes+=raw.length;if(outputBytes<=6*1024*1024)stdout.push(raw);else failure??=Error('BACKUP_RETENTION_OUTPUT_BOUND');});child.stderr.on('data',raw=>{errorBytes+=raw.length;if(errorBytes>65536)failure??=Error('BACKUP_RETENTION_ERROR_BOUND');});child.stdout.once('end',()=>{outEof=true;});child.stderr.once('end',()=>{errEof=true;});
 child.stdin.end(Buffer.concat([bytes(request),Buffer.from('\n')]));const closed=await new Promise(resolve=>child.once('close',(code,signal)=>resolve({pid:child.pid,code,signal})));
 assert.equal(failure,null);assert.equal(closed.code,0);assert.equal(closed.signal,null);assert.ok(outEof&&errEof);assert.equal(deploymentLock(),lock);assert.equal(sha(privateFile(key,65536)),keySha);assert.equal(sha(privateFile(knownHosts,1024*1024,undefined,0o022)),knownSha);assert.ok(privateFile(protectedIdsFile,1024*1024,0o400).equals(protectedRaw));assert.ok(privateFile(ownerFile,65536,undefined,0o022).equals(ownerRaw));
 const owned=JSON.parse(Buffer.concat(stdout).toString('utf8'));assert.equal(owned.format,'sabalan-original-host-retention-ssh-owner/v1');assert.ok(Number.isSafeInteger(owned.originalSsh?.pid)&&owned.originalSsh.pid>0&&owned.originalSsh.pid!==closed.pid);assert.equal(owned.originalSsh.code,0);assert.equal(owned.originalSsh.signal,null);assert.equal(owned.originalPipesClosed,true);assert.match(owned.stderrSha256,/^[a-f0-9]{64}$/);
 const responseRaw=Buffer.from(owned.responseRawBase64,'base64');assert.equal(responseRaw.toString('base64'),owned.responseRawBase64);
 const response=validateOriginalBackupRetentionResponse(request,responseRaw,settings);
 if(qaPlanSha256) {
  assert.deepEqual(response.plan.deleteIds,[]);
  assert.deepEqual(response.audit,[]);
  assert.deepEqual(qaCheckpointHolds(settings,protectedCheckpointIds),request.protectedCheckpointIds);
 }
 const receipt={format:'sabalan-original-host-backup-retention/v1',...(qaPlanSha256?{qaPlanSha256}:{}),deploymentId,stage,request,originalSsh:owned.originalSsh,originalHostOwner:closed,responseRawBase64:responseRaw.toString('base64'),responseSha256:sha(responseRaw),originalPipesClosed:true,stderrSha256:owned.stderrSha256};
 const raw=Buffer.concat([bytes(receipt),Buffer.from('\n')]),fd=fs.openSync(receiptFile,'wx',0o400);try{fs.writeFileSync(fd,raw);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}const dir=fs.openSync(reportRoot,'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}assert.ok(privateFile(receiptFile,8*1024*1024,0o400).equals(raw));process.stdout.write(JSON.stringify({file:receiptFile,sha256:sha(raw)})+'\n');
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{process.stderr.write('ORIGINAL_HOST_BACKUP_RETENTION_FAILED\n');process.exitCode=1;});
