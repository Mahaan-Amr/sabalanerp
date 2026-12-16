import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {openSync, closeSync, fstatSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {BrowserRoutingStore, BrowserRoutingPublicationLock} from '../../deploy/scripts/browser-routing-store.mjs';
import {selectBrowserRelease, compileBrowserRoutingRegistry} from '../../deploy/scripts/browser-release-routing.mjs';
import {apiRoutingSnapshot,compileApiRoutingRegistry,selectApiRelease} from '../../deploy/scripts/api-release-routing.mjs';

const image = `sha256:${'a'.repeat(64)}`;
const baseline = () => ({format: 'sabalan-browser-routing/v1', generation: 1,
  current: {erp: 'erp_first', inquiry: 'inquiry_first'}, legacy: {erp: 'erp_first', inquiry: 'inquiry_first'},
  builds: ['erp_first', 'inquiry_first'].map(id => ({id, application: id.startsWith('erp_') ? 'erp' : 'inquiry',
    image, slotId: 'slot_' + id, manifestSha256: 'b'.repeat(64), actionIds: [], assets: [], retiredAt: null, supportUntil: null}))});
const retire = (input, name, time) => {
  const result = structuredClone(input); result.generation++;
  const old = result.builds.find(build => build.id === result.current.erp);
  old.retiredAt = time; old.supportUntil = new Date(Date.parse(time) + 86400000).toISOString();
  const next = {...old, id: name, slotId: 'slot_' + name, retiredAt: null, supportUntil: null};
  result.builds.push(next); result.current.erp = name; return result;
};

test('one durable publication switches browser and API bindings together and preserves every retained backend identity',async()=>{
  await fixture(async({directory,publicationLock,owner})=>{
    const store=new BrowserRoutingStore({directory,publicationLock,assertReleaseOwnership:owner});
    const initial=baseline();initial.format='sabalan-browser-routing/v2';
    initial.apiBindings=[{buildId:'erp_first',browserManifestSha256:'b'.repeat(64),slotId:'backend_first',image,manifestSha256:'c'.repeat(64)}];
    const first=await store.publish(initial,null);
    const next=retire(initial,'erp_second','2026-10-19T00:00:00.000Z');
    next.apiBindings.push({buildId:'erp_second',browserManifestSha256:'b'.repeat(64),slotId:'backend_second',image,manifestSha256:'d'.repeat(64)});
    const second=await store.publish(next,first.publicationSha256);
    const published=await store.readPublication(),snapshot=apiRoutingSnapshot(published.registry);
    assert.equal(published.publicationSha256,second.publicationSha256);
    assert.equal(snapshot.browser.current.erp,'erp_second');assert.equal(snapshot.api.generation,2);
    const api=compileApiRoutingRegistry(snapshot.browser,snapshot.api);
    assert.equal(selectApiRelease(api,'erp_first',0).slotId,'backend_first');
    assert.equal(selectApiRelease(api,'erp_second',0).slotId,'backend_second');
    assert.equal(selectApiRelease(api,null,0).slotId,'backend_first');
    const changed=structuredClone(next);changed.generation++;
    changed.apiBindings[0].image='sha256:'+'e'.repeat(64);
    await assert.rejects(store.publish(changed,second.publicationSha256),/BROWSER_ROUTING_API_IDENTITY_CHANGED/);
    const downgraded=structuredClone(next);downgraded.generation++;downgraded.format='sabalan-browser-routing/v1';delete downgraded.apiBindings;
    await assert.rejects(store.publish(downgraded,second.publicationSha256),/BROWSER_ROUTING_API_REMOVED/);
    const partial=structuredClone(next);partial.generation++;partial.apiBindings.pop();
    await assert.rejects(store.publish(partial,second.publicationSha256),/BROWSER_API_BINDINGS_INCOMPLETE/);
    assert.equal((await store.readPublication()).publicationSha256,second.publicationSha256);
    assert.deepEqual((await fs.readdir(directory)).sort(),['published-00000001.json','published-00000002.json']);
  });
});

async function fixture(run) {
  assert.equal(process.platform, 'linux', 'native publication acceptance requires Linux');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sabalan-routing-store-'));
  const directory = path.join(root, 'publications'); await fs.mkdir(directory, {mode: 0o700});
  const file = path.join(root, 'publication.lock'), descriptor = openSync(file, 'wx+', 0o600);
  const locked = spawnSync('/usr/bin/flock', ['--exclusive', '--nonblock', '3'], {stdio: ['ignore', 'ignore', 'ignore', descriptor]});
  assert.equal(locked.status, 0); assert.equal(locked.signal, null);
  const actual = fstatSync(descriptor, {bigint: true});
  const publicationLock = new BrowserRoutingPublicationLock({file, descriptor,
    identity: {device: actual.dev.toString(), inode: actual.ino.toString(), ownerUid: process.getuid()}});
  let owned = true;
  const owner = () => {if (!owned) throw Error('NATIVE_PUBLICATION_OWNERSHIP_LOST');};
  try {await run({directory, publicationLock, owner, loseOwner: () => {owned = false;}});}
  finally {
    closeSync(descriptor);
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('sabalan-routing-store-'));
    await fs.rm(root, {recursive: true, force: true});
  }
}

test('persistent multi-release switching and proxy restart retain every old browser build for its full retirement window', async () => {
  await fixture(async ({directory, publicationLock, owner}) => {
    let store = new BrowserRoutingStore({directory, publicationLock, assertReleaseOwnership: owner});
    const first = baseline(), publication1 = await store.publish(first, null);
    const second = retire(first, 'erp_second', '2026-10-17T12:00:00.000Z');
    const publication2 = await store.publish(second, publication1.publicationSha256);
    const third = retire(second, 'erp_third', '2026-10-17T12:05:00.000Z');
    await store.publish(third, publication2.publicationSha256);
    store = new BrowserRoutingStore({directory});
    const publication = await store.readPublication();
    assert.equal(publication.generation, 3);
    assert.equal(publication.publicationSha256, createHash('sha256').update(await fs.readFile(path.join(directory, 'published-00000003.json'))).digest('hex'));
    publication.registry.builds[0].id = 'erp_mutated_read';
    assert.equal((await store.readPublication()).registry.builds[0].id, 'erp_first');
    const registry = compileBrowserRoutingRegistry(await store.read());
    const request = {application: 'erp', isRsc: true, deploymentId: 'erp_first'};
    assert.equal(selectBrowserRelease(registry, {application: 'erp'}).buildId, 'erp_third');
    assert.equal(selectBrowserRelease(registry, request, Date.parse('2026-10-18T11:59:59.999Z')).requiresDraftHandoff, false);
    assert.equal(selectBrowserRelease(registry, request, Date.parse('2026-10-18T12:00:00.000Z')).requiresDraftHandoff, true);
    assert.equal(selectBrowserRelease(registry, request, Date.parse('2026-10-18T12:00:00.000Z')).buildId, 'erp_first',
      'expiry cannot silently redirect or discard an old form');
    assert.equal(selectBrowserRelease(registry, {application: 'erp', isRsc: true}).buildId, 'erp_first');
    assert.equal(selectBrowserRelease(registry, {...request, deploymentId: 'erp_second'}).buildId, 'erp_second');
    await assert.rejects(() => store.publish({...third, generation: 4}, null), /READ_ONLY/);
  });
});

test('opening the matching inode without its existing exclusive native lock never grants publication ownership', async () => {
  await fixture(async ({directory}) => {
    const file = path.join(path.dirname(directory), 'publication.lock');
    const descriptor = openSync(file, 'r+'), actual = fstatSync(descriptor, {bigint: true});
    try {
      assert.throws(() => new BrowserRoutingPublicationLock({file, descriptor,
        identity: {device: actual.dev.toString(), inode: actual.ino.toString(), ownerUid: process.getuid()}}), /LOCK_UNPROVEN/);
    } finally {closeSync(descriptor);}
  });
});

test('an asynchronous lease check cannot let caller mutations replace the proposed routing snapshot', async () => {
  await fixture(async ({directory, publicationLock, owner}) => {
    let unblock, entered;
    const pending = new Promise(resolve => {unblock = resolve;});
    const checking = new Promise(resolve => {entered = resolve;});
    let calls = 0;
    const store = new BrowserRoutingStore({directory, publicationLock, assertReleaseOwnership: async () => {
      owner(); if (++calls === 1) {entered(); await pending;} owner();
    }});
    const original = baseline(), proposal = structuredClone(original);
    const publication = store.publish(proposal, null);
    await checking;
    proposal.current.erp = 'erp_unapproved'; proposal.builds[0].image = `sha256:${'f'.repeat(64)}`;
    unblock(); await publication;
    assert.deepEqual(await new BrowserRoutingStore({directory}).read(), original);
  });
});

test('compatible rollback is a new immutable publication and retains current and previously retired browser identities', async () => {
  await fixture(async ({directory, publicationLock, owner}) => {
    const store = new BrowserRoutingStore({directory, publicationLock, assertReleaseOwnership: owner});
    const first = baseline(), one = await store.publish(first, null);
    const second = retire(first, 'erp_second', '2026-10-17T12:00:00.000Z');
    second.builds[0].supportUntil = '2026-10-19T12:00:00.000Z';
    const two = await store.publish(second, one.publicationSha256);
    const rollback = structuredClone(second); rollback.generation++;
    rollback.current.erp = 'erp_first';
    Object.assign(rollback.builds[0], {retiredAt: null, supportUntil: null});
    Object.assign(rollback.builds[2], {retiredAt: '2026-10-17T12:05:00.000Z', supportUntil: '2026-10-18T12:05:00.000Z'});
    await store.publish(rollback, two.publicationSha256);
    const fresh = new BrowserRoutingStore({directory, publicationLock, assertReleaseOwnership: owner});
    assert.deepEqual(await fresh.read(), rollback);
    const secondRetirement = structuredClone(second); secondRetirement.generation = 4;
    secondRetirement.builds[0].retiredAt = '2026-10-17T12:10:00.000Z';
    secondRetirement.builds[0].supportUntil = '2026-10-18T12:10:00.000Z';
    const currentBytes = await fs.readFile(path.join(directory, 'published-00000003.json'));
    await assert.rejects(() => store.publish(secondRetirement, createHash('sha256').update(currentBytes).digest('hex')),
      /HISTORICAL_SUPPORT_SHORTENED/);
    assert.deepEqual(await fresh.read(), rollback);
    secondRetirement.builds[0].supportUntil = '2026-10-19T12:10:00.000Z';
    await store.publish(secondRetirement, createHash('sha256').update(currentBytes).digest('hex'));
    assert.equal((await store.read()).builds[0].supportUntil, '2026-10-19T12:10:00.000Z');
  });
});

test('wrong predecessor, changed build bytes, shortened support, legacy reassignment and omitted retirement refuse before publication', async () => {
  await fixture(async ({directory, publicationLock, owner}) => {
    const store = new BrowserRoutingStore({directory, publicationLock, assertReleaseOwnership: owner});
    const first = baseline(), one = await store.publish(first, null);
    const second = retire(first, 'erp_second', '2026-10-17T12:00:00.000Z');
    await assert.rejects(() => store.publish(second, null), /PREDECESSOR_CHANGED/);
    for (const [change, error] of [
      [value => {value.builds[0].image = `sha256:${'c'.repeat(64)}`;}, /BUILD_IDENTITY_CHANGED/],
      [value => {value.legacy.erp = 'erp_second';}, /LEGACY_OWNER_CHANGED/],
      [value => {value.builds[0].retiredAt = value.builds[0].supportUntil = null;}, /RETIREMENT_REQUIRED/],
      [value => {value.builds = value.builds.filter(build => build.id !== 'erp_first'); value.legacy.erp = 'erp_second';}, /SUPPORTED_BUILD_REMOVED/],
    ]) {
      const candidate = structuredClone(second); change(candidate);
      await assert.rejects(() => store.publish(candidate, one.publicationSha256), error);
      assert.deepEqual(await store.read(), first);
    }
    const two = await store.publish(second, one.publicationSha256);
    const shortened = structuredClone(second); shortened.generation++;
    shortened.builds[0].retiredAt = '2026-10-17T11:59:00.000Z';
    shortened.builds[0].supportUntil = '2026-10-18T11:59:00.000Z';
    await assert.rejects(() => store.publish(shortened, two.publicationSha256), /SUPPORT_WINDOW_SHORTENED|HISTORICAL_SUPPORT_SHORTENED/);
  });
});

test('publication inventory exhaustion refuses before a prepared intent and keeps the existing current registry readable', {timeout: 120000}, async () => {
  await fixture(async ({directory, publicationLock, owner}) => {
    const store = new BrowserRoutingStore({directory, publicationLock, assertReleaseOwnership: owner});
    await store.publish(baseline(), null);
    const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
    const {browserRoutingIdentity} = await import('../../deploy/scripts/browser-release-routing.mjs');
    let bytes = await fs.readFile(path.join(directory, 'published-00000001.json'));
    for (let generation = 2; generation <= 8192; generation++) {
      const registry = baseline(); registry.generation = generation;
      bytes = Buffer.from(JSON.stringify(canonical({format: 'sabalan-browser-publication/v1', generation,
        previousPublicationSha256: createHash('sha256').update(bytes).digest('hex'),
        registryIdentity: browserRoutingIdentity(registry), registry})) + '\n');
      await fs.writeFile(path.join(directory, `published-${String(generation).padStart(8, '0')}.json`), bytes, {flag: 'wx', mode: 0o600});
    }
    const next = baseline(); next.generation = 8193;
    await assert.rejects(() => store.publish(next, createHash('sha256').update(bytes).digest('hex')), /INVENTORY_CAPACITY/);
    assert.equal((await fs.readdir(directory)).length, 8192);
    assert.equal((await new BrowserRoutingStore({directory}).read()).generation, 8192);
  });
});

test('lost publication ownership leaves a prepared intent; current traffic survives and a replacement cannot erase or reuse it', async () => {
  await fixture(async ({directory, publicationLock, owner, loseOwner}) => {
    const firstStore = new BrowserRoutingStore({directory, publicationLock, assertReleaseOwnership: owner});
    const first = baseline(), one = await firstStore.publish(first, null);
    const second = retire(first, 'erp_second', '2026-10-17T12:00:00.000Z');
    let checks = 0;
    const interrupted = new BrowserRoutingStore({directory, publicationLock, assertReleaseOwnership: () => {
      if (++checks === 3) loseOwner(); owner();
    }});
    await assert.rejects(() => interrupted.publish(second, one.publicationSha256), /OWNERSHIP_LOST/);
    assert.deepEqual(await firstStore.read(), first);
    assert.equal((await fs.readdir(directory)).filter(name => name.startsWith('.prepared-')).length, 1);
    const replacement = new BrowserRoutingStore({directory, publicationLock, assertReleaseOwnership: () => {}});
    await assert.rejects(() => replacement.publish(second, one.publicationSha256), /REQUIRES_INSPECTION/);
    assert.deepEqual(await replacement.read(), first);
  });
});

test('missing history and modified immutable bytes fail after a new reader starts instead of selecting an older current build', async () => {
  await fixture(async ({directory, publicationLock, owner}) => {
    const store = new BrowserRoutingStore({directory, publicationLock, assertReleaseOwnership: owner});
    const first = baseline(), one = await store.publish(first, null);
    await store.publish(retire(first, 'erp_second', '2026-10-17T12:00:00.000Z'), one.publicationSha256);
    const original = await fs.readFile(path.join(directory, 'published-00000001.json'));
    await fs.unlink(path.join(directory, 'published-00000001.json'));
    await assert.rejects(() => new BrowserRoutingStore({directory, publicationLock, assertReleaseOwnership: owner}).read(), /HISTORY_GAP/);
    await fs.writeFile(path.join(directory, 'published-00000001.json'), original, {flag: 'wx', mode: 0o600});
    const modified = JSON.parse(original); modified.registry.builds[0].slotId = 'slot_changed';
    await fs.writeFile(path.join(directory, 'published-00000001.json'), JSON.stringify(modified) + '\n');
    await assert.rejects(() => new BrowserRoutingStore({directory, publicationLock, assertReleaseOwnership: owner}).read(), /PUBLICATION_INVALID|HISTORY_INVALID/);
  });
});

test('ERP-only cutover publishes the qualified UI and rollback selects its immediate predecessor', async () => {
  await fixture(async ({directory, publicationLock, owner}) => {
    const store = new BrowserRoutingStore({directory, publicationLock, assertReleaseOwnership: owner});
    const browser = id => ({id, application: 'erp', slotId: 'frontend_' + id, image,
      manifestSha256: 'b'.repeat(64), actionIds: [], assets: [], retiredAt: null, supportUntil: null});
    const backend = {slotId: 'backend_single', image, manifestSha256: 'c'.repeat(64)};
    const blue = browser('erp_first'), green = browser('erp_second');
    const active = await store.bootstrapErpFrontend(blue, backend);
    const switched = await store.promoteErpFrontend(green, backend, active.publicationSha256);
    const reader = new BrowserRoutingStore({directory});
    const observation = {expectedRollbackFrom:switched.publicationSha256};
    await assert.rejects(reader.readPublication(observation), /ROLLBACK_NOT_CONFIRMED/);
    await assert.rejects(store.rollbackErpFrontend(active.publicationSha256), /PREDECESSOR_CHANGED/);
    const rollback = await store.rollbackErpFrontend(switched.publicationSha256);
    assert.equal((await reader.readPublication(observation)).publicationSha256, rollback.publicationSha256);
    await assert.rejects(reader.readPublication({expectedRollbackFrom:active.publicationSha256}), /ROLLBACK_NOT_CONFIRMED/);
    assert.equal(rollback.generation, 3);
    const restored = await new BrowserRoutingStore({directory}).read();
    assert.equal(restored.current.erp, blue.id);
    assert.equal(restored.builds.find(build => build.id === blue.id).retiredAt, null);
    const retiredGreen = restored.builds.find(build => build.id === green.id);
    assert.ok(Date.parse(retiredGreen.supportUntil) - Date.parse(retiredGreen.retiredAt) >= 86400000);
    assert.equal(restored.apiBindings.length, 2);
    assert.ok(restored.apiBindings.every(binding => binding.slotId === backend.slotId));
    await assert.rejects(store.promoteErpFrontend(browser('erp_third'), {...backend,image: 'sha256:' + 'd'.repeat(64)}, rollback.publicationSha256), /ERP_BACKEND_CHANGED/);
    assert.equal((await store.readPublication()).generation, 3);
    await fs.writeFile(path.join(directory, '.prepared-12345678-1234-1234-1234-123456789012.json'), '');
    await assert.rejects(reader.readPublication(observation), /ROLLBACK_NOT_CONFIRMED/);
  });
});

test('fallback readback requires the retained browser and its ready backend through the existing edge', {
  skip: process.platform !== 'linux' || process.getuid() !== 0,
}, async () => {
  await fixture(async ({directory, publicationLock, owner}) => {
    const repository = path.dirname(directory);
    const state = path.join(repository, '.deploy-state');
    const edge = path.join(state, 'erp-blue-green');
    const bin = path.join(repository, 'bin');
    const lock = path.join(state, 'deployment.lock');
    const write = (file, value) => fs.writeFile(file, JSON.stringify(value), {mode:0o400});
    await fs.mkdir(path.join(edge, 'configuration'), {recursive:true, mode:0o700});
    await fs.mkdir(bin, {mode:0o700});
    const browser = {id:'erp_retained', application:'erp', image, slotId:'frontend_blue', manifestSha256:'b'.repeat(64),
      actionIds:[], assets:[], retiredAt:null, supportUntil:null};
    const store = new BrowserRoutingStore({directory, publicationLock, assertReleaseOwnership:owner});
    await store.bootstrapErpFrontend(browser, {slotId:'backend_single', image, manifestSha256:'c'.repeat(64)});
    await fs.rename(directory, path.join(edge, 'publications'));
    await write(path.join(edge, 'adopted.json'), {format:'sabalan-erp-edge-adoption/v1'});
    await write(path.join(edge, 'configuration', 'ingress.json'), {domain:'erp.example'});
    await fs.writeFile(path.join(bin, 'docker'), `#!/bin/sh
case "$*" in
  *'cat /app/recovery-coordination/deployment-maintenance.json') printf '%s\\n' '{"deploymentId":"test"}';;
  *'nginx -T') printf '%s\\n' 'proxy_pass http://erp-routing-ingress:3199;';;
  *'/login') printf '%s\\n' '<html>dpl=erp_retained</html>';;
  *'x-deployment-id: erp_retained http://erp-routing-ingress:3199/api/ready') printf '%s\\n' "$TEST_BACKEND";;
  *) exit 99;;
esac
`, {mode:0o700});
    const cli = fileURLToPath(new URL('../../deploy/scripts/erp-edge-fallback.mjs', import.meta.url));
    for (const [body, status] of [[{ready:true, runtimeRole:'standalone'},0], [{ready:false},1]]) {
      const result = spawnSync('/bin/sh', ['-ec', 'exec 9>"$1"; flock -n 9; shift; exec "$@"', 'fallback-test',
        lock, process.execPath, cli, 'restore', repository, 'd'.repeat(64)], {encoding:'utf8', env:{
        ...process.env, PATH:bin + ':' + process.env.PATH, TEST_BACKEND:JSON.stringify(body),
      }});
      assert.equal(result.status,status,result.stderr);
      if (status !== 0) assert.match(result.stderr,/ERP_EDGE_RETAINED_BACKEND_NOT_READY/);
    }
  });
});
