import {test} from 'node:test';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
import {verifyLegacyMetadata,measureLegacyArchive} from '../deploy/scripts/biometric-legacy-archive.mjs';

const sha = bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const hash = value=>sha(JSON.stringify(value));
const sorted = x=>Array.isArray(x)?x.map(sorted):x && typeof x==='object'?
  Object.fromEntries(Object.keys(x).sort().map(k=>[k,sorted(x[k])])):x;
function fixture(change=()=>{}) {
  const releaseId = '20260504T120000Z-0123456789abcdef-release', deploymentId = 'deploy-'+releaseId;
  const targetCommit = 'a'.repeat(40);
  const localPath = '/app/storage/recovery/packages/'+deploymentId+'.sabrec';
  const rollbackReleaseSet = Object.fromEntries(['backend','frontend','nginx','postgres'].map(k=>[k,'sha256:'+sha(k)]));
  const components = ['database/main.dump','database/protected-role-acls.json',
    'recovery-coordination/deployment-protected-catalog-source.json'].map(path=>({path,size:23,sha256:sha(path)}));
  const inquiryRetirementArchive = {format:'sabalan-retired-inquiry-archive/v1'};
  const compatible = {compatible:true};
  const m = {id:deploymentId,deploymentId,releaseId,targetCommit,archivePath:localPath,localPath,rollbackReleaseSet,
    remotePath:'/app/deployment-remote/'+releaseId+'/'+deploymentId+'.sabrec',checksum:sha('package'),size:1234,
    remoteFingerprint:{size:1234,mtimeMs:123456},sourceDatabase:{name:'sabalanerp',oid:'34',systemIdentifier:'56'},
    captureMethod:'PROTECTED_MAINTENANCE_COMPLETE',manifestReadable:true,localVerified:true,remoteVerified:true,
    restoreVerified:true,localRestoreVerified:true,independentRestoreVerified:false,compatibility:{local:compatible,remote:compatible},
    inquiryRetirementArchive,directCatalogReceiptSha256:sha('catalog'),manifest:{format:'sabalan-recovery',formatVersion:2,
      applicationTopology:'erp-only',commit:targetCommit,packageType:'COMPLETE',sanitized:false,components,inquiryRetirementArchive}};
  change(m);
  const scope = {deploymentId,releaseId,targetCommit,databaseOid:'34',systemIdentifier:'56',checkpointSha256:sha('package'),
    rollbackReleaseSetSha256:hash(Object.entries(rollbackReleaseSet)),rollbackInventory:sha('inventory'),
    canonicalMetadataSha256:hash(sorted(m))};
  const {archivePath,localPath:ignored,...transport} = m;
  return {scope,side:{...transport,canonicalMetadata:m,canonicalMetadataSha256:scope.canonicalMetadataSha256}};
}

test('remote native metadata requires the full primary identity, sidecar and encrypted payload',()=>{
  const {scope,side} = fixture();
  const verify = (s=scope,t=side)=>verifyLegacyMetadata(s,t,1234,123456);
  assert.doesNotThrow(()=>verify());
  for (const field of ['checkpointSha256','canonicalMetadataSha256','targetCommit','databaseOid','rollbackReleaseSetSha256'])
    assert.throws(()=>verify({...scope,[field]:sha(field)}));
  assert.throws(()=>verify(scope,{...side,size:12}));
  assert.throws(()=>verifyLegacyMetadata(scope,side,1234,123457));
  for (const change of [m=>m.manifest.sanitized=true,m=>m.localRestoreVerified=false,m=>m.manifest.components.pop(),
    m=>m.sourceDatabase.name='qa',m=>m.manifest.components[0].path='../dump',m=>m.syntheticBinding='fake']) {
    const bad=fixture(change);
    assert.throws(()=>verify(bad.scope,bad.side));
  }
  assert.throws(()=>measureLegacyArchive({...scope,releaseId:'../wrong'}));
});

test('SSHFS records whole seconds, while backup custody pins the full local file identity',()=>{
  const written=1798801641000;
  const {scope,side}=fixture(m=>{m.remoteFingerprint.mtimeMs=written;});
  for(const offset of [0,1,898,999])
    assert.doesNotThrow(()=>verifyLegacyMetadata(scope,side,1234,written+offset));
  for(const offset of [-1,1000,1001,0.5])
    assert.throws(()=>verifyLegacyMetadata(scope,side,1234,written+offset));
  const precise=fixture(m=>{m.remoteFingerprint.mtimeMs=written+898;});
  assert.throws(()=>verifyLegacyMetadata(precise.scope,precise.side,1234,written+899));
  assert.throws(()=>verifyLegacyMetadata(scope,side,1235,written+898));
  assert.throws(()=>verifyLegacyMetadata({...scope,checkpointSha256:sha('other')},side,1234,written+898));
});

test('isolated custody streams the entire package, verifies both GCM tag and primary checksum',async()=>{
  const src = fs.readFileSync(new URL('../deploy/scripts/erp_legacy_archive.py',import.meta.url),'utf8')
    .split('ARCHIVE = r"""')[1].split('"""')[0];
  const authenticate = runInNewContext(src.slice(src.indexOf('function check'),src.indexOf('async function main'))+
    '\nauthenticate',{Buffer,crypto});
  const {publicKey,privateKey} = crypto.generateKeyPairSync('rsa',{modulusLength:2048});
  const key = crypto.randomBytes(32), iv=crypto.randomBytes(12);
  const random = n=>crypto.randomBytes(n).toString('base64');
  const recipients = [{keyId:'local-rollback',algorithm:'scrypt-aes-256-gcm',salt:random(16),iv:random(12),
    wrappedKey:random(32),tag:random(16)},{keyId:'remote-recovery',algorithm:'rsa-oaep-sha256',
    wrappedKey:crypto.publicEncrypt({key:publicKey,oaepHash:'sha256'},key).toString('base64')}];
  const header = Buffer.from(JSON.stringify({format:'sabalan-recovery',version:2,cipher:'aes-256-gcm',
    keyWrapping:'multi-recipient-v1',iv:iv.toString('base64'),recipients}));
  const prefix=Buffer.alloc(12); prefix.write('SABREC01'); prefix.writeUInt32BE(header.length,8);
  const plaintext = crypto.randomBytes(130023), cipher = crypto.createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(header);
  const packet = Buffer.concat([prefix,header,cipher.update(plaintext),cipher.final(),cipher.getAuthTag()]);
  const measure = (raw,expected=sha(raw))=>authenticate([raw.subarray(0,8),raw.subarray(8,41),
    raw.subarray(41,-5),raw.subarray(-5)],privateKey,expected);
  assert.equal(await measure(packet),sha(plaintext));
  await assert.rejects(measure(packet,sha('wrong')));
  for (const offset of [2,80,6400,packet.length-1]) {
    const changed=Buffer.from(packet); changed[offset]^=1; await assert.rejects(measure(changed));
  }
  await assert.rejects(measure(packet.subarray(0,-1)));
});
