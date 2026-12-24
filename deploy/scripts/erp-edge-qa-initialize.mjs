/** One-shot Maintenance initializer for a reviewed, newly created synthetic cluster only. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {assertProtectedLock} from './erp-protected-routing-owner.mjs';
import {readPinnedContent} from './prebuilt-release-plan.mjs';
import {erpQaDatabase,nativeEnvironment,observeQaPrefixTarget,observeQaSeedPrefix,qaPrivateFile} from './erp-edge-qa-runtime.mjs';
import {witnessForecast} from './erp-edge-qa-capacity.mjs';

const repository = '/opt/sabalanerp';
const here = path.dirname(fileURLToPath(import.meta.url));
const sha = data=>createHash('sha256').update(data).digest('hex');
const digest = /^[a-f0-9]{64}$/;
const network = 'sabalanerp_app_network';
const prefixSha256 = '6af61eefc035a0e625ddffb53a005ea581082bcf47650582539d55fe974bdd60';
const files = ['erp-edge-qa-initialize.mjs','erp-edge-qa-prefix.cjs','erp-edge-qa-seed.mjs','erp-edge-qa-runtime.mjs',
  'erp-edge-qa-host.mjs','erp-edge-qa-capacity.mjs','erp-edge-qa-physical.ps1'];
let phase = 'review';

export function pinOperator() {
  const sources = files.map(name=>name+':'+sha(readPinnedContent(path.join(here,name))));
  return sha(sources.join('\n'));
}

export function write(file,value) {
  const bytes = Buffer.from(JSON.stringify(value)+'\n');
  const fd = fs.openSync(file,'wx',0o400);
  try {fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
  const dir = fs.openSync(path.dirname(file),'r');
  try {fs.fsyncSync(dir);} finally {fs.closeSync(dir);}
  const pin = sha(bytes);
  qaPrivateFile(file,pin,16*1024**2);
  return pin;
}

function checkCapacity(review) {
  const [local,remote] = ['local','remote'].map((side,i)=>{
    const {file,sha256} = review.capacity[side];
    assert.match(sha256,digest);
    const row = JSON.parse(qaPrivateFile(file,sha256,1024**2));
    assert.equal(row.project,i?'sabalanerp-qa-backup':'sabalanerp');
    assert.ok((i?['forecast','apply']:['plan','forecast','apply']).includes(row.mode) &&
      row.ok===true && row.sufficient===true);
    if (!i) assert.ok(['maintenance','forecast'].includes(row.stage));
    assert.ok(Number.isSafeInteger(row.requiredBytes) && row.requiredBytes>0 &&
      Number.isSafeInteger(row.availableBytes) && row.availableBytes>=row.requiredBytes);
    assert.ok(row.capacity.length>0 && row.capacity.every(x=>x.shortfallBytes===0 &&
      Number.isSafeInteger(x.requiredBytes) && Number.isSafeInteger(x.availableBytes) && x.availableBytes>=x.requiredBytes));
    const age = Date.now()-fs.statSync(file).mtimeMs;
    assert.ok(age>=0 && age<15*60*1000);
    return row;
  });
  assert.ok(Number.isSafeInteger(local.remoteRequiredBytes) && local.remoteRequiredBytes>0);
  const forecast = witnessForecast(review,local);
  const receipt = review.capacity.witness;
  assert.match(receipt.sha256,digest);
  const prepared = JSON.parse(qaPrivateFile(receipt.file,receipt.sha256,65536));
  assert.ok(prepared.sufficient && forecast.sufficient && !forecast.estimate);
  for (const key of ['witness','qaPlanSha256','manifestSha256','physicalSha256','device','enginePeak','dPeak','remoteRequiredBytes']) {
    assert.equal(prepared[key],forecast[key]);
  }
  assert.ok(remote.requiredBytes>=forecast.remoteRequiredBytes);
  execFileSync(process.execPath,[path.join(here,'storage-preflight.mjs'),'--verify-backup','qa',
    remote.mode,String(remote.requiredBytes)],{input:JSON.stringify(remote),env:nativeEnvironment,stdio:'pipe'});
  for (const [location,row] of [['/var/lib/docker',local],['/srv/sabalanerp-qa/remote',remote]]) {
    const stat = fs.statfsSync(location,{bigint:true});
    assert.ok(stat.bavail*stat.bsize>=BigInt(row.requiredBytes));
  }
}

export function inspect(review) {
  assertProtectedLock(repository);
  assert.equal(pinOperator(),review.operatorSha256);
  const qa = observeQaPrefixTarget(repository,review.envFile);
  const {postgres,plan} = qa;
  assert.equal(qa.target.qaPlanSha256,review.qaPlanSha256);
  assert.equal(plan.engineId,review.engineId);
  assert.equal(postgres.Id,review.postgresId);
  assert.equal(postgres.Image,review.postgresImage);
  assert.equal(qa.backendImage,review.backendImage);
  assert.equal(postgres.RestartCount,0);
  assert.equal(postgres.State.StartedAt,review.startedAt);
  assert.deepEqual(Object.keys(postgres.NetworkSettings.Networks),[network]);
  const [bridge] = JSON.parse(qa.docker(['network','inspect',network]));
  assert.ok(bridge.Internal && bridge.Driver==='bridge' && bridge.Id===review.networkId);
  assert.equal(bridge.Labels['com.docker.compose.project'],'sabalanerp');
  assert.deepEqual(Object.keys(bridge.Containers),[postgres.Id]);
  assert.equal(postgres.NetworkSettings.Networks[network].NetworkID,bridge.Id);
  const data = postgres.Mounts.filter(x=>x.Destination==='/var/lib/postgresql/data');
  assert.equal(data.length,1);
  assert.equal(postgres.Mounts.length,1);
  assert.ok(data[0].RW && data[0].Type==='volume' && data[0].Name==='sabalanerp_postgres_data');
  const [volume] = JSON.parse(qa.docker(['volume','inspect',data[0].Name]));
  assert.equal(volume.Driver,'local');
  assert.ok(!Object.keys(volume.Options??{}).length);
  assert.equal(volume.Mountpoint,'/var/lib/docker/volumes/sabalanerp_postgres_data/_data');
  assert.equal(data[0].Source,volume.Mountpoint);
  assert.equal(fs.realpathSync(volume.Mountpoint),volume.Mountpoint);
  const stat = fs.statSync(volume.Mountpoint,{bigint:true});
  assert.equal(String(stat.dev)+':'+String(stat.ino),review.volumeIdentity);
  const identity = JSON.parse(qa.sql("BEGIN READ ONLY; SELECT json_build_object('system',(pg_control_system()).system_identifier::text,"+
    "'oid',oid::text) FROM pg_database WHERE datname=current_database() AND datname='sabalanerp_qa_road_legacy' "+
    "AND session_user=current_user AND current_user='sabalan_qa_control' AND datdba=current_user::regrole AND NOT pg_is_in_recovery(); ROLLBACK;"));
  assert.deepEqual(identity,{system:review.system,oid:review.oid});
  return qa;
}

function initialize(file,pin) {
  assert.equal(process.argv.length,4);
  assert.match(pin,digest);
  assertProtectedLock(repository);
  const review = JSON.parse(qaPrivateFile(file,pin,65536));
  assert.equal(review.format,'sabalan-qa-prefix-review/v1');
  assert.equal(review.database,erpQaDatabase);
  for (const key of ['system','oid']) assert.match(review[key],/^[1-9][0-9]+$/);
  for (const key of ['qaPlanSha256','fixtureSha256','operatorSha256','postgresId','networkId']) assert.match(review[key],digest);
  phase = 'identity';
  const qa = inspect(review);
  const volume = qa.postgres.Mounts[0].Source;
  assert.equal(fs.statSync(volume,{bigint:true}).dev,fs.statSync('/var/lib/docker',{bigint:true}).dev);
  const raw = qaPrivateFile(review.envFile,qa.plan.environmentSha256,1024**2).toString();
  const setting = name=>{
    const rows = raw.split(/\r?\n/).filter(row=>row.startsWith(name+'='));
    assert.equal(rows.length,1);
    return rows[0].slice(name.length+1);
  };
  assert.equal(setting('POSTGRES_DB'),erpQaDatabase);
  assert.equal(setting('POSTGRES_USER'),'sabalan_qa_control');
  assert.equal(setting('BACKEND_DATABASE_USER'),'sabalan_application_runtime');
  assert.doesNotMatch(raw,/^(?:DEPLOYMENT_DATABASE_(?:USER|PASSWORD)|SABALAN_DATABASE_TRANSPORT)=/m);
  const password = setting('POSTGRES_PASSWORD'),runtimePassword = setting('BACKEND_DATABASE_PASSWORD');
  for (const value of [password,runtimePassword]) {
    assert.match(value,/^[a-zA-Z0-9_-]{43}$/);
    assert.equal(Buffer.from(value,'base64url').toString('base64url'),value);
  }
  assert.ok(qa.postgres.Config.Env.includes('POSTGRES_PASSWORD='+password));
  const fixture = JSON.parse(qaPrivateFile(review.fixtureFile,review.fixtureSha256,128*1024));
  assert.match(review.passwordSha256,digest);
  const probe = qaPrivateFile(review.passwordFile,review.passwordSha256,4096).toString().trim();
  assert.match(probe,/^[a-zA-Z0-9_-]{32,72}$/);
  assert.equal(new Set([probe,password,runtimePassword]).size,3);
  assert.equal(fixture.title,'Synthetic Green ERP contract');
  const reports = setting('DEPLOYMENT_REPORT_DIR_HOST');
  assert.equal(fs.realpathSync(reports),reports);
  const directory = fs.lstatSync(reports);
  assert.ok(directory.isDirectory() && directory.uid===0 && (directory.mode&0o077)===0);
  for (const item of [path.join(repository,'.deploy-state/erp-blue-green'),
    ...['active-deployment-session.json','prefix-439.json','prefix-acl.json','prefix-started.json'].map(n=>path.join(reports,n))]) {
    assert.equal(fs.lstatSync(item,{throwIfNoEntry:false}),undefined);
  }
  phase = 'capacity';
  checkCapacity(review);
  const host = qa.postgres.NetworkSettings.Networks[network].IPAddress;
  const worker = readPinnedContent(path.join(here,'erp-edge-qa-prefix.cjs')).toString();
  assert.equal(pinOperator(),review.operatorSha256);
  const binding = {reviewSha256:pin,qaPlanSha256:review.qaPlanSha256,operatorSha256:review.operatorSha256,
    witness:review.witness,forecastSha256:review.capacity.witness.sha256,
    applicationCommit:qa.plan.applicationCommit,engineId:qa.plan.engineId,postgresId:qa.postgres.Id,
    volumeIdentity:review.volumeIdentity,system:review.system,oid:review.oid,database:erpQaDatabase,
    backendImage:qa.backendImage,postgresImage:qa.postgres.Image,fixtureSha256:review.fixtureSha256};
  phase = 'claim';
  const startedSha256 = write(path.join(reports,'prefix-started.json'),{...binding,startedAt:new Date().toISOString()});
  const options = {cwd:repository,env:nativeEnvironment,stdio:['pipe','pipe','pipe','ignore','ignore','ignore','ignore','ignore','ignore',9],
    maxBuffer:16*1024**2};
  phase = 'migrations-and-roles';
  const acl = JSON.parse(execFileSync('docker',['--host','unix:///var/run/docker.sock','run','--rm','-i',
    '--network',review.networkId,'--pull','never','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges',
    '--tmpfs','/tmp:rw,nodev,nosuid,size=256m,mode=1777','--entrypoint','node',qa.backendImage,'-e',worker],
    {...options,input:JSON.stringify({format:'sabalan-qa-prefix-input/v1',system:review.system,oid:review.oid,
      host,password,runtimePassword})}));
  phase = 'acl-readback';
  assert.equal(acl.format,'sabalan-qa-prefix-acl/v1');
  assert.equal(acl.prefix,prefixSha256);
  assert.equal(acl.system,review.system);
  assert.equal(acl.oid,review.oid);
  assert.equal(acl.sourceDatabase,erpQaDatabase);
  assert.equal(acl.snapshot.sourceDatabase,erpQaDatabase);
  assert.ok(acl.expected.includes('crm_customer_cards:DELETE') && acl.expected.includes('crm_customer_cards:SELECT') &&
    !acl.expected.includes('crm_customer_cards:INSERT') && acl.expected.includes('attendance_terminals:SELECT') &&
    acl.expected.includes('attendance_terminals:UPDATE'));
  inspect(review);
  const aclSha256 = write(path.join(reports,'prefix-acl.json'),acl);
  phase = 'seed';
  qaPrivateFile(review.passwordFile,review.passwordSha256,4096);
  const seeded = execFileSync(process.execPath,[path.join(here,'erp-edge-qa-seed.mjs'),'--before-protected-migrations',
    repository,review.envFile,review.fixtureFile,review.fixtureSha256,review.passwordFile,review.system],
    {...options,env:{...nativeEnvironment,SABALAN_QA_PREFIX_REVIEW:file,SABALAN_QA_PREFIX_REVIEW_SHA256:pin,
      SABALAN_QA_PREFIX_ACL_SHA256:aclSha256,SABALAN_QA_PREFIX_STARTED_SHA256:startedSha256,
      DEPLOYMENT_QA_REHEARSAL_PLAN_FILE:process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_FILE,
      DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256:review.qaPlanSha256}});
  assert.equal(seeded.toString().trim(),'ERP_EDGE_SYNTHETIC_INPUTS_READY');
  phase = 'final-readback';
  inspect(review);
  const after = observeQaSeedPrefix(repository,review.envFile,true);
  assert.equal(after.identity.systemIdentifier,review.system);
  const readback = JSON.parse(after.sql(`BEGIN READ ONLY;
    SELECT json_build_object('operations',(SELECT count(*) FROM public.deployment_operations),
      'total',count(*),'complete',count(*) FILTER(WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL),
      'ledger',encode(sha256(convert_to(string_agg(migration_name||':'||checksum,chr(10)
        ORDER BY migration_name COLLATE "C"),'UTF8')),'hex'),
      'grants',(SELECT json_agg(c.relname||':'||a.privilege_type) FROM pg_class c
        CROSS JOIN LATERAL aclexplode(c.relacl) a WHERE a.grantee='sabalan_application_runtime'::regrole
          AND c.relnamespace='public'::regnamespace AND c.relowner=a.grantor AND NOT a.is_grantable))
    FROM public._prisma_migrations; ROLLBACK;`));
  readback.grants.sort();
  assert.deepEqual(readback,{operations:0,total:439,complete:439,ledger:prefixSha256,grants:acl.expected});
  qaPrivateFile(file,pin,65536);
  qaPrivateFile(path.join(reports,'prefix-started.json'),startedSha256,65536);
  qaPrivateFile(path.join(reports,'prefix-acl.json'),aclSha256,16*1024**2);
  assertProtectedLock(repository);
  const proof = {...binding,format:'sabalan-qa-seeded-prefix/v1',startedSha256,aclSha256,
    prefixSha256,completed:439,operations:0,releaseAdmission:false};
  const sha256 = write(path.join(reports,'prefix-439.json'),proof);
  console.log(JSON.stringify({format:proof.format,sha256,releaseAdmission:false}));
}

if (path.resolve(process.argv[1]??'')===fileURLToPath(import.meta.url)) {
  try {initialize(...process.argv.slice(2));}
  catch {console.error('ERP_EDGE_QA_PREFIX_UNPROVEN:'+phase);process.exitCode=1;}
}
