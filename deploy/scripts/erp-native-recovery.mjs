// Read-only witness for the two qualified carriers and the original backend.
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
import {erpFrontendService} from './erp-frontend-slots.mjs';
import {readPinnedContent} from './prebuilt-release-plan.mjs';

const repository='/opt/sabalanerp';
const root=repository+'/.deploy-state/erp-blue-green';
const here=path.dirname(fileURLToPath(import.meta.url));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const docker=(...args)=>execFileSync('/usr/bin/docker',['--host=unix:///var/run/docker.sock',...args],{
  env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},encoding:'utf8',timeout:10000,stdio:['ignore','pipe','pipe']});
const read=file=>readPinnedContent(root+'/'+file,undefined,{privatePlan:true,maximum:16384});
assert.equal(process.getuid(),0);
const {bootstrap,promote,operation,ids}=JSON.parse(process.argv[2]);
assert.match(bootstrap,/^[a-f0-9]{64}$/);
assert.match(promote,/^[a-f0-9]{64}$/);
const base='/var/lib/sabalan-blue-green/qualification-'+bootstrap+'/';
const d=verifyErpNativeQualification({file:base+'bootstrap.json',sha256:bootstrap,repository,operation:'bootstrap'});
const other=verifyErpNativeQualification({file:base+d.candidateCommit+'.json',sha256:promote,repository,operation:'promote'});
assert.deepEqual({...d,operation:'promote'},other);
for(const name of ['protected-detach.json','ingress-transition.json'])
  assert.equal(fs.lstatSync(root+'/'+name,{throwIfNoEntry:false}),undefined);
const adoption=JSON.parse(read('adopted.json'));
assert.equal(adoption.format,'sabalan-erp-edge-adoption/v1');
assert.equal(adoption.deploymentId,operation);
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
assert.equal(edge.Image,d.edgeImage);
assert.equal(backend.Image,d.backendImage);
assert.equal(services.frontend.Image,d.blueImage);
assert.equal(backend.Config.Labels['io.sabalan.performance.source-commit'],d.backendCommit);
assert.deepEqual(edge.Config.Entrypoint,['node','/opt/sabalan-edge/erp-blue-green-edge-service.mjs']);
assert.equal(edge.HostConfig.Memory,512*1024**2);
assert.ok(edge.HostConfig.ReadonlyRootfs && edge.HostConfig.Init);
assert.deepEqual(edge.HostConfig.CapDrop,['ALL']);
for(const [target,source,rw] of [['/opt/sabalan-edge',here,false],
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
const [app]=JSON.parse(docker('network','inspect','sabalanerp_app_network'));
assert.deepEqual(Object.keys(app.Containers).sort(),[...ids].sort());
const green=services['frontend-green'];
if(green){
  assert.equal(d.slotService,'frontend-green');
  const owner=JSON.parse(read('preview-carriers/frontend-green.json'));
  assert.equal(owner.format,'sabalan-erp-private-carrier-owner/v1');
  assert.match(owner.nonce,/^[a-f0-9]{64}$/);
  const bytes=readPinnedContent(root+'/preview-carriers/'+owner.nonce+'.artifact',d.artifactManifestSha256,
    {privatePlan:true,maximum:65536});
  const artifact=manifestFrom(bytes,d.artifactManifestSha256);
  const spec=previewCarrierSpec(artifact,d.artifactManifestSha256,d.greenImage,d.slotService,app.Id,adoption.publicationSha256);
  assert.deepEqual(owner.spec,spec);
  assert.equal(spec.commit,d.candidateCommit);
  const birth=validatePreviewCarrier(green,owner,args=>docker(...args),file=>fs.readFileSync(file,'utf8'));
  assert.deepEqual(birth,JSON.parse(read('preview-carriers/'+owner.nonce+'.birth.json')));
}
assert.ok(builds.some(build=>build.id===head.registry.current.erp));
if(head.generation===1)assert.equal(head.publicationSha256,adoption.publicationSha256);
const colors=builds.map(build=>erpFrontendService(build.slotId,build.id));
assert.deepEqual(colors.sort(),services['frontend-green'] && head.generation>1 ? ['frontend','frontend-green'] : ['frontend']);
assert.equal(head.registry.apiBindings.length,builds.length);
for(const build of builds){
  const role=erpFrontendService(build.slotId,build.id);
  const row=services[role];
  assert.equal(row.Image,role==='frontend'?d.blueImage:d.greenImage);
  assert.equal(build.image,row.Image);
  assert.equal(build.id,row.Config.Labels['io.sabalan.browser.build-id']);
  assert.deepEqual(head.registry.apiBindings.find(b=>b.buildId===build.id),{
    slotId:'backend_single',image:d.backendImage,manifestSha256:sha(d.backendImage+':'+d.backendCommit),
    buildId:build.id,browserManifestSha256:build.manifestSha256});
}
assert.equal((await store.readPublication()).publicationSha256,head.publicationSha256);
console.log(JSON.stringify({bootstrap,promote,adoption:sha(read('adopted.json')),head:head.publicationSha256}));
