// Read-only witness for the qualified ERP browser fleet and the original backend.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {previewCarrierSpec,validatePreviewCarrier} from './erp-preview-carriers.mjs';
import {manifestFrom} from './qualified-erp-artifacts.mjs';
import {BrowserRoutingStore} from './browser-routing-store.mjs';
import {verifyErpNativeQualification} from './erp-edge-native-qualification.mjs';
import {verifyErpFrontendFleet} from './erp-frontend-slots.mjs';
import {assertServingContext} from './erp-api-carrier.mjs';
import {readPinnedContent} from './prebuilt-release-plan.mjs';

const repository='/opt/sabalanerp';
const root=repository+'/.deploy-state/erp-blue-green';
const here=path.dirname(fileURLToPath(import.meta.url));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const docker=(...args)=>execFileSync('/usr/bin/docker',['--host=unix:///var/run/docker.sock',...args],{
  env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},encoding:'utf8',timeout:10000,stdio:['ignore','pipe','pipe']});
const read=file=>readPinnedContent(root+'/'+file,undefined,{privatePlan:true,maximum:16384});
assert.equal(process.getuid(),0);
const {bootstrap,promote,operation,ids,edge:mounted,qualifications={},deferred=[],returning,workerSha256,interrupted,rebinding}=JSON.parse(process.argv[2]);
assert.match(bootstrap,/^[a-f0-9]{64}$/);
assert.match(promote,/^[a-f0-9]{64}$/);
const base='/var/lib/sabalan-blue-green/qualification-'+bootstrap+'/';
const d=verifyErpNativeQualification({file:base+'bootstrap.json',sha256:bootstrap,repository,operation:'bootstrap'});
const other=verifyErpNativeQualification({file:base+d.candidateCommit+'.json',sha256:promote,repository,operation:'promote'});
assert.deepEqual({...d,operation:'promote'},other);
if(mounted!==undefined) assert.match(mounted,/^[a-f0-9]{40}$/);
const edgeScripts=mounted ? '/var/lib/sabalan-blue-green/'+mounted+'/deploy/scripts' : here;
const decisions=[other];
for(const [commit,sha256] of Object.entries(qualifications)){
  assert.match(commit,/^[a-f0-9]{40}$/);
  const file=root+'/qualifications/'+commit+'.json';
  const next=verifyErpNativeQualification({file,sha256,repository,operation:'promote'});
  assert.equal(next.candidateCommit,commit);
  for(const key of ['backendCommit','backendImage','postgresImage','edgeImage']) assert.equal(next[key],d[key]);
  if (commit===other.candidateCommit) {
    // The bootstrap witness covers the browser only. The rotating policy
    // can separately qualify the very same artifact with its private API.
    // Keep a single owner and require both proofs to agree on the producer.
    assert.ok(next.api && !other.api,'ERP_EDGE_PAIRED_QUALIFICATION_REQUIRED');
    for (const key of ['artifactManifestSha256','candidateTree','candidateSourceHash','greenImage',
      'blueImage','servingCommit','slotId','slotService']) {
      assert.equal(next[key],other[key],'ERP_EDGE_BOOTSTRAP_PRODUCER_CHANGED');
    }
    decisions[0]=next;
  } else decisions.push(next);
}
for(const name of ['protected-detach.json','ingress-transition.json'])
  assert.equal(fs.lstatSync(root+'/'+name,{throwIfNoEntry:false}),undefined);
const adoption=JSON.parse(read('adopted.json'));
assert.equal(adoption.format,'sabalan-erp-edge-adoption/v1');
if (adoption.deploymentId!==operation) {
  const {nativeEdgeRelease}=await import('./erp-edge-refresh.mjs');
  const binding=nativeEdgeRelease(adoption,operation,mounted);
  const policy=JSON.parse(readPinnedContent('/etc/sabalan-runtime/erp-edge.json',undefined,
    {privatePlan:true,maximum:16384}));
  assert.equal(policy.mounted,mounted);
  assert.equal(policy.mountedSha256,binding.treeSha256);
}
assert.equal(adoption.qualificationSha,bootstrap);
assert.equal(adoption.commit,d.servingCommit);
for(const key of ['edgeImage','blueImage','backendImage','ingressSubnet']) assert.equal(adoption[key],d[key]);
const directory=root+'/publications';
const store=new BrowserRoutingStore({directory});
const head=await store.readPublication();
assert.equal(sha(fs.readFileSync(directory+'/published-00000001.json')),adoption.publicationSha256);
const fleet=JSON.parse(docker('inspect','--type=container',...ids));
const services=Object.fromEntries(fleet.map(row=>[row.Config.Labels['com.docker.compose.service'],row]));
assert.equal(Object.keys(services).length,ids.length);
const edge=services['erp-release-edge'],nginx=services.nginx,backend=services.backend;
assertServingContext(backend);
assert.equal(edge.Image,d.edgeImage);
assert.equal(backend.Image,d.backendImage);
assert.equal(backend.Config.Labels['io.sabalan.performance.source-commit'],d.backendCommit);
assert.deepEqual(edge.Config.Entrypoint,['node','/opt/sabalan-edge/erp-blue-green-edge-service.mjs']);
assert.equal(edge.HostConfig.Memory,512*1024**2);
assert.ok(edge.HostConfig.ReadonlyRootfs && edge.HostConfig.Init);
assert.deepEqual(edge.HostConfig.CapDrop,['ALL']);
for(const [target,source,rw] of [['/opt/sabalan-edge',edgeScripts,false],
  ['/run/sabalan-erp-publications',directory,false],['/run/sabalan-erp-edge',root+'/configuration',false],
  ['/app/erp-edge-journals',root+'/journals',true]]) {
  const found=edge.Mounts.filter(m=>m.Destination===target);
  assert.equal(found.length,1);
  assert.ok(found[0].Type==='bind' && found[0].Source===source && found[0].RW===rw);
}
assert.equal(edge.Mounts.length,4);
const ingress='sabalanerp_erp_edge_ingress';
const [network]=JSON.parse(docker('network','inspect',ingress));
assert.equal(network.Internal,true);
assert.deepEqual(Object.keys(network.Containers).sort(),[edge.Id,nginx.Id].sort());
assert.equal(network.IPAM.Config[0].Subnet,d.ingressSubnet);
assert.equal(edge.NetworkSettings.Networks[ingress].IPAddress,d.edgeAddress);
assert.equal(nginx.NetworkSettings.Networks[ingress].IPAddress,d.nginxAddress);
assert.deepEqual(JSON.parse(read('configuration/ingress.json')),
 {domain:'sabalanerp.com',ingressAddress:d.nginxAddress,listenAddress:d.edgeAddress});
const template=read('configuration/erp-edge.conf.template');
assert.equal(sha(template),'ae1b27174a252ddf61472bb96154807db67035bfdd42c873e7765bb2df0d580a');
const rendered=template.toString().replaceAll('${DOMAIN}','sabalanerp.com').replaceAll('${INQUIRY_DOMAIN}','inquiry.sabalanerp.com');
assert.equal(docker('exec',nginx.Id,'cat','/etc/nginx/conf.d/default.conf'),rendered);
assert.ok(docker('exec',nginx.Id,'nginx','-T').includes(rendered));
const builds=head.registry.builds;
let returnSource;
if (returning) {
  assert.equal(head.publicationSha256,returning.head);
  assert.equal(head.registry.current.erp,returning.build);
  returnSource=returning.build;
} else if (deferred.length) {
  const prior='published-'+String(head.generation-1).padStart(8,'0')+'.json';
  const expectedRollbackFrom=sha(fs.readFileSync(directory+'/'+prior));
  assert.equal((await store.readPublication({expectedRollbackFrom})).publicationSha256,head.publicationSha256);
  returnSource=head.rollbackBuildId;
}
const permitted=new Set();
const apis=new Map();
const [app]=JSON.parse(docker('network','inspect','sabalanerp_app_network'));
assert.deepEqual(Object.keys(app.Containers).sort(),[...ids].sort());
const history=await store.readErpFrontendHistory();
for(const {role,decision,predecessor} of verifyErpFrontendFleet({head,history,services,decisions})){
  const owner=JSON.parse(read('preview-carriers/'+role+'.json'));
  assert.equal(owner.format,'sabalan-erp-private-carrier-owner/v1');
  assert.match(owner.nonce,/^[a-f0-9]{64}$/);
  const pin=decision.artifactManifestSha256;
  const bytes=readPinnedContent(root+'/preview-carriers/'+owner.nonce+'.artifact',pin,
    {privatePlan:true,maximum:65536});
  const artifact=manifestFrom(bytes,pin);
  const spec=previewCarrierSpec(artifact,pin,decision.greenImage,role,app.Id,predecessor);
  assert.deepEqual(owner.spec,spec);
  assert.equal(spec.commit,decision.candidateCommit);
  assert.equal(spec.slotId,decision.slotId);
  if(decision.api){
    const {erpApiCarrierPlan,verifyErpApiCarrier}=await import('./erp-api-carrier.mjs');
    const edgeAddress=edge.NetworkSettings.Networks.sabalanerp_app_network.IPAddress;
    const plan=erpApiCarrierPlan({buildId:spec.buildId,image:decision.api.image,
      commit:spec.commit,workerSha256,edgeAddress});
    const binding={...plan.binding,buildId:spec.buildId};
    const row=services[plan.service];
    // A disconnected preview can leave only the unpublished browser.
    // Once published, the exact paired API must always be present.
    if (row) {
      if(spec.buildId===returnSource) {
        permitted.add(plan.service);
        permitted.add(role);
      }
      const observed=verifyErpApiCarrier({row,binding,workerSha256,edgeAddress,interrupted,rebinding,returnSource});
      assert.equal(observed.commit,spec.commit);
      assert.equal(row.Config.Labels['io.sabalan.performance.source-hash'],spec.sourceHash);
      apis.set(spec.buildId,plan);
    } else assert.ok(!builds.some(build=>build.id===spec.buildId),'ERP_API_CARRIER_MISSING');
  }
  const birth=validatePreviewCarrier(services[role],owner,args=>docker(...args),file=>fs.readFileSync(file,'utf8'));
  assert.deepEqual(birth,JSON.parse(read('preview-carriers/'+owner.nonce+'.birth.json')));
}
assert.ok(deferred.every(role=>permitted.has(role)) && (!returning || permitted.size===2));
assert.ok(builds.some(build=>build.id===head.registry.current.erp));
if(head.generation===1)assert.equal(head.publicationSha256,adoption.publicationSha256);
assert.deepEqual(Object.keys(services).filter(name=>name.startsWith('backend-api-')).sort(),
  Array.from(apis.values(),plan=>plan.service).sort());
assert.equal(head.registry.apiBindings.length,builds.length);
for(const build of builds){
  assert.deepEqual(head.registry.apiBindings.find(b=>b.buildId===build.id),{
    ...(apis.get(build.id)?.binding ?? {slotId:'backend_single',image:d.backendImage,manifestSha256:sha(d.backendImage+':'+d.backendCommit)}),
    buildId:build.id,browserManifestSha256:build.manifestSha256});
}
assert.equal((await store.readPublication()).publicationSha256,head.publicationSha256);
console.log(JSON.stringify({bootstrap,promote,adoption:sha(read('adopted.json')),head:head.publicationSha256}));
