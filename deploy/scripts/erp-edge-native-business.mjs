import {assertErpLoginBuild} from './erp-frontend-slots.mjs';
import {socketWitness} from './erp-edge-qa-socket.mjs';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {erpQaActor,erpQaCustomer,erpQaPhone,nativeEnvironment,qaNative} from './erp-edge-qa-runtime.mjs';

const contracts = '/api/sales/contracts';
export function qaResponseStatus(method,resource) {
  return method === 'POST' && resource === contracts ? 201 : 200;
}

const fixtureTitle = 'Synthetic Green ERP contract';
// The native cancellation worker polls every fifteen seconds.
export const erpQaWorkerPollMs = 15_000;

// This only runs inside the existing QA backend's isolated network namespace.
// The actual application worker talks to this listener via its plan-pinned
// loopback provider endpoint. Discard its credentials and preserve each receipt.
const observer = String.raw`
const assert = require('node:assert/strict');
const http = require('node:http');
const {randomInt} = require('node:crypto');
const contractNumber = process.argv[1];
assert.match(contractNumber,/^[1-9][0-9]{5,15}$/);
assert.equal(process.env.SMS_IR_API_URL,'http://127.0.0.1:9');
assert.match(process.env.SMS_IR_API_KEY,/^qa-disabled-[a-zA-Z0-9]{32,}$/);
const templateId = Number(process.env.SMS_IR_CONTRACT_CANCEL_TEMPLATE_ID);
assert.equal(templateId,774074);
let sequence = 0;
const server = http.createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  try {
    assert.equal(req.socket.remoteAddress,'127.0.0.1');
    assert.equal(req.method,'POST');
    assert.equal(req.url,'/send/verify');
    assert.equal(req.headers['x-api-key'],process.env.SMS_IR_API_KEY);
    let raw = '';
    for await(const part of req) {
      raw += part;
      assert.ok(raw.length <= 4096);
    }
    const body = JSON.parse(raw);
    assert.equal(body.mobile,'${erpQaPhone}');
    assert.equal(body.templateId,templateId);
    assert.deepEqual(body.parameters,[{name:'ContractNumber',value:contractNumber}]);
    const providerMessageId = randomInt(100000000,1000000000);
    console.log(JSON.stringify({sequence:++sequence,mobile:body.mobile,contractNumber,providerMessageId,templateId,
      remoteIp:req.socket.remoteAddress,path:req.url,workedAt:new Date().toISOString()}));
    res.end(JSON.stringify({status:1,data:{messageId:providerMessageId}}));
  } catch {
    process.exitCode=1;
    res.statusCode=422;
    res.end(JSON.stringify({status:0,message:'Unknown synthetic fixture'}));
  }
});
server.on('clientError',(_error,socket)=>{
  process.exitCode=1;
  socket.destroy();
});
server.listen(9,'127.0.0.1',()=>console.log(JSON.stringify({host:'127.0.0.1',port:9})));
let command = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data',part=>{
  command+=part;
  assert.ok(command.length<=128);
});
process.stdin.on('end',()=>{
  const {finish} = JSON.parse(command);
  assert.match(finish,/^[a-f0-9-]{36}$/);
  assert.equal(command,JSON.stringify({finish})+'\n');
  server.close(error=>{
    assert.ifError(error);
    console.log(JSON.stringify({closed:finish,receiptCount:sequence}));
  });
});
`;

// Synchronous SQL and TLS probes can leave receipts buffered in the pipe.
// Only a reply to the post-SQL challenge can close the receipt stream.
export function trackQaProvider(child,timeout=8000) {
  const receipts = [];
  let buffer='', started=false, challenge, acknowledgement, failure;
  let markReady, markFailed;
  const ready = new Promise(resolve=>{markReady=resolve;});
  const failed = new Promise(resolve=>{markFailed=resolve;});
  const fail = error => {
    failure ??= error;
    markFailed();
  };
  const check = () => {if (failure) throw failure;};
  async function waitFor(promise) {
    let timer;
    try {
      const deadline = new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(new Error('ERP_EDGE_QA_PROVIDER_TIMEOUT')),timeout);
      });
      const result = await Promise.race([promise,failed,deadline]);
      check();
      return result;
    } finally {clearTimeout(timer);}
  }
  function accept(line) {
    if (!child.qaPid) {
      assert.match(line,/^[1-9][0-9]*$/,'ERP_EDGE_QA_PROVIDER_PID_REQUIRED');
      child.qaPid=line;
      return;
    }
    const row=JSON.parse(line);
    if (!started) {
      assert.deepEqual(row,{host:'127.0.0.1',port:9},'ERP_EDGE_QA_PROVIDER_START_FAILED');
      started=true;
      markReady();
      return;
    }
    assert.ok(!acknowledgement,'ERP_EDGE_QA_PROVIDER_TRAILING_OUTPUT');
    if (Object.hasOwn(row,'closed')) {
      assert.ok(challenge && receipts.length===1,'ERP_EDGE_QA_PROVIDER_PREMATURE_END');
      assert.deepEqual(row,{closed:challenge,receiptCount:receipts.length},'ERP_EDGE_QA_PROVIDER_END_CHANGED');
      acknowledgement=row;
    } else {
      assert.ok(!receipts.length && row.sequence===1 && Number.isInteger(row.providerMessageId)
        && typeof row.workedAt==='string' && typeof row.contractNumber==='string'
        && row.mobile===erpQaPhone && row.templateId===774074 && row.remoteIp==='127.0.0.1'
        && row.path==='/send/verify','ERP_EDGE_QA_PROVIDER_RECEIPT_INVALID');
      receipts.push(row);
    }
  }
  for (const stream of [child,child.stdin,child.stdout]) stream.on('error',fail);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',part=>{
    if (failure) return;
    try {
      buffer+=part;
      assert.ok(buffer.length<=8192,'ERP_EDGE_QA_PROVIDER_OUTPUT_OVERSIZE');
      const lines=buffer.split('\n');
      buffer=lines.pop();
      for (const line of lines) accept(line);
    } catch (error) {fail(error);}
  });
  const drained = new Promise(resolve=>child.stdout.once('end',()=>{
    if (!acknowledgement || buffer) fail(new Error('ERP_EDGE_QA_PROVIDER_EOF'));
    resolve();
  }));
  const closed = new Promise(resolve=>child.once('close',(code,signal)=>{
    if (code!==0 || signal || !challenge) fail(new Error('ERP_EDGE_QA_PROVIDER_EXIT'));
    resolve(code);
  }));
  return {
    ready:()=>waitFor(ready),check,
    snapshot() {check(); return structuredClone(receipts);},
    async finish() {
      check();
      assert.ok(started && !challenge,'ERP_EDGE_QA_PROVIDER_STATE');
      challenge=randomUUID();
      child.stdin.end(JSON.stringify({finish:challenge})+'\n');
      const [exitCode]=await waitFor(Promise.all([closed,drained]));
      return {provider:structuredClone(receipts),providerEnd:{status:'closed',
        receiptCount:acknowledgement.receiptCount,stdoutDrained:true,exitCode}};
    },
  };
}

export async function makeQaBusinessWitness({repository,qa,fixture,password,passwordFile}) {
  const input = JSON.parse(fixture);
  assert.equal(input.title,fixtureTitle);
  assert.equal(input.customerId,erpQaCustomer);
  assert.equal(input.departmentId,'erp_road_fixture_department');
  assert.equal(input.contractData.projectId,'erp_road_fixture_project');
  assert.equal(input.totalAmount,23071875);
  assert.ok(input.contractData.products.length > 0 && input.contractData.products.every(row =>
    /^erp_road_fixture_product_\d+$/.test(row.productId)));
  const domain = qa.plan.domain;
  assert.match(domain,/^[a-z0-9-]+\.qa\.test$/);
  const socket=socketWitness(domain,passwordFile);
  let cookies = [];
  function request(buildId,resource,{method='GET',body,headers=[]}={}) {
    assert.match(buildId,/^erp_[a-z0-9_-]{8,90}$/);
    const deploymentHeader = resource === '/login' ? null : buildId;
    const raw = qaNative(repository,'curl',['--disable','--cacert',socket.caFile,'--noproxy','*','--resolve',domain+':443:127.0.0.1','--max-time','20',
      '--silent','--show-error','--include','--write-out','\n%{http_code}|%{remote_ip}|%{ssl_verify_result}',
      '--request',method,...(deploymentHeader?['-H','x-deployment-id: '+deploymentHeader]:[]),
      ...headers.flatMap(value=>['-H',value]),...(cookies.length?['--cookie',cookies.join('; ')]:[]),
      ...(body === undefined?[]:['-H','content-type: application/json','--data-binary','@-']),'https://'+domain+resource],body);
    const split = raw.lastIndexOf('\n');
    const [status,remoteIp,verify] = raw.slice(split+1).split('|');
    assert.equal(status,String(qaResponseStatus(method,resource)),'ERP_EDGE_QA_HTTP_STATUS:'+resource+':'+status);
    assert.equal(remoteIp,'127.0.0.1','ERP_EDGE_QA_HTTP_REMOTE_CHANGED');
    assert.equal(verify,'0','ERP_EDGE_QA_HTTP_TLS_UNVERIFIED');
    const response = raw.slice(0,split);
    const prefix = /^HTTP\/[\d.]+ (\d{3})\b[^\r\n]*\r?\n([\s\S]*?)\r?\n\r?\n/.exec(response);
    assert.equal(prefix?.[1],status,'ERP_EDGE_QA_HTTP_HEADERS_REQUIRED');
    const result = response.slice(prefix[0].length);
    const route = {method,resource,buildId,domain,deploymentHeader,status:Number(status),remoteIp,tlsVerifyResult:Number(verify)};
    if (resource === '/api/auth/login') {
      cookies = [...prefix[2].matchAll(/^set-cookie:[ \t]*([^;\r\n]+)/gim)].map(match=>match[1]);
      assert.ok(cookies.length,'ERP_EDGE_QA_AUTH_COOKIE_REQUIRED');
      const {success,data} = JSON.parse(result);
      assert.equal(data.user.id,erpQaActor,'ERP_EDGE_QA_AUTH_ACTOR_CHANGED');
      return {...route,body:{success,userId:data.user.id}};
    }
    return {...route,body:resource === '/login' ? result : JSON.parse(result)};
  }
  const browser = buildId => {
    const page = request(buildId,'/login');
    assertErpLoginBuild(page.body,buildId,'ERP_EDGE_QA_HTTP_BROWSER_CHANGED');
    return page;
  };
  let provider;
  let child;
  let contractId;
  let contractNumber;
  const startProvider = async () => {
    const dockerExec = ['--host','unix:///var/run/docker.sock','exec','-i',qa.backend.Id,
      'sh','-ec','echo $$; exec node -e "$1" -- "$2"','erp-edge-qa-provider',observer,contractNumber];
    child = spawn('docker',dockerExec,{cwd:repository,env:nativeEnvironment,stdio:['pipe','pipe','ignore']});
    provider = trackQaProvider(child);
    await provider.ready();
  };
  const closeProvider = async () => {
    if (!child) return;
    if (!child.stdin.writableEnded) child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) {
      if (child.qaPid) qa.docker(['exec',qa.backend.Id,'kill','-TERM',child.qaPid]);
      else child.kill('SIGTERM');
      await Promise.race([new Promise(resolve=>child.once('close',resolve)),delay(4000)]);
    }
  };
  const observeRows = () => JSON.parse(qa.sql(`BEGIN READ ONLY;
    SELECT json_build_object('database',current_database(),'systemIdentifier',(SELECT system_identifier::text FROM pg_control_system()),
      'id',s.id,'notes',s.notes,'number',s."contractNumber",'amount',s."totalAmount"::text,'customerId',s."customerId",'status',s.status,
      'notices',COALESCE((SELECT json_agg(json_build_object('id',n.id,'attemptCount',n."attemptCount",'status',n.status,
        'attempts',COALESCE((SELECT json_agg(json_build_object('id',a.id,'sequence',a.sequence,
          'status',a.status,'phone',a."phoneNumber",'providerMessageId',a."providerMessageId") ORDER BY a.sequence)
          FROM contract_cancellation_notice_attempts a WHERE a."noticeId"=n.id),'[]'::json)))
        FROM contract_cancellation_notices n WHERE n."sourceContractId"=s.id),'[]'::json))
      FROM sales_contracts s WHERE s.id=:'contract';
    ROLLBACK;`,'-v','contract='+contractId));
  const probeContract = buildId => request(buildId,contracts+'/'+contractId);
  return {
    browser,closeProvider,
    async write(buildId,notes) {
      const login = request(buildId,'/api/auth/login',{method:'POST',body:JSON.stringify({identifier:'road-native',password})});
      const realtime = await socket.connect(buildId,cookies,request);
      const draft = 'road-qa-'+randomUUID();
      const session = 'road-qa-'+randomUUID();
      const acquire = request(buildId,'/api/sales/contract-edit-sessions/'+draft+'/acquire',{method:'POST',
        body:JSON.stringify({browserSessionId:session,baseRevision:0,schemaVersion:1})});
      const token = acquire.body.data.session.leaseToken;
      assert.match(token,/^[a-zA-Z0-9_-]+$/);
      const write = request(buildId,contracts,{method:'POST',body:JSON.stringify({...input,notes}),headers:['x-contract-lease-token: '+token,
        'x-contract-draft-id: '+draft,'x-contract-browser-session-id: '+session,'x-contract-base-revision: 0']});
      assert.equal(write.body.success,true);
      contractId = write.body.data.id;
      contractNumber = write.body.data.contractNumber;
      assert.match(contractId,/^[a-z0-9_-]{1,128}$/);
      assert.match(contractNumber,/^[1-9][0-9]{5,15}$/);
      const before = observeRows();
      assert.deepEqual(before.notices,[]);
      const readback = probeContract(buildId);
      const graph = request(buildId,contracts+'/'+contractId+'/product-graph');
      assert.equal(graph.body.success,true);
      assert.equal(qa.sql(`WITH inserted AS (
        INSERT INTO contract_public_confirmations (id,"contractId","tokenHash","phoneNumber","otpCodeHash","otpExpiresAt","linkExpiresAt",
          status,"verifiedAt","commercialRevision","lastSentAt","updatedAt")
        SELECT 'road-qa-confirmation-'||id,id,'road-qa-token-'||id,'${erpQaPhone}','fixture',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,
          'VERIFIED',CURRENT_TIMESTAMP,"commercialRevision",CURRENT_TIMESTAMP,CURRENT_TIMESTAMP
        FROM sales_contracts WHERE id=:'contract' AND title='${fixtureTitle}' AND "customerId"='${erpQaCustomer}' RETURNING id)
        SELECT id FROM inserted;`,'-v','contract='+contractId),'road-qa-confirmation-'+contractId);
      await startProvider();
      const cancel = request(buildId,contracts+'/'+contractId+'/cancel',{method:'POST',body:'{}'});
      const end = Date.now()+120000;
      for (;;) {
        const receipts = provider.snapshot();
        const after = observeRows();
        if (after.notices[0]?.attempts[0]?.status === 'SENT' && receipts.length) {
          return {realtime,login,write,readback,graph,cancel,before,after,provider:receipts};
        }
        assert.ok(Date.now()<end,'ERP_EDGE_QA_WORKER_EFFECT_UNPROVEN');
        await delay(1500);
      }
    },
    async readAfterRollback(buildId) {
      const realtime = await socket.connect(buildId,cookies,request);
      provider.check();
      const readback = probeContract(buildId);
      const graph = request(buildId,contracts+'/'+contractId+'/product-graph');
      const notice = request(buildId,contracts+'/'+contractId+'/cancellation-notice');
      const observedAt = new Date().toISOString();
      await delay(erpQaWorkerPollMs+1000);
      provider.check();
      const after = observeRows();
      const completedAt = new Date().toISOString();
      const delivery = await provider.finish();
      return {realtime,readback,graph,notice,after,...delivery,observedAt,completedAt};
    },
  };
}
