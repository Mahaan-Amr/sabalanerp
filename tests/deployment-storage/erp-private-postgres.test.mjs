import {test} from 'node:test';
import assert from 'node:assert/strict';

test('private PostgreSQL rejects non-fixture databases before opening a connection',async ()=>{
  const {runPrivatePostgresExpansion}=await import('../../deploy/scripts/erp-private-postgres.mjs');
  await assert.rejects(runPrivatePostgresExpansion({owner:{databaseName:'sabalanerp'}}),
    /ERP_PRIVATE_DATABASE_REQUIRED/);
});

const owner={databaseName:'qa_application_native_'+'a'.repeat(32),databaseOid:'123',systemIdentifier:'456'};
const postgres={user:'private_runner',password:'secret',port:5433,ca:'private certificate'};

async function fixture(t,overrides={},commit='COMMIT') {
  const {privatePostgresTransactions}=await import('../../deploy/scripts/erp-private-postgres.mjs');
  const log=[];
  class Client {
    constructor(config) {
      assert.equal(config.database,owner.databaseName);
      assert.equal(config.host,'127.0.0.1');
      assert.equal(config.ssl.ca,postgres.ca);
      assert.equal(config.ssl.rejectUnauthorized,true);
    }
    on() {}
    async connect() {log.push('connect');}
    async end() {log.push('end');}
    async query(sql,values) {
      log.push(sql);
      if (sql==='COMMIT') {
        if (commit==='lost') throw Error('lost acknowledgement');
        return {command:commit};
      }
      if (sql.includes('pg_control_system')) return {rows:[{...owner,user:postgres.user,...overrides}]};
      return {rows:[{v:values?.[0]}],rowCount:1,command:sql.split(' ')[0]};
    }
  }
  t.after(()=>assert.equal(log.at(-1),'end'));
  return {db:privatePostgresTransactions(owner,postgres,Client),log};
}

test('wrong cluster, database OID or session identity stops before controller SQL',async t=>{
  for (const mismatch of [{systemIdentifier:'123'},{databaseOid:'321'},{user:'other'}]) {
    const {db,log}=await fixture(t,mismatch);
    await assert.rejects(db.$transaction(()=>assert.fail('wrong target')),/ERP_PRIVATE_TARGET_CHANGED/);
    assert.deepEqual(log.slice(-2),['ROLLBACK','end']);
  }
});

test('one transaction binds values and commits schema and ledger together',async t=>{
  const {db,log}=await fixture(t);
  const marker="never inline '";
  const result=await db.$transaction(async tx=>{
    await tx.$executeRawUnsafe('ALTER TABLE ONLY public."Orders" ADD COLUMN "new" INTEGER');
    assert.equal(await tx.$executeRaw`INSERT INTO ledger VALUES (${marker},${1})`,1);
    assert.deepEqual(await tx.$queryRaw`SELECT ${marker} AS v`,[{v:marker}]);
    return tx.$queryRawUnsafe('SELECT $1 AS v',123);
  });
  assert.deepEqual(result,[{v:123}]);
  assert.deepEqual(log.slice(-5),['INSERT INTO ledger VALUES ($1,$2)','SELECT $1 AS v','SELECT $1 AS v','COMMIT','end']);
});

test('the adapter does not commit after the transaction budget expires',async t=>{
  const {db,log}=await fixture(t);
  await assert.rejects(db.$transaction(async ()=>new Promise(resolve=>setTimeout(resolve,20)),{timeout:5}),
    /ERP_PRIVATE_TRANSACTION_TIMEOUT/);
  assert.deepEqual(log.slice(-2),['ROLLBACK','end']);
});

test('lost and rolled-back commits never return evidence or replay SQL',async t=>{
  for (const outcome of ['lost','ROLLBACK']) {
    const {db,log}=await fixture(t,{},outcome);
    await assert.rejects(db.$transaction(tx=>tx.$executeRawUnsafe('ALTER TABLE synthetic')),
      outcome==='lost'?/lost acknowledgement/:/ERP_PRIVATE_COMMIT_UNPROVEN/);
    assert.deepEqual(log.slice(3),['ALTER TABLE synthetic','COMMIT','end']);
  }
});
