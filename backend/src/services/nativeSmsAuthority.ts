import { createHash } from 'node:crypto';
import fs from 'node:fs';
import type { Prisma } from '@prisma/client';
import { directMaintenance } from './directMaintenanceCatalog';
import { syntheticIdentity } from './syntheticMaintenanceIdentity';
import { reviewProtectedSmsSources } from './protectedSmsMigration';

type Owner = Readonly<{ deploymentId: string; releaseId: string; leaseToken: string }>;
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const digest = (x: unknown): x is string => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const image = (x: unknown): x is string => typeof x === 'string' && /^sha256:[a-f0-9]{64}$/.test(x);
const fail = (): never => { throw new Error('PROTECTED_NATIVE_SMS_AUTHORITY_UNPROVEN'); };
const grantPath = '/run/sabalan-native-sms.json';
const drainPath = '/run/sabalan-native-sms-drain.json';
const installationPath = '/run/sabalan-sms-installation.json';
const holdPath = '/run/sabalan-buyer-sms-hold.json';

// Each input must already have been independently pinned and mounted by the
// protected host. Never discover a pin from the file or writable report state.
function mounted(file: string, pin: unknown, canonical = false) {
  const rows = fs.readFileSync('/proc/self/mountinfo', 'utf8').split('\n')
    .map(line => line.split(' ')).filter(parts => parts[4] === file);
  if (!digest(pin) || rows.length !== 1 || !rows[0][5].split(',').includes('ro')
    || fs.realpathSync(file) !== file) return fail();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const first = fs.fstatSync(fd, { bigint: true });
    if (!first.isFile() || first.uid !== 0n || first.nlink !== 1n || (first.mode & 0o7777n) !== 0o400n
      || first.size < 1n || first.size > 65536n) return fail();
    const bytes = fs.readFileSync(fd);
    for (const stat of [fs.fstatSync(fd, { bigint: true }), fs.lstatSync(file, { bigint: true })]) {
      if (first.dev !== stat.dev || first.ino !== stat.ino || first.size !== stat.size
        || first.ctimeNs !== stat.ctimeNs || first.mtimeNs !== stat.mtimeNs) return fail();
    }
    if (BigInt(bytes.length) !== first.size || sha(bytes) !== pin) return fail();
    const value = JSON.parse(bytes.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return fail();
    if (canonical && !bytes.equals(Buffer.from(JSON.stringify(value, Object.keys(value).sort()) + '\n'))) return fail();
    return value;
  } finally { fs.closeSync(fd); }
}

function exact(value: object, fields: string) {
  if (Object.keys(value).sort().join(' ') !== fields.split(' ').sort().join(' ')) fail();
}

// One closure per owner transaction. The kernel calls this before taking the
// ledger lock, under that lock before DDL, and again after the receipt insert.
// No grant writer, transaction creation, command dispatch or DDL lives here.
export function nativeSmsAuthority(owner: Owner, sources: ReadonlyMap<string, Buffer>) {
  const { deploymentId, releaseId, leaseToken } = owner;
  const { sqlSha256, before, after, migration, count, releaseSet } = reviewProtectedSmsSources(sources);
  const pin = process.env.DEPLOYMENT_SMS_GRANT_SHA256;
  const read = () => {
    const env = process.env;
    if (process.platform !== 'linux' || env.NODE_ENV !== 'production'
      || env.SABALAN_SYNTHETIC_MAINTENANCE_SHA256 !== undefined || syntheticIdentity()
      || env.DEPLOYMENT_SMS_INSTALLATION_SHA256 !== undefined
      || fs.lstatSync(installationPath, { throwIfNoEntry: false })
      || env.DEPLOYMENT_ACCOUNTING_GRANT_SHA256 !== undefined
      || fs.lstatSync('/run/sabalan-native-accounting.json', { throwIfNoEntry: false })
      || env.DEPLOYMENT_QA_REHEARSAL_PLAN_FILE !== undefined || env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256 !== undefined
      || env.DEPLOYMENT_INITIAL_SCHEMA_BOOTSTRAP === 'true' || !directMaintenance(env.DEPLOYMENT_TARGET_COMMIT)
      || env.DEPLOYMENT_CHECKPOINT_RUNTIME_USER !== 'sabalan_application_runtime'
      || env.DEPLOYMENT_ID !== deploymentId || deploymentId !== 'deploy-' + releaseId
      || env.DEPLOYMENT_RELEASE_ID !== releaseId || env.DEPLOYMENT_LEASE_TOKEN !== leaseToken
      || !digest(leaseToken) || env.DEPLOYMENT_SMS_GRANT_SHA256 !== pin) return fail();
    const g = mounted(grantPath, pin);
    exact(g, 'format operation release tokenSha256 target image previous system oid operator pid birth checkpoint rows releaseSet before after delivery hold worker');
    if (g.format !== 'sabalan-native-sms-tracking-grant/v1' || g.operation !== deploymentId
      || g.release !== releaseId || g.tokenSha256 !== sha(leaseToken) || g.target !== env.SABALAN_DIRECT_TARGET
      || fs.readFileSync('/app/.allocation-build-commit', 'utf8').trim() !== g.target
      || !image(g.image) || g.image !== env.DEPLOYMENT_CONTROL_IMAGE
      || !image(g.previous) || g.previous !== env.DEPLOYMENT_PREVIOUS_BACKEND_IMAGE || g.image === g.previous
      || g.releaseSet !== releaseSet || g.before !== before || g.after !== after
      || ![g.checkpoint, g.rows, g.delivery, g.hold, g.worker].every(digest)
      || typeof g.operator !== 'string' || !/^[a-z_][a-z0-9_]{0,62}$/.test(g.operator)
      || g.operator === env.DEPLOYMENT_CHECKPOINT_RUNTIME_USER
      || !Number.isSafeInteger(g.pid) || g.pid < 2 || typeof g.birth !== 'string' || !/^\d+\.\d{6}$/.test(g.birth)
      || ![g.system, g.oid].every(x => typeof x === 'string' && /^[1-9]\d*$/.test(x))) return fail();

    // Keep the original incident approval on its predecessor. The new drain
    // observation binds that exact receipt and stopped container to this run.
    const hold = mounted(holdPath, g.hold);
    const drain = mounted(drainPath, g.delivery);
    exact(drain, 'format operation target checkpoint worker image status pid exitCode oomKilled finishedAt observedAt hold');
    if (hold.format !== 'sabalan-buyer-sms-hold/v1' || typeof hold.release !== 'string'
      || !/^[a-zA-Z0-9_-]{1,43}$/.test(hold.release) || hold.operation !== 'deploy-' + hold.release
      || hold.operation === deploymentId || hold.backendImage !== g.previous || hold.system !== g.system
      || hold.oid !== g.oid || hold.unknownExcludedFromWorkerAndDirectSend !== true
      || hold.preserveForReconciliation !== true || hold.heldBuyerSms?.count !== 3 || !digest(hold.heldBuyerSms.sha256)
      || drain.format !== 'sabalan-native-sms-drain/v1' || drain.operation !== deploymentId
      || drain.target !== g.target || drain.checkpoint !== g.checkpoint || drain.hold !== g.hold
      || drain.worker !== g.worker || drain.image !== g.previous || drain.status !== 'exited'
      || drain.pid !== 0 || drain.exitCode !== 0 || drain.oomKilled !== false
      || ![drain.finishedAt, drain.observedAt].every(x => typeof x === 'string'
        && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3,9}Z$/.test(x) && Number.isFinite(Date.parse(x)))
      || Date.parse(drain.finishedAt) > Date.parse(drain.observedAt)) return fail();
    return { g, hold, drain };
  };
  read();
  let step = 0;
  let session: string | undefined;
  return async (tx: Prisma.TransactionClient, checkpoint: Record<string, unknown>): Promise<void> => {
    // Poison on failure, concurrent entry, or use after the final check.
    const phase = step;
    if (phase < 0 || phase > 2) {
      step = -2;
      return fail();
    }
    step = -1;
    const { g, hold, drain } = read();
    const source = checkpoint.sourceDatabase as Record<string, unknown> | undefined;
    const rollback = checkpoint.rollbackReleaseSet as Record<string, unknown> | undefined;
    if (checkpoint.deploymentId !== deploymentId || checkpoint.releaseId !== releaseId
      || checkpoint.targetCommit !== g.target || checkpoint.checksum !== g.checkpoint
      || checkpoint.directCatalogReceiptSha256 !== g.rows || checkpoint.accountingRowsSha256 !== undefined
      || Object.prototype.hasOwnProperty.call(checkpoint, 'smsInstallation')
      || checkpoint.syntheticBinding !== undefined || rollback?.backend !== g.previous
      || source?.name !== 'sabalanerp' || source.oid !== g.oid || source.systemIdentifier !== g.system
      || checkpoint.captureMethod !== 'PROTECTED_MAINTENANCE_COMPLETE' || checkpoint.localVerified !== true
      || checkpoint.remoteVerified !== true || checkpoint.restoreVerified !== true || checkpoint.localRestoreVerified !== true
      || checkpoint.manifestReadable !== true || !checkpoint.remotePath || !checkpoint.remoteFingerprint) return fail();
    await tx.$queryRaw`SELECT pg_catalog.pg_stat_clear_snapshot()::text`;
    const [row] = await tx.$queryRaw<Array<{ valid: boolean; session: string }>>`
      WITH ledger AS MATERIALIZED (
        SELECT migration_name, checksum, finished_at, logs, applied_steps_count
        FROM public._prisma_migrations WHERE rolled_back_at IS NULL
      ), sms AS MATERIALIZED (SELECT * FROM ledger WHERE migration_name=${migration})
      SELECT pg_backend_pid()::text || ':' || pg_current_xact_id()::text AS session,
        current_database()='sabalanerp' AND current_user=session_user AND current_user::text=${g.operator}
        AND inet_server_addr() IS NULL AND NOT pg_is_in_recovery()
        AND (pg_control_system()).system_identifier::text=${g.system}
        AND EXISTS (SELECT FROM pg_database WHERE datname=current_database() AND oid::text=${g.oid})
        AND NOT EXISTS (SELECT FROM pg_prepared_xacts)
        AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE pid NOT IN (pg_backend_pid(),${g.pid})
          AND backend_type IN ('client backend','logical replication worker','parallel worker','walsender'))
        AND EXISTS (SELECT FROM pg_stat_activity a JOIN pg_locks l USING(pid)
          WHERE a.pid=${g.pid} AND extract(epoch FROM a.backend_start)=${g.birth}::numeric
            AND a.datname='postgres' AND a.application_name=${'sabalan-lock-' + deploymentId}
            AND a.usename=current_user AND a.client_addr IS NULL AND l.database=a.datid
            AND l.locktype='advisory' AND l.granted AND l.mode='ExclusiveLock'
            AND l.classid=0 AND l.objid=741936425 AND l.objsubid=1)
        AND EXISTS (SELECT FROM pg_locks WHERE pid=pg_backend_pid() AND granted
          AND database::text=${g.oid} AND locktype='advisory' AND mode='ExclusiveLock'
          AND classid=0 AND objid=741936426 AND objsubid=1)
        AND (${phase === 0} OR EXISTS (SELECT FROM pg_locks WHERE pid=pg_backend_pid() AND granted
          AND relation='public._prisma_migrations'::regclass AND mode='ShareRowExclusiveLock'))
        AND (SELECT count(*)=${phase === 2 ? count : 558} AND count(DISTINCT migration_name)=count(*)
          AND bool_and(finished_at IS NOT NULL AND checksum IS NOT NULL)
          AND encode(sha256(convert_to(string_agg(migration_name || ':' || checksum,chr(10)
            ORDER BY migration_name COLLATE "C"),'UTF8')),'hex')=${phase === 2 ? after : before} FROM ledger)
        AND EXISTS (SELECT FROM ledger WHERE migration_name='20261227100000_paper_delivery_receipt'
          AND applied_steps_count=1 AND encode(sha256(convert_to(logs,'UTF8')),'hex')=${g.rows})
        AND NOT EXISTS (SELECT FROM public._prisma_migrations WHERE migration_name=${migration} AND rolled_back_at IS NOT NULL)
        AND (${phase !== 2} OR EXISTS (SELECT FROM sms WHERE migration_name=${migration}
          AND applied_steps_count=1 AND checksum=${sqlSha256}
          AND logs::jsonb->>'format'='sabalan-protected-current-release/v2'
          AND logs::jsonb->>'deploymentId'=d.id AND logs::jsonb->>'releaseId'=d."releaseId"
          AND logs::jsonb->>'sqlSha256'=checksum
          AND logs::jsonb->'catalogDatabase'=jsonb_build_object('name',current_database(),
            'oid',${g.oid}::text,'systemIdentifier',${g.system}::text)))
        AND (SELECT count(*)=3 AND bool_and((i."physicalExitId" IS NOT NULL AND i."manualOutageExitId" IS NULL
          AND i."sessionId" IS NOT NULL AND i."attemptCount">0 AND i."sentAt" IS NULL
          AND i."providerMessageId" IS NULL AND i."unknownAt"<d."startedAt" AND a."createdAt"<d."startedAt"
          AND NOT EXISTS (SELECT FROM public.sales_invoice_buyer_confirmations c WHERE c."initialSmsIntentId"=i.id)) IS TRUE)
          AND encode(sha256(convert_to(jsonb_agg(jsonb_build_array(to_jsonb(i),to_jsonb(a))
            ORDER BY i.id COLLATE "C")::text,'UTF8')),'hex')=${hold.heldBuyerSms.sha256}
          FROM public.dispatch_buyer_sms_intents i LEFT JOIN public.dispatch_confirmation_alerts a ON a.id=(
            SELECT alert.id FROM public.dispatch_confirmation_alerts alert WHERE alert."sessionId"=i."sessionId"
              AND alert."alertType"='BUYER_EXIT_SMS_UNKNOWN' AND alert.payload->>'smsIntentId'=i.id)
          WHERE i.status='UNKNOWN')
        AND NOT EXISTS (SELECT FROM public.dispatch_buyer_sms_intents WHERE status='SENDING')
        AND NOT EXISTS (SELECT FROM public.dispatch_delivery_code_deliveries WHERE status IN ('SENDING','UNKNOWN'))
        AND NOT EXISTS (SELECT FROM public.contract_cancellation_notices WHERE status IN ('SENDING','UNKNOWN'))
        AND NOT EXISTS (SELECT FROM public.notification_outbox WHERE status IN ('PROCESSING','UNKNOWN'))
        AND NOT EXISTS (SELECT FROM public.accounting_tax_outbox_messages WHERE status IN ('PROCESSING','UNKNOWN'))
        AND NOT EXISTS (SELECT FROM public.hr_candidate_sms_attempts WHERE "providerDeliveryState"='UNKNOWN'
          OR ("providerDeliveryState"='PENDING' AND "dispatchStartedAt" IS NOT NULL)) AS valid
      FROM public.deployment_operations d WHERE d.id=${deploymentId} AND d."releaseId"=${releaseId}
        AND d."leaseToken"=${leaseToken} AND d."activeKey"='production' AND d.phase='MUTATION_STARTED'
        AND d."targetCommit"=${g.target} AND d."completedAt" IS NULL
        AND d."leaseExpiresAt">(clock_timestamp() AT TIME ZONE 'UTC')+interval '20 seconds'
        AND d."checkpointJson"=${JSON.stringify(checkpoint)}::jsonb
        AND ${drain.finishedAt}::timestamptz >= (d."startedAt" AT TIME ZONE 'UTC')
        AND ${drain.observedAt}::timestamptz BETWEEN clock_timestamp()-interval '180 seconds' AND clock_timestamp()`;
    if (step !== -1 || row?.valid !== true || !row.session || (session !== undefined && session !== row.session)) return fail();
    session = row.session;
    read();
    step = phase + 1;
  };
}

// A protected host mounts the independently retained original installation.
// The checkpoint, catalog and routing arguments cannot supply this pin.
export function originalSmsInstallation() {
  const env = process.env;
  if (process.platform !== 'linux' || env.NODE_ENV !== 'production' || syntheticIdentity()
    || env.SABALAN_SYNTHETIC_MAINTENANCE_SHA256 !== undefined || env.DEPLOYMENT_INITIAL_SCHEMA_BOOTSTRAP === 'true'
    || env.BACKEND_RUNTIME_ROLE !== 'control' || env.SABALAN_DATABASE_TRANSPORT !== 'native-postgres-v1') return fail();
  // A checkpoint reader cannot simultaneously hold the one-time migration grant.
  if (env.DEPLOYMENT_SMS_GRANT_SHA256 !== undefined || fs.lstatSync(grantPath, { throwIfNoEntry: false })) return fail();
  const record = mounted(installationPath, env.DEPLOYMENT_SMS_INSTALLATION_SHA256, true);
  exact(record, 'database databaseOid systemIdentifier deployment_id target_commit receipt_sha256 activation_micros');
  if (Object.values(record).some(v => typeof v !== 'string') || record.database !== 'sabalanerp'
    || !/^[1-9][0-9]{0,9}$/.test(record.databaseOid) || !/^[1-9][0-9]{0,19}$/.test(record.systemIdentifier)
    || !/^deploy-[A-Za-z0-9_-]{1,43}$/.test(record.deployment_id) || !/^[a-f0-9]{40}$/.test(record.target_commit)
    || !digest(record.receipt_sha256) || !/^[1-9][0-9]{0,15}000$/.test(record.activation_micros)) return fail();
  return {
    database: { name: record.database as string, oid: record.databaseOid as string, systemIdentifier: record.systemIdentifier as string },
    installation: Object.freeze({ deploymentId: record.deployment_id as string, targetCommit: record.target_commit as string,
      receiptSha256: record.receipt_sha256, activationMicros: record.activation_micros as string }),
  };
}
