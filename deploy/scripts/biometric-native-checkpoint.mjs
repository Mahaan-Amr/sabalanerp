import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {readPinnedContent} from './prebuilt-release-plan.mjs';
import {validateOriginalBackupRetentionResponse} from './backup-retention-host.mjs';

const reports = '/opt/sabalanerp/reports/deploy/';
const volumes = '/var/lib/docker/volumes/';
const coordination = volumes+'sabalanerp_recovery_coordination/_data/deployment-checkpoint.json';
const digest = value=>typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const sha = data=>createHash('sha256').update(data).digest('hex');
const failure = ()=>new Error('BIOMETRIC_NATIVE_CHECKPOINT_UNPROVEN');
function check(ok) { if (!ok) throw failure(); }

// Match deploymentCheckpointMetadataIdentity, including array order and no LF.
// PostgreSQL's JSONB text and the indented filesystem envelope use other bytes.
const sorted = value=>Array.isArray(value)?value.map(sorted):value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key=>[key,sorted(value[key])])) : value;
const canonical = value=>JSON.stringify(sorted(value));

function stamp(path, modes) {
  const stat = fs.lstatSync(path,{bigint:true});
  check(stat.isFile() && stat.uid === 0n && stat.gid === 0n && stat.nlink === 1n &&
    modes.includes(stat.mode & 0o7777n) && fs.realpathSync(path) === path);
  return [stat.dev,stat.ino,stat.size,stat.mode,stat.mtimeNs,stat.ctimeNs];
}

function retention(deploymentId, read) {
  const suffix = deploymentId+'-AFTER_CHECKPOINT.json';
  const raw = read(reports+'remote-retention-'+suffix,0o400n,8*1024**2);
  const holdBytes = read(reports+'retention-holds-'+suffix,0o400n,1024**2);
  const holds = JSON.parse(holdBytes);
  const receipt = JSON.parse(raw);
  const {request,originalHostOwner,originalSsh,responseRawBase64} = receipt;
  check(raw.equals(Buffer.from(canonical(receipt)+'\n')) &&
    receipt.format === 'sabalan-original-host-backup-retention/v1' && receipt.deploymentId === deploymentId &&
    receipt.stage === 'AFTER_CHECKPOINT' && receipt.originalPipesClosed === true && digest(receipt.stderrSha256) &&
    !Object.hasOwn(receipt,'qaPlanSha256') && originalHostOwner.pid !== originalSsh.pid &&
    [originalHostOwner,originalSsh].every(p=>Number.isSafeInteger(p.pid) && p.pid>0 && p.code===0 && p.signal===null));
  check(Array.isArray(holds) && holds.length<=4096 && new Set(holds).size === holds.length &&
    holds.every(id=>typeof id === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(id)) &&
    holdBytes.equals(Buffer.from(JSON.stringify(holds)+'\n')) && digest(request.requestId) &&
    same(request,{format:'sabalan-restricted-backup-retention-request/v1',deploymentId,
      requestId:request.requestId,protectedCheckpointIds:holds}));
  const bytes = Buffer.from(responseRawBase64,'base64');
  check(bytes.toString('base64') === responseRawBase64 && sha(bytes) === receipt.responseSha256);
  const {plan,audit,retainedPoints} = validateOriginalBackupRetentionResponse(request,bytes);
  // A fresh active point is kept by ID. The drilled replacements carry raw
  // remote sidecar hashes and cannot supply this point's canonical digest.
  const {keepIds,deleteIds} = plan;
  check(Array.isArray(keepIds) && Array.isArray(deleteIds) && keepIds.includes(deploymentId) &&
    new Set([...keepIds,...deleteIds]).size === keepIds.length+deleteIds.length &&
    deleteIds.every(id=>!holds.includes(id)) && same(audit.map(item=>item.id),deleteIds) &&
    audit.every(item=>item.result === 'DELETED' && item.reason === 'TWO_VERIFIED_COMPLETE_RECOVERY_POINTS') &&
    (!deleteIds.length || retainedPoints.length === 2) &&
    new Set(retainedPoints.map(point=>point.id)).size === retainedPoints.length &&
    retainedPoints.every(point=>point.id !== deploymentId && keepIds.includes(point.id)));
}

function verifyMetadata(session,lease,checkpoint) {
  const {deploymentId,releaseId,targetCommit,rollbackReleaseSet} = session;
  const {manifest,remoteFingerprint,compatibility,size} = checkpoint;
  const local = '/app/storage/recovery/packages/'+deploymentId+'.sabrec';
  check(/^deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release$/.test(deploymentId) &&
    deploymentId === 'deploy-'+releaseId && /^[a-f0-9]{40}$/.test(targetCommit) &&
    session.bootstrap === false && session.previousApplicationTopology === 'erp-only' &&
    session.targetApplicationTopology === 'erp-only' &&
    session.phase === 'REMOTE_CHECKPOINT_VERIFIED' &&
    Array.isArray(lease.holder) && lease.holder.length===2 && Number.isSafeInteger(lease.holder[0]) && lease.holder[0]>1 &&
    typeof lease.holder[1]==='string' && /^[0-9]+[.][0-9]+$/.test(lease.holder[1]) &&
    Number.isSafeInteger(lease.expires) && lease.expires>Date.now()+30000 &&
    [lease.databaseOid,lease.systemIdentifier].every(value=>typeof value==='string' && /^[1-9][0-9]*$/.test(value)));
  check(checkpoint.id === deploymentId && checkpoint.deploymentId === deploymentId &&
    checkpoint.releaseId === releaseId && checkpoint.targetCommit === targetCommit &&
    checkpoint.captureMethod === 'PROTECTED_MAINTENANCE_COMPLETE' && checkpoint.archivePath === local &&
    checkpoint.localPath === local && checkpoint.remotePath === '/app/deployment-remote/'+releaseId+'/'+deploymentId+'.sabrec' &&
    same(checkpoint.sourceDatabase,{name:'sabalanerp',oid:lease.databaseOid,systemIdentifier:lease.systemIdentifier}) &&
    same(checkpoint.rollbackReleaseSet,rollbackReleaseSet) && rollbackReleaseSet.backend !== session.controlImage &&
    same(Object.keys(rollbackReleaseSet).sort(),['backend','frontend','nginx','postgres',
      ...(Object.hasOwn(rollbackReleaseSet,'clamav')?['clamav']:[])].sort()) &&
    Object.values(rollbackReleaseSet).every(image=>/^sha256:[a-f0-9]{64}$/.test(image)));
  check(digest(checkpoint.checksum) && digest(checkpoint.directCatalogReceiptSha256) &&
    Number.isSafeInteger(size) && size>0 && remoteFingerprint.size === size &&
    Number.isFinite(remoteFingerprint.mtimeMs) && remoteFingerprint.mtimeMs>0 &&
    ['manifestReadable','localVerified','remoteVerified','localRestoreVerified','restoreVerified'].every(k=>checkpoint[k]===true) &&
    checkpoint.independentRestoreVerified === false && compatibility.local.compatible === true &&
    same(compatibility.local,compatibility.remote) &&
    !['canonicalMetadata','canonicalMetadataSha256','metadataPath','lastDrill','protectedConfiguration','smsInstallation',
      'accountingRowsSha256','syntheticBinding'].some(key=>Object.hasOwn(checkpoint,key)));
  check(manifest.format === 'sabalan-recovery' && manifest.formatVersion === 2 && manifest.applicationTopology === 'erp-only' &&
    manifest.commit === targetCommit && manifest.packageType === 'COMPLETE' && manifest.sanitized === false &&
    same(manifest.inquiryRetirementArchive,checkpoint.inquiryRetirementArchive) &&
    Date.parse(manifest.createdAt)<=Date.parse(checkpoint.createdAt) && Date.parse(checkpoint.createdAt)<=Date.now());
  const paths = new Map();
  for (const component of manifest.components) {
    const {path,size,sha256} = component;
    check(!paths.has(path) && !path.includes('\\') && !path.startsWith('inquiry/') &&
      path.split('/').every(part=>part && part!=='.' && part!=='..') &&
      Number.isSafeInteger(size) && size>=0 && digest(sha256));
    paths.set(path,size);
  }
  const roles = ['database/protected-role-acls.json','recovery-coordination/deployment-protected-dormant-acl.json']
    .filter(path=>paths.has(path));
  check(roles.length===1 && paths.get(roles[0])>0 && paths.get('database/main.dump')>0 &&
    paths.get('recovery-coordination/deployment-protected-catalog-source.json')>0);
}

// The caller reads the active SQL lease and checkpointJson in one guarded
// statement before each observation. The backup owner separately verifies
// the encrypted payload and recipient. Never export the metadata itself.
export function observeNativeCheckpoint({session,lease,checkpoint}) {
  const buffers = [];
  try {
    verifyMetadata(session,lease,checkpoint);
    const archive = volumes+'sabalanerp_backend_recovery/_data/packages/'+session.deploymentId+'.sabrec';
    const pins = new Map();
    function pin(path,modes) {
      const current = stamp(path,modes);
      pins.set(path,{current,modes});
      return current;
    }
    function read(path,mode,maximum) {
      pin(path,[mode]);
      const bytes = readPinnedContent(path,undefined,{maximum});
      buffers.push(bytes);
      return bytes;
    }
    check(pin(archive,[0o600n,0o644n])[2] === BigInt(checkpoint.size));
    const local = read(archive+'.json',0o600n,64*1024**2);
    check(local.equals(read(coordination,0o600n,64*1024**2)));
    const envelope = JSON.parse(local);
    const canonicalMetadataSha256 = sha(canonical(checkpoint));
    check(local.equals(Buffer.from(JSON.stringify(envelope,null,2)+'\n')) &&
      same(envelope,{...checkpoint,canonicalMetadata:checkpoint,canonicalMetadataSha256,metadataPath:checkpoint.localPath+'.json'}));
    retention(session.deploymentId,read);
    for (const [path,{current,modes}] of pins) check(same(stamp(path,modes),current));
    check(lease.expires>Date.now()+30000);
    return Object.freeze({checkpointSha256:checkpoint.checksum,canonicalMetadataSha256});
  } catch { throw failure(); }
  finally { for (const bytes of buffers) bytes.fill(0); }
}
