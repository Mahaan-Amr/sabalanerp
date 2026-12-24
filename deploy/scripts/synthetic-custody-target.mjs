/** Read-only selector for the interrupted UI seed. No grant or release authority. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';

import {observeQaSeedPrefix,erpQaDatabase,qaPrivateFile,nativeEnvironment} from './erp-edge-qa-runtime.mjs';
import {assertProtectedErpRemoteMount} from './protected-erp-target.mjs';

const root='/opt/sabalanerp', sha=data=>createHash('sha256').update(data).digest('hex');
const digest=/^[a-f0-9]{64}$/;
function pinned(file,pin) {
  assert.match(pin,digest);
  return JSON.parse(qaPrivateFile(file,pin,16*1024**2));
}



import {sameCustody,socketView,inspectControl} from './synthetic-maintenance-target.mjs';

const expected=[
  [
    "20261021120000_attendance_effective_rest_windows",
    "5f01ad2761a2464e85ad1f4827e7613dda22db8a8f3d9112492aea4914fb4700",
    "af48acb67350bc35b1ac156029d41011a9dc301cc605bce2729e978ae65e07e2"
  ],
  [
    "20261025120000_preserve_exact_fulfillment_quantities",
    "07086e6738ba752d96358e8491b00528827cb5c8af1544f4fc34fe7828974955",
    "af48acb67350bc35b1ac156029d41011a9dc301cc605bce2729e978ae65e07e2"
  ],
  [
    "20261028090000_sales_dispatch_invoices",
    "7ae25295e7ad168a8481dc350a8bd6cc677fc2a869ad4c934503fc7b41821c66",
    "af48acb67350bc35b1ac156029d41011a9dc301cc605bce2729e978ae65e07e2"
  ],
  [
    "20261028093000_sales_invoice_evidence_constraints",
    "7f02ab81a3c9aeee1f04455ff7a8e7d223f3de9fb4dd472036871e121685a719",
    "af48acb67350bc35b1ac156029d41011a9dc301cc605bce2729e978ae65e07e2"
  ],
  [
    "20261028100000_sales_invoice_correction_evidence",
    "351034a7c0584e26ee149567f57f9e86bdaeeeba0325ff870a2ffaacf46dfbec",
    "af48acb67350bc35b1ac156029d41011a9dc301cc605bce2729e978ae65e07e2"
  ],
  [
    "20261031130000_purchasing_operational_workspace",
    "16f16342572d47dee3627a27609666008619e9b748843b63d8bfb14a7e2689c5",
    "af48acb67350bc35b1ac156029d41011a9dc301cc605bce2729e978ae65e07e2"
  ],
  [
    "20261101160000_supply_chain_exact_purchase_quantities",
    "3060d9534e03fbfa4191fe7755bc4121c207b0f43cae051e942414d945dc1dad",
    "af48acb67350bc35b1ac156029d41011a9dc301cc605bce2729e978ae65e07e2"
  ],
  [
    "20261101170000_purchasing_private_attachments",
    "6c564dffad127a402ca6bbec87e57695d501b4f2b7b87427d6fd16e3e7ee84a9",
    "af48acb67350bc35b1ac156029d41011a9dc301cc605bce2729e978ae65e07e2"
  ],
  [
    "20261102120000_accounting_financial_approval_receipts",
    "d8ee324f20554891f7b276725326f07ac22658cf8180af0d70baf95f9e54f378",
    "af48acb67350bc35b1ac156029d41011a9dc301cc605bce2729e978ae65e07e2"
  ],
  [
    "20261104150000_purchasing_duty_optional_deadline",
    "54fd7acd7a0cd15dc15a77a1f03a6c25534eefc2202ff6d59d1d9769320e1646",
    "af48acb67350bc35b1ac156029d41011a9dc301cc605bce2729e978ae65e07e2"
  ],
  [
    "20261107000100_restart_dispatch_waybill_sequence_at_zero",
    "0e50811c771006cb5142c9f5430942d0e360f2d976232925bbf2ff1600802541",
    "af48acb67350bc35b1ac156029d41011a9dc301cc605bce2729e978ae65e07e2"
  ],
  [
    "20261107120000_legacy_waybill_reconstructions",
    "4bd5fa92a5693fc8690ee99e490db239792377ebdb9e84eb7f7a7b5f31496972",
    "af48acb67350bc35b1ac156029d41011a9dc301cc605bce2729e978ae65e07e2"
  ],
  [
    "20261108000100_start_new_waybill_numbers_at_one",
    "0919aa0d52d804324e5754d2f4b31291567778bb35aa77e6b50ca0fb7281e637",
    "5b4a569dd3aac0b8ce2a22884c8f08dfd85763ffe11ebd3e3adbdf052c1b7d2c"
  ]
];
const reviewPin='f319e800fad23d8b5d62375e473a70d8e85db5ba069266de561ac0d6736223dc';
const operation='deploy-20261224T132441Z-2d38b52d72d6e166-release';
const reports='/srv/sabalanerp-qa/ui-64cb7491bd874964ab705bfaed0c321c/synthetic/reports';
function assertIdleRuntimeLock() {
  // Never open, replace, acquire or truncate the preserved runtime lock.
  const file='/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data/deployment-runtime-control.lock';
  const measure=()=>{
    assert.equal(fs.realpathSync(file),file);
    const info=fs.lstatSync(file,{bigint:true});
    assert.ok(info.isFile() && info.uid===0n && info.nlink===1n && info.size===0n && (info.mode&0o7777n)===0o600n);
    assert.equal(info.dev,1794n);
    assert.equal(info.ino,158224n);
    return [info.ctimeNs,info.mtimeNs];
  };
  const before=measure();
  const locks=fs.readFileSync('/proc/locks','utf8');
  assert.match(locks,/\bFLOCK\s+ADVISORY\s+WRITE\s+70336\s+0*7:0*2:156487\b/);
  assert.doesNotMatch(locks,/\b0*7:0*2:158224\b/);
  assert.deepEqual(measure(),before);
}

function recoveryControl(qa,review) {
  const {image,target}=review;
  const {docker,plan}=qa;
  const proof={applicationCommit:plan.applicationCommit,backendImage:qa.backendImage};
  assert.notEqual(image,qa.backendImage);
  assert.notEqual(target,plan.applicationCommit);
  assert.match(image,/^sha256:[0-9a-f]{64}$/);
  assert.equal(target,'5e5adffb0a406775213dad3759c4809faa33f5dc');
  assert.ok(Number.isSafeInteger(review.rawBytes) && review.rawBytes>=389746 && review.rawBytes<=1048576);
  const [control]=JSON.parse(docker(['image','inspect',image]));
  const input=pinned(review.controlInput.file,review.controlInput.sha256);
  assert.equal(input.format,'sabalan-synthetic-control-input/v1');
  assert.equal(input.target,target);
  assert.equal(input.blue,proof.applicationCommit);
  assert.equal(input.image,proof.backendImage);
  assert.equal(input.releaseAdmission,false);
  assert.equal(input.files.length,12);
  assert.equal(input.typescript,'5.9.2');
  assert.equal(sha(JSON.stringify(input.files)),input.payloadSha256);
  assert.equal(input.payloadBytes,389746);
  assert.equal(input.payloadSha256,'227d4160240f0d7e2fe1d740e7622518a7dff2e392fdf1d02bc5433a56b282d1');
  const [blue]=JSON.parse(docker(['image','inspect',proof.backendImage]));
  assert.equal(control.Id,image);
  assert.equal(control.Os,'linux');
  assert.equal(control.Architecture,blue.Architecture);
  for(const key of ['Env','WorkingDir','User','Shell','Healthcheck','OnBuild'])
    assert.deepEqual(control.Config[key],blue.Config[key]);
  assert.equal(control.Config.WorkingDir,'/app');
  assert.ok(['','0','root','0:0','root:root'].includes(control.Config.User??''));
  assert.deepEqual(control.Config.Entrypoint,['/bin/false']);
  assert.equal(control.Config.Labels['io.sabalan.synthetic.blue'],proof.backendImage);
  assert.equal(control.Config.Labels['io.sabalan.synthetic.payload'],input.payloadSha256);
  assert.equal(control.Config.Labels['io.sabalan.performance.source-hash'],input.sourceHash);
  assert.equal(control.RootFS.Layers.length,blue.RootFS.Layers.length+1);
  assert.deepEqual(control.RootFS.Layers.slice(0,-1),blue.RootFS.Layers);
  // Engine Size can be compressed. The installed diffID commits to the raw tar.
  assert.match(review.layer.sha256,digest);
  const bytes=qaPrivateFile(review.layer.file,review.layer.sha256,1024**2);
  const raw=bytes[0]===31 && bytes[1]===139 ? gunzipSync(bytes,{maxOutputLength:review.rawBytes}) : bytes;
  assert.equal('sha256:'+sha(raw),control.RootFS.Layers.at(-1));
  const measured=JSON.parse(execFileSync('python3',['-I','-B',fileURLToPath(new URL('./synthetic-postlease-layer.py',import.meta.url)),
    JSON.stringify(input.files),String(review.rawBytes)],{input:raw,env:nativeEnvironment,stdio:['pipe','pipe','pipe'],timeout:10000}));
  assert.deepEqual(measured,{layerBytes:review.rawBytes,payloadBytes:input.payloadBytes,files:12});
  assert.equal(control.Config.Labels['io.sabalan.performance.source-commit'],target);
  assert.equal(Object.keys(control.Config.Volumes??{}).length,0);
  return input;
}



// Read-only catalog projection from protectedDatabaseRoleRecovery at 5e5adffb.
// Compare every canonical object and grant against the previously admitted snapshot.
const catalog=`
  WITH objects AS (
    SELECT 'DATABASE' AS kind, '' AS name, '' AS arguments,
      format('%I', datname) AS target, datdba AS owner, 'd'::"char" AS code, datacl AS acl, false AS security_definer
    FROM pg_database WHERE datname = current_database()
    UNION ALL
    SELECT 'SCHEMA', nspname, '', format('%I', nspname), nspowner, 'n', nspacl, false
    FROM pg_namespace WHERE nspname = 'public'
    UNION ALL
    SELECT CASE WHEN c.relkind = 'S' THEN 'SEQUENCE' ELSE 'TABLE' END,
      c.relname, '', format('%I.%I', 'public', c.relname), c.relowner,
      CASE WHEN c.relkind = 'S' THEN 's'::"char" ELSE 'r'::"char" END, c.relacl, false
    FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    UNION ALL
    SELECT 'COLUMN', c.relname, a.attname, format('%I.%I', 'public', c.relname), c.relowner,
      'c'::"char", a.attacl, false
    FROM (VALUES ('seller_goal_indicators', 'archivedAt'), ('seller_goal_indicators', 'archivedById'), ('seller_goal_indicators', 'version'), ('seller_goals', 'archivedAt'), ('seller_goals', 'version'), ('sales_team_goals', 'archivedAt'), ('sales_team_goals', 'version')) AS reviewed(relation, column_name)
    JOIN pg_class c ON c.relname = reviewed.relation
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = reviewed.column_name
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL
    SELECT CASE WHEN p.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
      p.proname, oidvectortypes(p.proargtypes), format('%I.%I(%s)', 'public', p.proname, oidvectortypes(p.proargtypes)),
      p.proowner, 'f', p.proacl, p.prosecdef
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
  )
  SELECT kind, name, arguments, target, pg_get_userbyid(owner) AS owner, security_definer AS "securityDefiner",
    COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'grantee', CASE WHEN a.grantee = 0 THEN '' ELSE pg_get_userbyid(a.grantee) END,
        'privilege', a.privilege_type, 'grantable', a.is_grantable, 'grantor', pg_get_userbyid(a.grantor)))
      FROM aclexplode(CASE WHEN kind = 'COLUMN' THEN acl ELSE COALESCE(acl, acldefault(code, owner)) END) a
    ), '[]'::jsonb) AS grants
  FROM objects
`;
const unsupported=`
    WITH protected_columns(relation, column_name) AS (VALUES ('seller_goal_indicators', 'archivedAt'), ('seller_goal_indicators', 'archivedById'), ('seller_goal_indicators', 'version'), ('seller_goals', 'archivedAt'), ('seller_goals', 'version'), ('sales_team_goals', 'archivedAt'), ('sales_team_goals', 'version'))
    SELECT EXISTS(SELECT FROM pg_default_acl)
      OR EXISTS(SELECT FROM pg_attribute a JOIN pg_class c ON a.attrelid = c.oid
        WHERE c.relnamespace = 'public'::regnamespace AND a.attacl IS NOT NULL
          AND NOT EXISTS (SELECT FROM protected_columns reviewed
            WHERE c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
              AND reviewed.relation = c.relname AND reviewed.column_name = a.attname))
      OR EXISTS(SELECT FROM pg_type WHERE typnamespace = 'public'::regnamespace AND typacl IS NOT NULL)
      OR EXISTS(SELECT FROM pg_largeobject_metadata)
      OR EXISTS(SELECT FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname NOT IN ('public', 'information_schema'))
      AS present
  `;
const roles=`
    WITH sepidar_schema AS (
      SELECT EXISTS (SELECT FROM pg_catalog.pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY(ARRAY['sepidar_customer_opening_lock','sepidar_customer_opening_register_manifest','sepidar_customer_opening_runtime_admitted']::text[])) AS present
    )
    SELECT r.rolname AS name, r.rolcanlogin AS login, r.rolconnlimit AS "connectionLimit",
      CASE
        WHEN r.rolname = 'sabalan_sepidar_opening_controller' AND NOT r.rolcanlogin AND auth.rolpassword IS NULL
          AND r.rolvaliduntil = '-infinity'::timestamptz THEN NULL
        ELSE r.rolvaliduntil::text
      END AS "validUntil",
      sepidar_schema.present AS "hasSepidar",
      NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit OR r.rolreplication OR r.rolbypassrls)
      AND r.rolconfig IS NULL AND (r.rolcanlogin OR auth.rolpassword IS NULL)
      AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid OR roleid = r.oid)
      AND NOT EXISTS (
        SELECT FROM pg_shdepend
        WHERE refclassid = 'pg_authid'::regclass AND refobjid = r.oid AND deptype = 'o'
      )
      AND NOT EXISTS (SELECT FROM pg_db_role_setting WHERE setrole = r.oid) AS restricted
    FROM pg_roles r JOIN pg_authid auth USING (oid) CROSS JOIN sepidar_schema
    WHERE r.rolname IN ('sabalan_application_runtime', 'sabalan_allocation_controller') OR (sepidar_schema.present AND r.rolname = 'sabalan_sepidar_opening_controller')
  `;

const compare=(a,b)=>a<b?-1:a>b?1:0;
const identity=o=>JSON.stringify([o.kind,o.name,o.arguments]);
function projection(state) {
  assert.equal(state.unsupported,false);
  const attributes=state.roles.map(({name,login,connectionLimit,validUntil,restricted})=>{
    assert.equal(restricted,true);
    return {name,login,connectionLimit,validUntil};
  }).sort((a,b)=>compare(a.name,b.name));
  const objects=state.objects.map(({kind,name,arguments:args,owner,securityDefiner,grants})=>({
    kind,name,arguments:args,owner,securityDefiner,
    grants:grants.map(({grantee,privilege,grantable,grantor})=>({grantee,privilege,grantable,grantor}))
      .sort((a,b)=>compare(JSON.stringify(a),JSON.stringify(b)))
  })).sort((a,b)=>compare(identity(a),identity(b)));
  return {version:1,sourceDatabase:erpQaDatabase,control:'sabalan_qa_control',roles:attributes,objects};
}

function database(qa,db) {
  assert.ok(db===erpQaDatabase || /^sabalan_safety_[a-f0-9]{12}$/.test(db));
  const sequence=db===erpQaDatabase?'TRUE':`EXISTS(SELECT FROM pg_sequences s CROSS JOIN
    public.accounting_dispatch_waybill_number_seq v WHERE s.schemaname='public'
      AND s.sequencename='accounting_dispatch_waybill_number_seq' AND s.min_value=1
      AND s.start_value=1000000001 AND v.last_value=1 AND NOT v.is_called
      AND NOT EXISTS(SELECT FROM public.accounting_dispatch_waybills WHERE number=1))`;
  const statement=`BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
    SET LOCAL search_path=pg_catalog;
    SET LOCAL TIME ZONE 'UTC';
    SELECT json_build_object(
      'system',(pg_control_system()).system_identifier::text,'oid',d.oid::text,'name',d.datname,'limit',d.datconnlimit,
      'unsupported',(${unsupported}),'objects',(SELECT json_agg(x) FROM (${catalog}) x),
      'roles',(SELECT json_agg(x) FROM (${roles}) x),
      'operations',(SELECT json_agg(json_build_object(
        'id',id,'phase',phase,'owner',owner,'target',"targetCommit",'release',"releaseId",'key',"activeKey",
        'token',encode(sha256(convert_to("leaseToken",'UTF8')),'hex'),'cp',"checkpointJson",
        'start',extract(epoch FROM "startedAt")*1000,'end',extract(epoch FROM "completedAt")*1000,
        'expiry',extract(epoch FROM "leaseExpiresAt")*1000,'heartbeat',extract(epoch FROM "heartbeatAt")*1000))
        FROM public.deployment_operations),
      'rows',(SELECT json_agg(json_build_array(migration_name,checksum,logs,finished_at IS NOT NULL AND rolled_back_at IS NULL)
        ORDER BY migration_name COLLATE "C") FROM public._prisma_migrations),
      'stats',(SELECT json_agg(json_build_array(datid,stats_reset,tup_inserted,tup_updated,tup_deleted) ORDER BY datid)
        FROM pg_stat_database WHERE datid IN (16384,73877)),
      'time',floor(extract(epoch FROM clock_timestamp())*1000))
    FROM pg_database d JOIN pg_roles r ON r.oid=d.datdba
    WHERE ${sequence} AND d.datname=current_database() AND current_user=session_user AND current_user='sabalan_qa_control'
      AND r.rolname=session_user AND r.rolsuper AND r.rolcanlogin AND d.datallowconn AND NOT d.datistemplate
      AND inet_server_addr() IS NULL AND NOT pg_is_in_recovery() AND current_setting('track_counts')='on'
      AND current_setting('transaction_read_only')='on'
      AND NOT EXISTS(SELECT FROM pg_prepared_xacts)
      AND NOT EXISTS(SELECT FROM pg_locks WHERE locktype='advisory')
      AND NOT EXISTS(SELECT FROM pg_stat_activity WHERE pid<>pg_backend_pid()
        AND (backend_type='client backend' OR backend_type='walsender' OR application_name LIKE 'sabalan-lock-%'))
      AND NOT EXISTS(SELECT FROM pg_database WHERE NOT datistemplate AND datname<>'postgres' AND oid NOT IN (16384,73877));
    ROLLBACK;`;
  return JSON.parse(qa.docker(['exec','-i','-e','PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=15000',
    qa.postgres.Id,'psql','-XAtq','-v','ON_ERROR_STOP=1','-U','sabalan_qa_control','-d',db],statement));
}

function safetyReceipts(rows,proof){
  assert.equal(rows.length,452);
  assert.equal(new Set(rows.map(r=>r[0])).size,452);
  assert.equal(sha(rows.slice(0,439).map(([name,sum])=>name+':'+sum).join('\n')),proof.prefixSha256);
  const prior=rows.slice(439);
  const logs=expected.map(([name,sum,epoch],i)=>{
    const row=prior.find(r=>r[0]===name);
    assert.ok(row && row[1]===sum);
    const receipt=JSON.parse(row[2]);
    assert.equal(receipt.order,i);
    assert.equal(receipt.format,'sabalan-protected-current-release/v2');
    assert.equal(receipt.sqlSha256,sum);
    assert.equal(receipt.releaseSetSha256,epoch);
    assert.match(receipt.catalogSha256,digest);
    assert.equal(receipt.deploymentId,operation);
    assert.equal(receipt.releaseId,operation.slice(7));
    assert.deepEqual(receipt.catalogDatabase,{name:erpQaDatabase,oid:proof.oid,systemIdentifier:proof.system});
    return sha(row[2]);
  });
  assert.equal(logs[10],'f1a9521f1c320d02126d3068240c03146e80b6b680ddb1bb11df8dbe98c332a7');
  assert.equal(logs[12],'e111c81c25b892e3cdd15d3d34e6dd56d78dc54fefcbf5a470d4eb2aeef2ea05');

  return logs;
}

async function observe(){
  const evidence=JSON.parse(fs.readFileSync(0,'utf8'));
  const request=pinned(reports+'/inspect-f7c81dbc/inspection.json','8f6e7081f091061e25c6d4353333cb0646c8a35a004846ec7438464132e3e0b0');
  sameCustody();
  assertIdleRuntimeLock();
  const review=pinned(reports+'/synthetic-postplan/current-review.json',reviewPin);
  assert.equal(review.operation,operation);
  const {stage,target,image,prefixFile,prefixPin}=review;
  assert.equal(stage,'current');
  const claim=pinned(review.claim.file,review.claim.sha256);
  assert.equal(review.claim.sha256,'5bd0cfc4528d4dc1dc438c2d946ebc3679ce4c47d620354f0cdaeb544dc7c56e');
  const witness=pinned(review.capacity.witness.file,review.capacity.witness.sha256);
  assert.equal(witness.rawControlLayerBytes,316928);
  assert.equal(witness.physicalSha256,review.physical.sha256);
  assert.ok(witness.sufficient && !witness.estimate);
  for(const key of ['local','remote','forecast']) {
    const row=pinned(review.capacity[key].file,review.capacity[key].sha256);
    assert.ok(row.ok && row.sufficient);
  }
  assert.ok(['current','accounting','reader'].includes(stage));
  const proof=pinned(prefixFile,prefixPin);
  const initial=pinned(review.initialReviewFile,proof.reviewSha256);
  assert.equal(initial.format,'sabalan-qa-prefix-review/v1');
  assert.equal(proof.format,'sabalan-qa-seeded-prefix/v1');
  assert.equal(proof.completed,439);
  assert.equal(claim.initialPin,proof.reviewSha256);
  assert.equal(claim.system,proof.system);
  assert.equal(claim.oid,proof.oid);
  assert.equal(witness.qaPlanSha256,proof.qaPlanSha256);
  assert.equal(witness.manifestSha256,initial.manifest.sha256);
  assert.equal(witness.witness,initial.witness);
  assert.equal(proof.witness,initial.witness);
  assert.equal(proof.forecastSha256,initial.capacity.witness.sha256);
  const original=pinned(initial.capacity.witness.file,proof.forecastSha256);
  assert.equal(original.witness,proof.witness);
  assert.equal(original.qaPlanSha256,proof.qaPlanSha256);
  assert.equal(original.manifestSha256,initial.manifest.sha256);
  assert.ok(original.sufficient && !original.estimate);
  assert.equal(proof.operations,0);
  assert.equal(proof.releaseAdmission,false);
  assert.equal(proof.prefixSha256,'6af61eefc035a0e625ddffb53a005ea581082bcf47650582539d55fe974bdd60');
  assert.equal(proof.qaPlanSha256,process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256);
  for(const key of ['system','oid','database','postgresId','postgresImage','backendImage','engineId',
    'operatorSha256','volumeIdentity','fixtureSha256','qaPlanSha256']) assert.equal(initial[key],proof[key]);
  const qa=observeQaSeedPrefix(root,initial.envFile,true);
  const {plan,postgres:pg,docker,sql}=qa;
  assert.equal(qa.target.qaPlanSha256,proof.qaPlanSha256);
  assert.equal(plan.applicationCommit,proof.applicationCommit);
  assert.equal(plan.engineId,proof.engineId);
  assert.equal(pg.Id,proof.postgresId);
  assert.equal(pg.Image,proof.postgresImage);
  assert.equal(pg.RestartCount,0);
  assert.equal(pg.State.StartedAt,initial.startedAt);
  assert.equal(qa.backendImage,proof.backendImage);
  assert.equal(qa.identity.systemIdentifier,proof.system);
  assert.equal(proof.database,erpQaDatabase);
  const input=inspectControl(qa,review);
  const [bridge]=JSON.parse(docker(['network','inspect','sabalanerp_app_network']));
  assert.ok(bridge.Internal && bridge.Id===initial.networkId && bridge.Driver==='bridge');
  assert.deepEqual(Object.keys(bridge.Containers),[pg.Id]);
  assert.deepEqual(Object.keys(pg.NetworkSettings.Networks),['sabalanerp_app_network']);
  assert.equal(pg.NetworkSettings.Networks.sabalanerp_app_network.NetworkID,bridge.Id);
  assert.equal(pg.Mounts.length,1);
  const data=pg.Mounts[0];
  assert.ok(data.Name==='sabalanerp_postgres_data' && data.RW && data.Type==='volume'
    && data.Destination==='/var/lib/postgresql/data' && data.Source==='/var/lib/docker/volumes/sabalanerp_postgres_data/_data');
  assert.equal(fs.realpathSync(data.Source),data.Source);
  const stat=fs.statSync(data.Source,{bigint:true});
  assert.equal(String(stat.dev)+':'+String(stat.ino),proof.volumeIdentity);
  const raw=qaPrivateFile(initial.envFile,plan.environmentSha256,1024**2).toString();
  const directories=[...raw.matchAll(/^DEPLOYMENT_REPORT_DIR_HOST=([a-zA-Z0-9._/-]+)\r?$/gm)];
  assert.equal(directories.length,1);
  const dir=directories[0][1];
  const directory=fs.lstatSync(dir);
  assert.ok(directory.isDirectory() && directory.uid===0 && (directory.mode&0o077)===0);
  assert.equal(fs.lstatSync(path.join(root,'.deploy-state/erp-blue-green'),{throwIfNoEntry:false}),undefined);
  assert.equal(prefixFile,path.join(dir,'prefix-439.json'));
  assert.equal(fs.realpathSync(dir),dir);
  const acl=pinned(path.join(dir,'prefix-acl.json'),proof.aclSha256);
  assert.ok(acl.snapshot && acl.expected && acl.format==='sabalan-qa-prefix-acl/v1');
  assert.equal(acl.prefix,proof.prefixSha256);
  assert.equal(acl.sourceDatabase,erpQaDatabase);
  assert.equal(acl.system,proof.system);
  assert.equal(acl.oid,proof.oid);
  const started=pinned(path.join(dir,'prefix-started.json'),proof.startedSha256);
  for (const k of Object.keys(started)) if(k!=='startedAt') assert.deepEqual(started[k],proof[k]);
  await assertProtectedErpRemoteMount('/srv/sabalanerp-qa/remote',plan.backupHost,true);

  assert.equal(dir,reports);
  assert.equal(plan.engineId,'4887ff3b-4889-48d0-9c36-44efbf456917');
  assert.equal(pg.State.Pid,62014);
  assert.equal(initial.witness,'ui');
  assert.equal(request.qaPlanSha256,proof.qaPlanSha256);
  const replacement=recoveryControl(qa,request);

  assert.equal(proof.oid,'16384');
  assert.equal(proof.database,erpQaDatabase);
  const live={system:proof.system,oid:proof.oid,owner:'sabalan_qa_control'};
  const delivery=sha(JSON.stringify([proof.qaPlanSha256,prefixPin,pg.Id,pg.State.StartedAt,bridge.Id,proof.volumeIdentity]));
  const binding={format:'sabalan-synthetic-maintenance/v1',stage,operation,target,image,previous:qa.backendImage,
    system:live.system,oid:live.oid,database:erpQaDatabase,owner:live.owner,plan:proof.qaPlanSha256,
    postgres:pg.Id,blue:plan.applicationCommit,delivery,prefixPin,reviewPin,payload:input.payloadSha256};
  const {socket,socketDirectory}=socketView(pg);
  binding.socket=socket;

  assert.deepEqual(socket,['187','157591']);
  assert.deepEqual(socketDirectory,['187','528107']);

  assert.deepEqual(binding,evidence.binding);
  const check=()=>{
    sameCustody();
    assertIdleRuntimeLock();
    assert.equal(docker(['ps','--no-trunc','-q']).trim(),pg.Id);
    const [now]=JSON.parse(docker(['inspect',pg.Id]));
    assert.equal(now.State.StartedAt,initial.startedAt);
    assert.equal(now.RestartCount,0);
    assert.equal(now.State.Pid,62014);
    assert.deepEqual(socketView(now).socket,socket);
    for(const id of [image,request.image]) assert.equal(docker(['ps','-aq','--no-trunc','--filter','ancestor='+id]).trim(),'');
  };
  check();
  const journal=fs.readFileSync(reports+'/active-deployment.jsonl');
  assert.equal(sha(journal),'b9e5327ac7d0d34fbcf25cbee89fbab9a9835308a9586879665bc8d2b6044111');
  for(const entry of journal.toString().trim().split('\n')) {
    const {hash,...unsigned}=JSON.parse(entry);
    assert.equal(sha(JSON.stringify(unsigned)),hash);
  }
  const current=database(qa,erpQaDatabase);
  const old=database(qa,evidence.safety);
  check();
  assert.deepEqual(current.stats,old.stats);
  assert.equal(current.stats.length,2);
  for(const [db,safety] of [[current,false],[old,true]]) {
    assert.equal(db.system,proof.system);
    assert.equal(db.oid,safety?'16384':'73877');
    assert.equal(db.limit,safety?0:-1);
    assert.equal(db.name,safety?evidence.safety:erpQaDatabase);
    assert.ok(db.time>evidence.deadline && Math.abs(Date.now()-db.time)<60000);
    assert.equal(db.operations.length,1);
    const [op]=db.operations;
    assert.equal(op.id,operation);
    assert.equal(op.phase,safety?'ROLLBACK_STARTED':'ROLLED_BACK');
    assert.equal(op.key,safety?'production':null);
    assert.equal(op.owner,'synthetic-maintenance');
    assert.equal(op.target,target);
    assert.equal(op.release,operation.slice(7));
    assert.equal(op.token,evidence.token);
    assert.equal(op.expiry,evidence.deadline);
    assert.deepEqual(op.cp,evidence.checkpoint);
    assert.ok(op.start<op.heartbeat && op.heartbeat<op.expiry);
    if(safety) assert.equal(op.end,null);
    else assert.ok(op.end>=op.heartbeat && op.end<op.expiry);
    assert.ok(db.rows.every(row=>row[3]===true));
  }
  assert.equal(current.operations[0].start,old.operations[0].start);
  assert.equal(current.operations[0].heartbeat,old.operations[0].heartbeat);
  assert.equal(current.rows.length,439);
  assert.deepEqual(current.rows,old.rows.slice(0,439));
  const logs=safetyReceipts(old.rows,proof);
  const snapshot=projection(current);
  assert.deepEqual(snapshot,acl.snapshot);
  assert.equal(sha(JSON.stringify(snapshot)),'be1b3088b82e000a256e6a667187196beedac4df7374b106d7974e2f76395298');
  const grants=JSON.parse(sql(`BEGIN READ ONLY; SELECT json_agg(c.relname||':'||a.privilege_type) FROM pg_class c
    CROSS JOIN LATERAL aclexplode(c.relacl) a WHERE a.grantee='sabalan_application_runtime'::regrole
    AND c.relnamespace='public'::regnamespace AND c.relowner=a.grantor AND NOT a.is_grantable; ROLLBACK;`));
  assert.deepEqual(grants.sort(),acl.expected);
  const safety=projection(old);
  assert.deepEqual(safety.roles,snapshot.roles);
  assert.ok(safety.objects.length>0);
  check();
  const digest=sha(JSON.stringify([current.stats,old.rows,current.operations,old.operations,safety,proof.volumeIdentity,pg.Id]));
  process.stdout.write(JSON.stringify({digest,logs,time:old.time,payload:replacement.payloadSha256}));
}
observe().catch(error=>{
  const line=error.stack?.match(/synthetic-custody-target\.mjs:(\d+):/);
  process.stderr.write('CUSTODY_TARGET:'+String(Number(line?.[1])||0)+'\n');
  process.exitCode=1;
});
