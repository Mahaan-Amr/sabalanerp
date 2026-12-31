// Private backup root owner, authenticated administrator pipe only. This
// restores the original definitions into memory. No runtime is started and
// no independent database drill or subsequent deployment action is implied.
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual as same} from 'node:util';
import {previewInventory,previewBinding,check,sha,hash,digest} from './biometric-reader-preview-contract.mjs';
import {readPreviousWorkerIdentity} from './erp-worker-definition.mjs';
import {withRecoveredApis,apiRenderPin} from './erp-retained-api-recovery.mjs';
import {snapshot} from './biometric-registry-checkpoint.mjs';

const root='/run/sabalan-biometric-review';
const scripts=fileURLToPath(new URL('.',import.meta.url)).replace(/\/$/,'');
const lock='/run/lock/sabalan-backup-storage.lock';

function held() {
  check(process.platform==='linux' && process.geteuid()===0);
  const a=fs.lstatSync(lock,{bigint:true}),b=fs.fstatSync(9,{bigint:true});
  check(fs.realpathSync(lock)===lock && a.isFile() && a.uid===0n && a.nlink===1n &&
    !(a.mode & 0o022n) && a.dev===b.dev && a.ino===b.ino &&
    fs.readFileSync('/proc/self/fdinfo/9','utf8').split('\n').some(line=>
      /^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+[a-f0-9]+:[a-f0-9]+:\d+\s+0\s+EOF$/.test(line) &&
      line.endsWith(':'+a.ino+' 0 EOF')));
  return [a.dev,a.ino,...[root,scripts].map(dir=>{
    const d=fs.lstatSync(dir,{bigint:true});
    check(fs.realpathSync(dir)===dir && d.isDirectory() && d.uid===0n && (d.mode & 0o7777n)===0o700n);
    return [d.dev,d.ino];
  })];
}

function authorize(m,i) {
  const {databaseOid,systemIdentifier,observedAt}=i.preview;
  const now=Date.now();
  check(m.format==='sabalan-biometric-installation-mandate/v1' && m.approved===true && m.target==='production' &&
    m.sessionPath==='/opt/sabalanerp/reports/deploy/active-deployment-session.json' &&
    m.databaseOid===databaseOid && m.systemIdentifier===systemIdentifier &&
    ['deploymentId','releaseId','targetCommit','maintenanceSha256','rollbackReleaseSetSha256'].every(k=>m[k]===i[k]) &&
    !Object.hasOwn(m,'rollbackInventory') && [m.executorSha256,m.approvalSha256].every(digest) &&
    [m.validFrom,m.validUntil].every(Number.isSafeInteger) && m.validFrom<=now && m.validUntil>now+30000 &&
    observedAt<=now && now-observedAt<120000);
  const allowed=['installation-preflight','installation-inventory','installation-drain-check','installation-drain',
    'installation-drained','installation-drain-recover','installation-prepare','installation-stage','installation-initialize','early-rollback-carriers','enrolled-rollback-carriers','verify-enrollment'];
  check(Array.isArray(m.commands) && m.commands.includes('installation-preflight') &&
    new Set(m.commands).size===m.commands.length && m.commands.every(c=>allowed.includes(c)));
  if (m.commands.includes('verify-enrollment')) {
    const {approved,admissions} = m.enrollmentAuthorization;
    check(approved === true && m.commands.includes('installation-initialize') &&
      [admissions.carrier,admissions.deployment].every(digest) &&
      new Set([admissions.carrier,admissions.deployment,m.approvalSha256,
        m.earlyAuthorization.independentAdmission,m.returnAuthorization.independentAdmission]).size === 5);
  }
  if (m.commands.includes('early-rollback-carriers')) {
    const a=m.earlyAuthorization;
    check(a.approved===true && digest(a.independentAdmission) && a.independentAdmission!==m.approvalSha256 &&
      a.independentAdmission!==m.returnAuthorization.independentAdmission && same(a.phases,['MUTATION_STARTED']));
  }
  if (m.commands.includes('enrolled-rollback-carriers')) {
    const a=m.returnAuthorization;
    check(a.approved===true && digest(a.independentAdmission) && a.independentAdmission!==m.approvalSha256 &&
      Array.isArray(a.phases) && a.phases.length>0 &&
      a.phases.every(p=>['MUTATION_STARTED','MIGRATIONS_APPLIED','RELEASE_STARTED','GATES_PASSED'].includes(p)));
  }
  const manifest={format:'sabalan-biometric-recovery-handoff/v1',maintenanceSha256:i.maintenanceSha256};
  for (const role of ['custody','earlyRecovery','interruptionRecovery','carrierStaging',
    'generationOneHandoff','enrolledRollback','publicationGates']) {
    check(digest(m.manifest[role]));
    manifest[role]=m.manifest[role];
  }
  check(JSON.stringify(m.manifest)===JSON.stringify(manifest));
}

// The reservation is deliberately sticky on failure. Only ciphertext is
// retained. A fresh approved operation is required following a failed read.
function reserve(deploymentId,bytes) {
  const path=root+'/preview-'+deploymentId+'.sabrec';
  const fd=fs.openSync(path,'wx',0o400);
  try { fs.writeFileSync(fd,bytes); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  const dir=fs.openSync(root,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
  const first=fs.lstatSync(path,{bigint:true});
  return ()=>{
    const stat=fs.lstatSync(path,{bigint:true});
    check(stat.uid===0n && stat.isFile() && stat.nlink===1n && (stat.mode & 0o7777n)===0o400n &&
      stat.size===BigInt(bytes.length) && stat.dev===first.dev && stat.ino===first.ino &&
      stat.ctimeNs===first.ctimeNs && fs.realpathSync(path)===path);
    const raw=fs.readFileSync(path,{flag:fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW});
    check(raw.equals(bytes) && fs.lstatSync(path,{bigint:true}).ctimeNs===stat.ctimeNs);
    return raw;
  };
}

function recover(plaintext,payload,mandate,reference) {
  const {inventory:i,definitionSha256,initialMemberSha256}=payload;
  const binding=previewBinding(i,definitionSha256);
  const header=Buffer.from(JSON.stringify(binding)+'\n');
  check(plaintext.subarray(0,header.length).equals(header));
  const bytes=plaintext.subarray(header.length);
  const previous=readPreviousWorkerIdentity(bytes,i,binding);
  const saved=JSON.parse(bytes);
  const key='BIOMETRIC_WORKSTATIONS_JSON=';
  const values=saved.config.Env.filter(v=>v.startsWith(key));
  check(values.length===1 && !saved.config.Env.some(v=>v.startsWith('BIOMETRIC_WORKSTATION_REGISTRY_DIR=')));
  const base=JSON.parse(values[0].slice(key.length));
  check(base && typeof base==='object' && !Array.isArray(base) && Object.keys(base).length);
  const initial=snapshot(base,{});
  try { check(sha(initial)===initialMemberSha256); }
  finally { initial.fill(0); }
  const renders=[];
  withRecoveredApis(saved,i,(service,enrolled,bytes)=>{renders.push({service,enrolled,sha256:apiRenderPin(bytes,service)});});
  check(renders.length===2 && renders.every((item,n)=>item.service===i.carriers[1].service && item.enrolled===Boolean(n)));
  const {deploymentId,releaseId,targetCommit,maintenanceSha256,rollbackReleaseSetSha256,
    publicationSha256,rollbackBuildId,priorWorker,previousBackend,readers}=i;
  const rollbackInventory=hash({format:'sabalan-biometric-rollback-inventory/v1',inventory:i,definitionSha256,
    initialMemberSha256,environmentBindSha256:previous.environmentBindSha256,renders});
  const readbackSha256=hash({format:'sabalan-biometric-reader-readback/v1',reference,recipient:'remote-recovery',
    plaintextSha256:sha(plaintext),binding,rollbackInventory});
  const restoreSha256=hash({format:'sabalan-biometric-reader-definition-restore/v1',readbackSha256,previous,
    configSha256:hash(saved.config),hostConfigSha256:hash(saved.hostConfig),mountsSha256:hash(saved.mounts),
    initialMemberSha256,renders});
  const carriers=i.carriers.map(({service,image,mountsSha256,activeClaimSha256,status,health})=>({
    service,image,mountsSha256,activeClaimSha256,status,health,role:service==='backend'?'standalone':'erp-api',
    registry:'absent',workerSha256:priorWorker}));
  const readerRecovery={format:'sabalan-biometric-reader-recovery/v1',deploymentId,releaseId,targetCommit,
    maintenanceSha256,rollbackReleaseSetSha256,publicationSha256,rollbackBuildId,priorWorker,previousBackend,
    readers,carriers,rollbackInventory,workerSha256:priorWorker,executorSha256:mandate.manifest.earlyRecovery,
    readbackSha256,restoreSha256,inventorySha256:null,workerDefinitionSha256:null};
  const recovery={format:'sabalan-biometric-installation-recovery/v1',approvalSha256:mandate.approvalSha256,
    maintenanceSha256,initialMemberSha256,readerRecovery,legacy:null};
  return {mandate:{...mandate,rollbackInventory},recovery};
}

// Only a root-controlled caller may supply the approved mandate and the
// separately observed plan scope. No checkpoint request is an input.
export function verifyReaderPreview({scope,payload,mandate}) {
  let frame,plaintext;
  try {
    const original=held();
    const {inventory:i,definitionSha256,initialMemberSha256,ciphertext}=payload;
    check(same(payload,{format:'sabalan-biometric-reader-preview/v1',inventory:i,definitionSha256,initialMemberSha256,ciphertext}) &&
      same(i,previewInventory(scope,i,i.preview)) && digest(definitionSha256) && digest(initialMemberSha256) &&
      typeof ciphertext==='string' && ciphertext.length<=800000);
    authorize(mandate,i);
    const encrypted=Buffer.from(ciphertext,'base64');
    check(encrypted.length>28 && encrypted.toString('base64')===ciphertext);
    const reference=sha(encrypted);
    const read=reserve(i.deploymentId,encrypted);
    frame=Buffer.concat([Buffer.from(reference+definitionSha256,'ascii'),read()]);
    check(same(original,held()));
    const program='import sys; sys.path.insert(0,sys.argv[1]); from erp_worker_custody import _read_worker; _read_worker()';
    plaintext=execFileSync('/usr/bin/python3',['-IB','-c',program,scripts],{
      cwd:'/',env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},input:frame,maxBuffer:529096,
      stdio:['pipe','pipe','ignore','ignore','ignore','ignore','ignore','ignore','ignore',9]});
    const result=recover(plaintext,payload,mandate,reference);
    read();
    authorize(mandate,i);
    check(same(original,held()) && [result.mandate,result.recovery].every(obj=>Buffer.byteLength(JSON.stringify(obj))<16384));
    return result;
  } catch (error) {
    if (Buffer.isBuffer(error.stdout)) error.stdout.fill(0);
    throw new Error('ERP_READER_CUSTODY_UNPROVEN');
  } finally { plaintext?.fill(0); frame?.fill(0); }
}
