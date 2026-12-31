// Independent backup host only. Re-open signed installation history as evidence,
// never as authority over today's GATES_PASSED lease or either new decision.
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import * as custody from './biometric-registry-issuer-validation.mjs';
import {admissionHistoryVerifier} from './biometric-registry-review.mjs';
import {generationOneBoundary,completedEnrollmentCheckpoint} from './erp-generation-one-boundary.mjs';
import {verifyEnrollmentFleet} from './erp-enrollment-fleet.mjs';

const root='/run/sabalan-biometric-review';
const keys='/etc/sabalan/biometric-admission';
const storage='/srv/sabalanerp-recovery/checkpoints';
const incoming=storage+'/biometric-registry';
const command='verify-enrollment';
const file=value=>Buffer.from(JSON.stringify(value)+'\n');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const digest=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const failure=()=>new Error('BIOMETRIC_ENROLLMENT_REVIEW_UNPROVEN');
function check(ok) { if (!ok) throw failure(); }

export function checkEnrollmentScope(m,r,started) {
  const grant=m.enrollmentAuthorization;
  check(m.format==='sabalan-biometric-installation-mandate/v1' && m.target==='production' &&
    m.approved===true && Array.isArray(m.commands) && m.commands.includes(command) &&
    grant?.approved===true && ['carrier','deployment'].includes(r.kind) &&
    r.format==='sabalan-biometric-review/v1' && r.command===command && r.action==='checkpoint' &&
    r.phase==='GATES_PASSED' && r.generation===1 && r.deploymentId==='deploy-'+r.releaseId &&
    ['deploymentId','releaseId','targetCommit','databaseOid','systemIdentifier'].every(k=>r[k]===m[k]) &&
    [r.operationId,r.heartbeat,r.journalAnchor,r.recoveryReference,m.approvalSha256,
      m.maintenanceSha256,m.rollbackInventory,m.rollbackReleaseSetSha256,
      grant.admissions.carrier,grant.admissions.deployment].every(digest) &&
    new Set([grant.admissions.carrier,grant.admissions.deployment,m.approvalSha256]).size===3 &&
    [started,m.validFrom,m.validUntil,r.leaseExpiresAt].every(Number.isSafeInteger) && m.validFrom<=started);
  const validUntil=Math.min(m.validUntil,r.leaseExpiresAt);
  check(validUntil>started+30000);
  return {validUntil,independentAdmission:grant.admissions[r.kind]};
}

export function checkEnrollmentContinuity(before,source) {
  check(before.pid===source.pid && before.birth===source.birth &&
    before.fleet.length===2 && source.fleet.length===2);
  const old=new Map(before.fleet.map(({service,container})=>[service,container]));
  check(old.size===2 && old.has('backend') && new Set(old.values()).size===2);
  for (const {service,container} of source.fleet) {
    check(old.has(service) && digest(container) && (service==='backend'
      ? !before.fleet.some(item=>item.container===container) : container===old.get(service)));
    old.delete(service);
  }
  check(!old.size);
}

async function observe(operationId,kind,until) {
  const input=process.stdin;
  check(!input.isTTY && !process.stdout.isTTY && Date.now()<until);
  const challenge={format:'sabalan-biometric-observe/v1',operationId,command,kind,nonce:randomBytes(32).toString('hex')};
  const timer=setTimeout(()=>input.destroy(failure()),Math.max(1,Math.min(64000,until-Date.now())));
  const chunks=[];
  let size=0;
  try {
    process.stdout.write(file(challenge));
    for await (const chunk of input.iterator({destroyOnReturn:false})) {
      size+=chunk.length;
      check(Buffer.isBuffer(chunk) && size<=34*1024**2);
      chunks.push(chunk);
      if (chunk.includes(10)) break;
    }
  } finally { clearTimeout(timer); }
  const bytes=Buffer.concat(chunks);
  const reply=JSON.parse(bytes);
  const {source,deployment,registry,...identity}=reply;
  check(bytes.equals(file(reply)) && same(identity,{...challenge,format:'sabalan-biometric-observation/v1'}) &&
    file(source).length<=65536 && [deployment,registry].every(s=>typeof s==='string' && Buffer.byteLength(s)<=16*1024**2));
  return {source,deployment,registry};
}

function signedReview(prefix,kind,id,capture,verifier,uid) {
  const bytes=capture(prefix+'.json',uid,0o600,65536);
  const request=custody.json(bytes);
  const signed=verifier.verify(custody.json(capture(prefix+'.signed',uid,0o600,65536)));
  check(request.kind===kind && request.operationId===id && request.format==='sabalan-biometric-review/v1' &&
    signed.format==='sabalan-biometric-independent/v1' && signed.approved===true &&
    signed.requestSha256===sha(bytes) && signed.kind===kind && signed.proof.operationId===id &&
    signed.proof.target==='production');
  return {request,proof:signed.proof,requestSha256:sha(bytes)};
}

function installation({r,m,source,rows,registry,uid,capture,verifier,held,current}) {
  const {generation,recoveryReference}=r;
  const prefix=registry.slice(0,4);
  const {receipt,inventory,cut}=generationOneBoundary({rows,registry:prefix,current:{generation,recoveryReference}});
  const {inventorySha256,inventory:recorded}=inventory.details;
  const beat=rows.at(-1);
  check(beat.hash===r.heartbeat && Date.parse(beat.at)<=Date.now() &&
    Date.parse(beat.details.leaseExpiresAt)===r.leaseExpiresAt && prefix[3].hash===r.journalAnchor &&
    source.operationId===r.operationId && source.maintenanceSha256===m.maintenanceSha256 &&
    source.rollbackReleaseSetSha256===m.rollbackReleaseSetSha256 &&
    recorded.maintenanceSha256===m.maintenanceSha256 && recorded.rollbackReleaseSetSha256===m.rollbackReleaseSetSha256 &&
    cut.details.rollbackInventory===m.rollbackInventory && cut.details.targetCommit===r.targetCommit &&
    registry.length===(r.kind==='carrier'?4:7));
  verifyEnrollmentFleet({inventory,r,source});
  if (r.kind==='deployment') completedEnrollmentCheckpoint({registry,prefix,
    session:{...r,owner:prefix[0].details.actor},evidence:{generation,recoveryReference,journalAnchor:registry[6].hash},
    operation:r.operationId,binding:r.deployment,beat,now:Date.now()});

  const anchor=custody.json(capture(root+'/initialize-'+inventorySha256+'.json',0,0o400,4096));
  const outer=anchor.operationId;
  const writer=receipt.details.operationId;
  check(digest(outer) && new Set([outer,writer,r.operationId]).size===3);
  const dir=root+'/'+outer;
  custody.directory(dir,0);
  const kind='installation-completion';
  const {request,proof,requestSha256}=signedReview(storage+'/'+outer+'-'+kind,kind,outer,capture,verifier,uid);
  const policy=custody.json(capture(dir+'/'+kind+'.policy.json',0,0o400,16384));
  const pinned=name=>{
    const bytes=capture(dir+'/'+kind+'.'+name+'.json',0,0o400,name==='source'?65536:16384);
    check(sha(bytes)===policy[name+'Sha256']);
    return custody.json(bytes);
  };
  const before=pinned('source'),restore=pinned('restore');
  const original=rows.slice(0,receipt.sequence-1);
  const completed={installation:cut.hash,operationId:writer,generation,recoveryReference,journalAnchor:r.journalAnchor};
  const {format,operationId,kind:selector,completed:result,...binding}=request;
  const closure=rows.find(row=>row.event==='biometric-readers-drained');
  const at=Date.parse(receipt.at);
  check(policy.operationId===outer && policy.kind===kind && policy.requestSha256===requestSha256 &&
    policy.gateDecisionSha256===anchor.decisionSha256 && policy.inventorySha256===inventorySha256 &&
    policy.deploymentJournalSha256===sha(Buffer.concat(original.map(file))) &&
    policy.registryJournalSha256===sha(Buffer.concat(prefix.map(file))) &&
    request.command==='installation-initialize' && request.phase==='MUTATION_STARTED' &&
    request.heartbeat===original.at(-1).hash && request.installation===cut.hash &&
    request.closureSha256===sha(JSON.stringify(closure.details)) &&
    ['deploymentId','releaseId','targetCommit','maintenanceSha256','rollbackReleaseSetSha256',
      'databaseOid','systemIdentifier','approvalSha256'].every(k=>binding[k]===m[k]) &&
    same(result,completed) && same(before.completed,completed) && same(proof.completed,completed) &&
    proof.format==='sabalan-biometric-installation-gate/v1' && same(proof.binding,binding) &&
    proof.independentAdmission===m.approvalSha256 && same(proof.manifest,m.manifest) &&
    proof.independentReadback===receipt.details.independentReadback && proof.independentReadback===restore.independentReadback &&
    proof.legacyCheckpoint===cut.details.legacyCheckpoint && proof.rollbackInventory===m.rollbackInventory &&
    ['inventorySha256','stagedOperationId','stagedFleetSha256','recoveryReadySha256','closureSha256','recoveryHandoff']
      .every(k=>digest(proof[k]) && proof[k]===policy[k]) &&
    [proof.validFrom,proof.expiresAt,policy.validFrom,policy.validUntil].every(Number.isSafeInteger) &&
    policy.validFrom<=proof.validFrom && proof.validFrom<=at && at<proof.expiresAt &&
    proof.expiresAt<=policy.validUntil && policy.validUntil<=request.reviewExpiresAt);
  checkEnrollmentContinuity(before,source);
  custody.gateCompletion(request,prefix,before,restore,uid,capture);
  custody.priorGate(request,policy,before,dir,uid,capture,verifier);
  const worker=custody.priorStagedFleet(request,original,policy,before,uid,capture,verifier);
  const stageId=policy.stagedOperationId;
  const stage=signedReview(storage+'/'+stageId+'-installation-staged','installation-staged',stageId,capture,verifier,uid);
  const facts=stage.proof;
  const {initialMemberSha256}=facts;
  check(digest(worker) && worker===before.workerReference && facts.binding.workerReference===worker &&
    facts.inventorySha256===inventorySha256 && facts.stagedFleetSha256===policy.stagedFleetSha256 &&
    same(facts.readerRecovery,restore.readerRecovery) && facts.recoveryReadySha256===policy.recoveryReadySha256 &&
    digest(initialMemberSha256) && initialMemberSha256===proof.initialMemberSha256 &&
    initialMemberSha256===restore.initialMemberSha256 && initialMemberSha256===before.initialMemberSha256 &&
    source.initialMemberSha256===initialMemberSha256);
  const archive=storage+'/erp-worker-recovery';
  check(custody.directory(archive,uid).dev===custody.directory(storage,uid).dev);
  const ciphertext=capture(archive+'/'+worker+'.sabrec',uid,0o600,600000);
  check(sha(ciphertext)===worker);
  const member={...facts,kind:'installation-staged',inventory:recorded,ciphertext};
  custody.compareWorkerBytes(member,held,()=>{ current(); return member; });
  return {initialMemberSha256,writer,completed,before,cut,closureSha256:request.closureSha256};
}

function publish(path,bytes) {
  const fd=fs.openSync(path,'wx',0o400);
  try { fs.writeFileSync(fd,bytes); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}

export async function collectEnrollmentReview(operationId,kind) {
  try {
    check(digest(operationId) && ['carrier','deployment'].includes(kind));
    const held=custody.storageLock();
    const uid=Number(execFileSync('/usr/bin/id',['-u','sabalan-backup'],{
      env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},timeout:2000,stdio:['ignore','pipe','ignore']}).toString().trim());
    check(Number.isSafeInteger(uid) && uid>0);
    const verifier=admissionHistoryVerifier();
    const dir=root+'/'+operationId;
    const captured=new Map();
    function capture(...args) {
      const bytes=custody.read(...args);
      const old=captured.get(args[0]);
      if (old) check(old.bytes.equals(bytes));
      else captured.set(args[0],{args,bytes});
      return bytes;
    }
    function directories() {
      check(same(held,custody.storageLock()));
      custody.directory(keys,0);
      custody.directory(root,0);
      check(custody.directory(storage,uid).dev===custody.directory(incoming,uid).dev);
    }
    directories();
    const m=custody.json(capture(keys+'/installation.json',0,0o400,16384));
    const raw=capture(incoming+'/'+operationId+'-'+kind+'.json',uid,0o600,65536);
    const r=custody.json(raw);
    const started=Date.now();
    const {validUntil,independentAdmission}=checkEnrollmentScope(m,r,started);
    check(r.kind===kind && r.operationId===operationId);
    const until=Math.min(started+144000,validUntil-30000);
    let measured,listing;
    function current() {
      directories();
      const now=Date.now();
      check(now>=started && now<until);
      verifier.current();
      measured?.current();
      if (listing) check(same(fs.readdirSync(incoming).sort(),listing));
      for (const {args,bytes} of captured.values()) check(custody.read(...args).equals(bytes));
      check(same(held,custody.storageLock()) && Date.now()<until);
    }
    current();
    const reply=await observe(operationId,kind,until);
    const {source,deployment,registry:journal}=reply;
    const rows=custody.journal(Buffer.from(deployment));
    const registry=custody.journal(Buffer.from(journal));
    const {initialMemberSha256,writer,completed,before,cut,closureSha256}=installation({
      r,m,source,rows,registry,uid,capture,verifier,held,current});
    const deployed=kind==='deployment';
    const reference=deployed?r.deployment.checkpointReference:r.recoveryReference;
    listing=[r.recoveryReference+'.sabrec',writer+'-evidence.json',writer+'-installation.json',
      writer+'-installation.signed',writer+'-initial.json',writer+'-initial.signed',operationId+'-carrier.json',
      ...(deployed?[reference+'.sabrec',operationId+'-carrier.signed',operationId+'-evidence.json',
        operationId+'-deployment.json']:[])].sort();
    current();
    const shared=[r.recoveryReference+'.sabrec',writer+'-evidence.json',writer+'-installation.json',
      writer+'-initial.json',operationId+'-carrier.json'];
    check(same(Object.keys(source.localFiles).sort(),shared.sort()));
    for (const name of shared) check(sha(capture(incoming+'/'+name,uid,0o600,name.endsWith('.sabrec')?600000:65536))
      ===source.localFiles[name]);
    const initial=incoming+'/'+writer;
    const original=signedReview(initial+'-installation','installation',writer,capture,verifier,uid);
    const prepared=signedReview(initial+'-initial','initial',writer,capture,verifier,uid);
    for (const {proof:p,request:q} of [original,prepared]) {
      check(q.command==='initialize' && q.installation===cut.hash && q.closureSha256===closureSha256 &&
        q.heartbeat===before.heartbeat && ['deploymentId','releaseId','targetCommit','databaseOid','systemIdentifier']
          .every(k=>q[k]===r[k]) && p.format==='sabalan-biometric-carriers/v1' &&
        p.independentAdmission===m.approvalSha256 && p.initialMemberSha256===initialMemberSha256 &&
        p.closureSha256===closureSha256 && p.installation===cut.hash && p.recoveryReference===null &&
        Number.isSafeInteger(p.expiresAt) && p.expiresAt>Date.parse(registry[2].at) && p.expiresAt<=q.leaseExpiresAt);
    }
    const {operationId:ignored,...evidence}=completed;
    check(original.proof.encryptedBackup===cut.details.legacyCheckpoint &&
      original.proof.independentReadback===cut.details.independentReadback &&
      prepared.proof.encryptedBackup===r.recoveryReference && same(prepared.proof.preparation,before.preparation) &&
      same(prepared.request,{...original.request,kind:'initial',preparation:before.preparation}) &&
      same(custody.json(capture(initial+'-evidence.json',uid,0o600,65536)),{...original.request,kind:'evidence',evidence}));
    let carrierRequestSha256;
    if (deployed) {
      custody.directory(dir,0);
      const {deployment:binding,...common}=r;
      const {request,proof,requestSha256}=signedReview(incoming+'/'+operationId+'-carrier','carrier',operationId,capture,verifier,uid);
      const saved=custody.json(capture(dir+'/carrier.policy.json',0,0o400,16384));
      const savedSource=capture(dir+'/carrier.source.json',0,0o400,65536);
      check(same(request,{...common,kind:'carrier'}) && proof.format==='sabalan-biometric-carriers/v1' &&
        saved.requestSha256===requestSha256 && saved.deploymentJournalSha256===sha(deployment) &&
        saved.registryJournalSha256===sha(Buffer.concat(registry.slice(0,4).map(file))) &&
        saved.sourceSha256===sha(savedSource) && same(custody.json(savedSource),source) &&
        proof.independentReadback===saved.sourceSha256 && proof.restore===saved.restoreSha256 &&
        proof.encryptedBackup===r.recoveryReference && proof.recoveryReference===r.recoveryReference &&
        proof.independentAdmission===m.enrollmentAuthorization.admissions.carrier && same(proof.images,r.images) &&
        proof.expiresAt===saved.validUntil && proof.expiresAt>Date.now()+30000 &&
        same(custody.json(capture(incoming+'/'+operationId+'-evidence.json',uid,0o600,65536)),
          {...common,kind:'evidence',evidence:{generation:1,recoveryReference:r.recoveryReference,journalAnchor:registry[6].hash}}));
      carrierRequestSha256=requestSha256;
    } else fs.mkdirSync(dir,{mode:0o700});
    custody.directory(dir,0);
    const {measureRegistryMembers}=await import('./biometric-pc03-review.mjs');
    current();
    measured=measureRegistryMembers({records:deployed?[registry[1],registry[5]]:[registry[1]],initialMemberSha256});
    current();
    const requestSha256=sha(raw);
    const restore=file({format:'sabalan-biometric-restore-readiness/v1',operationId,requestSha256,members:measured.members});
    const policy={format:'sabalan-biometric-review-policy/v1',target:'production',operationId,kind,command,
      validFrom:started,validUntil,independentAdmission,requestSha256,sourceSha256:sha(file(source)),
      deploymentJournalSha256:sha(deployment),registryJournalSha256:sha(journal),restoreSha256:sha(restore),
      ...(deployed?{carrierRequestSha256}:{})};
    for (const [suffix,bytes] of [['source.json',file(source)],['deployment.jsonl',Buffer.from(deployment)],
      ['registry.jsonl',Buffer.from(journal)],['restore.json',restore],['policy.json',file(policy)]]) {
      const path=dir+'/'+kind+'.'+suffix;
      publish(path,bytes);
      check(capture(path,0,0o400,bytes.length).equals(bytes));
    }
    const {format,operationId:id,kind:selector,...binding}=r;
    const proof={format:'sabalan-biometric-carriers/v1',target:'production',operationId,releaseId:r.releaseId,
      recoveryReference:r.recoveryReference,images:r.images,encryptedBackup:reference,
      independentReadback:policy.sourceSha256,restore:policy.restoreSha256,independentAdmission,
      validFrom:started,expiresAt:validUntil,...(deployed?{deployment:r.deployment}:{})};
    const policySha256=sha(file(policy));
    const proposal={operationId,kind,binding,requestSha256,sourceSha256:policy.sourceSha256,
      policySha256,proof,expiresAt:validUntil};
    current();
    let repeated=false;
    return Object.freeze({current,policySha256,requestSha256,
      validate(id,consume) {
        check(id===operationId);
        current();
        custody.validateIndependentBiometricRequest(id,kind);
        check(consume(Object.freeze(structuredClone(proposal)))===undefined);
        current();
      },
      async recheck() {
        check(!repeated);
        repeated=true;
        current();
        check(file(await observe(operationId,kind,until)).equals(file(reply)));
        current();
      }});
  } catch { throw failure(); }
}
