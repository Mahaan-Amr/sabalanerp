import test from 'node:test';
import assert from 'node:assert/strict';
import {erpFrontendSlotId, verifyErpFrontendFleet} from '../../deploy/scripts/erp-frontend-slots.mjs';

function fleet() {
  const builds = ['frontend','frontend-green','frontend-staging'].map((role,i) => {
    const id = 'erp_build_'+i;
    return {id,image:'image'+i,slotId:i ? erpFrontendSlotId(role,id) : 'frontend_blue',
      retiredAt:i===2 ? null : '2026-12-01',supportUntil:i===2 ? null : '2026-12-02'};
  });
  const head = {registry:{builds,current:{erp:builds[2].id},legacy:{erp:builds[0].id}},
    rollbackBuildId:builds[1].id,publicationSha256:'head'};
  const services = Object.fromEntries(['frontend','frontend-green','frontend-staging'].map((role,i) => [role,{
    Image:builds[i].image,Config:{Labels:{'io.sabalan.browser.build-id':builds[i].id,
      'io.sabalan.performance.source-commit':'commit'+i}},
  }]));
  const decisions = builds.slice(1).map((build,i)=>({slotId:build.slotId,greenImage:build.image,
    blueImage:builds[i].image,servingCommit:'commit'+i,candidateCommit:'commit'+(i+1)}));
  const history = {promotedFrontends:new Map(builds.slice(1).map((build,i)=>[build.id,{
    build,predecessor:'head'+i,previousImage:builds[i].image}])),retiredFrontends:new Map()};
  return {head,services,decisions,history};
}

test('recovery requires all three physical carriers and their own qualification and promotion predecessor',()=>{
  const input = fleet();
  const result = verifyErpFrontendFleet(input);
  assert.deepEqual(result.map(row=>[row.role,row.predecessor]),[['frontend-green','head0'],['frontend-staging','head1']]);
  input.decisions.pop();
  assert.throws(()=>verifyErpFrontendFleet(input),/QUALIFICATION/);
  const missing = fleet();
  delete missing.services['frontend-green'];
  assert.throws(()=>verifyErpFrontendFleet(missing),/MISSING/);
});

test('an expired Blue may disappear then be reused only for a qualified preview against the exact head',()=>{
  const input = fleet();
  input.head.registry.builds.shift();
  const row = input.services.frontend;
  delete input.services.frontend;
  assert.equal(verifyErpFrontendFleet(input).length,2);
  input.services.frontend = row;
  assert.throws(()=>verifyErpFrontendFleet(input));
  const id = 'erp_recycled';
  row.Image = 'image3';
  row.Config.Labels['io.sabalan.browser.build-id'] = id;
  row.Config.Labels['io.sabalan.performance.source-commit'] = 'commit3';
  input.decisions.push({slotId:erpFrontendSlotId('frontend',id),greenImage:'image3',
    candidateCommit:'commit3',blueImage:'image2',servingCommit:'commit2'});
  assert.equal(verifyErpFrontendFleet(input)[0].predecessor,'head');
  input.history.retiredFrontends.set(id,{});
  assert.throws(()=>verifyErpFrontendFleet(input),/REUSE/);
});

test('fresh and supported pinned logins must return their own build and exact asset bytes', async ()=>{
  const {verifyErpBrowserReadback} = await import('../../deploy/scripts/erp-frontend-slots.mjs');
  const {head} = fleet();
  for(const build of head.registry.builds) build.assets=[{path:'/_next/static/a.js',bytes:3,
    sha256:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'}];
  const seen = [];
  const get = (path,id)=>{
    seen.push([path,id]);
    return path==='/login' ? '/_next/static/a.js?dpl='+(id??'erp_build_2') : Buffer.from('abc');
  };
  const time = Date.parse('2026-12-01T04:00Z');
  verifyErpBrowserReadback(head,get,time);
  assert.deepEqual(seen.filter(([path])=>path==='/login').map(([,id])=>id),[undefined,'erp_build_0','erp_build_1','erp_build_2']);
  assert.throws(()=>verifyErpBrowserReadback(head,path=>get(path),time),/BROWSER/);
  assert.throws(()=>verifyErpBrowserReadback(head,(path,id)=>path==='/login'?get(path,id):Buffer.from('abd'),time),/ASSET/);
});

test('promotion retry observes the durable head, rejecting a returned or retired candidate',async()=>{
  const {erpPromotionAction} = await import('../../deploy/scripts/erp-frontend-slots.mjs');
  const {head,history,decisions} = fleet();
  const candidate = head.registry.builds[2];
  assert.equal(erpPromotionAction(head,history,decisions[1],candidate.id),'observe');
  head.registry.current.erp = 'erp_build_1';
  assert.throws(()=>erpPromotionAction(head,history,decisions[1],candidate.id),/ALREADY/);
  head.registry.builds.pop();
  assert.throws(()=>erpPromotionAction(head,history,decisions[1],candidate.id),/ALREADY/);
  history.promotedFrontends.delete(candidate.id);
  assert.equal(erpPromotionAction(head,history,decisions[1],candidate.id),'promote');
});

test('return to a previously rolled back carrier requires a confirmed rollback of that exact image pair',async()=>{
  const {verifyErpRestore} = await import('../../deploy/scripts/erp-frontend-slots.mjs');
  const {head,decisions} = fleet();
  head.registry.current.erp='erp_build_1';
  head.rollbackBuildId='erp_build_2';
  const restored = verifyErpRestore(head,decisions[1]);
  assert.equal(restored.id,'erp_build_2');
  head.rollbackBuildId='erp_build_0';
  assert.throws(()=>verifyErpRestore(head,decisions[1]),/RESTORE/);
});

test('an expired paired API requires its own original identity and quiet guardian before removal',async()=>{
  const {verifyRetiredApi} = await import('../../deploy/scripts/erp-frontend-slots.mjs');
  const binding={buildId:'erp_retired',image:'api-image'};
  const row={Id:'original',Image:'api-image',State:{Status:'exited',Running:false,ExitCode:0}};
  const claim={format:'sabalan-runtime-native/v1',role:'erp-api',buildId:'erp_retired',phase:'QUIESCENT',
    nativeReaped:true,databaseQuiet:true,nativeStatus:0};
  verifyRetiredApi(binding,'original',row,claim);
  assert.throws(()=>verifyRetiredApi(binding,'changed',row,claim),/RETIREMENT/);
  assert.throws(()=>verifyRetiredApi(binding,'original',row,{...claim,databaseQuiet:false}),/RETIREMENT/);
});

test('return probes skip only the known failed producer and require the healthy destination', async()=>{
  const {erpReturnProbes} = await import('../../deploy/scripts/erp-frontend-slots.mjs');
  const registry={current:{erp:'blue'},builds:[{id:'blue'},{id:'failed'},{id:'older'}]};
  const head={registry,rollbackBuildId:'failed'};
  assert.deepEqual(erpReturnProbes(head,'failed').registry.builds,[{id:'blue'},{id:'older'}]);
  assert.deepEqual(erpReturnProbes(head).registry.builds,registry.builds);
  for(const id of ['older','blue']) assert.throws(()=>erpReturnProbes(head,id));
});

test('rollback readback rejects ambiguous or truncated deployment markers', async () => {
  const {verifyErpBrowserReadback} = await import('../../deploy/scripts/erp-frontend-slots.mjs');
  const head = {registry:{current:{erp:'erp_blue_v1'},builds:[]}};
  for (const page of ['?dpl=erp_blue_v1.extra','?dpl=erp_blue_v1&amp;dpl=erp_green_v1',
    '?dpl=erp_blue_v1&dpl=', '?dpl=erp_blue_v1%20']) {
    assert.throws(() => verifyErpBrowserReadback(head, () => page), /PUBLIC_BROWSER_NOT_OBSERVED/);
  }
  verifyErpBrowserReadback(head, () => '<script src="/_next/static/main.js?v=1&amp;dpl=erp_blue_v1"></script>');
});
