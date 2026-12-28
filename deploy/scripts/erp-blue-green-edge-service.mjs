import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {isIP} from 'node:net';
import {createHash, randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {apiRoutingSnapshot} from './api-release-routing.mjs';
import {BrowserOperationJournal} from './browser-operation-journal.mjs';
import {ERP_ROUTING_FORMAT,erpApiService} from './browser-release-routing.mjs';
import {BrowserRoutingStore} from './browser-routing-store.mjs';
import {createCommonReleaseEdge} from './common-release-edge.mjs';
import {createReleaseEndpointCatalog} from './release-endpoint-catalog.mjs';
import {createOriginalIngressTrust} from './release-forwarding.mjs';
import {erpFrontendService} from './erp-frontend-slots.mjs';
import {listenForErpRetirementProof} from './erp-edge-retirement-channel.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');

// A stopped transport is not proof of a business outcome. Keep each intent
// visible to admission and retirement forever, with the original controller's
// independently pinned physical closure receipt. Never synthesize a completion.
async function assertRetainedSockets(routingDirectory,journalDirectory,pending) {
  const name='transport-hold-deploy-20261228T164831Z-259d24e4a028c1e3-release.json';
  const file=path.join(journalDirectory,name);
  const stat=await fs.lstat(file).catch(error=>{if(error.code!=='ENOENT')throw error;});
  if(!stat){
    assert.ok(pending.every(batch=>batch.length===0),'ERP_EDGE_PENDING_WORK');
    return;
  }
  assert.ok(stat.isFile() && stat.uid===0 && stat.nlink===1 && (stat.mode&0o777)===0o400
    && stat.size===1107 && await fs.realpath(file)===file,'ERP_EDGE_INVALID_HOLD');
  const raw=await fs.readFile(file);
  assert.equal(digest(raw),'852a733038102e737b5890f18d3f2df9337de3a550454e3fd0796cca14e3f063');
  const receipt=JSON.parse(raw);
  assert.equal(digest(await fs.readFile(path.join(routingDirectory,'published-00000001.json'))),receipt.head);
  assert.equal(receipt.transport.quiet,true);
  assert.equal(receipt.retirementAllowed,false);
  assert.equal(receipt.businessOutcome,'UNKNOWN');
  const [ui,api,socket]=pending;
  assert.ok(!ui.length && !api.length && socket.length===receipt.holds.length,'ERP_EDGE_PENDING_WORK');
  for(const entry of receipt.holds){
    const row=socket.find(item=>item.id===entry.id);
    assert.ok(row && row.method==='GET' && row.generation===1 && row.slotId==='backend_single','ERP_EDGE_PENDING_WORK');
    const intent=await fs.readFile(path.join(journalDirectory,'socket',entry.id+'.intent.json'));
    assert.equal(digest(intent),entry.sha256);
    assert.deepEqual(JSON.parse(intent),row);
  }
}

/** Prepare a native reader from the durable publication and existing journals.
 * It can only listen on a private interface chosen by the system service. */
export async function readDurableErpEdge({routingDirectory, journalDirectory, domain, ingressAddress, allowUnpublished=false}) {
  assert.ok(process.platform === 'linux', 'ERP_EDGE_NATIVE_HOST_REQUIRED');
  assert.match(domain, /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9]+$/, 'ERP_EDGE_ERP_ORIGIN_REQUIRED');
  assert.equal(isIP(ingressAddress), 4, 'ERP_EDGE_FIXED_INGRESS_REQUIRED');
  const registry = new BrowserRoutingStore({directory:routingDirectory});
  const catalog = createReleaseEndpointCatalog();
  const ingress = createOriginalIngressTrust();
  ingress.append([ingressAddress]);
  const instance = randomBytes(32).toString('hex');
  const journals = Object.fromEntries(['ui','api','socket'].map(kind => [kind,new BrowserOperationJournal({
    directory:path.join(journalDirectory,kind), instanceId:digest(instance + ':' + kind),
  })]));
  await Promise.all(Object.values(journals).map(journal => journal.initialize()));
  // Restarting cannot make unknown writes or surviving transport work disappear.
  const pending = await Promise.all(Object.values(journals).map(journal => journal.pending()));
  await assertRetainedSockets(routingDirectory,journalDirectory,pending);

  async function snapshot() {
    let head;
    try {head = await registry.readPublication();}
    catch(error) {
      if (error.code === 'BROWSER_ROUTING_NOT_PUBLISHED') error.status = 503;
      throw error;
    }
    assert.equal(head.registry.format, ERP_ROUTING_FORMAT, 'ERP_EDGE_PUBLICATION_GRAPH_CHANGED');
    const physical = head.registry.builds.map(build=>erpFrontendService(build.slotId,build.id));
    assert.equal(new Set(physical).size,physical.length,'ERP_EDGE_UI_SLOT_REUSED');
    const backend = head.registry.apiBindings.map(binding => {
      return {slotId:binding.slotId, host:erpApiService(binding), port:5000, image:binding.image, manifestSha256:binding.manifestSha256};
    });
    catalog.append({backend});
    return {...apiRoutingSnapshot(head.registry),publicationSha256:head.publicationSha256};
  }
  try {await snapshot();}
  catch(error) {if (!allowUnpublished || error.code !== 'BROWSER_ROUTING_NOT_PUBLISHED') throw error;}
  const allowed = socket => socket.remoteAddress?.replace(/^::ffff:/,'') === ingressAddress;
  return createCommonReleaseEdge({loadSnapshot:snapshot,endpointCatalog:catalog.catalog,ingressTrust:ingress.trust,
    resolveUiEndpoint:selection=>({host:erpFrontendService(selection.slotId,selection.buildId),port:3000,image:selection.image}),
    applicationsByHost:{[domain]:'erp'},journals,allowIngress:request => allowed(request.socket),
    bodyLimit:51 * 1024 ** 2,totalBodyLimit:102 * 1024 ** 2});
}

async function serve() {
  // These are fixed mount points in the private ERP edge service. The
  // publication filesystem is read-only and the durable journals are writable.
  assert.equal(process.argv.length, 2);
  const directory = '/run/sabalan-erp-edge';
  const file = path.join(directory,'ingress.json');
  const stat = await fs.lstat(file);
  assert.ok(stat.isFile() && stat.uid === 0 && stat.nlink === 1 && (stat.mode & 0o777) === 0o400 && stat.size <= 4096
    && await fs.realpath(file) === file, 'ERP_EDGE_INGRESS_FILE_UNPROVEN');
  const {domain, ingressAddress, listenAddress} = JSON.parse(await fs.readFile(file,'utf8'));
  const assigned = Object.values(os.networkInterfaces()).flat().filter(item => !item.internal && item.family === 'IPv4');
  assert.ok(assigned.some(item => item.address === listenAddress) && /^(?:10\.|172\.(?:1[6-9]|2[0-9]|3[01])\.|192\.168\.)/.test(listenAddress),
    'ERP_EDGE_PRIVATE_INTERFACE_REQUIRED');
  const journalDirectory = '/app/erp-edge-journals';
  const edge = await readDurableErpEdge({routingDirectory:'/run/sabalan-erp-publications',journalDirectory,
    domain,ingressAddress,allowUnpublished:true});
  const retirement = await listenForErpRetirementProof({edge,journalDirectory});
  edge.server.listen(3199, listenAddress);
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => {
    edge.beginDrain();
    edge.server.close(async error => {
      if (error) {process.exitCode = 1; return;}
      try {await retirement.close();await edge.assertDrained();} catch {process.exitCode = 1;}
    });
  });
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  serve().catch(error => {console.error(error.message.split('\n')[0]);process.exitCode = 1;});
}
