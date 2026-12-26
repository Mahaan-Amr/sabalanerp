// Private control image only. Never dispatched by a serving process or migration runner.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { strict as assert } from 'node:assert';
import { syntheticIdentity, seedDigest } from '../services/syntheticMaintenanceIdentity';
import { inspectSyntheticRoleSnapshot, type RoleSnapshot } from '../services/protectedDatabaseRoleRecovery';
import { readCanonicalCheckpointMetadata, checkpointMetadataTransport } from '../services/deploymentCheckpointMetadataIdentity';
import { protectedCheckpointComponents } from '../services/deploymentCheckpointPolicy';
import { assertRemoteCheckpointFingerprint } from '../services/deploymentCheckpointStorage';
import { deactivateDeploymentMaintenance, readDeploymentMaintenance } from '../services/deploymentMaintenance';
import { appendDeploymentHostJournal, validateDeploymentHostJournal } from '../services/deploymentHostJournal';
import { assertRuntimeControlOwnership } from '../services/runtimeControlOwnership';
import { RECOVERY_ROOT, RECOVERY_COORDINATION_DIR } from '../services/recoveryRuntime';
import { sha256File } from '../services/recoveryCrypto';
import { protectedMigrationDirectory } from '../services/protectedMigrationDirectory';
import { verifySyntheticArchive } from '../services/syntheticInquiryRetirement';

const owner = 'sabalan_qa_control';
const runtime = 'sabalan_application_runtime';
const reports = '/app/deployment-reports';
const input = '/run/sabalan-qa-acl';
const socket = '/run/sabalan-postgres';
const env = process.env;
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const hash = (value: unknown) => sha(JSON.stringify(value));
type Client = Parameters<typeof inspectSyntheticRoleSnapshot>[0];
type Binding = NonNullable<ReturnType<typeof syntheticIdentity>>;

// Every statement comes exclusively from this list, never a caller or catalog identifier.
const rights = new Map<string,string[]>();
for (const [actions, tables] of [
  ['SELECT UPDATE','recovery_operations'],
  // operationMinimumGuard uses SELECT ... FOR SHARE on both catalogs.
  // PostgreSQL also requires UPDATE for this lock. The role snapshot
  // rejects unreviewed column ACLs. Require empty, trigger-free fixtures.
  ['SELECT UPDATE','stone_finishings sub_services'],
  // sales.ts resolves accounting recipients inside the create transaction.
  // narrowFeatureAccess reads both role maps before evaluating cancellation.
  ['SELECT','role_workspace_permissions role_feature_permissions'],
  ['SELECT','recovery_audit_events profiles crm_contacts deliveries payments accounting_financial_records ' +
    'accounting_receivables accounting_payment_statuses accounting_tax_records accounting_contract_flags accounting_correction_requests'],
  ['INSERT SELECT','security_notifications recognized_browser_profiles contract_items accounting_settings'],
  ['INSERT','notification_policy_versions'],
  ['INSERT SELECT UPDATE','accounting_dashboard_change_versions'],
  ['UPDATE','partner_profiles'],
  ['SELECT','accounting_dispatch_continuity'],
  ['DELETE','sales_contract_edit_sessions'],
]) for (const table of tables.split(' ')) rights.set(table,actions.split(' '));
assert.equal(rights.size,25);
assert.equal([...rights.values()].flat().length,34);

const worker = new Map<string,string[]>();
for (const [actions,tables] of [
  ['SELECT','dispatch_buyer_sms_intents sales_invoice_buyer_confirmations sales_dispatch_invoices '+
    'hr_pre_identity_checklist_items hr_job_applications hr_deletion_receipts support_tickets support_ticket_attachments '+
    'support_ticket_legal_holds driver_vehicle_assignment_plans external_driver_vehicle_assignment_plans '+
    'accounting_tax_outbox_messages hr_duties partner_inquiry_events partner_inquiry_notification_deliveries '+
    'performance_feature_phase_versions performance_safety_pauses performance_policy_versions performance_criterion_versions '+
    'performance_template_versions performance_accepted_results performance_subjects performance_current_level_projections '+
    'hr_employment_relationships performance_export_receipts performance_export_cleanup_attempts performance_cohort_versions '+
    'performance_privacy_cases performance_evaluations performance_retention_states performance_erasure_operations performance_legal_holds'],
  ['SELECT UPDATE','hr_candidate_sms_attempts biometric_connector_challenges'],
  ['INSERT SELECT UPDATE','hr_duty_envelopes'],
  ['DELETE','auth_sessions authentication_events recognized_browser_profiles'],
  ['DELETE SELECT','performance_operational_windows performance_operational_request_observations'],
]) for (const table of tables.split(' ')) worker.set(table,actions.split(' '));
assert.equal(worker.size,40);
assert.equal([...worker.values()].flat().length,46);
const groups = {witness:[...rights],worker:[...worker]};
for (const [name,actions] of worker) {
  assert.equal(rights.has(name),name==='recognized_browser_profiles');
  const grants = [...rights.get(name)??[],...actions];
  assert.equal(new Set(grants).size,grants.length);
  rights.set(name,grants);
}
assert.equal(rights.size,64);
assert.equal([...rights.values()].flat().length,80);
const empty = ['partner_profiles',...[...rights].filter(([,xs])=>xs.includes('DELETE')).map(([name])=>name)];
assert.equal(empty.length,7);

function proposed(snapshot: RoleSnapshot) {
  assert.equal(snapshot.control,owner);
  const target = structuredClone(snapshot);
  for (const [name, privileges] of rights) {
    const matches = target.objects.filter(row=>row.kind==='TABLE' && row.name===name);
    assert.equal(matches.length,1);
    const table = matches[0];
    assert.equal(table.owner,owner);
    const baseline = name==='authentication_events' ? ['INSERT','SELECT'] :
      ['sales_contract_edit_sessions','auth_sessions'].includes(name) ? ['INSERT','SELECT','UPDATE'] :
      ['partner_profiles','notification_policy_versions'].includes(name) ? ['SELECT'] : [];
    assert.deepEqual(table.grants.filter(g=>g.grantee===runtime || !g.grantee),
      baseline.map(privilege=>({grantee:runtime,privilege,grantable:false,grantor:owner})));
    for (const privilege of privileges) table.grants.push({grantee:runtime,privilege,grantable:false,grantor:owner});
    table.grants.sort((a,b)=>JSON.stringify(a)<JSON.stringify(b)?-1:JSON.stringify(a)>JSON.stringify(b)?1:0);
  }
  return target;
}

function read(name: string, pin: string) {
  assert.match(pin,/^[0-9a-f]{64}$/);
  const path = input+'/'+name+'.json';
  const st = fs.lstatSync(path);
  assert.ok(fs.realpathSync(path)===path && st.isFile() && st.uid===0 && st.nlink===1 &&
    (st.mode&0o7777)===0o400 && st.size>0 && st.size<=32*1024**2);
  const bytes = fs.readFileSync(path);
  assert.equal(sha(bytes),pin);
  return JSON.parse(bytes.toString('utf8'));
}

function review(b: Binding, mode: string) {
  assertRuntimeControlOwnership();
  assert.deepEqual(syntheticIdentity(),b);
  assert.equal(b.stage,'runtime');
  const mounts = fs.readFileSync('/proc/self/mountinfo','utf8').split('\n').map(s=>s.split(' ')).filter(r=>r[4]===input);
  assert.ok(mounts.length===1 && mounts[0][5].split(',').includes('ro'));
  const r = read('approval',env.SABALAN_QA_ACL_APPROVAL!);
  assert.equal(r.format,'synthetic-runtime-approval/v1');
  assert.equal(r.mode,mode);
  assert.equal(r.operation,b.operation);
  assert.equal(r.binding,env.SABALAN_SYNTHETIC_MAINTENANCE_SHA256);
  assert.equal(r.plan,b.plan);
  assert.ok(!env.DISPATCH_DELIVERY_RECEIPTS_EFFECTIVE_AT);
  assert.equal(r.prefix,b.prefixPin);
  assert.equal(r.target,b.target);
  assert.equal(r.delivery,b.delivery);
  if (mode!=='inspect') assert.equal(r.delta,hash(groups));
  assert.equal(r.releaseAdmission,false);
  assert.equal(r.adoption,false);
  assert.ok(r.independentReview===true && r.noWriters===true && r.fd9Held===true && r.twoRecoveryPoints===true);
  assert.ok(Number.isSafeInteger(r.issuedAt) && Number.isSafeInteger(r.deadline) &&
    r.issuedAt<=Date.now() && Date.now()<r.deadline && r.deadline<=r.issuedAt+900000);
  assert.match(r.generation,/^(ui|api)-[0-9a-f]{32}$/);
  assert.equal(r.generation,'ui-9a9bac9b5b2740488a7a0c3dcd03832f');
  {
    assert.equal(r.engine,'7cadb6b8-bed9-4603-9856-17fed9f6b1dc');
    assert.equal(r.freeze,'bb26cec71bc816990c01078b900262de3c55d1c9d0bc77ffe98139b87dc7e11f');
  }
  assert.equal(read('plan',b.plan).engineId,r.engine);
  const prefix = read('prefix',b.prefixPin);
  assert.equal(prefix.system,b.system);
  assert.equal(prefix.oid,b.oid);
  assert.equal(prefix.qaPlanSha256,b.plan);
  assert.equal(prefix.prefixSha256,seedDigest);
  const acl = read('prefix-acl',prefix.aclSha256);
  assert.ok(acl.snapshot && acl.expected && acl.system===b.system && acl.oid===b.oid && acl.prefix===seedDigest);
  return r;
}

async function evidence(b: Binding, r: any, change: boolean) {
  const phase = r.mode==='restore' && process.argv[2]!=='verify-restore'?'ROLLBACK_STARTED':change?'MUTATION_STARTED':'REMOTE_CHECKPOINT_VERIFIED';
  const session = JSON.parse(fs.readFileSync(reports+'/active-deployment-session.json','utf8'));
  const marker = await readDeploymentMaintenance(RECOVERY_COORDINATION_DIR);
  assert.ok(session.deploymentId===b.operation && session.releaseId===env.DEPLOYMENT_RELEASE_ID &&
    session.targetCommit===b.target && session.controlImage===b.image && session.owner==='synthetic-maintenance' &&
    session.bootstrap===false && session.phase===phase && session.leaseToken===env.DEPLOYMENT_LEASE_TOKEN &&
    marker?.deploymentId===b.operation && marker.releaseId===session.releaseId);
  assert.match(session.leaseToken,/^[a-f0-9]{64}$/);
  const journal = await validateDeploymentHostJournal(reports+'/active-deployment.jsonl');
  const markerIndex = journal.findIndex(row=>row.event==='maintenance-activated');
  const required = ['TRAFFIC_BLOCKED','SERVICES_DRAINED','LOCAL_CHECKPOINT_VERIFIED','REMOTE_CHECKPOINT_VERIFIED',
    ...(change?['MUTATION_STARTED']:[]),...(phase==='ROLLBACK_STARTED'?['ROLLBACK_STARTED']:[])];
  assert.ok(markerIndex>=0 && journal[0].event==='deployment-prepared' && journal.every(row=>row.deploymentId===b.operation));
  assert.deepEqual(journal.slice(markerIndex+1).filter(row=>row.event==='phase-transition').map(row=>row.phase),required);
  const cp = readCanonicalCheckpointMetadata(JSON.parse(fs.readFileSync(RECOVERY_COORDINATION_DIR+'/deployment-checkpoint.json','utf8')));
  const m = cp.metadata;
  assert.equal(cp.sha256,r.metadata);
  assert.equal(m.captureMethod,'PROTECTED_MAINTENANCE_COMPLETE');
  assert.deepEqual(m.sourceDatabase,{name:b.database,oid:b.oid,systemIdentifier:b.system});
  assert.ok(m.deploymentId===b.operation && m.id===b.operation && m.releaseId===session.releaseId &&
    m.syntheticBinding===r.binding && m.targetCommit===b.target && m.rollbackReleaseSet.backend===b.previous &&
    m.localVerified===true && m.localRestoreVerified===true && m.remoteVerified===true && m.manifestReadable===true &&
    m.manifest.applicationTopology==='erp-only' && m.checksum===r.checksum);
  const components = protectedCheckpointComponents(m.manifest);
  assert.ok(components.roles?.path==='database/protected-role-acls.json' && components.catalog &&
    components.roles.sha256===r.before && m.manifest.components.some((x:any)=>x.path==='database/main.dump' && x.size>0));
  assert.equal(m.localPath,RECOVERY_ROOT+'/packages/'+b.operation+'.sabrec');
  assert.equal(m.remotePath,'/app/deployment-remote/'+session.releaseId+'/'+b.operation+'.sabrec');
  await assertRemoteCheckpointFingerprint(m.remotePath,m.remoteFingerprint);
  for (const file of [m.localPath,m.remotePath]) {
    const st = fs.lstatSync(file);
    assert.ok(st.isFile() && st.nlink===1 && fs.realpathSync(file)===file && st.size===m.size);
    assert.equal(await sha256File(file),m.checksum);
    assert.equal(readCanonicalCheckpointMetadata(JSON.parse(fs.readFileSync(file+'.json','utf8'))).sha256,cp.sha256);
  }
  assert.deepEqual(await verifySyntheticArchive(),m.manifest.inquiryRetirementArchive);
  assert.equal(m.independentRestoreVerified,false);
  return {phase,session};
}

async function fence(client: Client, b: Binding, r: any, phase: string, session: any, readOnly=false) {
  // The host advisory session is separate and stays on the maintenance DB.
  await client.query('SELECT pg_stat_clear_snapshot()');
  const {rows} = await client.query(`
    SELECT o."checkpointJson" AS cp, o."reportJson" AS receipt
    FROM public.deployment_operations o JOIN pg_database d ON d.datname=current_database()
    WHERE session_user=current_user AND current_user='sabalan_qa_control' AND d.datdba=current_user::regrole
      AND current_database()='sabalanerp_qa_road_legacy' AND d.oid::text=$1 AND d.datconnlimit=-1
      AND (pg_control_system()).system_identifier::text=$2 AND NOT pg_is_in_recovery()
      AND inet_server_addr() IS NULL AND inet_client_addr() IS NULL
      AND o."activeKey"='production' AND o.id=$3 AND o."releaseId"=$4 AND o."targetCommit"=$5
      AND o.owner=$6 AND o.phase=$7 AND o."leaseToken"=$8 AND o."completedAt" IS NULL
      AND o."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') + interval '30 seconds'
      AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE datname=current_database()
        AND backend_type='client backend' AND pid<>pg_backend_pid())
      AND NOT EXISTS (SELECT FROM pg_prepared_xacts) AND NOT EXISTS (SELECT FROM pg_replication_slots)
      AND (SELECT count(*) FROM pg_locks WHERE locktype='advisory')=1
      AND EXISTS (SELECT FROM pg_locks l JOIN pg_stat_activity a USING(pid)
        WHERE a.pid=$9 AND extract(epoch FROM a.backend_start)=$10::numeric AND a.datname='postgres'
          AND a.application_name='sabalan-lock-'||$3 AND a.client_addr IS NULL AND a.usename=current_user
          AND l.locktype='advisory' AND l.database=a.datid AND l.granted AND l.mode='ExclusiveLock'
          AND l.classid=0 AND l.objid=741936425 AND l.objsubid=1)
      AND EXISTS (SELECT FROM public.users WHERE id='erp_road_native_fixture_admin' AND username='road-native'
        AND email='road-native@qa.invalid' AND role='ADMIN' AND "isActive" AND "erasedAt" IS NULL)
      AND EXISTS (SELECT FROM public.crm_customers WHERE id='erp_road_fixture_customer'
        AND "firstName"='Road' AND "lastName"='QA Customer')
      ${empty.map(name=>'AND NOT EXISTS (SELECT FROM public."'+name+'")').join(' ')}
      AND NOT EXISTS (SELECT FROM public.stone_finishings)
      AND NOT EXISTS (SELECT FROM public.sub_services)
      AND NOT EXISTS (SELECT FROM public.sales_contracts)
      AND NOT EXISTS (SELECT FROM public.contract_items)
      AND NOT EXISTS (SELECT FROM public.dispatch_buyer_sms_intents)
      AND NOT EXISTS (SELECT FROM public.dispatch_delivery_receipt_activation)
      AND NOT EXISTS (SELECT FROM public.hr_candidate_sms_attempts)
      AND NOT EXISTS (SELECT FROM public.performance_evaluations)
      AND NOT EXISTS (SELECT FROM public.recovery_operations)
      AND NOT EXISTS (SELECT FROM public.web_push_subscriptions)
      AND NOT EXISTS (SELECT FROM public.accounting_settings)
      AND NOT EXISTS (SELECT FROM public.security_notifications)
      AND NOT EXISTS (SELECT FROM public.notification_policy_versions WHERE "eventType"='RECOVERY_BACKUP_STALE')
      ${readOnly ? '' : 'FOR UPDATE OF o'}`, [b.oid,b.system,b.operation,session.releaseId,b.target,session.owner,phase,
        session.leaseToken,r.advisoryPid,r.advisoryBirth]);
  assert.equal(rows.length,1);
  const tables = await client.query(`SELECT c.relname FROM pg_class c
    WHERE c.relnamespace='public'::regnamespace AND c.relname=ANY($1::text[]) AND c.relkind='r'
      AND NOT c.relrowsecurity AND NOT c.relforcerowsecurity AND c.relowner=current_user::regrole
      AND NOT EXISTS (SELECT FROM pg_inherits WHERE inhparent=c.oid OR inhrelid=c.oid)
      AND (c.relname NOT IN ('stone_finishings','sub_services') OR
        NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal))
      AND (NOT c.relname=ANY($2::text[]) OR (
        NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal AND tgtype&8=8)
        AND NOT EXISTS (SELECT FROM pg_constraint WHERE confrelid=c.oid AND confdeltype='c')))`,
    [[...rights.keys()],empty.slice(1)]);
  assert.equal(tables.rows.length,rights.size);
  assert.equal(checkpointMetadataTransport(rows[0].cp).canonicalMetadataSha256,r.metadata);
  assert.deepEqual(review(b,r.mode),r);
  const marker = await readDeploymentMaintenance(RECOVERY_COORDINATION_DIR);
  assert.ok(marker?.deploymentId===b.operation && marker.releaseId===session.releaseId);
  assert.deepEqual(JSON.parse(fs.readFileSync(reports+'/active-deployment-session.json','utf8')),session);
  return rows[0].receipt;
}

async function history(client: Client, b: Binding, r: any) {
  const {rows: seals} = await client.query(`SELECT id, "releaseId",phase,"reportJson" AS report,
    "targetCommit" AS target, "completedAt" IS NOT NULL AND "activeKey" IS NULL AS done
    FROM public.deployment_operations WHERE id<>$1 ORDER BY "startedAt"`,[b.operation]);
  assert.equal(seals.length,3);
  const {rows} = await client.query(`SELECT migration_name AS name,checksum,
    finished_at IS NOT NULL AND rolled_back_at IS NULL AS done, logs
    FROM public._prisma_migrations ORDER BY migration_name COLLATE "C"`);
  assert.equal(rows.length,556);
  assert.equal(new Set(rows.map(x=>x.name)).size,556);
  assert.equal(sha(rows.slice(0,439).map(x=>x.name+':'+x.checksum).join('\n')),seedDigest);
  const counts = [0,0,0];
  for (const [i,row] of rows.entries()) {
    assert.match(row.name,/^\d{14}_\w+$/);
    const file = protectedMigrationDirectory+'/'+row.name+'/migration.sql';
    assert.ok(row.done && fs.realpathSync(file)===file && sha(fs.readFileSync(file))===row.checksum);
    if (i<439) continue;
    const receipt = JSON.parse(row.logs);
    const n = seals.findIndex(x=>x.id===receipt.deploymentId && x.releaseId===receipt.releaseId);
    assert.ok(n>=0);
    counts[n]++;
  }
  assert.deepEqual(counts,[109,7,1]);
  for (const [n,row] of seals.entries()) {
    assert.equal(row.phase,'SYNTHETIC_MIGRATIONS_VERIFIED');
    assert.ok(row.done && row.report.releaseAdmission===false && row.report.prefixPin===b.prefixPin);
    assert.equal(row.report.stage,['current','accounting','reader'][n]);
    assert.equal(row.report.verifiedCount,[548,555,556][n]);
    assert.equal(row.target,'e72a3a787cd6da728c258d319057d8b2c5b06574');
  }
  const identity = hash({seals,rows});
  if (r.mode!=='inspect') assert.equal(identity,r.history);
  return identity;
}

async function main() {
  const mode = process.argv[2];
  const b = syntheticIdentity();
  assert.ok(b && b.stage==='runtime' && process.argv.length===3 && ['inspect','verify','apply','restore','verify-restore','seal'].includes(mode));
  const r = review(b,mode==='verify'?'apply':mode==='verify-restore'?'restore':mode);
  const change = mode==='apply'||mode==='restore';
  const restore = r.mode==='restore';
  const applied = restore || mode==='seal';
  const {phase,session} = await evidence(b,r,change||applied);
  const uri = new URL(env.DATABASE_URL!);
  assert.ok(uri.hostname==='localhost' && uri.searchParams.get('host')===socket && uri.username===owner);
  const {Client} = require('pg');
  const open = (): Client => new Client({host:socket,port:5432,database:b.database,user:owner,
    password:decodeURIComponent(uri.password),connectionTimeoutMillis:5000,application_name:'qa-acl-'+b.operation});
  const client = open();
  const start = Date.now();
  let historyPin: string;
  let post: RoleSnapshot;
  let before: RoleSnapshot;
  let receipt: any;
  await client.connect();
  try {
    await client.query("SET search_path=pg_catalog; SET TIME ZONE 'UTC'; SET statement_timeout='30s'");
    await fence(client,b,r,phase,session,true);
    await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE"+(change?"":" READ ONLY")+"; SET LOCAL search_path=pg_catalog; SET LOCAL TIME ZONE 'UTC'; SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s'");
    // Hold the exact affected tables, including the empty partner table, throughout.
    const relationList = [...rights.keys()].sort().map(table=>'public."'+table+'"').join(',');
    if (change) await client.query('LOCK TABLE '+relationList+' IN ACCESS EXCLUSIVE MODE NOWAIT');
    if (change) await client.query('LOCK TABLE public._prisma_migrations, public.deployment_operations IN SHARE ROW EXCLUSIVE MODE NOWAIT');
    const prior = await fence(client,b,r,phase,session,!change);
    historyPin = await history(client,b,r);
    const observed = await inspectSyntheticRoleSnapshot(client);
    before = applied ? read('original-roles',r.before) : observed;
    assert.equal(hash(before),r.before);
    const after = proposed(before);
    if (mode!=='inspect') assert.equal(hash(after),r.after);
    assert.deepEqual(observed,applied?after:before);
    post = restore?before:after;
    if (applied) {
        assert.equal(prior?.syntheticRuntime?.after,r.after);
        assert.equal(prior?.syntheticRuntime?.before,r.before);
        assert.deepEqual(prior.syntheticRuntime,read('applied',r.applied));
        assert.ok(!prior.syntheticRuntimeRestore);
        receipt = prior.syntheticRuntime;
        assert.equal(receipt.history,r.history);
        assert.equal(receipt.delta,r.delta);
        assert.equal(receipt.metadata,r.metadata);
        assert.equal(receipt.operation,b.operation);
    } else assert.equal(prior,null);
    if (change) {
      await fence(client,b,r,phase,session);
      for (const [table,privileges] of rights) {
        const statement = (restore?'REVOKE ':'GRANT ')+privileges.join(',')+' ON TABLE public."'+table+'" '+
          (restore?'FROM ':'TO ')+'"sabalan_application_runtime"';
        await client.query(statement);
      }
      assert.deepEqual(await inspectSyntheticRoleSnapshot(client),post);
      await history(client,b,r);
      assert.deepEqual(await fence(client,b,r,phase,session),prior);
      receipt = {mode,operation:b.operation,approval:env.SABALAN_QA_ACL_APPROVAL,metadata:r.metadata,
        before:r.before,after:r.after,delta:r.delta,history:r.history,releaseAdmission:false};
      const next = restore ? {...prior,syntheticRuntimeRestore:receipt} : {syntheticRuntime:receipt};
      const result = await client.query(`UPDATE public.deployment_operations SET "reportJson"=$1::jsonb
        WHERE id=$2 AND phase=$3 AND "leaseToken"=$4 AND "activeKey"='production'
          AND "leaseExpiresAt">(clock_timestamp() AT TIME ZONE 'UTC')+interval '20 seconds'
        RETURNING id`,[JSON.stringify(next),b.operation,phase,session.leaseToken]);
      assert.equal(result.rows.length,1);
      assert.deepEqual(await fence(client,b,r,phase,session),next);
      await client.query('COMMIT');
      await appendDeploymentHostJournal(reports+'/active-deployment.jsonl',
        {deploymentId:b.operation,phase,event:'synthetic-runtime-'+mode,details:receipt});
    } else {
      if (mode==='inspect') {
        for (const [suffix,data] of [['original',before],['expected',post]] as const) {
          const file = reports+'/'+b.operation+'-'+suffix+'-roles.json';
          fs.writeFileSync(file,JSON.stringify(data),{flag:'wx',mode:0o400});
          assert.equal(sha(fs.readFileSync(file)),hash(data));
        }
      }
      await client.query('ROLLBACK');
    }
  } finally { await client.end(); }
  if (change) {
    // Separate connection. Any failure here is an ambiguous outcome, never retry.
    const check = open();
    await check.connect();
    try {
      await check.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL search_path=pg_catalog; SET LOCAL TIME ZONE 'UTC'");
      const row = await fence(check,b,r,phase,session,true);
      assert.deepEqual(row[restore?'syntheticRuntimeRestore':'syntheticRuntime'],receipt);
      await history(check,b,r);
      assert.deepEqual(await inspectSyntheticRoleSnapshot(check),post);
      await check.query('ROLLBACK');
    } finally { await check.end(); }
  }
  if (mode==='seal'||mode==='restore') {
    // No rerun after an ambiguous commit. Only seal a separately observed result.
    await evidence(b,r,true);
    const seal = open();
    await seal.connect();
    const terminal = restore?'SYNTHETIC_RUNTIME_RESTORED':'SYNTHETIC_RUNTIME_VERIFIED';
    try {
      await seal.query("BEGIN ISOLATION LEVEL SERIALIZABLE; SET LOCAL search_path=pg_catalog; SET LOCAL TIME ZONE 'UTC'; SET LOCAL lock_timeout='3s'");
      const relations = [...rights.keys()].sort().map(table=>'public."'+table+'"').join(',');
      await seal.query('LOCK TABLE '+relations+' IN ACCESS EXCLUSIVE MODE NOWAIT');
      const row = await fence(seal,b,r,phase,session);
      assert.deepEqual(row[restore?'syntheticRuntimeRestore':'syntheticRuntime'],receipt);
      await history(seal,b,r);
      assert.deepEqual(await inspectSyntheticRoleSnapshot(seal),post);
      await fence(seal,b,r,phase,session);
      const result = await seal.query(`UPDATE public.deployment_operations SET phase=$1,"activeKey"=NULL,
        "completedAt"=clock_timestamp() WHERE id=$2 AND phase=$3 AND "leaseToken"=$4 AND "activeKey"='production'
        AND "leaseExpiresAt">clock_timestamp()+interval '20 seconds' RETURNING id`,[terminal,b.operation,phase,session.leaseToken]);
      assert.equal(result.rows.length,1);
      await seal.query('COMMIT');
    } finally { await seal.end(); }
    const journal = reports+'/active-deployment.jsonl';
    const current = reports+'/active-deployment-session.json';
    await appendDeploymentHostJournal(journal,{deploymentId:b.operation,phase:terminal,event:'synthetic-runtime-sealed',details:receipt});
    assert.deepEqual(JSON.parse(fs.readFileSync(current,'utf8')),session);
    assert.deepEqual(review(b,r.mode),r);
    for (const [file,suffix] of [[journal,'.journal.jsonl'],[current,'.session.json']]) {
      fs.linkSync(file,reports+'/'+b.operation+suffix);
      fs.unlinkSync(file);
    }
    await deactivateDeploymentMaintenance(RECOVERY_COORDINATION_DIR,b.operation);
  }
  console.log(JSON.stringify({mode,operation:b.operation,before:hash(before),expected:hash(post),history:historyPin,delta:hash(groups),
    approval:env.SABALAN_QA_ACL_APPROVAL,startedAt:start,finishedAt:Date.now(),receipt,
    readback:change||mode==='seal',releaseAdmission:false,adoption:false}));
}

main().catch((error: unknown)=>{
  const line = error instanceof Error ? error.stack?.match(/^\s+at .*deployment-synthetic-acl\.js:(\d+):\d+/m)?.[1] : undefined;
  console.error(JSON.stringify({ok:false,code:'SYNTHETIC_RUNTIME_ACL_STOP',line:line||null}));
  process.exitCode=1;
});
