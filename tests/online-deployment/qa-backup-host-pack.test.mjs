import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

function assertStandalonePreflight(output,project) {
  const script = path.join(output,'deploy/scripts/storage-preflight.mjs');
  assert.equal(fs.existsSync(path.join(output,'deploy/scripts/erp-edge-epochs.mjs')),false);
  for (const mode of ['plan','forecast']) {
    const invocation = spawnSync(process.execPath,[script,'--mode',mode],{
      cwd:output,encoding:'utf8',env:{...process.env,NODE_PATH:'',NODE_OPTIONS:''},
    });
    assert.equal(invocation.status,1,invocation.stderr);
    assert.deepEqual(JSON.parse(invocation.stderr),{ok:false,code:'STORAGE_ARGUMENT_REQUIRED:--lock-file'});
  }
  if (process.platform !== 'linux') return;

  const isolated = fs.mkdtempSync(path.join(path.dirname(output),'standalone-preflight-'));
  const checkpoints = path.join(isolated,'checkpoints');
  const lock = path.join(isolated,'storage.lock');
  const audit = path.join(isolated,'storage-audit.jsonl');
  fs.mkdirSync(checkpoints);
  fs.writeFileSync(path.join(isolated,'docker'),`#!/bin/sh
case "$*" in
  'ps -aq'|'image ls -q --no-trunc') exit 0 ;;
  *) exit 88 ;;
esac
`,{mode:0o700});
  for (const mode of ['plan','forecast']) {
    const invocation = spawnSync('/bin/sh',['-c','exec 9>"$1"; shift; /usr/bin/flock -xn 9 || exit 75; exec "$@"',
      'isolated-backup',lock,process.execPath,script,'--mode',mode,'--project',project,'--lock-file',lock,'--lock-fd','9',
      '--storage-root',checkpoints,'--required-bytes','0','--checkpoint-root',checkpoints,'--audit',audit],{
      cwd:output,encoding:'utf8',env:{PATH:isolated+':/usr/bin:/bin',NODE_PATH:'',NODE_OPTIONS:''},
    });
    assert.equal(invocation.status,0,invocation.stderr);
    const result = JSON.parse(invocation.stdout);
    assert.deepEqual({ok:result.ok,project:result.project,mode:result.mode,requiredBytes:result.requiredBytes},
      {ok:true,project,mode,requiredBytes:0});
    if (mode === 'plan') assert.deepEqual(result.plan,{containers:[],images:[]});
  }
}

test('production backup artifact inventory includes the installed forced commands and compiled native owner', t => {
  const raw = execFileSync(process.execPath, ['scripts/build-qa-backup-host-pack.mjs', '--production', '--inspect'], {encoding: 'utf8'});
  const plan = JSON.parse(raw);
  assert.equal(plan.format, 'sabalan-production-backup-host-pack-plan/v1');
  for (const file of ['provision-backup-host.sh', 'backup-preflight-client.sh', 'backup-preflight-root.sh',
    'backup-retention-root.sh', 'backup-checkpoint-retention.cjs']) {
    assert.ok(plan.files.includes('deploy/scripts/' + file));
  }
  assert.ok(plan.files.includes('deploy/trust/online-qualification-public-key.pem'));
  assert.ok(!plan.files.some(file => file.includes('qa-backup')));
  assert.equal(plan.productionAdmission, false);

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sabalan-production-backup-pack-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const output = path.join(directory, 'pack');
  const result = JSON.parse(execFileSync(process.execPath, ['scripts/build-qa-backup-host-pack.mjs',
    '--production', '--build', '--output', output], {encoding: 'utf8'}));
  assertStandalonePreflight(output,'sabalanerp-backup');
  const manifest = fs.readFileSync(path.join(output, 'production-backup-host-pack.sha256'), 'utf8');
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  assert.equal(digest(manifest), result.manifestSha256);
  assert.equal(manifest, plan.files.map(file => digest(fs.readFileSync(path.join(output, file))) + '  ' + file + '\n').join(''));
  assert.match(fs.readFileSync(path.join(output, 'deploy/scripts/backup-checkpoint-retention.cjs'), 'utf8'),
    /sabalan-protected-catalog-retention\/v1/);
});

test('isolated and production forced commands expose exact compatibility and forecast commands', { skip: process.platform !== 'linux' }, t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-forced-command-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const client = path.join(directory, 'client.sh');
  const sudo = path.join(directory, 'sudo');
  fs.writeFileSync(sudo, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o700 });
  const command = original => spawnSync('/bin/sh', [client], {
    encoding: 'utf8', env: { SSH_ORIGINAL_COMMAND: original },
  });
  for (const prefix of ['', 'qa-']) {
    const wrapper = `/usr/local/sbin/sabalan-${prefix}backup-preflight`;
    fs.writeFileSync(client, fs.readFileSync(`deploy/scripts/${prefix}backup-preflight-client.sh`, 'utf8')
      .replaceAll('\r\n', '\n').replaceAll('/usr/bin/sudo', sudo));
    const inspect = command('compatibility');
    assert.equal(inspect.status, 0, inspect.stderr);
    assert.deepEqual(inspect.stdout.trim().split('\n'), ['-n', wrapper, 'compatibility']);
    const forecast = command('forecast 0');
    assert.equal(forecast.status, 0, forecast.stderr);
    assert.deepEqual(forecast.stdout.trim().split('\n'), ['-n', wrapper, '0', 'forecast']);
    for (const invalid of ['compatibility ; retain', 'compatibility extra', 'forecast 0;retain', 'retain extra']) {
      assert.equal(command(invalid).status, 64);
    }
  }
});

test('protected storage preflight rejects an old owner advertising both checkpoint formats', { skip: process.platform !== 'linux' }, () => {
  const shell = fs.readFileSync('deploy/scripts/storage-preflight.sh', 'utf8').replaceAll('\r\n', '\n');
  const start = shell.indexOf('\nif [ "$storage_stage" = transfer ] || [ "$storage_stage" = maintenance ]; then');
  const end = shell.indexOf('\npostgres_root=', start);
  assert.ok(start > 0 && end > start);
  const body = `set -eu
backup_ssh() {
  if [ "$1" = compatibility ]; then printf '%s\\n' "$CAPABILITIES"; else
    printf '%s\\n' '{"ok":true,"project":"sabalanerp-backup","mode":"forecast","requiredBytes":0}'
  fi
}
${shell.slice(start, end)}
printf '%s\\n' READY`;
  for (const [compose_file, backup_storage_root] of [
    ['docker-compose.prod.yml', '/srv/sabalanerp-recovery/checkpoints'],
    ['docker-compose.rehearsal.yml', '/srv/sabalanerp-qa-recovery/checkpoints'],
  ]) {
    const base = { format: 'sabalan-backup-retention-capabilities/v1', storageRoot: backup_storage_root,
      retentionProtocol: 'sabalan-original-backup-retention-result/v1', checkpointFormats: [1, 2] };
    const current = { ...base, protectedCatalogRetention: 'sabalan-protected-catalog-retention/v1' };
    for (const [topology, storage_stage] of [['legacy-inquiry', 'maintenance'], ['erp-only', 'transfer']]) {
      const preflight = capabilities => spawnSync('/bin/sh', ['-c', body], { encoding: 'utf8', env: {
        ...process.env, operations_root: process.cwd(), compose_file, backup_storage_root, topology, storage_stage,
        CAPABILITIES: JSON.stringify(capabilities),
      } });
      for (const stale of [base, { ...current, protectedCatalogRetention: true }, { ...current, storageRoot: '/unrelated' }]) {
        const rejected = preflight(stale);
        assert.equal(rejected.status, 1, rejected.stderr);
        assert.match(rejected.stderr, /STORAGE_BACKUP_RETENTION_OWNER_UNPROVEN/);
        assert.doesNotMatch(rejected.stdout, /READY/);
      }
      const accepted = preflight(current);
      assert.equal(accepted.status, 0, accepted.stderr);
      assert.equal(accepted.stdout.trim(), 'READY');
    }
  }
});

test('QA backup host pack is separate and contains the required owner commands', () => {
  const raw = execFileSync(process.execPath, ['scripts/build-qa-backup-host-pack.mjs', '--inspect'], {encoding: 'utf8'});
  const plan = JSON.parse(raw);
  assert.equal(plan.format, 'sabalan-qa-backup-host-pack-plan/v1');
  assert.deepEqual(plan.files, [
    'deploy/scripts/provision-qa-backup-host.sh',
    'deploy/scripts/qa-backup-preflight-client.sh',
    'deploy/scripts/qa-backup-preflight-root.sh',
    'deploy/scripts/qa-backup-retention-root.sh',
    'deploy/scripts/storage-preflight.mjs',
    'scripts/deployment-storage.mjs',
    'scripts/deployment-capacity.mjs',
    'deploy/scripts/backup-checkpoint-retention.cjs',
  ]);
  assert.equal(plan.productionAdmission, false);
});

test('QA backup host pack builds a pinned isolated bundle', () => {
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'sabalan-qa-backup-pack-test-'));
  try{
    const output=path.join(base,'pack');
    const command=['scripts/build-qa-backup-host-pack.mjs','--build','--output',output];
    const selector=fs.readFileSync('backend/src/scripts/backup-checkpoint-retention.ts','utf8').includes('backupRetentionTarget(target).root');
    if(!selector){
      assert.throws(()=>execFileSync(process.execPath,command,{encoding:'utf8',stdio:['ignore','pipe','pipe']}),/QA_RETENTION_SELECTOR_REQUIRED/);
      assert.equal(fs.existsSync(output),false);
      return;
    }
    const result=JSON.parse(execFileSync(process.execPath,command,{encoding:'utf8'}));
    assertStandalonePreflight(output,'sabalanerp-qa-backup');
    const receipt=JSON.parse(fs.readFileSync(result.receipt,'utf8'));
    assert.equal(receipt.format,'sabalan-qa-backup-host-pack/v1');
    assert.deepEqual(Object.keys(receipt.outputs),JSON.parse(execFileSync(process.execPath,['scripts/build-qa-backup-host-pack.mjs','--inspect'],{encoding:'utf8'})).files);
    for(const file of Object.keys(receipt.outputs))assert.equal(fs.statSync(path.join(output,file)).size,receipt.outputs[file].bytes);
    assert.equal(receipt.productionAdmission,false);
  }finally{
    assert.ok(base.startsWith(os.tmpdir()+path.sep));
    fs.rmSync(base,{recursive:true,force:true});
  }
});

test('QA backup host pack accepts a fresh output on another Windows volume', {skip:process.platform!=='win32'||!fs.existsSync('D:\\')}, () => {
  const base=fs.mkdtempSync('D:\\sabalan-qa-pack-cross-volume-test-');
  try{
    const output=path.join(base,'pack');
    const result=JSON.parse(execFileSync(process.execPath,['scripts/build-qa-backup-host-pack.mjs','--build','--output',output],{encoding:'utf8'}));
    assert.equal(path.resolve(result.output),path.resolve(output));
    assert.ok(fs.existsSync(path.join(output,'qa-backup-host-pack-receipt.json')));
  }finally{
    assert.ok(base.startsWith('D:\\sabalan-qa-pack-cross-volume-test-'));
    fs.rmSync(base,{recursive:true,force:true});
  }
});

test('QA backup host pack still refuses output inside the checkout', () => {
  const output=path.join(process.cwd(),'.qa-pack-refusal-test');
  assert.equal(fs.existsSync(output),false);
  assert.throws(()=>execFileSync(process.execPath,['scripts/build-qa-backup-host-pack.mjs','--build','--output',output],{encoding:'utf8',stdio:['ignore','pipe','pipe']}),/QA pack must be outside checkout/);
  assert.equal(fs.existsSync(output),false);
});
