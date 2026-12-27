// Smoke check only. No cookie, credentials, inbox, message payload or release authority.
import assert from 'node:assert/strict';
import {armed} from './erp-first-pair.mjs';

const origin='https://sabalanerp.com';
const expected='c7cc8358d2a742f1d1623508d14060eabdbc0585';
async function login(build) {
  const page=await fetch(origin+'/login',{cache:'no-store',credentials:'omit',
    redirect:'error',signal:AbortSignal.timeout(10000)});
  assert.equal(page.status,200);
  assert.deepEqual([...new Set((await page.text()).match(/erp_[a-f0-9]{32}/g))],[build]);
}

function sessionless(build,previous) {
  return new Promise((resolve,reject)=>{
    const client=new WebSocket('wss://sabalanerp.com/socket.io/?EIO=4&transport=websocket&__sabalan_build='+build);
    let engine,denied=false,opened=false;
    const timer=setTimeout(fail,10000);
    function fail() {
      clearTimeout(timer);
      reject(Error('ERP_TRANSPORT_INCONCLUSIVE'));
      client.close();
    }
    client.onopen=()=>{opened=true;};
    client.onerror=fail;
    client.onmessage=({data})=>{
      try {
        assert.ok(opened&&!denied&&typeof data==='string');
        if(!engine) {
          assert.ok(data.startsWith('0{'));
          const packet=JSON.parse(data.slice(1));
          assert.match(packet.sid,/^[a-zA-Z0-9_-]{8,128}$/);
          assert.notEqual(packet.sid,previous);
          engine=packet.sid;
          client.send('40');
          return;
        }
        if(data==='2') return client.send('3');
        assert.equal(data,'44{"message":"Authentication required"}');
        denied=true;
        client.close(1000);
      } catch {fail();}
    };
    client.onclose=event=>{
      clearTimeout(timer);
      if(denied&&event.wasClean&&event.code===1000) resolve(engine);
      else reject(Error('ERP_TRANSPORT_INCONCLUSIVE'));
    };
  });
}
try {
  assert.equal(process.argv.length,4);
  const [arm,build]=process.argv.slice(2);
  assert.match(arm,/^[a-f0-9]{64}$/);
  assert.match(build,/^erp_[a-f0-9]{32}$/);
  assert.notEqual(process.env.NODE_TLS_REJECT_UNAUTHORIZED,'0');
  const pin=armed(expected,arm);
  await login(build);
  const started=Date.now();
  const first=await sessionless(build);
  await sessionless(build,first);
  await login(build);
  assert.deepEqual(armed(expected,arm),pin);
  console.log(JSON.stringify({format:'sabalan-erp-direct-transport/v1',productionAdmission:false,
    expected,arm,build,started,finished:Date.now(),freshTransports:2,cleanCloses:2,
    authenticationRequired:2,authorizedReconnect:'unproven',notificationRecovery:'unproven'}));
} catch {
  console.error('ERP_DIRECT_TRANSPORT_INCONCLUSIVE');
  process.exitCode=1;
}
