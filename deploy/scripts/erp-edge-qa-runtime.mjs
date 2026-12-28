import assert from 'node:assert/strict';
import {createPublicKey,publicEncrypt,randomBytes} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {readPinnedContent} from './prebuilt-release-plan.mjs';
import {protectedQaSelectorEnvironment,verifyProtectedErpTarget} from './protected-erp-target.mjs';

export const erpQaDatabase = 'sabalanerp_qa_road_legacy';
export const erpQaActor = 'erp_road_native_fixture_admin';
export const erpQaCustomer = 'erp_road_fixture_customer';
export const erpQaPhone = '09000000002';
export const nativeEnvironment = {PATH:'/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL:'C'};
const id = /^[a-f0-9]{64}$/;

export function qaNative(repository,program,args,input) {
  try {
    return execFileSync(program,args,{cwd:repository,input,encoding:'utf8',timeout:45000,maxBuffer:16 * 1024 ** 2,
      env:nativeEnvironment,stdio:[input === undefined?'ignore':'pipe','pipe','pipe']});
  } catch {
    throw new Error('ERP_EDGE_QA_NATIVE_COMMAND_FAILED:'+program);
  }
}

export function qaPrivateFile(file,pin,maximum) {
  assert.ok(path.isAbsolute(file) && file.startsWith('/srv/sabalanerp-qa/'),'ERP_EDGE_QA_CUSTODY_REQUIRED');
  return readPinnedContent(file,pin,{privatePlan:true,maximum});
}

function observeDatabase(repository,envFile,{syntheticFixture=false,empty=false} = {}) {
  assert.ok(process.platform === 'linux' && process.getuid() === 0 && fs.statSync('/var/run/docker.sock').isSocket(),
    'ERP_EDGE_NATIVE_QUALIFICATION_HOST_REQUIRED');
  const environment = protectedQaSelectorEnvironment(process.env);
  const target = verifyProtectedErpTarget(repository,envFile,environment);
  assert.ok(target.qaPlanSha256,'ERP_EDGE_QA_AUTHORITY_REQUIRED');
  const rawPlan = qaPrivateFile(environment.DEPLOYMENT_QA_REHEARSAL_PLAN_FILE,target.qaPlanSha256,65536).toString();
  const plan = JSON.parse(rawPlan);
  const docker = (args,input) => qaNative(repository,'docker',['--host','unix:///var/run/docker.sock',...args],input);
  function service(role) {
    const container = docker(['ps','-q','--no-trunc','--filter','label=com.docker.compose.project=sabalanerp',
      '--filter','label=com.docker.compose.service='+role]).trim();
    assert.match(container,id,'ERP_EDGE_QA_SERVICE_REQUIRED:'+role);
    const [row] = JSON.parse(docker(['inspect',container]));
    assert.equal(row.Config.Labels['com.docker.compose.project'],'sabalanerp');
    assert.equal(row.Config.Labels['com.docker.compose.service'],role);
    assert.equal(row.Config.Labels['com.docker.compose.oneoff'],'False');
    assert.ok(row.State.Running && fs.readFileSync('/proc/'+row.State.Pid+'/cgroup','utf8').includes(row.Id),
      'ERP_EDGE_QA_NATIVE_SERVICE_REQUIRED:'+role);
    return row;
  }
  const postgres = service('postgres');
  assert.equal(postgres.State.Health?.Status,'healthy','ERP_EDGE_QA_SERVICE_UNHEALTHY');
  assert.ok(!postgres.HostConfig.PublishAllPorts && !Object.keys(postgres.HostConfig.PortBindings ?? {}).length,
    'ERP_EDGE_QA_PRIVATE_BACKING_REQUIRED');
  assert.ok(postgres.Config.Env.includes('POSTGRES_DB='+erpQaDatabase),'ERP_EDGE_QA_SYNTHETIC_DATABASE_REQUIRED');
  const sql = (statement,...variables) => docker(['exec','-i','-e','PGOPTIONS=-c statement_timeout=5000',postgres.Id,
    'sh','-ec','exec psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"','erp-edge-qa',...variables],statement).trim();
  if (empty) return {target,rawPlan,plan,docker,service,postgres,sql};
  const identity = JSON.parse(sql(`BEGIN READ ONLY;
    SELECT json_build_object('database',current_database(),'systemIdentifier',(SELECT system_identifier::text FROM pg_control_system()),
      'syntheticActor', (SELECT id FROM users WHERE id='${erpQaActor}' AND username='road-native' AND email='road-native@qa.invalid' AND role='ADMIN'),
      'syntheticCustomer', (SELECT id FROM crm_customers WHERE id='${erpQaCustomer}' AND "firstName"='Road' AND "lastName"='QA Customer'));
    ROLLBACK;`));
  assert.equal(identity.database,erpQaDatabase);
  assert.match(identity.systemIdentifier,/^[1-9][0-9]+$/);
  if (syntheticFixture) {
    assert.equal(identity.syntheticActor,erpQaActor,'ERP_EDGE_QA_SYNTHETIC_ACTOR_REQUIRED');
    assert.equal(identity.syntheticCustomer,erpQaCustomer,'ERP_EDGE_QA_SYNTHETIC_CUSTOMER_REQUIRED');
  }
  return {target,rawPlan,plan,docker,service,postgres,identity,sql};
}

// Preparation only. Never return an authority for adoption, routing or qualification.
export function verifyQaCheckpointKeys(local,remote) {
  try {
    assert.ok(local.trim().length>=32 && !/REPLACE|CHANGE_ME|UNCONFIGURED/.test(local));
    assert.ok(/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\n-----END PUBLIC KEY-----$/.test(remote.trim()));
    const key=createPublicKey(remote);
    assert.ok(key.asymmetricKeyType==='rsa' && key.asymmetricKeyDetails.modulusLength>=2048);
    publicEncrypt({key,oaepHash:'sha256'},randomBytes(32));
  } catch {
    throw new Error('ERP_EDGE_QA_CHECKPOINT_KEYS_INVALID');
  }
}

export function assertQaCheckpointFiles(raw) {
  const matches=[...raw.matchAll(/^DEPLOYMENT_SECRET_DIR=([^\r\n]+)\r?$/gm)];
  assert.ok(matches.length===1 && /^\/srv\/sabalanerp-qa\/[a-z0-9-]+$/.test(matches[0][1]),
    'ERP_EDGE_QA_SECRET_DIRECTORY_REQUIRED');
  const dir=matches[0][1];
  const root=fs.lstatSync(dir);
  assert.ok(fs.realpathSync(dir)===dir && root.isDirectory() && root.uid===0 && !(root.mode&0o077));
  function read(name,forbidden) {
    const fd=fs.openSync(path.join(dir,name),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    try {
      const file=fs.fstatSync(fd);
      assert.ok(file.isFile() && file.uid===0 && file.nlink===1 && !(file.mode&forbidden)
        && file.size>0 && file.size<=16384,'ERP_EDGE_QA_CHECKPOINT_FILE_UNSAFE');
      return fs.readFileSync(fd,'utf8');
    } finally { fs.closeSync(fd); }
  }
  verifyQaCheckpointKeys(read('local-rollback-key',0o077),read('remote-recovery-public.pem',0o022));
}

function prefixTarget(qa,envFile) {
  assert.equal(qa.plan.applicationCommit,'c7cc8358d2a742f1d1623508d14060eabdbc0585');
  assert.equal(qa.plan.applicationTree,'b13108d63dc4ddae578943bd429cda4fdd1468b3');
  assert.equal(qa.postgres.Image,'sha256:5fe8ca7fc662071188c30271cb870d1ce9a6ec4578c934b064697ae77a9241e1');
  assert.equal(qa.docker(['ps','--no-trunc','-q']).trim(),qa.postgres.Id,'ERP_EDGE_QA_POSTGRES_ONLY_REQUIRED');
  const raw = qaPrivateFile(envFile,qa.plan.environmentSha256,1024**2).toString();
  assertQaCheckpointFiles(raw);
  const image = name => {
    const matches = [...raw.matchAll(new RegExp('^DEPLOYMENT_'+name+'_IMAGE=(sha256:[a-f0-9]{64})\\r?$','gm'))];
    assert.equal(matches.length,1);
    return matches[0][1];
  };
  assert.equal(qa.postgres.Image,image('POSTGRES'));
  const backendImage = image('BACKEND');
  assert.equal(backendImage,'sha256:9ed2e17d514d544c2ee895d38f4020bf719766900b2340342032ffd1e1a9dfe9');
  assert.equal(image('FRONTEND'),'sha256:99d21dabb0426602c812cd61a3f860a351b52e63e1d9d69eb42b2d221b960b25');
  const [row] = JSON.parse(qa.docker(['image','inspect',backendImage]));
  assert.equal(row.Id,backendImage);
  assert.equal(row.Config.Labels['io.sabalan.performance.source-commit'],qa.plan.applicationCommit);
  assert.equal(Object.keys(row.Config.Volumes ?? {}).length,0);
  return {postgres:qa.postgres,identity:qa.identity,sql:qa.sql,docker:qa.docker,backendImage,plan:qa.plan,target:qa.target};
}

export function observeQaSeedPrefix(repository,envFile,syntheticFixture=false) {
  return prefixTarget(observeDatabase(repository,envFile,{syntheticFixture}),envFile);
}

export function observeQaPrefixTarget(repository,envFile) {
  return prefixTarget(observeDatabase(repository,envFile,{empty:true}),envFile);
}

export function observeQaErpRuntime(repository,envFile,{syntheticFixture=false}={}) {
  const qa = observeDatabase(repository,envFile,{syntheticFixture});
  const {service} = qa;
  const [nginx,backend] = ['nginx','backend'].map(service);
  assert.deepEqual(nginx.HostConfig.PortBindings,{
    '80/tcp':[{HostIp:'127.0.0.1',HostPort:'80'}], '443/tcp':[{HostIp:'127.0.0.1',HostPort:'443'}],
  },'ERP_EDGE_QA_LOOPBACK_INGRESS_REQUIRED');
  assert.equal(backend.State.Health?.Status,'healthy','ERP_EDGE_QA_SERVICE_UNHEALTHY');
  assert.ok(!backend.HostConfig.PublishAllPorts && !Object.keys(backend.HostConfig.PortBindings ?? {}).length,
    'ERP_EDGE_QA_PRIVATE_BACKING_REQUIRED');
  for (const setting of ['SMS_IR_ENVIRONMENT=production','SMS_IR_API_URL=http://127.0.0.1:9']) {
    assert.ok(backend.Config.Env.includes(setting),'ERP_EDGE_QA_SYNTHETIC_PROVIDER_REQUIRED');
  }
  assert.ok(backend.Config.Env.some(line=>/^SMS_IR_API_KEY=qa-disabled-[a-zA-Z0-9]{32,}$/.test(line)),
    'ERP_EDGE_QA_SYNTHETIC_PROVIDER_REQUIRED');
  let url;
  try {
    url = new URL(backend.Config.Env.find(line=>line.startsWith('DATABASE_URL='))?.slice(13));
    assert.equal(url.hostname,'postgres');
    assert.equal(url.pathname,'/'+erpQaDatabase);
  } catch {throw new Error('ERP_EDGE_QA_SYNTHETIC_DATABASE_REQUIRED');}
  return {...qa,backend,nginx};
}

export function qaRuntimeIdentity(row,sourceLabel='io.sabalan.performance.source-commit') {
  return {id:row.Id,image:row.Image,pid:row.State.Pid,startedAt:row.State.StartedAt,
    sourceCommit:row.Config.Labels[sourceLabel] ?? null};
}
