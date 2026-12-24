/** Read-only selector for the interrupted UI seed. No grant or release authority. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {rollbackCapacity} from './synthetic-maintenance-capacity.mjs';
import {observeQaSeedPrefix,erpQaDatabase,qaPrivateFile,nativeEnvironment} from './erp-edge-qa-runtime.mjs';
import {assertProtectedErpRemoteMount} from './protected-erp-target.mjs';

const root='/opt/sabalanerp', sha=data=>createHash('sha256').update(data).digest('hex');
const digest=/^[a-f0-9]{64}$/;
function pinned(file,pin) {
  assert.match(pin,digest);
  return JSON.parse(qaPrivateFile(file,pin,16*1024**2));
}


import {physicalObservation} from './erp-edge-qa-capacity.mjs';
import {sameCustody,controlEnvironment,socketView,inspectControl} from './synthetic-maintenance-target.mjs';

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


async function inspect(){
  sameCustody();
  assertIdleRuntimeLock();
  const request=pinned(process.argv[2],process.argv[3]);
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
  const fresh={...initial,physical:request.physical};
  assert.notEqual(request.physical.sha256,review.physical.sha256);
  assert.ok(physicalObservation(fresh).proof.observedAt>=request.issuedAt);
  await rollbackCapacity(qa,fresh,reports,request.image,request.rawBytes);
  for(const id of [image,request.image]) assert.equal(docker(['ps','-aq','--no-trunc','--filter','ancestor='+id]).trim(),'');
  const live=JSON.parse(sql(`BEGIN READ ONLY;
    SELECT json_build_object('system',(pg_control_system()).system_identifier::text,'oid',oid::text,
      'owner',session_user,'count',(SELECT count(*) FROM public._prisma_migrations),
      'valid',(SELECT bool_and(finished_at IS NOT NULL AND rolled_back_at IS NULL) FROM public._prisma_migrations),
      'operations',(SELECT count(*) FROM public.deployment_operations),
      'retirement',(SELECT "checkpointJson"->'inquiryRetirementArchive' FROM public.deployment_operations
        WHERE "reportJson"->>'stage'='current' AND phase='SYNTHETIC_MIGRATIONS_VERIFIED'),
      'active',(SELECT count(*) FROM public.deployment_operations WHERE "activeKey" IS NOT NULL),
      'other',(SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND backend_type='client backend' AND pid<>pg_backend_pid()))
      FROM pg_database WHERE datname=current_database() AND datname='sabalanerp_qa_road_legacy'
        AND current_user=session_user AND current_user='sabalan_qa_control' AND datdba=current_user::regrole
        AND inet_server_addr() IS NULL AND NOT pg_is_in_recovery() AND NOT EXISTS(SELECT FROM pg_prepared_xacts);
    ROLLBACK;`));
  assert.equal(live.system,proof.system);
  assert.equal(live.oid,proof.oid);
  assert.ok(live.valid && live.other===0);

  assert.equal(sql(`BEGIN READ ONLY; SELECT count(*) FROM public.accounting_dispatch_waybills WHERE number=1; ROLLBACK;`),'0');
  assert.ok(live.operations===1 && live.active===1 && live.count===452);
  const rows=JSON.parse(sql(`BEGIN READ ONLY; SELECT json_agg(json_build_array(migration_name,checksum,logs)
    ORDER BY migration_name COLLATE "C") FROM public._prisma_migrations; ROLLBACK;`));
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
  const lease=JSON.parse(sql(`BEGIN READ ONLY;
    SELECT json_build_object('checkpoint',"checkpointJson",'target',"targetCommit",'release',"releaseId",
      'tokenSha256',encode(sha256(convert_to("leaseToken",'UTF8')),'hex'),
      'lease',CASE WHEN "leaseExpiresAt"<=clock_timestamp() AT TIME ZONE 'UTC' THEN 'expired' ELSE 'live' END)
    FROM public.deployment_operations WHERE id='${operation}' AND "activeKey"='production' AND phase='MUTATION_STARTED'
      AND "completedAt" IS NULL AND owner='synthetic-maintenance' AND "leaseExpiresAt"=timestamp '2026-12-24 13:47:25.349'
      AND NOT EXISTS(SELECT FROM pg_locks WHERE locktype='advisory')
      AND NOT EXISTS(SELECT FROM pg_stat_activity WHERE backend_type='client backend' AND pid<>pg_backend_pid())
      AND NOT EXISTS(SELECT FROM pg_database WHERE NOT datistemplate AND datname NOT IN ('postgres',current_database()))
      AND EXISTS(SELECT FROM pg_sequences s CROSS JOIN public.accounting_dispatch_waybill_number_seq v
        WHERE s.schemaname='public' AND s.sequencename='accounting_dispatch_waybill_number_seq'
        AND s.min_value=1 AND s.start_value=1000000001 AND v.last_value=1 AND NOT v.is_called);
    ROLLBACK;`));
  assert.equal(lease.lease,request.lease);
  assert.equal(lease.target,target);
  assert.match(lease.tokenSha256,digest);
  assert.equal(lease.release,operation.slice(7));
  const delivery=sha(JSON.stringify([proof.qaPlanSha256,prefixPin,pg.Id,pg.State.StartedAt,bridge.Id,proof.volumeIdentity]));
  const binding={format:'sabalan-synthetic-maintenance/v1',stage,operation,target,image,previous:qa.backendImage,
    system:live.system,oid:live.oid,database:erpQaDatabase,owner:live.owner,plan:proof.qaPlanSha256,
    postgres:pg.Id,blue:plan.applicationCommit,delivery,prefixPin,reviewPin,payload:input.payloadSha256};
  const {socket,socketDirectory}=socketView(pg);
  binding.socket=socket;

  assert.deepEqual(socket,['187','157591']);
  assert.deepEqual(socketDirectory,['187','528107']);
  const result={binding,dir,postgresPid:pg.State.Pid,socket,socketDirectory,logs,lease,payload:replacement.payloadSha256,
    ...controlEnvironment(qa,initial,raw)};
  assert.equal(result.mounts.filter(row=>row.target==='/app/deployment-remote'
    && row.type==='bind' && row.source==='/srv/sabalanerp-qa/remote').length,1);
  assert.equal(result.mounts.filter(row=>row.target==='/app/deployment-reports'
    && row.type==='bind' && row.source===dir && !row.ro).length,1);
  for(const [role,id] of Object.entries(lease.checkpoint.rollbackReleaseSet))
    assert.equal(role==='backend'?qa.backendImage:result.settings[role.toUpperCase()],id);
  sameCustody();
  assertIdleRuntimeLock();
  const fd=Number(process.env.SABALAN_OBSERVATION_FD);
  assert.ok(fd>2 && fd!==9 && fs.fstatSync(fd).isFile());
  fs.writeFileSync(fd,JSON.stringify(result));
}
inspect().catch(e=>{
  const line=e.stack?.match(/synthetic-(postlease-target|maintenance-capacity|maintenance-target)\.mjs:(\d+):/);
  process.stderr.write('ROLLBACK_OBSERVATION:'+(line?.[1]??'unknown')+':'+String(Number(line?.[2])||0)+'\n');
  process.exitCode=1;
});
