// Independent backup owner only. Standard input and output belong exclusively
// to the authenticated administrator relay. The transfer account supplies no
// mandate, expected member hash, source observation or journal.
import fs from 'node:fs';
import {createHash,randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual as same} from 'node:util';
import {withIndependentPc03} from './biometric-registry-issuer-validation.mjs';
import {verifyPc03Journal} from './biometric-pc03.mjs';

const root='/run/sabalan-biometric-review';
const keys='/etc/sabalan/biometric-admission';
const store='/srv/sabalanerp-recovery/checkpoints';
const incoming=store+'/biometric-registry';
const ledger='/srv/sabalanerp-recovery/biometric-issuer';
const scripts=fileURLToPath(new URL('.',import.meta.url)).replace(/\/$/,'');
const lock='/run/lock/sabalan-backup-storage.lock';
const environment={PATH:'/usr/bin:/bin',LC_ALL:'C'};
const sha=data=>createHash('sha256').update(data).digest('hex');
const digest=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const file=value=>Buffer.from(JSON.stringify(value)+'\n');
const failure=()=>new Error('ERP_PC03_REVIEW_UNPROVEN');
function check(ok) { if (!ok) throw failure(); }

function held() {
  check(process.platform==='linux' && process.geteuid()===0);
  const a=fs.lstatSync(lock,{bigint:true}),b=fs.fstatSync(9,{bigint:true});
  check(fs.realpathSync(lock)===lock && a.isFile() && a.uid===0n && a.nlink===1n &&
    !(a.mode & 0o022n) && a.dev===b.dev && a.ino===b.ino &&
    fs.readFileSync('/proc/self/fdinfo/9','utf8').split('\n').some(line=>
      /^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+[a-f0-9]+:[a-f0-9]+:\d+\s+0\s+EOF$/.test(line) &&
      line.endsWith(':'+a.ino+' 0 EOF')));
  return [a.dev,a.ino];
}

function directory(path,uid=0) {
  const d=fs.lstatSync(path,{bigint:true});
  check(d.isDirectory() && fs.realpathSync(path)===path && d.uid===BigInt(uid) && (d.mode & 0o7777n)===0o700n);
  return [d.dev,d.ino];
}

function read(path,uid,limit) {
  const first=fs.lstatSync(path,{bigint:true});
  check(first.uid===BigInt(uid) && first.isFile() && first.nlink===1n && first.size>0n && first.size<=BigInt(limit) &&
    (first.mode & 0o7777n)===(uid?0o600n:0o400n) && fs.realpathSync(path)===path);
  const stable=s=>s.ino===first.ino && s.dev===first.dev && s.ctimeNs===first.ctimeNs && s.size===first.size;
  const fd=fs.openSync(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try {
    check(stable(fs.fstatSync(fd,{bigint:true})));
    const bytes=Buffer.alloc(Number(first.size));
    for (let offset=0;offset<bytes.length;) {
      const n=fs.readSync(fd,bytes,offset,bytes.length-offset,offset);
      check(n>0);
      offset+=n;
    }
    check(stable(fs.fstatSync(fd,{bigint:true})) && stable(fs.lstatSync(path,{bigint:true})));
    return bytes;
  } finally { fs.closeSync(fd); }
}

function write(path,bytes) {
  const fd=fs.openSync(path,'wx',0o400);
  try { fs.writeFileSync(fd,bytes); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}
function sync(path) {
  const fd=fs.openSync(path,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function json(bytes) {
  const value=JSON.parse(bytes);
  check(bytes.equals(file(value)));
  return value;
}
function journal(text) {
  check(typeof text==='string' && text.endsWith('\n') && Buffer.byteLength(text)<=16*1024**2);
  let previous=null;
  return text.slice(0,-1).split('\n').map((line,i)=>{
    const row=json(Buffer.from(line+'\n'));
    const {hash,...body}=row;
    check(row.sequence===i+1 && row.previousHash===previous && hash===sha(JSON.stringify(body)));
    previous=hash;
    return row;
  });
}

// This function executes only inside the pinned, networkless recovery image.
// No decrypted material, key, parser errors or workstation names are returned.
async function isolatedRegistryRead() {
  const fs=require('node:fs'),crypto=require('node:crypto');
  const recoveryModule='/app/dist/services/recoveryCrypto.js';
  const {decryptRecoveryArchive}=require(recoveryModule);
  const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
  function requireValid(ok) { if (!ok) throw new Error(); }
  process.umask(0o077);
  const mounts=fs.readFileSync('/proc/self/mountinfo','utf8').trim().split('\n').map(line=>line.split(' '));
  requireValid(process.platform==='linux' && process.geteuid()===0 && fs.statfsSync('/tmp').type===0x01021994);
  for (const [name,mode] of [['/tmp','rw'],['/key.pem','ro']]) {
    const matches=mounts.filter(fields=>fields[4]===name);
    requireValid(matches.length===1 && matches[0][5].split(',').includes(mode));
  }
  const stat=fs.lstatSync('/key.pem');
  requireValid(stat.uid===0 && stat.isFile() && stat.nlink===1 && (stat.mode & 0o7777)===0o400 &&
    stat.size>0 && stat.size<=65536);
  const pem=fs.readFileSync('/key.pem');
  let key;
  try { key=crypto.createPrivateKey(pem); } finally { pem.fill(0); }
  requireValid(key.asymmetricKeyType==='rsa');
  const input=Buffer.alloc(2500000);
  let length=0;
  for await (const chunk of process.stdin) {
    requireValid(length+chunk.length<=input.length);
    length+=chunk.copy(input,length);
  }
  const rows=JSON.parse(input.subarray(0,length));
  requireValid(Array.isArray(rows) && rows.length>=1 && rows.length<=3);
  const result=[];
  let baseHash;
  for (const [i,row] of rows.entries()) {
    const cipher=Buffer.from(row.packet,'base64');
    requireValid(cipher.length<=600000 && hash(cipher)===row.reference);
    const dir=fs.mkdtempSync('/tmp/pc03-');
    fs.writeFileSync(dir+'/cipher',cipher,{flag:'wx',mode:0o600});
    await decryptRecoveryArchive(dir+'/cipher',dir+'/plain',key,row.reference);
    const info=fs.lstatSync(dir+'/plain');
    requireValid(info.isFile() && info.nlink===1 && info.size>0 && info.size<=529096);
    const plain=fs.readFileSync(dir+'/plain');
    try {
      const end=plain.indexOf(10);
      requireValid(end>0 && end<4096);
      const binding=plain.subarray(0,end), member=plain.subarray(end+1);
      const {schema,base,entries}=JSON.parse(member);
      const proposed=i===2;
      requireValid(schema==='sabalan-biometric-registry/v1' && member.length<=525000 &&
        member.equals(Buffer.from(JSON.stringify({schema,base,entries}))) &&
        base && !Array.isArray(base) && Object.hasOwn(base,'SABALAN-ACCOUNTING-PC02') &&
        Object.hasOwn(base,'SABALAN-LAPTOP-BIOMINI') && !Object.hasOwn(base,'SABALAN-ACCOUNTING-PC03') &&
        entries && !Array.isArray(entries) && typeof entries==='object' &&
        JSON.stringify(Object.keys(entries))===JSON.stringify(proposed?['SABALAN-ACCOUNTING-PC03']:[]));
      baseHash??=hash(JSON.stringify(base));
      requireValid(hash(JSON.stringify(base))===baseHash);
      const ids=new Set(),keys=new Set();
      for (const [id,station] of Object.entries({...base,...entries})) {
        const {commandSecretBase64,activeTransportKeyId,transportKeysBase64}=station;
        requireValid(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id) && !ids.has(id.toUpperCase()) &&
          Object.keys(station).sort().join(',')==='activeTransportKeyId,commandSecretBase64,transportKeysBase64' &&
          typeof activeTransportKeyId==='string' && Object.hasOwn(transportKeysBase64,activeTransportKeyId) &&
          typeof transportKeysBase64==='object' && !Array.isArray(transportKeysBase64) &&
          Object.keys(transportKeysBase64).every(k=>/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(k)) &&
          (id!=='SABALAN-ACCOUNTING-PC03' || (activeTransportKeyId==='transport-v1' &&
            Object.keys(transportKeysBase64).length===1)));
        ids.add(id.toUpperCase());
        for (const value of [commandSecretBase64,...Object.values(transportKeysBase64)]) {
          const bytes=Buffer.from(value,'base64');
          requireValid(bytes.length===32 && bytes.toString('base64')===value && !keys.has(value));
          keys.add(value);
        }
      }
      result.push(hash(binding)+hash(member));
    } finally { plain.fill(0); }
  }
  process.stdout.write(result.join(''));
}

const custodyProgram=String.raw`
import json, os, re, resource, signal, stat, subprocess, sys
sys.path.insert(0,sys.argv[1])
from erp_worker_custody import _dispose, _key_pin
from erp_sms_custody import _storage_lock
from independent_drill_restore import DOCKER, IMAGE, KEY, SAFE, docker, require
require(sys.flags.isolated and sys.dont_write_bytecode and sys.argv[0]=='-c')
for fd in (0,1):
    m=os.fstat(fd).st_mode
    require(stat.S_ISFIFO(m) or stat.S_ISSOCK(m))
resource.setrlimit(resource.RLIMIT_CORE,(0,0))
os.umask(0o077)
held=_storage_lock(9)
key=_key_pin()
data=sys.stdin.buffer.read(2500001)
require(0<len(data)<=2500000)
for sig in (signal.SIGINT,signal.SIGHUP,signal.SIGTERM):
    signal.signal(sig,signal.SIG_IGN)
cid=docker("create","-i","--network=none","--read-only","--pull=never","--log-driver=none",
           "--ulimit=core=0","--security-opt=no-new-privileges","--cap-drop=ALL","--user=0:0",
           "--workdir=/app","--entrypoint=/usr/local/bin/node","--restart=no","--pids-limit=32",
           "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=8m,mode=0700","--memory=256m","--memory-swap=256m",
           "--mount",f"type=bind,src={KEY},dst=/key.pem,readonly",IMAGE,"-e",sys.argv[2])
require(re.fullmatch("[a-f0-9]{64}",cid))
try:
    info,=json.loads(docker("inspect","--type=container",cid))
    host=info["HostConfig"]
    mount,=info["Mounts"]
    require(info["Id"]==cid and info["Image"]==IMAGE and info["State"]["Status"]=="created"
            and host["NetworkMode"]=="none" and host["ReadonlyRootfs"] and not host["Privileged"]
            and host["LogConfig"]["Type"]=="none" and mount["Type"]=="bind"
            and mount["Source"]==str(KEY) and mount["Destination"]=="/key.pem" and not mount["RW"]
            and _key_pin()==key and _storage_lock(9)==held)
    result=subprocess.run([*DOCKER,"start","-ai",cid],input=data,env=SAFE,check=True,
                          stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=12)
    require(docker("inspect","--type=container","--format",
                   "{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}",cid)=="exited 0 false")
finally:
    _dispose(cid)
require(_storage_lock(9)==held and _key_pin()==key and re.fullmatch(b"(?:[a-f0-9]{128}){1,3}",result.stdout))
require(sys.stdout.buffer.write(result.stdout)==len(result.stdout))
sys.stdout.buffer.flush()
`;

// The observer supplies complete stored rows in journal order, never a path.
// The approved digest must come from an independently restored original.
export function measureRegistryMembers({records,initialMemberSha256,proposedMemberSha256=null}) {
  check(Array.isArray(records) && digest(initialMemberSha256) &&
    (proposedMemberSha256===null ? [1,2].includes(records.length) :
      records.length===3 && digest(proposedMemberSha256) && initialMemberSha256!==proposedMemberSha256));
  const owner=held();
  const uid=Number(execFileSync('/usr/bin/id',['-u','sabalan-backup'],{
    env:environment,timeout:2000,stdio:['ignore','pipe','ignore']}).toString().trim());
  check(Number.isSafeInteger(uid) && uid>0);
  const paths=()=>[directory(scripts),directory(store,uid),directory(incoming,uid)];
  const dirs=paths();
  check(dirs[1][0]===dirs[2][0]);
  const refs=new Set();
  const packets=records.map((row,i)=>{
    const {reference,...details}=row.details;
    const {action,phase,previous}=details;
    check(row.phase==='BIOMETRIC_REGISTRY' && row.event==='stored' && digest(reference) &&
      !refs.has(reference) && !Object.hasOwn(details,'deploymentId') && digest(details.operationId) &&
      (i===0 ? action==='initialize' && phase==='initial' && previous===null :
        previous===records[0].details.reference && action===(records.length===2?'checkpoint':'add') &&
        phase===(i===1?'current':'proposed')));
    refs.add(reference);
    const bytes=read(incoming+'/'+reference+'.sabrec',uid,600000);
    check(sha(bytes)===reference && bytes.subarray(0,8).equals(Buffer.from('SABREC01')));
    const end=12+bytes.readUInt32BE(8);
    check(end>12 && end<=16396 && end+16<bytes.length);
    const h=JSON.parse(bytes.subarray(12,end));
    check(h.format==='sabalan-recovery' && h.version===2 && h.cipher==='aes-256-gcm' &&
      h.keyWrapping==='multi-recipient-v1' && same(h.recipients.map(r=>[r.keyId,r.algorithm]),
        [['local-rollback','scrypt-aes-256-gcm'],['remote-recovery','rsa-oaep-sha256']]));
    return {reference,packet:bytes.toString('base64'),size:bytes.length,
      bindingSha256:sha(JSON.stringify({deploymentId:row.deploymentId,...details}))};
  });
  const current=()=>{
    check(same(owner,held()) && same(paths(),dirs));
    for (const reference of refs)
      check(sha(read(incoming+'/'+reference+'.sabrec',uid,600000))===reference);
  };
  current();
  const program="'use strict';("+isolatedRegistryRead.toString()+")().catch(()=>{process.exitCode=1;});";
  const result=execFileSync('/usr/bin/python3',['-IB','-c',custodyProgram,scripts,program],{
    cwd:'/',env:environment,input:file(packets),maxBuffer:512,encoding:'utf8',
    stdio:['pipe','pipe','ignore','ignore','ignore','ignore','ignore','ignore','ignore',9]});
  current();
  const members={};
  check(result.length===128*packets.length);
  for (const [i,{reference,bindingSha256,size}] of packets.entries()) {
    const registryMemberSha256=i===2?proposedMemberSha256:initialMemberSha256;
    check(result.slice(i*128,(i+1)*128)===bindingSha256+registryMemberSha256);
    members[reference]={bindingSha256,registryMemberSha256,size,recipient:'remote-recovery'};
  }
  return {members,current};
}

async function observe(operationId,kind,until) {
  const challenge={format:'sabalan-biometric-observe/v1',operationId,command:'register-pc03',kind,
    nonce:randomBytes(32).toString('hex')};
  const input=process.stdin;
  check(!input.isTTY && !process.stdout.isTTY && Date.now()<until);
  const chunks=[];
  let length=0;
  const timer=setTimeout(()=>input.destroy(failure()),Math.min(13000,until-Date.now()));
  try {
    process.stdout.write(file(challenge));
    for await (const chunk of input.iterator({destroyOnReturn:false})) {
      length+=chunk.length;
      check(length<=52*1024**2 && Buffer.isBuffer(chunk));
      chunks.push(chunk);
      if (chunk.includes(10)) break;
    }
  } finally { clearTimeout(timer); }
  const {source,deployment,registry,archive,...echo}=json(Buffer.concat(chunks));
  check(same(echo,{...challenge,format:'sabalan-biometric-observation/v1'}) && Date.now()<until);
  return {source,deployment,registry,archive};
}

function authorize(m,kind,now) {
  check(m.format==='sabalan-pc03-mandate/v1' && m.target==='production' && m.approved===true &&
    ['registration','registration-prepared'].includes(kind) &&
    typeof m.releaseId==='string' && /^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release$/.test(m.releaseId) &&
    typeof m.targetCommit==='string' && /^[a-f0-9]{40}$/.test(m.targetCommit) &&
    [m.databaseOid,m.systemIdentifier].every(v=>typeof v==='string' && /^[1-9][0-9]*$/.test(v)) &&
    [m.bindingSha256,m.archiveSha256,m.maintenanceSha256,m.approvalSha256,
      m.admissions.registration,m.admissions['registration-prepared']].every(digest) &&
    new Set([m.approvalSha256,m.admissions.registration,m.admissions['registration-prepared']]).size===3 &&
    [m.validFrom,m.validUntil].every(Number.isSafeInteger) && m.validFrom<=now && now+30000<m.validUntil);
}

function evaluate(m,operationId,kind,reply) {
  const {source,deployment,registry,archive}=reply;
  const r=source.registration;
  const prepared=kind==='registration-prepared';
  const active=journal(deployment),history=journal(registry);
  const original=journal(archive);
  const first=active[0].details;
  check(source.purpose==='biometric-pc03' && source.approvalSha256===m.approvalSha256 &&
    first.purpose===source.purpose && first.approvalSha256===m.approvalSha256 &&
    first.bindingSha256===m.bindingSha256 && first.archiveSha256===m.archiveSha256 &&
    original.every(row=>row.deploymentId==='deploy-'+m.releaseId) && sha(archive)===m.archiveSha256 &&
    ['releaseId','targetCommit','databaseOid','systemIdentifier','bindingSha256','maintenanceSha256',
      'archiveSha256'].every(k=>r[k]===m[k]) &&
    r.actor===source.purpose && r.command==='register-pc03' && r.action==='add' &&
    r.workstationId==='SABALAN-ACCOUNTING-PC03' && /^deploy-pc03-[0-9a-f]{32}$/.test(r.deploymentId) &&
    r.phase==='LEASE_ACQUIRED' && r.generation===1 && r.heartbeat===active.at(-1).hash &&
    history.length===(prepared?12:7) && history[6].hash===r.journalAnchor &&
    history[1].details.reference===r.recoveryReference &&
    [r.currentMemberSha256,r.proposedMemberSha256].every(digest) && r.currentMemberSha256!==r.proposedMemberSha256 &&
    Number.isSafeInteger(r.leaseExpiresAt) && r.leaseExpiresAt>Date.now()+30000 &&
    !['format','kind','operationId','preparation','currentBackup'].some(k=>Object.hasOwn(r,k)));
  const binding={format:'sabalan-biometric-review/v1',kind,operationId,...r};
  const records=[history[1]];
  if (prepared) {
    binding.preparation={generation:2,previous:r.recoveryReference,reference:history[10].details.reference,
      operationId,journalAnchor:history[11].hash};
    binding.currentBackup=verifyPc03Journal(binding,history.slice(7),binding.preparation);
    records.push(history[8],history[10]);
  }
  return {binding,records};
}

// The same two readers and lease must survive both reviews. Bind each
// observation to the actual journal bytes checked by evaluate and re-read
// under the storage lock. The generation-one journalAnchor stays unchanged.
export function pc03SourceRecord(source,registry) {
  check(!Object.hasOwn(source,'registryJournalSha256') && typeof registry==='string');
  return file({...source,registryJournalSha256:sha(registry)});
}

// The private operation directory is never reused. Each stage also reserves
// the approved completed release on durable root storage. Altering the
// transfer account's request or signing it under another selector cannot
// create a second opportunity to add PC03.
export async function reviewPc03(operationId,kind) {
  try {
    check(digest(operationId) && ['registration','registration-prepared'].includes(kind));
    const owner=held();
    const prepared=kind==='registration-prepared';
    const uid=Number(execFileSync('/usr/bin/id',['-u','sabalan-backup'],{
      env:environment,timeout:2000,stdio:['ignore','pipe','ignore']}).toString().trim());
    check(Number.isSafeInteger(uid) && uid>0);
    const dirs=()=>[directory(root),directory(keys),directory(ledger),directory(store,uid),directory(incoming,uid)];
    const original=dirs();
    check(original[2][0]===original[3][0] && original[3][0]===original[4][0]);
    const approved=read(keys+'/pc03.json',0,16384);
    const m=json(approved);
    const started=Date.now();
    authorize(m,kind,started);
    let until=Math.min(started+28000,m.validUntil-30000);
    function current() {
      check(Date.now()>=started && Date.now()<until && same(held(),owner) && same(dirs(),original) &&
        read(keys+'/pc03.json',0,16384).equals(approved));
    }
    const reply=await observe(operationId,kind,until);
    current();
    const {source,deployment,registry,archive}=reply;
    const {binding,records}=evaluate(m,operationId,kind,reply);
    const {registration}=source;
    const validUntil=Math.min(m.validUntil,registration.leaseExpiresAt);
    until=Math.min(until,validUntil-30000);
    const requestFile=incoming+'/'+operationId+'-'+kind+'.json';
    const request=read(requestFile,uid,65536);
    const requestSha256=sha(request);
    check(same(json(request),binding));
    const prefix=root+'/'+operationId;
    const stem=prefix+'/'+kind+'.';
    const admission=ledger+'/pc03-'+m.releaseId;
    const anchor=file({operationId,mandateSha256:sha(approved),registrationSha256:sha(file(registration))});
    current();
    if (!prepared) {
      write(admission,anchor);
      sync(ledger);
      fs.mkdirSync(prefix,{mode:0o700});
      sync(root);
    } else {
      check(read(admission,0,4096).equals(anchor));
      const first=json(read(prefix+'/registration.decision.json',0,4096));
      check(first.operationId===operationId && first.kind==='registration' &&
        first.independentAdmission===m.admissions.registration && first.approved===true);
    }
    const parent=directory(prefix);
    const {members,current:recheckMembers}=measureRegistryMembers({records,
      initialMemberSha256:registration.currentMemberSha256,
      proposedMemberSha256:prepared?registration.proposedMemberSha256:null});
    const files=new Map([['source.json',pc03SourceRecord(source,registry)],['deployment.jsonl',Buffer.from(deployment)],
      ['archive.jsonl',Buffer.from(archive)],['registry.jsonl',Buffer.from(registry)],
      ['restore.json',file({format:'sabalan-biometric-restore-readiness/v1',operationId,requestSha256,members})]]);
    const sourceSha256=sha(files.get('source.json'));
    const independentAdmission=m.admissions[kind];
    const policy={format:'sabalan-biometric-review-policy/v1',target:'production',operationId,kind,registration,
      validFrom:started,validUntil,requestSha256,sourceSha256,independentAdmission,archiveSha256:m.archiveSha256,
      deploymentJournalSha256:sha(deployment),registryJournalSha256:sha(registry),restoreSha256:sha(files.get('restore.json'))};
    if (prepared) policy.registrationRequestSha256=sha(read(incoming+'/'+operationId+'-registration.json',uid,65536));
    files.set('policy.json',file(policy));
    const policySha256=sha(files.get('policy.json'));
    const verifyCut=()=>{
      current();
      check(same(directory(prefix),parent) && read(admission,0,4096).equals(anchor) &&
        read(requestFile,uid,65536).equals(request));
      recheckMembers();
    };
    verifyCut();
    for (const [name,bytes] of files) write(stem+name,bytes);
    sync(prefix);
    let proposal;
    const validate=()=>withIndependentPc03(operationId,kind,facts=>{
      check(facts.operationId===operationId && facts.kind===kind && facts.requestSha256===requestSha256 &&
        facts.sourceSha256===sourceSha256 && facts.policySha256===policySha256 &&
        facts.proof.independentAdmission===independentAdmission &&
        facts.proof.validFrom===started && facts.proof.expiresAt===validUntil &&
        same(facts.proof.registration,registration) && (!proposal || same(proposal,facts)));
      proposal=facts;
    });
    validate();
    const latest=await observe(operationId,kind,until);
    check(file(latest).equals(file(reply)));
    verifyCut();
    validate();
    check(proposal);
    write(stem+'decision.json',file({format:'sabalan-pc03-issuer-decision/v1',target:'production',kind,operationId,
      approved:true,requestSha256,policySha256,sourceSha256,independentAdmission,validFrom:started,expiresAt:validUntil}));
    sync(prefix);
    const {issuePc03Registration}=await import('./biometric-installation-issuer.mjs');
    verifyCut();
    await issuePc03Registration(operationId,kind);
  } catch { throw failure(); }
}
