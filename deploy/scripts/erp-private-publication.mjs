import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,statSync} from 'node:fs';
import path from 'node:path';
import {BrowserRoutingStore} from './browser-routing-store.mjs';
import {erpApiService} from './browser-release-routing.mjs';
import {erpFrontendService} from './erp-frontend-slots.mjs';
import {erpWorkerSha256,verifyErpApiCarrier} from './erp-api-carrier.mjs';
import {assertProtectedLock} from './erp-protected-routing-owner.mjs';
import {verifyProtectedErpTarget} from './protected-erp-target.mjs';

const source='io.sabalan.performance.source-commit';
const network='sabalanerp_app_network';

// Only the protected, isolated repository's mounted journal is authoritative.
// The request pins a head. It cannot provide a registry, history or services.
export async function bindPrivatePublication(repository,publication,blue,retained,readEngine) {
  const {envFile,publicationSha256}=publication;
  assert.match(publicationSha256,/^[a-f0-9]{64}$/);
  assert.match(process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256,/^[a-f0-9]{64}$/);
  assert.ok(process.platform==='linux' && process.getuid()===0 && path.isAbsolute(envFile));
  assertProtectedLock(repository);
  const {qaPlanSha256}=verifyProtectedErpTarget(repository,envFile);
  assert.match(qaPlanSha256,/^[a-f0-9]{64}$/);
  const directory=path.join(repository,'.deploy-state/erp-blue-green/publications');
  const store=new BrowserRoutingStore({directory});
  const head=await store.readPublication();
  assert.equal(head.publicationSha256,publicationSha256,'ERP_PRIVATE_PUBLICATION_CHANGED');
  await store.readErpFrontendHistory();
  const {builds,current,apiBindings}=head.registry;
  const expected=builds.map(build=>build.id).filter(id=>id!==current.erp).sort();
  assert.deepEqual(retained.map(row=>row.buildId).sort(),expected,'ERP_PRIVATE_RETAINED_SET_CHANGED');
  const grants=new Map(retained.map(row=>[row.buildId,row.grant]));
  grants.set(current.erp,blue);
  const roles=new Set(['erp-release-edge','backend']);
  for (const build of builds) roles.add(erpFrontendService(build.slotId,build.id));
  assert.equal(roles.size,builds.length+2,'ERP_PRIVATE_FRONTEND_REUSED');
  for (const binding of apiBindings) roles.add(erpApiService(binding));
  const names=[...roles].map(role=>'sabalanerp-'+role+'-1');

  async function observe() {
    assertProtectedLock(repository);
    const rows=await readEngine('container','inspect',...names);
    assert.equal(rows.length,names.length);
    const services=new Map();
    const identities=rows.map((row,index)=>{
      const labels=row.Config.Labels;
      const role=labels['com.docker.compose.service'];
      assert.ok(row.Name==='/'+names[index] && names[index]==='sabalanerp-'+role+'-1' &&
        labels['com.docker.compose.project']==='sabalanerp' && labels['com.docker.compose.oneoff']==='False' &&
        row.State.Running && !row.State.Restarting && !row.State.Paused && row.State.Pid>1 &&
        /^[a-f0-9]{64}$/.test(row.Id) && readFileSync('/proc/'+row.State.Pid+'/cgroup','utf8').includes(row.Id),
        'ERP_PRIVATE_PUBLICATION_CARRIER_CHANGED');
      services.set(role,row);
      return [row.Id,row.Image,row.State.Pid,row.State.StartedAt];
    });
    const edge=services.get('erp-release-edge');
    const mounts=edge.Mounts.filter(m=>m.Destination==='/run/sabalan-erp-publications');
    assert.ok(mounts.length===1 && mounts[0].Source===directory && mounts[0].RW===false &&
      mounts[0].Type==='bind' && edge.HostConfig.ReadonlyRootfs && !edge.HostConfig.PublishAllPorts &&
      !Object.keys(edge.HostConfig.PortBindings??{}).length && !Object.values(edge.NetworkSettings.Ports).some(Boolean),
      'ERP_PRIVATE_PUBLICATION_MOUNT_REQUIRED');
    const mounted=statSync('/proc/'+edge.State.Pid+'/root/run/sabalan-erp-publications',{bigint:true});
    const local=statSync(directory,{bigint:true});
    assert.ok(mounted.dev===local.dev && mounted.ino===local.ino,'ERP_PRIVATE_PUBLICATION_MOUNT_CHANGED');
    const edgeAddress=edge.NetworkSettings.Networks[network].IPAddress;
    const worker=services.get('backend');
    const workerSha256=erpWorkerSha256(worker);
    // A standalone worker can outlive its browser. Do not silently omit
    // that producer from the private migration review.
    assert.ok([...grants.values()].some(({scope})=>scope.image===worker.Image &&
      scope.sourceCommit===worker.Config.Labels[source]),'ERP_PRIVATE_WORKER_NOT_REPRESENTED');
    for (const build of builds) {
      const browser=services.get(erpFrontendService(build.slotId,build.id));
      assert.equal(browser.Image,build.image);
      assert.equal(browser.Config.Labels['io.sabalan.browser.build-id'],build.id);
      const binding=apiBindings.find(item=>item.buildId===build.id);
      const row=services.get(erpApiService(binding));
      const {scope}=grants.get(build.id);
      const commit=row.Config.Labels[source];
      assert.match(commit,/^[a-f0-9]{40}$/);
      assert.equal(row.Image,binding.image);
      assert.equal(scope.image,binding.image,'ERP_PRIVATE_API_IMAGE_CHANGED');
      assert.equal(scope.sourceCommit,commit,'ERP_PRIVATE_API_SOURCE_CHANGED');
      if (binding.slotId==='backend_single') {
        assert.equal(binding.manifestSha256,createHash('sha256').update(row.Image+':'+commit).digest('hex'));
      } else {
        const api=verifyErpApiCarrier({row,binding,workerSha256,edgeAddress,qaPlanSha256});
        assert.equal(api.commit,browser.Config.Labels[source]);
      }
    }
    await store.readErpFrontendHistory();
    assert.equal((await store.readPublication()).publicationSha256,publicationSha256,'ERP_PRIVATE_PUBLICATION_CHANGED');
    assertProtectedLock(repository);
    return {identities,workerSha256,edgeAddress};
  }
  const initial=await observe();
  return async ()=>assert.deepEqual(await observe(),initial,'ERP_PRIVATE_PUBLICATION_CARRIER_CHANGED');
}
