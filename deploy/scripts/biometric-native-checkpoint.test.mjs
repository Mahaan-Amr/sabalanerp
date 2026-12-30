import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {createHash} from 'node:crypto';

const sha = data=>createHash('sha256').update(data).digest('hex');
const sort = value=>Array.isArray(value)?value.map(sort):value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(k=>[k,sort(value[k])])) : value;
const canonical = value=>JSON.stringify(sort(value));
const encode = value=>Buffer.from(canonical(value)+'\n');
const error = /^Error: BIOMETRIC_NATIVE_CHECKPOINT_UNPROVEN$/;
const hooks = registerHooks({resolve(name,context,next) {
  if (!context.parentURL?.endsWith('?checkpoint-fixture')) return next(name,context);
  const source = name === 'node:fs' ? 'export default {realpathSync:p=>p,lstatSync:p=>globalThis.checkpointFiles.get(p).stat}' :
    name === './prebuilt-release-plan.mjs' ? 'export const readPinnedContent=p=>Buffer.from(globalThis.checkpointFiles.get(p).bytes)' : null;
  return source ? {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(source)} : next(name,context);
}});
const {observeNativeCheckpoint:observe} = await import('./biometric-native-checkpoint.mjs?checkpoint-fixture');
hooks.deregister();

function fixture(t) {
  const files = globalThis.checkpointFiles = new Map();
  t.after(()=>delete globalThis.checkpointFiles);
  const releaseId = '20261230T100001Z-0123456789abcdef-release', deploymentId = 'deploy-'+releaseId;
  const targetCommit = 'a'.repeat(40);
  const rollbackReleaseSet = Object.fromEntries(['backend','frontend','nginx','postgres'].map(k=>[k,'sha256:'+sha(k)]));
  const session = {deploymentId,releaseId,targetCommit,rollbackReleaseSet,controlImage:'sha256:'+sha('next'),
    previousApplicationTopology:'erp-only',targetApplicationTopology:'erp-only',bootstrap:false,phase:'REMOTE_CHECKPOINT_VERIFIED'};
  const lease = {expires:Date.now()+120000,databaseOid:'222',systemIdentifier:'333',holder:[345,'421.55']};
  const sourceDatabase = {name:'sabalanerp',oid:lease.databaseOid,systemIdentifier:lease.systemIdentifier};
  const localPath = '/app/storage/recovery/packages/'+deploymentId+'.sabrec';
  const remotePath = '/app/deployment-remote/'+releaseId+'/'+deploymentId+'.sabrec';
  const manifest = {formatVersion:2,format:'sabalan-recovery',applicationTopology:'erp-only',commit:targetCommit,
    packageType:'COMPLETE',sanitized:false,createdAt:new Date(Date.now()-2000).toISOString(),
    components:['database/main.dump','database/protected-role-acls.json','recovery-coordination/deployment-protected-catalog-source.json']
      .map(path=>({path,size:12,sha256:sha(path)}))};
  const checkpoint = {id:deploymentId,deploymentId,releaseId,targetCommit,rollbackReleaseSet,sourceDatabase,
    localPath,archivePath:localPath,remotePath,captureMethod:'PROTECTED_MAINTENANCE_COMPLETE',createdAt:new Date(Date.now()-1000).toISOString(),
    checksum:sha('ciphertext'),size:123,remoteFingerprint:{size:123,mtimeMs:1798624803123.4},directCatalogReceiptSha256:sha('paper'),
    compatibility:{local:{compatible:true},remote:{compatible:true}},localVerified:true,remoteVerified:true,restoreVerified:true,
    localRestoreVerified:true,manifestReadable:true,independentRestoreVerified:false,manifest};
  const archive = '/var/lib/docker/volumes/sabalanerp_backend_recovery/_data/packages/'+deploymentId+'.sabrec';
  const coordination = '/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data/deployment-checkpoint.json';
  const report = '/opt/sabalanerp/reports/deploy/';
  const suffix = deploymentId+'-AFTER_CHECKPOINT.json';
  function put(path,bytes,mode) {
    files.set(path,{bytes,stat:{dev:1n,ino:BigInt(files.size+1),nlink:1n,uid:0n,gid:0n,mode,size:BigInt(bytes.length),
      mtimeNs:1n,ctimeNs:1n,isFile:()=>true}});
  }
  put(archive,Buffer.alloc(checkpoint.size),0o600n);
  function seal() {
    const envelope = {...checkpoint,canonicalMetadata:checkpoint,canonicalMetadataSha256:sha(canonical(checkpoint)),
      metadataPath:localPath+'.json'};
    for (const path of [coordination,archive+'.json']) put(path,Buffer.from(JSON.stringify(envelope,null,2)+'\n'),0o600n);
  }
  seal();
  const request = {format:'sabalan-restricted-backup-retention-request/v1',deploymentId,
    protectedCheckpointIds:['incident'],requestId:sha('request')};
  const response = {format:'sabalan-original-backup-retention-result/v1',deploymentId,requestId:request.requestId,
    requestSha256:sha(canonical(request)),storageRoot:'/srv/sabalanerp-recovery/checkpoints',originalPid:312,
    originalStorageLock:{device:'1',inode:'2',ownerUid:0,descriptor:9},plan:{keepIds:[deploymentId,'incident','earlier'],deleteIds:[]},
    audit:[],retainedPoints:[{id:'earlier',checksum:sha('old'),metadataSha256:sha('remote sidecar'),size:456}]};
  const retention = report+'remote-retention-'+suffix;
  function retain() {
    const raw = encode(response);
    const receipt = {format:'sabalan-original-host-backup-retention/v1',deploymentId,stage:'AFTER_CHECKPOINT',
      request,originalSsh:{pid:110,code:0,signal:null},originalHostOwner:{pid:111,code:0,signal:null},
      responseRawBase64:raw.toString('base64'),responseSha256:sha(raw),originalPipesClosed:true,stderrSha256:sha('')};
    put(retention,encode(receipt),0o400n);
    put(report+'retention-holds-'+suffix,encode(request.protectedCheckpointIds),0o400n);
  }
  retain();
  return {input:{session,checkpoint,lease},files,coordination,archive,retention,seal,response,retain};
}

test('SQL key order is immaterial and replacement sidecar hashes are not current checkpoint pins',t=>{
  const {input} = fixture(t);
  const {checkpoint} = input;
  const result = observe({...input,checkpoint:sort(checkpoint)});
  assert.ok(Object.isFrozen(result));
  assert.deepEqual(result,{checkpointSha256:checkpoint.checksum,canonicalMetadataSha256:sha(canonical(checkpoint))});
});

test('rejects stale SQL identity, open traffic, array changes, and inconsistent or substituted sidecars',t=>{
  for (const change of [f=>f.input.lease.expires=Date.now(),f=>f.input.session.phase='TRAFFIC_OPENED',
    f=>f.input.session.phase='MUTATION_STARTED', f=>f.input.lease.holder=null,
    f=>f.input.lease.databaseOid='555',f=>f.input.checkpoint.manifest.components.reverse(),
    f=>f.files.get(f.archive).stat.size++, f=>f.files.get(f.archive+'.json').stat.mode=0o644n,
    f=>f.files.get(f.coordination).bytes.fill(0),f=>f.files.get(f.archive+'.json').bytes.fill(0),
    f=>{f.input.checkpoint.remoteVerified=false;f.seal();},f=>{f.input.checkpoint.syntheticBinding=sha('qa');f.seal();}]) {
    const f = fixture(t);
    change(f);
    assert.throws(()=>observe(f.input), error);
  }
});

test('the original retention response must keep the active checkpoint',t=>{
  for (const change of [f=>f.files.get(f.retention).stat.uid=997n,
    f=>{f.response.plan.keepIds.shift();f.retain();},
    f=>{f.response.plan.deleteIds.push(f.input.session.deploymentId);f.retain();},
    f=>{f.response.requestSha256=sha('different');f.retain();},
    f=>{f.response.originalStorageLock.descriptor=8;f.retain();}]) {
    const f = fixture(t);
    change(f);
    assert.throws(()=>observe(f.input),error);
  }
});

test('archive replacement while reading the receipt invalidates the observation',t=>{
  const f = fixture(t);
  const receipt = f.files.get(f.retention), original = receipt.bytes;
  Object.defineProperty(receipt,'bytes',{get() {
    f.files.get(f.archive).stat.ino++;
    return original;
  }});
  assert.throws(()=>observe(f.input),error);
});
