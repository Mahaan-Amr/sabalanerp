import {checkServerIdentity} from 'node:tls';
import assert from 'node:assert/strict';
import {assertProtectedLock} from './erp-protected-routing-owner.mjs';
import {assertPrivateCheckpoint} from './erp-private-expansion.mjs';

// Private subset of deploymentControl.allowedTransitions. Never authorize a terminal phase.
const phases=['ONLINE_EXPANDING','ONLINE_ACCEPTING','ONLINE_READY','ONLINE_PUBLISHING',
  'ONLINE_SERVING','ONLINE_ROLLBACK_PUBLISHING'];

// Lock before checking remaining time, even if a heartbeat held the row.
// The UPDATE and every authority predicate execute on the original connection.
const current=`WITH operation AS MATERIALIZED (
  SELECT * FROM public.deployment_operations WHERE id=$1 FOR UPDATE NOWAIT
), owned AS (
  SELECT id FROM operation
  WHERE "releaseId"=$2 AND "targetCommit"=$3 AND owner=$4 AND "leaseToken"=$5
    AND phase=$6 AND "checkpointJson"=$7::jsonb AND "activeKey"='production'
    AND "completedAt" IS NULL AND "leaseExpiresAt">clock_timestamp()+interval '30 seconds'
    AND "heartbeatAt" BETWEEN clock_timestamp()-interval '30 seconds' AND clock_timestamp()
    AND current_database()=$8 AND session_user=$9 AND current_user=session_user
    AND current_setting('TimeZone')='UTC' AND NOT pg_catalog.pg_is_in_recovery()
    AND (SELECT system_identifier::text FROM pg_catalog.pg_control_system())=$10
    AND EXISTS (SELECT FROM pg_catalog.pg_stat_activity a JOIN pg_catalog.pg_locks l USING(pid)
      WHERE a.pid=pg_backend_pid() AND a.pid=$11 AND a.backend_start::text=$12
        AND a.datid::text=$13 AND l.database=a.datid AND l.locktype='advisory'
        AND l.classid=0 AND l.objid=741936425 AND l.objsubid=1 AND l.granted AND l.mode='ExclusiveLock')
)`;
const advance=current+` UPDATE public.deployment_operations d SET phase=$14,"updatedAt"=clock_timestamp()
  FROM owned WHERE d.id=owned.id AND d.phase=$6 RETURNING d.phase`;

// The trusted parent supplies a dedicated, already held, autocommit pg.Client.
// No connection factory, heartbeat, unlock or reconnect authority belongs here.
export function createPrivateLeaseHost({repository,session,owner:original,advisory:{pid,birth},
  postgres:{port,user,ca},servingCommit,candidateCommit,reviewSha256,readCheckpoint,ownership}) {
  const owner=structuredClone(original);
  const {deploymentId,releaseId,systemIdentifier,checkpointSha256,databaseName,databaseOid,leaseToken}=owner;
  const pins={servingCommit,candidateCommit,reviewSha256,deploymentId,releaseId,systemIdentifier,checkpointSha256};
  assert.match(databaseName,/^qa_application_(?:native|restored)_[a-f0-9]{32}$/);
  for(const value of [databaseOid,systemIdentifier]) assert.match(value,/^[1-9]\d+$/);
  for(const value of [servingCommit,candidateCommit]) assert.match(value,/^[a-f0-9]{40}$/);
  for(const value of [reviewSha256,checkpointSha256]) assert.match(value,/^[a-f0-9]{64}$/);
  for(const value of [deploymentId,releaseId,owner.owner,leaseToken,user,ca,birth])
    assert.ok(typeof value==='string' && value.trim());
  assert.ok(Number.isInteger(pid) && pid>0 && Number.isInteger(port) && port>0 && port<=65535);
  const stream=session.connection.stream;
  const query=session.query.bind(session);
  let phase=phases[0],lost=false,busy=false;
  function verify() {
    ownership?.throwIfAborted();
    assert.ok(!lost && session.connection.stream===stream && stream.encrypted===true &&
      stream.authorized===true && !checkServerIdentity('127.0.0.1',stream.getPeerCertificate()) && !stream.destroyed && stream.remoteAddress==='127.0.0.1' &&
      stream.remotePort===port && session.host==='127.0.0.1' && session.port===port &&
      session.user===user && session.ssl.rejectUnauthorized===true && session.ssl.ca===ca);
    assertProtectedLock(repository);
  }
  async function check(request,next,change) {
    if (busy || lost) {
      lost=true;
      throw Error('ERP_PRIVATE_LEASE_LOST');
    }
    busy=true;
    try {
      verify();
      assert.deepEqual(request,{...pins,phase});
      if(change) assert.ok(next && phases[phases.indexOf(phase)+1]===next);
      const checkpoint=structuredClone(await readCheckpoint({...pins,phase}));
      assertPrivateCheckpoint(checkpoint,candidateCommit,owner);
      const values=[deploymentId,releaseId,candidateCommit,owner.owner,leaseToken,phase,
        JSON.stringify(checkpoint),databaseName,user,systemIdentifier,pid,birth,databaseOid];
      verify();
      const {rows}=change ? await query(advance,[...values,next]) : await query(current+' SELECT id FROM owned',values);
      verify();
      assert.deepEqual(rows,[change?{phase:next}:{id:deploymentId}]);
      if(change) phase=next;
      else return checkpoint;
    } catch {
      lost=true;
      throw Error('ERP_PRIVATE_LEASE_LOST');
    } finally {busy=false;}
  }
  return Object.freeze({
    revalidate:request=>check(request,undefined,false),
    transition:(from,to)=>check({...pins,phase:from},to,true),
  });
}
