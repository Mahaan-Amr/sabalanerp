import {test} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {previewInventory,previewBinding} from '../deploy/scripts/biometric-reader-preview-contract.mjs';
import {sealPreview} from '../deploy/scripts/biometric-reader-preview.mjs';
import {verifyReaderPreview} from '../deploy/scripts/biometric-reader-custody.mjs';

const sha = data=>crypto.createHash('sha256').update(data).digest('hex');
const image = value=>'sha256:'+sha(value);
const releaseId='20260504T120000Z-0123456789abcdef-release', buildId='erp_original';
const api='backend-api-'+sha(buildId).slice(0,48);
const rollbackReleaseSet=Object.fromEntries(['backend','frontend','nginx','postgres'].map(k=>[k,image(k)]));
const scope={deploymentId:'deploy-'+releaseId,releaseId,targetCommit:'a'.repeat(40),
  maintenanceSha256:sha('plan'),operatorPlanSha256:sha('plan'),publicationSha256:sha('publication'),
  rollbackReleaseSet,controlImage:image('candidate'),databaseOid:'32',systemIdentifier:'45',socketGid:222,
  maintenanceImages:{planSha256:sha('plan'),contentSha256:sha('content'),content:{applicationCommit:'a'.repeat(40),
    target:{composeFile:'docker-compose.prod.yml',qaPlanSha256:null},images:{backend:{image:image('candidate')}}}}};
const preview={observedAt:Date.now(),nonce:sha('one-use')};
const original={publicationSha256:scope.publicationSha256,priorWorker:sha('backend'),rollbackBuildId:buildId,
  readers:[{service:api,buildId,image:image('api')}],carriers:['backend',api].map((service,i)=>({
    service,id:sha('id'+i),image:image(i?'api':'backend'),status:'running',health:'healthy',
    activeClaimSha256:sha(service),mountsSha256:sha('mounts'+i),instanceSha256:sha('active'+i),lifetimeSha256:sha('life'+i)}))};

test('preview has no live heartbeat and commits to publication, plan, database, reader and Worker',()=>{
  const inventory=previewInventory(scope,original,preview);
  const binding=previewBinding(inventory,sha('definition'));
  assert.ok(!Object.hasOwn(inventory,'heartbeat'));
  assert.equal(binding.inventorySha256,sha(JSON.stringify(inventory)));
  assert.equal(binding.activeClaimSha256,original.priorWorker);
  for (const patch of [{databaseOid:'33'},{operatorPlanSha256:sha('other')},{socketGid:777}])
    assert.notDeepEqual(previewInventory({...scope,...patch},original,preview),inventory);
  for (const patch of [{publicationSha256:sha('other')},{priorWorker:sha('fake')},{carriers:original.carriers.slice(0,1)},
    {readers:[]},{carriers:original.carriers.map(c=>({...c,health:'starting'}))}])
    assert.throws(()=>previewInventory(scope,{...original,...patch},preview));
  assert.throws(()=>verifyReaderPreview({scope,mandate:{},payload:{inventory}}));
});

test('preview seals the exact definition for both original recovery recipients',()=>{
  const {publicKey,privateKey}=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
  const passphrase=sha('rollback');
  const bytes=Buffer.from('private-definition\n');
  const binding=previewBinding(previewInventory(scope,original,preview),sha(bytes));
  const packet=sealPreview(binding,bytes,passphrase,publicKey.export({format:'pem',type:'spki'}));
  assert.ok(!packet.includes(bytes));
  assert.equal(packet.subarray(0,8).toString(),'SABREC01');
  const end=12+packet.readUInt32BE(8),raw=packet.subarray(12,end);
  const h=JSON.parse(raw);
  assert.deepEqual(h.recipients.map(r=>r.keyId),['local-rollback','remote-recovery']);
  const [a,b]=h.recipients;
  const decode=x=>Buffer.from(x,'base64');
  const wrapping=crypto.scryptSync(passphrase,decode(a.salt),32,{N:32768,r:8,p:1,maxmem:64*1024**2});
  const u=crypto.createDecipheriv('aes-256-gcm',wrapping,decode(a.iv));
  u.setAAD(Buffer.from('sabalan-recovery-key:local-rollback')); u.setAuthTag(decode(a.tag));
  const key=Buffer.concat([u.update(decode(a.wrappedKey)),u.final()]);
  assert.deepEqual(key,crypto.privateDecrypt({key:privateKey,oaepHash:'sha256'},decode(b.wrappedKey)));
  const d=crypto.createDecipheriv('aes-256-gcm',key,decode(h.iv));
  d.setAAD(raw);d.setAuthTag(packet.subarray(-16));
  assert.deepEqual(Buffer.concat([d.update(packet.subarray(end,-16)),d.final()]),
    Buffer.concat([Buffer.from(JSON.stringify(binding)+'\n'),bytes]));
  assert.throws(()=>sealPreview(binding,Buffer.from('substitution'),passphrase,publicKey));
});

import {registerHooks} from 'node:module';
import {snapshot} from '../deploy/scripts/biometric-registry-checkpoint.mjs';
import {bindReaderRecovery} from '../deploy/scripts/biometric-reader-recovery-pin.mjs';

async function backup(t) {
  const descriptor=Object.getOwnPropertyDescriptor(process,'platform');
  const user=Object.getOwnPropertyDescriptor(process,'geteuid');
  t.after(()=>{
    Object.defineProperty(process,'platform',descriptor);
    if (user) Object.defineProperty(process,'geteuid',user); else delete process.geteuid;
    delete globalThis.readerFixtures;
  });
  const fixtures=globalThis.readerFixtures={};
  const hooks=registerHooks({resolve(name,context,next) {
    if (!context.parentURL?.endsWith('?preview-fixture')) return next(name,context);
    const kind={
      'node:fs':'export default globalThis.readerFixtures.fs',
      'node:child_process':'export const execFileSync=(...a)=>globalThis.readerFixtures.exec(...a)',
      './erp-worker-definition.mjs':'export const readPreviousWorkerIdentity=(...a)=>globalThis.readerFixtures.verify(...a)',
      './erp-retained-api-recovery.mjs':'export const withRecoveredApis=(...a)=>globalThis.readerFixtures.render(...a);export const apiRenderPin=(b)=>globalThis.readerFixtures.sha(b)',
    }[name];
    return kind?{shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(kind)}:next(name,context);
  }});
  let disk;
  const root='/run/sabalan-biometric-review';
  const file=root+'/preview-'+scope.deploymentId+'.sabrec';
  const stat={uid:0n,nlink:1n,dev:1n,ino:2n,isFile:()=>true,mode:0o400n};
  fixtures.fs={constants:{O_NOFOLLOW:1,O_RDONLY:2,O_DIRECTORY:4},realpathSync:path=>path,
    lstatSync(path){
      if (path===file) return {...stat,size:BigInt(disk.length)};
      if (path.endsWith('.lock')) return stat;
      return {...stat,isDirectory:()=>true,mode:0o700n};
    },fstatSync:()=>stat,
    readFileSync(path) {
      if (path==='/proc/self/fdinfo/9') return 'lock: 1: FLOCK ADVISORY WRITE 5 0:1:2 0 EOF\n';
      assert.equal(path,file);
      return Buffer.from(disk);
    },openSync(path,flag,mode) {
      if (path===root) return 7;
      assert.equal(path,file); assert.equal(flag,'wx'); assert.equal(mode,0o400);
      if (disk) throw new Error('exists');
      return 8;
    },writeFileSync(fd,data){assert.equal(fd,8); disk=Buffer.from(data);},fsyncSync(){},closeSync(){}};
  const {verifyReaderPreview:verify}=await import('../deploy/scripts/biometric-reader-custody.mjs?preview-fixture');
  hooks.deregister();
  Object.defineProperty(process,'platform',{configurable:true,value:'linux'});
  Object.defineProperty(process,'geteuid',{configurable:true,value:()=>0});
  const inventory=previewInventory(scope,original,{...preview,observedAt:Date.now()});
  const base={PC02:{value:'private-example'}};
  const definition=Buffer.from(JSON.stringify({config:{Env:['BIOMETRIC_WORKSTATIONS_JSON='+JSON.stringify(base)]},
    hostConfig:{},mounts:[]})+'\n');
  const definitionSha256=sha(definition);
  const binding=previewBinding(inventory,definitionSha256);
  const packet=Buffer.alloc(1024,23);
  const payload={format:'sabalan-biometric-reader-preview/v1',inventory,definitionSha256,
    initialMemberSha256:sha(snapshot(base,{})),ciphertext:packet.toString('base64')};
  const manifest={format:'sabalan-biometric-recovery-handoff/v1',maintenanceSha256:scope.maintenanceSha256};
  for (const role of ['custody','earlyRecovery','interruptionRecovery','carrierStaging','generationOneHandoff',
    'enrolledRollback','publicationGates']) manifest[role]=sha(role);
  const mandate={format:'sabalan-biometric-installation-mandate/v1',approved:true,target:'production',
    commands:['installation-preflight'],databaseOid:scope.databaseOid,systemIdentifier:scope.systemIdentifier,
    sessionPath:'/opt/sabalanerp/reports/deploy/active-deployment-session.json',approvalSha256:sha('approval'),
    deploymentId:scope.deploymentId,releaseId,targetCommit:scope.targetCommit,executorSha256:sha('executor'),
    validFrom:Date.now()-10000,validUntil:Date.now()+90000,maintenanceSha256:scope.maintenanceSha256,
    rollbackReleaseSetSha256:inventory.rollbackReleaseSetSha256,manifest};
  fixtures.exec=(program,args,options)=>{
    assert.equal(program,'/usr/bin/python3');assert.equal(args[0],'-IB');assert.equal(options.stdio[9],9);
    assert.deepEqual(options.input,Buffer.concat([Buffer.from(sha(packet)+definitionSha256),packet]));
    fixtures.plain=Buffer.concat([Buffer.from(JSON.stringify(binding)+'\n'),definition]);
    return fixtures.plain;
  };
  fixtures.verify=(bytes,i,b)=>{
    assert.deepEqual(bytes,definition);assert.deepEqual(i,inventory);assert.deepEqual(b,binding);
    return {environmentBindSha256:sha('env')};
  };
  fixtures.sha=sha;
  fixtures.render=(_,i,consume)=>{for(const enrolled of [false,true]) consume(api,enrolled,Buffer.from(String(enrolled)));};
  return {verify,mandate,payload,fixtures,reset(){disk=undefined;}};
}

test('custody consumes one preview and exports only measured recovery pins with dynamic fields unbound',async t=>{
  const {verify,mandate,payload,fixtures,reset}=await backup(t);
  const invoke=(m=mandate,p=payload)=>verify({scope,payload:p,mandate:m});
  for (const change of [{approved:false},{commands:[]},{validUntil:Date.now()},{rollbackInventory:sha('injected')},
    {databaseOid:'88'},{commands:['installation-preflight','enrolled-rollback-carriers']}])
    assert.throws(()=>invoke({...mandate,...change}));
  assert.throws(()=>invoke(mandate,{...payload,inventory:{...payload.inventory,heartbeat:sha('live')}}));
  assert.throws(()=>invoke(mandate,{...payload,initialMemberSha256:sha('fake')}));
  assert.ok(fixtures.plain.every(n=>n===0));
  assert.throws(()=>invoke());
  reset();
  const result=invoke();
  const {readerRecovery:r,legacy}=result.recovery;
  assert.equal(legacy,null);
  assert.equal(r.inventorySha256,null);assert.equal(r.workerDefinitionSha256,null);
  assert.equal(r.rollbackInventory,result.mandate.rollbackInventory);
  assert.notEqual(r.readbackSha256,r.restoreSha256);
  assert.doesNotThrow(()=>bindReaderRecovery(r,sha('inventory'),sha('worker')));
  assert.ok(fixtures.plain.every(n=>n===0));
  assert.ok(!JSON.stringify(result).includes('private-example'));
  assert.throws(()=>invoke());
});
