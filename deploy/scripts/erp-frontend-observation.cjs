const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const sha = bytes => createHash('sha256').update(bytes).digest('hex');

async function readErpFrontendOutput(directory) {
  async function read(file, limit = 1024 ** 2) {
    const name = path.join(directory, file);
    const stat = await fs.lstat(name);
    assert.ok(stat.isFile() && stat.nlink === 1 && stat.size <= limit, 'ERP_PREVIEW_COMPILED_FILE');
    return fs.readFile(name);
  }

  const identityFiles = ['BUILD_ID', 'browser-build-identity.json'];
  const [nativeBytes, identityBytes] = await Promise.all(identityFiles.map(file => read(file)));
  const id = nativeBytes.toString().trim();
  assert.match(id, /^erp_[a-z0-9_-]{8,90}$/);
  assert.deepEqual(JSON.parse(identityBytes), {format:'sabalan-browser-build/v1', browserBuildId:id, nativeBuildId:id});

  const config = JSON.parse(await read('required-server-files.json')).config;
  assert.equal(config.deploymentId, id, 'ERP_PREVIEW_NEXT_IDENTITY');
  assert.equal(config.env.NEXT_PUBLIC_BROWSER_BUILD_ID, id, 'ERP_PREVIEW_NEXT_IDENTITY');
  assert.equal(config.env.NEXT_PUBLIC_API_URL, '/api', 'ERP_PREVIEW_API_ORIGIN');
  const {rewrites} = JSON.parse(await read('routes-manifest.json'));
  const routes = Array.isArray(rewrites) ? rewrites : ['beforeFiles', 'afterFiles', 'fallback'].flatMap(key => {
    assert.ok(Array.isArray(rewrites[key]), 'ERP_PREVIEW_REWRITES');
    return rewrites[key];
  });
  assert.equal(routes.length, 0, 'ERP_PREVIEW_REWRITES');
  const actions = JSON.parse(await read('server/server-reference-manifest.json'));
  assert.deepEqual(actions.node, {}, 'ERP_PREVIEW_SERVER_ACTIONS');
  assert.deepEqual(actions.edge, {}, 'ERP_PREVIEW_SERVER_ACTIONS');

  const narrowManifestSha256 = sha(JSON.stringify([nativeBytes, identityBytes].map((bytes, index) => ({
    path: 'app/.next-build/' + identityFiles[index], sha256:sha(bytes), bytes:bytes.length,
  }))));
  const assets = [];
  let total = 0;
  async function scan(relative, depth) {
    assert.ok(depth < 16, 'ERP_PREVIEW_ASSET_DEPTH');
    const folder = path.join(directory, relative);
    assert.ok((await fs.lstat(folder)).isDirectory(), 'ERP_PREVIEW_COMPILED_FOLDER');
    for (const entry of (await fs.readdir(folder, {withFileTypes:true})).sort((a,b) => a.name < b.name ? -1 : Number(a.name > b.name))) {
      assert.match(entry.name, /^[a-zA-Z0-9_@().\[\]$+,=-]+$/, 'ERP_PREVIEW_ASSET_PATH');
      const file = relative + '/' + entry.name;
      if (entry.isDirectory()) {
        await scan(file, depth + 1);
      } else {
        const bytes = await read(file, 32 * 1024 ** 2);
        total += bytes.length;
        assert.ok(assets.length < 20000 && total <= 256 * 1024 ** 2, 'ERP_PREVIEW_ASSET_CAPACITY');
        assets.push({path:'/_next/' + file, bytes:bytes.length, sha256:sha(bytes)});
      }
    }
  }
  await scan('static', 0);
  assert.ok(assets.length, 'ERP_PREVIEW_STATIC_ASSETS_REQUIRED');
  return {id, narrowManifestSha256, manifestSha256:sha(JSON.stringify({id, narrowManifestSha256, assets})), assets};
}

async function observeErpFrontend() {
    const observed = await readErpFrontendOutput('/app/.next-build');
    if (process.env.SABALAN_BROWSER_BUILD_ID !== observed.id) throw new Error('ERP_PREVIEW_RUNTIME_BUILD_ID');
    const origin = 'http://127.0.0.1:3000';
    const signal = AbortSignal.timeout(20000);
    const page = await fetch(origin + '/login', {signal, redirect:'error'});
    assert.equal(page.status, 200, 'ERP_PREVIEW_FRONTEND_HEALTH');
    assert.match(page.headers.get('content-type') ?? '', /^text\/html\b/);
    const html = await page.text();
    assert.ok(html.includes('dpl=' + observed.id), 'ERP_PREVIEW_HTTP_BUILD_ID');
    // Measure a resource emitted by this running page, not just a generic 200.
    const asset = observed.assets.find(entry => entry.bytes <= 1024 ** 2 && html.includes(entry.path + '?dpl=' + observed.id));
    assert.ok(asset, 'ERP_PREVIEW_HTTP_ASSET_REQUIRED');
    const response = await fetch(origin + asset.path + '?dpl=' + observed.id, {signal, redirect:'error'});
    assert.equal(response.status, 200, 'ERP_PREVIEW_HTTP_ASSET_STATUS');
    assert.equal(sha(Buffer.from(await response.arrayBuffer())), asset.sha256, 'ERP_PREVIEW_HTTP_ASSET_CHANGED');
    return observed;
}

module.exports = {readErpFrontendOutput, observeErpFrontend};
