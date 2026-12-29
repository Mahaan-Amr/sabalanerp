import { syntheticIdentity, seedDigest } from './syntheticMaintenanceIdentity';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';

const file = '/run/sabalan-native-accounting.json';
const fail = (): never => { throw new Error('PROTECTED_NATIVE_ACCOUNTING_AUTHORITY_UNPROVEN'); };
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
type Owner = { deploymentId: string; releaseId: string; leaseToken: string };

// Mounted by the host for the single migration command, outside writable
// recovery state. A flag, a SQL plan, or a stale grant cannot authorize DDL.
export function nativeAccountingAuthority(owner: Owner, releaseSet: string, reader: boolean | 'day' | 'paper' = false, current = false) {
  const env = process.env;
  if (process.platform !== 'linux' || env.BACKEND_RUNTIME_ROLE !== 'control'
    || env.NODE_ENV !== 'production' || env.SABALAN_DATABASE_TRANSPORT !== 'native-postgres-v1'
    || env.DEPLOYMENT_MODE !== 'release' || env.DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY !== 'erp-only'
    || env.DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY !== 'erp-only'
    || env.DEPLOYMENT_CHECKPOINT_RUNTIME_USER !== 'sabalan_application_runtime'
    || env.DEPLOYMENT_ID !== owner.deploymentId || owner.deploymentId !== 'deploy-' + owner.releaseId
    || env.DEPLOYMENT_RELEASE_ID !== owner.releaseId || env.DEPLOYMENT_LEASE_TOKEN !== owner.leaseToken
    || !/^[a-f0-9]{64}$/.test(owner.leaseToken)) fail();
  const read = () => {
    const mounts = fs.readFileSync('/proc/self/mountinfo','utf8').split('\n').map(line => line.split(' '))
      .filter(parts => parts[4] === file);
    if (mounts.length !== 1 || !mounts[0][5].split(',').includes('ro') || fs.realpathSync(file) !== file) fail();
    const fd = fs.openSync(file,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const a = fs.fstatSync(fd,{ bigint: true });
      if (!a.isFile() || a.uid !== 0n || a.nlink !== 1n || (a.mode & 0o7777n) !== 0o400n
        || a.size < 1n || a.size > 4096n) fail();
      const raw = fs.readFileSync(fd), b = fs.lstatSync(file,{ bigint: true });
      if (a.ino !== b.ino || a.dev !== b.dev || a.ctimeNs !== b.ctimeNs || a.mtimeNs !== b.mtimeNs
        || BigInt(raw.length) !== a.size || sha(raw) !== env.DEPLOYMENT_ACCOUNTING_GRANT_SHA256) fail();
      return JSON.parse(raw.toString('utf8'));
    } finally { fs.closeSync(fd); }
  };
  const isolated = syntheticIdentity();
  const phase = isolated && process.argv[1]?.endsWith('/deployment-synthetic-migrations.js')
    && process.argv[2] === '--seal' && process.argv.length === 3 ? 'MIGRATIONS_APPLIED' : 'MUTATION_STARTED';
  const grant = read();
  if ((current && reader) || (isolated && typeof reader !== 'boolean')) fail();
  if (current && !isolated) fail();
  if (isolated && (isolated.stage !== (reader ? 'reader' : current ? 'current' : 'accounting')
    || grant.binding !== env.SABALAN_SYNTHETIC_MAINTENANCE_SHA256 || grant.delivery !== isolated.delivery
    || grant.system !== isolated.system || grant.oid !== isolated.oid || grant.database !== isolated.database)) fail();
  if (!isolated && (grant.binding !== undefined || grant.database !== undefined)) fail();
  const format = current ? 'sabalan-synthetic-current-grant/v1' : reader === 'paper' ? 'sabalan-native-paper-receipt-grant/v1'
    : reader === 'day' ? 'sabalan-native-attendance-day-grant/v1' : reader ? 'sabalan-native-reader-grant/v1' : 'sabalan-native-accounting-grant/v1';
  if (grant.format !== format
    || (reader && grant.target !== env.SABALAN_DIRECT_TARGET) || grant.operation !== owner.deploymentId
    || grant.tokenSha256 !== sha(owner.leaseToken) || grant.releaseSet !== releaseSet
    || !/^[0-9a-f]{40}$/.test(grant.target) || grant.target !== env.DEPLOYMENT_TARGET_COMMIT
    || fs.readFileSync('/app/.allocation-build-commit','utf8').trim() !== grant.target
    || !/^sha256:[0-9a-f]{64}$/.test(grant.image) || grant.image !== env.DEPLOYMENT_CONTROL_IMAGE
    || grant.previous !== env.DEPLOYMENT_PREVIOUS_BACKEND_IMAGE || grant.previous === grant.image
    || !/^sha256:[0-9a-f]{64}$/.test(grant.previous)
    || ![grant.checkpoint, grant.rows, grant.delivery].every(x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x))
    || !Number.isSafeInteger(grant.pid) || grant.pid < 2 || !/^\d+\.\d{6}$/.test(grant.birth)
    || !/^[1-9]\d*$/.test(grant.system) || !/^[1-9]\d*$/.test(grant.oid)) fail();
  return async (tx: Prisma.TransactionClient, checkpoint: Record<string, unknown>) => {
    read();
    if (isolated) {
      const identity = syntheticIdentity();
      const source = checkpoint.sourceDatabase as Record<string, unknown> | undefined;
      if (!identity || identity.operation !== isolated.operation || checkpoint.syntheticBinding !== grant.binding
        || (current && (checkpoint.syntheticSeedDigest !== seedDigest || checkpoint.syntheticPrefixSha256 !== isolated.prefixPin))
        || source?.name !== isolated.database
        || source.oid !== isolated.oid || source.systemIdentifier !== isolated.system) fail();
    }
    if (checkpoint.checksum !== grant.checkpoint || (current
      ? grant.rows !== seedDigest || checkpoint.accountingRowsSha256 !== undefined || checkpoint.directCatalogReceiptSha256 !== undefined
      : reader
      ? checkpoint.directCatalogReceiptSha256 !== grant.rows || checkpoint.accountingRowsSha256 !== undefined
      : checkpoint.accountingRowsSha256 !== grant.rows)
      || checkpoint.targetCommit !== grant.target || checkpoint.captureMethod !== 'PROTECTED_MAINTENANCE_COMPLETE'
      || checkpoint.localRestoreVerified !== true || !checkpoint.remotePath || !checkpoint.remoteFingerprint) fail();
    await tx.$queryRaw`SELECT pg_catalog.pg_stat_clear_snapshot()::text`;
    const [row] = await tx.$queryRaw<{ valid: boolean }[]>`
      SELECT current_database()=${isolated?.database ?? 'sabalanerp'} AND current_user=session_user
        AND inet_server_addr() IS NULL AND NOT pg_is_in_recovery()
        AND (pg_control_system()).system_identifier::text=${grant.system}
        AND EXISTS (SELECT FROM pg_database WHERE datname=current_database() AND oid::text=${grant.oid})
        AND NOT EXISTS (SELECT FROM pg_prepared_xacts)
        AND EXISTS (SELECT FROM public.deployment_operations WHERE id=${owner.deploymentId}
          AND "targetCommit"=${grant.target} AND "completedAt" IS NULL AND phase=${phase})
        AND EXISTS (SELECT FROM pg_stat_activity a JOIN pg_locks l USING(pid)
          WHERE a.pid=${grant.pid} AND extract(epoch FROM a.backend_start)=${grant.birth}::numeric
          AND a.datname='postgres' AND a.application_name=${'sabalan-lock-' + owner.deploymentId}
          AND a.usename=current_user AND a.client_addr IS NULL AND l.database=a.datid
          AND l.locktype='advisory' AND l.granted AND l.mode='ExclusiveLock'
          AND l.classid=0 AND l.objid=741936425 AND l.objsubid=1) AS valid`;
    if (row?.valid !== true) fail();
  };
}
