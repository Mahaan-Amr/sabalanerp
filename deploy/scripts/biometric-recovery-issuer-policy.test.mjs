import {admissionTrust,drainHistory} from './biometric-registry-review.mjs';
import {issueAutomaticInstallation} from './biometric-installation-issuer.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import cp from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {nativeReaderBytes} from './biometric-reader-recovery-pin.mjs';
import {withIndependentReaderRecovery,withIndependentReaderDrain,independentDrainIntent} from './biometric-registry-issuer-validation.mjs';
import {recoveredApiClosure,legacyApiHealthTest,waitForClosedApi} from './erp-api-carrier.mjs';
import {recoveryPolicy,recoveryIndex,verifyClosedApiReturn,verifyIncidentChain,verifiedClosedPair,verifyIncidentSuccessor} from './biometric-recovery-issuer-policy.mjs';
import {verifyIndependentResponse} from './biometric-independent-response.mjs';

const sha = data=>createHash('sha256').update(data).digest('hex');
const hash = obj=>sha(JSON.stringify(obj));
const file = obj=>Buffer.from(JSON.stringify(obj)+'\n');
const storage='/srv/sabalanerp-recovery/checkpoints',root='/run/sabalan-biometric-review';
const keys='/etc/sabalan/biometric-admission',pub='/etc/sabalan-runtime/biometric-admission.der';
const gateKind='installation-gate',stepKind='reader-recovery-step';
const command='installation-drain-recover';
test('signed pair history requires the anchored terminal, both samples and a single v2 signer',()=>{
  const keys=generateKeyPairSync('ed25519');
  const operation='deploy-example',drain=sha('drain');
  const row=(role,extra={})=>{
    const claim={role,phase:'ACTIVE',previousSha256:sha(role),...extra};
    return {container:sha(role+'id'),image:sha(role+'image'),claim,pin:sha(nativeReaderBytes(claim))};
  };
  const worker=row('standalone'),api=row('erp-api',{workerSha256:worker.pin});
  function run(change='',version='97df0e26/v2') {
    const records=new Map();
    let prior=drain, issued=1000000;
    for(const action of ['intent','start-worker-once','bind-start-api-once','pair-observed']) {
      const grant=sha('grant'),journal=sha('journal'),nonce=sha(action);
      const sample={liveWorker:worker,liveApi:api,grant,journal,granted:true,apiProbe:'closed',
        oldSessions:0,workerSessions:true};
      const evidence=file([0,1].map(index=>({index,nonce,stage:action,time:issued-2+index,
        sample:change==='drift' && index===1 ? {...sample,oldSessions:1}:sample})));
      const statement={deploymentId:operation,format:'sabalan-incident-pair-return/'+version,action,nonce,
        prior:change==='prior'?sha('wrong'):prior,issued,until:issued+180000,evidence:sha(evidence),
        grant,journal,api:api.container,image:api.image,claim:api.claim.previousSha256,
        workerContainer:worker.container,workerImage:worker.image,workerTerminal:worker.claim.previousSha256};
      const signer=change==='rotate' && action==='pair-observed' ? generateKeyPairSync('ed25519') : keys;
      const signature=sign(null,file(statement),signer.privateKey);
      if(change==='signature') signature[0]^=1;
      const raw=file({statement,signature:signature.toString('base64'),
        public:signer.publicKey.export({type:'spki',format:'der'}).toString('base64')});
      records.set(action+'.signed',raw);
      records.set(action+'.measurements',evidence);
      prior=sha(raw);
      issued+=1000;
    }
    return verifyIncidentChain({operation,version,drain,terminal:change==='anchor'?sha('bad'):prior},
      (id,name)=>{assert.equal(id,operation);return records.get(name);});
  }
  for(const version of ['97df0e26/v2','1142f1e5/v3']) {
    assert.deepEqual(run('',version).api,api);
    for (const reason of ['drift','prior','rotate','signature','anchor'])
      assert.throws(()=>run(reason,version),reason);
  }
});

test('two signed lifetime transitions require the exact quiet Worker and API predecessors',()=>{
  const operation='deploy-successor', roles=['worker','api'];
  const previous={},pair={initial:{deploymentId:operation,inventory:{carriers:[]},
    closure:{event:'biometric-readers-drained',deploymentId:operation,details:{inventorySha256:sha('inventory')}},
    drainIntent:{order:['api','worker'],inventorySha256:sha('inventory')}}};
  for (const role of roles) {
    const claim={role,phase:'ACTIVE',namespace:'old-'+role};
    const pin=sha(nativeReaderBytes(claim));
    previous[role]={claim,pin,container:role,image:sha(role)};
    pair.initial.inventory.carriers.push({id:role,image:sha(role),activeClaimSha256:pin});
    const closed={...claim,phase:'QUIESCENT',activeClaimSha256:pin,databaseQuiet:true,nativeReaped:true,
      nativeStatus:0,stoppedBySignal:true};
    pair.initial[role==='worker'?'workerTerminal':'terminal']=closed;
    const current={...claim,namespace:'new-'+role,previousSha256:sha(nativeReaderBytes(closed))};
    pair[role]={...previous[role],claim:current,pin:sha(nativeReaderBytes(current))};
  }
  pair.initial.worker=previous.worker.pin;
  verifyIncidentSuccessor(operation,previous,pair);
  for(const role of roles) {
    for(const [field,value] of [['namespace','unrelated'],['nativeStatus',1],['databaseQuiet',false],
      ['nativeReaped',false],['phase','ACTIVE'],['activeClaimSha256',sha('other')]]) {
      const changed=structuredClone(pair);
      const closed=changed.initial[role==='worker'?'workerTerminal':'terminal'];
      closed[field]=value;
      changed[role].claim.previousSha256=sha(nativeReaderBytes(closed));
      assert.throws(()=>verifyIncidentSuccessor(operation,previous,changed));
    }
    const mixed=structuredClone(pair);
    mixed[role].claim.previousSha256=sha('wrong lifetime');
    assert.throws(()=>verifyIncidentSuccessor(operation,previous,mixed));
  }
  pair.initial.drainIntent.order.reverse();
  assert.throws(()=>verifyIncidentSuccessor(operation,previous,pair));
});

const now=Date.now()-20000;
const iso=delta=>new Date(now+delta).toISOString();

// All I/O is in memory. Each test owns one fresh keypair, generation and lock.
function machine(t) {
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const files=new Map([[pub,publicKey.export({type:'spki',format:'der'})]]);
  const dirs=new Set(['/etc/sabalan-runtime',storage,root]);
  const lock='/run/lock/sabalan-backup-storage.lock';
  const stat=(name,opts)=>{
    if(name===9) name=lock;
    if(!dirs.has(name)&&!files.has(name)&&name!==lock){
      if(opts?.throwIfNoEntry===false) return;
      throw Error('missing simulated file');
    }
    const number=opts?.bigint?BigInt:Number;
    const remote=name.startsWith(storage);
    return {uid:number(remote?501:0),dev:number(1),ino:number(31),nlink:number(1),
      size:number(files.get(name)?.length??0),mode:number(dirs.has(name)?0o700:remote?0o600:0o400),
      isDirectory:()=>dirs.has(name),isFile:()=>!dirs.has(name),isSymbolicLink:()=>false};
  };
  const host={locked:true,files,dirs};
  files.set(keys+'/issuer.der',files.get(pub));
  files.set(keys+'/issuer.pem',Buffer.from(privateKey.export({format:'pem',type:'pkcs8'})));
  if(path.sep!=='/') t.mock.method(path,'join',path.posix.join);
  const platform=Object.getOwnPropertyDescriptor(process,'platform'),uid=process.geteuid;
  Object.defineProperty(process,'platform',{value:'linux'});
  process.geteuid=()=>0;
  t.after(()=>{
    Object.defineProperty(process,'platform',platform);
    if(uid)process.geteuid=uid;else delete process.geteuid;
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const io={lstatSync:stat,fstatSync:stat,realpathSync:p=>p,openSync:(p,flags)=>{if(flags==='wx')assert.ok(!files.has(p));return p;},closeSync:()=>{},
    mkdirSync:p=>{assert.ok(!dirs.has(p));dirs.add(p);},fchownSync:()=>{},fsyncSync:()=>{},
    writeFileSync:(p,b)=>files.set(p,Buffer.from(b)),
    readdirSync:p=>[...files.keys()].filter(f=>f.startsWith(p+'/')).map(f=>f.slice(p.length+1)),
    readFileSync:p=>p==='/proc/self/fdinfo/9'?(host.locked?'lock: 1: FLOCK ADVISORY WRITE 1 08:02:31 0 EOF':''):Buffer.from(files.get(p)),
    readSync:(p,buf,offset=0,size=buf.length,pos=0)=>files.get(p).copy(buf,offset,pos,pos+size)};
  for(const [name,fn] of Object.entries(io))t.mock.method(fs,name,fn);
  t.mock.method(cp,'execFileSync',(p,args)=>{
    if(p==='/usr/bin/python3'){
      assert.ok(!files.has(args[4]) && files.has(args[3]));
      files.set(args[4],files.get(args[3]));
      files.delete(args[3]);
      return Buffer.alloc(0);
    }
    assert.equal(p,'/usr/bin/id');return Buffer.from('501')});
  syncBuiltinESMExports();
  host.publish=(proposal,request)=>{
    const {kind,requestSha256,...claims}=proposal;
    const proof={...claims,format:'sabalan-biometric-'+kind+'/v1',target:'production',independentAdmission:proposal.binding.approvalSha256};
    const decision={format:'sabalan-biometric-independent/v1',kind,approved:true,requestSha256,proof};
    const response=host.envelope(decision);
    verifyIndependentResponse({proposal,request,response,publicKey,now:Date.now()});
    return hash(decision);
  };
  host.envelope=decision=>{
    const payload=file(decision);
    const signature=sign(null,Buffer.concat([Buffer.from(decision.format+'\n'),payload]),privateKey);
    const response=file({payload:payload.toString('base64'),signature:signature.toString('base64')});
    files.set(storage+'/'+decision.proof.operationId+'-'+decision.kind+'.signed',response);
    return response;
  };
  return host;
}


function automaticOwner(t,host,mandate,readerRecovery) {
  const {files,dirs}=host;
  const ledger='/srv/sabalanerp-recovery/biometric-issuer';
  for(const name of ['/etc','/etc/sabalan','/srv','/srv/sabalanerp-recovery',ledger,keys,'/run'])dirs.add(name);
  Object.assign(mandate,{rollbackInventory:readerRecovery.rollbackInventory,earlyAuthorization:{approved:true},
    returnAuthorization:{approved:true},sessionPath:'/reports/active-deployment-session.json'});
  mandate.commands.push('installation-preflight','installation-inventory','installation-drain-check',
    'installation-drained','installation-prepare','installation-stage','installation-initialize','enrolled-rollback-carriers');
  files.set(keys+'/installation.json',file(mandate));
  const recovery={format:'sabalan-biometric-installation-recovery/v1',legacy:null,
    approvalSha256:mandate.approvalSha256,maintenanceSha256:mandate.maintenanceSha256,
    initialMemberSha256:sha('member'),readerRecovery:{...readerRecovery,inventorySha256:null,workerDefinitionSha256:null}};
  files.set(keys+'/recovery.json',file(recovery));
  const header=file({format:'sabalan-recovery',version:2,cipher:'aes-256-gcm',keyWrapping:'multi-recipient-v1',
    recipients:[{keyId:'local-rollback',algorithm:'scrypt-aes-256-gcm'},{keyId:'remote-recovery',algorithm:'rsa-oaep-sha256'}]});
  const size=Buffer.alloc(4);
  size.writeUInt32BE(header.length);
  files.set(root+'/preview-'+mandate.deploymentId+'.sabrec',Buffer.concat([Buffer.from('SABREC01'),size,header,Buffer.alloc(24)]));
  const binding={command:'installation-drain-check',phase:'TRAFFIC_BLOCKED',approvalSha256:mandate.approvalSha256,
    ...Object.fromEntries(['deploymentId','releaseId','targetCommit','maintenanceSha256','rollbackReleaseSetSha256']
      .map(k=>[k,mandate[k]]))};
  const operationId=sha('original-check'),kind=gateKind;
  const request=file({format:'sabalan-biometric-review/v1',kind,operationId,...binding});
  files.set(storage+'/'+operationId+'-'+kind+'.json',request);
  host.envelope({format:'sabalan-biometric-independent/v1',kind,approved:true,requestSha256:sha(request),
    proof:{operationId,format:'sabalan-biometric-installation-gate/v1',target:'production',binding,
      independentAdmission:mandate.approvalSha256,unknownCount:0,readerRecovery,
      inventorySha256:readerRecovery.inventorySha256,recoveryReadySha256:hash(readerRecovery)}});
  const stdout=process.stdout.write.bind(process.stdout);
  let challenge,clock=now;
  t.mock.method(Date,'now',()=>clock);
  t.mock.method(process.stdout,'write',(data,...rest)=>{
    if(!Buffer.isBuffer(data)||!data.toString().startsWith('{"format":"sabalan-biometric-observe/v1"'))return stdout(data,...rest);
    challenge=JSON.parse(data);
    return true;
  });
  t.mock.method(process.stdin,'iterator',async function*(){
    assert.ok([command,'installation-drained'].includes(challenge.command));
    host.nonces.add(challenge.nonce);
    clock=host.reply.readback.observedAt+10;
    const response=file({...challenge,format:'sabalan-biometric-observation/v1',...host.reply});
    challenge=null;
    yield response;
  });
  host.nonces=new Set();
  host.prepare=reply=>{host.reply=reply;clock=reply.source.observedAt-20;};
}

async function scenario(t,{full=true,mutate=()=>{},automatic=false,closing=false}={}) {
  const host=machine(t),{files,dirs}=host;
  const deploymentId='deploy-example',releaseId='release',targetCommit='a'.repeat(40),phase='TRAFFIC_BLOCKED';
  const approvalSha256=sha('approval'),maintenanceSha256=sha('maintenance'),executorSha256=sha('controller');
  const repository='/opt/sabalanerp', sessionPath='/reports/active-deployment-session.json';
  const databaseOid='15744',systemIdentifier='34255324864592',reviewExpiresAt=now+240000;
  const identity={deploymentId,releaseId,targetCommit},context={...identity,phase,databaseOid,systemIdentifier};
  const manifest={format:'sabalan-biometric-recovery-handoff/v1',maintenanceSha256,custody:sha('custody'),
    earlyRecovery:executorSha256,interruptionRecovery:sha('interrupt'),carrierStaging:sha('staging'),
    generationOneHandoff:sha('one'),enrolledRollback:sha('rollback'),publicationGates:sha('gates')};
  const rollbackReleaseSet=Object.fromEntries(['backend','frontend','nginx','postgres'].map(k=>[k,'sha256:'+sha(k)]));
  const rollbackReleaseSetSha256=hash(Object.entries(rollbackReleaseSet)),controlImage='sha256:'+sha('candidate');
  const mandate={format:'sabalan-biometric-installation-mandate/v1',approved:true,target:'production',manifest,
    ...context,approvalSha256,maintenanceSha256,executorSha256,rollbackReleaseSetSha256,validFrom:now,validUntil:reviewExpiresAt,
    commands:[command,'installation-drain','early-rollback-carriers'],readerRecoveryAuthorization:{
      approved:true,independentAdmission:approvalSha256,executorSha256,rebindWriterSha256:executorSha256}};
  files.set(keys+'/installation.json',file(mandate));
  const rows=[];
  function event(name,dt,details){
    const row={sequence:rows.length+1,previousHash:rows.at(-1)?.hash??null,event:name,deploymentId,phase,at:iso(dt),details};
    rows.push({...row,hash:hash(row)});
    return hash(row);
  }
  const beat=dt=>event('lease-heartbeat',dt,{leaseExpiresAt:iso(240000)});
  event('deployment-prepared',0,{maintenanceImages:{planSha256:maintenanceSha256,content:{applicationCommit:targetCommit,
    target:{composeFile:'docker-compose.prod.yml',qaPlanSha256:null},images:{backend:{image:controlImage}}}}});
  event('phase-transition',10,{});
  const inventoryBeat=beat(20);
  const buildId='erp_test',apiName='backend-api-'+sha(buildId).slice(0,48);
  const readers=[{service:apiName,buildId,image:'sha256:'+sha('api')}];
  const old={};
  function active(api,previous){
    const service=api?apiName:'backend',role=api?'erp-api':'standalone',instanceId=sha(service+(previous?'new':'old')).slice(0,48);
    const claim={format:'sabalan-runtime-native/v1',phase:'ACTIVE',role,clusterIdentifier:systemIdentifier,
      initialDatabase:{name:'sabalanerp',oid:databaseOid},instanceId,namespace:'sabalan-rt-'+instanceId,
      guardian:{pid:1,startTicks:'100',pidNamespace:'pid:[128]',bootId:'a'.repeat(8)+'-bbbb-cccc-dddd-'+'e'.repeat(12)},
      commandSha256:sha('["sh","scripts/start-backend.sh"]\n'),
      connection:{host:'/run/sabalan-postgres',port:5432,user:'sabalan_application_runtime'},
      previousSha256:previous?.claimSha256??sha('prior'),...(api?{buildId,workerSha256:old.worker,commit:'c'.repeat(40),edgeAddress:'private'}:{})};
    const claimSha256=sha(nativeReaderBytes(claim));
    if(!api)old.worker=claimSha256;
    return {container:sha(service),service,role,claim,claimSha256,workerSha256:old.worker,
      image:api?readers[0].image:rollbackReleaseSet.backend,project:'sabalanerp',oneoff:false,registry:'absent',
      mountHashes:[sha(service+'mount')],startedAt:iso(previous?(api&&full?7200:4300):-400),restartCount:0,
      running:true,status:'running',health:'healthy',pid:(api?22:11)+(previous?32:0),dead:false,error:'',autoRemove:false,
      stopSignal:'SIGTERM',restartPolicy:{name:'no'},paused:false,restarting:false,privileged:false,oomKilled:false};
  }
  const fleet=[active(false),active(true)];
  const carriers=fleet.map(i=>({service:i.service,id:i.container,image:i.image,status:i.status,health:i.health,activeClaimSha256:i.claimSha256,
    instanceSha256:hash([i.pid,i.startedAt,i.restartCount]),lifetimeSha256:hash([i.startedAt,i.restartCount]),mountsSha256:hash(i.mountHashes)}));
  const inventory={format:'sabalan-biometric-reader-inventory/v1',...identity,maintenanceSha256,heartbeat:inventoryBeat,
    rollbackReleaseSetSha256,publicationSha256:sha('publication'),rollbackBuildId:null,priorWorker:old.worker,
    previousBackend:rollbackReleaseSet.backend,candidateBackend:controlImage,readers,carriers};
  const inventorySha256=hash(inventory),rollbackInventory=sha('rollbackInventory'),recoveryHandoff=hash(manifest);
  event('biometric-reader-inventory',30,{inventory,inventorySha256,rollbackInventory,independentReadback:sha('first')});
  beat(40);
  const readerRecovery={format:'sabalan-biometric-reader-recovery/v1',...identity,maintenanceSha256,inventorySha256,rollbackInventory,
    rollbackReleaseSetSha256,executorSha256,workerDefinitionSha256:sha('definition'),readbackSha256:sha('readback'),restoreSha256:sha('restore'),
    publicationSha256:inventory.publicationSha256,rollbackBuildId:null,previousBackend:inventory.previousBackend,priorWorker:old.worker,
    workerSha256:old.worker,readers,carriers:carriers.map((c,i)=>({...c,registry:'absent',role:fleet[i].role,workerSha256:old.worker}))};
  const recoveryReadySha256=hash(readerRecovery);
  if(automatic)automaticOwner(t,host,mandate,readerRecovery);
  const history=[];
  let original,gate,drain,drainDecisionSha256,recoveryIntentSha256,rebindGrantSha256,previousReadback,retired;
  for(let n=-1;n<=(full?5:3);n++){
    if(n===0){
      beat(800);
      for(const item of fleet.filter(i=>full || i.role==='erp-api')){
        const claim={...item.claim,phase:'QUIESCENT',activeClaimSha256:item.claimSha256,
          nativeReaped:true,databaseQuiet:true,nativeStatus:0,stoppedBySignal:true};
        Object.assign(item,{claim:JSON.parse(nativeReaderBytes(claim)),claimSha256:sha(nativeReaderBytes(claim)),running:false,status:'exited',
          pid:0,exitCode:0,finishedAt:iso(item.role==='erp-api'?500:600)});
      }
      retired=fleet[0].claim.namespace;
    }
    const operationId=sha('operation'+n),kind=n>0?stepKind:gateKind,heartbeat=rows.at(-1).hash;
    const action=n<0?'installation-drain':closing?'installation-drained':command;
    const input={repository,sessionPath,command:action,phase,approvalSha256,maintenanceSha256,...identity,heartbeat,installation:null};
    const binding={command:action,phase,approvalSha256,maintenanceSha256,rollbackReleaseSetSha256,
      installationRequestSha256:hash(Object.keys(input).sort().map(k=>[k,input[k]])),...identity,heartbeat,
      installation:null,databaseOid,systemIdentifier,reviewExpiresAt};
    let stage;
    if(n>0){
      stage=n===1?'intent':n%2?'after':'before';
      const index=Math.floor((n-2)/2),i=full?index:1,carrier=carriers[i],position=gate.stopped.indexOf(carrier?.id);
      if(stage==='after')fleet[i]=active(i===1,fleet[i]);
      Object.assign(binding,{gateOperationId:gate.operationId,inventorySha256,rollbackInventory,
        drainIntentSha256:gate.drainIntentSha256,recoveryReadySha256,recoveryHandoff,recoveryIntentSha256,
        stage,index,previousReadback,exited:stage==='intent'?null:{id:carrier.id,status:'exited',
          terminal:gate.terminalClaims[position],finished:gate.finished[position]},
        ...(n===4?{rebindWorkerSha256:old.worker}:{})});
    }
    const request={format:'sabalan-biometric-review/v1',kind,operationId,...binding};
    const requestBytes=file(request);
    const deployment=Buffer.concat(rows.map(file)).toString();
    const observedAt=now+(n<0?100:1000+n*1300);
    const source={format:'sabalan-biometric-source-observation/v1',target:'production',repository,sessionPath,operationId,
      heartbeat,cut:{...context,leaseExpiresAt:reviewExpiresAt},holder:'sabalan-lock-'+deploymentId,advisoryId:741936425,
      maintenance:'closed',pid:12,birth:'123.123456',maintenanceSha256,recoveryHandoff,registry:'absent',generation:0,
      priorEnrollment:'absent',recoveryReference:null,journalAnchor:null,previousApplicationTopology:'erp-only',
      targetApplicationTopology:'erp-only',controlImage,rollbackReleaseSet,inventorySha256,rollbackInventory,
      observedAt,readerRecovery,recoveryReadySha256,executorSha256,unknownReaders:[],publicationSha256:inventory.publicationSha256,
      priorWorker:old.worker,currentBuildId:buildId,legacyBuildId:buildId,readers,fleet,rollbackBuildId:null,drainIntentSha256:null};
    if(n<0)source.drainPlan={format:'sabalan-legacy-backend-signal/v2',deploymentId,releaseId,
      signalDelivered:false,productionMutation:false,snapshot:{container:{kind:'NATIVE_WRAPPER_NOT_REQUIRED',
        containerId:fleet[0].container,image:fleet[0].image}}};
    else {
      const descendants=(closing?fleet:[fleet[1],fleet[0]]).filter(i=>!i.running).map(i=>({service:i.service,container:i.container,namespace:i.claim.namespace,processes:[]}));
      const sqlQuiet={databaseOid,systemIdentifier,namespaces:descendants.map(i=>i.namespace),sessions:[],preparedTransactions:[]};
      if(n>=4){
        sqlQuiet.namespaces.push(retired);
        Object.assign(sqlQuiet,{track_activities:'on',rolsuper:true,pgReadAllStatsUsage:true,
          workerSession:{datid:databaseOid,backend_type:'client backend',application_name:fleet[0].claim.namespace}});
      }
      Object.assign(source,{drainIntentSha256:sha(file(drain.intent)),recoveryExecutorSha256:executorSha256,
        rebindWriterSha256:executorSha256,intentWrittenAt:now+400,descendants,sqlQuiet,
        recoveryIntentSha256:n<2?null:recoveryIntentSha256,...(n>1?{recoveryIntentWrittenAt:now+2800}:{}),
        ...(n===5?{rebindGrantSha256}:{})});
    }
    const second=structuredClone(source);
    second.observedAt+=100;
    mutate(n,{source,second,request,history,host});
    const policy={format:'sabalan-biometric-review-policy/v1',target:'production',operationId,kind,command:action,
      validFrom:observedAt-20,validUntil:reviewExpiresAt,requestSha256:sha(requestBytes),sourceSha256:sha(file(source)),
      manifest,recoveryHandoff,sessionPath,approvalSha256,maintenanceSha256,rollbackReleaseSetSha256,registryJournalSha256:null,
      deploymentJournalSha256:sha(deployment),inventorySha256,rollbackInventory,observedAt,readBackAt:second.observedAt,
      independentReadback:sha(file(second)),readerRecoveryExecutorSha256:executorSha256,readerReadbackSha256:readerRecovery.readbackSha256,
      readerRestoreSha256:readerRecovery.restoreSha256,workerDefinitionSha256:readerRecovery.workerDefinitionSha256,
      recoveryReadySha256,heartbeat,executorSha256,unknownCount:0};
    const base=root+'/'+operationId;
    if(!automatic || n<0)dirs.add(base);
    const prefix=base+'/'+kind+'.';
    if(n<0){
      const intent=independentDrainIntent(source,deployment,policy);
      policy.drainIntentSha256=sha(intent);
      original=binding;
      drain={drainOperationId:operationId,intent:JSON.parse(intent)};
    }else{
      if(!closing){
      const result=recoveryPolicy({request,mandate,history,gate,drain,drainDecisionSha256},policy,source,inventory);
      Object.assign(policy,result.fields);
      if(result.intent && !automatic)files.set(prefix+'intent.json',result.intent);
      if(n===0){
        gate=structuredClone(policy);
        recoveryIntentSha256=sha(file({format:'sabalan-biometric-reader-recovery-intent/v1',...identity,heartbeat,maintenanceSha256,
          inventorySha256,rollbackInventory,drainIntentSha256:gate.drainIntentSha256,recoveryReadySha256,recoveryHandoff,
          independentReadback:policy.independentReadback,order:carriers.map(c=>c.id).filter(id=>gate.stopped.includes(id))}));
      }
      if(n===4)rebindGrantSha256=policy.rebindGrantSha256;
    }
    }
    files.set(storage+'/'+operationId+'-'+kind+'.json',requestBytes);
    if(automatic && n>=0){
      host.prepare({source,deployment,readback:second});
      await issueAutomaticInstallation(operationId,action,kind);
      const response=JSON.parse(files.get(storage+'/'+operationId+'-'+kind+'.signed'));
      const decision=JSON.parse(Buffer.from(response.payload,'base64'));
      const issued=JSON.parse(files.get(prefix+'policy.json'));
      assert.equal(decision.proof.policySha256,sha(file(issued)));
      assert.equal(decision.proof.independentReadback,policy.independentReadback);
      assert.equal(host.nonces.size,2*(n+1));
      if(n===0){
        const closingProof=decision.proof;
        const prior=drainHistory(storage,admissionTrust(),original,closingProof,drain.intent);
        assert.equal(prior.operationId,drain.drainOperationId);
        for(const key of ['drainOperationId','drainDecisionSha256']){
          const incomplete={...closingProof};
          delete incomplete[key];
          assert.throws(()=>drainHistory(storage,admissionTrust(),original,incomplete,drain.intent));
        }
        if(closing)return closingProof;
      }
      history.push({operationId,policySha256:sha(file(issued)),decisionSha256:hash(decision)});
      previousReadback=decision.proof.independentReadback;
      continue;
    }
    files.set(prefix+'source.json',file(source));
    files.set(prefix+'readback.json',file(second));
    files.set(prefix+'policy.json',file(policy));
    files.set(prefix+'deployment.jsonl',Buffer.from(deployment));
    let proposal;
    const consume=facts=>{proposal=facts};
    if(automatic)host.prepare({source:{observedAt:now+1200}});
    if(n<0)withIndependentReaderDrain(operationId,consume);
    else withIndependentReaderRecovery(operationId,kind,consume);
    assert.ok(proposal);
    if(automatic) {

      files.set(root+'/drain-'+inventorySha256+'.json',file(drain));
    }
    const decisionSha256=host.publish(proposal,requestBytes);
    if(n<0)drainDecisionSha256=decisionSha256;
    else {
      history.push({operationId,policySha256:sha(file(policy)),decisionSha256});
      previousReadback=proposal.independentReadback;
      assert.equal(recoveryIndex(request),n);
      assert.throws(()=>withIndependentReaderRecovery(operationId,kind,consume));
    }
  }
  return {history,rebindGrantSha256};
}

test('independent recovery binds Worker, API, ordered claims and the exact one-use grant',async t=>{
  const result=await scenario(t);
  assert.equal(result.history.length,6);
  assert.match(result.rebindGrantSha256,/^[a-f0-9]{64}$/);
});
test('API-only interruption issues no rebind grant',async t=>{
  const result=await scenario(t,{full:false});
  assert.equal(result.history.length,4);
  assert.equal(result.rebindGrantSha256,undefined);
});

for(const [reason,at,change] of [
  ['lost storage lock',0,({host})=>{host.locked=false}],
  ['unapproved executor',0,({source})=>{source.recoveryExecutorSha256=sha('other')}],
  ['unapproved grant writer',0,({second})=>{second.rebindWriterSha256=sha('other')}],
  ['unknown reader',0,({source})=>{source.unknownReaders.push('third')}],
  ['prepared transaction',0,({source,second})=>{for(const s of [source,second])s.sqlQuiet.preparedTransactions.push('pending')}],
  ['out of order stop',0,({source,second})=>{for(const s of [source,second])s.fleet[0].finishedAt=iso(450)}],
  ['missing intent predecessor',2,({history})=>{history.pop()}],
  ['changed signed predecessor',2,({history})=>{history[0].decisionSha256=sha('forged')}],
  ['changed inventory digest',2,({source})=>{source.readerRecovery.publicationSha256=sha('different')}],
  ['reused worker identity',3,({source,second})=>{for(const s of [source,second])s.fleet[0].startedAt=iso(-400)}],
  ['unlinked Worker',3,({source,second})=>{for(const s of [source,second])s.fleet[0].claim.previousSha256=sha('other')}],
  ['grant exists before permission',4,({source,second})=>{for(const s of [source,second])s.rebindGrantSha256=sha('early')}],
  ['new Worker lacks live session',4,({source,second})=>{for(const s of [source,second])delete s.sqlQuiet.workerSession}],
  ['query lacks access to session evidence',4,({source,second})=>{for(const s of [source,second]){s.sqlQuiet.rolsuper=false;s.sqlQuiet.pgReadAllStatsUsage=false}}],
  ['rebind grant differs after startup',5,({source,second})=>{for(const s of [source,second])s.rebindGrantSha256=sha('other')}],
  ['API image changed after rebind',5,({source,second})=>{for(const s of [source,second])s.fleet[1].image='sha256:'+sha('other')}],
  ['single readback changed',5,({second})=>{second.fleet[1].pid++}],
])test('rejects '+reason,async t=>{
  let exercised=false;
  await assert.rejects(()=>scenario(t,{mutate(n,state){if(n===at){change(state);exercised=true;}}}),
    /BIOMETRIC_(INDEPENDENT_EVIDENCE|READER_RECOVERY)_UNPROVEN/);
  assert.equal(exercised,true);
});

test('automatic storage owner issues and rechecks six fresh decisions under one bound cut',async t=>{
  assert.equal((await scenario(t,{automatic:true})).history.length,6);
});

test('actual closure consumer authenticates the signed execution and refuses either missing pointer',async t=>{
  const proof=await scenario(t,{automatic:true,closing:true});
  assert.equal(proof.binding.command,'installation-drained');
  assert.equal(proof.terminalClaims.length,2);
});

test('only the newly rebound predecessor can prove maintenance closure under the signed recovery cut',t=>{
  const container='54af2b78e0ab4edb2b6c35d831ea25127316a88b17818d10bbb383b4f2361f8c';
  const image='sha256:1c079f5e0b3f12bd410ccb8b2dc267d19426b961394fddd911131497784d6f13';
  const buildId='erp_dbf58792210205f74ec668f4d7200245',slot=sha(buildId);
  const service='backend-api-'+slot.slice(0,48),commit='0607764cfee13baed3ee7638acd966e5e711daaf';
  const activeClaimSha256='c9c95abaccb69c72e67a8932f8687083283422f9e00b0d0ec0ac02d713e3bc80';
  const carrier={id:container,image,service,activeClaimSha256,health:'maintenance-closed'};
  const inventory={carriers:[carrier]},inventorySha256=hash(inventory),heartbeat=sha('beat');
  const terminal={container,status:'exited',finishedAt:iso(2),claim:{phase:'QUIESCENT',activeClaimSha256}};
  const previousSha256=terminal.claimSha256=sha(nativeReaderBytes(terminal.claim));
  const releaseId='review',deploymentId='deploy-'+releaseId,targetCommit='a'.repeat(40),maintenanceSha256=sha('plan');
  const intent=file({format:'sabalan-biometric-reader-recovery-intent/v1',deploymentId,releaseId,targetCommit,
    maintenanceSha256,inventorySha256,heartbeat,order:[container]});
  const recoveryIntentSha256=sha(intent);
  const guardian={bootId:'boot',pid:1,pidNamespace:'pid:[9]',startTicks:'131'};
  const worker={guardian,phase:'ACTIVE',role:'standalone',format:'sabalan-runtime-native/v1',
    initialDatabase:{name:'sabalanerp'},connection:{port:5432},clusterIdentifier:'1234'};
  const workerSha256=sha(nativeReaderBytes(worker)),edgeAddress='172.23.0.9';
  const claim={...worker,workerSha256,role:'erp-api',buildId,commit,edgeAddress,previousSha256,
    lock:{device:'3',inode:'4'}};
  const claimSha256=sha(nativeReaderBytes(claim));
  const scope={heartbeat,inventorySha256,recoveryIntentSha256,previousSha256,workerSha256};
  const root='/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data';
  const reports='/opt/sabalanerp/reports/deploy/';
  const marker=root+'/deployment-maintenance.json',grant='/var/lib/sabalan-blue-green/api-grants/'+slot+'/'+workerSha256+'.json';
  const recovery=reports+'biometric-reader-recovery-'+deploymentId+'.json';
  const values=new Map([
    [marker,file({deploymentId,releaseId,activatedAt:iso(1)})],
    [reports+'active-deployment-session.json',file({phase:'TRAFFIC_BLOCKED',deploymentId,releaseId,targetCommit,
      maintenanceImages:{planSha256:maintenanceSha256}})],
    [recovery,intent],[root+'/deployment-runtime-native.json',nativeReaderBytes(worker)],
    [root+'/erp-api/'+slot+'/deployment-runtime-native.json',nativeReaderBytes(claim)],
    [grant,file({container,format:'sabalan-api-rebind/v1',image,service,workerSha256})],
    ['/proc/33/cgroup',container],['/proc/sys/kernel/random/boot_id','boot'],
    ['/proc/33/stat',') '+'x '.repeat(19)+'131'],['/proc/33/fdinfo/9','lock: 1: FLOCK ADVISORY WRITE 1 08:02:4 0 EOF'],
  ]);
  const row={Id:container,Image:image,RestartCount:0,State:{Status:'running',Pid:33,Running:true,
    StartedAt:iso(5),Health:{Status:'starting'},Dead:false,Paused:false,OOMKilled:false,Restarting:false,Error:''},
    Config:{Labels:{'com.docker.compose.service':service,'io.sabalan.performance.source-commit':commit},
      Healthcheck:{Test:legacyApiHealthTest},Env:['BACKEND_RUNTIME_ROLE=erp-api','APP_COMMIT='+commit,'ERP_API_IMAGE='+image,
        'ERP_API_BUILD_ID='+buildId,'ERP_API_EDGE_IPV4='+edgeAddress,
        'ERP_API_WORKER_SHA256=57b9b17193fc38626e1cb9e892663189b6f11e5f9394ff127b225c438a405e7e']},
    Mounts:[{Type:'volume',Name:'sabalanerp_recovery_coordination',Destination:'/app/recovery-coordination',Source:root,RW:false}]};
  let result='closed\n',mutate=false;
  t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
  t.mock.method(cp,'execFileSync',(program,args,opts)=>{
    assert.equal(program,'/usr/bin/docker');
    assert.deepEqual(args.slice(0,-1),['--host=unix:///var/run/docker.sock','exec',container,'node','-e']);
    assert.ok(args.at(-1).includes('r.status===503') && args.at(-1).includes('{"ready":false}') && opts.timeout<=5000);
    if(mutate) values.set(marker,file({deploymentId:'other'}));
    return result;
  });
  t.mock.method(fs,'realpathSync',p=>p);
  t.mock.method(fs,'readFileSync',p=>values.get(p));
  t.mock.method(fs,'readlinkSync',()=>guardian.pidNamespace);
  t.mock.method(fs,'lstatSync',(p,o)=>o?.bigint?
    {mode:p===recovery?0o400n:0o600n,dev:3n,ino:4n,ctimeNs:0n,nlink:1n,isFile:()=>true}:
    {isFile:()=>true,nlink:1,uid:0,size:values.get(p).length,mode:p===recovery?0o400:0o600});
  t.mock.method(fs,'statSync',()=>({dev:3n,ino:4n}));
  syncBuiltinESMExports();
  const observe=()=>recoveredApiClosure(row,deploymentId,scope);
  const maintenanceClosure=observe();
  row.State.Health.Status='unhealthy';
  assert.deepEqual(observe(),maintenanceClosure);
  const r={kind:stepKind,command,phase:'TRAFFIC_BLOCKED',stage:'after',exited:{id:container},heartbeat,inventorySha256,recoveryIntentSha256};
  const item={container,image,service,claim,claimSha256,maintenanceClosure,startedAt:iso(5),restartCount:0,error:'',health:'maintenance-closed'};
  const validate=value=>verifyClosedApiReturn(r,{inventory,inventorySha256},terminal,value,workerSha256);
  validate(item);
  for (const pin of ['ca4a61d898ccb0d6beb0c25ff47aa70b73b08bcf9d753cfe47559d037b2181b4',
    'c46f31403f9f797c143005143faf5b06206260a3dd177d8bf60923fdfeff2983',
    '7ddc214657a87af628d34f5463fe57479ce5bdf88d883eb2158fda0733b50285',
    '1269c6d9f8874926c7d9df0cc5b6c56ecc12aed96cff7b7e708accdb26504f80',
    '3a007442a427b9d8f3b0301cc08fbe070140138165ab2f6970c7f16a9e75c8eb',
    '2cd7e56069b74bd163061454922b87aa036ecbfe7e85f9b23633da5ace6f74fa',sha('foreign')]) {
    const next={...carrier,activeClaimSha256:pin};
    const currentInventory={carriers:[next]};
    const cut=hash(currentInventory);
    const closed={...terminal,claim:{...terminal.claim,activeClaimSha256:pin}};
    closed.claimSha256=sha(nativeReaderBytes(closed.claim));
    const fresh={...claim,previousSha256:closed.claimSha256};
    const digest=sha(nativeReaderBytes(fresh));
    const closure={...maintenanceClosure,inventorySha256:cut,previousSha256:closed.claimSha256,claimSha256:digest};
    const review=()=>verifyClosedApiReturn({...r,inventorySha256:cut},
      {inventory:currentInventory,inventorySha256:cut},closed,
      {...item,claim:fresh,claimSha256:digest,maintenanceClosure:closure},workerSha256);
    if (pin===sha('foreign')) assert.throws(review);
    else review();
  }
  assert.throws(()=>verifiedClosedPair({...item,claimSha256:sha('foreign')},null,null,()=>assert.fail()));
  for(const key of Object.keys(maintenanceClosure)) assert.throws(()=>validate({...item,
    maintenanceClosure:{...maintenanceClosure,[key]:key==='status'?200:sha('foreign')}}));
  for(const key of Object.keys(scope)) assert.throws(()=>recoveredApiClosure(row,deploymentId,{...scope,[key]:sha('foreign')}));
  for(const change of [{startedAt:iso(2)},{restartCount:1},{health:'healthy'},{container:sha('other')}])
    assert.throws(()=>validate({...item,...change}));
  const original=values.get(grant);
  values.set(grant,file({...JSON.parse(original),workerSha256:sha('other')}));
  assert.throws(observe);
  values.set(grant,original);
  row.State.Health.Status='healthy';
  assert.throws(observe);
  row.State.Health.Status='starting';
  result='starting\n';
  assert.equal(waitForClosedApi(container,1000),false);
  assert.throws(observe);
  result='';
  assert.throws(observe);
  result='closed\n';
  mutate=true;
  assert.throws(observe);
});
