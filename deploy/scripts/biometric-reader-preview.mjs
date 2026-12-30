// Primary root observer. The caller owns the administrative channel and
// verifies the measured deployment plan under the existing FD9 throughout.
import crypto from 'node:crypto';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {isDeepStrictEqual as same} from 'node:util';
import {validateMaintenanceBinding} from '../../backend/scripts/maintenance-image-binding.mjs';
import {assertLock} from './maintenance-image-selection.mjs';
import {readPinnedContent} from './prebuilt-release-plan.mjs';
import {BrowserRoutingStore} from './browser-routing-store.mjs';
import {registrySource} from './biometric-registry-binding.mjs';
import {snapshot} from './biometric-registry-checkpoint.mjs';
import {observeWorkerInputs,renderPreviousWorker} from './erp-worker-previous-release.mjs';
import {buildWorkerRecoveryDefinition,readPreviousWorkerIdentity} from './erp-worker-definition.mjs';
import {measureIndependentWorkerDefinition} from './erp-worker-independent-observation.mjs';
import {previewInventory,previewBinding,check,sha,hash} from './biometric-reader-preview-contract.mjs';

const root='/opt/sabalanerp';
const reports=root+'/reports/deploy';

// Use the repository v2 two-recipient format entirely in memory. Preview
// plaintext must never enter a normal recovery index, scratch file or log.
export function sealPreview(binding,bytes,passphrase,pem) {
  check(Buffer.isBuffer(bytes) && bytes.length>0 && bytes.length<=525000 &&
    sha(bytes)===binding.definitionSha256 && typeof passphrase==='string' && passphrase.length>=32);
  const remote=crypto.createPublicKey(pem);
  check(remote.asymmetricKeyType==='rsa' && remote.asymmetricKeyDetails.modulusLength>=2048);
  const salt=crypto.randomBytes(16),localIv=crypto.randomBytes(12),iv=crypto.randomBytes(12);
  const key=crypto.randomBytes(32);
  let wrapping;
  try {
    wrapping=crypto.scryptSync(passphrase,salt,32,{N:32768,r:8,p:1,maxmem:64*1024**2});
    const wrap=crypto.createCipheriv('aes-256-gcm',wrapping,localIv);
    wrap.setAAD(Buffer.from('sabalan-recovery-key:local-rollback'));
    const wrapped=Buffer.concat([wrap.update(key),wrap.final()]);
    const external=crypto.publicEncrypt({key:remote,padding:crypto.constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},key);
    const recipients=[{keyId:'local-rollback',algorithm:'scrypt-aes-256-gcm',salt:salt.toString('base64'),
      iv:localIv.toString('base64'),wrappedKey:wrapped.toString('base64'),tag:wrap.getAuthTag().toString('base64')},
      {keyId:'remote-recovery',algorithm:'rsa-oaep-sha256',wrappedKey:external.toString('base64')}];
    const raw=Buffer.from(JSON.stringify({format:'sabalan-recovery',version:2,cipher:'aes-256-gcm',
      keyWrapping:'multi-recipient-v1',iv:iv.toString('base64'),recipients}));
    const prefix=Buffer.alloc(12);
    prefix.write('SABREC01'); prefix.writeUInt32BE(raw.length,8);
    const cipher=crypto.createCipheriv('aes-256-gcm',key,iv);
    cipher.setAAD(raw);
    return Buffer.concat([prefix,raw,cipher.update(JSON.stringify(binding)+'\n'),cipher.update(bytes),
      cipher.final(),cipher.getAuthTag()]);
  } finally { key.fill(0); wrapping?.fill(0); }
}

function inspect(type,...ids) {
  const raw=execFileSync('/usr/bin/docker',['--host=unix:///var/run/docker.sock','inspect','--type='+type,...ids],{
    cwd:root,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},stdio:['ignore','pipe','ignore'],timeout:5000,maxBuffer:16*1024**2});
  try {
    const rows=JSON.parse(raw);
    check(same(rows.map(r=>r.Id),ids));
    return rows;
  } finally { raw.fill(0); }
}

function originalReaders(observed,scope) {
  const {publicationSha256,rollbackBuildId,priorWorker,readers,fleet,currentBuildId,legacyBuildId}=observed;
  check([currentBuildId,legacyBuildId].every(id=>readers.some(r=>r.buildId===id)));
  const carriers=fleet.map(item=>{
    const {service,container:id,image,status,health,claim,claimSha256:activeClaimSha256,pid,startedAt,restartCount}=item;
    check(item.running && item.registry==='absent' && !item.privileged && !item.restarting &&
      !item.oomKilled && !item.paused && claim.phase==='ACTIVE' && claim.clusterIdentifier===scope.systemIdentifier &&
      claim.initialDatabase.name==='sabalanerp' && claim.initialDatabase.oid===scope.databaseOid &&
      claim.role===(service==='backend'?'standalone':'erp-api') && item.workerSha256===priorWorker &&
      Number.isSafeInteger(pid) && pid>1 && Number.isFinite(Date.parse(startedAt)) &&
      Number.isSafeInteger(restartCount) && restartCount>=0 && item.mountHashes.length>0);
    return {service,id,image,status,health,activeClaimSha256,instanceSha256:hash([pid,startedAt,restartCount]),
      lifetimeSha256:hash([startedAt,restartCount]),mountsSha256:hash(item.mountHashes)};
  });
  return {publicationSha256,rollbackBuildId,priorWorker,readers,carriers};
}

export async function captureReaderPreview({scope,guard}) {
  let env,definition,initial;
  try {
    check(process.platform==='linux' && process.geteuid()===0 && typeof guard==='function');
    const {deploymentSettings}=await import('./biometric-registry-host.mjs');
    const {census}=await import('./biometric-primary-observation.mjs');
    const owner=process.pid, original=hash(scope), observedAt=Date.now();
    const settings=deploymentSettings();
    const routing=new BrowserRoutingStore({directory:root+'/.deploy-state/erp-blue-green/publications'});
    const {parseRegistryBase}=createRequire(import.meta.url)(root+'/backend/dist/services/biometricWorkstationRegistry.js');
    async function current() {
      assertLock(root);
      check(await guard()===true && owner===process.pid && hash(scope)===original &&
        Date.now()>=observedAt && Date.now()<observedAt+120000 && settings.reports===reports &&
        !fs.lstatSync(registrySource,{throwIfNoEntry:false}) &&
        !fs.lstatSync(reports+'/biometric-registry/biometric-registry.jsonl',{throwIfNoEntry:false}) &&
        !fs.readdirSync(reports).some(n=>n.startsWith('protected-configuration.current.json') ||
          n.startsWith('biometric-registry.prepared.json')));
      validateMaintenanceBinding(scope.maintenanceImages);
      settings.assertRegistryDisabled();
      settings.check();
      assertLock(root);
    }
    await current();
    const head=await routing.readPublication();
    const readers=originalReaders(census(head,scope,null,false),scope);
    const inventory=previewInventory(scope,readers,{observedAt,nonce:crypto.randomBytes(32).toString('hex')});
    const inventorySha256=hash(inventory);
    const {id,image}=inventory.carriers[0];
    const base=parseRegistryBase(settings.composeBase());
    initial=snapshot(base,{});
    const initialMemberSha256=sha(initial);
    const getObservation=()=>{
      const [currentInspect,api]=inspect('container',...inventory.carriers.map(c=>c.id));
      for (const row of [currentInspect,api]) {
        const key='BIOMETRIC_WORKSTATIONS_JSON=';
        const values=row.Config.Env.filter(line=>line.startsWith(key));
        check(values.length===1 && JSON.stringify(parseRegistryBase(values[0].slice(key.length)))===JSON.stringify(base));
      }
      return {currentInspect,apiRows:[api],immutableImageInspect:inspect('image',image)[0],inventory};
    };
    const obs=getObservation();
    const {inputs,recheck}=observeWorkerInputs({id,image,currentInspect:obs.currentInspect});
    const environmentBindSha256=inputs.environmentBindProof.expectedSha256;
    const render=renderPreviousWorker({reports,releaseId:inputs.releaseId,sourceCommit:inputs.sourceCommit,
      backendImage:image,nginxImage:scope.rollbackReleaseSet.nginx,socketGid:scope.socketGid,environmentBindSha256});
    env=readPinnedContent(root+'/deploy/.env.prod',environmentBindSha256,{maximum:1024**2});
    const {workerDefinitionSha256}=measureIndependentWorkerDefinition({...obs,environmentBytes:Buffer.from(env)},
      {...scope,inventorySha256},inputs,render);
    recheck();
    await current();
    definition=buildWorkerRecoveryDefinition({...getObservation(),environmentBytes:env,canonicalService:render.canonicalService},
      {...inputs,deploymentId:scope.deploymentId,inventorySha256,originalOverrides:render.originalOverrides});
    const {definitionSha256,bytes}=definition;
    const prior=readPreviousWorkerIdentity(bytes,inventory,{definitionSha256,inventorySha256});
    check(workerDefinitionSha256===definitionSha256 && prior.configHash===render.configHash &&
      prior.releaseId===inputs.releaseId && prior.sourceCommit===inputs.sourceCommit &&
      prior.environmentBindSha256===environmentBindSha256);
    const storage=settings.checkpointStorage;
    const local=storage.readSecret('DEPLOYMENT_LOCAL_ROLLBACK_KEY');
    const remote=storage.readConfiguredFile('DEPLOYMENT_REMOTE_RECOVERY_PUBLIC_KEY');
    const packet=sealPreview(previewBinding(inventory,definitionSha256),bytes,local,remote);
    check(same(await routing.readPublication(),head) && same(originalReaders(census(head,scope,null,false),scope),readers) &&
      storage.readSecret('DEPLOYMENT_LOCAL_ROLLBACK_KEY')===local &&
      storage.readConfiguredFile('DEPLOYMENT_REMOTE_RECOVERY_PUBLIC_KEY')===remote);
    recheck();
    await current();
    return {format:'sabalan-biometric-reader-preview/v1',inventory,definitionSha256,initialMemberSha256,
      ciphertext:packet.toString('base64')};
  } catch { throw new Error('ERP_READER_PREVIEW_UNPROVEN'); }
  finally { env?.fill(0); definition?.bytes.fill(0); initial?.fill(0); }
}
