import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

const serviceByColor = Object.freeze({blue:'frontend', green:'frontend-green', staging:'frontend-staging'});
export const erpFrontendServices = Object.freeze(Object.values(serviceByColor));

export function erpFrontendSlotId(service, buildId) {
  const color = Object.keys(serviceByColor).find(name=>serviceByColor[name]===service);
  if (!color || typeof buildId !== 'string' || !/^[a-z][a-z0-9_-]{7,95}$/.test(buildId)) throw Error('ERP_FRONTEND_SLOT_INVALID');
  return `frontend_${color}_${createHash('sha256').update(buildId).digest('hex')}`;
}

export function erpFrontendService(slotId, buildId) {
  const color = /^frontend_(blue|green|staging)(?:_[a-f0-9]{64})?$/.exec(slotId)?.[1];
  const service = serviceByColor[color];
  if (!service || (slotId !== 'frontend_blue' && slotId !== 'frontend_green' && slotId !== erpFrontendSlotId(service,buildId))) {
    throw Error('ERP_FRONTEND_SLOT_INVALID');
  }
  return service;
}

/** Preserve the current and prior rollback runtime through candidate startup. */
export function erpFrontendRotationPlan(publication, now = Date.now()) {
  if (!publication) return {service:'frontend-green', retire:null};
  const {registry,rollbackBuildId} = publication;
  const holders = new Map(registry.builds.map(build=>[erpFrontendService(build.slotId,build.id),build]));
  if (holders.size !== registry.builds.length) throw Error('ERP_FRONTEND_SLOT_REUSED');
  const priority = ['frontend-green','frontend-staging','frontend'];
  const free = priority.find(service=>!holders.has(service));
  if (free) return {service:free,retire:null};
  for (const service of priority) {
    const build = holders.get(service);
    if (build.id !== registry.current.erp && build.id !== rollbackBuildId && build.retiredAt!==null
      && build.supportUntil!==null && Date.parse(build.supportUntil)<=now) return {service,retire:build};
  }
  return null;
}

/** Resolve every non-bootstrap carrier to the qualification and owner record it must prove. */
export function verifyErpFrontendFleet({head,history,services,decisions}) {
  const {builds,current,legacy} = head.registry;
  const plan = erpFrontendRotationPlan(head);
  const roles = new Map(builds.map(build=>[erpFrontendService(build.slotId,build.id),build]));
  assert.ok(builds.some(build=>build.id===current.erp),'ERP_FRONTEND_CURRENT_MISSING');
  for (const role of roles.keys()) assert.ok(services[role],'ERP_FRONTEND_CARRIER_MISSING');
  const carriers = [];
  for (const role of erpFrontendServices) {
    const row = services[role];
    if (!row) continue;
    const id = row.Config.Labels['io.sabalan.browser.build-id'];
    const commit = row.Config.Labels['io.sabalan.performance.source-commit'];
    const build = roles.get(role);
    if (!build) {
      assert.ok(plan?.service===role && !plan.retire && !history.promotedFrontends.has(id)
        && !history.retiredFrontends.has(id) && id!==legacy.erp,'ERP_FRONTEND_PREVIEW_REUSE');
      const serving = builds.find(item=>item.id===current.erp);
      const source = services[erpFrontendService(serving.slotId,serving.id)];
      const matches = decisions.filter(d=>d.slotId===erpFrontendSlotId(role,id) && d.greenImage===row.Image
        && d.candidateCommit===commit && d.blueImage===serving.image
        && d.servingCommit===source.Config.Labels['io.sabalan.performance.source-commit']);
      assert.equal(matches.length,1,'ERP_FRONTEND_QUALIFICATION_REQUIRED');
      carriers.push({role,decision:matches[0],predecessor:head.publicationSha256});
      continue;
    }
    assert.ok(build.id===id && row.Image===build.image,'ERP_FRONTEND_CARRIER_CHANGED');
    if (build.slotId==='frontend_blue') {
      assert.ok(id===legacy.erp && commit===decisions[0].servingCommit && row.Image===decisions[0].blueImage,
        'ERP_FRONTEND_BOOTSTRAP_CHANGED');
      continue;
    }
    const promotion = history.promotedFrontends.get(id);
    assert.ok(promotion && promotion.build.slotId===build.slotId && promotion.build.image===row.Image,
      'ERP_FRONTEND_PROMOTION_MISSING');
    const matches = decisions.filter(d=>d.candidateCommit===commit && d.slotId===build.slotId
      && d.greenImage===row.Image && d.blueImage===promotion.previousImage);
    assert.equal(matches.length,1,'ERP_FRONTEND_QUALIFICATION_REQUIRED');
    carriers.push({role,decision:matches[0],predecessor:promotion.predecessor});
  }
  return carriers;
}

export function erpReturnProbes(head, failed) {
  if (failed===undefined) return head;
  const {registry,rollbackBuildId}=head;
  assert.ok(failed===rollbackBuildId && failed!==registry.current.erp
    && registry.builds.some(build=>build.id===failed),'ERP_RETURN_SOURCE_CHANGED');
  return {...head,registry:{...registry,builds:registry.builds.filter(build=>build.id!==failed)}};
}

export function assertErpLoginBuild(page, id, code = 'ERP_ROUTING_PUBLIC_BROWSER_NOT_OBSERVED') {
  assert.ok(typeof page === 'string' && typeof id === 'string' && /^[a-z][a-z0-9_-]{7,95}$/.test(id), code);
  let found = false;
  for (const match of page.matchAll(/(?:\?|&(?:amp;)?)dpl=([^&"'\s<>\\#]*)/g)) {
    assert.equal(match[1], id, code);
    found = true;
  }
  assert.ok(found, code);
}

export function verifyErpBrowserReadback({registry},get,now=Date.now()) {
  assertErpLoginBuild(get('/login'),registry.current.erp);
  for (const build of registry.builds) {
    if (build.supportUntil && Date.parse(build.supportUntil)<=now) continue;
    const page = get('/login',build.id);
    assertErpLoginBuild(page,build.id);
    const suffix = '?dpl='+build.id;
    const asset = build.assets.filter(item=>item.bytes>0 && item.bytes<=1024**2 && page.includes(item.path+suffix))
      .sort((a,b)=>a.bytes-b.bytes)[0];
    assert.ok(asset,'ERP_ROUTING_PUBLIC_ASSET_MISSING');
    const bytes = get(asset.path+suffix,build.id);
    assert.ok(bytes.length===asset.bytes && createHash('sha256').update(bytes).digest('hex')===asset.sha256,
      'ERP_ROUTING_PUBLIC_ASSET_CHANGED');
  }
}

/** A previous publication cannot turn into a second switch or an implicit maintenance fallback. */
export function erpPromotionAction({registry},history,decision,id) {
  const prior = history.promotedFrontends.get(id);
  if (registry.current.erp===id) {
    assert.ok(prior && prior.build.image===decision.greenImage && prior.build.slotId===decision.slotId
      && prior.previousImage===decision.blueImage,'ERP_FRONTEND_PROMOTION_CHANGED');
    return 'observe';
  }
  assert.ok(!prior && !history.retiredFrontends.has(id) && !registry.builds.some(build=>build.id===id),
    'ERP_FRONTEND_ALREADY_PUBLISHED');
  return 'promote';
}

export function verifyErpRestore({registry,rollbackBuildId},decision) {
  const prior = registry.builds.find(row=>row.id===rollbackBuildId);
  const serving = registry.builds.find(row=>row.id===registry.current.erp);
  assert.ok(prior && prior.image===decision.greenImage && prior.slotId===decision.slotId
    && serving?.image===decision.blueImage && serving.id!==prior.id,'ERP_ROUTING_RESTORE_PAIR_CHANGED');
  return prior;
}

export function verifyRetiredApi(binding,container,row,claim) {
  assert.ok(row.Id===container && row.Image===binding.image && row.State.Status==='exited'
    && !row.State.Running && row.State.ExitCode===0 && claim.format==='sabalan-runtime-native/v1'
    && claim.role==='erp-api' && claim.buildId===binding.buildId && claim.phase==='QUIESCENT'
    && claim.nativeReaped===true && claim.databaseQuiet===true && claim.nativeStatus===0,
    'ERP_ROUTING_RETIREMENT_API_CHANGED');
}
