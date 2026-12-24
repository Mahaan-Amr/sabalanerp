import type { PrismaClient } from '@prisma/client';
import fs from 'node:fs';
import { createHash } from 'node:crypto';

export const syntheticDatabase = 'sabalanerp_qa_road_legacy';
export const frozenBlue = 'f0957f6366df809c5e1ef52571d3385f98a383c9';
export const seedDigest = '6af61eefc035a0e625ddffb53a005ea581082bcf47650582539d55fe974bdd60';
export const currentDigest = '7f954e2ab03186cf9274b1032e4406b83e25b33700e5c6ef69070b638f28b137';
const mount = '/run/sabalan-synthetic-maintenance.json';
const fail = (): never => { throw new Error('SYNTHETIC_MAINTENANCE_IDENTITY_UNPROVEN'); };
type Binding = {
  stage: 'current' | 'accounting' | 'reader'; system: string; oid: string; plan: string;
  database: string; operation: string; image: string; previous: string; target: string;
  payload: string; socket: string[]; prefixPin: string; reviewPin: string; postgres: string; owner: string; format: string; blue: string; delivery: string;
};

// Private control image only. A selector flag alone never chooses another database.
export function syntheticIdentity(env: NodeJS.ProcessEnv = process.env): Binding | undefined {
  const pin = env.SABALAN_SYNTHETIC_MAINTENANCE_SHA256;
  const rollback = process.argv[1] === '/app/dist/scripts/deployment-seed-rollback.js';
  if (rollback && (pin !== '1078f892f99571a2c23dbb5ab1e105de8b42cd18ea62ece704bd5ae82d518c64'
    || process.argv.length !== 2 || env.DEPLOYMENT_ID !== 'deploy-20261224T132441Z-2d38b52d72d6e166-release'
    || !/^[a-f0-9]{64}$/.test(env.SYNTHETIC_ROLLBACK_AUTHORIZATION || '')
    || !/^[a-f0-9]{40}$/.test(env.SYNTHETIC_ROLLBACK_SOURCE || '')
    || !/^sha256:[a-f0-9]{64}$/.test(env.SYNTHETIC_ROLLBACK_IMAGE || '')
    || env.DEPLOYMENT_ACCOUNTING_GRANT_SHA256 !== undefined)) fail();
  if (!rollback && env.SYNTHETIC_ROLLBACK_AUTHORIZATION !== undefined) fail();
  if (pin === undefined) {
    try { fs.lstatSync(mount); } catch (e: any) { if (e.code === 'ENOENT') return; throw e; }
    return fail();
  }
  if (process.platform !== 'linux' || !/^[a-f0-9]{64}$/.test(pin)
    || env.NODE_ENV !== 'production' || env.BACKEND_RUNTIME_ROLE !== 'control'
    || env.DEPLOYMENT_MODE !== 'release' || env.SABALAN_DATABASE_TRANSPORT !== 'native-postgres-v1'
    || env.DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY !== 'erp-only'
    || env.DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY !== 'erp-only'
    || env.DEPLOYMENT_CHECKPOINT_RUNTIME_USER !== 'sabalan_application_runtime'
    || env.SABALAN_BACKUP_TARGET !== 'qa' || env.DEPLOYMENT_REPORT_DIR !== '/app/deployment-reports'
    || env.RECOVERY_COORDINATION_DIR !== '/app/recovery-coordination'
    || env.DEPLOYMENT_REMOTE_MOUNT !== '/app/deployment-remote'
    || env.SMS_IR_API_URL !== 'http://127.0.0.1:9'
    || !/^qa-disabled-[a-zA-Z0-9]{32,}$/.test(env.SMS_IR_API_KEY ?? '')
    || env.SYSTEM_RECOVERY_OPERATION_ID || env.DEPLOYMENT_INITIAL_SCHEMA_BOOTSTRAP === 'true'
    || (process.argv[1]?.endsWith('/deployment-control.js') && !['prepare','acquire','heartbeat','transition','maintenance-on'].includes(process.argv[2]))
    || !rollback && !/^\/app\/dist(?:-cutover\/src)?\/scripts\/deployment-(?:synthetic-migrations|checkpoint|control|rollback|retention-local)\.js$/.test(process.argv[1])) fail();
  const mounts = fs.readFileSync('/proc/self/mountinfo','utf8').split('\n').map(s => s.split(' '));
  for (const path of [mount, '/run/sabalan-postgres']) {
    const rows = mounts.filter(row => row[4] === path);
    if (rows.length !== 1 || !rows[0][5].split(',').includes('ro') || fs.realpathSync(path) !== path) fail();
  }
  const fd = fs.openSync(mount, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const before = fs.fstatSync(fd,{ bigint: true });
    if (!before.isFile() || before.uid !== 0n || before.nlink !== 1n || (before.mode & 0o7777n) !== 0o400n
      || before.size < 1n || before.size > 4096n) fail();
    const raw = fs.readFileSync(fd), after = fs.lstatSync(mount,{ bigint: true });
    if (before.ino !== after.ino || before.dev !== after.dev || before.ctimeNs !== after.ctimeNs
      || before.mtimeNs !== after.mtimeNs || BigInt(raw.length) !== before.size
      || createHash('sha256').update(raw).digest('hex') !== pin) fail();
    const x: Binding = JSON.parse(raw.toString('utf8'));
    const socket = fs.statSync('/run/sabalan-postgres/.s.PGSQL.5432',{ bigint: true });
    if (!socket.isSocket() || JSON.stringify(x.socket) !== JSON.stringify([String(socket.dev),String(socket.ino)])) fail();
    const url = new URL(env.DATABASE_URL || '');
    if (x.format !== 'sabalan-synthetic-maintenance/v1' || x.blue !== frozenBlue || x.plan !== env.SABALAN_QA_PLAN_SHA256
      || !['current','accounting','reader'].includes(x.stage)
      || x.database !== syntheticDatabase || url.pathname !== '/' + syntheticDatabase
      || x.owner !== 'sabalan_qa_control' || decodeURIComponent(url.username) !== x.owner
      || ![x.system,x.oid].every(s => typeof s === 'string' && /^[1-9]\d*$/.test(s))
      || ![x.plan,x.postgres,x.delivery,x.prefixPin,x.reviewPin,x.payload].every(s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s))
      || !/^deploy-\d{8}T\d{6}Z-[a-f0-9]{16}-release$/.test(x.operation)
      || x.operation !== env.DEPLOYMENT_ID || x.operation !== 'deploy-' + env.DEPLOYMENT_RELEASE_ID
      || !/^[a-f0-9]{40}$/.test(x.target) || x.target === frozenBlue || (rollback ? env.SYNTHETIC_ROLLBACK_SOURCE : x.target) !== env.APP_COMMIT
      || x.target !== env.DEPLOYMENT_TARGET_COMMIT || fs.readFileSync('/app/.allocation-build-commit','utf8').trim() !== (rollback ? env.SYNTHETIC_ROLLBACK_SOURCE : x.target)
      || (x.stage === 'reader' ? env.SABALAN_DIRECT_TARGET !== x.target : env.SABALAN_DIRECT_TARGET !== undefined)
      || ![x.image,x.previous].every(s => typeof s === 'string' && /^sha256:[a-f0-9]{64}$/.test(s))
      || x.image === x.previous || (rollback ? env.SYNTHETIC_ROLLBACK_IMAGE : x.image) !== env.DEPLOYMENT_CONTROL_IMAGE
      || x.previous !== env.DEPLOYMENT_PREVIOUS_BACKEND_IMAGE) fail();
    const payload = ['.allocation-build-commit', ...['scripts/deployment-checkpoint','scripts/deployment-seed-rollback','scripts/deployment-synthetic-migrations',
      'services/directMaintenanceCatalog','services/nativeAccountingAuthority','services/protectedBridgeMigrations','services/protectedDatabaseRoleRecovery',
      'services/runtimeNativeAuthority','services/syntheticInquiryRetirement','services/syntheticMaintenanceIdentity',
      'services/systemRecoveryEngine'].map(name=>'dist/'+name+'.js')].map(file => {
        const bytes = fs.readFileSync('/app/' + file);
        return { file, bytes:bytes.length, sha256:createHash('sha256').update(bytes).digest('hex') };
      });
    if (createHash('sha256').update(JSON.stringify(payload)).digest('hex') !== (rollback ? env.SYNTHETIC_ROLLBACK_PAYLOAD : x.payload)) fail();
    return Object.freeze(x);
  } finally { fs.closeSync(fd); }
}

// A prefix has no protected receipt yet. Verify the real dumped history and
// runtime ACL on both databases without claiming a catalog receipt exists.
export async function assertSeedCheckpoint(client: PrismaClient) {
  const [row] = await client.$queryRaw<{ valid: boolean; digest: string }[]>`
    SELECT count(*)=439 AND count(DISTINCT migration_name)=439
      AND bool_and(finished_at IS NOT NULL AND rolled_back_at IS NULL)
      AND has_table_privilege('sabalan_application_runtime','public.attendance_terminals','SELECT')
      AND has_table_privilege('sabalan_application_runtime','public.attendance_terminals','UPDATE')
      AND NOT has_table_privilege('sabalan_application_runtime','public._prisma_migrations','SELECT')
      AND NOT has_table_privilege('sabalan_application_runtime','public.deployment_operations','SELECT')
      AND EXISTS (SELECT FROM public.users WHERE id='erp_road_native_fixture_admin' AND username='road-native'
        AND email='road-native@qa.invalid' AND role='ADMIN')
      AND EXISTS (SELECT FROM public.crm_customers WHERE id='erp_road_fixture_customer'
        AND "firstName"='Road' AND "lastName"='QA Customer') AS valid,
      encode(sha256(convert_to(string_agg(migration_name||':'||checksum,chr(10)
        ORDER BY migration_name COLLATE "C"),'UTF8')),'hex') AS digest
    FROM public._prisma_migrations`;
  if (!row?.valid || row.digest !== seedDigest) fail();
}
