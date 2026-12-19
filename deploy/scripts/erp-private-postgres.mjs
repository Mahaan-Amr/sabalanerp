import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {checkServerIdentity} from 'node:tls';
import {runPrivateExpansion} from './erp-private-controller.mjs';

const backend = createRequire(new URL('../../backend/package.json',import.meta.url));

export function privatePostgresTransactions(owner,postgres,Client,ownership) {
  const {databaseName,databaseOid,systemIdentifier}=owner;
  assert.match(databaseName,/^qa_application_(?:native|restored)_[a-f0-9]{32}$/,'ERP_PRIVATE_DATABASE_REQUIRED');
  assert.match(databaseOid,/^[1-9]\d+$/);
  assert.match(systemIdentifier,/^[1-9]\d+$/);
  const {user,password,port,ca}=postgres;
  assert.match(user,/^[a-z_][a-z0-9_]{0,62}$/);
  assert.ok(Number.isInteger(port) && port>0 && port<=65535);
  assert.ok(typeof password==='string' && password.length && typeof ca==='string' && ca.trim());
  return {
    async $transaction(work,{timeout=12000}={}) {
      const client=new (Client ?? backend('pg').Client)({
        host:'127.0.0.1',port,user,password,database:databaseName,
        ssl:{ca,rejectUnauthorized:true,checkServerIdentity:(_,cert)=>checkServerIdentity('127.0.0.1',cert)},
        enableChannelBinding:true,connectionTimeoutMillis:1000,statement_timeout:5000,
        idle_in_transaction_session_timeout:5000,query_timeout:6000,
        options:'-c search_path=pg_catalog -c timezone=UTC',
      });
      let failure;
      client.on('error',error=>{failure=error;});
      let pending=false;
      try {
        ownership?.throwIfAborted();
        await client.connect();
        const deadline=performance.now()+Math.min(timeout,12000);
        const check=()=>{
          ownership?.throwIfAborted();
          if (failure) throw failure;
          assert.ok(performance.now()<deadline,'ERP_PRIVATE_TRANSACTION_TIMEOUT');
        };
        check();
        assert.equal((await client.query('BEGIN')).command,'BEGIN');
        pending=true;
        check();
        const {rows}=await client.query(`SELECT current_database()::text AS "databaseName",
          oid::text AS "databaseOid",session_user::text AS "user",
          (SELECT system_identifier::text FROM pg_catalog.pg_control_system()) AS "systemIdentifier"
          FROM pg_catalog.pg_database WHERE datname=current_database() AND current_user=session_user
          AND NOT pg_catalog.pg_is_in_recovery()`);
        assert.deepEqual(rows,[{databaseName,databaseOid,systemIdentifier,user}],'ERP_PRIVATE_TARGET_CHANGED');
        const query=(sql,...values)=>{
          check();
          return client.query(sql,values);
        };
        const tagged=(parts,...values)=>query(parts.reduce((text,part,i)=>text+'$'+i+part),...values);
        const result=await work({
          $queryRaw:async (...args)=>(await tagged(...args)).rows,
          $executeRaw:async (...args)=>(await tagged(...args)).rowCount,
          $queryRawUnsafe:async (...args)=>(await query(...args)).rows,
          $executeRawUnsafe:async (...args)=>(await query(...args)).rowCount,
        });
        check();
        pending=false;
        assert.equal((await client.query('COMMIT')).command,'COMMIT','ERP_PRIVATE_COMMIT_UNPROVEN');
        return result;
      } catch (error) {
        if (pending) await client.query('ROLLBACK');
        throw error;
      } finally {
        await client.end();
      }
    },
  };
}

export async function runPrivatePostgresExpansion({owner,postgres,...input}) {
  const db=privatePostgresTransactions(owner,postgres);
  return runPrivateExpansion({...input,owner,db});
}
