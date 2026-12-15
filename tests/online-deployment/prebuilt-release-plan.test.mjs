import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {validatePrebuiltReleasePlan,prebuiltReleaseExports,requirePrebuiltScannerSelection} from '../../deploy/scripts/prebuilt-release-plan.mjs';

const hash=character=>character.repeat(64),image=character=>'sha256:'+hash(character);
function fixture(){
 const operations={receiptSha256:hash('a'),files:Object.fromEntries(['deploy/scripts/deploy.sh','deploy/scripts/dispatch-volume-preflight.mjs','deploy/scripts/dispatch-volume-transition.py','deploy/scripts/online-release-launcher.py','deploy/scripts/prebuilt-release-plan.mjs','deploy/scripts/storage-preflight.sh','deploy/scripts/storage-preflight.mjs','scripts/deployment-storage.mjs','scripts/deployment-capacity.mjs'].map(name=>[name,hash('b')]))};
 const plan={format:'sabalan-prebuilt-protected-release-plan/v1',applicationCommit:'a'.repeat(40),applicationTree:'b'.repeat(40),applicationSourceHash:hash('c'),inquirySourceCommit:'d'.repeat(40),images:{},operations};
 const actual={head:plan.applicationCommit,tree:plan.applicationTree,status:'',inquiryGitlink:plan.inquirySourceCommit,inquiryHead:plan.inquirySourceCommit,inquiryStatus:'',operations:structuredClone(operations),images:{},buildReceipts:{},archiveReceipts:{},linuxCheckoutByteHash:hash('f')};
 for(const [index,role]of ['backend','frontend','inquiry'].entries()){
  const sourceCommit=role==='backend'?plan.applicationCommit:role==='frontend'?'e'.repeat(40):plan.inquirySourceCommit,graph={index:image(String(index+1)),platform:image('4'),config:image(String(index+5)),rootfsDiffIds:[image('8')],archiveSha256:hash('9'),archiveBytes:10240};
  const selected={image:graph.config,sourceCommit,archiveGraph:graph,buildReceipt:{file:'/root/private/'+role+'-build.json',sha256:hash('a')},archiveReceipt:{file:'/root/private/'+role+'-graph.json',sha256:hash('b')}};plan.images[role]=selected;
  actual.images[role]={Id:graph.config,Os:'linux',Architecture:'amd64',RootFS:{Layers:graph.rootfsDiffIds},Config:{Labels:{'io.sabalan.performance.source-commit':sourceCommit,'io.sabalan.performance.source-hash':plan.applicationSourceHash}}};actual.archiveReceipts[role]=structuredClone(graph);
  if(role==='backend')actual.buildReceipts[role]={format:'sabalan-current-backend-image/v1',pass:true,sourceUnchanged:true,sourceCommit,image:{id:graph.index,labels:actual.images[role].Config.Labels},performanceSourceHash:plan.applicationSourceHash};
  if(role==='frontend'){selected.browser={id:'erp_online_committed_actual123',nativeBuildId:'erp_online_committed_actual123',manifestSha256:hash('c')};actual.buildReceipts[role]={format:'sabalan-current-frontend-image-build/v2',pass:true,phase:'COMPLETE',sourceCommit,outputImage:{id:graph.index},buildId:selected.browser.id,manifestSha256:selected.browser.manifestSha256};}
  if(role==='inquiry'){selected.browser={id:'inquiry_online_actual12345',nativeBuildId:'build-actual-native-next',manifestSha256:hash('d')};actual.buildReceipts[role]={format:'sabalan-inquiry-native-image-diagnostic/v1',image:graph.index,inquirySourceCommit:sourceCommit,browserDeploymentId:selected.browser.id};}
 }return{plan,actual};
}
test('content selection keeps CONFIG/index, component commits and Git/build-byte namespaces separate without admission',()=>{
 const {plan,actual}=fixture(),result=validatePrebuiltReleasePlan(plan,actual);assert.equal(result.releaseAdmission,false);assert.equal(result.images.backend,plan.images.backend.archiveGraph.config);assert.notEqual(result.images.backend,plan.images.backend.archiveGraph.index);assert.notEqual(actual.linuxCheckoutByteHash,plan.applicationSourceHash);
 assert.notEqual(plan.images.frontend.sourceCommit,plan.applicationCommit);assert.notEqual(plan.images.inquiry.browser.id,plan.images.inquiry.browser.nativeBuildId);
 const exports=prebuiltReleaseExports(result);assert.match(exports,/DEPLOYMENT_BROWSER_BUILD_ID='erp_online_committed_actual123'/);assert.match(exports,/DEPLOYMENT_PREBUILT_FRONTEND_EXECUTION_IMAGE='sha256:6{64}'/);assert.doesNotMatch(exports,/force|sign|admission/i);
});
test('containerd selects the single observed INDEX execution identity and preserves canonical CONFIG content',()=>{
 const {plan,actual}=fixture();plan.imageStore=actual.imageStore='containerd';
 for(const role of ['backend','frontend','inquiry']){const graph=plan.images[role].archiveGraph;plan.images[role].image=actual.images[role].Id=graph.index;actual.images[role].Descriptor={mediaType:'application/vnd.oci.image.index.v1+json',digest:graph.index,size:856};}
 const selected=validatePrebuiltReleasePlan(plan,actual);assert.equal(selected.images.backend,plan.images.backend.archiveGraph.index);assert.notEqual(selected.images.backend,plan.images.backend.archiveGraph.config);
 const wrongConfig=structuredClone(actual);wrongConfig.images.backend.Id=plan.images.backend.archiveGraph.config;assert.throws(()=>validatePrebuiltReleasePlan(plan,wrongConfig));
 actual.images.backend.Descriptor.digest=image('f');assert.throws(()=>validatePrebuiltReleasePlan(plan,actual));
});
test('changed source, dirty gitlink, images, graph, build bytes, operations and browser identity refuse',()=>{
 for(const mutate of [
  ({actual})=>{actual.head='f'.repeat(40);},({actual})=>{actual.tree='f'.repeat(40);},({actual})=>{actual.status='?? file';},({actual})=>{actual.inquiryStatus=' M changed';},({actual})=>{actual.inquiryHead='f'.repeat(40);},
  ({plan})=>{plan.force=true;},({plan})=>{plan.images.backend.image=plan.images.backend.archiveGraph.index;},({actual})=>{actual.images.frontend.Id=image('f');},({actual})=>{actual.images.inquiry.RootFS.Layers=[image('f')];},
  ({actual})=>{actual.buildReceipts.backend.performanceSourceHash=hash('f');},({actual})=>{actual.images.backend.Config.Labels['io.sabalan.performance.source-hash']=hash('f');},({actual})=>{actual.archiveReceipts.frontend.platform=image('f');},
  ({actual})=>{actual.operations.files['deploy/scripts/deploy.sh']=hash('f');},({plan})=>{plan.images.frontend.browser.id='erp_rebuilt_other123';},({plan})=>{plan.images.inquiry.browser.id='inquiry_rebuilt_other123';},
  ({plan,actual})=>{delete plan.operations.files['deploy/scripts/storage-preflight.sh'];delete actual.operations.files['deploy/scripts/storage-preflight.sh'];},
 ]){const input=fixture();mutate(input);assert.throws(()=>validatePrebuiltReleasePlan(input.plan,input.actual));}
});

const script=fs.readFileSync(new URL('../../deploy/scripts/deploy.sh',import.meta.url),'utf8').replaceAll('\r\n','\n'),bash=process.env.SABALAN_TEST_SHELL??(process.platform==='win32'?'C:/Program Files/Git/bin/bash.exe':'/bin/sh');
test('prebuilt real shell lane retains cleanup/capacity and never fetches, builds, retags or derives a browser ID',()=>{
 const start=script.indexOf('  # All three immutable images are already imported and verified.');
 const end=script.indexOf('\nfi\nelif [ "${CAPTURE_ONLY}" -eq 1 ]; then',start);
 assert.ok(start>0&&end>start);
 const block=script.slice(start,end);
 for(const [capacity,verifyExit,status,events]of [[2097152,0,0,['STAGE','CLEANUP','MEASURE','VERIFY','CONFIG','READY']],[10,0,1,['STAGE','CLEANUP','MEASURE']],[2097152,7,1,['STAGE','CLEANUP','MEASURE','VERIFY']]]){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'prebuilt-release-'));try{
   const result=spawnSync(bash,['-c',`set -eu
DEPLOYMENT_MODE=release; CAPTURE_ONLY=0; PREBUILT_RELEASE=1; OPERATIONS_ROOT=/operations; ENV_FILE=/private/env; REPO_ROOT=/repository; COMPOSE_FILE=docker-compose.prod.yml
DEPLOYMENT_PREVIOUS_BACKEND_IMAGE=oldbackend; DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE=oldfrontend; DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE=oldinquiry
DEPLOYMENT_PREVIOUS_NGINX_IMAGE=oldnginx; DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE=oldpostgres; DEPLOYMENT_PREVIOUS_CLAMAV_IMAGE=oldclamav
DEPLOYMENT_BROWSER_BUILD_ID=erp_original_actual123
: > events
dispatch_volume_transition(){ [ "$1" = stage ] || exit 97; echo STAGE >> events; }
sh(){ [ "$5" = 0 ] && [ "$6" = 0 ] || exit 96; echo CLEANUP >> events; echo MEASURE >> events; [ ${capacity} -ge 1024 ]; }
df(){ echo MEASURE >> events; printf 'Filesystem Blocks Used Available Capacity Mounted\\nmock 0 0 ${capacity} 0 /\\n'; }
docker(){ case "$*" in 'image inspect --format {{.Size}} '*) echo 1;; 'info --format {{.DockerRootDir}}') echo /mock;; *) exit 99;; esac; }
compose(){ [ "$*" = 'config --quiet' ] || exit 98; echo CONFIG >> events; }
verify_prebuilt_release(){ echo VERIFY >> events; [ ${verifyExit} -eq 0 ] || return ${verifyExit}; printf "export DEPLOYMENT_TARGET_COMMIT='actual'\\n"; }
${block}
[ "$DEPLOYMENT_BROWSER_BUILD_ID" = erp_original_actual123 ]
echo READY >> events
`],{cwd:directory,encoding:'utf8'});assert.ifError(result.error);assert.equal(result.status,status,result.stderr);assert.deepEqual(fs.readFileSync(path.join(directory,'events'),'utf8').trim().split('\n'),events);
  }finally{fs.rmSync(directory,{recursive:true,force:true});}
 }
});
test('real mutation boundary revalidates before MUTATION_STARTED and protected targets reach owned cleanup',()=>{
 const index=script.indexOf('\nphase MUTATION_STARTED\n'),start=script.lastIndexOf('if [ "${PREBUILT_RELEASE}" -eq 1 ]; then',index),block=script.slice(start,index)+'\nphase MUTATION_STARTED\n';assert.ok(start>script.indexOf('phase REMOTE_CHECKPOINT_VERIFIED'));
 const result=spawnSync(bash,['-c',`set -eu; PREBUILT_RELEASE=1; verify_prebuilt_release(){ return 17; }; phase(){ echo MUTATION; }; ${block}`],{encoding:'utf8'});assert.equal(result.status,1);assert.doesNotMatch(result.stdout,/MUTATION/);
 const storage=fs.readFileSync(new URL('../../deploy/scripts/storage-preflight.sh',import.meta.url),'utf8').replaceAll('\r\n','\n');
 const selection=storage.slice(storage.indexOf('case "$#"'),storage.indexOf('[ "$compose_file"'));
 const from=storage.indexOf('# Protect the exact installed targets'),to=storage.indexOf('# Both hosts must finish',from);assert.ok(from>0&&to>from);
 const selected=['a','b','c'].map(image),env={...process.env,DEPLOYMENT_PREBUILT_BACKEND_EXECUTION_IMAGE:selected[0],DEPLOYMENT_PREBUILT_FRONTEND_EXECUTION_IMAGE:selected[1],DEPLOYMENT_PREBUILT_INQUIRY_EXECUTION_IMAGE:selected[2]};
 const body=`set -eu\n${selection}\n${storage.slice(from,to)}\nprintf '%s\\n' "$@"`;
 const storageArgs=['env','repo','operations','0','0','compose'];
 const protectedResult=spawnSync(bash,['-c',body,'storage',...storageArgs],{encoding:'utf8',env});assert.equal(protectedResult.status,0,protectedResult.stderr);assert.deepEqual(protectedResult.stdout.trim().split('\n'),selected.flatMap(value=>['--protected-image',value]));
 const built=spawnSync(bash,['-c',body,'storage',...storageArgs,...selected],{encoding:'utf8'});assert.equal(built.status,0,built.stderr);assert.deepEqual(built.stdout.trim().split('\n'),selected.flatMap(value=>['--protected-image',value]));
 const invalid=spawnSync(bash,['-c',body,'storage',...storageArgs],{encoding:'utf8',env:{...env,DEPLOYMENT_PREBUILT_INQUIRY_EXECUTION_IMAGE:'mutable:tag'}});assert.equal(invalid.status,1);assert.equal(invalid.stdout,'');
});

test('production prebuilt entry refuses missing scanner selection instead of applying incidental Compose drift',()=>{
 const {plan}=fixture();assert.throws(()=>requirePrebuiltScannerSelection(plan),/PREBUILT_SCANNER_PRESERVATION_SELECTION_REQUIRED/);
});

test('the v2 plan binds a scanner-free backend without changing release admission',()=>{
 const {plan,actual}=fixture();
 plan.format='sabalan-prebuilt-protected-release-plan/v2';
 assert.throws(()=>validatePrebuiltReleasePlan(plan,actual),/PREBUILT_UPLOAD_POLICY_CHANGED/);
 actual.images.backend.Config.Labels['io.sabalan.release.upload-policy']='no-malware-scan';
 const selected=validatePrebuiltReleasePlan(plan,actual);
 assert.equal(selected.releaseAdmission,false);
 assert.doesNotMatch(prebuiltReleaseExports(selected),/PRESERVED_CLAMAV/);
 plan.preservedClamav={};
 assert.throws(()=>validatePrebuiltReleasePlan(plan,actual),/PREBUILT_RETIRED_SCANNER_MUST_BE_ABSENT/);
});
