// Runs in the pinned Blue backend image with no mounts and only the QA internal bridge.
// Require an empty cluster on entry. The host owns the durable one-shot claim and FD9.
'use strict';
const fs = require('node:fs');
const {createHash,randomBytes} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const assert = require('node:assert/strict');
const {Client} = require('pg');
const roles = require('/app/dist/services/protectedDatabaseRoleRecovery');
const sha = data=>createHash('sha256').update(data).digest('hex');
const database = 'sabalanerp_qa_road_legacy';
const runtime = 'sabalan_application_runtime';
const controller = 'sabalan_allocation_controller';
const prefix = '6af61eefc035a0e625ddffb53a005ea581082bcf47650582539d55fe974bdd60';
const control = 'sabalan_qa_control';

// Direct predecessor grants, before the 2026112012... migrations add their privileges.
// No grants to the controller. Its security-definer routines are owned by later SQL.
const rights = {
  'DELETE,SELECT': 'crm_customer_cards logistics_loading_lines',
  'DELETE,INSERT,SELECT': 'shipment_quantity_evidence',
  SELECT: [
    'partner_commercial_numbers performance_disclosure_revision partner_identity_evidence partner_terms_policies',
    'driver_vehicle_assignments external_driver_vehicle_assignments partner_retail_receipt_allocations',
    'accounting_parties accounting_party_role_assignments effective_authorization_state effective_action_grants',
    'workspace_permissions feature_permissions products departments project_addresses phone_numbers',
    'contract_templates contract_discount_ranges sales_commercial_settings web_push_subscriptions',
    'notification_policy_versions notification_preferences hr_feature_access_grants hr_workspace_access_grants',
    'partner_sale_cases partner_profiles',
  ].join(' '),
  'INSERT,SELECT': [
    'external_driver_documents external_vehicle_documents partner_commercial_accounts',
    'partner_duplicate_customer_matches simple_performance_profiles partner_case_events',
    'partner_payment_installments partner_payment_plans partner_retail_receipts partner_conversion_dispositions',
    'partner_inquiry_approvals partner_inquiry_assignments partner_profile_responder_assignments',
    'sales_contract_draft_audits sales_contract_seller_audits authentication_events',
    'sales_contract_product_graph_audits contract_confirmation_audit_logs contract_approved_pricing_rows',
    'contract_approved_pricing_versions contract_pricing_readiness_reasons sales_reporting_events',
  ].join(' '),
  'SELECT,UPDATE': 'attendance_terminals users crm_customers',
  'INSERT,SELECT,UPDATE': [
    'auth_sessions sales_contracts sales_contract_product_graph_states sales_contract_edit_sessions',
    'contract_public_confirmations contract_cancellation_notice_attempts contract_cancellation_notices',
    'contract_pricing_readiness_results contract_approved_pricing_heads contract_dispatch_authorities',
    'notification_events notification_outbox notification_delivery_attempts',
  ].join(' '),
};

function stage() {
  const base = '/app/prisma/';
  const files = fs.readdirSync(base+'migrations').filter(x=>x!=='migration_lock.toml').sort();
  assert.equal(files.length,558);
  const target = fs.mkdtempSync('/tmp/qa-prefix-');
  fs.mkdirSync(target+'/migrations');
  function copy(name,hash,include=true) {
    const file = base+name;
    assert.equal(fs.realpathSync(file),file);
    assert.ok(fs.lstatSync(file).isFile());
    const raw = fs.readFileSync(file);
    const pin = sha(raw);
    if (hash) assert.equal(pin,hash);
    if (include) fs.writeFileSync(target+'/'+name,raw,{flag:'wx',mode:0o400});
    return pin;
  }
  copy('schema.prisma','6beecd75a3db28f80a0236da509b32aba0659645cbf8ac1ef9ff197fa20559bf');
  copy('migrations/migration_lock.toml','693566b52c49db47a2b0901d12400aa3d710d13a49f4a2a154b80c0505ed737c');
  const lines = files.map((name,i)=>{
    assert.match(name,/^\d{14}_\w+$/);
    const dir = 'migrations/'+name;
    assert.deepEqual(fs.readdirSync(base+dir),['migration.sql']);
    if (i<439) fs.mkdirSync(target+'/'+dir);
    return name+':'+copy(dir+'/migration.sql',null,i<439);
  });
  assert.equal(sha(lines.join('\n')),'10c11e96e950fe14640bbadd075ac51dfb1c261cf2bc2d4c01d74766df9b69d6');
  assert.equal(sha(lines.slice(0,556).join('\n')),'d800ed4ee218927668218adc39f6a23d78f73525ccb740c51449023a2b449616');
  assert.equal(sha(lines.slice(0,439).join('\n')),prefix);
  return target+'/schema.prisma';
}

async function provision(client,password) {
  const verifier = roles.firstSplitCredentialVerifier(Buffer.from(password),randomBytes(16));
  const options = ' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS';
  await client.query('CREATE ROLE '+controller+options+' NOLOGIN PASSWORD NULL');
  await client.query('CREATE ROLE '+runtime+options+" LOGIN PASSWORD '"+verifier+"'");
  const expected = [];
  for (const [privileges,names] of Object.entries(rights)) {
    for (const name of names.split(' ')) {
      assert.match(name,/^[a-z_]+$/);
      await client.query('GRANT '+privileges+' ON TABLE public."'+name+'" TO '+runtime);
      for (const privilege of privileges.split(',')) expected.push(name+':'+privilege);
    }
  }
  assert.equal(new Set(expected).size,expected.length);
  const actual = await client.query("SELECT c.relname||':'||a.privilege_type AS entry, "+
    "c.relowner=a.grantor AND NOT a.is_grantable AND c.relkind='r' AND c.relnamespace='public'::regnamespace AS valid "+
    "FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a WHERE a.grantee=$1::regrole",[runtime]);
  assert.ok(actual.rows.every(x=>x.valid));
  assert.deepEqual(actual.rows.map(x=>x.entry).sort(),expected.sort());
  const proof = await client.query("SELECT rolpassword=$1 AS matches FROM pg_authid WHERE rolname=$2",[verifier,runtime]);
  assert.equal(proof.rows[0].matches,true);
  return expected;
}

async function main() {
  const input = JSON.parse(fs.readFileSync(0,'utf8'));
  assert.equal(input.format,'sabalan-qa-prefix-input/v1');
  assert.ok(fs.existsSync('/.dockerenv') && !fs.existsSync('/var/run/docker.sock'));
  assert.equal(process.cwd(),'/app');
  assert.match(input.host,/^172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/);
  assert.notEqual(input.password,input.runtimePassword);
  const url = 'postgresql://'+control+':'+encodeURIComponent(input.password)+'@'+input.host+':5432/'+database;
  const client = new Client({connectionString:url,connectionTimeoutMillis:10000});
  await client.connect();
  const identity = async ()=>{
    const {rows} = await client.query("SELECT (pg_control_system()).system_identifier::text AS system, oid::text AS oid "+
      "FROM pg_database WHERE datname=current_database() AND datname=$1 AND datdba=current_user::regrole "+
      "AND current_user=session_user AND current_user=$2 AND NOT pg_is_in_recovery() AND inet_server_addr()=$3::inet",
      [database,control,input.host]);
    assert.deepEqual(rows,[{system:input.system,oid:input.oid}]);
  };
  try {
    await identity();
    const auth = await client.query("SELECT EXISTS(SELECT FROM pg_hba_file_rules WHERE type='host' "+
      "AND address='all' AND auth_method='scram-sha-256') AND NOT EXISTS(SELECT FROM pg_hba_file_rules "+
      "WHERE error IS NOT NULL OR (type LIKE 'host%' AND auth_method<>'scram-sha-256' "+
      "AND address NOT IN ('127.0.0.1','::1'))) AS ok");
    assert.equal(auth.rows[0].ok,true);
    const guard = await client.query('SELECT pg_try_advisory_lock(739439117) AS owned');
    assert.equal(guard.rows[0].owned,true);
    const empty = await client.query("SELECT NOT EXISTS(SELECT FROM pg_class WHERE relnamespace='public'::regnamespace) "+
      "AND NOT EXISTS(SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace) "+
      "AND NOT EXISTS(SELECT FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname NOT IN ('information_schema','public')) "+
      "AND NOT EXISTS(SELECT FROM pg_roles WHERE rolname !~ '^pg_' AND rolname<>current_user) "+
      "AND NOT EXISTS(SELECT FROM pg_default_acl) AND NOT EXISTS(SELECT FROM pg_extension WHERE extname<>'plpgsql') "+
      "AND NOT EXISTS(SELECT FROM pg_database WHERE NOT datistemplate AND datname NOT IN ('postgres',current_database())) AS ok");
    assert.equal(empty.rows[0].ok,true);
    const schema = stage();
    execFileSync(process.execPath,['/app/node_modules/prisma/build/index.js','migrate','deploy','--schema',schema],{
      env:{PATH:process.env.PATH,HOME:'/tmp',DATABASE_URL:url+'?schema=public',PRISMA_HIDE_UPDATE_MESSAGE:'1'},
      stdio:'pipe',timeout:900000,maxBuffer:8*1024**2,
    });
    await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    await client.query("SET LOCAL lock_timeout='3s'");
    await identity();
    await client.query('LOCK TABLE public._prisma_migrations, public.deployment_operations IN SHARE ROW EXCLUSIVE MODE');
    const operations = await client.query('SELECT 1 FROM public.deployment_operations LIMIT 1');
    assert.equal(operations.rowCount,0);
    const ledger = await client.query('SELECT migration_name,checksum,finished_at,rolled_back_at FROM public._prisma_migrations ORDER BY migration_name COLLATE "C"');
    assert.equal(ledger.rowCount,439);
    assert.ok(ledger.rows.every(x=>x.finished_at && x.rolled_back_at===null));
    assert.equal(sha(ledger.rows.map(x=>x.migration_name+':'+x.checksum).join('\n')),prefix);
    const expected = await provision(client,input.runtimePassword);
    await client.query('COMMIT');
    await identity();
    const snapshot = await roles.captureProtectedDatabaseRoles(url,{runtime,controller},async snapshotId=>{
      assert.ok(snapshotId);
    });
    assert.equal(snapshot.sourceDatabase,database);
    assert.equal(snapshot.control,control);
    assert.deepEqual(snapshot.roles,[controller,runtime].map(name=>({
      name,login:name===runtime,connectionLimit:-1,validUntil:null,
    })));
    const direct = [];
    for (const obj of snapshot.objects) for (const grant of obj.grants) {
      if (![runtime,controller].includes(grant.grantee)) continue;
      assert.ok(grant.grantee===runtime && obj.kind==='TABLE' && grant.grantor===control && !grant.grantable);
      direct.push(obj.name+':'+grant.privilege);
    }
    assert.deepEqual(direct.sort(),expected);
    const app = new Client({host:input.host,database,user:runtime,password:input.runtimePassword,connectionTimeoutMillis:10000});
    await app.connect();
    try {
      const probe = await app.query("SELECT current_user=session_user AND current_user=$1 "+
        "AND has_table_privilege('public.attendance_terminals','SELECT') "+
        "AND has_table_privilege('public.attendance_terminals','UPDATE') "+
        "AND has_table_privilege('public.crm_customer_cards','DELETE') "+
        "AND NOT has_table_privilege('public.crm_customer_cards','INSERT') "+
        "AND NOT has_table_privilege('public.deployment_operations','SELECT') "+
        "AND NOT has_table_privilege('public._prisma_migrations','SELECT') AS ok",[runtime]);
      assert.equal(probe.rows[0].ok,true);
    } finally {await app.end();}
    await identity();
    process.stdout.write(JSON.stringify({format:'sabalan-qa-prefix-acl/v1',prefix,system:input.system,oid:input.oid,
      sourceDatabase:database,expected,snapshot}));
  } finally {await client.end();}
}

main().catch(()=>{process.stderr.write('QA_PREFIX_INITIALIZATION_FAILED\n');process.exitCode=1;});
