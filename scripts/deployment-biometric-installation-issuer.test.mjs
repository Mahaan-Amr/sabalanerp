import {installationReviewInputs,checkReturnPair} from '../deploy/scripts/biometric-registry-issuer-validation.mjs';
import {verifyIndependentResponse} from '../deploy/scripts/biometric-independent-response.mjs';
import {reviewInstallation} from '../deploy/scripts/biometric-installation-review.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import child from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {createHash, generateKeyPairSync, sign, verify} from 'node:crypto';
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
    '/etc','/etc/sabalan',keys,'/run','/run/sabalan-biometric-review','/run/sabalan-biometric-review/'+operationId]);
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
  const os = {locked:true,synced:[]};
  const publish = (from,to,move)=>{
    assert.ok(!files.has(to));
    const data = files.get(from);
    if (move) files.delete(from);
    files.set(to,data);
    os.linksAtPublication = [...files.values()].filter(value=>value===data).length;
  };
  const operations = {
    lstatSync:stat, fstatSync:stat, realpathSync:path=>path, openSync:path=>path,
    readFileSync:name=>name==='/proc/self/fdinfo/9' ? (os.locked ? 'lock: 1: FLOCK ADVISORY WRITE 1 08:02:31 0 EOF' : '') : Buffer.from(files.get(name)),
    readSync:(name,buf,offset,size,pos)=>files.get(name).copy(buf,offset,pos,pos+size),
    mkdirSync:name=>{assert.ok(!dirs.has(name));dirs.add(name)},
    writeFileSync:(name,data)=>files.set(name,Buffer.from(data)),
    linkSync:(from,to)=>publish(from,to,false),
    unlinkSync:name=>files.delete(name),fchownSync:()=>{},fsyncSync:name=>os.synced.push(name),closeSync:()=>{}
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
  t.mock.method(child,'execFileSync',(program,args)=>{
    if (program!=='/usr/bin/python3') return Buffer.from('501');
    assert.deepEqual(args.slice(0,2),['-IB','-c']);
    assert.match(args[2],/renameat2/);
    publish(args[3],args[4],true);
    return Buffer.alloc(0);
  });
  syncBuiltinESMExports();
  return {files,os,publicKey,requestSha256,binding,dirs};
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

test('the first visible response has one link and both changed directories are synced',async t=>{
  const {os,files} = host(t);
  await issueBiometricInstallationGate(operationId,command);
  assert.equal(os.linksAtPublication,1);
  const reservation = '/srv/sabalanerp-recovery/biometric-issuer/'+operationId;
  assert.ok(!files.has(reservation+'/response'));
  assert.ok(os.synced.includes(storage) && os.synced.includes(reservation));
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

test('corrupt staged response is never published in the checkpoint tree',async t=>{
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

async function automatic(t, change = {}) {
  const {PassThrough} = await import('node:stream');

  const {files,os,dirs} = host(t);
  dirs.delete('/run/sabalan-biometric-review/'+operationId);
  const source = JSON.parse(files.get(custody+'.source.json'));
  const {manifest,validFrom,approvalSha256,maintenanceSha256,sessionPath} = JSON.parse(files.get(custody+'.policy.json'));
  for (const suffix of ['source','policy','decision']) files.delete(custody+'.'+suffix+'.json');
  const path = keys+'/installation.json';
  files.set(path,file({format:'sabalan-biometric-installation-mandate/v1',target:'production',approved:true,
    validFrom,validUntil:validFrom+120000,approvalSha256,maintenanceSha256,manifest,sessionPath,commands:[command],
    ...change.mandate}));
  const input = new PassThrough();
  t.mock.getter(process,'stdin',()=>input);
  const out = new PassThrough();
  t.mock.getter(process,'stdout',()=>out);
  let prior;
  out.on('data',bytes=>{
    const challenge = JSON.parse(bytes);
    assert.equal(challenge.format,'sabalan-biometric-observe/v1');
    assert.match(challenge.nonce,/^[a-f0-9]{64}$/);
    change.during?.({files,os,path});
    assert.notEqual(challenge.nonce,prior);
    input.write(file({...challenge,format:'sabalan-biometric-observation/v1',source,deployment:null,
      readback:null,...change.reply,...(prior ? change.second : {})}));
    prior = challenge.nonce;
  });
  const result = reviewInstallation(operationId,command,kind);
  return {files,result};
}

test('the locked administrator relay collects fresh evidence and issues only within its independent mandate',async t=>{
  const {files,result} = await automatic(t);
  await result;
  assert.ok(files.has(prefix+'.signed'));
  assert.equal(JSON.parse(files.get(custody+'.decision.json')).approved,true);
});

for (const [name,change] of Object.entries({
  revoked:{mandate:{approved:false}},scope:{mandate:{commands:['installation-stage']}},
  pin:{mandate:{approvalSha256:hash('wrong')}},expiry:{mandate:{validUntil:0}},
  nonce:{reply:{nonce:hash('replay')}},crossCut:{reply:{operationId:hash('other')}},
  drift:{second:{source:{registry:'absent'}}},source:{reply:{source:{registry:'absent'}}},lock:{during:({os})=>{os.locked=false}},
  removal:{during:({files,path})=>files.delete(path)}
})) test('automatic review withholds publication on '+name,async t=>{
  const {files,result} = await automatic(t,change);
  await assert.rejects(result,/REVIEW_UNPROVEN/);
  assert.ok(!files.has(prefix+'.signed'));
});

test('staged publication covers the fleet in the request and proof, preserving the original gate binding',()=>{
  const {publicKey,privateKey} = generateKeyPairSync('ed25519');
  const now = Date.now(), kind = 'installation-staged', format = 'sabalan-biometric-independent/v1';
  const binding = {command:'installation-stage',phase:'MUTATION_STARTED',approvalSha256:hash('approval'),
    maintenanceSha256:hash('plan'),installationRequestSha256:hash('input'),workerReference:hash('ciphertext'),
    rollbackReleaseSetSha256:hash('images'),closureSha256:hash('closure'),reviewExpiresAt:now+60000};
  const stagedFleetSha256 = hash('created');
  const request = file({format:'sabalan-biometric-review/v1',kind,operationId,...binding,stagedFleetSha256});
  const inventorySha256 = hash('readers'), rollbackInventory = hash('rollback');
  const readerRecovery = {format:'sabalan-biometric-reader-recovery/v1',workerDefinitionSha256:hash('worker'),
    inventorySha256,rollbackInventory,rollbackReleaseSetSha256:binding.rollbackReleaseSetSha256};
  const proposal = Object.freeze({operationId,kind,binding,stagedFleetSha256,requestSha256:hash(request),
    policySha256:hash('policy'),sourceSha256:hash('source'),manifest:{},recoveryHandoff:hash('handoff'),
    rollbackReleaseSetSha256:binding.rollbackReleaseSetSha256,closureSha256:binding.closureSha256,
    readerRecovery,recoveryReadySha256:hash(JSON.stringify(readerRecovery)),inventorySha256,rollbackInventory,
    initialMemberSha256:hash('empty'),legacyCheckpoint:hash('checkpoint'),independentReadback:hash('readback'),
    validFrom:now-100,expiresAt:now+55000});
  function check(change={}) {
    const proof = {...proposal,format:'sabalan-biometric-installation-gate/v1',target:'production',
      independentAdmission:binding.approvalSha256,...change};
    const payload = file({format,kind,approved:true,requestSha256:proposal.requestSha256,proof});
    const signature = sign(null,Buffer.concat([Buffer.from(format+'\n'),payload]),privateKey);
    const response = file({payload:payload.toString('base64'),signature:signature.toString('base64')});
    verifyIndependentResponse({proposal,request,response,publicKey,now});
  }
  check();
  assert.throws(()=>check({binding:{...binding,stagedFleetSha256}}),/RESPONSE_UNPROVEN/);
  assert.throws(()=>check({stagedFleetSha256:hash('other')}),/RESPONSE_UNPROVEN/);
});

test('closure locates the original drain through the locked private anchor and rejects later drift',t=>{
  const {files,dirs} = host(t);
  const command = 'installation-drained', drainOperationId = hash('drain'), inventorySha256 = hash('inventory');
  const intent = {format:'sabalan-biometric-reader-drain/v1',inventorySha256};
  const anchor = '/run/sabalan-biometric-review/drain-'+inventorySha256+'.json';
  files.set(prefix+'.json',file({operationId,command,kind}));
  files.set(keys+'/installation.json',file({approved:true}));
  files.set(keys+'/recovery.json',file({readerRecovery:{inventorySha256}}));
  dirs.add('/etc/sabalan-runtime');
  files.set('/etc/sabalan-runtime/biometric-admission.der',files.get(keys+'/issuer.der'));
  const decision = {approved:true,proof:{operationId:drainOperationId,inventorySha256,drainIntentSha256:hash(file(intent))}};
  const payload = file(decision);
  const signature = sign(null,Buffer.concat([Buffer.from('sabalan-biometric-independent/v1\n'),payload]),
    files.get(keys+'/issuer.pem'));
  files.set(storage+'/'+drainOperationId+'-installation-gate.signed',file({payload:payload.toString('base64'),
    signature:signature.toString('base64')}));
  assert.throws(()=>installationReviewInputs(operationId,command,kind));
  files.set(anchor,file({drainOperationId,intent}));
  const inputs = installationReviewInputs(operationId,command,kind);
  assert.deepEqual(inputs.drain,{drainOperationId,intent});
  inputs.current();
  files.set(anchor,file({drainOperationId,intent:{}}));
  assert.throws(inputs.current);
  assert.throws(()=>installationReviewInputs(operationId,command,kind));
});

test('return needs a distinct signed carrier decision over the exact rollback and generation',()=>{
  const {publicKey,privateKey} = generateKeyPairSync('ed25519');
  const now = Date.now(), kind = 'enrolled-return', format = 'sabalan-biometric-independent/v1';
  const binding = {command:'enrolled-rollback-carriers',action:'return',deploymentId:'deploy-live',releaseId:'live',
    targetCommit:'c'.repeat(40),phase:'RELEASE_STARTED',leaseExpiresAt:now+60000,heartbeat:hash('heartbeat'),
    databaseOid:'43',systemIdentifier:'123',maintenanceSha256:hash('plan'),inventorySha256:hash('inventory'),
    workerReference:hash('worker'),definitionSha256:hash('definition'),recoveryReference:hash('registry'),
    generation:1,journalAnchor:hash('anchor'),stagedIds:[hash('worker id'),hash('api id')],
    images:['sha256:'+hash('image'),'sha256:'+hash('api')].sort(),stageDecisionSha256:hash('decision'),
    stageOperationId:hash('stage')};
  const request = file({format:'sabalan-biometric-review/v1',kind,operationId,...binding});
  const proof = {format:'sabalan-biometric-carriers/v1',target:'production',operationId,releaseId:binding.releaseId,
    recoveryReference:binding.recoveryReference,rollback:binding,images:binding.images,encryptedBackup:binding.workerReference,
    independentReadback:hash('source'),restore:hash('restore'),independentAdmission:hash('return'),validFrom:now-50,
    expiresAt:now+55000};
  const proposal = Object.freeze({operationId,kind,binding,requestSha256:hash(request),sourceSha256:hash('source'),
    policySha256:hash('policy'),proof});
  const verifyProof = change=>{
    const payload = file({format,kind,approved:true,requestSha256:hash(request),proof:{...proof,...change}});
    const signature = sign(null,Buffer.concat([Buffer.from(format+'\n'),payload]),privateKey);
    const response = file({payload:payload.toString('base64'),signature:signature.toString('base64')});
    verifyIndependentResponse({proposal,request,response,publicKey,now});
  };
  verifyProof({});
  for (const change of [{rollback:{...binding,generation:2}},{rollback:{...binding,stagedIds:[...binding.stagedIds].reverse()}},
    {encryptedBackup:binding.recoveryReference},{independentAdmission:hash('stage')},{expiresAt:now+1}])
    assert.throws(()=>verifyProof(change),/RESPONSE_UNPROVEN/);
});

test('return refuses a stage-only mandate, missing fresh authorization, or use of the installation grant',async t=>{
  const {files} = host(t);
  const command = 'enrolled-rollback-carriers', kind = 'enrolled-return';
  const review = storage+'/'+operationId+'-'+kind;
  const inventorySha256 = hash('inventory'), approvalSha256 = hash('install');
  const stage = {stageOperationId:hash('stage'),stageDecisionSha256:hash('decision')};
  files.set('/run/sabalan-biometric-review/stage-'+inventorySha256+'.json',file(stage));
  files.set(keys+'/recovery.json',file({readerRecovery:{inventorySha256}}));
  files.set(review+'.json',file({kind,operationId,command,leaseExpiresAt:Date.now()+60000}));
  const mandatory = {format:'sabalan-biometric-installation-mandate/v1',target:'production',approved:true,
    validFrom:Date.now()-1,validUntil:Date.now()+60000,commands:[command],approvalSha256};
  const valid = {approved:true,independentAdmission:hash('return'),phases:['RELEASE_STARTED']};
  const {PassThrough} = await import('node:stream');
  const input = new PassThrough(), output = new PassThrough();
  input.end();
  t.mock.getter(process,'stdin',()=>input);
  t.mock.getter(process,'stdout',()=>output);
  for (const change of [{commands:['installation-stage'],returnAuthorization:valid},{},
    {returnAuthorization:{...valid,approved:false}},{returnAuthorization:{...valid,independentAdmission:approvalSha256}}]) {
    files.set(keys+'/installation.json',file({...mandatory,...change}));
    await assert.rejects(reviewInstallation(operationId,command,kind),/REVIEW_UNPROVEN/);
    assert.equal(output.readableLength,0);
    assert.ok(!files.has(review+'.signed'));
  }
  files.set(keys+'/installation.json',file({...mandatory,returnAuthorization:valid}));
  await assert.rejects(reviewInstallation(operationId,command,kind),/REVIEW_UNPROVEN/);
  const challenge = JSON.parse(output.read());
  assert.equal(challenge.kind,kind);
  assert.equal(challenge.command,command);
  assert.ok(!files.has(review+'.signed'));
});

test('only a complete release acknowledgement chain may replace the original staged Worker',()=>{
  const image = 'sha256:'+hash('original'), controlImage = 'sha256:'+hash('candidate');
  const stagedFleetSha256 = hash('staged'), receiptHash = hash('receipt'), configHash = hash('config');
  const api = {service:'backend-api-abc',container:hash('api'),image:'sha256:'+hash('apiImage')};
  const worker = {service:'backend',container:hash('enrolled'),image,state:{status:'created',pid:0}};
  const created = {...worker,image:controlImage,container:hash('replacement')};
  const request = {phase:'RELEASE_STARTED',deploymentId:'deploy-20261230T010200Z-abcdef1234567890-release',
    heartbeat:hash('heartbeat'),workerReference:hash('cipher'),inventorySha256:hash('inventory'),recoveryReference:hash('registry')};
  const {deploymentId,heartbeat,inventorySha256,workerReference,recoveryReference} = request;
  const records = ['intent','removed','created'].map((step,i)=>({deploymentId,heartbeat,inventorySha256,workerReference,
    enrolledId:worker.container,stagedFleetSha256,enrolledCutSha256:hash(JSON.stringify([stagedFleetSha256,receiptHash,recoveryReference])),
    image:controlImage,configHash,step,id:i===2?created.container:worker.container}));
  const observed = {fleet:[created,api],controlImage,workerChange:{configHash,records}};
  const initial = {containers:[worker.container,api.container].sort(),images:[worker.image,api.image].sort()};
  const validate = (source,r=request)=>checkReturnPair({source,r,original:[worker,api],initial,receiptHash,stagedFleetSha256});
  validate(observed);
  const untouched = {fleet:[worker,api],controlImage,workerChange:null};
  validate(untouched);
  for (const change of [null,{configHash,records:records.slice(0,2)},
    {configHash,records:records.map(row=>({...row,heartbeat:hash('other')}))},
    {configHash,records:records.map(row=>({...row,enrolledCutSha256:hash('other')}))},
    {configHash,records:[records[1],records[0],records[2]]}])
    assert.throws(()=>validate({...observed,workerChange:change}));
  assert.throws(()=>validate(observed,{...request,phase:'MIGRATIONS_APPLIED'}));
  assert.throws(()=>validate({...observed,fleet:[created,{...api,container:hash('other')}]}));
  assert.throws(()=>validate({...observed,fleet:[{...created,state:{status:'running',pid:4}},api]}));
  assert.throws(()=>validate({...untouched,workerChange:observed.workerChange}));
});

for (const kind of ['installation-gate','installation','initial','installation-completion']) {
  test('generation-one '+kind+' is restricted to its own challenge and receipt',()=>{
    const {publicKey,privateKey} = generateKeyPairSync('ed25519');
    const now = Date.now(), validFrom = now-10, expiresAt = now+50000;
    const inner = kind === 'installation' || kind === 'initial';
    const operationId = hash(inner?'inner':'outer');
    const reference = hash('ciphertext'), installation = hash('cut'), closureSha256 = hash('closure');
    const preparation = {generation:1,previous:null,reference,journalAnchor:hash('prepared'),operationId};
    const completed = {installation,operationId:hash('inner'),generation:1,recoveryReference:reference,journalAnchor:hash('completed')};
    const recoveryReadySha256 = hash('recovery'), initialMemberSha256 = hash('empty'), independentReadback = hash('readback');
    const rollbackReleaseSetSha256 = hash('rollback'), independentAdmission = hash('authorization');
    const binding = {installation,closureSha256,phase:'MUTATION_STARTED',...(inner ?
      {command:'initialize',action:'initialize',releaseId:'live',images:['sha256:'+hash('image')],generation:0,
        recoveryReference:null,journalAnchor:null,leaseExpiresAt:now+60000,...(kind==='initial'?{preparation}:{})} :
      {command:'installation-initialize',approvalSha256:independentAdmission,maintenanceSha256:hash('plan'),
        installationRequestSha256:hash('input'),reviewExpiresAt:now+60000,rollbackReleaseSetSha256})};
    const request = file({format:'sabalan-biometric-review/v1',kind,operationId,...binding,
      ...(kind==='installation-completion'?{completed}:{})});
    const common = {operationId,target:'production',validFrom,expiresAt,recoveryReadySha256,initialMemberSha256,
      closureSha256,independentReadback,independentAdmission};
    const proof = inner ? {...common,format:'sabalan-biometric-carriers/v1',releaseId:'live',installation,
      images:binding.images,recoveryReference:null,restore:hash('restore'),...(kind==='initial'?
        {preparation,encryptedBackup:reference}:{encryptedBackup:hash('legacy')})} :
      {...common,format:'sabalan-biometric-installation-gate/v1',binding,rollbackReleaseSetSha256,
        manifest:{},recoveryHandoff:hash('handoff'),stagedOperationId:hash('staging'),stagedFleetSha256:hash('staged'),
        inventorySha256:hash('inventory'),legacyCheckpoint:hash('legacy'),rollbackInventory:hash('rollbackInventory'),
        ...(kind==='installation-completion'?{completed}:{})};
    const proposal = Object.freeze({operationId,kind,binding,requestSha256:hash(request),sourceSha256:hash('source'),
      policySha256:hash('policy'),...(inner?{proof}:proof)});
    const verifyProof = change=>{
      const format = 'sabalan-biometric-independent/v1';
      const payload = file({format,kind,approved:true,requestSha256:hash(request),proof:{...proof,...change}});
      const signature = sign(null,Buffer.concat([Buffer.from(format+'\n'),payload]),privateKey);
      const response = file({payload:payload.toString('base64'),signature:signature.toString('base64')});
      verifyIndependentResponse({proposal,request,response,publicKey,now});
    };
    verifyProof({});
    assert.throws(()=>verifyProof({initialMemberSha256:hash('other')}),/RESPONSE_UNPROVEN/);
    assert.throws(()=>verifyProof({expiresAt:now+30000}),/RESPONSE_UNPROVEN/);
    if (inner) assert.throws(()=>verifyProof({encryptedBackup:hash('other')}),/RESPONSE_UNPROVEN/);
    else assert.throws(()=>verifyProof({completed:{...completed,generation:2}}),/RESPONSE_UNPROVEN/);
  });
}
