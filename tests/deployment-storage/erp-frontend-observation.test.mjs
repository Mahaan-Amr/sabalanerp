import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readErpFrontendOutput } from '../../deploy/scripts/erp-frontend-observation.cjs';

test('observe an ERP producer from its compiled bytes and refuse added server actions', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'erp-frontend-output-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await Promise.all(['server', 'static/chunks'].map(file => fs.mkdir(path.join(directory, file), { recursive: true })));
  const buildId = 'erp_a1b2c3d4e5f6';
  const content = 'console.log("ERP browser")';
  const identity = JSON.stringify({format:'sabalan-browser-build/v1', browserBuildId:buildId, nativeBuildId:buildId});
  const hash = value => createHash('sha256').update(value).digest('hex');
  const write = (file, value) => fs.writeFile(path.join(directory, file), value);
  await Promise.all([
    write('BUILD_ID', buildId),
    write('browser-build-identity.json', identity),
    write('required-server-files.json', JSON.stringify({config:{deploymentId:buildId,env:{NEXT_PUBLIC_API_URL:'/api', NEXT_PUBLIC_BROWSER_BUILD_ID:buildId}}})),
    write('routes-manifest.json', JSON.stringify({rewrites:{beforeFiles:[],afterFiles:[],fallback:[]}})),
    write('server/server-reference-manifest.json', '{"node":{},"edge":{}}'),
    write('static/chunks/app.js', content),
  ]);
  const result = await readErpFrontendOutput(directory);
  assert.equal(result.id, buildId);
  assert.deepEqual(result.assets,[{path:'/_next/static/chunks/app.js', bytes:Buffer.byteLength(content), sha256:hash(content)}]);
  assert.equal(result.narrowManifestSha256,hash(JSON.stringify([
    {path:'app/.next-build/BUILD_ID',sha256:hash(buildId),bytes:buildId.length},
    {path:'app/.next-build/browser-build-identity.json',sha256:hash(identity),bytes:identity.length},
  ])));
  await write('static/chunks/app.js', content + '// changed');
  const changed = await readErpFrontendOutput(directory);
  assert.equal(changed.narrowManifestSha256,result.narrowManifestSha256);
  assert.notEqual(changed.manifestSha256,result.manifestSha256);
  await write('server/server-reference-manifest.json', JSON.stringify({node:{['a'.repeat(40)]:{}},edge:{}}));
  await assert.rejects(() => readErpFrontendOutput(directory), /ERP_PREVIEW_SERVER_ACTIONS/);
  await write('server/server-reference-manifest.json', '{"node":{},"edge":{}}');
  await write('routes-manifest.json', JSON.stringify({rewrites:{beforeFiles:[{source:'/api/:path*',destination:'http://backend:5000/api/:path*'}],afterFiles:[],fallback:[]}}));
  await assert.rejects(() => readErpFrontendOutput(directory), /ERP_PREVIEW_REWRITES/);
});
