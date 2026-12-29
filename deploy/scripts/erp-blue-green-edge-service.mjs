import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {isIP} from 'node:net';
import {createHash, randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {resendTerminalAck} from './socket-release-proxy.mjs';
import {apiRoutingSnapshot,compileApiRoutingRegistry} from './api-release-routing.mjs';
import {BrowserOperationJournal} from './browser-operation-journal.mjs';
import {ERP_ROUTING_FORMAT,erpApiService,erpApiSlot} from './browser-release-routing.mjs';
import {BrowserRoutingStore} from './browser-routing-store.mjs';
import {createCommonReleaseEdge} from './common-release-edge.mjs';
import {createReleaseEndpointCatalog} from './release-endpoint-catalog.mjs';
import {createOriginalIngressTrust} from './release-forwarding.mjs';
import {erpFrontendService} from './erp-frontend-slots.mjs';
import {listenForErpRetirementProof} from './erp-edge-retirement-channel.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');

// Single native writer. Each live receipt already occupies one of the
// proxy's bounded reservations until its ACK and the unlink are durable.
async function openTerminalAcks(parent,journal,publication) {
  const directory=path.join(parent,'terminal-acks');
  const check=(condition)=>assert.ok(condition,'ERP_EDGE_ACK_UNPROVEN');
  const sync=async dir=>{
    const handle=await fs.open(dir,'r');
    try{await handle.sync();}finally{await handle.close();}
  };
  const root=await fs.lstat(parent);
  check(root.isDirectory() && root.uid===process.getuid() && !(root.mode&0o022));
  try{await fs.mkdir(directory,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
  const original=await fs.lstat(directory);
  async function verify(){
    const stat=await fs.lstat(directory);
    check(stat.isDirectory() && stat.uid===process.getuid() && !(stat.mode&0o077)
      && stat.dev===original.dev && stat.ino===original.ino && await fs.realpath(directory)===directory);
  }
  await verify();await sync(parent);
  async function retire(file,bytes){
    await verify();
    check(await fs.readFile(file,'utf8')===bytes);
    await fs.unlink(file);await sync(directory);
  }
  const names=await fs.readdir(directory);
  check(names.length<=1024);
  const queued=[],ids=new Set();
  const registry=publication && compileApiRoutingRegistry(publication.browser,publication.api);
  for(const name of names){
    check(/^[a-f0-9]{64}$/.test(name));
    const file=path.join(directory,name),stat=await fs.lstat(file);
    check(stat.isFile() && stat.nlink===1 && stat.uid===process.getuid() && !(stat.mode&0o077) && stat.size<=512);
    const bytes=await fs.readFile(file,'utf8');
    check(digest(bytes)===name && /^[a-f0-9]{32}(:[a-f0-9]{64}){3}$/.test(bytes));
    const [id,hash,key,token]=bytes.split(':');
    check(!ids.has(id));ids.add(id);
    const intent=await journal.persistEndedEvidence(id,hash);
    const binding=registry?.bindings[intent.buildId];
    check(binding && binding.slotId===erpApiSlot(intent.buildId) && intent.method==='GET'
      && binding.slotId===intent.slotId && binding.image===intent.image && binding.manifestSha256===intent.manifestSha256);
    queued.push(async()=>{
      await resendTerminalAck({host:erpApiService(binding),port:5000},binding.buildId,key,token);
      await retire(file,bytes);
    });
  }
  // Validate the entire inventory before issuing even one private control request.
  for(const send of queued)await send();
  return {
    async assertEmpty(){await verify();check(!(await fs.readdir(directory)).length);},
    async stage(id,hash,{key,token}){
      await verify();
      const bytes=[id,hash,key,token].join(':');
      check(/^[a-f0-9]{32}(:[a-f0-9]{64}){3}$/.test(bytes));
      const file=path.join(directory,digest(bytes)),handle=await fs.open(file,'wx',0o600);
      try{await handle.writeFile(bytes);await handle.sync();}finally{await handle.close();}
      await sync(directory);await verify();
      return ()=>retire(file,bytes);
    }
  };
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
  await journals.socket.bindRetainedSockets(routingDirectory);
  const pending = await Promise.all([journals.ui.pending(),journals.api.pending()]);
  assert.ok(pending.every(batch=>batch.length===0),'ERP_EDGE_PENDING_WORK');
  await journals.socket.socketAdmissionHolds();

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
    return {...apiRoutingSnapshot(head.registry),publicationSha256:head.publicationSha256,rollbackBuildId:head.rollbackBuildId};
  }
  let publication;
  try {publication=await snapshot();}
  catch(error) {if (!allowUnpublished || error.code !== 'BROWSER_ROUTING_NOT_PUBLISHED') throw error;}
  const terminalAcks=await openTerminalAcks(journalDirectory,journals.socket,publication);
  const allowed = socket => socket.remoteAddress?.replace(/^::ffff:/,'') === ingressAddress;
  return createCommonReleaseEdge({loadSnapshot:snapshot,endpointCatalog:catalog.catalog,ingressTrust:ingress.trust,
    resolveUiEndpoint:selection=>({host:erpFrontendService(selection.slotId,selection.buildId),port:3000,image:selection.image}),
    applicationsByHost:{[domain]:'erp'},journals,terminalAcks,allowIngress:request => allowed(request.socket),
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
