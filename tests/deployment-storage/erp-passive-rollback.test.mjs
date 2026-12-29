// Offline protocol checks only. All responses are synthetic in-memory values.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {createHash} from 'node:crypto';
import {verifyCancellationRows,verifyRollbackSample} from '../../deploy/scripts/erp-passive-rollback.mjs';

const script = readFileSync(new URL('../../deploy/scripts/erp-passive-cancellation.js',import.meta.url),'utf8');
const blue = {build:'erp_blue0000',observedAt:100};
const green = {build:'erp_green000',observedAt:110,head:'a'.repeat(64)};
const back = {...blue,observedAt:140,head:'b'.repeat(64)};
const origin = 'https://sabalanerp.com';
const iso = seconds => new Date(seconds*1000).toISOString();
const path = '/sales/contracts/synthetic-contract/cancel';

async function observe(change = '') {
  let time = 111;
  const headers = {'x-deployment-id':green.build,'x-sabalan-expected-session':'session','x-sabalan-expected-user':'actor'};
  const contract = 'synthetic-contract';
  const fetch = async (url,options) => {
    assert.equal(options.method,undefined);
    assert.equal(options.cache,'no-store');
    assert.equal(options.headers['x-deployment-id'],time < 140 ? green.build : blue.build);
    const changed = time > 140 ? change : '';
    const responseHeaders = {date:iso(time)};
    const reply = data => Response.json({success:true,data},{headers:responseHeaders});
    if (url === '/api/auth/me') return Response.json({success:true,data:{id:'actor'},
      session:{id:changed === 'session' ? 'other' : 'session'}},{headers:responseHeaders});
    const sale = {id:contract,customerId:'customer',contractNumber:'123456'};
    if (url === '/api/sales/contracts/'+contract) {
      if (time === 111) return reply({...sale,status:change === 'already' ? 'CANCELLED' : 'SIGNED'});
      return reply({...sale,status:'CANCELLED',contractData:{},commercialRevision:1,totalAmount:changed === 'row' ? 2 : 1,
        signatures:{print:{pdfPath:'sales_contract_123456_1234567890123.pdf'},
          cancellation:{at:iso(115),by:'actor',previousStatus:'SIGNED'}}});
    }
    if (url === '/files/contracts/sales_contract_123456_1234567890123.pdf') {
      const pdf = '%PDF-'+(changed === 'file' ? '2' : '1')+'%%EOF';
      return new Response(pdf,{headers:{'content-length':String(pdf.length)}});
    }
    assert.equal(url,'/api/sales/contracts/'+contract+'/cancellation-notice');
    return reply({...sale,id:'notice',contractId:contract,sourceContractId:contract,createdAt:iso(115),
      eventKey:'ordinary-cancel:00000000-0000-4000-8000-000000000000',status:changed === 'unknown' ? 'UNKNOWN' : 'SENT',
      attemptCount:changed === 'duplicate' ? 2 : 1,attempts:[{id:'attempt',noticeId:'notice',sequence:1,
        status:'SENT',providerMessageId:changed === 'effect' ? '2' : '1',createdAt:iso(116),completedAt:iso(117)}]});
  };
  const run = runInNewContext(script+'\nobserveErpRollback',{crypto,TextEncoder,TextDecoder,AbortSignal,fetch,location:{origin}});
  await run('start',{green:green.build,head:green.head,contract});
  if (change === 'wrong-build') headers['x-deployment-id'] = blue.build;
  await run('accept',{status:200,data:{success:true,data:{contractId:contract,status:'CANCELLED'}},
    config:{method:'post',url:path,headers:{get:key=>headers[key]}},
    request:{responseURL:origin+'/api'+path,getResponseHeader:()=>iso(116)}});
  time = 120;
  const receipt = await run('green');
  assert.equal(receipt.link,createHash('sha256').update(['erp-cancellation-v1',green.head,contract,
    'notice','attempt','1'].join('|')).digest('hex'));
  assert.equal(receipt.since,112001);
  assert.equal(receipt.until,117000);
  time = 141;
  return run('return',{blue:blue.build,head:back.head});
}

test('retains only opaque sample fingerprints, binds both publications and server time',async () => {
  const sample = await observe();
  assert.doesNotMatch(JSON.stringify(sample),/synthetic-contract|actor|session|1234567890123|providerMessageId/);
  verifyRollbackSample(blue,green,back,sample);
  assert.throws(()=>verifyRollbackSample(blue,green,back,{...sample,greenHead:back.head}));
  assert.throws(()=>verifyRollbackSample(blue,green,back,{...sample,acknowledged:150000}));
  sample.after.effect = sample.before.file;
  assert.throws(()=>verifyRollbackSample(blue,green,back,sample));
});

test('refuses preexisting cancellation, scope changes, content drift and uncertain effects',async () => {
  for (const change of ['already','wrong-build','session','row','file','unknown','duplicate','effect']) {
    await assert.rejects(observe(change),/ERP_ROLLBACK_INCONCLUSIVE/,change);
  }
});

test('require one same-database match on both armed heads and a full subsequent poll interval',async()=>{
  const sample=await observe();
  const g={...green,arm:'1'.repeat(64)},b={...back,arm:'2'.repeat(64)};
  const first={format:'sabalan-cancellation-rows/v2',template:774074,providerReferenceCount:1,productionAdmission:false,arm:g.arm,head:g.head,
    greenHead:g.head,link:sample.before.link,since:112001,until:117000,observed:121000,
    database:'3'.repeat(64),matches:1,digest:'4'.repeat(64)};
  const second={...first,arm:b.arm,head:b.head,observed:157000};
  verifyCancellationRows(blue,g,b,sample,first,second);
  for(const delta of [{format:'sabalan-cancellation-rows/v1'},{template:0},{providerReferenceCount:2},
    {database:g.arm},{matches:0},{matches:2},{digest:b.arm},{link:g.arm},{arm:g.arm},
    {since:112000},{until:116000},{observed:154999},{head:g.head},{greenHead:b.head},{productionAdmission:true}])
    assert.throws(()=>verifyCancellationRows(blue,g,b,sample,first,{...second,...delta}));
  assert.throws(()=>verifyCancellationRows(blue,g,b,sample,{...first,observed:141000},second));
});
