import { inspectSyntheticInquiry, verifySyntheticArchive } from '../services/syntheticInquiryRetirement';
import { nativeAccountingAuthority } from '../services/nativeAccountingAuthority';
import { appendDeploymentHostJournal, validateDeploymentHostJournal } from '../services/deploymentHostJournal';
import { deactivateDeploymentMaintenance } from '../services/deploymentMaintenance';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { prisma, disconnectDatabase } from '../lib/prisma';
import { syntheticIdentity, seedDigest, currentDigest } from '../services/syntheticMaintenanceIdentity';
import { assertRuntimeControlOwnership } from '../services/runtimeControlOwnership';
import { protectedMigrationDirectory } from '../services/protectedMigrationDirectory';
import * as bridge from '../services/protectedBridgeMigrations';
import { directMaintenance } from '../services/directMaintenanceCatalog';

const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const reader = '20261223080000_attendance_reader_diagnostics';
const readerHash = '34c90df54747ea75225774c571792e1ebbe7aba27506de9feb96aaf07b761370';
function check(value: unknown, code: string): asserts value {
  if (!value) throw Object.assign(new Error(code), { code });
}

function sources() {
  const full = new Map<string, Buffer>();
  for (const entry of fs.readdirSync(protectedMigrationDirectory, { withFileTypes: true })) {
    if (entry.name === 'migration_lock.toml' && entry.isFile()) continue;
    check(entry.isDirectory() && /^\d{14}_\w+$/.test(entry.name), 'SYNTHETIC_SOURCE_ENTRY');
    const file = path.join(protectedMigrationDirectory, entry.name, 'migration.sql');
    check(fs.realpathSync(file) === file && fs.lstatSync(file).isFile(), 'SYNTHETIC_SOURCE_FILE');
    full.set(entry.name, fs.readFileSync(file));
  }
  check(full.size === 556 && full.has(reader) && sha(full.get(reader)!) === readerHash, 'SYNTHETIC_SOURCE_READER');
  const prefix = [...full.keys()].sort().slice(0,439);
  check(sha(prefix.map(name => name + ':' + sha(full.get(name)!)).join('\n')) === seedDigest, 'SYNTHETIC_SOURCE_PREFIX');
  const throughAccounting = new Map(full);
  throughAccounting.delete(reader);
  const throughCurrent = new Map([...throughAccounting].filter(([name]) =>
    prefix.includes(name) || bridge.protectedCurrentReleaseNames.includes(name)));
  check(throughCurrent.size === 548, 'SYNTHETIC_SOURCE_SCOPE');
  return { full, throughAccounting, throughCurrent, prefix };
}

async function main() {
  assertRuntimeControlOwnership();
  const identity = syntheticIdentity();
  const mode = process.argv[2];
  check(identity && identity.stage !== 'runtime' && process.argv.length === 3 && ['--plan','--apply','--readback','--seal'].includes(mode), 'SYNTHETIC_ARGUMENTS');
  const { stage } = identity;
  check(directMaintenance(identity.target) === (stage === 'reader'), 'SYNTHETIC_DIRECT_CONTEXT');
  const { full, throughAccounting, throughCurrent, prefix } = sources();
  const before = { current:439, accounting:548, reader:555 }[stage];
  const after = { current:548, accounting:555, reader:556 }[stage];
  const owner = { deploymentId: identity.operation, releaseId: process.env.DEPLOYMENT_RELEASE_ID!,
    leaseToken: process.env.DEPLOYMENT_LEASE_TOKEN! };

  async function history(expected: number) {
    assertRuntimeControlOwnership();
    check(syntheticIdentity()?.operation === identity!.operation, 'SYNTHETIC_BINDING_CHANGED');
    const [target] = await prisma.$queryRaw<{ valid: boolean }[]>`
      SELECT current_database()=${identity!.database} AND current_user=session_user AND current_user=${identity!.owner}
        AND inet_server_addr() IS NULL AND NOT pg_is_in_recovery() AND NOT EXISTS (SELECT FROM pg_prepared_xacts)
        AND (pg_control_system()).system_identifier::text=${identity!.system}
        AND EXISTS (SELECT FROM pg_database WHERE datname=current_database() AND oid::text=${identity!.oid})
        AND EXISTS (SELECT FROM public.users WHERE id='erp_road_native_fixture_admin' AND username='road-native'
          AND email='road-native@qa.invalid' AND role='ADMIN')
        AND EXISTS (SELECT FROM public.crm_customers WHERE id='erp_road_fixture_customer'
          AND "firstName"='Road' AND "lastName"='QA Customer')
        AND has_table_privilege('sabalan_application_runtime','public.attendance_terminals','SELECT')
        AND has_table_privilege('sabalan_application_runtime','public.attendance_terminals','UPDATE') AS valid`;
    check(target?.valid, 'SYNTHETIC_TARGET_INVALID');
    const rows = await prisma.$queryRaw<{name:string; checksum:string; finished:boolean; logged:boolean}[]>`
      SELECT migration_name AS name, checksum, finished_at IS NOT NULL AND rolled_back_at IS NULL AS finished,
        coalesce(length(logs),0)>0 AS logged FROM public._prisma_migrations`;
    const applied = new Set(rows.map(r => r.name));
    const scope = expected === 439 ? new Set(prefix) : expected === 548 ? throughCurrent : expected === 555 ? throughAccounting : full;
    check(rows.length === expected && applied.size === expected && rows.every(r => scope.has(r.name)
      && r.finished && sha(full.get(r.name)!) === r.checksum && (prefix.includes(r.name) || r.logged)), 'SYNTHETIC_HISTORY_INVALID');
    return applied;
  }

  async function readback() {
    const installed = await history(after);
    if (stage === 'current') await bridge.inspectAccountingSource(prisma, throughAccounting);
    if (stage === 'accounting') await bridge.verifyCompletedAccountingRelease(prisma, throughAccounting, installed);
    if (stage === 'reader') check(!(await bridge.verifyReaderDiagnostics(prisma, full, installed)).length, 'SYNTHETIC_READER_PENDING');
    assertRuntimeControlOwnership();
    console.log(JSON.stringify({ stage, verifiedCount: installed.size, releaseAdmission: false }));
  }
  if (mode === '--readback') return readback();
  if (mode === '--seal') {
    // A generation step has no serving traffic or release success. Close only
    // this synthetic operation, after a fresh verifier and ownership readback.
    const boundary = bridge.protectedBoundary(owner);
    boundary();
    const dir = '/app/deployment-reports';
    if (stage === 'reader') {
      const file = path.join(dir,identity.operation + '.blue-plan.json');
      const info = fs.lstatSync(file);
      check(info.isFile() && info.uid === 0 && info.nlink === 1 && (info.mode & 0o7777) === 0o400
        && info.size > 0 && info.size < 1024 && fs.realpathSync(file) === file
        && fs.readFileSync(file,'utf8').trim() === JSON.stringify({ protectedMigrationPlanVerified:true, pending:[] }),
        'SYNTHETIC_FROZEN_PLAN_REQUIRED');
    }
    const journal = path.join(dir,'active-deployment.jsonl');
    const sessionFile = path.join(dir,'active-deployment-session.json');
    const sessionBytes = fs.readFileSync(sessionFile);
    const session = JSON.parse(sessionBytes.toString('utf8'));
    const entries = await validateDeploymentHostJournal(journal);
    check(session.deploymentId === owner.deploymentId && session.releaseId === owner.releaseId
      && session.phase === 'MIGRATIONS_APPLIED' && session.leaseToken === owner.leaseToken
      && session.targetCommit === identity.target && session.controlImage === identity.image
      && entries.at(-1)?.phase === 'MIGRATIONS_APPLIED' && entries.every(x => x.deploymentId === identity.operation)
      && entries.some(x => x.phase === 'REMOTE_CHECKPOINT_VERIFIED') && entries.some(x => x.phase === 'MUTATION_STARTED'),
      'SYNTHETIC_JOURNAL_INVALID');
    const releaseSet = stage === 'current' ? currentDigest : stage === 'reader' ? readerHash
      : 'f24570908e300567f1f8483ab95e7ecbc58049bdb7e0e8a98c4bf5f07fa31040';
    const authority = nativeAccountingAuthority(owner, releaseSet, stage === 'reader', stage === 'current');
    await readback();
    const report = { stage, verifiedCount: after, prefixPin: identity.prefixPin, reviewPin: identity.reviewPin,
      binding: process.env.SABALAN_SYNTHETIC_MAINTENANCE_SHA256, releaseAdmission: false };
    const phase = 'SYNTHETIC_MIGRATIONS_VERIFIED';
    await prisma.$transaction(async tx => {
      const [row] = await tx.$queryRaw<{checkpoint:Record<string, unknown> }[]>`
        SELECT "checkpointJson" AS checkpoint FROM public.deployment_operations
        WHERE id=${identity.operation} AND "releaseId"=${owner.releaseId} AND "activeKey"='production'
          AND "leaseToken"=${owner.leaseToken} AND phase='MIGRATIONS_APPLIED' AND "completedAt" IS NULL
          AND "leaseExpiresAt">clock_timestamp()+interval '20 seconds' AND "reportJson" IS NULL FOR UPDATE`;
      check(row?.checkpoint && row.checkpoint.deploymentId === identity.operation, 'SYNTHETIC_SEAL_LEASE');
      await authority(tx, row.checkpoint);
      const [proof] = await tx.$queryRaw<{ owned:bigint; total:bigint }[]>`
        SELECT count(*) AS total, count(*) FILTER (WHERE logs IS NOT NULL AND logs <> ''
          AND (NULLIF(logs,'')::jsonb->>'deploymentId')=${owner.deploymentId}
          AND (NULLIF(logs,'')::jsonb->>'releaseId')=${owner.releaseId}) AS owned FROM public._prisma_migrations`;
      check(proof.total === BigInt(after) && proof.owned === BigInt(after-before), 'SYNTHETIC_SEAL_OWNER');
      boundary();
      const result = await tx.deploymentOperation.updateMany({ where: { id: identity.operation, phase:'MIGRATIONS_APPLIED',
        leaseToken:owner.leaseToken, activeKey:'production' }, data: { phase, completedAt:new Date(), activeKey:null, reportJson:report } });
      check(result.count === 1,'SYNTHETIC_SEAL_FAILED');
      boundary();
    });
    await appendDeploymentHostJournal(journal, { deploymentId:identity.operation, phase, event:'synthetic-migrations-verified', details:report });
    check(fs.readFileSync(sessionFile).equals(sessionBytes),'SYNTHETIC_SESSION_CHANGED');
    for (const [file, suffix] of [[journal,'.journal.jsonl'],[sessionFile,'.session.json']]) {
      fs.linkSync(file,path.join(dir,identity.operation + suffix));
      fs.unlinkSync(file);
    }
    boundary();
    await deactivateDeploymentMaintenance('/app/recovery-coordination',identity.operation);
    console.log(JSON.stringify({phase,...report}));
    return;
  }
  const applied = await history(before);
  const all = bridge.planOfflineAccountingRelease(throughAccounting, applied);
  check(all.release.length === 116 && sha(all.release.map(f => f.sha256).join('\n')) ===
    'f24570908e300567f1f8483ab95e7ecbc58049bdb7e0e8a98c4bf5f07fa31040', 'SYNTHETIC_RELEASE_ORDER');
  const current = bridge.planProtectedCurrentRelease(throughCurrent, applied);
  check(sha(current.release.map(f => f.sha256).join('\n')) === currentDigest, 'SYNTHETIC_CURRENT_ORDER');
  let accountingRowsSha256: string | undefined;
  if (stage === 'current') await bridge.preflightProtectedCurrentRelease(prisma, current.release, applied);
  if (stage === 'accounting') {
    accountingRowsSha256 = (await bridge.inspectAccountingSource(prisma, throughAccounting)).accountingRowsSha256;
  }
  if (stage === 'reader') {
    const pending = await bridge.verifyReaderDiagnostics(prisma, full, applied);
    check(pending.length === 1 && pending[0] === reader, 'SYNTHETIC_READER_PREDECESSOR');
  }
  if (mode === '--plan') {
    await inspectSyntheticInquiry();
    console.log(JSON.stringify({ stage, before, after, accountingRowsSha256, releaseAdmission: false }));
    return;
  }
  await bridge.assertProtectedBridgeMigrationAuthority(prisma, owner);
  await verifySyntheticArchive();
  if (stage === 'reader') await bridge.applyReaderDiagnostics(prisma, owner, full, applied);
  else {
    const result = stage === 'current' ? await bridge.applyProtectedCurrentRelease(prisma, owner, current.release, applied)
      : await bridge.applyNativeAccountingRelease(prisma, owner, throughAccounting, applied);
    check(result.appliedCount === after - before, 'SYNTHETIC_APPLIED_COUNT');
  }
  await bridge.assertProtectedBridgeMigrationAuthority(prisma, owner);
  await readback();
}

main().catch(error => {
  const code = String(error?.code || '');
  console.error(JSON.stringify({ ok:false, code:/^[A-Z_]{4,90}$/.test(code) ? code : 'SYNTHETIC_MIGRATION_FAILED' }));
  process.exitCode = 1;
}).finally(disconnectDatabase);
