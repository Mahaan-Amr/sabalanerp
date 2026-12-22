import {erpApiSlot} from '../../deploy/scripts/browser-release-routing.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import dns from 'node:dns';
import net from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {randomBytes,createHash} from 'node:crypto';
import {createSocketReleaseProxy} from '../../deploy/scripts/socket-release-proxy.mjs';
import {BrowserOperationJournal} from '../../deploy/scripts/browser-operation-journal.mjs';
import {apiRoutingSnapshot} from '../../deploy/scripts/api-release-routing.mjs';
const require=createRequire(new URL('../../backend/package.json',import.meta.url));
const {Server}=require('socket.io'),express=require('express'),{require:load}=require('tsx/cjs/api');
const {RealtimeTerminal}=load('./src/services/realtimeTerminal.ts',require.resolve('./package.json'));
const listen=async server=>{server.listen(0,'127.0.0.1');await once(server,'listening');return server.address().port;};
const until=async fn=>{const end=Date.now()+2500;while(!await fn()){assert.ok(Date.now()<end,'transport still held');await new Promise(r=>setTimeout(r,10));}};
async function setup(t,database={},intercept) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'sabalan-terminal-'));
  const journal=new BrowserOperationJournal({directory:root,instanceId:randomBytes(32).toString('hex')});await journal.initialize();
  const original=http.globalAgent;
  http.globalAgent=new http.Agent({keepAlive:false,lookup:(host,options,done)=>dns.lookup(host==='backend-owned'?'127.0.0.1':host,options,done)});
  const app=express(),upstream=http.createServer(app),io=new Server(upstream,{pingInterval:100,pingTimeout:150});
  const buildId='erp_budget_producer_a';
  const receipts=await fs.mkdtemp(path.join(os.tmpdir(),'sabalan-receipts-'));
  await fs.mkdir(path.join(receipts,createHash('sha256').update(buildId).digest('hex')),{mode:0o700});
  const lifecycle=new RealtimeTerminal(buildId,receipts,database.capacity);
  if(intercept)app.use('/_sabalan/realtime-terminal',intercept);
  lifecycle.install(app,io,req=>req.socket.remoteAddress==='127.0.0.1');
  io.use((socket,next)=>lifecycle.run(socket.conn,async()=>database.auth?.()).then(()=>next(),next));
  const port=await listen(upstream),image='sha256:'+'a'.repeat(64),hash='b'.repeat(64);
  const snapshot=apiRoutingSnapshot({format:'sabalan-browser-routing/v2',generation:1,current:{erp:buildId,inquiry:'inquiry_budget_a'},
    legacy:{erp:buildId,inquiry:null},builds:[{id:buildId,application:'erp',slotId:'frontend_budget_a',image,manifestSha256:hash,
      assets:[],actionIds:[],retiredAt:null,supportUntil:null},{id:'inquiry_budget_a',application:'inquiry',slotId:'inquiry_budget_a',image,
      manifestSha256:hash,assets:[],actionIds:[],retiredAt:null,supportUntil:null}],
    apiBindings:[{buildId,browserManifestSha256:hash,slotId:erpApiSlot(buildId),image,manifestSha256:hash}]});
  const edge=createSocketReleaseProxy({loadSnapshot:async()=>snapshot,slotEndpoints:[{slotId:erpApiSlot(buildId),host:'backend-owned',port,image,manifestSha256:hash}],
    applicationsByHost:{'erp.budget.invalid':'erp'},operationJournal:journal,
    admission:{begin(){},select(){},beginClose(id){assert.equal(id,buildId);},hold(){return ()=>{};},finish(){},unknown(){}}});
  const edgePort=await listen(edge.server);
  t.after(async()=>{
    io.close();upstream.closeAllConnections();edge.server.close();http.globalAgent.destroy();http.globalAgent=original;
    await fs.rm(receipts,{recursive:true,force:true});
    await fs.rm(root,{recursive:true,force:true});
  });
  const headers={host:'erp.budget.invalid',cookie:'sabalan_session=test','x-sabalan-terminal':'forged','x-sabalan-terminal-ack':'forged'};
  const poll=(sid='',body)=>new Promise((resolve,reject)=>{
    const req=http.request({hostname:'127.0.0.1',port:edgePort,path:'/socket.io/?EIO=4&transport=polling'+(sid?'&sid='+sid:''),
      method:body===undefined?'GET':'POST',agent:false,headers},res=>{
      const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.once('end',()=>resolve({status:res.statusCode,
        headers:res.headers,text:Buffer.concat(chunks).toString()}));res.once('error',reject);
    });req.once('error',reject);req.end(body);
  });
  const drained=async()=>{edge.beginDrain();await until(()=>edge.status().reservedConnections===0);await edge.assertDrained();};
  return {io,buildId,receipts,edge,edgePort,headers,journal,poll,drained};
}
test('abandoned polling handshake releases capacity only after original Engine.IO closes',async t=>{
  const {io,journal,poll,drained}=await setup(t);
  const closed=once(io.engine,'connection').then(([conn])=>once(conn,'close'));
  const transport=once(io.engine,'connection').then(([conn])=>once(conn.transport,'close'));
  const open=await poll();assert.equal(open.status,200);assert.equal(open.headers['x-sabalan-terminal'],undefined);
  assert.equal(open.headers['x-sabalan-terminal-ack'],undefined);
  assert.equal((await journal.pending()).length,1);
  assert.equal((await closed)[0],'ping timeout');
  await new Promise(resolve=>setTimeout(resolve,80));
  assert.equal((await journal.pending()).length,1);
  await transport;await drained();
});

test('abrupt websocket loss waits for the real authorization work on that connection',async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  const {io,edgePort,headers,journal,drained}=await setup(t,{auth:()=>{entered.resolve();return release.promise;}});
  const WebSocket=require('ws');
  const closed=once(io.engine,'connection').then(([conn])=>once(conn,'close'));
  const client=new WebSocket('ws://127.0.0.1:'+edgePort+'/socket.io/?EIO=4&transport=websocket',{headers});
  const [open]=await once(client,'message');assert.equal(open.toString()[0],'0');
  client.send('40');await entered.promise;
  client.terminate();await closed;
  assert.equal((await journal.pending()).length,1);
  release.resolve();await drained();
});

async function probeUpgrade({io,poll,edgePort,headers}) {
  const opening=once(io.engine,'connection');
  const {sid}=JSON.parse((await poll()).text.slice(1)),[connection]=await opening;
  const WebSocket=require('ws');
  const client=new WebSocket('ws://127.0.0.1:'+edgePort+'/socket.io/?EIO=4&transport=websocket&sid='+sid,{headers});
  await once(client,'open');
  client.send('2probe');
  const [pong]=await once(client,'message');assert.equal(pong.toString(),'3probe');
  return {sid,client,connection};
}

test('fenced close after lost probe before packet 5 keeps both intents until authorization ends',async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  const fixture=await setup(t,{auth:()=>{entered.resolve();return release.promise;}});
  const {edge,buildId,journal,poll,drained}=fixture;
  const {sid,client,connection}=await probeUpgrade(fixture);
  assert.equal((await edge.closeFencedPollingSessions([buildId])).skippedWebSocket,1);
  client.terminate();await once(client,'close');
  await until(()=>!connection.upgrading);
  assert.equal((await poll(sid,'40')).text,'ok');await entered.promise;
  await until(()=>edge.status().active===1);
  const original=await journal.pending();
  assert.equal(original.length,2);
  const closed=once(connection,'close');
  const retiring=edge.closeFencedPollingSessions([buildId]);
  assert.equal(await Promise.race([closed.then(([reason])=>reason),retiring.then(()=>'skipped')]),'transport close');
  await until(async()=>(await journal.pending()).length===2);
  assert.deepEqual(await journal.pending(),original);
  release.resolve();
  assert.equal((await retiring).closed,1);
  await drained();
});

test('a forged polling confirmation cannot authorize a fenced close after lost probe',async t=>{
  let queries=0;
  const fixture=await setup(t,{},(req,res,next)=>{
    if(req.path!=='/polling')return next();
    queries++;
    assert.equal(req.headers.cookie,undefined);
    res.end('0'.repeat(64));
  });
  const {edge,buildId,journal,poll,drained}=fixture;
  const {sid,client,connection}=await probeUpgrade(fixture);
  client.terminate();await once(client,'close');
  await until(()=>!connection.upgrading);
  assert.equal((await poll(sid,'3')).text,'ok');
  await until(()=>edge.status().active===1);
  assert.equal((await edge.closeFencedPollingSessions([buildId])).skippedWebSocket,1);
  assert.equal(queries,1);
  assert.equal((await journal.pending()).length,2);
  assert.equal((await poll(sid,'1')).text,'ok');
  await drained();
});

test('a polling upgrade that vanishes must retire both owned intents',async t=>{
  const fixture=await setup(t);
  const {edge,buildId,journal,drained}=fixture;
  const {client,connection}=await probeUpgrade(fixture);
  const upgraded=once(connection,'upgrade');
  client.send('5');
  await upgraded;
  assert.equal((await edge.closeFencedPollingSessions([buildId])).skippedWebSocket,1);
  assert.equal((await journal.pending()).length,2);
  client.terminate();await drained();
});

test('lost private acknowledgement can be read again without replaying socket traffic',async t=>{
  let reads=0;
  const {poll,drained}=await setup(t,{},(req,res,next)=>{
    if(req.method!=='GET')return next();
    if(++reads===1)req.socket.destroy();else next();
  });
  const {sid}=JSON.parse((await poll()).text.slice(1));
  assert.equal((await poll(sid,'1')).text,'ok');
  await drained();assert.equal(reads,2);
});
test('a forged terminal response cannot release an initial polling intent',async t=>{
  const {poll,edge,journal}=await setup(t,{},(req,res)=>res.end('0'.repeat(64)));
  const open=await poll();assert.equal(open.status,200);
  await until(()=>edge.status().unresolved===1);
  assert.equal((await journal.pending()).length,1);
  edge.beginDrain();await assert.rejects(edge.assertDrained());
});

test('a silent half-open client cannot strand a terminal websocket',async t=>{
  const {io,edgePort,drained}=await setup(t);
  const peer=net.createConnection({host:'127.0.0.1',port:edgePort,allowHalfOpen:true});
  t.after(()=>peer.destroy());
  const opened=once(io.engine,'connection');
  peer.write(['GET /socket.io/?EIO=4&transport=websocket HTTP/1.1','Host: erp.budget.invalid',
    'Connection: Upgrade','Upgrade: websocket','Sec-WebSocket-Version: 13',
    'Sec-WebSocket-Key: '+randomBytes(16).toString('base64'),'',''].join('\r\n'));
  const [conn]=await opened;
  const [response]=await once(peer,'data');assert.match(response.toString(),/^HTTP\/1.1 101/);
  conn.transport.socket.terminate();
  await drained();
});

test('an original receipt retry remains live custody during a transport stop check',async t=>{
  const lost=Promise.withResolvers();
  let reads=0;
  const {poll,edge,drained}=await setup(t,{},(req,res,next)=>{
    if(req.method!=='GET')return next();
    if(++reads===1){req.socket.destroy();lost.resolve();}else next();
  });
  const {sid}=JSON.parse((await poll()).text.slice(1));
  assert.equal((await poll(sid,'1')).text,'ok');
  await lost.promise;
  edge.beginDrain();
  await new Promise(resolve=>edge.server.close(resolve));
  await new Promise(resolve=>setTimeout(resolve,30));
  await assert.rejects(edge.readStoppedTransport(),/SOCKET_PROXY_TRANSPORT_NOT_STOPPED/);
  await drained();
});
for(const value of [undefined,'v1','unavailable']) {
  test('ERP polling rejects unbound activation '+value,async t=>{
    const {io,poll,edge,journal}=await setup(t);
    io.engine.on('headers',headers=>{
      if(value===undefined)delete headers['x-sabalan-terminal'];
      else headers['x-sabalan-terminal']=value;
    });
    const result=await poll();
    assert.equal(result.status,502);
    assert.equal(edge.status().unresolved,1);
    assert.equal((await journal.pending()).length,1);
  });
  test('ERP websocket rejects unbound activation '+value,async t=>{
    const {io,edgePort,headers,edge,journal}=await setup(t);
    io.engine.on('headers',headers=>{
      if(value===undefined)delete headers['x-sabalan-terminal'];
      else headers['x-sabalan-terminal']=value;
    });
    const WebSocket=require('ws');
    const client=new WebSocket('ws://127.0.0.1:'+edgePort+'/socket.io/?EIO=4&transport=websocket',{headers});
    const result=await Promise.race(['open','error'].map(name=>new Promise(resolve=>client.once(name,()=>resolve(name)))));
    client.terminate();
    assert.equal(result,'error');
    assert.equal(edge.status().unresolved,1);
    assert.equal((await journal.pending()).length,1);
  });
}

test('full receipt slot rejects before Engine.IO admits another session',async t=>{
  const {io,poll,drained}=await setup(t,{capacity:1});
  let admitted=0;
  io.engine.on('connection',()=>admitted++);
  const {sid}=JSON.parse((await poll()).text.slice(1));
  assert.ok((await poll()).status>=400);
  assert.equal(admitted,1);
  assert.equal((await poll(sid,'1')).text,'ok');
  await drained();
});

test('edge acknowledges persisted proof only after journal commit and retries lost ACK without replay',async t=>{
  const {RealtimeReceiptStore}=load('./src/services/realtimeReceiptStore.ts',require.resolve('./package.json'));
  let key,acks=0,connections=0;
  const {io,buildId,receipts,journal,poll,drained}=await setup(t,{},async(req,res,next)=>{
    key=req.headers['x-sabalan-terminal'];
    if(req.method!=='POST')return next();
    assert.equal((await journal.pending()).length,0);
    if(++acks===1){
      assert.ok(new RealtimeReceiptStore(buildId,receipts).lookup(key));
      res.end=()=>req.socket.destroy();
    }
    next();
  });
  io.engine.on('connection',()=>connections++);
  const {sid}=JSON.parse((await poll()).text.slice(1));
  assert.equal((await poll(sid,'1')).text,'ok');
  await drained();
  assert.equal(acks,2);
  assert.equal(connections,1);
  assert.equal(new RealtimeReceiptStore(buildId,receipts).lookup(key),undefined);
});

test('ERP activation cannot downgrade to volatile receipt handling',async t=>{
  const {io,poll,edge}=await setup(t);
  io.engine.on('headers',headers=>{delete headers['x-sabalan-terminal-ack'];});
  assert.equal((await poll()).status,502);
  assert.equal(edge.status().unresolved,1);
});

test('failed edge journal completion retains proof after delivery and blocks drain',async t=>{
  const {RealtimeReceiptStore}=load('./src/services/realtimeReceiptStore.ts',require.resolve('./package.json'));
  let key,acks=0;
  const {buildId,receipts,journal,poll,edge}=await setup(t,{},(req,res,next)=>{
    if(req.method==='POST')acks++;
    key=req.headers['x-sabalan-terminal'];
    next();
  });
  const {sid}=JSON.parse((await poll()).text.slice(1));
  const [base]=await journal.pending();
  const complete=journal.complete.bind(journal);
  journal.complete=async(id,outcome)=>{
    if(id===base.id)throw Error('journal unavailable');
    await complete(id,outcome);
  };
  assert.equal((await poll(sid,'1')).text,'ok');
  await until(()=>edge.status().unresolved===1);
  assert.equal(acks,0);
  assert.ok(new RealtimeReceiptStore(buildId,receipts).lookup(key));
  edge.beginDrain();
  await assert.rejects(edge.assertDrained());
});
