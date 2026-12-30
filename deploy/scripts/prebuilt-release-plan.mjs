/** Content selection only. Original restore, issuer and bootstrap retain authority. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isBuiltin} from 'node:module';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const roles=['backend','frontend','inquiry'],digest=/^[a-f0-9]{64}$/,commit=/^[a-f0-9]{40}$/,image=/^sha256:[a-f0-9]{64}$/;
const sha=raw=>createHash('sha256').update(raw).digest('hex');
const keys=(value,expected)=>assert.deepEqual(Object.keys(value).sort(),expected.slice().sort());
// Shared by the packer and both admission paths. A shell invocation, Python
// child and computed createRequire targets cannot be inferred from JS imports.
const scripts = names => names.map(name => 'deploy/scripts/' + name);
export const configurationRunner = 'deploy/scripts/protected-configuration.mjs';
export const registryModules = Object.freeze(scripts([
 'binding','checkpoint','controller','host','operations','review','state',
].map(name => 'biometric-registry-' + name + '.mjs')));
export const registryServices = Object.freeze([
 'biometricRegistryRecovery','biometricWorkstationRegistry','deploymentHostJournal','deploymentCheckpointStorage',
]);
// The routing owner invokes Python directly. The observer loads its peer
// by filename, and the closure check streams the runtime owner over stdin.
// Keep these inputs in the same source/output parity check as the JS files.
export const nativeObserverFiles = Object.freeze(scripts([
 'erp_native_checkpoint.py','erp_sms_return.py','erp_native_release.py','same-release-host.py',
 'backend-runtime-owner.py','legacy-backend-signal.py','native_host_packages.py',
 'native_postgres.py','native_postgres_transport.py','native_advisory.py','native_lease.py',
 'docker_engine_controller.py','native_source.py','native_handoff.py','host_postgres.py',
 'erp_edge_refresh.py','erp_ingress_gate.py','native_provision.py','native_engine_masks.py',
 'native_engine_packages.py','native_host_install.py',
]));
const registryFiles = [...registryModules,'deploy/scripts/native_postgres.py',
 ...registryServices.map(name => 'backend/dist/services/' + name + '.js')];
const readiness = 'deploy/scripts/erp-api-readiness.mjs';
const routingOwner = 'deploy/scripts/erp-protected-routing-owner.mjs';
const configurationFiles = [
 configurationRunner, routingOwner, 'backend/scripts/maintenance-image-binding.mjs',
 'backend/scripts/preserved-clamav-policy.mjs','scripts/deployment-storage.mjs','scripts/deployment-capacity.mjs',
 'scripts/performance-source-identity.mjs',
 ...scripts([
  'api-release-routing','browser-operation-journal','browser-release-proxy','browser-release-routing',
  'browser-routing-store','common-release-edge','erp-api-carrier','erp-blue-green-candidate',
  'erp-edge-epochs','erp-edge-fallback','erp-edge-native-business','erp-edge-native-qualification',
  'erp-edge-qa-runtime','erp-edge-qa-socket','erp-edge-refresh','erp-edge-retirement-channel',
  'erp-edge-transition','erp-frontend-slots','erp-layer-reserve','erp-preview-carriers',
  'legacy-scanner-retention','maintenance-image-selection','prebuilt-release-plan','preserved-clamav',
  'production-image-execution-binding','protected-erp-target','qa-remote-mount-guard','qualified-erp-artifacts',
  'qualified-erp-retention','release-endpoint-catalog','release-forwarding','serving-application-topology',
  'socket-release-proxy',
 ].map(name => name + '.mjs')),
];

const readinessFiles=[readiness,...scripts(['erp-fleet-review.mjs','erp-schema-compatibility.mjs','erp-data-qualification.mjs'])];
// Older routing owners do not import the SMS policy. Keep it in the
// reviewed import graph without requiring it of every operations receipt.
const smsPolicy='deploy/scripts/erp-sms-worker-compatibility.mjs';
const workerRecoveryFiles=scripts(['biometric-pc03.mjs','biometric-enrollment-observation.mjs','biometric-primary-observation.mjs','biometric-native-checkpoint.mjs','backup-retention-host.mjs','biometric-reader-recovery-pin.mjs','erp-installation-prefix.mjs','erp-installation-engine.mjs','erp-installation-recovery-prefix.mjs','erp-installation-recovery-census.mjs',
 'biometric-worker-candidate-input.mjs','biometric-worker-candidate-render.mjs',
 'biometric-legacy-restore-plan.mjs','biometric-legacy-name-check.mjs','biometric-legacy-created.mjs','biometric-legacy-transition.mjs','biometric-drain-executor.mjs',
 'biometric-legacy-engine.mjs','biometric-legacy-engine-storage.mjs',
 'biometric-legacy-engine-observations.mjs','biometric-legacy-engine-response.mjs',
 'biometric-legacy-journal.mjs','biometric-legacy-replay.mjs','biometric-matched-review.mjs',
 'erp-worker-rollback-compose.mjs','erp-retained-api-rollback.mjs','erp-retained-api-recovery.mjs',
 'erp-worker-bind-identity.mjs','erp-worker-created.mjs','erp-retained-api-created.mjs','erp-enrolled-cut.mjs',
 'erp-generation-one-boundary.mjs','erp-enrollment-fleet.mjs',
 'erp-worker-staging-compose.mjs','erp-worker-release-staging.mjs','erp-release-enrolled-reader.mjs','erp-release-member-context.mjs','erp-release-owner-input.mjs','erp-release-enrollment-history.mjs',
 'erp-release-worker-created.mjs','erp-release-worker-census.mjs','erp-release-worker-record.mjs','erp-release-worker-history.mjs','erp-enrollment-archived-readers.mjs','erp-enrolled-worker-restore.mjs','erp-enrolled-return.mjs','erp-enrolled-return-journal.mjs','erp-worker-release-engine.mjs','erp-retained-api-staging.mjs',
 'erp-worker-restoration.mjs','erp-worker-recovery-index.mjs','erp-worker-previous-release.mjs',
 'erp-worker-recovery-member.mjs','erp-worker-definition.mjs',
 'canonical-previous-release-configuration.mjs']);
const configurationModules=new Set([...configurationFiles,...registryModules,...readinessFiles,smsPolicy,
 ...workerRecoveryFiles]);

// Limit the dependency walker to reviewed identities, even if a future
// relative import happens to resolve to another file in the checkout.
export function configurationImports(file,bytes,includeRegistry){
 if(nativeObserverFiles.includes(file))return new Set();
 if(!configurationModules.has(file))return undefined;
 const text=bytes.toString('utf8'),result=new Set();
 assert.doesNotMatch(text,/\b(?:import|require)\s*\((?!\s*['"][^'"]+['"]\s*\))/,
  'Unresolved configuration module dependency: '+file);
 for(const expression of [/(?:\bimport|\bexport)\s[^;]*?\bfrom\s*['"]([^'"]+)['"]/g,
  /\b(?:import|require)\s*\(?\s*['"]([^'"]+)['"]/g]){
  for(const [,reference] of text.matchAll(expression)){
   if(reference.startsWith('node:') && isBuiltin(reference))continue;
   assert.ok(reference.startsWith('.'),'External configuration dependency: '+reference);
   const name=path.posix.normalize(path.posix.join(path.posix.dirname(file),reference));
   assert.ok(configurationModules.has(name),'Unreviewed configuration dependency: '+name);
   if(file===configurationRunner && !includeRegistry && registryModules.includes(name))continue;
   result.add(name);
  }
 }
 // This child process is outside the JS import graph. A routing owner
 // that calls it must pin the whole observer even if the receipt omits it.
 if((file===routingOwner && text.includes('hold-sms-return')) || file==='deploy/scripts/biometric-worker-candidate-render.mjs')
  for(const name of nativeObserverFiles)result.add(name);
 return result;
}

// This namespace belongs to the primary executable pack only. Maintenance
// independently hashes its whole Git tree, including issuer-only source.
export function assertPrimaryHostFile(name){
 if(/^(?:deploy\/scripts\/(?:biometric-registry|protected-configuration|erp-api-readiness)|backend\/dist\/)/i.test(name))
  assert.ok(name===configurationRunner || name===readiness || registryFiles.includes(name),'UNKNOWN_CONFIGURATION_HOST_FILE');
}

export function validateConfigurationHostFiles(files, {registryRequired=false, readinessRequired=false}={}) {
 assert.ok(files && typeof files==='object' && !Array.isArray(files));
 for(const [name,hash] of Object.entries(files)){
  assert.ok(/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(name) &&
   !name.split('/').some(part=>['.','..','__proto__','constructor','prototype'].includes(part)));
  assert.match(hash,digest);
  assertPrimaryHostFile(name);
 }
 const requireFiles=names=>{
  for(const name of names)assert.ok(Object.hasOwn(files,name),'Missing pinned host file: '+name);
 };
 requireFiles(configurationFiles);
 if(Object.hasOwn(files,'deploy/scripts/erp_sms_return.py'))requireFiles([smsPolicy]);
 // Both the legacy drain and registry-only packs predate the native observer.
 if(nativeObserverFiles.some(name=>name!=='deploy/scripts/legacy-backend-signal.py' &&
    name!=='deploy/scripts/native_postgres.py' && Object.hasOwn(files,name)))
  requireFiles(nativeObserverFiles);
 if(registryRequired || registryFiles.some(name=>name!=='deploy/scripts/native_postgres.py' && Object.hasOwn(files,name)))
  requireFiles(registryFiles);
 if(readinessRequired || Object.hasOwn(files,readiness))
  requireFiles(readinessFiles);
}

const graphKeys=['index','platform','config','rootfsDiffIds','archiveSha256','archiveBytes'];
export function validateImmutableApplicationGraph(selected,observed,archiveReceipt,store){
  keys(selected.archiveGraph,graphKeys);const graph=selected.archiveGraph;
  for(const key of ['index','platform','config'])assert.match(graph[key],image);
  assert.equal(store==='containerd'?graph.index:graph.config,selected.image,'PREBUILT_ACTIVATION_EXECUTION_NAMESPACE_CHANGED');assert.match(graph.archiveSha256,digest);assert.ok(Number.isSafeInteger(graph.archiveBytes)&&graph.archiveBytes>0);
  assert.ok(Array.isArray(graph.rootfsDiffIds)&&graph.rootfsDiffIds.length>0&&graph.rootfsDiffIds.length<=128);for(const layer of graph.rootfsDiffIds)assert.match(layer,image);
  for(const key of graphKeys)assert.deepEqual(archiveReceipt[key],graph[key],'PREBUILT_ARCHIVE_GRAPH_CHANGED');
  validateInstalledApplicationGraph(selected,observed,store);
  return graph;
}
export function validateInstalledApplicationGraph(selected,observed,store){
  const graph=selected.archiveGraph;
  assert.equal(observed.Id,selected.image,'PREBUILT_INSTALLED_EXECUTION_CHANGED');assert.equal(observed.Os,'linux');assert.equal(observed.Architecture,'amd64');assert.deepEqual(observed.RootFS.Layers,graph.rootfsDiffIds,'PREBUILT_INSTALLED_LAYERS_CHANGED');
  if(store==='containerd'){assert.equal(observed.Descriptor?.digest,graph.index);assert.ok(['application/vnd.oci.image.index.v1+json','application/vnd.docker.distribution.manifest.list.v2+json'].includes(observed.Descriptor?.mediaType));assert.ok(Number.isSafeInteger(observed.Descriptor.size)&&observed.Descriptor.size>0);}
  else assert.ok(!observed.Descriptor);
  return graph;
}
export function requirePrebuiltScannerSelection(plan){assert.ok(plan.preservedClamav,'PREBUILT_SCANNER_PRESERVATION_SELECTION_REQUIRED');return validateSelection(plan.preservedClamav);}
export function validatePrebuiltReleasePlan(plan,actual){
 keys(plan,['format','applicationCommit','applicationTree','applicationSourceHash','inquirySourceCommit','images','operations',...(Object.hasOwn(plan,'imageStore')?['imageStore']:[]),...(Object.hasOwn(plan,'preservedClamav')?['preservedClamav']:[])]);
 assert.ok(['sabalan-prebuilt-protected-release-plan/v1','sabalan-prebuilt-protected-release-plan/v2'].includes(plan.format));
 const retiredScanner=plan.format==='sabalan-prebuilt-protected-release-plan/v2';
 if(retiredScanner)assert.ok(!Object.hasOwn(plan,'preservedClamav'),'PREBUILT_RETIRED_SCANNER_MUST_BE_ABSENT');
 if(plan.preservedClamav){validateSelection(plan.preservedClamav);for(const name of preservationSources)assert.match(plan.operations.files[name],digest);}
 const store=plan.imageStore??'classic';assert.ok(['classic','containerd'].includes(store));assert.equal(actual.imageStore??'classic',store,'PREBUILT_NATIVE_IMAGE_STORE_CHANGED');
 for(const key of ['applicationCommit','applicationTree','inquirySourceCommit'])assert.match(plan[key],commit);
 assert.match(plan.applicationSourceHash,digest);keys(plan.images,roles);keys(plan.operations,['receiptSha256','files']);assert.match(plan.operations.receiptSha256,digest);
 assert.equal(actual.head,plan.applicationCommit,'PREBUILT_APPLICATION_COMMIT_CHANGED');assert.equal(actual.tree,plan.applicationTree,'PREBUILT_APPLICATION_TREE_CHANGED');
 assert.equal(actual.status,'','PREBUILT_APPLICATION_CHECKOUT_DIRTY');assert.equal(actual.inquiryStatus,'','PREBUILT_INQUIRY_CHECKOUT_DIRTY');
 assert.equal(actual.inquiryGitlink,plan.inquirySourceCommit);assert.equal(actual.inquiryHead,plan.inquirySourceCommit);
 assert.deepEqual(actual.operations,plan.operations,'PREBUILT_OPERATIONS_CHANGED');
 validateConfigurationHostFiles(plan.operations.files);
 for(const name of ['deploy/scripts/deploy.sh','deploy/scripts/dispatch-volume-preflight.mjs','deploy/scripts/dispatch-volume-transition.py','deploy/scripts/online-release-launcher.py','deploy/scripts/prebuilt-release-plan.mjs','deploy/scripts/storage-preflight.sh','deploy/scripts/storage-preflight.mjs','scripts/deployment-storage.mjs','scripts/deployment-capacity.mjs'])assert.match(plan.operations.files[name],digest);
 for(const role of roles){
  const selected=plan.images[role],observed=actual.images[role],receipt=actual.buildReceipts[role];
  keys(selected,['image','sourceCommit','archiveGraph','archiveReceipt','buildReceipt',...(role==='backend'?[]:['browser'])]);
  assert.match(selected.image,image);assert.match(selected.sourceCommit,commit);
  for(const reference of [selected.buildReceipt,selected.archiveReceipt]){keys(reference,['file','sha256']);assert.ok(path.posix.isAbsolute(reference.file));assert.match(reference.sha256,digest);}
  const graph=validateImmutableApplicationGraph(selected,observed,actual.archiveReceipts[role],store);
  if(role==='backend'){
   if(retiredScanner)assert.equal(observed.Config.Labels['io.sabalan.release.upload-policy'],'no-malware-scan','PREBUILT_UPLOAD_POLICY_CHANGED');
   assert.equal(selected.sourceCommit,plan.applicationCommit);assert.equal(receipt.format,'sabalan-current-backend-image/v1');assert.equal(receipt.pass,true);assert.equal(receipt.sourceUnchanged,true);
   assert.equal(receipt.sourceCommit,plan.applicationCommit);assert.equal(receipt.image.id,graph.index);assert.equal(receipt.performanceSourceHash,plan.applicationSourceHash);
   assert.equal(receipt.image.labels['io.sabalan.performance.source-commit'],plan.applicationCommit);assert.equal(receipt.image.labels['io.sabalan.performance.source-hash'],plan.applicationSourceHash);
   assert.equal(observed.Config.Labels['io.sabalan.performance.source-commit'],plan.applicationCommit);assert.equal(observed.Config.Labels['io.sabalan.performance.source-hash'],plan.applicationSourceHash);
  }else{
   keys(selected.browser,['id','nativeBuildId','manifestSha256']);assert.match(selected.browser.nativeBuildId,/^[A-Za-z0-9_-]{1,128}$/);assert.match(selected.browser.manifestSha256,digest);
   if(role==='frontend'){
    assert.equal(receipt.format,'sabalan-current-frontend-image-build/v2');assert.equal(receipt.pass,true);assert.equal(receipt.phase,'COMPLETE');assert.equal(receipt.outputImage.id,graph.index);assert.equal(receipt.sourceCommit,selected.sourceCommit);
    assert.match(selected.browser.id,/^erp_[a-z0-9_-]{8,90}$/);assert.equal(receipt.buildId,selected.browser.id);assert.equal(selected.browser.nativeBuildId,selected.browser.id);assert.equal(receipt.manifestSha256,selected.browser.manifestSha256);
   }else{
    const value=receipt.imageReceipt??receipt;assert.equal(value.format,'sabalan-inquiry-native-image-diagnostic/v1');assert.equal(value.image,graph.index);assert.equal(selected.sourceCommit,plan.inquirySourceCommit);assert.equal(value.inquirySourceCommit,plan.inquirySourceCommit);
    assert.match(selected.browser.id,/^inquiry_[a-z0-9_-]{8,120}$/);assert.equal(value.browserDeploymentId,selected.browser.id);
    // Inquiry's native Next BUILD_ID differs from its deploymentId. The
    // original compiled-browser carrier independently verifies both at runtime.
   }
  }
 }
 assert.equal(new Set(roles.map(role=>plan.images[role].image)).size,3);
 return Object.freeze({applicationCommit:plan.applicationCommit,applicationSourceHash:plan.applicationSourceHash,images:Object.fromEntries(roles.map(role=>[role,plan.images[role].image])),frontendBuildId:plan.images.frontend.browser.id,...(plan.preservedClamav?{preservedClamav:plan.preservedClamav}:{}),releaseAdmission:false});
}

export function readPinnedContent(file,expected,{privatePlan=false,maximum=128*1024**2}={}){
 assert.ok(path.isAbsolute(file)&&fs.realpathSync(file)===file);const before=fs.lstatSync(file,{bigint:true});
 assert.ok(before.isFile()&&!before.isSymbolicLink()&&before.uid===0n&&before.nlink===1n&&before.size>0n&&before.size<=BigInt(maximum)&&!(before.mode&0o022n));
 if(privatePlan)assert.equal(before.mode&0o777n,0o400n);
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK),pin=s=>['dev','ino','size','mtimeNs','ctimeNs','uid','mode','nlink'].map(key=>String(s[key]));
 try{assert.deepEqual(pin(fs.fstatSync(fd,{bigint:true})),pin(before));const raw=fs.readFileSync(fd);assert.deepEqual(pin(fs.fstatSync(fd,{bigint:true})),pin(before));assert.deepEqual(pin(fs.lstatSync(file,{bigint:true})),pin(before));if(expected){assert.match(expected,digest);assert.equal(sha(raw),expected,'PREBUILT_PINNED_BYTES_CHANGED');}return raw;}finally{fs.closeSync(fd);}
}
export function contentCommand(executable,args,cwd){const child=spawnSync(executable,args,{cwd,encoding:'utf8',maxBuffer:16*1024**2,stdio:['ignore','pipe','pipe']});assert.ifError(child.error);assert.equal(child.signal,null,'PREBUILT_ORIGINAL_CHILD_SIGNAL');assert.equal(child.status,0,'PREBUILT_ORIGINAL_CHILD_FAILED');return child.stdout;}
function originalPipes(){
 assert.equal(process.env.DEPLOYMENT_MODE??'release','release');const descriptors=['DEPLOYMENT_ONLINE_BOOTSTRAP_REQUEST_FD','DEPLOYMENT_ONLINE_BOOTSTRAP_RESPONSE_FD'].map(key=>{assert.match(process.env[key]??'',/^[1-9][0-9]*$/);const fd=Number(process.env[key]);assert.ok(fd>=3&&fs.fstatSync(fd).isFIFO(),'PREBUILT_ORIGINAL_PIPE_REQUIRED');return fd;});assert.notEqual(descriptors[0],descriptors[1]);
}
export function prebuiltReleaseExports(value){
 const entries={DEPLOYMENT_TARGET_COMMIT:value.applicationCommit,DEPLOYMENT_TARGET_BACKEND_IMAGE:value.images.backend,DEPLOYMENT_BACKEND_IMAGE:value.images.backend,DEPLOYMENT_FRONTEND_IMAGE:value.images.frontend,DEPLOYMENT_INQUIRY_IMAGE:value.images.inquiry??'',DEPLOYMENT_PREBUILT_BACKEND_EXECUTION_IMAGE:value.images.backend,DEPLOYMENT_PREBUILT_FRONTEND_EXECUTION_IMAGE:value.images.frontend,DEPLOYMENT_PREBUILT_INQUIRY_EXECUTION_IMAGE:value.images.inquiry??'',DEPLOYMENT_BROWSER_BUILD_ID:value.frontendBuildId,PERFORMANCE_RELEASE_COMMIT:value.applicationCommit,PERFORMANCE_RELEASE_SOURCE_HASH:value.applicationSourceHash,PERFORMANCE_RELEASE_BACKEND_IMAGE:value.images.backend,PERFORMANCE_RELEASE_FRONTEND_IMAGE:value.images.frontend,PERFORMANCE_RELEASE_INQUIRY_IMAGE:value.images.inquiry??''};
 if(value.applicationTopology)entries.DEPLOYMENT_APPLICATION_TOPOLOGY=value.applicationTopology;
 if(value.preservedClamav)entries.DEPLOYMENT_PRESERVED_CLAMAV_BINDING_HEX=Buffer.from(canonical(selectionBinding(value.preservedClamav,value.planSha256))).toString('hex');
 for(const [key,value] of Object.entries(entries))assert.match(value,key.endsWith('_INQUIRY_IMAGE')||key==='DEPLOYMENT_PREBUILT_INQUIRY_EXECUTION_IMAGE'?/^[a-zA-Z0-9_:-]*$/:/^[a-zA-Z0-9_:-]+$/);
 return Object.entries(entries).map(([key,value])=>`export ${key}='${value}'`).join('\n')+'\n';
}
// When invoked directly, verify the reviewed plan and its local import
// closure before evaluating those modules. Library consumers (including
// Maintenance) retain their own selection and trust boundary.
const direct=process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url);
let pinnedPlan;
if(direct){
 assert.equal(process.platform,'linux');assert.equal(process.getuid(),0);assert.equal(process.argv.length,6);originalPipes();
 const [planFile,expected,,operationsRoot]=process.argv.slice(2);
 assert.match(expected,digest);
 assert.equal(operationsRoot,path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'));
 pinnedPlan=JSON.parse(readPinnedContent(planFile,expected,{privatePlan:true,maximum:8*1024**2}));
 const files=pinnedPlan.operations.files;
 assert.match(pinnedPlan.operations.receiptSha256,digest);
 validateConfigurationHostFiles(files);
 const pending=new Set(['deploy/scripts/prebuilt-release-plan.mjs']);
 for(const name of pending){
  assert.match(files[name],digest);
  const bytes=readPinnedContent(path.join(operationsRoot,name),files[name]);
  for(const dependency of configurationImports(name,bytes,true))pending.add(dependency);
 }
}
const {validateSelection,selectionBinding,canonical,preservationSources}=await import('./preserved-clamav.mjs');
const {productionImageStore}=await import('./production-image-execution-binding.mjs');
if(direct){
 const [,expected,repository,operationsRoot]=process.argv.slice(2);assert.equal(fs.realpathSync(repository),repository);assert.equal(fs.realpathSync(operationsRoot),operationsRoot);
 const plan=pinnedPlan,actual={};
 if(plan.format==='sabalan-prebuilt-protected-release-plan/v1')requirePrebuiltScannerSelection(plan);
 else assert.equal(plan.format,'sabalan-prebuilt-protected-release-plan/v2');
 keys(plan.images,roles);assert.ok(plan.operations?.files);
 for(const role of roles){assert.match(plan.images[role].image,image);assert.equal(plan.images[role].image,(plan.imageStore==='containerd'?plan.images[role].archiveGraph.index:plan.images[role].archiveGraph.config));}
 const git=(...args)=>contentCommand('git',args,repository).trim();actual.head=git('rev-parse','HEAD');actual.tree=git('rev-parse','HEAD^{tree}');actual.status=git('status','--porcelain','--untracked-files=all');actual.inquiryGitlink=git('rev-parse','HEAD:apps/sabalan-inquiry');actual.inquiryHead=git('-C','apps/sabalan-inquiry','rev-parse','HEAD');actual.inquiryStatus=git('-C','apps/sabalan-inquiry','status','--porcelain','--untracked-files=all');
 // Git tree identity and build-input byte identity are separate namespaces:
 // Windows CRLF build hashes must never be equated to Linux checkout bytes.
 const receipt=JSON.parse(readPinnedContent(path.join(operationsRoot,'host-pack-receipt.json'),plan.operations.receiptSha256));assert.equal(receipt.format,'sabalan-online-controller-host-pack/v1');assert.equal(receipt.packagingComplete,true);
 const pins=Object.fromEntries(Object.entries(receipt.outputs).map(([name,pin])=>[name,pin.sha256]));
 const present=file=>Boolean(fs.lstatSync(file,{throwIfNoEntry:false}));
 // A legacy pack cannot acquire an enrolled registry or load loose modules
 // from the operations checkout that were omitted from its receipt.
 const registryRequired=present('/var/lib/sabalanerp/biometric-registry') ||
  registryModules.some(name=>present(path.join(operationsRoot,name)));
 validateConfigurationHostFiles(pins,{registryRequired});
 assert.deepEqual(pins,plan.operations.files,'PREBUILT_OPERATIONS_CHANGED');
 // Only these generated artifacts lack a byte-for-byte checkout source.
 // Generated client entries must originate in the pinned Prisma inventory.
 const generated=new Set(['host-crypto-metafile.json','host-kernel-metafile.json','backup-retention-metafile.json',
  'native-process-owner-artifact.json','host-prisma-artifact.json','deploy/scripts/native-process-owner',
  'deploy/scripts/online-release-host-kernel.cjs','deploy/scripts/online-release-host-crypto.cjs',
  'deploy/scripts/backup-checkpoint-retention.cjs',...registryServices.map(name=>'backend/dist/services/'+name+'.js')]);
 const clientRoot='deploy/scripts/online-release-host-dependencies/node_modules/@prisma/client/';
 if(Object.keys(pins).some(name=>name.startsWith(clientRoot))){
  assert.match(pins['host-prisma-artifact.json'],digest);
  const proof=JSON.parse(readPinnedContent(path.join(operationsRoot,'host-prisma-artifact.json'),pins['host-prisma-artifact.json']));
  for(const entry of proof.entries){
   const name=clientRoot+entry.target;
   assert.ok(!generated.has(name) && Object.hasOwn(pins,name) && pins[name]===entry.sha256);
   generated.add(name);
  }
 }
 actual.operations={receiptSha256:plan.operations.receiptSha256,files:{}};
 for(const [relative,pin] of Object.entries(receipt.outputs)){
  if(!generated.has(relative)){
   assert.ok(!relative.startsWith(clientRoot) && Object.hasOwn(receipt.sources,relative),'Unknown host output: '+relative);
   const source=receipt.sources[relative];
   if(relative.endsWith('.sh')){
    const projection=receipt.shellSourceProjections[relative];
    assert.equal(projection.sourceSha256,source.sha256);
    assert.equal(projection.outputSha256,pin.sha256);
   }else assert.equal(source.sha256,pin.sha256,'Host source differs from packaged module');
  }
  const bytes=readPinnedContent(path.join(operationsRoot,relative),pin.sha256);
  assert.equal(bytes.length,pin.bytes);
  const imports=configurationImports(relative,bytes,registryRequired || Object.hasOwn(pins,registryModules[0]));
  for(const name of imports??[])assert.ok(Object.hasOwn(pins,name),'Unpinned host dependency: '+name);
  actual.operations.files[relative]=sha(bytes);
 }
 actual.buildReceipts={};actual.archiveReceipts={};actual.images={};
 actual.imageStore=productionImageStore(JSON.parse(contentCommand('docker',['info','--format','{{json .}}'],repository)));
 for(const role of roles){const selected=plan.images[role];actual.buildReceipts[role]=JSON.parse(readPinnedContent(selected.buildReceipt.file,selected.buildReceipt.sha256,{privatePlan:true}));actual.archiveReceipts[role]=JSON.parse(readPinnedContent(selected.archiveReceipt.file,selected.archiveReceipt.sha256,{privatePlan:true}));
  contentCommand('docker',['compose','--env-file',process.env.DEPLOYMENT_PREBUILT_ENV_FILE,'-f',path.join(repository,'docker-compose.prod.yml'),'-p','sabalanerp','ps','--format','json'],repository);
  const rows=JSON.parse(contentCommand('docker',['image','inspect',selected.image],repository));assert.equal(rows.length,1);actual.images[role]=rows[0];
 }
 process.stdout.write(prebuiltReleaseExports({...validatePrebuiltReleasePlan(plan,actual),planSha256:expected}));
}
