import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {bindReturnJournal} from '../deploy/scripts/erp-enrolled-return-journal.mjs';

const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
function setup(phase='RELEASE_STARTED') {
  const deploymentId='deploy-op';
  const expires=Date.now()+120000;
  const rows=[{phase,deploymentId,event:'lease-heartbeat',at:new Date().toISOString(),
    hash:hash('first'),details:{leaseExpiresAt:new Date(expires).toISOString()}}];
  const head={dev:4,ino:10,size:1,previousHash:rows[0].hash,rows};
  const inventory={carriers:['backend','backend-api-'+'0'.repeat(48)].map((service,i)=>
    ({service,id:hash(i),image:'sha256:'+hash(i+3)}))};
  const cut={inventory,inventorySha256:hash(inventory),recoveryReference:hash('ref'),
    stagedIds:[hash('worker'),hash('api')]};
  const decision=hash('decision');
  function append(before,details,event) {
    assert.deepEqual(before,head);
    const row={sequence:rows.length+1,at:new Date().toISOString(),deploymentId,phase,event,
      previousHash:head.previousHash,details};
    const saved={...row,hash:hash(row)};
    head.previousHash=saved.hash;
    head.size+=Buffer.byteLength(JSON.stringify(saved)+'\n');
    rows.push(saved);
  }
  if(phase==='GATES_PASSED') {
    rows.unshift({event:'lease-heartbeat',phase:'RELEASE_STARTED'},
      {event:'phase-transition',phase:'GATES_PASSED'});
  }
  const session={phase,deploymentId};
  const initial=structuredClone(head);
  const bind=()=>bindReturnJournal({session,before:initial,cut,decision,expires,observe:()=>structuredClone(head),append});
  return {head,bind,cut,decision};
}

test('return appends intent, two acknowledged IDs and one completion on the same inode',()=>{
  const {head,bind,cut}=setup(), writer=bind();
  writer.prepare();
  const ids=new Map();
  for (const {service} of cut.inventory.carriers) {
    const id=hash(service);
    assert.equal(writer.record(service,id),true);
    ids.set(service,id);
    assert.deepEqual(writer.prefix(),ids);
  }
  assert.equal(writer.finish(),head.previousHash);
  assert.deepEqual(head.rows.slice(1).map(row=>row.event),['biometric-enrolled-return-prepared',
    'biometric-enrolled-reader-created','biometric-enrolled-reader-created','biometric-enrolled-return-completed']);
  assert.throws(()=>writer.finish());
});

test('post-gate journal requires an authenticated closed pair and its own renewal',()=>{
  const {bind,cut}=setup('GATES_PASSED');
  assert.throws(bind);
  cut.prior={closedPair:cut.stagedIds.map(id=>[id])};
  assert.throws(bind);
  cut.prior={closedPair:cut.stagedIds.map(id=>[id,'2026-01-01T00:00:00Z','2026-01-01T00:01:00Z',
    hash('old'+id),hash('active'+id),hash('closed'+id)])};
  bind().prepare();
  const published=setup('TRAFFIC_OPENED');
  published.cut.prior=cut.prior;
  assert.throws(published.bind);
});

test('reject substituted journals, reused IDs, out of order or ambiguous creates',()=>{
  for (const fault of ['inode','duplicate','order','replay','partial']) {
    const {head,bind,cut}=setup(), writer=bind();
    writer.prepare();
    if (fault==='inode') head.ino++;
    const [worker,api]=cut.inventory.carriers;
    assert.throws(()=>fault==='replay' ? writer.prepare() : fault==='partial' ? writer.finish() :
      writer.record(fault==='order'?api.service:worker.service,fault==='duplicate'?cut.stagedIds[0]:hash('new')));
    assert.throws(()=>writer.record(worker.service,hash('new')));
  }
});
