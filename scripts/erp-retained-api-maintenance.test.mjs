import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {retainedMaintenanceTest,closedPredecessor,retainedWorkerBinding,configuredRetainedWorker} from '../deploy/scripts/erp-api-carrier.mjs';

const image = 'sha256:1c079f5e0b3f12bd410ccb8b2dc267d19426b961394fddd911131497784d6f13';
const service = 'backend-api-eef95fa19bdf392147f29ef40d825e292a10511308981c54';
const id = '54af2b78e0ab4edb2b6c35d831ea25127316a88b17818d10bbb383b4f2361f8c';
const commit = '0607764cfee13baed3ee7638acd966e5e711daaf';

test('closed reader cannot stand in for the worker or a different API lifetime', () => {
  const carrier = {image,service,id,health:'maintenance-closed'};
  assert.ok(closedPredecessor(carrier));
  for (const change of [{image:'sha256:'+'1'.repeat(64)},{id:'a'.repeat(64)},{service:'backend'},{health:'unhealthy'}])
    assert.equal(closedPredecessor({...carrier,...change}),false);
});

test('retained API requires a live Worker, marker and guardian during closure and real readiness after opening', async () => {
  const buildId='erp_dbf58792210205f74ec668f4d7200245';
  const env = {ERP_API_BUILD_ID:buildId,ERP_API_IMAGE:image,BACKEND_RUNTIME_ROLE:'erp-api',APP_COMMIT:commit,ERP_API_EDGE_IPV4:'10.0.0.2'};
  const common = {format:'sabalan-runtime-native/v1',phase:'ACTIVE',clusterIdentifier:'1',
    initialDatabase:{name:'sabalanerp',oid:'123'},connection:{user:'runtime'}};
  const worker=Buffer.from(JSON.stringify({...common,role:'standalone'}));
  const api={...common,role:'erp-api',buildId,commit,edgeAddress:env.ERP_API_EDGE_IPV4,
    workerSha256:createHash('sha256').update(worker).digest('hex'),
    guardian:{pid:1,pidNamespace:'pid1',startTicks:'5',bootId:'boot'},lock:{device:'1',inode:'2'}};
  const releaseId='20261230T112147Z-0000000000000000-release';
  const marker={deploymentId:'deploy-'+releaseId,releaseId,activatedAt:'2026-12-30T11:31:00Z'};
  const stat={isFile:()=>true,uid:0,nlink:1,size:10,mode:0o600};
  function run(status, body, markerValue, change={}) {
    const fs={
      realpathSync:path=>path,
      statSync:()=>({ino:2n,dev:1n}),
      lstatSync(path) {
        if(path.endsWith('maintenance.json')&&!markerValue)throw Object.assign(new Error(),{code:'ENOENT'});
        return path.endsWith('lock')?{...stat,nlink:1n,ino:2n,dev:1n}:stat;
      },
      readlinkSync:()=> 'pid1',
      readFileSync(path) {
        if(path.endsWith('maintenance.json'))return Buffer.from(JSON.stringify(markerValue));
        if(path.endsWith('native.json'))return path.includes('/erp-api/')?Buffer.from(JSON.stringify({...api,...change})):worker;
        if(path.endsWith('/stat'))return '1 (init) '+Array(20).fill('5').join(' ');
        if(path.endsWith('/boot_id'))return 'boot';
        if(path.endsWith('/fdinfo/9'))return 'lock: 1: FLOCK ADVISORY WRITE 1 1:1:2 0 EOF';
        throw new Error('unknown file');
      },
    };
    const modules={'node:fs':fs,'node:crypto':{createHash},'node:assert/strict':assert};
    return new Promise((exit,reject)=>{
      const evaluate=Function('require','process','fetch',retainedMaintenanceTest[3]);
      try {evaluate(key=>modules[key],{env,exit},async()=>({status,json:async()=>body}));}
      catch (error) {reject(error);}
    });
  }
  const closed={ready:false},open={ready:true,runtimeRole:'erp-api'};
  assert.equal(await run(503,closed,marker),0);
  assert.equal(await run(503,closed,undefined),1);
  assert.equal(await run(200,open,marker),1);
  assert.equal(await run(200,open,undefined),0);
  assert.equal(await run(503,closed,marker,{workerSha256:'0'.repeat(64)}),1);
  assert.equal(await run(503,closed,marker,{guardian:{...api.guardian,startTicks:'7'}}),1);
  assert.equal(await run(503,{...closed,reason:'SHUTTING_DOWN'},marker),1);
});

test('only the recovered API may render its authenticated successor Worker', () => {
  const activeClaimSha256 = 'c9c95abaccb69c72e67a8932f8687083283422f9e00b0d0ec0ac02d713e3bc80';
  const configured = '57b9b17193fc38626e1cb9e892663189b6f11e5f9394ff127b225c438a405e7e';
  const worker = '02f6ee323039ae92ba04d24ce4566d616518e524e9471edcc81dc98b8573a707';
  const api = {id,activeClaimSha256};
  const next={id,activeClaimSha256:'ca4a61d898ccb0d6beb0c25ff47aa70b73b08bcf9d753cfe47559d037b2181b4'};
  const replacement='8c2ae1d3e8f7a53eb31844ac4e911b9e42e63837d49c1fb6b46c4d63f2b53171';
  const latest={id,activeClaimSha256:'c46f31403f9f797c143005143faf5b06206260a3dd177d8bf60923fdfeff2983'};
  const active='25aedd46e6bb51936760664321daeb76b1a3c6fb62208dbd054f89c85e16693e';
  const returned={id,activeClaimSha256:'7ddc214657a87af628d34f5463fe57479ce5bdf88d883eb2158fda0733b50285'};
  const live='5b32c65b718c162f4e038db64dcb80917aa6642ff6fbfa860c0e5087f1fc25db';
  assert.equal(retainedWorkerBinding(returned,configured,live),live);
  assert.throws(()=>retainedWorkerBinding(returned,configured,active));
  assert.throws(()=>retainedWorkerBinding(latest,configured,live));
  const recovered={id,activeClaimSha256:'1269c6d9f8874926c7d9df0cc5b6c56ecc12aed96cff7b7e708accdb26504f80'};
  const current='c080603c891e6ca2b7e139b3e0bc2202722ccb52ccc791cc653d8b05c4cc6a3b';
  assert.equal(retainedWorkerBinding(recovered,configured,current),current);
  assert.throws(()=>retainedWorkerBinding(recovered,configured,live));
  assert.throws(()=>retainedWorkerBinding(returned,configured,current));
  const resumed={id,activeClaimSha256:'3a007442a427b9d8f3b0301cc08fbe070140138165ab2f6970c7f16a9e75c8eb'};
  const rebound='65113a49ab0681d2437ab0b2f7f8dd2978608c3a780f7d585ed39616b93bb042';
  assert.equal(retainedWorkerBinding(resumed,configured,rebound),rebound);
  assert.throws(()=>retainedWorkerBinding(resumed,configured,current));
  assert.throws(()=>retainedWorkerBinding(recovered,configured,rebound));
  const restored={id,activeClaimSha256:'2cd7e56069b74bd163061454922b87aa036ecbfe7e85f9b23633da5ace6f74fa'};
  const restored_worker='d9fc2f7cb1ba5adfb0cb63703e6c9bd27725deef7b7807af164fa2d63026db4a';
  assert.equal(retainedWorkerBinding(restored,configured,restored_worker),restored_worker);
  assert.throws(()=>retainedWorkerBinding(restored,configured,rebound));
  assert.throws(()=>retainedWorkerBinding(resumed,configured,restored_worker));
  assert.equal(retainedWorkerBinding(latest,configured,active),active);
  assert.throws(()=>retainedWorkerBinding(latest,configured,replacement));
  assert.throws(()=>retainedWorkerBinding(next,configured,active));
  assert.equal(retainedWorkerBinding(next,configured,replacement),replacement);
  assert.throws(()=>retainedWorkerBinding(next,configured,worker));
  assert.throws(()=>retainedWorkerBinding(api,configured,replacement));
  assert.throws(()=>retainedWorkerBinding({...next,id:'f'.repeat(64)},configured,replacement));
  assert.equal(configuredRetainedWorker(api,worker),configured);
  assert.equal(configuredRetainedWorker({...api,id:'f'.repeat(64)},worker),worker);
  assert.throws(()=>configuredRetainedWorker(api,'e'.repeat(64)));
  assert.equal(retainedWorkerBinding(api,configured,worker),worker);
  const other = 'a'.repeat(64);
  for (const change of [{id:other},{activeClaimSha256:other}])
    assert.throws(()=>retainedWorkerBinding({...api,...change},configured,worker));
  assert.throws(()=>retainedWorkerBinding(api,other,worker));
  assert.throws(()=>retainedWorkerBinding(api,configured,other));
  assert.equal(retainedWorkerBinding({id:other},worker,worker),worker);
});
