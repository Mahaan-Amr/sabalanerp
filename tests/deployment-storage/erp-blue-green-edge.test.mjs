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
import {createReleaseEndpointCatalog} from '../../deploy/scripts/release-endpoint-catalog.mjs';
import {BROWSER_SUPPORT_MS,erpApiService,erpApiSlot} from '../../deploy/scripts/browser-release-routing.mjs';
import {readBrowserServingImages} from '../../deploy/scripts/storage-preflight.mjs';
import {planStorageCleanup} from '../../scripts/deployment-storage.mjs';
import {inspectQualifiedRetention, retireQualifiedRole} from '../../deploy/scripts/qualified-erp-retention.mjs';
import {sha} from '../../deploy/scripts/qualified-erp-artifacts.mjs';
import {openNativeErpRetirementChannel, listenForErpRetirementProof} from '../../deploy/scripts/erp-edge-retirement-channel.mjs';
import {erpFrontendRotationPlan,erpFrontendService,erpFrontendSlotId} from '../../deploy/scripts/erp-frontend-slots.mjs';

async function exerciseCutover(backendHandler, exerciseBackend, pairedHandler) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'erp-cutover-'));
  const directory = path.join(temp, '.deploy-state/erp-blue-green/publications');
  await fs.mkdir(directory,{mode:0o700,recursive:true});
  const lockFile = path.join(temp,'lock');
  const fd = openSync(lockFile, 'wx+', 0o600);
  const servers = [];
  const previousAgent = http.globalAgent;
  const hosts = new Set(['frontend','frontend-green','frontend-staging','backend']);
  const transport = new http.Agent({lookup:(host, options, done) =>
    dns.lookup(hosts.has(host) ? '127.0.0.1' : host, options, done)});
  http.globalAgent = transport;
  async function listen(server, port = 0) {
    server.listen(port, '127.0.0.1');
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
    const catalog = createReleaseEndpointCatalog();
    const physicalSlots = new Map();
    async function slot(color, digit, physical = color==='blue'?'frontend':'frontend-'+color) {
      assert.ok(!physicalSlots.get(physical)?.running, 'physical slot still holds a running producer');
      const id = 'erp_' + digit.repeat(32);
      const slotId = color==='blue' ? 'frontend_blue' : erpFrontendSlotId(physical,id);
      const build = {id,application:'erp',slotId,
        image:'sha256:' + digit.repeat(64),manifestSha256,actionIds:[],assets:[],retiredAt:null,supportUntil:null};
      const server = http.createServer((_,response) => response.end(color));
      const port = await listen(server,physicalSlots.get(physical)?.port);
      const endpoint = {host:erpFrontendService(slotId,id),port,slotId:build.slotId,image:build.image};
      physicalSlots.set(physical,{port,running:true});
      catalog.append({ui:[endpoint]});
      return {build,close:async()=>{
        await new Promise(resolve=>server.close(resolve));
        servers.splice(servers.indexOf(server),1);
        physicalSlots.set(physical,{port,running:false});
      }};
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
    catalog.append({backend:[{...backend,host:'backend',port}]});
    const edge = createCommonReleaseEdge({
      applicationsByHost:{'erp.test':'erp'},journals,
      endpointCatalog:catalog.catalog,
      loadSnapshot:async () => {
        const publication = await reader.readPublication();
        return {...apiRoutingSnapshot(publication.registry),publicationSha256:publication.publicationSha256};
      },
    });
    const edgePort = await listen(edge.server);
    async function request(url,buildId,body,status = 200,headers = {}) {
      const options = {method:body?'POST':'GET',headers:{host:'erp.test',
        ...(buildId?{'x-deployment-id':buildId}:{}),...(body?{'content-length':String(Buffer.byteLength(body))}:{}),...headers}};
      const req = http.request('http://127.0.0.1:' + edgePort + url,options);
      const responsePromise = once(req,'response');
      req.end(body);
      const [response] = await responsePromise;
      const chunks = []; for await (const chunk of response) chunks.push(chunk);
      const content = Buffer.concat(chunks).toString();
      assert.equal(response.statusCode,status,content);
      return content;
    }
    assert.equal(await request('/'), 'blue');
    let target = backend;
    if (pairedHandler) {
      target = {slotId:erpApiSlot(green.build.id),image:'sha256:'+'4'.repeat(64),manifestSha256:'5'.repeat(64)};
      const host = erpApiService({...target,buildId:green.build.id});
      hosts.add(host);
      const pairedPort = await listen(http.createServer(pairedHandler));
      catalog.append({backend:[{...target,host,port:pairedPort}]});
    }
    const second = await store.promoteErpFrontend(green.build,target,first.publicationSha256);
    assert.equal(await request('/'), 'green');
    assert.equal(await request('/',blue.build.id), 'blue');
    const undo = async () => {
      await store.rollbackErpFrontend(second.publicationSha256);
      assert.equal(await request('/'), 'blue');
    };
    const rotation = await exerciseBackend(request, undo, blue.build.id, green.build.id, {
      edge,store,reader,backend,blue,green,slot,first,second,journals,directory,temp,
    });
    if (!rotation) assert.equal(await request('/',green.build.id), 'green');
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

test('unversioned attendance follows the published API once while browser writes stay pinned',
  {skip:process.platform !== 'linux'}, async () => {
    const seen = [];
    const punches = '/api/attendance-device/connector/terminal_1/punches';
    const headers = {authorization:'Bearer '+'a'.repeat(64)};
    const handler = role => async (req,res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const build = req.headers['x-deployment-id'];
      seen.push([role,build,req.url,Buffer.concat(chunks).toString(),req.headers.authorization]);
      res.end(role);
    };
    await exerciseCutover(handler('blue'), async (request,undo,blue,green) => {
      const body = '{"punches":[]}';
      assert.equal(await request('/api/health'),'green');
      assert.equal(await request(punches,undefined,body,200,headers),'green');
      assert.equal(await request(punches,blue,body,200,headers),'blue');
      await undo();
      assert.equal(await request(punches,undefined,body,200,headers),'blue');
      assert.equal(await request(punches,green,body,200,headers),'green');
      assert.deepEqual(seen,[
        ['green',green,'/api/health','',undefined],
        ['green',green,punches,body,headers.authorization],
        ['blue',blue,punches,body,headers.authorization],
        ['blue',blue,punches,body,headers.authorization],
        ['green',green,punches,body,headers.authorization],
      ]);
    },handler('green'));
  });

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

test('three physical slots rotate repeatedly after native expiry while preserving rollback and legacy attribution', {
  skip: process.platform !== 'linux',
}, async () => {
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  try {
    const punches='/api/attendance-device/connector/terminal_1/punches';
    const credentials={authorization:'Bearer '+'a'.repeat(64)};
    const heartbeat=JSON.stringify({punches:[],readOk:false,pendingCount:0});
    const batch=JSON.stringify({punches:[{deviceCode:'QA',occurredAt:'2026-12-23T06:00:00Z',verifyMode:1,inOutRaw:255}],readOk:true,pendingCount:1});
    await exerciseCutover(async (req,res) => {
      if(req.url===punches) {
        assert.equal(req.headers.authorization,credentials.authorization);
        const chunks=[]; for await(const chunk of req) chunks.push(chunk);
        return res.end(JSON.stringify([req.headers['x-deployment-id'],Buffer.concat(chunks).toString()]));
      }
      res.end('backend');
    }, async (request,_,blueId,greenId,{
      store,reader,edge,backend,blue:blueActor,green:greenActor,slot,first,second,journals,directory,temp,
    }) => {
      const blue = blueActor.build, green = greenActor.build;
      const channel = await listenForErpRetirementProof({edge,journalDirectory:temp});
      try {
      const grants = openNativeErpRetirementChannel({journalDirectory:temp,edgePid:process.pid,
        edgeSocketPath:path.join(temp,'retirement.sock')});
      const retire = (ids,publication) => store.retireExpiredErpFrontends(ids,publication.publicationSha256,grants);
      await assert.rejects(retire([blueId],second),/ROLLBACK_BUILD_PROTECTED/);
      assert.deepEqual(erpFrontendRotationPlan(await reader.readPublication()),{service:'frontend-staging',retire:null});
      const stagingActor = await slot('staging','4');
      const staging = stagingActor.build;
      const third = await store.promoteErpFrontend(staging,backend,second.publicationSha256);
      const state = path.join(temp,'.deploy-state');
      await fs.writeFile(path.join(state,'erp-blue-green/adopted.json'),'{}',{mode:0o400});
      const pack = async (build, predecessor) => {
        const archive = Buffer.alloc(2048,42);
        const commit = 'a'.repeat(40), sourceHash = 'b'.repeat(64);
        const graph = config => ({config,index:'sha256:'+'c'.repeat(64),platform:'sha256:'+'d'.repeat(64),
          rootfsDiffIds:['sha256:'+'e'.repeat(64)],archiveSha256:sha(archive),archiveBytes:archive.length});
        const browser = {id:build.id,nativeBuildId:build.id,manifestSha256:build.manifestSha256};
        const raw = Buffer.from(JSON.stringify({format:'sabalan-qualified-erp-artifacts/v1', commit, tree:'a'.repeat(40),
          sourceHash,operations:sourceHash,browserId:build.id,recoveryPostgres:backend.image,postgresRef:'postgres@'+backend.image,
          images:{backend:{archiveGraph:graph(backend.image),browser:null,uncompressedBytes:2048},
            frontend:{archiveGraph:graph(build.image),browser,uncompressedBytes:2048}}}));
        const pin = sha(raw);
        const bundle = path.join(state,'qualified-erp-'+pin);
        await fs.mkdir(bundle,{mode:0o700});
        await fs.writeFile(path.join(bundle,'release.json'),raw,{mode:0o400});
        const archiveFile = path.join(bundle,'frontend.tar');
        await fs.writeFile(archiveFile,archive,{mode:0o400});
        await fs.writeFile(path.join(bundle,'online-publication-'+predecessor+'.json'),JSON.stringify({
          format:'sabalan-qualified-erp-online-publication/v1',manifestSha256:pin,predecessor,imageStore:'classic',
          image:build.image, buildId:build.id,
        }),{mode:0o400});
        return {pin,archiveFile,native:{Id:build.image,Os:'linux',Architecture:'amd64',RootFS:{Layers:graph(build.image).rootfsDiffIds},
          RepoTags:['sabalanerp-frontend:qualified-'+build.id], Config:{Labels:{'io.sabalan.performance.source-commit':commit,
            'io.sabalan.performance.source-hash':sourceHash,'io.sabalan.browser.build-id':build.id}}}};
      };
      const greenPack = await pack(green,first.publicationSha256);
      const stagingPack = await pack(staging,second.publicationSha256);
      let images = [greenPack.native,stagingPack.native], containers = [], extraHolds = [];
      const references = {repository:temp,project:'sabalanerp'};
      const snapshot = async () => ({nativeImages:images,qualified:await inspectQualifiedRetention({
        ...references, journalRoots:[state], journals:[], documents:[], containers, images,
        protectedImages:[...await readBrowserServingImages({...references,containers}),...extraHolds],
      })});
      assert.deepEqual((await snapshot()).qualified.eligible,[]);
      assert.equal(erpFrontendRotationPlan(await reader.readPublication()),null);
      await assert.rejects(retire([blueId],third),/BUILD_NOT_EXPIRED/);
      assert.equal(await request('/',blueId),'blue');
      assert.equal(await request('/',undefined,undefined,200,{rsc:'1'}),'blue');
      now += BROWSER_SUPPORT_MS + 61000;
      const checkReader=async current=>{
        assert.equal(await request('/api/health'),'backend');
        for (const payload of [heartbeat,batch]) {
          assert.deepEqual(JSON.parse(await request(punches,undefined,payload,200,credentials)),[current,payload]);
        }
      };
      await checkReader(staging.id);
      await request('/api/health',blueId,undefined,409);
      await request(punches,undefined,'{}',409,{authorization:'Bearer malformed'});
      await request(punches,blueId,'{}',409,credentials);
      await request(punches,undefined,'{}',409);
      await request(punches,undefined,undefined,409,credentials);
      await request('/api/health',undefined,'{}',409,credentials);
      for(const target of [punches+'?extra=1',punches+'/','/api/attendance-device/terminals']) {
        await request(target,undefined,'{}',409,credentials);
      }
      const eligible = erpFrontendRotationPlan(await reader.readPublication());
      assert.equal(eligible.service,'frontend');
      assert.equal(eligible.retire.id,blueId);
      await assert.rejects(retire([blueId],first),/PREDECESSOR_CHANGED/);
      await assert.rejects(retire([greenId],third),/ROLLBACK_BUILD_PROTECTED/);
      await assert.rejects(retire([staging.id],third),/CURRENT_BUILD_PROTECTED/);
      assert.throws(()=>openNativeErpRetirementChannel({journalDirectory:temp,edgePid:process.ppid,
        edgeSocketPath:path.join(temp,'retirement.sock')}),/ERP_EDGE_RETIREMENT_PEER_UNPROVEN/);
      const currentPublication = await reader.readPublication();
      const intent = await journals.api.begin({registryIdentity:currentPublication.registryIdentity,generation:3,
        buildId:blueId,slotId:backend.slotId,image:backend.image,manifestSha256:backend.manifestSha256,method:'POST'});
      await assert.rejects(retire([blueId],third),error=>error.code==='COMMON_EDGE_BUILD_PENDING'&&error.counts.api===1);
      await journals.api.complete(intent,'UPSTREAM_ENDED');
      const withoutBlue = await retire([blueId],third);
      await checkReader(staging.id);
      assert.equal(await request('/'),'staging');
      assert.equal(await request('/api/ready'),'backend');
      assert.equal(JSON.parse(await request('/api/ready',undefined,'draft',409)).error,'API_LEGACY_MANUAL_SAVE_REQUIRED');
      assert.equal(JSON.parse(await request('/api/write',undefined,'draft',409)).error,'API_LEGACY_MANUAL_SAVE_REQUIRED');
      assert.equal(JSON.parse(await request('/',undefined,undefined,409,{rsc:'1'})).error,'API_LEGACY_MANUAL_SAVE_REQUIRED');
      assert.equal(JSON.parse(await request('/',blueId,undefined,409)).error,'API_LEGACY_MANUAL_SAVE_REQUIRED');
      assert.equal((await reader.read()).legacy.erp,blueId);
      assert.deepEqual((await reader.read()).builds.map(build => build.id),[greenId,staging.id]);
      const edgeReference = {Config:{Labels:{'com.docker.compose.project':'sabalanerp'}},
        Mounts:[{Destination:'/run/sabalan-erp-publications',Source:directory}]};
      const protectedImages = await readBrowserServingImages({repository:temp,project:'sabalanerp',containers:[edgeReference]});
      assert.deepEqual(protectedImages.sort(),[green.image,staging.image,backend.image].sort());
      const inventory = {project:'sabalanerp',evidenceComplete:true,now,protectedImages,protectedContainers:[],containers:[],
        images:[blue,green,staging].map(build=>({id:build.image,project:'sabalanerp',service:'frontend',createdAt:'2020-01-01'}))};
      assert.deepEqual(planStorageCleanup(inventory).images,[blue.image]);
      assert.deepEqual(planStorageCleanup({...inventory,protectedImages:[...protectedImages,blue.image]}).images,[]);
      assert.deepEqual(planStorageCleanup({...inventory,containers:[{id:'foreign',image:blue.image,project:'foreign',state:'exited'}]}).images,[]);
      const incomplete = path.join(directory,'.prepared-12345678-1234-1234-1234-123456789abc.json');
      await fs.writeFile(incomplete,'interrupted');
      await assert.rejects(readBrowserServingImages({repository:temp,project:'sabalanerp',containers:[edgeReference]}),/STORAGE_BROWSER_PUBLICATION_PENDING/);
      await fs.unlink(incomplete);
      await blueActor.close();
      const {build:blueNext} = await slot('blue_next','5','frontend');
      await assert.rejects(store.promoteErpFrontend(blue,backend,withoutBlue.publicationSha256),/BUILD_ALREADY_REGISTERED/);
      await assert.rejects(store.promoteErpFrontend({...blueNext,slotId:blue.slotId},backend,withoutBlue.publicationSha256),/SLOT_ID_REUSED/);
      const rollback = await store.rollbackErpFrontend(withoutBlue.publicationSha256);
      assert.equal(await request('/'),'green');
      await checkReader(green.id);
      const fourth = await store.promoteErpFrontend(blueNext,backend,rollback.publicationSha256);
      assert.equal(await request('/'),'blue_next');
      assert.equal(await request('/',staging.id),'staging');
      now += BROWSER_SUPPORT_MS + 61000;
      await checkReader(blueNext.id);
      const withoutStaging = await retire([staging.id],fourth);
      assert.equal(JSON.parse(await request('/api/write',staging.id,'draft',409)).error,'API_BUILD_REFRESH_REQUIRED');
      await stagingActor.close();
      const {build:stagingNext} = await slot('staging_next','6','frontend-staging');
      const fifth = await store.promoteErpFrontend(stagingNext,backend,withoutStaging.publicationSha256);
      const withoutGreen = await retire([green.id],fifth);
      await greenActor.close();
      assert.equal(await request('/'),'staging_next');
      await checkReader(stagingNext.id);
      assert.deepEqual((await snapshot()).qualified.eligible.map(task=>task.release.pin).sort(),[greenPack.pin,stagingPack.pin].sort());
      extraHolds = [green.image];
      containers = [{Image:staging.image,Config:{Labels:{'com.docker.compose.project':'foreign'}}}];
      assert.deepEqual((await snapshot()).qualified.eligible,[]);
      extraHolds = [];
      containers = [];
      const active = path.join(state,'active-deployment-session.json');
      await fs.writeFile(active,'{}');
      assert.deepEqual((await snapshot()).qualified.eligible,[]);
      await fs.unlink(active);
      greenPack.native.RepoTags.push('foreign:keep');
      assert.deepEqual((await snapshot()).qualified.eligible.map(task=>task.release.pin),[stagingPack.pin]);
      greenPack.native.RepoTags.pop();
      const retireArtifact = task => retireQualifiedRole(task,{snapshot,assertLock:async()=>{},
        removeTag:async tag=>{
          images = images.filter(row=>!row.RepoTags.includes(tag));
          throw Error('interrupted after the image removal');
        }});
      const task = (await snapshot()).qualified.eligible.find(task=>task.release.pin===greenPack.pin);
      await assert.rejects(retireArtifact(task),/interrupted after the image removal/);
      await fs.stat(greenPack.archiveFile);
      await retireArtifact(task);
      await assert.rejects(fs.stat(greenPack.archiveFile),{code:'ENOENT'});
      await fs.stat(stagingPack.archiveFile);
      assert.deepEqual((await reader.read()).builds.map(build => build.id),[blueNext.id,stagingNext.id]);
      await store.rollbackErpFrontend(withoutGreen.publicationSha256);
      assert.equal(await request('/'),'blue_next');
      return true;
      } finally {await channel.close();}
    });
  } finally {Date.now = originalNow;}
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
