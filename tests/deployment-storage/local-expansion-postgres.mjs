import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {privatePostgresTransactions} from '../../deploy/scripts/erp-private-postgres.mjs';

export async function withLocalDatabase(t,work) {
  const file='docker-compose.local.yml';
  const compose=(...args)=>execFileSync('docker',['compose','-f',file,...args],{encoding:'utf8'}).trim();
  const service=JSON.parse(compose('ps','--format','json','postgres'));
  assert.equal(service.Project,'sabalanerp-local');
  assert.equal(service.Name,'sabalanerp-local-postgres-1');
  assert.equal(service.Health,'healthy');
  assert.deepEqual(service.Publishers,[{URL:'127.0.0.1',TargetPort:5432,PublishedPort:55432,Protocol:'tcp'}]);
  const systemIdentifier=compose('exec','-T','postgres','psql','-XAt','-U','postgres','-d','postgres',
    '-c','SELECT system_identifier FROM pg_catalog.pg_control_system()');
  assert.match(systemIdentifier,/^[1-9]\d+$/);
  const password=process.env.LOCAL_POSTGRES_PASSWORD ||
    readFileSync(file,'utf8').match(/POSTGRES_PASSWORD: \$\{LOCAL_POSTGRES_PASSWORD:-([^}]+)\}/)?.[1];
  assert.ok(password,'Set LOCAL_POSTGRES_PASSWORD in the local environment');
  const {Client}=createRequire(resolve('backend/package.json'))('pg');
  const config={host:'127.0.0.1',port:55432,user:'postgres',password,ssl:false,
    connectionTimeoutMillis:3000,statement_timeout:5000,options:'-c timezone=UTC -c search_path=public'};
  const databaseName='qa_application_native_'+randomBytes(16).toString('hex');
  assert.match(databaseName,/^qa_application_native_[a-f0-9]{32}$/);
  const admin=new Client({...config,database:'postgres'});
  const client=new Client({...config,database:databaseName});
  const identify=async connection=>{
    const {rows}=await connection.query(`SELECT system_identifier::text, current_database() AS name,
      current_setting('server_version') AS version FROM pg_catalog.pg_control_system()`);
    assert.equal(rows[0].system_identifier,systemIdentifier);
    return rows[0];
  };
  const oid=async connection=>(await connection.query(`SELECT oid::text FROM pg_catalog.pg_database
    WHERE datname=$1 AND datdba=current_user::regrole`,[databaseName])).rows[0]?.oid;
  try {
    await admin.connect();
    assert.equal((await identify(admin)).name,'postgres');
    await admin.query(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const databaseOid=await oid(admin);
    assert.match(databaseOid,/^[1-9]\d+$/);
    try {
      await client.connect();
      const {name,version}=await identify(client);
      assert.equal(name,databaseName);
      assert.equal(await oid(client),databaseOid);
      t.diagnostic('Local PostgreSQL '+version);
      // Only the local test service lacks TLS. Preserve the adapter's transaction and identity checks.
      class LocalClient extends Client {
        constructor(options) {
          assert.equal(options.database,databaseName);
          super({...options,ssl:false});
        }
      }
      const identity={databaseName,databaseOid,systemIdentifier};
      const db=privatePostgresTransactions(identity,{...config,ca:'local-test-only'},LocalClient);
      await work({client,db,identity});
    } finally {
      try {
        await client.end();
      } finally {
        assert.equal((await identify(admin)).name,'postgres');
        assert.equal(await oid(admin),databaseOid);
        await admin.query(`DROP DATABASE "${databaseName}"`);
        assert.equal(await oid(admin),undefined);
      }
    }
  } finally {
    await admin.end();
  }
}
