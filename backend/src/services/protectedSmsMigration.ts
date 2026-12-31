import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Prisma } from '@prisma/client';
import {
  LOGICAL_CATALOG_RECEIPT, catalogHash, isCatalogDatabaseIdentity, logicalCatalogHash, sameCatalogDatabase,
  type CatalogDatabaseIdentity, type SmsInstallation,
} from './protectedCatalogPortability';

const sms = '20261228170000_sms_tracking';
const paper = '20261227100000_paper_delivery_receipt';
const sqlSha256 = '67eb830d856e7bd55345c758eb631970d611086a93bbabe7d0663f47e5a49dfa';
const before = '10c11e96e950fe14640bbadd075ac51dfb1c261cf2bc2d4c01d74766df9b69d6';
const after = '07f8c1c934499b78dd4b0bcd44ffe340af46ad9a158ddea52b87fe77a9cc2218';
const measurement = '20261228131500_project_return_measurement_modes';
const measurementHash = '0fff1b8c2b4ce3cfdf2fec88d90d49c93cef4687dae5031859be65f7cc75950a';
const measuredAfter = '5535053d0dc2a441ef523e00abb8100cf9033eeec4ea56c193b1922af930a1a4';
const intermediate = 'e527e8a317109fe677bac6fcaa13b6be69307fa0576296a00b50671bfb24fa68';
const loadings = '20261230160000_multiple_loadings_per_admission';
const loadingsHash = '26447b978b3bde7c18a32882d07b2ca9feb54a240e10c23c66e97cae028c1213';
const loadingsAfter = '9658ba17597e635e2648b6c81ce4185cf6513dbf10aeddde87b5cb77fdb0ff22';
const runtime = 'sabalan_application_runtime';
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
type Sources = ReadonlyMap<string, Buffer>;
type Tx = Prisma.TransactionClient;

function requireSms(ok: unknown, code: string): asserts ok {
  if (!ok) throw Object.assign(new Error(code), { code });
}

function ledgerDigest(rows: Map<string, string>) {
  return sha([...rows.keys()].sort().map(name => name + ':' + rows.get(name)).join('\n'));
}

function verifyLedger(rows: Map<string, string>, installed: boolean) {
  const names = [...rows.keys()].sort();
  requireSms(names.length === (installed ? 559 : 558) && names.at(-1) === (installed ? sms : paper)
    && ledgerDigest(rows) === (installed ? after : before),
    'SMS_MIGRATION_HISTORY_CHANGED');
}

function pinnedSource(sources: Sources) {
  const hashes = new Map<string, string>();
  for (const [name, bytes] of sources) {
    requireSms(/^\d{14}_[a-z0-9_]+$/.test(name) && Buffer.isBuffer(bytes) && !hashes.has(name),
      'SMS_MIGRATION_SOURCE_INVALID');
    hashes.set(name, sha(bytes));
  }
  const measured = sources.get(measurement)?.toString('utf8');
  const grouped = sources.get(loadings)?.toString('utf8');
  if (grouped !== undefined) {
    requireSms(measured !== undefined && hashes.size === 561 && ledgerDigest(hashes) === loadingsAfter
      && hashes.get(loadings) === loadingsHash && sha(grouped) === loadingsHash, 'LOADINGS_MIGRATION_SOURCE_CHANGED');
    hashes.delete(loadings);
  }
  if (measured !== undefined) {
    requireSms(hashes.get(measurement) === measurementHash && sha(measured) === measurementHash
      && hashes.size === 560 && ledgerDigest(hashes) === measuredAfter, 'MEASUREMENT_MIGRATION_SOURCE_CHANGED');
    hashes.delete(measurement);
  }
  verifyLedger(hashes, true);
  const bytes = sources.get(sms);
  requireSms(bytes && hashes.get(sms) === sqlSha256, 'SMS_MIGRATION_SOURCE_CHANGED');
  // Only immutable text survives the first await. Recheck the exact bytes used.
  const text = bytes.toString('utf8');
  requireSms(sha(text) === sqlSha256, 'SMS_MIGRATION_SOURCE_CHANGED');
  hashes.delete(sms);
  verifyLedger(hashes, false);
  return { text, hashes, measured, grouped };
}

// No SQL, authority, or transaction handle leaves the offline review.
export function reviewProtectedSmsSources(sources: Sources) {
  const { measured, grouped } = pinnedSource(sources);
  const combined = measured !== undefined;
  return { migration: sms, sqlSha256, before, after: grouped ? loadingsAfter : combined ? measuredAfter : after,
    count: grouped ? 561 : combined ? 560 : 559,
    releaseSet: grouped ? sha([measurementHash, sqlSha256, loadingsHash].join('\n')) : combined ? sha([measurementHash, sqlSha256].join('\n')) : sqlSha256,
    productionAdmission: false } as const;
}

// The host must request this specific plan. It never grants DDL permission.
export async function verifySmsPredecessor(input: Sources, applied: ReadonlySet<string>) {
  const { hashes, measured, grouped } = pinnedSource(input);
  const predecessors = new Map(input);
  predecessors.delete(measurement);
  predecessors.delete(loadings);
  const combined = measured !== undefined;
  requireSms(applied.size === hashes.size && [...hashes.keys()].every(name => applied.has(name)),
    'SMS_PAPER_HISTORY_REQUIRED');
  predecessors.delete(sms);
  const { verifyPaperReceipt } = await import('./protectedBridgeMigrations');
  const { prisma } = await import('../lib/prisma');
  const pending = await verifyPaperReceipt(prisma, predecessors, applied, combined);
  requireSms(pending.length === 0, 'SMS_PAPER_HISTORY_REQUIRED');
  return { migration: sms, sqlSha256, before, after: grouped ? loadingsAfter : combined ? measuredAfter : after,
    pending: grouped ? [measurement, sms, loadings] : combined ? [measurement, sms] : [sms], productionAdmission: false } as const;
}

async function history(tx: Tx, receipt?: string, measurementLogs?: string, loadingsLogs?: string) {
  const rows = await tx.$queryRaw<Array<{
    name: string; checksum: string; finished: boolean; steps: number; logs: string | null;
  }>>`SELECT migration_name AS name, checksum, finished_at IS NOT NULL AND rolled_back_at IS NULL AS finished,
      applied_steps_count AS steps, CASE WHEN migration_name IN (${sms}, ${paper}, ${measurement}, ${loadings}) THEN logs END AS logs
    FROM public._prisma_migrations WHERE rolled_back_at IS NULL OR migration_name IN (${sms}, ${measurement}, ${loadings})`;
  const hashes = new Map<string, string>();
  for (const row of rows) {
    requireSms(row.finished && !hashes.has(row.name), 'SMS_MIGRATION_HISTORY_INVALID');
    if (row.name === sms) requireSms(receipt && row.steps === 1 && row.logs === receipt, 'SMS_RECEIPT_CHANGED');
    hashes.set(row.name, row.checksum);
  }
  if (loadingsLogs !== undefined) {
    const entry = rows.find(row => row.name === loadings);
    requireSms(receipt && measurementLogs && entry?.steps === 1 && entry.logs === loadingsLogs
      && entry.checksum === loadingsHash && ledgerDigest(hashes) === loadingsAfter, 'LOADINGS_LEDGER_CHANGED');
    hashes.delete(loadings);
  }
  if (measurementLogs !== undefined) {
    const entry = rows.find(row => row.name === measurement);
    requireSms(entry?.steps === 1 && entry.logs === measurementLogs && entry.checksum === measurementHash
      && ledgerDigest(hashes) === (receipt ? measuredAfter : intermediate), 'MEASUREMENT_LEDGER_CHANGED');
    hashes.delete(measurement);
  }
  verifyLedger(hashes, receipt !== undefined);
  const prior = rows.find(row => row.name === paper);
  requireSms(prior?.logs && prior.steps === 1, 'SMS_PAPER_HISTORY_REQUIRED');
  return prior.logs;
}

// Paper is the last receipt understood by the previous catalog reader.
// Never mistake a 559 database or partial SMS install for that predecessor.
export async function assertSmsBaseline(tx: Tx, paperLogs: string) {
  requireSms(await history(tx) === paperLogs, 'SMS_PAPER_RECEIPT_CHANGED');
  const [schema] = await tx.$queryRaw<Array<{ absent: boolean }>>`SELECT
    to_regclass('public.sms_tracking_activation') IS NULL
    AND to_regclass('public.sms_delivery_records') IS NULL AS absent`;
  requireSms(schema?.absent === true, 'SMS_BASELINE_SCHEMA_CHANGED');
}

async function readSmsState(tx: Tx, installing: boolean) {
  const [state] = await tx.$queryRaw<Array<{ valid: boolean; activationMicros: string }>>`
    SELECT (SELECT (extract(epoch FROM "effectiveAt") * 1000000)::bigint::text
            FROM public.sms_tracking_activation WHERE id=1) AS "activationMicros",
      (SELECT count(*)=1 AND max(id)=1 AND isfinite(max("effectiveAt"))
      AND max("effectiveAt")<=clock_timestamp()::timestamptz(3) FROM public.sms_tracking_activation)
      AND (${installing}::boolean IS FALSE OR NOT EXISTS (SELECT FROM public.sms_delivery_records))
      AND (SELECT count(*)=2 AND bool_and(
        NOT pg_has_role(r.oid,c.relowner,'MEMBER')
        AND NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid=c.oid AND attacl IS NOT NULL)
        AND NOT EXISTS (SELECT FROM aclexplode(c.relacl) WHERE grantee=0)
        AND (SELECT array_agg(privilege_type ORDER BY privilege_type COLLATE "C")
             FROM aclexplode(c.relacl) WHERE grantee=r.oid)
          IS NOT DISTINCT FROM CASE WHEN c.relname='sms_tracking_activation' THEN ARRAY['SELECT']
            ELSE ARRAY['INSERT','SELECT','UPDATE'] END
        AND has_table_privilege(r.oid,c.oid,'SELECT')
        AND has_table_privilege(r.oid,c.oid,'INSERT')=(c.relname='sms_delivery_records')
        AND has_table_privilege(r.oid,c.oid,'UPDATE')=(c.relname='sms_delivery_records')
        AND NOT has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE,REFERENCES,TRIGGER')
        AND NOT has_table_privilege(r.oid,c.oid,
          'SELECT WITH GRANT OPTION,INSERT WITH GRANT OPTION,UPDATE WITH GRANT OPTION'))
        FROM pg_class c CROSS JOIN pg_roles r WHERE r.rolname=${runtime}
          AND c.oid IN ('public.sms_tracking_activation'::regclass,'public.sms_delivery_records'::regclass)) AS valid`;
  requireSms(state?.valid && typeof state.activationMicros === 'string'
    && /^[1-9][0-9]{0,15}000$/.test(state.activationMicros), 'SMS_RUNTIME_ACCESS_UNPROVEN');
  return state.activationMicros;
}

// Only for a caller that has authenticated the installation reference and
// checked the full catalog projection. This check grants no release authority.
// Compare the frozen source rows inside the DDL transaction. Only aggregate
// digests leave PostgreSQL. Independent Worker admission still requires its
// own census, including eligibility, incident holds and external effects.
async function frozenSmsQueues(tx: Tx) {
  return tx.$queryRaw<Array<{ kind: string; total: string; digest: string }>>`
    WITH items(kind, payload) AS (
      SELECT 'buyer', jsonb_build_array(to_jsonb(b), e."occurredAt", m."actualOccurredAt")
        FROM public.dispatch_buyer_sms_intents b
        LEFT JOIN public.guard_physical_exits e ON e.id=b."physicalExitId"
        LEFT JOIN public.manual_outage_exits m ON m.id=b."manualOutageExitId"
      UNION ALL
      SELECT 'delivery', jsonb_build_array(to_jsonb(d), r."createdAt", e."occurredAt", m."actualOccurredAt")
        FROM public.dispatch_delivery_code_deliveries d
        LEFT JOIN public.dispatch_delivery_receipts r ON r.id=d."receiptId"
        LEFT JOIN public.guard_physical_exits e ON e.id=r."physicalExitId"
        LEFT JOIN public.manual_outage_exits m ON m.id=r."manualOutageExitId"
      UNION ALL SELECT 'recovery', to_jsonb(r) FROM public.dispatch_delivery_code_recoveries r
      UNION ALL SELECT 'cancellation', to_jsonb(n) FROM public.contract_cancellation_notices n
      UNION ALL SELECT 'attempt', to_jsonb(a) FROM public.contract_cancellation_notice_attempts a
      UNION ALL SELECT 'hiring', to_jsonb(h) FROM public.hr_candidate_sms_attempts h
    ), fingerprints AS (
      SELECT kind, sha256(convert_to(payload::text,'UTF8')) AS fingerprint FROM items
    )
    SELECT kind, count(*)::text AS total,
      encode(sha256(string_agg(fingerprint, ''::bytea ORDER BY fingerprint)), 'hex') AS digest
    FROM fingerprints GROUP BY kind ORDER BY kind COLLATE "C"`;
}

async function assertMeasurementConstraint(tx: Tx) {
  const [basis] = await tx.$queryRaw<Array<{ valid: boolean }>>`SELECT
    count(*)=1 AND bool_and(conname='project_return_item_calculation_basis_check'
      AND contype='c' AND convalidated AND conislocal AND coninhcount=0 AND NOT connoinherit
      AND NOT condeferrable AND NOT condeferred) AS valid
    FROM pg_catalog.pg_constraint WHERE conrelid='public.project_return_version_items'::regclass
      AND conname IN ('project_return_item_calculation_unit_check','project_return_item_calculation_basis_check')`;
  requireSms(basis?.valid === true, 'MEASUREMENT_CATALOG_CHANGED');
}

async function assertInstalledSmsState(tx: Tx, paperLogs: string, smsLogs: string,
  reference: Readonly<{ receiptSha256: string; activationMicros: string }>, measurementLogs?: string, loadingsLogs?: string) {
  requireSms(smsLogs && catalogHash(smsLogs) === reference.receiptSha256, 'SMS_RECEIPT_CHANGED');
  requireSms(await history(tx, smsLogs, measurementLogs, loadingsLogs) === paperLogs, 'SMS_PAPER_RECEIPT_CHANGED');
  requireSms(await readSmsState(tx, false) === reference.activationMicros, 'SMS_ACTIVATION_CHANGED');
}

// Keep the SMS epoch separate from the Paper reader. The caller must independently
// authenticate the installation, then compare the logical projection on the
// source or restored database before accepting the returned receipt.
export async function readInstalledSmsReceipt(tx: Tx, sources: Sources, paperLogs: string,
  files: ReadonlyArray<{ name: string; sha256: string }>, reference: SmsInstallation) {
  const { hashes, measured, grouped } = pinnedSource(sources);
  requireSms(files.length === 119 && files.at(-1)?.name === paper
    && new Set(files.map(file => file.name)).size === files.length
    && files.every(file => hashes.get(file.name) === file.sha256), 'SMS_PAPER_HISTORY_REQUIRED');
  const rows = await tx.$queryRaw<Array<{ logs: string | null }>>`SELECT logs FROM public._prisma_migrations
    WHERE migration_name=${sms}`;
  const logs = rows[0]?.logs;
  requireSms(rows.length === 1 && logs && catalogHash(logs) === reference.receiptSha256, 'SMS_RECEIPT_CHANGED');
  const receipt = JSON.parse(logs);
  const digests = files.map(file => file.sha256);
  let measurementLogs: string | undefined;
  if (measured !== undefined) {
    const [row] = await tx.$queryRaw<Array<{ logs: string }>>`SELECT p.logs
      FROM public._prisma_migrations p JOIN public._prisma_migrations s ON p.finished_at<=s.started_at
      WHERE p.migration_name=${measurement} AND s.migration_name=${sms} AND p.started_at<=p.finished_at`;
    requireSms(row?.logs && catalogHash(row.logs) === receipt?.measurementReceiptSha256, 'MEASUREMENT_RECEIPT_CHANGED');
    await assertMeasurementConstraint(tx);
    measurementLogs = row.logs;
    const prior = JSON.parse(row.logs);
    digests.push(measurementHash);
    requireSms(prior.format === LOGICAL_CATALOG_RECEIPT && prior.sqlSha256 === measurementHash
      && prior.order === files.length && prior.releaseSetSha256 === sha(digests.join('\n'))
      && prior.deploymentId === receipt.deploymentId && prior.releaseId === receipt.releaseId
      && isDeepStrictEqual(prior.catalogDatabase, receipt.catalogDatabase)
      && /^[a-f0-9]{64}$/.test(prior.catalogSha256), 'MEASUREMENT_RECEIPT_CHANGED');
  } else requireSms(receipt?.measurementReceiptSha256 === undefined, 'MEASUREMENT_RECEIPT_CHANGED');
  let loadingsLogs: string | undefined;
  if (grouped) {
    const [entry] = await tx.$queryRaw<Array<{ logs: string }>>`SELECT l.logs
      FROM public._prisma_migrations l JOIN public._prisma_migrations s ON s.finished_at<=l.started_at
      WHERE l.migration_name=${loadings} AND s.migration_name=${sms} AND l.started_at<=l.finished_at`;
    requireSms(entry?.logs && catalogHash(entry.logs) === receipt?.loadingsReceiptSha256, 'LOADINGS_RECEIPT_CHANGED');
    loadingsLogs = entry.logs;
    requireSms(isDeepStrictEqual(JSON.parse(entry.logs), {
      format: LOGICAL_CATALOG_RECEIPT, sqlSha256: loadingsHash, order: digests.length + 1,
      releaseSetSha256: receipt.releaseSetSha256, catalogDatabase: receipt.catalogDatabase,
      catalogSha256: receipt.catalogSha256, deploymentId: receipt.deploymentId, releaseId: receipt.releaseId,
      quantityProofSha256: null, dutyRows: null, sequenceProofSha256: null,
    }), 'LOADINGS_RECEIPT_CHANGED');
  } else requireSms(receipt?.loadingsReceiptSha256 === undefined, 'LOADINGS_RECEIPT_CHANGED');
  requireSms(receipt?.format === LOGICAL_CATALOG_RECEIPT && receipt.sqlSha256 === sqlSha256
    && receipt.order === digests.length && receipt.deploymentId === reference.deploymentId
    && receipt.releaseId === reference.deploymentId.slice(7)
    && receipt.releaseSetSha256 === sha([...digests, sqlSha256, ...(grouped ? [loadingsHash] : [])].join('\n'))
    && isCatalogDatabaseIdentity(receipt.catalogDatabase) && typeof receipt.catalogSha256 === 'string'
    && /^[a-f0-9]{64}$/.test(receipt.catalogSha256), 'SMS_RECEIPT_CHANGED');
  await assertInstalledSmsState(tx, paperLogs, logs, reference, measurementLogs, loadingsLogs);
  return { migrationName: sms, loadingsName: grouped ? loadings : undefined, measurementName: measured === undefined ? undefined : measurement, logs, receipt: { format: LOGICAL_CATALOG_RECEIPT,
    catalogDatabase: receipt.catalogDatabase as CatalogDatabaseIdentity, catalogSha256: receipt.catalogSha256 as string,
    deploymentId: reference.deploymentId, releaseId: reference.deploymentId.slice(7) } } as const;
}

// Internal Maintenance command only. Resolve the packaged bytes here so no
// caller can inject a client, source, authority, checkpoint or transaction.
export async function installNativeSmsUnderLease() {
  const { packagedSmsSources, directMaintenance } = await import('./directMaintenanceCatalog');
  requireSms(process.argv.length === 3 && process.argv[2] === '--apply-native-sms-tracking'
    && directMaintenance(process.env.DEPLOYMENT_TARGET_COMMIT), 'SMS_INSTALLATION_CONTEXT_INVALID');
  return applyProtectedSmsMigration(packagedSmsSources());
}

// Private by design. Only immutable source bytes enter; no injected client,
// lease, grant verifier, precomputed catalog, or preselected transaction.
async function applyProtectedSmsMigration(input: Sources) {
  const sources = new Map([...input].map(([name, bytes]) => [name, Buffer.from(bytes)] as const));
  const { text, hashes, measured, grouped } = pinnedSource(sources);
  const { protectedBoundary, smsCheckpointUnderLease, inspectSmsPredecessor, catalogProjection } =
    await import('./protectedBridgeMigrations');
  const owner = Object.freeze({ deploymentId: process.env.DEPLOYMENT_ID ?? '',
    releaseId: process.env.DEPLOYMENT_RELEASE_ID ?? '', leaseToken: process.env.DEPLOYMENT_LEASE_TOKEN ?? '' });
  const { nativeSmsAuthority } = await import('./nativeSmsAuthority');
  const assertSmsAuthority = nativeSmsAuthority(owner, sources);
  const boundary = protectedBoundary(owner);
  boundary();
  const { prisma } = await import('../lib/prisma');
  const committed = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT set_config('lock_timeout','1000ms',true), set_config('statement_timeout','90000ms',true),
      set_config('search_path','public',true)`;
    const [lock] = await tx.$queryRaw<Array<{ owned: boolean }>>`
      SELECT pg_try_advisory_xact_lock(741936426::bigint) AS owned`;
    requireSms(lock?.owned === true, 'SMS_TRANSACTION_LOCK_UNAVAILABLE');
    const checkOwner = async (final: boolean) => {
      boundary();
      const checkpoint = await smsCheckpointUnderLease(tx, owner, final);
      const remote = checkpoint.remoteFingerprint as { size?: number; mtimeMs?: number } | undefined;
      const compatibility = checkpoint.compatibility as { local?: { compatible?: boolean }; remote?: { compatible?: boolean } } | undefined;
      requireSms(checkpoint.id === owner.deploymentId && checkpoint.deploymentId === owner.deploymentId
        && checkpoint.releaseId === owner.releaseId && typeof checkpoint.remotePath === 'string' && checkpoint.remotePath
        && typeof checkpoint.size === 'number' && Number.isSafeInteger(checkpoint.size) && checkpoint.size > 0
        && remote?.size === checkpoint.size && typeof remote.mtimeMs === 'number'
        && Number.isFinite(remote.mtimeMs) && remote.mtimeMs > 0
        && compatibility?.local?.compatible === true && compatibility.remote?.compatible === true
        && checkpoint.syntheticBinding === undefined && checkpoint.accountingRowsSha256 === undefined
        && checkpoint.targetCommit === process.env.SABALAN_DIRECT_TARGET
        && typeof checkpoint.targetCommit === 'string' && /^[a-f0-9]{40}$/.test(checkpoint.targetCommit)
        && checkpoint.captureMethod === 'PROTECTED_MAINTENANCE_COMPLETE'
        && checkpoint.localVerified === true && checkpoint.remoteVerified === true
        && checkpoint.restoreVerified === true && checkpoint.localRestoreVerified === true
        && checkpoint.manifestReadable === true && typeof checkpoint.checksum === 'string'
        && /^[a-f0-9]{64}$/.test(checkpoint.checksum), 'SMS_CHECKPOINT_UNPROVEN');
      await assertSmsAuthority(tx, checkpoint);
      boundary();
      return checkpoint;
    };
    const checkpoint = await checkOwner(false);
    const [guard] = await tx.$queryRaw<Array<{ valid: boolean }>>`
      SELECT current_database()='sabalanerp' AND current_user=session_user
        AND current_schema()='public' AND current_setting('search_path')='public'
        AND pg_my_temp_schema()=0 AND NOT pg_is_in_recovery()
        AND (SELECT setting::int BETWEEN 1 AND 1000 FROM pg_settings WHERE name='lock_timeout')
        AND (SELECT setting::int BETWEEN 1 AND 90000 FROM pg_settings WHERE name='statement_timeout')
        AND EXISTS (SELECT FROM pg_locks WHERE pid=pg_backend_pid() AND granted
          AND locktype='advisory' AND classid=0 AND objid=741936426 AND objsubid=1 AND mode='ExclusiveLock')
        AND EXISTS (SELECT FROM pg_roles WHERE rolname=${runtime} AND rolcanlogin AND NOT rolsuper
          AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication AND NOT rolbypassrls
          AND NOT pg_has_role(oid,current_user::regrole,'MEMBER'))
        AND to_regclass('public.sms_tracking_activation') IS NULL
        AND to_regclass('public.sms_delivery_records') IS NULL AS valid`;
    requireSms(guard?.valid, 'SMS_TRANSACTION_BOUNDARY_UNPROVEN');
    await tx.$executeRaw`LOCK TABLE public._prisma_migrations IN SHARE ROW EXCLUSIVE MODE`;
    const logs = await history(tx);
    // history() just proved all 558 names and checksums under the ledger lock.
    const predecessors = new Map(sources);
    predecessors.delete(sms);
    predecessors.delete(measurement);
    predecessors.delete(loadings);
    const { files: paperFiles, scope: paperScope } =
      await inspectSmsPredecessor(tx, owner, predecessors, new Set(hashes.keys()));
    const prior = JSON.parse(logs);
    const [catalogDatabase] = await tx.$queryRaw<CatalogDatabaseIdentity[]>`
      SELECT current_database() AS name, oid::text AS oid,
        (pg_control_system()).system_identifier::text AS "systemIdentifier"
      FROM pg_database WHERE datname=current_database()`;
    requireSms(isCatalogDatabaseIdentity(catalogDatabase) && isCatalogDatabaseIdentity(checkpoint.sourceDatabase)
      && sameCatalogDatabase(checkpoint.sourceDatabase, catalogDatabase)
      // captureProtectedCatalogSource fingerprints the original UTF-8 logs.
      && checkpoint.directCatalogReceiptSha256 === catalogHash(logs), 'SMS_CHECKPOINT_CHANGED');
    const order = paperFiles.length;
    const digests = paperFiles.map(file => file.sha256);
    requireSms(order === 119 && paperFiles.at(-1)?.name === paper
      && new Set(paperFiles.map(file => file.name)).size === order
      && paperFiles.every(file => hashes.get(file.name) === file.sha256)
      && prior.format === LOGICAL_CATALOG_RECEIPT && prior.sqlSha256 === hashes.get(paper)
      && prior.order === order - 1 && prior.releaseSetSha256 === sha(digests.join('\n'))
      && prior.catalogSha256 === logicalCatalogHash(await catalogProjection(tx, paperScope)),
      'SMS_PAPER_CATALOG_CHANGED');

    // Lines in the exact 0804b08c blob. Keep the DO body intact, including
    // its internal semicolons. No caller-supplied statement or identifier.
    const lines = text.trimEnd().split('\n');
    requireSms(lines.length === 30, 'SMS_MIGRATION_SOURCE_CHANGED');
    requireSms(isDeepStrictEqual(await checkOwner(false), checkpoint), 'SMS_CHECKPOINT_CHANGED');
    await tx.$executeRaw`LOCK TABLE public.dispatch_buyer_sms_intents, public.dispatch_delivery_code_deliveries,
      public.dispatch_delivery_receipts, public.guard_physical_exits, public.manual_outage_exits,
      public.dispatch_delivery_code_recoveries, public.contract_cancellation_notices,
      public.contract_cancellation_notice_attempts, public.hr_candidate_sms_attempts IN SHARE MODE`;
    const frozen = await frozenSmsQueues(tx);
    boundary();
    let measurementLogs: string | undefined;
    if (measured !== undefined) {
      // Only the pinned 31-line source can reach this transaction. Validate
      // the replacement before retiring the legacy check. No intermediate commit.
      const ddl = measured.trimEnd().split('\n');
      requireSms(ddl.length === 31 && paperScope.tables.includes('project_return_version_items'),
        'MEASUREMENT_MIGRATION_SOURCE_CHANGED');
      for (const [start, end] of [[0, 25], [25, 28], [28, 31]]) {
        await tx.$executeRawUnsafe(ddl.slice(start, end).join('\n'));
      }
      await assertMeasurementConstraint(tx);
      digests.push(measurementHash);
      paperScope.appliedNames.add(measurement);
      measurementLogs = JSON.stringify({ format: LOGICAL_CATALOG_RECEIPT, sqlSha256: measurementHash, order,
        releaseSetSha256: sha(digests.join('\n')), catalogDatabase,
        catalogSha256: logicalCatalogHash(await catalogProjection(tx, paperScope)),
        deploymentId: owner.deploymentId, releaseId: owner.releaseId,
        quantityProofSha256: null, dutyRows: null, sequenceProofSha256: null });
      await tx.$executeRaw`INSERT INTO public._prisma_migrations
        (id,checksum,finished_at,migration_name,logs,started_at,applied_steps_count)
        VALUES (${randomUUID()},${measurementHash},clock_timestamp(),${measurement},${measurementLogs},statement_timestamp(),1)`;
      requireSms(await history(tx, undefined, measurementLogs) === logs, 'SMS_PAPER_RECEIPT_CHANGED');
      boundary();
    }
    for (const [start, end] of [[0, 5], [5, 18], [18, 19], [19, 20], [20, 21], [21, 29], [29, 30]]) {
      await tx.$executeRawUnsafe(lines.slice(start, end).join('\n'));
    }
    const activationMicros = await readSmsState(tx, true);
    if (grouped) {
      // Only the pinned file reaches this point. Keep its DDL inside the existing
      // lease-owned transaction. Never execute its standalone BEGIN or COMMIT.
      const ddl = grouped.trimEnd().split('\n');
      requireSms(ddl.shift() === 'BEGIN;' && ddl.pop() === 'COMMIT;', 'LOADINGS_MIGRATION_SOURCE_CHANGED');
      const statements = ddl.join('\n').split(';');
      requireSms(statements.pop() === '' && statements.length === 12, 'LOADINGS_MIGRATION_SOURCE_CHANGED');
      for (const statement of statements) await tx.$executeRawUnsafe(statement);
      requireSms(await readSmsState(tx, true) === activationMicros, 'SMS_ACTIVATION_CHANGED');
      boundary();
    }
    // Prisma stores these createdAt values as UTC timestamp without time zone.
    // A scheduled retry date is not a creation date. Equality stays frozen.
    const [cut] = await tx.$queryRaw<Array<{ safe: boolean }>>`
      SELECT NOT EXISTS (
        SELECT FROM (
          SELECT "createdAt" FROM public.dispatch_buyer_sms_intents
          UNION ALL SELECT "createdAt" FROM public.dispatch_delivery_code_deliveries
          UNION ALL SELECT "createdAt" FROM public.contract_cancellation_notices
          UNION ALL SELECT "createdAt" FROM public.hr_candidate_sms_attempts
        ) q WHERE q."createdAt" > (a."effectiveAt" AT TIME ZONE 'UTC')
      ) AS safe FROM public.sms_tracking_activation a WHERE a.id=1`;
    requireSms(cut?.safe === true, 'SMS_LEGACY_WORK_AFTER_ACTIVATION');
    requireSms(isDeepStrictEqual(frozen, await frozenSmsQueues(tx)), 'SMS_FROZEN_QUEUES_CHANGED');
    boundary();
    const scope = { ...paperScope, appliedNames: new Set([...(paperScope.appliedNames ?? []), sms]),
      tables: [...new Set([...paperScope.tables, 'sms_tracking_activation', 'sms_delivery_records'])].sort() };
    if (grouped) scope.appliedNames.add(loadings);
    const common = { format: LOGICAL_CATALOG_RECEIPT,
      releaseSetSha256: sha([...digests, sqlSha256, ...(grouped ? [loadingsHash] : [])].join('\n')), catalogDatabase,
      catalogSha256: logicalCatalogHash(await catalogProjection(tx, scope)),
      deploymentId: owner.deploymentId, releaseId: owner.releaseId,
      quantityProofSha256: null, dutyRows: null, sequenceProofSha256: null };
    const loadingsLogs = grouped ? JSON.stringify({ ...common, sqlSha256: loadingsHash, order: digests.length + 1 }) : undefined;
    const receipt = JSON.stringify({ ...common, sqlSha256, order: digests.length,
      ...(measurementLogs && { measurementReceiptSha256: catalogHash(measurementLogs) }),
      ...(loadingsLogs && { loadingsReceiptSha256: catalogHash(loadingsLogs) }) });
    await tx.$executeRaw`INSERT INTO public._prisma_migrations
      (id,checksum,finished_at,migration_name,logs,started_at,applied_steps_count)
      VALUES (${randomUUID()},${sqlSha256},clock_timestamp(),${sms},${receipt},statement_timestamp(),1)`;
    if (loadingsLogs) {
      await tx.$executeRaw`INSERT INTO public._prisma_migrations
        (id,checksum,finished_at,migration_name,logs,started_at,applied_steps_count)
        VALUES (${randomUUID()},${loadingsHash},clock_timestamp(),${loadings},${loadingsLogs},statement_timestamp(),1)`;
    }
    requireSms(await history(tx, receipt, measurementLogs, loadingsLogs) === logs, 'SMS_PAPER_RECEIPT_CHANGED');
    requireSms(isDeepStrictEqual(await checkOwner(true), checkpoint), 'SMS_CHECKPOINT_CHANGED');
    return { receiptSha256: catalogHash(receipt), activationMicros,
      deploymentId: owner.deploymentId, targetCommit: checkpoint.targetCommit };
  }, { maxWait: 1000, timeout: 180000 });
  // The independent owner must verify the observation before any release decision.
  boundary();
  return { ...committed, productionAdmission: false } as const;
}
