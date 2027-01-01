// Backup-only readback. The caller supplies both digests from the independently
// observed live deployment operation after REMOTE_CHECKPOINT_VERIFIED. No path,
// authority or expected hash is selected by the transfer account.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual as same} from 'node:util';

const sha = bytes=>createHash('sha256').update(bytes).digest('hex');
const hash = value=>sha(JSON.stringify(value));
const digest = value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const sorted = x=>Array.isArray(x)?x.map(sorted):x && typeof x==='object'?
  Object.fromEntries(Object.keys(x).sort().map(k=>[k,sorted(x[k])])):x;
function check(ok) { if (!ok) throw new Error('BIOMETRIC_LEGACY_ARCHIVE_UNPROVEN'); }

function scope(s) {
  check(typeof s.releaseId==='string' && /^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release$/.test(s.releaseId) &&
    s.deploymentId==='deploy-'+s.releaseId && typeof s.targetCommit==='string' && /^[a-f0-9]{40}$/.test(s.targetCommit) &&
    [s.databaseOid,s.systemIdentifier].every(v=>typeof v==='string' && /^[1-9][0-9]*$/.test(v)) &&
    [s.rollbackInventory,s.rollbackReleaseSetSha256,s.checkpointSha256,s.canonicalMetadataSha256].every(digest));
}

// The deployment SSHFS mount reports only whole seconds. Compare exactly
// that projection when the writer recorded a whole second. Retain precise
// matching otherwise. The backup host still pins both open descriptors at
// nanosecond precision and authenticates every byte before issuing a receipt.
function matchesWriterTime(recorded, localMs) {
  if (!Number.isFinite(recorded) || recorded<=0 || !Number.isSafeInteger(localMs) || localMs<=0) return false;
  return recorded%1000===0 ? recorded===Math.floor(localMs/1000)*1000 : Math.trunc(recorded)===localMs;
}

// Sidecar comparison alone never yields a receipt or a restore claim.
export function verifyLegacyMetadata(s,side,size,mtimeMs) {
  scope(s);
  const {canonicalMetadata:m,canonicalMetadataSha256,...transport} = side;
  const {archivePath,localPath,...expected} = m;
  check(canonicalMetadataSha256===s.canonicalMetadataSha256 && hash(sorted(m))===canonicalMetadataSha256 &&
    same(transport,expected) && !['canonicalMetadata','canonicalMetadataSha256','metadataPath','lastDrill','syntheticBinding',
      'syntheticSeedDigest','smsInstallation','accountingRowsSha256'].some(k=>Object.hasOwn(m,k)));
  check(m.id===s.deploymentId && m.deploymentId===s.deploymentId && m.releaseId===s.releaseId &&
    m.targetCommit===s.targetCommit && m.checksum===s.checkpointSha256 &&
    same(m.sourceDatabase,{name:'sabalanerp',oid:s.databaseOid,systemIdentifier:s.systemIdentifier}) &&
    archivePath===localPath && localPath==='/app/storage/recovery/packages/'+s.deploymentId+'.sabrec' &&
    m.remotePath==='/app/deployment-remote/'+s.releaseId+'/'+s.deploymentId+'.sabrec' &&
    Number.isSafeInteger(size) && size>28 && m.size===size && m.remoteFingerprint.size===size &&
    matchesWriterTime(m.remoteFingerprint.mtimeMs,mtimeMs) &&
    m.captureMethod==='PROTECTED_MAINTENANCE_COMPLETE' && digest(m.directCatalogReceiptSha256) &&
    ['manifestReadable','localVerified','remoteVerified','restoreVerified','localRestoreVerified'].every(k=>m[k]===true) &&
    m.independentRestoreVerified===false && m.compatibility.local.compatible===true &&
    same(m.compatibility.local,m.compatibility.remote));
  const images = m.rollbackReleaseSet;
  const roles = Object.keys(images).sort();
  check(same(roles,['backend',...(Object.hasOwn(images,'clamav')?['clamav']:[]),'frontend','nginx','postgres']) &&
    roles.every(k=>typeof images[k]==='string' && /^sha256:[a-f0-9]{64}$/.test(images[k])) &&
    hash(roles.map(k=>[k,images[k]]))===s.rollbackReleaseSetSha256);
  const f = m.manifest;
  check(f.format==='sabalan-recovery' && f.formatVersion===2 && f.applicationTopology==='erp-only' &&
    f.packageType==='COMPLETE' && f.sanitized===false && f.commit===s.targetCommit &&
    m.inquiryRetirementArchive?.format==='sabalan-retired-inquiry-archive/v1' &&
    same(f.inquiryRetirementArchive,m.inquiryRetirementArchive) && Array.isArray(f.components));
  const paths = new Map();
  for (const item of f.components) {
    const p = item.path;
    check(typeof p==='string' && !p.includes('\\') && !p.startsWith('inquiry/') &&
      p.split('/').every(part=>!['','.','..'].includes(part)) && !paths.has(p) && digest(item.sha256) &&
      Number.isSafeInteger(item.size) && item.size>=0);
    paths.set(p,item.size);
  }
  const acl = ['database/protected-role-acls.json','recovery-coordination/deployment-protected-dormant-acl.json']
    .filter(p=>paths.has(p));
  check(acl.length===1 && paths.get(acl[0])>0 && paths.get('database/main.dump')>0 &&
    paths.get('recovery-coordination/deployment-protected-catalog-source.json')>0);
}

function pin(path,directory=false) {
  const x = fs.lstatSync(path,{bigint:true});
  check(fs.realpathSync(path)===path && x.uid===997n && (directory ?
    x.isDirectory() && !(x.mode & 0o022n) :
    x.isFile() && x.gid===997n && x.nlink===1n && (x.mode & 0o7777n)===0o600n && x.size>0n));
  return x;
}
function identity({dev,ino,ctimeNs,mtimeNs,size,mode,uid,gid,nlink}) {
  return [dev,ino,ctimeNs,mtimeNs,size,mode,uid,gid,nlink];
}

export function measureLegacyArchive(s) {
  const opened = [];
  try {
    scope(s);
    check(process.platform==='linux' && process.geteuid()===0);
    const store = '/srv/sabalanerp-recovery/checkpoints';
    const dir = store+'/'+s.releaseId;
    const name = s.deploymentId+'.sabrec';
    const paths = [store,dir,dir+'/'+name,dir+'/'+name+'.json'];
    const pins = paths.map((p,i)=>pin(p,i<2));
    function current() {
      check(same(fs.readdirSync(dir).sort(),[name,name+'.json']));
      paths.forEach((p,i)=>{
        check(pins[i].dev===pins[0].dev && same(identity(pin(p,i<2)),identity(pins[i])));
        if (i>=2) check(same(identity(fs.fstatSync(opened[i-2],{bigint:true})),identity(pins[i])));
      });
    }
    for (const path of paths.slice(2))
      opened.push(fs.openSync(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK));
    current();
    check(pins[3].size<=64n*1024n**2n);
    const raw = Buffer.alloc(Number(pins[3].size));
    for (let offset=0;offset<raw.length;) {
      const n=fs.readSync(opened[1],raw,offset,raw.length-offset,offset);
      check(n>0);
      offset+=n;
    }
    const side=JSON.parse(raw);
    check(raw.equals(Buffer.from(JSON.stringify(side,null,2)+'\n')));
    verifyLegacyMetadata(s,side,Number(pins[2].size),Number(pins[2].mtimeNs/1000000n));
    current();
    const scripts = fileURLToPath(new URL('.',import.meta.url)).replace(/\/$/,'');
    const base=fs.lstatSync(scripts);
    check(base.isDirectory() && base.uid===0 && !(base.mode & 0o022) && fs.realpathSync(scripts)===scripts);
    const program='import sys; sys.path.insert(0,sys.argv[1]); from erp_legacy_archive import _measure; _measure()';
    const plaintextSha256 = execFileSync('/usr/bin/python3',['-IB','-c',program,scripts,s.checkpointSha256],{
      cwd:'/',env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},maxBuffer:128,encoding:'ascii',
      stdio:[opened[0],'pipe','ignore','ignore','ignore','ignore','ignore','ignore','ignore',9]
    });
    current();
    check(digest(plaintextSha256));
    const {deploymentId,rollbackInventory,checkpointSha256:legacyCheckpoint,canonicalMetadataSha256} = s;
    const independentReadback = hash({format:'sabalan-biometric-legacy-readback/v1',deploymentId,
      rollbackInventory,legacyCheckpoint,canonicalMetadataSha256,sidecarSha256:sha(raw),plaintextSha256});
    return Object.freeze({legacyCheckpoint,independentReadback,rollbackInventory});
  } catch { throw new Error('BIOMETRIC_LEGACY_ARCHIVE_UNPROVEN'); }
  finally { for (const fd of opened) fs.closeSync(fd); }
}
