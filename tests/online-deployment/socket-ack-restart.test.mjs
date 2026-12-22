import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash,createHmac} from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {BrowserRoutingStore,BrowserRoutingPublicationLock} from '../../deploy/scripts/browser-routing-store.mjs';
import {erpApiSlot,erpApiService} from '../../deploy/scripts/browser-release-routing.mjs';
import {readDurableErpEdge} from '../../deploy/scripts/erp-blue-green-edge-service.mjs';

const host='127.0.0.1',domain='erp.test.invalid',buildId='erp_blue';
const backend={slotId:erpApiSlot(buildId),image:'sha256:'+'a'.repeat(64),manifestSha256:'b'.repeat(64)};
async function publish(root,routingDirectory,binding=backend){
  fs.mkdirSync(routingDirectory,{mode:0o700});
  const file=path.join(root,'publication.lock'),descriptor=fs.openSync(file,'a+',0o600);
  try{
    execFileSync('flock',['-nx','3'],{stdio:['ignore','ignore','pipe',descriptor]});
    const stat=fs.fstatSync(descriptor,{bigint:true});
    const lock=new BrowserRoutingPublicationLock({file,descriptor,
      identity:{device:String(stat.dev),inode:String(stat.ino),ownerUid:process.getuid()}});
    await new BrowserRoutingStore({directory:routingDirectory,publicationLock:lock,assertReleaseOwnership:()=>lock.assertOwned()})
      .bootstrapErpFrontend({...backend,id:buildId,slotId:'frontend_blue',application:'erp',
        assets:[],actionIds:[],retiredAt:null,supportUntil:null},binding);
  }finally{fs.closeSync(descriptor);}
}

async function crash(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ack-restart-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const journalDirectory=path.join(root,'journals'),routingDirectory=path.join(root,'publication');
  for(const name of ['ui','api','socket'])fs.mkdirSync(path.join(journalDirectory,name),{mode:0o700,recursive:true});
  await publish(root,routingDirectory);
  const config={journalDirectory,routingDirectory,domain,ingressAddress:host};
  let secret,id,opens=0,acks=0;
  const proof=purpose=>createHmac('sha256',secret).update([purpose,id,buildId].join(':')).digest('hex');
  const upstream=http.createServer((req,res)=>{
    if(req.url.startsWith('/socket.io/')){
      opens++;secret=req.headers['x-sabalan-terminal'];id=req.headers['x-sabalan-proxy-operation-id'];
      return res.writeHead(200,{'x-sabalan-terminal':proof('accepted'),'x-sabalan-terminal-ack':'v1'}).end('0{"sid":"sample"}');
    }
    assert.equal(req.headers['x-sabalan-terminal'],createHash('sha256').update(secret).digest('hex'));
    if(req.url==='/_sabalan/realtime-terminal')return res.end(proof('ended'));
    assert.equal(req.url,'/_sabalan/realtime-terminal/ack');
    assert.equal(req.method,'POST');
    assert.equal(req.headers['x-sabalan-terminal-ack'],proof('ack'));
    acks++;res.writeHead(204).end();
  });
  upstream.listen(0,host);await once(upstream,'listening');
  const previous=http.globalAgent;
  http.globalAgent=new http.Agent({keepAlive:false});
  http.globalAgent.createConnection=options=>{
    assert.equal(options.host,erpApiService({...backend,buildId}));
    assert.equal(options.port,5000);
    return net.connect(upstream.address().port,host);
  };
  t.after(()=>{http.globalAgent.destroy();http.globalAgent=previous;upstream.close();});
  const child=spawn(process.execPath,['--input-type=module','-e',`
    import http from 'node:http';
    import net from 'node:net';
    import {readDurableErpEdge} from '${new URL('../../deploy/scripts/erp-blue-green-edge-service.mjs',import.meta.url)}';
    const edge=await readDurableErpEdge(${JSON.stringify(config)});
    http.globalAgent.createConnection=()=>net.connect(${upstream.address().port},'127.0.0.1');
    const send=http.request;
    http.request=(options,...rest)=>{
      if(options.path==='/_sabalan/realtime-terminal/ack')process.exit(42);
      return send(options,...rest);
    };
    edge.server.listen(0,'127.0.0.1',()=>http.get({host:'127.0.0.1',port:edge.server.address().port,agent:false,
      path:'/socket.io/?EIO=4&transport=polling',headers:{host:'erp.test.invalid','x-forwarded-proto':'https','x-forwarded-for':'127.0.0.1'}},
      res=>res.resume()));
  `],{stdio:'inherit',timeout:6000});
  assert.deepEqual(await once(child,'exit'),[42,null]);
  assert.equal(acks,0);
  return {root,config,id,secret,counts:()=>[opens,acks],restart:()=>readDurableErpEdge(config)};
}

test('native edge dies before sending ACK and restarts twice without client replay',{skip:process.platform!=='linux'},async t=>{
  const {restart,counts}=await crash(t);
  await restart();await restart();
  assert.deepEqual(counts(),[1,1]);
});

test('restart requires an unchanged ended operation, durable completion and current owner',{skip:process.platform!=='linux'},async t=>{
  const {root,config,restart,counts,id,secret}=await crash(t);
  const outbox=path.join(config.journalDirectory,'terminal-acks');
  const [name]=fs.readdirSync(outbox),file=path.join(outbox,name);
  const bytes=fs.readFileSync(file,'utf8');
  assert.ok(!bytes.includes(secret));
  const intent=path.join(config.journalDirectory,'socket',id+'.intent.json');
  const completion=path.join(config.journalDirectory,'socket',id+'.complete.json');
  const original=fs.readFileSync(completion,'utf8'),record=JSON.parse(original);
  fs.unlinkSync(completion);
  await assert.rejects(restart(),/PENDING_WORK/);
  fs.writeFileSync(completion,JSON.stringify({...record,outcome:'NOT_FORWARDED'}),{mode:0o600});
  await assert.rejects(restart(),/COMPLETION_CONFLICT/);
  const raw=fs.readFileSync(intent,'utf8');
  fs.appendFileSync(intent,' ');
  const intentSha256=createHash('sha256').update(raw+' ').digest('hex');
  fs.writeFileSync(completion,JSON.stringify({...record,intentSha256}));
  await assert.rejects(restart(),/INTENT_CHANGED/);
  fs.writeFileSync(intent,raw);
  fs.writeFileSync(completion,original);
  const changed=path.join(root,'changed');
  await publish(root,changed,{...backend,image:'sha256:'+'c'.repeat(64)});
  await assert.rejects(readDurableErpEdge({...config,routingDirectory:changed}),/ACK_UNPROVEN/);
  const open=fs.promises.open;
  fs.promises.open=async(...args)=>{
    const handle=await open(...args);
    if(args[0]===completion)handle.sync=async()=>{throw Error('disk failure');};
    return handle;
  };
  try{await assert.rejects(restart(),/disk failure/);}finally{fs.promises.open=open;}
  assert.deepEqual(counts(),[1,0]);
  assert.equal(fs.readFileSync(file,'utf8'),bytes);
  await restart();
  assert.deepEqual(counts(),[1,1]);
});
