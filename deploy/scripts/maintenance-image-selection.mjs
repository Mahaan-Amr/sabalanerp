/** Immutable content only; the ordinary maintenance controller owns every release gate. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import * as hostPolicy from './prebuilt-release-plan.mjs';
import {maintenanceImageBinding,maintenanceImageRoles,readMaintenanceRecord,validateMaintenanceResume,validateMaintenanceBinding} from '../../backend/scripts/maintenance-image-binding.mjs';
import {validatePreservationJournal} from './preserved-clamav.mjs';
import {productionImageStore} from './production-image-execution-binding.mjs';
const {validateImmutableApplicationGraph,validateInstalledApplicationGraph,prebuiltReleaseExports,readPinnedContent,contentCommand}=hostPolicy;
const hash=/^[a-f0-9]{64}$/,commit=/^[a-f0-9]{40}$/,image=/^sha256:[a-f0-9]{64}$/;
const sha=raw=>createHash('sha256').update(raw).digest('hex');
const keys=(v,k)=>assert.deepEqual(Object.keys(v).sort(),k.slice().sort());
export function validateMaintenanceSelection(plan,actual){
 keys(plan,['format','applicationCommit','applicationTree','applicationSourceHash','inquirySourceCommit','imageStore','target','operations','images','uploadPolicy']);
 const roles=maintenanceImageRoles(plan);
 for(const k of ['applicationCommit','applicationTree'])assert.match(plan[k],commit);
 assert.match(plan.applicationSourceHash,hash);assert.ok(['classic','containerd'].includes(plan.imageStore));assert.equal(actual.imageStore,plan.imageStore);
 assert.equal(actual.head,plan.applicationCommit);assert.equal(actual.tree,plan.applicationTree);assert.equal(actual.status,'');assert.equal(actual.inquiryStatus,'');assert.equal(actual.inquiryHead,plan.inquirySourceCommit);assert.equal(actual.inquiryGitlink,plan.inquirySourceCommit);
 keys(plan.target,['composeFile','qaPlanSha256']);assert.ok(['docker-compose.prod.yml','docker-compose.rehearsal.yml'].includes(plan.target.composeFile));
 if(plan.target.composeFile==='docker-compose.rehearsal.yml')assert.match(plan.target.qaPlanSha256,hash);else assert.equal(plan.target.qaPlanSha256,null);
 assert.deepEqual(actual.target,plan.target,'MAINTENANCE_TARGET_CHANGED');
 const hasReceipt=Object.hasOwn(plan.operations,'registryReceipt');
 keys(plan.operations,['commit','tree','files',...(hasReceipt?['registryReceipt']:[])]);
 const bundles=Object.keys(plan.operations.files).filter(name=>name.startsWith('backend/dist/'));
 if(hasReceipt || bundles.length){
  assert.ok(hasReceipt,'MAINTENANCE_REGISTRY_RECEIPT_REQUIRED');
  checkRegistryReference(plan.operations.registryReceipt);
  assert.deepEqual(bundles.sort(),hostPolicy.registryServices.map(name=>'backend/dist/services/'+name+'.js').sort());
  for(const name of bundles)assert.match(plan.operations.files[name],hash);
 }
 assert.match(plan.operations.commit,commit);assert.match(plan.operations.tree,commit);assert.match(plan.operations.files['deploy/scripts/deploy.sh'],hash);assert.deepEqual(actual.operations,plan.operations,'MAINTENANCE_OPERATIONS_CHANGED');
 assert.ok(['no-malware-scan','legacy-scanner'].includes(plan.uploadPolicy));assert.equal(actual.uploadPolicy,plan.uploadPolicy);assert.equal(actual.scannerRetained,plan.uploadPolicy==='legacy-scanner','MAINTENANCE_SOURCE_SCANNER_GRAPH_CHANGED');
 assert.equal(actual.operationsScannerRetained,actual.scannerRetained,'MAINTENANCE_OPERATIONS_SCANNER_GRAPH_INCOMPATIBLE');
 keys(plan.images,roles);
 if(plan.inquirySourceCommit===null){
  assert.equal(actual.applicationSourceHash,plan.applicationSourceHash,'MAINTENANCE_APPLICATION_SOURCE_CHANGED');
  assert.equal(actual.inquiryRetained,false,'MAINTENANCE_INQUIRY_GRAPH_CHANGED');
 }
 for(const role of roles){
  const selected=plan.images[role];keys(selected,['image','archiveFile','archiveGraph','browser']);assert.match(selected.image,image);assert.ok(path.posix.isAbsolute(selected.archiveFile));
  validateImmutableApplicationGraph(selected,actual.images[role],actual.archiveReceipts[role],plan.imageStore);
  const labels=actual.images[role].Config.Labels;
  assert.equal(labels['io.sabalan.performance.source-commit'],plan.applicationCommit,'MAINTENANCE_IMAGE_SOURCE_CHANGED');assert.equal(labels['io.sabalan.performance.source-hash'],plan.applicationSourceHash,'MAINTENANCE_IMAGE_SOURCE_BYTES_CHANGED');
  assert.deepEqual(actual.browsers[role],selected.browser,'MAINTENANCE_COMPILED_BROWSER_CHANGED');
  if(role==='backend'){
   assert.equal(selected.browser,null);
   assert.equal(labels['io.sabalan.release.upload-policy']||'legacy-scanner',plan.uploadPolicy,'MAINTENANCE_UPLOAD_POLICY_CHANGED');
   if(plan.inquirySourceCommit===null)assert.equal(labels['io.sabalan.release.application-topology'],'erp-only','MAINTENANCE_IMAGE_TOPOLOGY_CHANGED');
  }
  else{keys(selected.browser,['id','nativeBuildId','manifestSha256']);assert.match(selected.browser.id,role==='frontend'?/^erp_[a-z0-9_-]{8,90}$/:/^inquiry_[a-z0-9_-]{8,120}$/);assert.match(selected.browser.nativeBuildId,/^[A-Za-z0-9_-]{1,128}$/);assert.match(selected.browser.manifestSha256,hash);if(role==='frontend')assert.equal(selected.browser.nativeBuildId,selected.browser.id);}
 }
 assert.equal(new Set(roles.map(r=>plan.images[r].image)).size,roles.length);
 return {applicationCommit:plan.applicationCommit,applicationSourceHash:plan.applicationSourceHash,images:Object.fromEntries(roles.map(r=>[r,plan.images[r].image])),frontendBuildId:plan.images.frontend.browser.id,releaseAdmission:false};
}
function assertOrdinaryEnvironment(){
 assert.equal(process.env.DEPLOYMENT_MODE??'release','release');
 for(const name of ['DEPLOYMENT_ONLINE_BOOTSTRAP_REQUEST_FD','DEPLOYMENT_ONLINE_BOOTSTRAP_RESPONSE_FD','DEPLOYMENT_CLAMAV_TARGET_IMAGE'])assert.ok(!process.env[name],'MAINTENANCE_MODE_MIXED');
}
export function assertLock(repository){
 const file=path.join(repository,'.deploy-state/deployment.lock');assert.equal(fs.realpathSync(file),file);const named=fs.lstatSync(file,{bigint:true}),held=fs.fstatSync(9,{bigint:true});
 assert.ok(held.isFile()&&held.uid===0n&&held.nlink===1n&&!(held.mode&0o022n)&&held.dev===named.dev&&held.ino===named.ino);
 assert.ok([...fs.readFileSync('/proc/self/fdinfo/9','utf8').matchAll(/^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+[0-9a-f]+:[0-9a-f]+:(\d+)\s+0\s+EOF\s*$/gm)].some(row=>row[1]===String(held.ino)),'MAINTENANCE_FD9_LOCK_REQUIRED');
}
export function source(repository){
 const git=(...args)=>contentCommand('git',args,repository).trim();
 const row=git('ls-tree','HEAD','--','apps/sabalan-inquiry');
 const inquiryGitlink=row ? /^160000 commit ([a-f0-9]{40})\tapps\/sabalan-inquiry$/.exec(row)?.[1] : null;
 assert.notEqual(inquiryGitlink,undefined,'MAINTENANCE_INQUIRY_GITLINK_INVALID');
 return {head:git('rev-parse','HEAD'),tree:git('rev-parse','HEAD^{tree}'),status:git('status','--porcelain','--untracked-files=all'),inquiryGitlink,inquiryHead:inquiryGitlink?git('-C','apps/sabalan-inquiry','rev-parse','HEAD'):null,inquiryStatus:inquiryGitlink?git('-C','apps/sabalan-inquiry','status','--porcelain','--untracked-files=all'):''};
}
// The independently pinned, private observation request supplies the builder's
// receipt reference. Never discover a digest from an installed dist directory.
function checkRegistryReference(reference){
 assert.ok(typeof hostPolicy.validateConfigurationHostFiles==='function' &&
  hostPolicy.registryServices?.length===4,'MAINTENANCE_REGISTRY_PACK_POLICY_REQUIRED');
 keys(reference,['file','sha256']);
 assert.match(reference.sha256,hash);
 assert.ok(path.isAbsolute(reference.file) && path.basename(reference.file)==='host-pack-receipt.json');
}
function requireRegistryReceipt(reference,reports){
 if(reference!==undefined)return;
 const exists=file=>fs.lstatSync(file,{throwIfNoEntry:false});
 assert.ok(!exists('/var/lib/sabalanerp/biometric-registry') &&
  !(reports && exists(path.join(reports,'protected-configuration.current.json'))),
  'MAINTENANCE_REGISTRY_RECEIPT_REQUIRED');
}
function bindRegistryBundles(root,files,reference){
 checkRegistryReference(reference);
 const receipt=JSON.parse(readPinnedContent(reference.file,reference.sha256,{maximum:8*1024**2}));
 const registryOnly=receipt.format==='sabalan-maintenance-registry-pack/v1';
 const scope=registryOnly
  ? receipt.maintenanceRegistryOnly===true && receipt.onlineAdmission===false && !Object.hasOwn(receipt,'hostControllerPackOnly')
  : receipt.format==='sabalan-online-controller-host-pack/v1' && receipt.hostControllerPackOnly===true;
 assert.ok(scope && receipt.packagingComplete===true && receipt.requiresReviewedOperationsCheckout===true &&
  receipt.productionAdmission===false && receipt.databaseConnected===false && receipt.runtimeStarted===false,
  'MAINTENANCE_REGISTRY_PACK_REQUIRED');
 const {registryServices,registryModules,configurationRunner,validateConfigurationHostFiles}=hostPolicy;
 const outputs=Object.fromEntries(Object.entries(receipt.outputs).map(([name,pin])=>[name,pin.sha256]));
 validateConfigurationHostFiles(outputs,{registryRequired:true,readinessRequired:registryOnly});
 if(registryOnly){
  // This format is private to Maintenance. Recompute the fixed import closure
  // from the reviewed checkout. A receipt may never add host executables.
  const pending=new Set([configurationRunner,...hostPolicy.nativeObserverFiles,...registryModules,
   'deploy/scripts/erp-edge-fallback.mjs','deploy/scripts/erp-api-readiness.mjs']);
  for(const name of pending){
   assert.match(files[name],hash);
   const raw=readPinnedContent(path.join(root,name),files[name]);
   assert.equal(outputs[name],files[name],'MAINTENANCE_REGISTRY_OPERATIONS_CHANGED');
   for(const dependency of hostPolicy.configurationImports(name,raw,true))pending.add(dependency);
  }
  keys(outputs,[...pending,'deploy/scripts/deploy.sh',...registryServices.map(name=>'backend/dist/services/'+name+'.js')]);
  const lockPin=receipt.sources['backend/package-lock.json'];
  assert.match(lockPin.sha256,hash);
  const lock=readPinnedContent(path.join(root,'backend/package-lock.json'),lockPin.sha256);
  assert.equal(lock.length,lockPin.bytes);
  assert.equal(receipt.esbuildVersion,JSON.parse(lock).packages['node_modules/esbuild'].version);
 }
 const builder='scripts/build-online-controller-host-pack.mjs';
 assert.match(files[builder],hash);
 assert.equal(receipt.sources[builder].sha256,files[builder],'MAINTENANCE_REGISTRY_BUILDER_CHANGED');
 for(const name of [configurationRunner,...registryModules,'deploy/scripts/native_postgres.py',
  'deploy/scripts/prebuilt-release-plan.mjs','deploy/scripts/maintenance-image-selection.mjs','deploy/scripts/deploy.sh']){
  assert.equal(outputs[name],files[name],'MAINTENANCE_REGISTRY_OPERATIONS_CHANGED');
 }
 // Match the standalone packer's source closure to this operations checkout.
 for(const service of [...registryServices,'biometricRegistryStorage','recoveryCrypto',
  'deploymentCheckpointPolicy','qaNativeCheckpointReadback','onlineCheckpointDirectory']){
  const name='backend/src/services/'+service+'.ts';
  const pin=receipt.sources[name];
  assert.match(pin.sha256,hash);
  assert.equal(readPinnedContent(path.join(root,name),pin.sha256).length,pin.bytes);
 }
 for(const service of registryServices){
  const name='backend/dist/services/'+service+'.js';
  const pin=receipt.outputs[name];
  assert.equal(readPinnedContent(path.join(root,name),pin.sha256,{maximum:2**20}).length,pin.bytes);
  files[name]=pin.sha256;
 }
}
export function operations(root,registryReceipt){
 const git=(...args)=>contentCommand('git',args,root).trim();assert.equal(git('--no-optional-locks','status','--porcelain','--untracked-files=all'),'','MAINTENANCE_OPERATIONS_DIRTY');
 // Keep the Git inventory intact. The optional receipt adds only the four
 // generated content pins and carries no online authority.
 const files={};for(const relative of git('ls-files','--','deploy','scripts','backend/scripts','docker-compose*.yml','package.json','package-lock.json').split('\n')){
  assert.ok(relative&&!relative.split('/').includes('..')&&!path.isAbsolute(relative));files[relative]=sha(readPinnedContent(path.join(root,relative)));
 }
 const result={commit:git('rev-parse','HEAD'),tree:git('rev-parse','HEAD^{tree}'),files};
 if(registryReceipt!==undefined){
  bindRegistryBundles(root,files,registryReceipt);
  result.registryReceipt=registryReceipt;
 }
 return result;
}
function archive(repository,operationsRoot,file,selectedImage,role){
 assert.equal(fs.realpathSync(file),file);const stat=fs.lstatSync(file);assert.ok(stat.isFile()&&stat.uid===0&&stat.nlink===1&&!(stat.mode&0o022));
 const result=JSON.parse(contentCommand('python3',[path.join(operationsRoot,'deploy/scripts/maintenance-image-archive.py'),file,selectedImage,role],repository));
 return result;
}
async function main(){
 assert.equal(process.platform,'linux');assert.equal(process.getuid(),0);
 if(process.argv[2]==='resume'){
  assert.ok([4,6].includes(process.argv.length));
  const sessionFile=process.argv[3],session=JSON.parse(readPinnedContent(sessionFile)),directory=path.dirname(sessionFile);
  assert.match(session.deploymentId,/^[a-zA-Z0-9_-]{1,160}$/);
  const expectedDeploymentId=process.argv[4];
  const expectedPlanPin=process.argv[5];
  assert.equal(Boolean(expectedDeploymentId),Boolean(expectedPlanPin));
  if(expectedDeploymentId)assert.equal(session.deploymentId,expectedDeploymentId,'MAINTENANCE_RECOVERY_SESSION_CHANGED');
  const journalRaw=readPinnedContent(path.join(directory,'active-deployment.jsonl'));
  const first=validatePreservationJournal(journalRaw.toString('utf8').split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line)));
  const recordFile=path.join(directory,'maintenance-images-'+session.deploymentId+'.json');
  const inherited=process.env.DEPLOYMENT_MAINTENANCE_IMAGE_BINDING_HEX?validateMaintenanceBinding(JSON.parse(Buffer.from(process.env.DEPLOYMENT_MAINTENANCE_IMAGE_BINDING_HEX,'hex'))):null;
  const record=fs.existsSync(recordFile)?readMaintenanceRecord(recordFile,session.maintenanceImages):null;
  const binding=validateMaintenanceResume(session,first,record,inherited);
  if(expectedDeploymentId){
   assert.equal(binding?.format,'sabalan-maintenance-image-binding/v2','MAINTENANCE_RECOVERY_BINDING_CHANGED');
   assert.equal(binding.planSha256,expectedPlanPin,'MAINTENANCE_RECOVERY_PLAN_CHANGED');
  }
  if(binding){
   const savedPlan=JSON.parse(Buffer.from(record.planRawBase64,'base64'));
   requireRegistryReceipt(savedPlan.operations.registryReceipt,directory);
   const current=source(process.cwd());assert.equal(current.head,savedPlan.applicationCommit);assert.equal(current.tree,savedPlan.applicationTree);assert.equal(current.status,'');assert.equal(current.inquiryStatus,'');assert.equal(current.inquiryHead,savedPlan.inquirySourceCommit);assert.equal(current.inquiryGitlink,savedPlan.inquirySourceCommit);
   assert.deepEqual(operations(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'),savedPlan.operations.registryReceipt),savedPlan.operations,'MAINTENANCE_RECOVERY_OPERATIONS_CHANGED');
   if(binding.content.target.composeFile==='docker-compose.rehearsal.yml')assert.equal(process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256,binding.content.target.qaPlanSha256);else assert.ok(!process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_FILE&&!process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256);
   const store=productionImageStore(JSON.parse(contentCommand('docker',['info','--format','{{json .}}'],process.cwd())));assert.equal(store,binding.content.imageStore);
   for(const role of maintenanceImageRoles(savedPlan)){const selected=binding.content.images[role],rows=JSON.parse(contentCommand('docker',['image','inspect',selected.image],process.cwd()));assert.equal(rows.length,1);validateInstalledApplicationGraph(selected,rows[0],store);}
   process.stdout.write("export DEPLOYMENT_MAINTENANCE_IMAGE_BINDING_HEX='"+Buffer.from(JSON.stringify(binding)).toString('hex')+"'\nexport DEPLOYMENT_MAINTENANCE_UPLOAD_POLICY='"+binding.content.uploadPolicy+"'\nexport DEPLOYMENT_APPLICATION_TOPOLOGY='"+(savedPlan.inquirySourceCommit===null?'erp-only':'legacy-inquiry')+"'\n");
  }
  return;
 }
 assertOrdinaryEnvironment();
 assert.equal(process.argv.length,9);const [mode,file,pin,repository,operationsRoot,composeFile,qaPin]=process.argv.slice(2);
 assert.ok(['attest','verify','bind'].includes(mode));assert.equal(fs.realpathSync(repository),repository);assert.equal(fs.realpathSync(operationsRoot),operationsRoot);process.chdir(repository);
 const planRaw=readPinnedContent(file,pin,{privatePlan:true,maximum:8*1024**2}),input=JSON.parse(planRaw);
 const target={composeFile,qaPlanSha256:qaPin==='production'?null:qaPin};
 if(composeFile==='docker-compose.rehearsal.yml'){
  assert.equal(process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256,qaPin);assert.ok(process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_FILE);
  // Re-run the real selector, including mount/network/Engine identity and both renders.
  const selectorEnvironment={...process.env};
  // The host has allocated a new operation ID by the second verification.
  // Re-render the original plan without modifying that host session.
  delete selectorEnvironment.DEPLOYMENT_RELEASE_ID;
  for(const name of ['DEPLOYMENT_TARGET_COMMIT','DEPLOYMENT_TARGET_BACKEND_IMAGE','DEPLOYMENT_BACKEND_IMAGE','DEPLOYMENT_FRONTEND_IMAGE','DEPLOYMENT_INQUIRY_IMAGE','DEPLOYMENT_BROWSER_BUILD_ID','PERFORMANCE_RELEASE_COMMIT','PERFORMANCE_RELEASE_SOURCE_HASH','PERFORMANCE_RELEASE_BACKEND_IMAGE','PERFORMANCE_RELEASE_FRONTEND_IMAGE','PERFORMANCE_RELEASE_INQUIRY_IMAGE','DEPLOYMENT_APPLICATION_TOPOLOGY'])delete selectorEnvironment[name];
  const selector=spawnSync(process.execPath,[path.join(operationsRoot,'deploy/scripts/qa-rehearsal-target.mjs'),process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_FILE,qaPin,repository,process.env.DEPLOYMENT_PREBUILT_ENV_FILE],{cwd:repository,env:selectorEnvironment,encoding:'utf8',stdio:['ignore','pipe','pipe']});
  assert.ifError(selector.error);assert.equal(selector.status,0,'MAINTENANCE_QA_SELECTOR_REFUSED');assert.equal(selector.signal,null);assert.equal(selector.stdout.trim(),composeFile);
 }else{assert.equal(composeFile,'docker-compose.prod.yml');assert.equal(qaPin,'production');assert.ok(!process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_FILE&&!process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256);}
 const registryReceipt=mode==='attest'?input.registryReceipt:input.operations.registryReceipt;
 if(mode==='attest' && registryReceipt!==undefined)assertLock(repository);
 requireRegistryReceipt(registryReceipt,process.env.DEPLOYMENT_MAINTENANCE_REPORT_DIR);
 const actual={...source(repository),operations:operations(operationsRoot,registryReceipt),target,imageStore:productionImageStore(JSON.parse(contentCommand('docker',['info','--format','{{json .}}'],repository))),images:{},archiveReceipts:{},browsers:{}};
 const format=actual.inquiryGitlink===null?'v2':'v1';
 const roles=maintenanceImageRoles({format:'sabalan-maintenance-image-selection/'+format,inquirySourceCommit:actual.inquiryGitlink});
 if(mode==='attest'){
  assertLock(repository);keys(input,['format','images',...(registryReceipt!==undefined?['registryReceipt']:[])]);assert.equal(input.format,'sabalan-maintenance-image-observation-request/'+format);
 }else{
  assert.deepEqual(maintenanceImageRoles(input),roles,'MAINTENANCE_SOURCE_TOPOLOGY_CHANGED');
 }
 keys(input.images,roles);
 for(const role of roles){const selected=input.images[role];if(mode==='attest')keys(selected,['image','archiveFile']);assert.match(selected.image,image);
  const inspected=JSON.parse(contentCommand('docker',['image','inspect',selected.image],repository));assert.equal(inspected.length,1);actual.images[role]=inspected[0];
  const observed=archive(repository,operationsRoot,selected.archiveFile,selected.image,role);actual.archiveReceipts[role]=observed.graph;actual.browsers[role]=observed.browser;
 }
 const label=actual.images.backend.Config.Labels['io.sabalan.release.upload-policy'];
 actual.uploadPolicy=label||'legacy-scanner';assert.ok(['no-malware-scan','legacy-scanner'].includes(actual.uploadPolicy),'MAINTENANCE_UPLOAD_POLICY_CHANGED');
 const graphFile=contentCommand('sh',[path.join(operationsRoot,'deploy/scripts/release-compose-file.sh'),composeFile,'0',actual.uploadPolicy],repository).trim();
 const rendered=JSON.parse(contentCommand('docker',['compose','--profile','deployment','--env-file',process.env.DEPLOYMENT_PREBUILT_ENV_FILE,'-f',path.join(repository,graphFile),'-p','sabalanerp','config','--format','json'],repository));
 assert.equal(rendered.name,'sabalanerp');actual.scannerRetained=Object.hasOwn(rendered.services,'clamav');
 const operationsConfig=JSON.parse(contentCommand('docker',['compose','--profile','deployment','--env-file',process.env.DEPLOYMENT_PREBUILT_ENV_FILE,'-f',path.join(operationsRoot,'docker-compose.prod.yml'),'-p','sabalanerp','config','--format','json'],operationsRoot));
 actual.operationsScannerRetained=Object.hasOwn(operationsConfig.services,'clamav');
 actual.inquiryRetained=Object.hasOwn(rendered.services,'inquiry')||Object.hasOwn(operationsConfig.services,'inquiry');
 if(mode==='attest'||format==='v2'){
  const {performanceSourceHash}=await import('../../scripts/performance-source-identity.mjs');
  actual.applicationSourceHash=await performanceSourceHash();
 }
 let plan=input;
 if(mode==='attest'){
  // The producer measures bytes itself. This receipt makes no build-success,
  // restore, reader-compatibility, release-acceptance or activation claim.
  plan={format:'sabalan-maintenance-image-selection/'+format,applicationCommit:actual.head,applicationTree:actual.tree,applicationSourceHash:actual.applicationSourceHash,inquirySourceCommit:actual.inquiryGitlink,uploadPolicy:actual.uploadPolicy,imageStore:actual.imageStore,target,operations:actual.operations,images:Object.fromEntries(roles.map(role=>[role,{...input.images[role],archiveGraph:actual.archiveReceipts[role],browser:actual.browsers[role]}]))};
 }
 const selected=validateMaintenanceSelection(plan,actual);
 // A changed checkout/operations map during a long archive read is a refusal.
 assert.deepEqual(source(repository),Object.fromEntries(['head','tree','status','inquiryGitlink','inquiryHead','inquiryStatus'].map(k=>[k,actual[k]]))); assert.deepEqual(operations(operationsRoot,registryReceipt),actual.operations);
 if(mode==='bind'){
  assertLock(repository);assert.match(process.env.DEPLOYMENT_ID??'',/^deploy-[A-Za-z0-9_-]{1,160}$/);
  const directory=process.env.DEPLOYMENT_MAINTENANCE_REPORT_DIR;assert.ok(path.isAbsolute(directory)&&fs.realpathSync(directory)===directory);
  const record=path.join(directory,'maintenance-images-'+process.env.DEPLOYMENT_ID+'.json'),binding=maintenanceImageBinding(plan,pin);
  const fd=fs.openSync(record,'wx',0o400);try{fs.writeFileSync(fd,JSON.stringify({format:'sabalan-maintenance-image-record/v1',binding,planRawBase64:planRaw.toString('base64')})+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  const dir=fs.openSync(directory,'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
  process.stdout.write("export DEPLOYMENT_MAINTENANCE_IMAGE_BINDING_HEX='"+Buffer.from(JSON.stringify(binding)).toString('hex')+"'\n");
}
 if(mode==='attest'){assertLock(repository);process.stdout.write(JSON.stringify(plan)+'\n');}else process.stdout.write(prebuiltReleaseExports({...selected,applicationTopology:plan.inquirySourceCommit===null?'erp-only':'legacy-inquiry'})+"export DEPLOYMENT_MAINTENANCE_UPLOAD_POLICY='"+plan.uploadPolicy+"'\n");
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{process.stderr.write('MAINTENANCE_IMAGE_SELECTION_INVALID: '+error.message+'\n');process.exitCode=1;});
