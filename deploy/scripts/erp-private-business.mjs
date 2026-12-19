import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {privateOperationTransaction} from './erp-private-expansion.mjs';
import {privatePostgresTransactions} from './erp-private-postgres.mjs';
import {checkpointSha as sha,checkpointCanonicalBytes} from './online-checkpoint-finalization.mjs';
import {erpQaActor,erpQaCustomer,erpQaPhone} from './erp-edge-qa-runtime.mjs';

const ddl='ALTER TABLE "sales_contracts" ADD COLUMN "privateQualificationMarker" TEXT;';

const contracts='/api/sales/contracts';
const key=/^[a-z0-9_-]{1,128}$/;
const title='Synthetic Green ERP contract';

export function createPrivateBusiness({ownership,request,fixture,provider,owner,postgres,servingCommit,candidateCommit,expansion,stage='expand',apiLedgerSha256},Client) {
  const apiOnly=stage==='api';
  if (apiOnly) {
    assert.equal(expansion,undefined);
    assert.match(apiLedgerSha256,/^[a-f0-9]{64}$/);
  } else assert.ok(stage==='expand' && [sha(ddl),sha(ddl+'\n')].includes(expansion?.sqlSha256),'ERP_PRIVATE_SALES_EXPANSION_REQUIRED');
  assert.notEqual(candidateCommit,servingCommit);
  fixture=structuredClone(fixture);
  assert.equal(fixture.title,title);
  assert.equal(fixture.customerId,erpQaCustomer);
  assert.equal(fixture.departmentId,'erp_road_fixture_department');
  assert.equal(fixture.totalAmount,23071875);
  assert.equal(fixture.contractData.projectId,'erp_road_fixture_project');
  const products=fixture.contractData.products;
  assert.ok(products.length && products.every(row=>/^erp_road_fixture_product_\d+$/.test(row.productId)));
  owner=structuredClone(owner);
  const db=privatePostgresTransactions(owner,postgres,Client,ownership);
  const marker='road-qa-'+randomUUID();
  let started=false,record;

  function operations(slot,phase,revalidate) {
    const check=()=>revalidate(phase);
    async function guarded(work) {
      const checkpoint=await check();
      try { return await work(checkpoint); }
      finally { await check(); }
    }
    return {
      slot,
      read:()=>guarded(()=>provider.read()),
      send:message=>request(slot,message,check),
      transaction:work=>guarded(checkpoint=>
        privateOperationTransaction({db,owner,candidateCommit,phase,checkpoint},work)),
    };
  }

  async function api(ops,path,input,headers={}) {
    const response=await ops.send(input===undefined?{method:'GET',path}:
      {method:'POST',path,body:Buffer.from(JSON.stringify(input)),headers:{'content-type':'application/json',...headers}});
    assert.equal(response.status,path===contracts?201:200);
    const result=JSON.parse(response.body);
    assert.ok(result.success===true && result.data);
    return result.data;
  }

  async function delivery(ops,id,number) {
    return ops.transaction(tx=>tx.$queryRaw`
      SELECT n.id,n."contractId",n.status,n."attemptCount",
        (SELECT json_agg(json_build_object('id',a.id,'sequence',a.sequence,'status',a.status,
          'phoneNumber',a."phoneNumber",'providerMessageId',a."providerMessageId"))
         FROM public.contract_cancellation_notice_attempts a WHERE a."noticeId"=n.id) AS attempts
      FROM public.contract_cancellation_notices n WHERE n."sourceContractId"=${id}
        AND n."contractNumber"=${number} AND n."customerId"=${erpQaCustomer}`);
  }

  async function measure(ops,{id,number,file}) {
    const {slot}=ops;
    const path=contracts+'/'+id;
    const sale=await api(ops,path);
    if (slot.commit===candidateCommit) {
      if (!apiOnly) assert.equal(sale.privateQualificationMarker,marker,'ERP_PRIVATE_MARKER_CHANGED');
    }
    else assert.equal(slot.commit,servingCommit);
    const shared={id:sale.id,number:sale.contractNumber,status:sale.status,customerId:sale.customerId,
      title:sale.title,notes:sale.notes,amount:Number(sale.totalAmount),actor:sale.createdBy};
    assert.deepEqual(shared,{id,number,status:'CANCELLED',customerId:erpQaCustomer,title,notes:marker,
      amount:23071875,actor:erpQaActor});
    const pdf=await ops.send({path:file,method:'GET'});
    assert.ok(pdf.status===200 && Buffer.isBuffer(pdf.body) && pdf.body.subarray(0,5).toString()==='%PDF-' &&
      pdf.body.subarray(-128).toString().trimEnd().endsWith('%%EOF'),'ERP_PRIVATE_PDF_REQUIRED');
    const notice=await api(ops,path+'/cancellation-notice');
    assert.match(notice.id,key);
    assert.equal(notice.attempts.length,1);
    const [{id:attemptId}]=notice.attempts;
    assert.match(attemptId,key);
    const receipts=await ops.read();
    assert.equal(receipts.length,1,'ERP_PRIVATE_EFFECT_COUNT');
    const [receipt]=receipts;
    const {providerMessageId,workedAt}=receipt;
    assert.match(String(providerMessageId),/^[1-9]\d{8}$/);
    assert.ok(Date.parse(workedAt)>0 && Date.parse(workedAt)<=Date.now());
    assert.deepEqual(receipt,{providerMessageId,workedAt,sequence:1,contractNumber:number,
      mobile:erpQaPhone,templateId:774074,remoteIp:'127.0.0.1',path:'/send/verify'});
    const expected={id:notice.id,contractId:id,attemptCount:1,status:'SENT',attempts:[{id:attemptId,
      status:'SENT',sequence:1,phoneNumber:erpQaPhone,providerMessageId:String(providerMessageId)}]};
    assert.deepEqual(await delivery(ops,id,number),[expected],'ERP_PRIVATE_NOTICE_CHANGED');
    for (const [field,value] of Object.entries(expected)) {
      if (field!=='attempts') assert.equal(notice[field],value);
    }
    for (const [field,value] of Object.entries(expected.attempts[0])) assert.equal(notice.attempts[0][field],value);
    return {id,commit:slot.commit,dataSha256:sha(checkpointCanonicalBytes({shared,notice:expected,receipt})),
      fileSha256:sha(pdf.body),jobId:notice.id,effects:receipts.length};
  }

  return {
    async acknowledge(slot,revalidate) {
      const ops=operations(slot,'ONLINE_SERVING',revalidate);
      assert.equal(slot.commit,candidateCommit);
      assert.ok(!started,'ERP_PRIVATE_WRITE_ALREADY_ATTEMPTED');
      started=true;
      assert.deepEqual(await ops.read(),[]);
      const draft='road-qa-'+randomUUID(),browserSessionId='road-qa-'+randomUUID();
      const {session}=await api(ops,'/api/sales/contract-edit-sessions/'+draft+'/acquire',
        {browserSessionId,baseRevision:0,schemaVersion:1});
      assert.ok(typeof session.leaseToken==='string' && /^[a-zA-Z0-9_-]+$/.test(session.leaseToken));
      const {id,contractNumber:number,status}=await api(ops,contracts,{...fixture,notes:marker},{
        'x-contract-lease-token':session.leaseToken,'x-contract-draft-id':draft,
        'x-contract-browser-session-id':browserSessionId,'x-contract-base-revision':'0'});
      assert.match(id,key);
      assert.match(number,/^[1-9][0-9]{5,15}$/);
      assert.equal(status,'DRAFT');
      // Only seed the prerequisite OTP acceptance. The API owns the row and worker delivery.
      await ops.transaction(async tx=>{
        const rows=await tx.$queryRaw`INSERT INTO public.contract_public_confirmations
          (id,"contractId","tokenHash","phoneNumber","otpCodeHash","otpExpiresAt","linkExpiresAt",
            status,"verifiedAt","commercialRevision","lastSentAt","updatedAt")
          SELECT 'road-qa-confirmation-'||id,id,'road-qa-token-'||id,${erpQaPhone},'fixture',CURRENT_TIMESTAMP,
            CURRENT_TIMESTAMP,'VERIFIED',CURRENT_TIMESTAMP,"commercialRevision",CURRENT_TIMESTAMP,CURRENT_TIMESTAMP
          FROM public.sales_contracts AS sale WHERE id=${id} AND "contractNumber"=${number} AND "customerId"=${erpQaCustomer}
            AND title=${title} AND "createdBy"=${erpQaActor} AND status='DRAFT'
            AND notes=${marker} AND to_jsonb(sale)->>${apiOnly?'notes':'privateQualificationMarker'}::text=${marker} RETURNING id`;
        assert.deepEqual(rows,[{id:'road-qa-confirmation-'+id}]);
      });
      const path=contracts+'/'+id;
      const cancel=await api(ops,path+'/cancel',{});
      assert.ok(cancel.contractId===id && cancel.status==='CANCELLED');
      const deadline=performance.now()+120000;
      for (;;) {
        const rows=await delivery(ops,id,number);
        assert.equal(rows.length,1);
        if (rows[0].status==='SENT') break;
        assert.ok(['PENDING','SENDING'].includes(rows[0].status) && performance.now()<deadline,'ERP_PRIVATE_DELIVERY_UNPROVEN');
        await delay(500);
      }
      const pdf=await api(ops,path+'/pdf');
      assert.equal(pdf.fromCache,false);
      const file=new URL(pdf.url).pathname;
      assert.match(file,new RegExp('^/files/contracts/sales_contract_'+number+'_[0-9]{13}[.]pdf$'));
      const {dataSha256,fileSha256,jobId}=await measure(ops,{id,number,file});
      record={id,number,file};
      return {id,value:marker,dataSha256,fileSha256,jobId};
    },
    async observeWrite(slot,id,revalidate) {
      assert.ok(record && record.id===id,'ERP_PRIVATE_UNKNOWN_WRITE');
      return measure(operations(slot,'ONLINE_ROLLBACK_PUBLISHING',revalidate),record);
    },
  };
}
