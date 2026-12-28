import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {erpQaActor,nativeEnvironment,qaPrivateFile} from './erp-edge-qa-runtime.mjs';

// Private qualification only. Use the same actor, cookie and build as the
// existing business operation. Never export session IDs, events or headers.
export function socketWitness(domain,passwordFile) {
  assert.match(domain,/^[a-z0-9-]+\.qa\.test$/);
  const root=path.dirname(passwordFile);
  const caFile=path.join(root,'socket-ca.pem');
  const ca=qaPrivateFile(caFile,undefined,128*1024);
  const archive=qaPrivateFile(path.join(root,'ws-8.21.3.tgz'),
    'df3454ef205791ce50b5b9241762dcf9bfe1aa9f7f01d3057229be7dac0c2dc3',128*1024);
  assert.equal(createHash('sha512').update(archive).digest('base64'),
    '201TZ/kPWxoPr/OKWjquZR1SWKXcvxdH+e1xrx89b3YbmzLMFCLfnaG1HFIgWzJOEWZ7MvpK++odZufgYR50Rw==');
  const dir=fs.mkdtempSync(path.join(root,'socket-lib-'));
  execFileSync('/usr/bin/tar',['-xzf','-','--no-same-owner','--no-same-permissions'],{
    cwd:dir,env:nativeEnvironment,input:archive,stdio:['pipe','ignore','pipe']});
  process.env.WS_NO_BUFFER_UTIL='1';
  process.env.WS_NO_UTF_8_VALIDATE='1';
  const WebSocket=createRequire(import.meta.url)(path.join(dir,'package/index.js'));

  async function connect(buildId,cookies,read) {
    assert.match(buildId,/^erp_[a-z0-9_-]{8,90}$/);
    assert.ok(cookies.length);
    const url='wss://'+domain+'/socket.io/?EIO=4&transport=websocket&__sabalan_build='+buildId;
    const client=new WebSocket(url,{family:4,ca,servername:domain,rejectUnauthorized:true,
      lookup:(name,options,done)=>name===domain?done(null,'127.0.0.1',4):done(new Error('QA_HOST')),
      origin:'https://'+domain,headers:{Cookie:cookies.join('; ')},followRedirects:false,
      perMessageDeflate:false,handshakeTimeout:10000,maxPayload:1024*1024});
    let upgraded=false,opened=false;
    try {
      await new Promise((resolve,reject)=>{
        const fail=()=>reject(new Error('ERP_QA_SOCKET_ADMISSION_UNPROVEN'));
        const timer=setTimeout(fail,15000);
        client.on('error',fail);
        client.once('close',()=>{clearTimeout(timer);fail();});
        client.once('upgrade',response=>{
          upgraded=response.statusCode===101 && response.socket.authorized===true &&
            response.socket.remoteAddress==='127.0.0.1';
          if (!upgraded) fail();
        });
        client.on('message',(data,binary)=>{
          try {
            if (binary || !upgraded) return fail();
            const packet=data.toString();
            if (packet==='2') return client.send('3');
            if (!opened) {
              if (!packet.startsWith('0{') || !JSON.parse(packet.slice(1)).sid) return fail();
              opened=true;
              client.send('40'+JSON.stringify({expectedUserId:erpQaActor}));
              return;
            }
            if (!packet.startsWith('40{') || !JSON.parse(packet.slice(2)).sid) return fail();
            clearTimeout(timer);
            resolve();
          } catch {fail();}
        });
      });
      const response=read(buildId,'/api/notifications/unread-count');
      assert.ok(response.status===200 && response.body.success===true &&
        Number.isSafeInteger(response.body.data.count) && response.body.data.count>=0,
        'ERP_QA_SOCKET_INBOX_UNPROVEN');
      return {buildId,upgrade:101,engineOpen:true,namespace:true,authorizedRead:response.status};
    } finally {
      if (client.readyState===WebSocket.OPEN) {
        const closed=new Promise(resolve=>client.once('close',resolve));
        client.close(1000);
        const timer=setTimeout(()=>client.terminate(),2500);
        await closed;
        clearTimeout(timer);
      } else client.terminate();
    }
  }
  return {caFile,connect};
}
