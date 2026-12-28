import test from 'node:test';
import assert from 'node:assert/strict';
import {compileBrowserRoutingRegistry, selectBrowserRelease} from '../../deploy/scripts/browser-release-routing.mjs';
import {apiRoutingSnapshot, compileApiRoutingRegistry, selectApiRelease} from '../../deploy/scripts/api-release-routing.mjs';

const image = digit => 'sha256:' + digit.repeat(64);
function release(current, retired, generation) {
  const definition = (id, serving) => ({
    application: 'erp', id, slotId: 'frontend_' + id,
    image: image(id === 'erp_blue_v1' ? '1' : '2'), manifestSha256: 'a'.repeat(64),
    retiredAt: serving ? null : '2026-12-14T06:00:00.000Z',
    supportUntil: serving ? null : '2026-12-15T06:00:00.000Z',
    actionIds: [], assets: [],
  });
  const builds = [definition(current, true), definition(retired, false)];
  return {
    format: 'sabalan-browser-routing/erp-v1', generation,
    current: {erp: current}, legacy: {erp: 'erp_blue_v1'}, builds,
    apiBindings: builds.map(build => ({
      buildId: build.id, browserManifestSha256: build.manifestSha256,
      slotId: 'backend_single', image: image('3'), manifestSha256: 'b'.repeat(64),
    })),
  };
}

test('fresh ERP pages follow promotion and rollback while both browser builds keep the same backend', () => {
  const transitions = [
    release('erp_green_v2', 'erp_blue_v1', 2),
    release('erp_blue_v1', 'erp_green_v2', 3),
  ];
  for (const published of transitions) {
    const { browser, api } = apiRoutingSnapshot(published);
    const ui = compileBrowserRoutingRegistry(browser);
    const server = compileApiRoutingRegistry(browser, api);
    assert.equal(selectBrowserRelease(ui, {application: 'erp'}).buildId, published.current.erp);
    for (const build of published.builds) {
      assert.equal(selectBrowserRelease(ui, {application: 'erp', isRsc: true, deploymentId: build.id}).slotId, build.slotId);
      assert.equal(selectApiRelease(server, build.id).image, image('3'));
    }
    assert.throws(() => selectBrowserRelease(ui, {application: 'inquiry'}));
    api.bindings[0].image = image('4');
    assert.throws(() => compileApiRoutingRegistry(browser, api), /API_BINDINGS_NOT_PUBLISHED/);
  }
});

test('ERP-only publication refuses a mixed graph, ambiguous serving builds and duplicate backend owners', () => {
  for (const alter of [
    p => {p.current.inquiry = p.current.erp;},
    p => {p.builds[0].application = 'inquiry';},
    p => {p.builds[1].retiredAt = null; p.builds[1].supportUntil = null;},
    p => {p.apiBindings[0].slotId = 'backend_duplicate';},
    p => {p.apiBindings[0].image = image('4');},
    p => {p.apiBindings[0].manifestSha256 = 'c'.repeat(64);},
    p => {p.builds[0].slotId = p.builds[1].slotId;},
  ]) {
    const p = release('erp_blue_v1','erp_green_v2',3);
    alter(p);
    assert.throws(() => apiRoutingSnapshot(p));
  }
});

test('versioned application routes survive return without rebinding retained browser traffic', async () => {
  const {createHash} = await import('node:crypto');
  const {erpApiService} = await import('../../deploy/scripts/browser-release-routing.mjs');
  const digest = createHash('sha256').update('erp_green_v2').digest('hex');
  for (const published of [release('erp_green_v2','erp_blue_v1',2), release('erp_blue_v1','erp_green_v2',3)]) {
    const green = published.apiBindings.find(row => row.buildId === 'erp_green_v2');
    green.slotId = 'backend_api_' + digest;
    green.image = image('5');
    const { browser, api } = apiRoutingSnapshot(published);
    const registry = compileApiRoutingRegistry(browser,api);
    assert.equal(erpApiService(selectApiRelease(registry,'erp_green_v2')), 'backend-api-'+digest.slice(0,48));
    assert.equal(erpApiService(selectApiRelease(registry,'erp_blue_v1')), 'backend');
    green.slotId = 'backend_api_' + '0'.repeat(64);
    assert.throws(() => apiRoutingSnapshot(published), /BROWSER_ERP_BACKEND_CHANGED/);
  }
});

test('empty ERP version selectors cannot fall back to the current or legacy build after rollback', () => {
  const ui = compileBrowserRoutingRegistry(release('erp_blue_v1','erp_green_v2',3));
  assert.equal(selectBrowserRelease(ui, {application:'erp'}).buildId, 'erp_blue_v1');
  assert.throws(() => selectBrowserRelease(ui, {application:'erp', deploymentId:''}), /BROWSER_HEADER_ID_INVALID/);
  assert.throws(() => selectBrowserRelease(ui, {application:'erp', isRsc:true, deploymentId:''}), /BROWSER_HEADER_ID_INVALID/);
  assert.throws(() => selectBrowserRelease(ui, {application:'erp', assetDeploymentId:''}), /BROWSER_ASSET_ID_INVALID/);
});

test('rollback publication rejects non-string build selectors before UI and API lookup can coerce them', () => {
  for (const alter of [
    p => {p.legacy.erp = ['erp_green_v2'];},
    p => {p.apiBindings[1].buildId = ['erp_green_v2'];},
    p => {p.builds[1].id = ['erp_green_v2'];},
  ]) {
    const published = release('erp_blue_v1','erp_green_v2',3);
    alter(published);
    assert.throws(() => apiRoutingSnapshot(published), /BROWSER_(LEGACY_BUILD|API_BINDING|BUILD)_INVALID/);
  }
});

test('rollback publication requires string slots, images and digests for every retained target', () => {
  for (const group of ['builds','apiBindings']) {
    for (const key of ['slotId','image','manifestSha256']) {
      const published = release('erp_blue_v1','erp_green_v2',3);
      const target = published[group][1];
      target[key] = [target[key]];
      assert.throws(() => apiRoutingSnapshot(published), /BROWSER_(API_BINDING|BUILD)_INVALID/, group + '.' + key);
    }
  }
  const published = release('erp_blue_v1','erp_green_v2',3);
  published.builds[1].assets.push({path:'/_next/static/chunk.js', sha256:['a'.repeat(64)], bytes:128});
  assert.throws(() => apiRoutingSnapshot(published), /BROWSER_BUILD_INVALID/);
});
