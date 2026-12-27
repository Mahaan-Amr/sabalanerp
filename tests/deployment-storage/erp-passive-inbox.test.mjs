import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const code=fs.readFileSync(new URL('../../deploy/scripts/erp-passive-inbox.js',import.meta.url),'utf8');
const blue='erp_blue0000',green='erp_green000';
const base=Date.parse('2026-01-01T00:00:00Z');

async function observe({unclean=false,reuse=false,missing=false,truncated=false,changed=false,empty=false}={}) {
  let n=0,now=0,open=0;
  const row=(id,sec)=>({id,createdAt:new Date(base+sec*1000).toISOString()});
  class Client {
    static OPEN=1;
    constructor() {
      this.readyState=1;
      this.id=++n;
      open++;
      queueMicrotask(()=>this.onmessage({data:'0'+JSON.stringify({sid:'engine'+(reuse?1:n)})}));
    }
    send(data) {
      assert.ok(data.startsWith('40'));
      queueMicrotask(()=>this.onmessage({data:'40'+JSON.stringify({sid:'namespace'+this.id})}));
    }
    close() {
      setImmediate(()=>{open--;this.readyState=3;this.onclose?.({code:1000,wasClean:!unclean});});
    }
  }
  async function fetch(url) {
    const session=url.endsWith('auth/me');
    const data=now<10||empty?[row('old',1)]:[row('latest',9),...missing&&n===4?[]:[row('second',8)],row('old',1)];
    if(truncated&&now===10) data.splice(0,data.length,...Array.from({length:100},(_,i)=>row('gap'+i,9)));
    const more=truncated&&now===10;
    return {status:200,headers:{get:()=>new Date(base+now*1000).toUTCString()},
      json:async()=>session?{success:true,data:{id:'user'},session:{id:changed&&n===3?'different':'session'}}:
        {success:true,data,pagination:{hasMore:more,nextCursor:more?data.at(-1).id:null}}};
  }
  const run=vm.runInNewContext(code+'\nobserveErpReturn',{WebSocket:Client,location:{origin:'https://sabalanerp.com',
    host:'sabalanerp.com'},fetch,setTimeout,clearTimeout,AbortSignal});
  now=2; await run('blue',blue);
  now=4; await run('green',green);
  now=10; await run('reconnect',green);
  if(empty) return {n,open};
  now=13; const result=await run('return',blue);
  return {result,open};
}

test('wait for closure and match the full bounded gap without returning private identifiers',async()=>{
  const {result,open}=await observe();
  assert.equal(open,0);
  assert.equal(result.confirmedCloses,4);
  assert.equal(result.gapRows,2);
  assert.equal(result.distinctConnections,4);
  assert.equal(result.productionAdmission,false);
  assert.doesNotMatch(JSON.stringify(result),/engine[0-9]|namespace[0-9]|latest|second/);
});
test('no new notification keeps the gap open without reconnecting', async()=>{
  assert.deepEqual(await observe({empty:true}),{n:2,open:0});
});
for(const key of ['unclean','reuse','missing','truncated','changed']) test('reject '+key,async()=>{
  await assert.rejects(observe({[key]:true}),/INCONCLUSIVE/);
});
