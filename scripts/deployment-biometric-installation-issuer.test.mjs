import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import child from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {createHash, generateKeyPairSync, verify} from 'node:crypto';
import {issueBiometricInstallationGate} from '../deploy/scripts/biometric-installation-issuer.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const file = obj => Buffer.from(JSON.stringify(obj) + '\n');
const operationId = hash('preflight'), command = 'installation-preflight', kind = 'installation-gate';
const storage = '/srv/sabalanerp-recovery/checkpoints';
const prefix = storage + '/' + operationId + '-' + kind;
const custody = '/run/sabalan-biometric-review/' + operationId + '/' + kind;
const keys = '/etc/sabalan/biometric-admission';

// Emulate only the Linux storage owner, FD 9 and filesystem. The issuer,
// locked validator, Ed25519 and response verifier are the shipping code.
function host(t) {
  const {publicKey, privateKey} = generateKeyPairSync('ed25519');
  const validFrom = Date.now() - 100, expiresAt = validFrom + 51000;
  const repository = '/opt/sabalanerp', sessionPath = '/reports/active-deployment-session.json';
  const approvalSha256 = hash('approval'), maintenanceSha256 = hash('maintenance'), phase = 'PREFLIGHT';
  const input = {repository, sessionPath, command, phase, approvalSha256, maintenanceSha256};
  const installationRequestSha256 = hash(JSON.stringify(Object.keys(input).sort().map(k => [k,input[k]])));
  const binding = {command, phase, approvalSha256, maintenanceSha256, installationRequestSha256,
    rollbackReleaseSetSha256:null, reviewExpiresAt:expiresAt};
  const request = file({format:'sabalan-biometric-review/v1', kind, operationId, ...binding});
  const manifest = {format:'sabalan-biometric-recovery-handoff/v1', maintenanceSha256};
  for (const role of ['custody','earlyRecovery','interruptionRecovery','carrierStaging',
    'generationOneHandoff','enrolledRollback','publicationGates']) manifest[role] = hash(role);
  const recoveryHandoff = hash(JSON.stringify(manifest)), target = 'production';
  const source = file({format:'sabalan-biometric-source-observation/v1', target, repository, sessionPath,
    maintenanceSha256, recoveryHandoff, rollbackReleaseSet:null, registry:'absent', generation:0,
    priorEnrollment:'absent', recoveryReference:null, journalAnchor:null, cut:null, heartbeat:null});
  const requestSha256 = hash(request), sourceSha256 = hash(source);
  const policy = file({format:'sabalan-biometric-review-policy/v1', target, kind, operationId, command,
    validFrom, validUntil:expiresAt, requestSha256, sourceSha256, manifest, recoveryHandoff,
    sessionPath, approvalSha256, maintenanceSha256, rollbackReleaseSetSha256:null,
    registryJournalSha256:null, deploymentJournalSha256:null});
  const decision = file({format:'sabalan-biometric-issuer-decision/v1', target, kind, operationId,
    command, approved:true, requestSha256, policySha256:hash(policy), sourceSha256, approvalSha256,
    maintenanceSha256, recoveryHandoff, validFrom, expiresAt});
  const files = new Map([[prefix+'.json',request],[custody+'.source.json',source],
    [custody+'.policy.json',policy],[custody+'.decision.json',decision],
    [keys+'/issuer.der',publicKey.export({format:'der',type:'spki'})],
    [keys+'/issuer.pem',Buffer.from(privateKey.export({format:'pem',type:'pkcs8'}))]]);
  const dirs = new Set(['/srv','/srv/sabalanerp-recovery',storage,'/srv/sabalanerp-recovery/biometric-issuer',
    '/etc','/etc/sabalan',keys,'/run/sabalan-biometric-review','/run/sabalan-biometric-review/'+operationId]);
  const lock = '/run/lock/sabalan-backup-storage.lock';
  const stat = (name,options) => {
    if (name === 9) name = lock;
    if (!dirs.has(name) && !files.has(name) && name !== lock) {
      if (options?.throwIfNoEntry === false) return;
      throw new Error('missing fixture '+name);
    }
    const number = options?.bigint ? BigInt : Number;
    const remote = name.startsWith(storage);
    return {uid:number(remote ? 501 : 0),gid:number(501),dev:number(1),ino:number(31),nlink:number(1),
      size:number(files.get(name)?.length ?? 0),mode:number(dirs.has(name) ? 0o700 : remote ? 0o600 : 0o400),
      isDirectory:()=>dirs.has(name),isFile:()=>!dirs.has(name),isSymbolicLink:()=>false};
  };
  const os = {locked:true};
  const operations = {
    lstatSync:stat, fstatSync:stat, realpathSync:path=>path, openSync:path=>path,
    readFileSync:name=>name==='/proc/self/fdinfo/9' ? (os.locked ? 'lock: 1: FLOCK ADVISORY WRITE 1 08:02:31 0 EOF' : '') : Buffer.from(files.get(name)),
    readSync:(name,buf,offset,size,pos)=>files.get(name).copy(buf,offset,pos,pos+size),
    mkdirSync:name=>{assert.ok(!dirs.has(name));dirs.add(name)},
    writeFileSync:(name,data)=>files.set(name,Buffer.from(data)),
    linkSync:(from,to)=>{assert.ok(!files.has(to));files.set(to,files.get(from))},
    unlinkSync:name=>files.delete(name),fchownSync:()=>{},fsyncSync:()=>{},closeSync:()=>{}
  };
  const platform = Object.getOwnPropertyDescriptor(process,'platform');
  Object.defineProperty(process,'platform',{value:'linux'});
  const uid = process.geteuid;
  process.geteuid = ()=>0;
  t.after(()=>{
    Object.defineProperty(process,'platform',platform);
    if (uid) process.geteuid = uid;
    else delete process.geteuid;
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  for (const [name,fn] of Object.entries(operations)) t.mock.method(fs,name,fn);
  t.mock.method(child,'execFileSync',()=>Buffer.from('501'));
  syncBuiltinESMExports();
  return {files,os,publicKey,requestSha256,binding};
}

test('independent preflight publishes a client-verifiable decision for the exact request',async t=>{
  const {files,publicKey,requestSha256,binding} = host(t);
  await issueBiometricInstallationGate(operationId,command);
  const envelope = JSON.parse(files.get(prefix+'.signed'));
  const payload = Buffer.from(envelope.payload,'base64');
  assert.ok(verify(null,Buffer.concat([Buffer.from('sabalan-biometric-independent/v1\n'),payload]),
    publicKey,Buffer.from(envelope.signature,'base64')));
  const signed = JSON.parse(payload);
  assert.equal(signed.requestSha256,requestSha256);
  assert.deepEqual(signed.proof.binding,binding);
  assert.equal(signed.approved,true);
});

test('deleting the published response cannot reopen the operation',async t=>{
  const {files} = host(t);
  await issueBiometricInstallationGate(operationId,command);
  files.delete(prefix+'.signed');
  await assert.rejects(issueBiometricInstallationGate(operationId,command),/ISSUANCE_UNPROVEN/);
  assert.ok(!files.has(prefix+'.signed'));
});

test('policy and source files do not replace the independently authorized decision',async t=>{
  const {files} = host(t);
  const name = custody+'.decision.json';
  const decision = JSON.parse(files.get(name));
  for (const change of [{approved:false},{sourceSha256:hash('another')},{policySha256:hash('another')},
    {expiresAt:decision.expiresAt+1},{command:'installation-drain'}]) {
    files.set(name,file({...decision,...change}));
    await assert.rejects(issueBiometricInstallationGate(operationId,command),/ISSUANCE_UNPROVEN/);
  }
  files.delete(name);
  await assert.rejects(issueBiometricInstallationGate(operationId,command),/ISSUANCE_UNPROVEN/);
  assert.ok(!files.has(prefix+'.signed'));
});

for (const change of ['lock','decision','source','issuer pin','signing key','existing response']) {
  test('publication fails closed after staging on change to '+change,async t=>{
    const {files,os} = host(t);
    const existing = file({previous:true});
    t.mock.method(fs,'fchownSync',()=>{
      if (change==='lock') os.locked = false;
      if (change==='decision') files.delete(custody+'.decision.json');
      if (change==='source') files.delete(custody+'.source.json');
      if (change==='issuer pin') files.delete(keys+'/issuer.der');
      if (change==='signing key') files.delete(keys+'/issuer.pem');
      if (change==='existing response') files.set(prefix+'.signed',existing);
    });
    await assert.rejects(issueBiometricInstallationGate(operationId,command),/ISSUANCE_UNPROVEN/);
    assert.deepEqual(files.get(prefix+'.signed'),change==='existing response' ? existing : undefined);
  });
}

test('corrupt staged response is never linked into the checkpoint tree',async t=>{
  const {files} = host(t);
  t.mock.method(fs,'fchownSync',fd=>files.set(fd,file({tampered:true})));
  await assert.rejects(issueBiometricInstallationGate(operationId,command),/ISSUANCE_UNPROVEN/);
  assert.ok(!files.has(prefix+'.signed'));
});

test('loss of evidence during the original locked second read stops before reservation',async t=>{
  const {files} = host(t);
  const original = fs.readFileSync;
  const source = files.get(custody+'.source.json');
  let once = true;
  t.mock.method(fs,'readFileSync',(...args)=>{
    if (once && args[0]===custody+'.decision.json') {
      files.delete(custody+'.source.json');
      once = false;
    }
    return original(...args);
  });
  await assert.rejects(issueBiometricInstallationGate(operationId,command),/ISSUANCE_UNPROVEN/);
  assert.ok(!files.has(prefix+'.signed'));
  files.set(custody+'.source.json',source);
  await issueBiometricInstallationGate(operationId,command);
  assert.ok(files.has(prefix+'.signed'));
});

test('a preflight can never supply another command or arbitrary payload',async t=>{
  const {files} = host(t);
  for (const other of ['installation-prepare','installation-drain','installation-inventory',
    'installation-drain-check','installation-stage','installation-completion',{}]) {
    await assert.rejects(issueBiometricInstallationGate(operationId,other),/ISSUANCE_UNPROVEN/);
  }
  assert.ok(!files.has(prefix+'.signed'));
});
