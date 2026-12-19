import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {isDeepStrictEqual} from 'node:util';

// One sink per worker namespace. Only the original controller owns stdin.
// A malformed or repeated send poisons the run even if a worker retries.
const source=String.raw`
const assert=require('node:assert/strict');
const http=require('node:http');
const {randomInt}=require('node:crypto');
assert.equal(process.env.NODE_ENV,'test');
assert.match(new URL(process.env.DATABASE_URL).pathname,/^\/qa_application_(?:native|restored)_[a-f0-9]{32}$/);
const receipts=[];
let invalid=false;
function report(event) {console.log(JSON.stringify(invalid?{invalid:true}:event));}
const server=http.createServer({requestTimeout:3000},async(req,res)=>{
  try {
    assert.equal(req.socket.remoteAddress,'127.0.0.1');
    assert.equal(req.method,'POST');
    assert.equal(req.url,'/send/verify');
    assert.equal(req.headers['x-api-key'],'qa-private-local-only');
    let body='';
    for await (const chunk of req) {
      body+=chunk;
      assert.ok(body.length<=4096);
    }
    const input=JSON.parse(body);
    const contractNumber=input.parameters[0].value;
    assert.match(contractNumber,/^[1-9][0-9]{5,15}$/);
    assert.deepEqual(input,{mobile:'09000000002',templateId:774074,parameters:[{name:'ContractNumber',value:contractNumber}]});
    assert.equal(receipts.length,0);
    const providerMessageId=randomInt(100000000,1000000000);
    receipts.push({sequence:1,mobile:input.mobile,contractNumber,providerMessageId,templateId:input.templateId,
      remoteIp:req.socket.remoteAddress,path:req.url,workedAt:new Date().toISOString()});
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({status:1,data:{messageId:providerMessageId}}));
  } catch {
    invalid=true;
    res.writeHead(422).end();
  }
});
server.listen(9,'127.0.0.1',()=>report({ready:true}));
const lines=require('node:readline').createInterface({input:process.stdin});
lines.on('line',line=>{assert.equal(line,'read');report({receipts});});
lines.on('close',()=>server.close(()=>report({final:receipts})));
`;

function openSink(id,launch) {
  const child=launch('/usr/bin/docker',['--host=unix:///var/run/docker.sock','exec','-i',id,'node','-e',source],
    {env:{PATH:'/usr/bin:/bin'},stdio:['pipe','pipe','pipe']});
  let pending,problem,buffer='',closing=false,final;
  function fail() {
    problem=Error('ERP_PRIVATE_PROVIDER_UNPROVEN');
    pending?.reject(problem);
  }
  for (const stream of [child,child.stdin,child.stdout,child.stderr]) stream.on('error',fail);
  child.stderr.on('data',fail);
  child.stdout.on('data',chunk=>{
    if (problem) return;
    buffer+=chunk;
    if (buffer.length>4096) return fail();
    while (buffer.includes('\n')) {
      const i=buffer.indexOf('\n');
      try {
        const event=JSON.parse(buffer.slice(0,i));
        buffer=buffer.slice(i+1);
        if (!pending || event.invalid) return fail();
        if (closing) {
          if (final || !Array.isArray(event.final)) return fail();
          final=event.final;
        } else {
          pending.resolve(event);
          pending=undefined;
        }
      } catch {return fail();}
    }
  });
  child.on('close',(code,signal)=>{
    if (!closing || code!==0 || signal || !final || buffer || problem) return fail();
    pending.resolve(final);
  });
  function next() {
    assert.ok(!pending && !problem && !closing,'ERP_PRIVATE_PROVIDER_UNAVAILABLE');
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(fail,10000);
      pending={resolve:value=>{clearTimeout(timer);resolve(value);},reject:error=>{clearTimeout(timer);reject(error);}};
    });
  }
  return {child,ready:next(),
    async read() {
      const result=next();
      child.stdin.write('read\n');
      const {receipts}=await result;
      assert.ok(Array.isArray(receipts));
      return receipts;
    },
    async close() {
      const result=next();
      closing=true;
      child.stdin.end();
      return result;
    }};
}

export async function startPrivateProviders({containers,custody,ownership},launch=spawn) {
  const names=['jobs','greenJobs','returnJobs'];
  const ids=names.map(name=>containers[name]);
  assert.ok(custody instanceof Map && custody.size===0 && new Set(ids).size===3);
  for (const id of ids) assert.match(id,/^[a-f0-9]{64}$/);
  const sinks=[];
  for (const [i,id] of ids.entries()) {
    ownership?.throwIfAborted();
    const sink=openSink(id,launch);
    custody.set(names[i],sink.child);
    sinks.push(sink);
    assert.deepEqual(await sink.ready,{ready:true});
    ownership?.throwIfAborted();
  }
  let observed;
  async function collect(method) {
    const [blue,green,returned]=await Promise.all(sinks.map(sink=>{
      ownership?.throwIfAborted();
      return sink[method]();
    }));
    assert.ok(!blue.length && !returned.length,'ERP_PRIVATE_WRONG_WORKER');
    assert.ok(green.length<=1 && (!observed || isDeepStrictEqual(observed,green)),'ERP_PRIVATE_PROVIDER_CHANGED');
    if (green.length) observed=structuredClone(green);
    return green;
  }
  return {read:()=>collect('read'),async close() {
    assert.ok(observed,'ERP_PRIVATE_PROVIDER_UNOBSERVED');
    assert.equal((await collect('read')).length,1);
    await collect('close');
    ownership?.throwIfAborted();
    custody.clear();
  }};
}
