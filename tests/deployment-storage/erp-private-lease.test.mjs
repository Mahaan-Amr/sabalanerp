import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {checkpointCanonicalBytes,checkpointSha} from '../../deploy/scripts/online-checkpoint-finalization.mjs';
import {createPrivateLeaseHost} from '../../deploy/scripts/erp-private-lease.mjs';
import {withLocalDatabase} from './local-expansion-postgres.mjs';

test('private holder advances only the live operation and retains the original advisory session',
  {skip:process.env.SABALAN_LOCAL_EXPANSION!=='1'},t=>withLocalDatabase(t,async ({client,identity})=>{
    const repository=process.cwd();
    const stat={dev:4n,ino:7n,uid:0n,nlink:1n,mode:0o600n,isFile:()=>true};
    const mock=(name,match,result)=>{
      const original=fs[name];
      t.mock.method(fs,name,(key,...args)=>match(key)?result(key):original(key,...args));
    };
    mock('fstatSync',x=>x===9,()=>stat);
    mock('lstatSync',x=>String(x).endsWith('deployment.lock'),()=>stat);
    mock('realpathSync',x=>String(x).endsWith('deployment.lock'),x=>x);
    let held=true;
    mock('readFileSync',x=>x==='/proc/self/fdinfo/9',()=> !held?'':'lock: 1: FLOCK ADVISORY WRITE 31 00:01:7 0 EOF');
    // Simulate only the verified TLS socket on the plaintext local test service.
    const session={query:client.query.bind(client),host:'127.0.0.1',port:55432,user:'postgres',
      ssl:{rejectUnauthorized:true,ca:'local'},connection:{stream:{encrypted:true,authorized:true,
        remoteAddress:'127.0.0.1',remotePort:55432}}};
    const {rows:[advisory]}=await client.query(`SELECT pg_advisory_lock(741936425),pid,backend_start::text AS birth
      FROM pg_stat_activity WHERE pid=pg_backend_pid()`);
    const candidateCommit='a'.repeat(40);
    const checkpoint={deploymentId:'private',releaseId:'green',localVerified:true,remoteVerified:true,
      targetCommit:candidateCommit,captureMethod:'ONLINE_COHERENT_WAL',independentRestoreVerified:true,
      sourceDatabase:{name:identity.databaseName,systemIdentifier:identity.systemIdentifier,oid:identity.databaseOid},
      restoreVerified:true,manifestReadable:true,compatibility:{local:{compatible:true},remote:{compatible:true}}};
    const pins={candidateCommit,servingCommit:'b'.repeat(40),reviewSha256:'c'.repeat(64),
      deploymentId:'private',releaseId:'green',systemIdentifier:identity.systemIdentifier,
      checkpointSha256:checkpointSha(checkpointCanonicalBytes(checkpoint))};
    const owner={...identity,...pins,leaseToken:'secret',owner:'original'};
    const input={repository,session,owner,advisory,...pins,readCheckpoint:async()=>checkpoint,
      postgres:{port:55432,ca:'local',user:'postgres'}};
    await client.query(`CREATE TABLE deployment_operations (id text primary key, "releaseId" text, "targetCommit" text,
      owner text,"leaseToken" text,phase text,"activeKey" text,"leaseExpiresAt" timestamp,
      "completedAt" timestamp,"checkpointJson" jsonb,"updatedAt" timestamp,"heartbeatAt" timestamp DEFAULT now())`);
    await client.query(`INSERT INTO deployment_operations VALUES ('private','green',$1,'original','secret',
      'ONLINE_EXPANDING','production',now()+interval '2 minutes',NULL,$2,now())`,[candidateCommit,checkpoint]);
    const verifyLoss=async(options={},to='ONLINE_ACCEPTING')=>{
      const invalid=createPrivateLeaseHost({...input,...options});
      await assert.rejects(invalid.transition('ONLINE_EXPANDING',to),/ERP_PRIVATE_LEASE_LOST/);
      await assert.rejects(invalid.revalidate({...pins,phase:'ONLINE_EXPANDING'}),/ERP_PRIVATE_LEASE_LOST/);
      assert.equal((await client.query('SELECT phase FROM deployment_operations')).rows[0].phase,'ONLINE_EXPANDING');
    };
    held=false;
    await verifyLoss();
    held=true;
    await verifyLoss({},'ONLINE_READY');
    await verifyLoss({advisory:{...advisory,birth:'stale'}});
    await verifyLoss({advisory:{...advisory,pid:advisory.pid+1}});
    await verifyLoss({owner:{...owner,leaseToken:'stale'}});
    await verifyLoss({owner:{...owner,owner:'replacement'}});
    await verifyLoss({owner:{...owner,databaseOid:'123'}});
    await verifyLoss({readCheckpoint:async()=>({...checkpoint,remoteVerified:false})});
    const socket=session.connection.stream;
    socket.getPeerCertificate=()=>({subjectaltname:'IP Address:127.0.0.2'});
    await verifyLoss();
    socket.getPeerCertificate=()=>({subjectaltname:'IP Address:127.0.0.1'});
    await client.query(`UPDATE deployment_operations SET "heartbeatAt"=now()-interval '1 minute'`);
    await verifyLoss();
    await client.query(`UPDATE deployment_operations SET "heartbeatAt"=now()`);
    const expired=createPrivateLeaseHost(input);
    await client.query('UPDATE deployment_operations SET "leaseExpiresAt"=now()');
    await assert.rejects(expired.transition('ONLINE_EXPANDING','ONLINE_ACCEPTING'),/ERP_PRIVATE_LEASE_LOST/);
    await client.query(`UPDATE deployment_operations SET "leaseExpiresAt"=now()+interval '2 minutes'`);
    await assert.rejects(expired.revalidate({...pins,phase:'ONLINE_EXPANDING'}),/ERP_PRIVATE_LEASE_LOST/);
    await client.query(`UPDATE deployment_operations SET "checkpointJson"='{}'`);
    await verifyLoss();
    await client.query('UPDATE deployment_operations SET "checkpointJson"=$1',[checkpoint]);
    const host=createPrivateLeaseHost(input);
    let phase='ONLINE_EXPANDING';
    assert.deepEqual(await host.revalidate({...pins,phase}),checkpoint);
    for(const next of ['ONLINE_ACCEPTING','ONLINE_READY','ONLINE_PUBLISHING','ONLINE_SERVING','ONLINE_ROLLBACK_PUBLISHING']){
      await host.transition(phase,next);
      phase=next;
      assert.deepEqual(await host.revalidate({...pins,phase}),checkpoint);
    }
    await assert.rejects(host.transition(phase,'ROLLED_BACK'));
    assert.equal((await client.query('SELECT pg_advisory_unlock(741936425) AS held')).rows[0].held,true);
    await client.query(`UPDATE deployment_operations SET phase='ONLINE_EXPANDING'`);
    await verifyLoss();
  }));
