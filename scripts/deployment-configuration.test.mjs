import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existingRelease, releaseExports } from './deployment-existing-release.mjs';
import { prepareConfiguration, configurationExports, persistConfiguration, cleanupConfiguration, validateWorkstations, markTrafficMayOpen, configurationRecoveryState } from './deployment-biometric-configuration.mjs';
import { releaseEnvironmentKeys } from './performance-deployment-environment.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const key = Buffer.alloc(32, 7).toString('base64');
const workstation = { commandSecretBase64: key, activeTransportKeyId: 'transport-v1', transportKeysBase64: { 'transport-v1': key } };
function containers(coordination) {
  const records = ['backend', 'frontend', 'inquiry', 'nginx', 'postgres', 'clamav'].map((service, index) => ({
    Id: String(index + 1).repeat(12), Image: `sha256:${String(index + 1).repeat(64)}`,
    Config: { Labels: { 'com.docker.compose.service': service }, Env: [] },
    State: { Running: true, Health: { Status: 'healthy' } },
    Mounts: [],
  }));
  const identity = Object.fromEntries(releaseEnvironmentKeys.map(name => [name, name.endsWith('_COMMIT') ? 'a'.repeat(40) : name.endsWith('_IMAGE') ? records.find(c => name.includes(c.Config.Labels['com.docker.compose.service'].toUpperCase()))?.Image : 'b'.repeat(64)]));
  records[0].Config.Env = [...Object.entries(identity).map(([name, value]) => `${name}=${value}`), 'BIOMETRIC_WORKSTATIONS_JSON={}', 'RECOVERY_COORDINATION_DIR=/app/recovery-coordination', 'JWT_SECRET=secret-do-not-output'];
  records[0].Mounts = [{ Destination: '/app/recovery-coordination', Source: coordination, RW: true }];
  return records;
}
function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sabalan-config-release-')));
  const coordination = path.join(root, 'coordination'); fs.mkdirSync(coordination);
  const environment = path.join(root, '.env.prod');
  const original = 'JWT_SECRET=secret-do-not-output\nBIOMETRIC_CONNECTOR_MODE=unconfigured\nBIOMETRIC_WORKSTATIONS_JSON={}\n';
  fs.writeFileSync(environment, original);
  const provisioning = path.join(root, 'provisioning.json'); fs.writeFileSync(provisioning, JSON.stringify({ 'LAPTOP-01': workstation }));
  return { root, coordination, environment, provisioning, original, containers: containers(coordination) };
}
function dispose(f) {
  const pidFile = path.join(f.root, 'fixture-advisory.pid');
  if (fs.existsSync(pidFile)) {
    try { process.kill(Number(fs.readFileSync(pidFile, 'utf8'))); } catch (error) { if (error.code !== 'ESRCH') throw error; }
  }
  fs.rmSync(f.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

test('existing release preserves running code identity and binds all three application images', () => {
  const records = containers('/unused');
  const release = existingRelease(records);
  assert.equal(release.identity.PERFORMANCE_RELEASE_COMMIT, 'a'.repeat(40));
  const exports = releaseExports(release);
  assert.match(exports, /DEPLOYMENT_TARGET_COMMIT='a{40}'/);
  assert.ok(!exports.includes('JWT_SECRET'));
  records[1].Image = `sha256:${'f'.repeat(64)}`;
  assert.throws(() => existingRelease(records), /disagrees/);
});

test('existing release refuses incomplete identity, mutable images and unhealthy supporting services', () => {
  for (const modify of [records => { records[0].Config.Env = []; }, records => { records[1].Image = 'latest'; }, records => { records[5].State.Health.Status = 'unhealthy'; }]) {
    const records = containers('/unused'); modify(records); assert.throws(() => existingRelease(records));
  }
});

test('configuration is checkpoint-owned, changes only workstation registration, and restores exact previous bytes', () => {
  const f = fixture();
  try {
    prepareConfiguration(f.root, f.environment, f.provisioning, 'deploy-test', f.containers[0]);
    assert.equal(fs.readFileSync(f.environment, 'utf8'), f.original, 'preparing configuration must not change production');
    const pointer = JSON.parse(fs.readFileSync(path.join(f.root, '.deploy-state/biometric-configuration.json')));
    assert.ok(pointer.snapshotPath.startsWith(f.coordination + path.sep), 'secrets must be in protected checkpoint coordination storage');
    assert.ok(!JSON.stringify(pointer).includes(key));
    const exports = configurationExports(f.root);
    assert.ok(exports.includes('LAPTOP-01'));
    assert.ok(!exports.includes('JWT_SECRET'));
    assert.throws(() => prepareConfiguration(f.root, f.environment, f.provisioning, 'second-deploy', f.containers[0]), /recovery/);
    persistConfiguration(f.root);
    const candidate = fs.readFileSync(f.environment, 'utf8');
    assert.ok(candidate.includes('BIOMETRIC_CONNECTOR_MODE=unconfigured'));
    assert.equal(candidate.replace(/^BIOMETRIC_WORKSTATIONS_JSON=.*$/m, 'BIOMETRIC_WORKSTATIONS_JSON={}'), f.original);
    persistConfiguration(f.root, true);
    assert.equal(fs.readFileSync(f.environment, 'utf8'), f.original);
    assert.match(configurationExports(f.root, true), /='\{\}'$/);
    cleanupConfiguration(f.root);
    assert.ok(!fs.existsSync(pointer.snapshotPath));
  } finally { dispose(f); }
});

test('recovery fails closed on concurrent environment edits or modified protected snapshot', () => {
  const f = fixture();
  try {
    prepareConfiguration(f.root, f.environment, f.provisioning, 'deploy-test', f.containers[0]);
    fs.appendFileSync(f.environment, 'UNRELATED_CHANGE=true\n');
    assert.throws(() => persistConfiguration(f.root), /concurrently/);
    assert.throws(() => persistConfiguration(f.root, true), /concurrently/);
    const pointer = JSON.parse(fs.readFileSync(path.join(f.root, '.deploy-state/biometric-configuration.json')));
    fs.appendFileSync(pointer.snapshotPath, 'modified');
    assert.throws(() => configurationExports(f.root), /integrity/);
  } finally { dispose(f); }
});

test('interruption recovery binds its session and forbids rollback once traffic may open', () => {
  const f = fixture();
  try {
    prepareConfiguration(f.root, f.environment, f.provisioning, 'deploy-test', f.containers[0]);
    assert.equal(configurationRecoveryState(f.root, 'deploy-test'), false);
    assert.throws(() => configurationRecoveryState(f.root, 'another-session'), /different deployment/);
    markTrafficMayOpen(f.root);
    assert.equal(configurationRecoveryState(f.root, 'deploy-test'), true);
  } finally { dispose(f); }
});

test('provisioning rejects unsupported fields, injection and overwriting an existing workstation', () => {
  assert.throws(() => validateWorkstations({ "bad'identifier": workstation }));
  assert.throws(() => validateWorkstations({ LAPTOP: { ...workstation, allowedOrigin: 'https://evil.example' } }));
  assert.throws(() => validateWorkstations({ LAPTOP: { ...workstation, commandSecretBase64: 'invalid' } }));
  const f = fixture();
  try {
    f.containers[0].Config.Env = f.containers[0].Config.Env.map(v => v.startsWith('BIOMETRIC_WORKSTATIONS_JSON=') ? 'BIOMETRIC_WORKSTATIONS_JSON=' + JSON.stringify({ 'LAPTOP-01': workstation }) : v);
    assert.throws(() => prepareConfiguration(f.root, f.environment, f.provisioning, 'deploy-test', f.containers[0]), /already registered/);
  } finally { dispose(f); }
});

for (const scenario of ['database-role', 'active-allocation', 'active-cheques', 'storage', 'preflight', 'native-closure', 'checkpoint', 'after-mutation', 'rollback-role-drift', 'success', 'scanner-free']) test(`configuration release retains gates at ${scenario} without source fetch/build`, () => {
  const scannerFree = scenario === 'scanner-free';
  const failure = scannerFree ? 'success' : scenario;
  const f = fixture();
  if (scannerFree) {
    f.containers.pop();
    f.containers[0].Config.Labels['io.sabalan.release.upload-policy'] = 'no-malware-scan';
  }
  let originalFailure;
  try {
    fs.mkdirSync(path.join(f.root, '.git'));
    const secrets = path.join(f.root, 'secrets'); fs.mkdirSync(secrets);
    fs.writeFileSync(path.join(secrets, 'local-rollback-key'), 'x'.repeat(32));
    fs.writeFileSync(path.join(secrets, 'remote-recovery-public.pem'), '-----BEGIN PUBLIC KEY-----');
    const remote = path.join(f.root, 'remote'); fs.mkdirSync(remote);
    const reports = path.join(f.root, 'reports'); fs.mkdirSync(reports);
    fs.mkdirSync(path.join(f.root, 'deploy/nginx'), { recursive: true });
    fs.writeFileSync(path.join(f.root, 'deploy/nginx/maintenance.html'), 'fixture');
    fs.mkdirSync(path.join(f.root, 'scripts'));
    fs.copyFileSync(path.join(repository, 'scripts/performance-deployment-environment.mjs'), path.join(f.root, 'scripts/performance-deployment-environment.mjs'));
    fs.writeFileSync(f.environment, f.original + `DEPLOYMENT_SECRET_DIR=${secrets.replaceAll('\\', '/')}\nDEPLOYMENT_REMOTE_MOUNT_HOST=${remote.replaceAll('\\', '/')}\nDEPLOYMENT_REPORT_DIR_HOST=reports\nDEPLOYMENT_OWNER=test\n`);
    const before = fs.readFileSync(f.environment, 'utf8');
    const records = f.containers.map((row, index) => ({ ...row, Id: String(index + 1).repeat(64) }));
    const databaseUrl = 'postgresql://postgres:fixture@postgres:5432/sabalanerp?schema=public&connection_limit=10&pool_timeout=10';
    records.forEach(row => { row.Config.Labels['com.docker.compose.project'] = 'sabalanerp'; });
    records[0].Config.Env.push('DATABASE_URL=' + databaseUrl);
    records[4].Config.Env.push('POSTGRES_USER=postgres', 'POSTGRES_PASSWORD=fixture', 'POSTGRES_DB=sabalanerp');
    records[0].Mounts.push({
      Type: 'volume', Destination: '/app/storage/dispatch-documents',
      Name: 'sabalanerp_backend_storage_dispatch_documents', RW: true,
    });
    const recordsFile = path.join(f.root, 'containers.json'); fs.writeFileSync(recordsFile, JSON.stringify(records));
    const bin = path.join(f.root, 'bin'); fs.mkdirSync(bin);
    const log = path.join(f.root, 'commands.log');
    // This command harness substitutes only the fixed external backup-host
    // port. Production still executes the real SSH/FD9 owner; these fixtures
    // exercise shell ordering and receipt handoff, not backup-host authority.
    const fakeBackupHost=path.join(f.root,'fixture-backup-host.cjs');
    fs.writeFileSync(fakeBackupHost, `const fs=require('fs'),assert=require('assert/strict'),crypto=require('crypto');const a=process.argv.slice(2);fs.appendFileSync(process.env.TEST_LOG,JSON.stringify(['host-backup-retention',...a])+'\\n');if(a[0]==='--inspect'){assert.equal(a.length,2);console.log(JSON.stringify({inspected:true,sshStarted:false}));}else{assert.equal(a.length,5);const [environment,id,stage,receipt,holds]=a;assert.ok(['BEFORE_CHECKPOINT','AFTER_CHECKPOINT'].includes(stage));if(process.platform!=='win32')assert.equal(fs.statSync(holds).mode&511,256);assert.deepEqual(JSON.parse(fs.readFileSync(holds)),[]);const raw=Buffer.from(JSON.stringify({format:'fixture-only-host-retention',deploymentId:id,stage})+'\\n');fs.writeFileSync(receipt,raw,{flag:'wx',mode:256});console.log(JSON.stringify({file:receipt,sha256:crypto.createHash('sha256').update(raw).digest('hex')}));}`);
    const nodeBinary=process.execPath.replaceAll('\\','/');
    const binderLine=fs.readFileSync(path.join(repository,'deploy/scripts/deploy.sh'),'utf8').split('\n').find(line=>line.includes('DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256="$(node -e '));
    const binderSource=binderLine?.match(/node -e '([^']+)'/)?.[1];assert.ok(binderSource,'fixed receipt binder source is required');
    const fakeNodeEval=path.join(f.root,'fixture-node-eval.cjs');
    fs.writeFileSync(fakeNodeEval,`const fs=require('fs'),assert=require('assert/strict'),crypto=require('crypto'),path=require('path'),cp=require('child_process');const a=process.argv.slice(2);if(a[0]==='-e'&&a[1]===${JSON.stringify(binderSource)}){const file=a[2];assert.equal(path.resolve(path.dirname(file)),path.resolve(process.env.TEST_REPORTS));assert.match(path.basename(file),/^remote-retention-deploy-.+-(BEFORE_CHECKPOINT|AFTER_CHECKPOINT)\\.json$/);const raw=fs.readFileSync(file),r=JSON.parse(raw);assert.equal(r.format,'fixture-only-host-retention');assert.ok(path.basename(file).includes(r.deploymentId+'-'+r.stage));process.stdout.write(crypto.createHash('sha256').update(raw).digest('hex'));}else{const result=cp.spawnSync(process.execPath,a,{stdio:'inherit'});if(result.error)throw result.error;process.exitCode=result.status??1;}`);
    fs.writeFileSync(path.join(bin,'node'), `#!/bin/sh\ncase "$1" in */backup-retention-host.mjs) shift; exec '${nodeBinary}' '${fakeBackupHost.replaceAll('\\','/')}' "$@";; -e) exec '${nodeBinary}' '${fakeNodeEval.replaceAll('\\','/')}' "$@";; *) exec '${nodeBinary}' "$@";; esac\n`,{mode:0o755});
    // Model only the legacy-signal port for this shell-ordering fixture. The real
    // original-host bridge has independent tests for lock, process and lease proof.
    // Never return a fixture success for an unexpected command, identity or order.
    const fakeLegacySignal = path.join(f.root, 'fixture-legacy-signal.cjs');
    fs.writeFileSync(fakeLegacySignal, `const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const a=process.argv.slice(2),[script,mode,compose,environment,image,plan,session]=a;
assert.ok(script.endsWith('/deploy/scripts/legacy-backend-signal.py'));
assert.ok(['--preflight','--forward','--assert-resolved','--assert-current-stopped','--assert-unleased-drain-allowed'].includes(mode));
assert.equal(compose,path.join(process.env.DEPLOYMENT_REPO_ROOT,'docker-compose.prod.yml').replaceAll(String.fromCharCode(92),'/'));
assert.equal(environment,process.env.TEST_ENV);assert.match(image,/^sha256:[a-f0-9]{64}$/);
assert.equal(image,JSON.parse(fs.readFileSync(process.env.TEST_CONTAINERS))[0].Image);
assert.equal(plan,path.join(process.env.DEPLOYMENT_REPO_ROOT,'.deploy-state','legacy-backend-drain-'+process.env.DEPLOYMENT_ID+'.json').replaceAll(String.fromCharCode(92),'/'));
const marker=path.join(process.env.TEST_REPORTS,'fixture-legacy-preflight.json');
fs.appendFileSync(process.env.TEST_LOG,JSON.stringify(['fixture-legacy-signal',mode])+'\\n');
if(mode==='--preflight'){assert.equal(a.length,6);fs.writeFileSync(marker,JSON.stringify({image,plan}),{flag:'wx'});}
else if(mode==='--forward'||mode==='--assert-current-stopped'){assert.equal(a.length,7);assert.deepEqual(JSON.parse(fs.readFileSync(marker)),{image,plan});assert.equal(session,path.join(process.env.TEST_REPORTS,'active-deployment-session.json').replaceAll(String.fromCharCode(92),'/'));const phase=JSON.parse(fs.readFileSync(session)).phase;if(mode==='--forward')assert.equal(phase,'TRAFFIC_BLOCKED');else assert.ok(['TRAFFIC_BLOCKED','SERVICES_DRAINED','REMOTE_CHECKPOINT_VERIFIED'].includes(phase));}
else {assert.equal(a.length,6);if(fs.existsSync(marker))assert.deepEqual(JSON.parse(fs.readFileSync(marker)),{image,plan});}
`);
    fs.writeFileSync(path.join(bin, 'python3'), `#!/bin/sh\ncase "$1" in */deploy/scripts/legacy-backend-signal.py) exec '${nodeBinary}' '${fakeLegacySignal.replaceAll('\\', '/')}' "$@";; *) echo 'fixture refuses unexpected python invocation' >&2; exit 99;; esac\n`, { mode: 0o755 });
    const fakeDocker = path.join(f.root, 'fake-docker.cjs');
    fs.writeFileSync(fakeDocker, `const fs=require('fs');const path=require('path');const a=process.argv.slice(2);fs.appendFileSync(process.env.TEST_LOG,JSON.stringify(a)+'\\n');const records=JSON.parse(fs.readFileSync(process.env.TEST_CONTAINERS));const env=k=>(a.find(v=>v.startsWith(k+'='))||'').slice(k.length+1);const session=path.join(process.env.TEST_REPORTS,'active-deployment-session.json');
if(a[0]==='inspect' && a.includes('--format')){console.log(a.includes('{{.Image}}')?records.find(r=>r.Id===a.at(-1)).Image:a.includes('{{.State.Health.Status}}')?'healthy':a.some(v=>v.includes('io.sabalan.release.upload-policy'))?(records[0].Config.Labels['io.sabalan.release.upload-policy']??''):'10.0.0.2');}
else if(a[0]==='inspect'||(a[0]==='container'&&a[1]==='inspect')){console.log(JSON.stringify(a.filter(id=>records.some(r=>r.Id===id)).map(id=>records.find(r=>r.Id===id))));}
else if(a.includes('ps')){console.log(records.find(r=>r.Config.Labels['com.docker.compose.service']===a.at(-1))?.Id||'');}
else if(a.includes('config')){
  const runtimeUrl=records[0].Config.Env.find(entry=>entry.startsWith('DATABASE_URL=')).slice(13);
  const roleChanged=process.env.TEST_FAILURE==='database-role'||fs.existsSync(path.join(process.env.TEST_REPORTS,'changed-database-role'));
  const configuredRuntime=roleChanged?runtimeUrl.replace('//postgres:', '//restricted:'):runtimeUrl;
  console.log(a.includes('--format')&&a[a.indexOf('--format')+1]==='json'?JSON.stringify({name:'sabalanerp',services:{postgres:{environment:{POSTGRES_USER:'postgres',POSTGRES_PASSWORD:'fixture',POSTGRES_DB:'sabalanerp'}},deployment:{environment:{DATABASE_URL:runtimeUrl}},backend:{environment:{DATABASE_URL:configuredRuntime},volumes:[{type:'volume',source:'backend_storage_dispatch_documents',target:'/app/storage/dispatch-documents',read_only:false}]}},volumes:{backend_storage_dispatch_documents:{name:'sabalanerp_backend_storage_dispatch_documents'}}}):'services: {}');}
else if(a.includes('dist/scripts/deployment-performance-identity.js')){fs.writeFileSync(require('path').join(process.env.TEST_REPORTS,'performance-database-'+a.find(v=>v.startsWith('DEPLOYMENT_ID=')).slice(14)+'.json'),JSON.stringify({schemaHash:'b'.repeat(64),policyHash:'b'.repeat(64)}));}
else if(a.includes('dist/scripts/validate-production-environment.js')){if(process.env.TEST_FAILURE==='preflight')process.exit(42);}
else if(a.includes('dist/scripts/deployment-control.js')){const c=a[a.indexOf('dist/scripts/deployment-control.js')+1];if(c==='prepare'){fs.writeFileSync(session,JSON.stringify({phase:'PREFLIGHT',leaseToken:'fixture-lease',rollbackPerformanceEnvironment:Object.fromEntries(records[0].Config.Env.filter(v=>v.startsWith('PERFORMANCE_')).map(v=>[v.split('=')[0],v.slice(v.indexOf('=')+1)]))}));}else if(c==='acquire'||c==='transition'){const s=JSON.parse(fs.readFileSync(session));s.phase=c==='acquire'?'LEASE_ACQUIRED':env('DEPLOYMENT_PHASE');fs.writeFileSync(session,JSON.stringify(s));}else if(c==='finish'||c==='cancel-preflight'){fs.rmSync(session,{force:true});}}
else if(a.includes('dist/scripts/deployment-retention-local.js')){const i=a.indexOf('dist/scripts/deployment-retention-local.js'),command=a[i+1],stage=a[i+2],id=env('DEPLOYMENT_ID');if(!['BEFORE_CHECKPOINT','AFTER_CHECKPOINT'].includes(stage))process.exit(98);if(command==='export-holds'){fs.writeFileSync(path.join(process.env.TEST_REPORTS,'retention-holds-'+id+'-'+stage+'.json'),'[]\\n',{flag:'wx',mode:256});}else if(command==='apply'){const name='remote-retention-'+id+'-'+stage+'.json',file=path.join(process.env.TEST_REPORTS,name),raw=fs.readFileSync(file),value=JSON.parse(raw);if(value.stage!==stage||value.deploymentId!==id||!env('DEPLOYMENT_REMOTE_RETENTION_RECEIPT').replaceAll(String.fromCharCode(92),'/').endsWith('/app/deployment-reports/'+name)||env('DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256')!==require('crypto').createHash('sha256').update(raw).digest('hex'))process.exit(98);}else process.exit(98);}
else if(a.includes('dist/scripts/deployment-checkpoint.js')){if(process.env.TEST_FAILURE==='checkpoint')process.exit(43);}
else if(a.includes('sh')&&a.includes('-c')&&a.at(-1).includes('exec python3 - --assert-closed')){if(process.env.TEST_FAILURE==='native-closure')process.exit(46);}
else if(a.includes('node_modules/prisma/build/index.js')&&a.includes('status')){if(process.env.TEST_FAILURE==='rollback-role-drift'){
  fs.writeFileSync(path.join(process.env.TEST_REPORTS,'changed-database-role'),'changed');
  process.exit(44);
}
if(process.env.TEST_FAILURE==='after-mutation')process.exit(44);}
else if(a.includes('exec')){const text=a[a.indexOf('-c') + 1];if(text.includes('default_transaction_read_only')){const sql=fs.readFileSync(0,'utf8');
if(sql.includes('public.customer_allocation_release_control'))console.log(process.env.TEST_FAILURE==='active-allocation'?'ACTIVE':'CLOSED');
else if(sql.includes('public.customer_cheque_lifecycle_runtime_admitted'))console.log(process.env.TEST_FAILURE==='active-cheques'?'LIFECYCLE':'CLOSED');
else process.exit(98);}else if(text.includes('pg_sleep(21600)')){fs.writeFileSync(path.join(process.env.DEPLOYMENT_REPO_ROOT,'fixture-advisory.pid'),String(process.pid));setInterval(()=>{},1000);}else if(text.includes('pg_locks'))console.log('1');else if(text.includes('pg_stat_activity WHERE client_addr'))console.log('0');else if(text.includes('round(100.0'))console.log('20');else if(text.includes('pg_database_size'))console.log('1000000');else if(text.includes('df -Pk'))console.log('6000000');}
else if(a.includes('up')||a.includes('start')||a.includes('stop')||a.includes('dist/scripts/dry-run-contract-product-graph-migration.js')||a.includes('dist/scripts/audit-hr-onboarding-task-retirement.js')||a.includes('dist/scripts/migrate-all-contract-product-graphs.js')||a.includes('dist/scripts/reconcile-contract-financial-evidence.js')||a.includes('dist/scripts/deployment-drill-preflight.js')||a.includes('dist/scripts/deployment-notify.js')||a.includes('dist/scripts/deployment-gates.js')||a.includes('dist/scripts/deployment-rollback.js')||a.includes('dist/scripts/deployment-finalize-recovery.js')){}
else{process.exit(99);}`);
    fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/sh\ncase "$*" in *pg_sleep*) exec /bin/sleep 300;; esac\nexec node '${fakeDocker.replaceAll('\\', '/')}' "$@"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "$TEST_GIT_LOG"\ncase "$1" in diff) exit 0;; rev-parse) printf 'cccccccccccccccccccccccccccccccccccccccc\\n';; *) exit 99;; esac\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'flock'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    // The controller fixture replaces external process ownership at its CLI
    // boundary; the legacy owner itself has its own Linux integration tests.
    fs.writeFileSync(path.join(bin, 'sh'), '#!/bin/sh\ncase "$1" in */storage-preflight.sh) printf \'["storage-preflight"]\\n\' >> "$TEST_LOG"; [ "$TEST_FAILURE" != storage ] || exit 45; exit 0;; *) exec /bin/sh "$@";; esac\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'curl'), '#!/bin/sh\nprintf 503\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'sleep'), '#!/bin/sh\nexec /bin/sleep 0.02\n', { mode: 0o755 });
    const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : '/bin/sh';
    const shellBin = bin.replaceAll('\\', '/').replace(/^([A-Za-z]):/, '/$1');
    const result = spawnSync(bash, ['-c', 'export PATH="$TEST_BIN:$PATH"; exec sh "$TEST_SCRIPT" "$TEST_ENV"'], {
      encoding: 'utf8', timeout: 120000,
      env: { ...process.env, TEST_BIN: shellBin, TEST_SCRIPT: path.join(repository, 'deploy/scripts/deploy.sh').replaceAll('\\', '/'), TEST_ENV: f.environment.replaceAll('\\', '/'), DEPLOYMENT_MODE: 'configuration', DEPLOYMENT_REPO_ROOT: f.root.replaceAll('\\', '/'), DEPLOYMENT_BIOMETRIC_PROVISIONING_FILE: f.provisioning.replaceAll('\\', '/'), TEST_LOG: log, TEST_GIT_LOG: path.join(f.root, 'git.log'), TEST_CONTAINERS: recordsFile, TEST_REPORTS: reports, TEST_FAILURE: failure },
    });
    assert.equal(result.status, { 'database-role': 1, 'active-allocation': 1, 'active-cheques': 1, storage: 45, preflight: 42, 'native-closure': 1, checkpoint: 43, 'after-mutation': 44, 'rollback-role-drift': 44, success: 0 }[failure], `${result.stdout}\n${result.stderr}`);
    const commands = fs.readFileSync(log, 'utf8');
    assert.ok(!commands.includes('"build"'));
    if (['database-role', 'active-allocation', 'active-cheques'].includes(failure)) {
      if (failure === 'active-cheques') assert.match(result.stderr, /serving cheque lifecycle requires the established restricted runtime role/);
      assert.ok(!commands.includes('storage-preflight'));
      assert.ok(!commands.includes('deployment-control.js'));
      assert.ok(!commands.includes('"up"'));
      assert.equal(fs.readFileSync(f.environment, 'utf8'), before);
      return;
    }
    assert.ok(commands.includes('storage-preflight'));
    assert.equal(commands.includes('deployment-checkpoint.js'), !['storage', 'preflight', 'native-closure'].includes(failure));
    const rows=commands.trim().split(/\r?\n/).map(line=>JSON.parse(line));
    if (failure === 'rollback-role-drift') {
      assert.ok(commands.includes('node_modules/prisma/build/index.js'));
      assert.ok(commands.includes('maintenance-on'));
      assert.ok(!commands.includes('maintenance-off'));
      assert.ok(!commands.includes('deployment-rollback.js'));
      assert.match(result.stderr, /PROTECTED_DATABASE_ROLE_CONFIGURATION_CHANGED/);
      return;
    }
    if (scannerFree) {
      assert.ok(!rows.some(row => row.includes('clamav') || row.includes('docker-compose.rollback-legacy.yml')));
      assert.ok(!commands.includes('HR_HIRING_ANTIVIRUS_COMMAND'));
    }
    const hostStage=stage=>rows.findIndex(row=>row[0]==='host-backup-retention'&&row.includes(stage));
    const checkpoint=rows.findIndex(row=>row.includes('dist/scripts/deployment-checkpoint.js'));
    const nativeClosure = rows.findIndex(row => row.includes('sh') && row.includes('-c') && row.at(-1).includes('exec python3 - --assert-closed'));
    const legacy = mode => rows.findIndex(row => row[0] === 'fixture-legacy-signal' && row[1] === mode);
    if (!['storage', 'preflight'].includes(failure)) {
      assert.ok(legacy('--preflight') >= 0 && legacy('--forward') > legacy('--preflight'));
      assert.ok(legacy('--assert-current-stopped') > legacy('--forward'), 'legacy backend must remain stopped after forwarding');
      assert.ok(legacy('--assert-resolved') > legacy('--assert-current-stopped'), 'legacy signal must resolve after stopped-state proof');
      assert.ok(nativeClosure > legacy('--assert-resolved'), 'legacy signal must resolve before native closure');
      if (checkpoint >= 0) assert.ok(checkpoint > nativeClosure, 'checkpoint must follow native closure');
    }

    assert.equal(hostStage('BEFORE_CHECKPOINT')>=0,!['storage','preflight','native-closure'].includes(failure));
    assert.equal(hostStage('AFTER_CHECKPOINT')>=0,['after-mutation','success'].includes(failure));
    if(checkpoint>=0)assert.ok(hostStage('BEFORE_CHECKPOINT')<checkpoint,'fixed backup owner must finish before canonical capture');
    if(hostStage('AFTER_CHECKPOINT')>=0){assert.ok(hostStage('AFTER_CHECKPOINT')>checkpoint);assert.ok(rows.findIndex(row=>row.includes('dist/scripts/deployment-retention-local.js')&&row.includes('apply'))>hostStage('AFTER_CHECKPOINT'),'local deletion uses the AFTER receipt');}
    assert.equal(commands.includes('node_modules/prisma/build/index.js'), ['after-mutation', 'success'].includes(failure));
    assert.ok(!commands.includes('db:migrate:deploy'));
    assert.ok(!commands.includes('deployment-owned-migrations.js'), 'an existing configuration image must not need the new bridge executable');
    assert.equal(commands.includes('maintenance-on'), !['storage', 'preflight'].includes(failure));
    if (failure === 'after-mutation') assert.ok(commands.includes('deployment-rollback.js'));
    assert.ok(!/fetch|pull|checkout/.test(fs.readFileSync(path.join(f.root, 'git.log'), 'utf8')));
    if (failure === 'success') { assert.ok(fs.readFileSync(f.environment, 'utf8').includes('LAPTOP-01')); assert.ok(!commands.includes('deployment-rollback.js')); } else assert.equal(fs.readFileSync(f.environment, 'utf8'), before);
    if (['native-closure', 'checkpoint'].includes(failure)) {
      assert.ok(fs.existsSync(path.join(f.root, '.deploy-state/biometric-configuration.json')), 'uncertain original work keeps recovery evidence');
      assert.ok(!commands.includes('maintenance-off'), 'uncertain original work cannot reopen the application');
      assert.ok(!commands.includes('deployment-rollback.js'), 'uncertain original work cannot restore older data');
      const rows = commands.trim().split(/\r?\n/).map(line => JSON.parse(line));
      assert.ok(!rows.some(row => row.includes('up') && row.includes('backend')), 'uncertain original work cannot start the prior application');
    } else {
      const sessionFile = path.join(reports, 'active-deployment-session.json');
      const phase = fs.existsSync(sessionFile) ? JSON.parse(fs.readFileSync(sessionFile, 'utf8')).phase : 'none';
      const recoveryErrors = result.stderr.split(/\r?\n/)
        .filter(line => /not proven|remains|failed|error|invalid|fixture/i.test(line)).slice(-5)
        .map(line => line.replaceAll(key, '[redacted]').replaceAll('secret-do-not-output', '[redacted]')).join(' | ');
      assert.ok(!fs.existsSync(path.join(f.root, '.deploy-state/biometric-configuration.json')),
        `configuration snapshot retained: phase=${phase}, maintenanceOff=${commands.includes('maintenance-off')}, previousGate=${commands.includes('deployment-gates.js')}, nativeCheck=${commands.includes('exec python3 - --assert-closed')}, restart=${commands.includes('"up"')}, recoveryErrors=${recoveryErrors}`);
    }
    assert.ok(!`${result.stdout}${result.stderr}`.includes(key));
  } catch (error) { originalFailure = error; throw error; }
  finally { try { dispose(f); } catch (error) { if (!originalFailure) throw error; } }
});

test('configuration uses the same lease, checkpoint, migration, rollback and release gates', () => {
  const script = fs.readFileSync(path.join(repository, 'deploy/scripts/deploy.sh'), 'utf8').replaceAll('\r\n','\n');
  assert.ok(script.indexOf('phase REMOTE_CHECKPOINT_VERIFIED') < script.indexOf('persist "${REPO_ROOT}"\n'));
  for (const step of ['control prepare', 'control acquire', 'verify_public_maintenance', 'deployment-checkpoint.js', 'migrate status --schema prisma/schema.prisma', 'deployment-gates.js', 'phase GATES_PASSED', 'control maintenance-off']) assert.ok(script.includes(step));
  assert.match(script, /switch_to_previous_images\(\)[\s\S]*persist "\$\{REPO_ROOT\}" previous[\s\S]*DEPLOYMENT_BACKEND_IMAGE=/);
});
