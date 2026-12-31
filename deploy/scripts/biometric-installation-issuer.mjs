import {recoveryIndex} from './biometric-recovery-issuer-policy.mjs';
import {collectInstallationReview} from './biometric-installation-review.mjs';
// Backup storage owner only, under its original exclusive FD 9. The owner
// authenticates the decision and observation through independent custody.
// No CLI, client-selected paths, caller-provided proofs or signing callbacks.
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash, createPrivateKey, createPublicKey, sign} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {readPinnedContent} from './prebuilt-release-plan.mjs';
import {verifyIndependentResponse} from './biometric-independent-response.mjs';
import {
  withIndependentBiometricPreflight, withIndependentReaderInventory,
  withIndependentDrainedReaders, withIndependentReturn, withIndependentInitialization, withIndependentPreparation, withIndependentStagedReaders,
  withIndependentReaderRecovery, withIndependentReaderDrainCheck, withIndependentReaderDrain, withIndependentWorkerStage, withIndependentPc03
} from './biometric-registry-issuer-validation.mjs';

const validators = new Map([
  ['installation-preflight',withIndependentBiometricPreflight],
  ['installation-inventory',withIndependentReaderInventory],
  ['installation-drain-check',withIndependentReaderDrainCheck],
  ['installation-drain',withIndependentReaderDrain],
  ['installation-drained',withIndependentDrainedReaders],
  ['installation-prepare',withIndependentPreparation],
  ['installation-stage',withIndependentWorkerStage]
]);
const keys = '/etc/sabalan/biometric-admission';
const recovery = '/srv/sabalanerp-recovery';
const ledger = recovery + '/biometric-issuer';
const storage = recovery + '/checkpoints';
const format = 'sabalan-biometric-independent/v1';
const file = obj => Buffer.from(JSON.stringify(obj) + '\n');
const read = (path,maximum) => readPinnedContent(path,undefined,{privatePlan:true,maximum});
function check(ok) { if (!ok) throw new Error('BIOMETRIC_INSTALLATION_ISSUANCE_UNPROVEN'); }

function directory(path,privateDir = false) {
  const stat = fs.lstatSync(path);
  check(fs.realpathSync(path) === path && stat.isDirectory() && stat.uid === 0 &&
    !(stat.mode & 0o022) && (!privateDir || (stat.mode & 0o7777) === 0o700));
  return stat;
}

const inner = kind => kind === 'installation' || kind === 'initial';
const enrollment = kind => kind === 'carrier' || kind === 'deployment';
const pc03 = kind => kind === 'registration' || kind === 'registration-prepared';

function decisionBytes(proposal) {
  const {operationId,kind,binding,requestSha256,policySha256,sourceSha256,
    recoveryHandoff,validFrom,expiresAt} = proposal;
  const {command,approvalSha256,maintenanceSha256} = binding;
  if (enrollment(kind)) return file({format:'sabalan-biometric-enrollment-decision/v1',target:'production',
    kind,operationId,command,approved:true,requestSha256,policySha256,sourceSha256,
    independentAdmission:proposal.proof.independentAdmission,validFrom:proposal.proof.validFrom,expiresAt:proposal.proof.expiresAt});
  if (inner(kind)) return file({format:'sabalan-biometric-initial-decision/v1',target:'production',
    kind,operationId,command,approved:true,requestSha256,policySha256,sourceSha256,
    independentAdmission:proposal.proof.independentAdmission,validFrom:proposal.proof.validFrom,expiresAt});
  if (kind === 'early-return' || kind === 'enrolled-return') return file({format:'sabalan-biometric-return-decision/v1',target:'production',
    kind,operationId,command,approved:true,requestSha256,policySha256,sourceSha256,
    independentAdmission:proposal.proof.independentAdmission,validFrom:proposal.proof.validFrom,expiresAt});
  return pc03(kind) ? file({format:'sabalan-pc03-issuer-decision/v1', target:'production',
    kind,operationId,approved:true,requestSha256,policySha256,sourceSha256,
    independentAdmission:proposal.proof.independentAdmission,validFrom:proposal.proof.validFrom,expiresAt})
    : file({format:'sabalan-biometric-issuer-decision/v1',target:'production',
    kind,operationId,command,approved:true,requestSha256,policySha256,sourceSha256,
    approvalSha256,maintenanceSha256,recoveryHandoff,validFrom,expiresAt});
}

function authorize(proposal,automatic) {
  const {kind,operationId} = proposal;
  const expected = decisionBytes(proposal);
  const decision = '/run/sabalan-biometric-review/' + operationId + '/' + kind + '.decision.json';
  if (automatic) automatic.current();
  else check(!fs.lstatSync(decision+'.automatic',{throwIfNoEntry:false}));
  check(read(decision,4096).equals(expected));
  for (const path of ['/etc','/etc/sabalan','/srv',recovery]) directory(path);
  directory(keys,true);
  const remote = fs.lstatSync(storage);
  if (pc03(kind) || inner(kind) || enrollment(kind)) {
    const dir = fs.lstatSync(storage+'/biometric-registry');
    check(dir.isDirectory() && fs.realpathSync(storage+'/biometric-registry') === storage+'/biometric-registry'
      && (dir.mode & 0o7777) === 0o700);
    check(dir.uid === remote.uid && dir.gid === remote.gid && dir.dev === remote.dev);
  }
  check(directory(ledger,true).dev === remote.dev && remote.isDirectory() && remote.uid > 0);
  const der = read(keys+'/issuer.der',128);
  const publicKey = createPublicKey({key:der,format:'der',type:'spki'});
  check(publicKey.asymmetricKeyType === 'ed25519' && publicKey.export({format:'der',type:'spki'}).equals(der));
  return {publicKey,uid:remote.uid,gid:remote.gid};
}

function issuerKey(publicKey) {
  const pem = read(keys+'/issuer.pem',512);
  try {
    const key = createPrivateKey({key:pem,format:'pem',type:'pkcs8'});
    check(key.asymmetricKeyType === 'ed25519' && createPublicKey(key).equals(publicKey));
    return key;
  } finally { pem.fill(0); }
}

function responseFor(proposal,publicKey) {
  const key = issuerKey(publicKey);
  const {kind,requestSha256,...claims} = proposal;
  const proof = enrollment(kind) || inner(kind) || pc03(kind) || kind === 'early-return' || kind === 'enrolled-return' ? proposal.proof : {...claims,format:kind==='reader-recovery-step'?'sabalan-biometric-reader-recovery-step/v1':'sabalan-biometric-installation-gate/v1',target:'production',
    independentAdmission:proposal.binding.approvalSha256};
  const payload = file({format,kind,approved:true,requestSha256,proof});
  const signature = sign(null,Buffer.concat([Buffer.from(format+'\n'),payload]),key);
  return file({payload:payload.toString('base64'),signature:signature.toString('base64')});
}

function syncDirectory(path) {
  const fd = fs.openSync(path,fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW|fs.constants.O_RDONLY);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

export async function issueBiometricInstallationGate(operationId,command) {
  return issue(operationId,'installation-gate',validators.get(command));
}

export async function issueEnrollment(operationId,kind) {
  check(enrollment(kind));
  const {collectEnrollmentReview} = await import('./biometric-enrollment-review.mjs');
  const automatic = await collectEnrollmentReview(operationId,kind);
  return issue(operationId,kind,automatic.validate,automatic);
}

export async function issuePc03Registration(operationId,kind) {
  check(pc03(kind));
  return issue(operationId,kind,(id,consume)=>withIndependentPc03(id,kind,consume));
}

export async function issueAutomaticInstallation(operationId,command,kind) {
  const returning = (kind === 'early-return' && command === 'early-rollback-carriers') ||
    (kind === 'enrolled-return' && command === 'enrolled-rollback-carriers');
  const initializing = command === 'installation-initialize' &&
    (inner(kind) || kind === 'installation-gate' || kind === 'installation-completion');
  const recovering = command === 'installation-drain-recover' && ['installation-gate','reader-recovery-step'].includes(kind);
  check(recovering || returning || initializing || (validators.has(command) && (kind === 'installation-gate' ||
    (kind === 'installation-staged' && command === 'installation-stage'))));
  for (const path of ['/etc','/etc/sabalan','/srv',recovery,'/run']) directory(path);

  const automatic = await collectInstallationReview(operationId,command,kind);
  const validate = recovering ? (id,consume)=>withIndependentReaderRecovery(id,kind,consume)
    : initializing ? (id,consume)=>withIndependentInitialization(id,kind,consume)
    : returning ? (id,consume)=>withIndependentReturn(id,consume,kind) : kind === 'installation-staged' ? withIndependentStagedReaders : validators.get(command);
  return issue(operationId,kind,validate,automatic);
}

export function checkStopSuccessor(before,after) {
  if(before.step==='api') {
    check(after.step==='worker' && same(before.readers[0],after.readers[0]));
    const [, ,finish,pid]=after.readers[1];
    check(pid===0 && same(after.readers[1],[...before.readers[1].slice(0,2),finish,0,before.readers[1][4]]));
    for(const [i,[cid,birth,end,oldPid]] of before.browsers.entries()) {
      const next=after.browsers[i];
      check(same(next,[cid,birth,oldPid?next[2]:end,0]) && (!oldPid || Date.parse(next[2])<=Date.parse(finish)));
    }
  } else {
    check(before.step==='worker' && Array.isArray(after) && after.length===2);
    for(const [i,[cid,birth,end,,claim]] of before.readers.entries()) {
      const [id,started,finished,,active]=after[i];
      check(id===cid && started===birth && claim===active && (!i || finished===end));
    }
  }
}

async function issue(operationId,kind,validate,automatic) {
  try {
    check(validate && typeof operationId === 'string' && /^[a-f0-9]{64}$/.test(operationId));
    // The automatic reader proof comes from the independently pinned
    // recovery file, outside the request validator. Bind both observations
    // identically, after rechecking the file and the original storage lock.
    function bindCustody(facts) {
      check(facts.kind === kind);
      if (!automatic?.readerCustodySha256 || kind !== 'installation-gate') return facts;
      automatic.current();
      check(!Object.hasOwn(facts,'readerCustodySha256') &&
        /^[a-f0-9]{64}$/.test(automatic.readerCustodySha256));
      return Object.freeze({...facts,readerCustodySha256:automatic.readerCustodySha256});
    }
    let proposal;
    await validate(operationId,facts=>{
      if (!automatic) authorize(facts);
      proposal = bindCustody(facts);
    });
    if (automatic) {
      automatic.current();
      check(proposal.policySha256 === automatic.policySha256 && proposal.requestSha256 === automatic.requestSha256);
      const path = '/run/sabalan-biometric-review/'+operationId+'/'+kind+'.decision.json';
      const fd = fs.openSync(path,'wx',0o400);
      try { fs.writeFileSync(fd,decisionBytes(proposal)); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
    }
    const {publicKey,uid,gid} = authorize(proposal,automatic);
    const request = file({format:'sabalan-biometric-review/v1',kind:proposal.kind,operationId,...proposal.binding,
      ...(kind === 'installation-completion' ? {completed:proposal.completed} : {}),
      ...(kind === 'installation-staged' ? {stagedFleetSha256:proposal.stagedFleetSha256} : {})});
    // A crash, failed final check or deletion in the transfer tree can never
    // authorize a retry. The private reservation survives reboot.
    const destination = enrollment(kind) || inner(kind) || pc03(kind) ? storage+'/biometric-registry' : storage;
    const reservation = ledger+'/'+operationId+(kind === 'installation-gate' || kind === 'early-return' || kind === 'enrolled-return' ? '' : '-'+kind);
    fs.mkdirSync(reservation,{mode:0o700});
    syncDirectory(ledger);
    let acknowledge;
    if (kind === 'early-return' || kind === 'enrolled-return') {
      // One terminal branch per authenticated stage. A late return consumes
      // it at API stop. Only the next measured lifetime can extend it.
      const {stopSha256,closedPairSha256,...base}=proposal.binding;
      const root=ledger+'/return-'+base.stageOperationId;
      const cut=proposal.lateObservation;
      const step=stopSha256 ? cut.step : closedPairSha256 ? 'closed' : null;
      if(!step || step==='api') {
        fs.mkdirSync(root,{mode:0o700});
        syncDirectory(ledger);
      }
      if(step) {
        check(automatic && kind==='enrolled-return' && ['api','worker','closed'].includes(step) &&
          createHash('sha256').update(JSON.stringify(cut)).digest('hex')===(stopSha256||closedPairSha256));
        directory(root,true);
        if(step!=='api') {
          const prior=step==='worker'?'api':'worker';
          const previous=JSON.parse(read(root+'/'+prior+'.json',8192));
          check(same(previous.base,base) && previous.cut.step===prior && previous.operationId!==operationId);
          checkStopSuccessor(previous.cut,cut);
        }
        fs.mkdirSync(root+'/'+step,{mode:0o700});
        syncDirectory(root);
        acknowledge=()=>{
          const fd=fs.openSync(root+'/'+step+'.json','wx',0o400);
          try {
            fs.writeFileSync(fd,file({base,cut,operationId}));
            fs.fsyncSync(fd);
          } finally { fs.closeSync(fd); }
          syncDirectory(root);
        };
      }
    }
    if (proposal.binding.command === 'installation-drain-recover') {
      check(automatic && /^[a-f0-9]{64}$/.test(proposal.inventorySha256));
      const index = recoveryIndex({kind,...proposal.binding});
      const pointer = ledger+'/reader-'+proposal.inventorySha256+'-'+index+'.json';
      const fd = fs.openSync(pointer,'wx',0o400);
      try { fs.writeFileSync(fd,file({operationId,policySha256:proposal.policySha256})); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      syncDirectory(ledger);
    }
    const response = responseFor(proposal,publicKey);
    const verify = () => verifyIndependentResponse({proposal,request,response,publicKey,now:Date.now()});
    verify();
    const staged = reservation+'/response';
    const fd = fs.openSync(staged,'wx',0o600);
    try {
      fs.writeFileSync(fd,response);
      fs.fchownSync(fd,uid,gid);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    // Leave the staged file inaccessible behind a root-only directory until
    // the final locked double read, authorization and response checks pass.
    if (automatic) await automatic.recheck();
    await validate(operationId,current=>{ check(same(bindCustody(current),proposal)); });
    const current = authorize(proposal,automatic);
    check(current.publicKey.equals(publicKey) && current.uid === uid && current.gid === gid);
    issuerKey(publicKey);
    check(fs.readFileSync(staged).equals(response));
    verify();
    if (kind === 'installation-gate' &&
        ['installation-prepare','installation-initialize'].includes(proposal.binding.command)) {
      const step = proposal.binding.command === 'installation-prepare' ? 'prepare' : 'initialize';
      check(/^[a-f0-9]{64}$/.test(proposal.inventorySha256));
      const fd = fs.openSync('/run/sabalan-biometric-review/'+step+'-'+proposal.inventorySha256+'.json','wx',0o400);
      try {
        fs.writeFileSync(fd,file({operationId,decisionSha256:createHash('sha256').update(response).digest('hex')}));
        fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
    }
    if (kind === 'installation-gate' && proposal.binding.command === 'installation-stage') {
      check(/^[a-f0-9]{64}$/.test(proposal.inventorySha256));
      const fd = fs.openSync('/run/sabalan-biometric-review/before-'+proposal.inventorySha256+'.json','wx',0o400);
      try {
        fs.writeFileSync(fd,file({stageOperationId:operationId,
          stageDecisionSha256:createHash('sha256').update(response).digest('hex')}));
        fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
    }
    if (kind === 'installation-staged') {
      // The next review must identify this exact publication independently
      // of the request. This locator grants no return authority.
      const id = proposal.inventorySha256;
      check(/^[a-f0-9]{64}$/.test(id));
      const fd = fs.openSync('/run/sabalan-biometric-review/stage-'+id+'.json','wx',0o400);
      try {
        fs.writeFileSync(fd,file({stageOperationId:operationId,
          stageDecisionSha256:createHash('sha256').update(response).digest('hex')}));
        fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
    }
    if (automatic?.intent) {
      // Preserve the locked execution intent before publication. Closure can
      // use it only after reopening and authenticating the published decision.
      const {inventorySha256,drainIntentSha256} = proposal;
      check(proposal.binding.command === 'installation-drain' && /^[a-f0-9]{64}$/.test(inventorySha256) &&
        createHash('sha256').update(automatic.intent).digest('hex') === drainIntentSha256);
      const anchor = '/run/sabalan-biometric-review/drain-'+inventorySha256+'.json';
      const fd = fs.openSync(anchor,'wx',0o400);
      try {
        fs.writeFileSync(fd,file({drainOperationId:operationId,intent:JSON.parse(automatic.intent)}));
        fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
    }
    automatic?.current();
    // A hard link would expose two names until unlink, violating the
    // reader's single-link check. Fail closed if RENAME_NOREPLACE is unavailable.
    const publish = `import ctypes, os, sys
renameat2 = ctypes.CDLL(None).renameat2
AT_FDCWD, RENAME_NOREPLACE = -100, 1
sys.exit(renameat2(AT_FDCWD, os.fsencode(sys.argv[1]), AT_FDCWD, os.fsencode(sys.argv[2]), RENAME_NOREPLACE))
`;
    execFileSync('/usr/bin/python3',['-IB','-c',publish,staged,destination+'/'+operationId+'-'+kind+'.signed'],
      {env:{LC_ALL:'C'},cwd:'/',stdio:'ignore',timeout:5000});
    syncDirectory(destination);
    syncDirectory(reservation);
    acknowledge?.();
  } catch { throw new Error('BIOMETRIC_INSTALLATION_ISSUANCE_UNPROVEN'); }
}
