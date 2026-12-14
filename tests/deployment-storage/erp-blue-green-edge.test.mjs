import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {openSync, fstatSync, closeSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import dns from 'node:dns';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {BrowserRoutingStore,BrowserRoutingPublicationLock} from '../../deploy/scripts/browser-routing-store.mjs';
import {BrowserOperationJournal} from '../../deploy/scripts/browser-operation-journal.mjs';
import {apiRoutingSnapshot} from '../../deploy/scripts/api-release-routing.mjs';
import {createCommonReleaseEdge} from '../../deploy/scripts/common-release-edge.mjs';

async function exerciseCutover(backendHandler, exerciseBackend) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'erp-cutover-'));
  const directory = path.join(temp, 'routes');
  await fs.mkdir(directory,{mode:0o700});
  const lockFile = path.join(temp,'lock');
  const fd = openSync(lockFile, 'wx+', 0o600);
  const servers = [];
  const previousAgent = http.globalAgent;
  const hosts = new Set(['frontend-blue','frontend-green','backend']);
  const transport = new http.Agent({lookup:(host, options, done) =>
    dns.lookup(hosts.has(host) ? '127.0.0.1' : host, options, done)});
  http.globalAgent = transport;
  async function listen(server) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening'); servers.push(server);
    return server.address().port;
  }
  try {
    assert.equal(spawnSync('flock',['-nx','3'],{stdio:['ignore','ignore','ignore',fd]}).status,0);
    const stat = fstatSync(fd,{bigint:true});
    const lock = new BrowserRoutingPublicationLock({file:lockFile,descriptor:fd,identity:{
      device:String(stat.dev), inode:String(stat.ino), ownerUid:process.getuid(),
    }});
    const store = new BrowserRoutingStore({directory,publicationLock:lock,assertReleaseOwnership:()=>lock.assertOwned()});
    const reader = new BrowserRoutingStore({directory});
    const journals = {};
    for (const role of ['ui','api','socket']) {
      const dir = path.join(temp,role); await fs.mkdir(dir,{mode:0o700});
      journals[role] = new BrowserOperationJournal({directory:dir,instanceId:randomBytes(32).toString('hex')});
      await journals[role].initialize();
    }
    const manifestSha256 = 'f'.repeat(64);
    async function slot(color, digit) {
      const build = {id:'erp_slot_' + color, application:'erp', slotId:'frontend_' + color,
        image:'sha256:' + digit.repeat(64),manifestSha256,actionIds:[],assets:[],retiredAt:null,supportUntil:null};
      const port = await listen(http.createServer((_,response) => response.end(color)));
      return {build, endpoint:{host:'frontend-' + color,port,slotId:build.slotId,image:build.image}};
    }
    const blue = await slot('blue','1');
    const green = await slot('green','2');
    const backend = {slotId:'backend_single',image:'sha256:' + '3'.repeat(64),manifestSha256};
    const port = await listen(http.createServer((req,res) => {
      backendHandler(req,res).catch(error => {
        res.statusCode = 500;
        res.end(error.message);
      });
    }));
    const first = await store.bootstrapErpFrontend(blue.build,backend);
    const edge = createCommonReleaseEdge({
      applicationsByHost:{'erp.test':'erp'},journals,
      uiEndpoints:[blue.endpoint,green.endpoint],backendEndpoints:[{...backend,host:'backend',port}],
      loadSnapshot:async () => {
        const publication = await reader.readPublication();
        return {...apiRoutingSnapshot(publication.registry),publicationSha256:publication.publicationSha256};
      },
    });
    const edgePort = await listen(edge.server);
    async function request(url,buildId,body) {
      const options = {method:body?'POST':'GET',headers:{host:'erp.test',
        ...(buildId?{'x-deployment-id':buildId}:{}),...(body?{'content-length':String(Buffer.byteLength(body))}:{})}};
      const req = http.request('http://127.0.0.1:' + edgePort + url,options);
      const responsePromise = once(req,'response');
      req.end(body);
      const [response] = await responsePromise;
      const chunks = []; for await (const chunk of response) chunks.push(chunk);
      const content = Buffer.concat(chunks).toString();
      assert.equal(response.statusCode,200,content);
      return content;
    }
    assert.equal(await request('/'), 'blue');
    const second = await store.promoteErpFrontend(green.build,backend,first.publicationSha256);
    assert.equal(await request('/'), 'green');
    assert.equal(await request('/',blue.build.id), 'blue');
    const undo = async () => {
      await store.rollbackErpFrontend(second.publicationSha256);
      assert.equal(await request('/'), 'blue');
    };
    await exerciseBackend(request, undo, blue.build.id, green.build.id);
    assert.equal(await request('/',green.build.id), 'green');
    edge.beginDrain();
    const end = Date.now() + 5000;
    while (Object.values(edge.status()).some(status => status.active)) {
      assert.ok(Date.now() < end, 'requests did not drain');
      await new Promise(resolve => setTimeout(resolve,10));
    }
    await edge.assertDrained();
    assert.deepEqual(await journals.api.pending(),[]);
  } finally {
    transport.destroy();
    http.globalAgent = previousAgent;
    for (const server of servers.reverse()) await new Promise(resolve=>server.close(resolve));
    closeSync(fd);
    await fs.rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:30});
  }
}

test('private edge routes both UI slots through one write owner before and after durable rollback', {skip: process.platform !== 'linux'}, async () => {
  const writes = [];
  await exerciseCutover(async (req,res) => {
    if (req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      writes.push(Buffer.concat(chunks).toString());
    }
    res.end(JSON.stringify(writes));
  }, async (request,rollback,blue,green) => {
    await request('/api/test-records',green,'saved-during-green');
    await rollback();
    assert.deepEqual(JSON.parse(await request('/api/test-records',blue)),['saved-during-green']);
  });
});

test('PostgreSQL retains the green contract and one SMS attempt across a durable rollback', {
  skip: process.platform !== 'linux' || !process.env.ERP_CUTOVER_QA_DATABASE,
}, async () => {
  const modulePath = process.env.ERP_CUTOVER_QA_BUNDLE || '../../backend/src/services/__tests__/erpCutoverWitness.ts';
  const {createWitness} = await import(modulePath);
  const witness = await createWitness();
  try {
    await exerciseCutover(witness.handle, async (request,rollback,blue,green) => {
      const saved = JSON.parse(await request('/api/cutover-contract',green,'create'));
      assert.ok(saved.number);
      assert.equal(saved.amount, '23071875');
      assert.equal(saved.sent, 1);
      await rollback();
      const after = JSON.parse(await request('/api/cutover-contract',blue,'retry'));
      assert.deepEqual(after,saved);
      assert.equal(witness.submissions(),1);
    });
  } finally { await witness.close(); }
});
