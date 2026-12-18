import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import test from 'node:test';

const sh = process.platform === 'win32'
  ? path.resolve(spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout.trim(), '../../../usr/bin/sh.exe')
  : '/bin/sh';
const runner = fileURLToPath(new URL('../../deploy/scripts/deploy.sh', import.meta.url)).split(path.sep).join('/');
const runShell = (args, options) => spawnSync(sh, ['-c', 'PATH=/usr/bin:$PATH; export PATH; exec sh "$@"', 'sh', ...args], options);

test('native checkpoint CLI dispatches only the dedicated protected production backup', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'checkpoint-cli-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const put = (name, data) => writeFileSync(path.join(root, name), data);
  for (const dir of ['.git', 'deploy/scripts', 'deploy/nginx']) mkdirSync(path.join(root, dir), {recursive:true});
  put('deploy/nginx/maintenance.html', '');
  put('local-rollback-key', 'a'.repeat(32));
  put('remote-recovery-public.pem', 'BEGIN PUBLIC KEY');
  put('native-recovery.json', '{}');
  put('deploy/.env.prod', 'DEPLOYMENT_SECRET_DIR=.\nDEPLOYMENT_REMOTE_MOUNT_HOST=.\nDEPLOYMENT_REPORT_DIR_HOST=reports/deploy\nDEPLOYMENT_OWNER=operator\n');
  put('deploy/scripts/release-compose-file.sh', 'echo docker-compose.prod.yml\n');
  put('deploy/scripts/system-recovery-backup-host.sh', String.raw`
run_system_recovery_backup() {
  trap - EXIT
  echo "host $NATIVE_CONTROL $NATIVE_CHECKPOINT_PREFLIGHT $SYSTEM_RECOVERY_OWNER_ACTION $SYSTEM_RECOVERY_OWNER_HANDOFF $COMPOSE_FILE"
}
`);
  put('deploy/scripts/deploy.sh', String.raw`
chmod() { return 0; }
df() { exit 91; }
curl() { exit 91; }
timeout() { exit 91; }
git() { return 0; }
flock() { return 0; }
docker() { case "$*" in *"config --format json") echo '{}';; *) exit 92;; esac; }
python3() { exit 93; }
node() {
  case "$*" in
    *qa-rehearsal-target.mjs*) echo docker-compose.rehearsal.yml ;;
    *runtime-role) cat >/dev/null; echo RESTRICTED ;;
    *--engine-idle*|*erp-edge-transition.mjs*|*first-role-cutover-host-guard.mjs*) return 0 ;;
    *) exit 94 ;;
  esac
}
` + readFileSync(runner, 'utf8').replaceAll('/etc/sabalan-runtime/native-recovery.json', '$PWD/native-recovery.json')
    .replaceAll('/opt/sabalanerp', '"$PWD"'));
  const invoke = (...args) => runShell(['-c', 'op="$1"; file="$PWD/$2"; shift 2; exec sh deploy/scripts/deploy.sh "$op" "$file" "$@"', 'sh', ...args],
    {cwd: root, encoding: 'utf8', timeout: 15000, env: { ...process.env, ...overrides }});
  const overrides = {};
  const env = 'deploy/.env.prod';
  const good = invoke('--native-checkpoint', env);
  assert.equal(good.status, 0, good.stderr);
  assert.equal(good.stdout.trim(), 'host 1 0 BACKUP 0 docker-compose.prod.yml');
  const preflight = invoke('--native-checkpoint-preflight', env);
  assert.equal(preflight.status, 0, preflight.stderr);
  assert.equal(preflight.stdout.trim(), 'host 1 1 BACKUP 0 docker-compose.prod.yml');
  function reject(...args) {
    const result = invoke(...args);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
  }
  reject('--native-checkpoint', 'deploy/.env.local');
  reject('--native-checkpoint', env, 'extra');
  reject('--system-recovery-backup', env, 'c' + 'a'.repeat(24));
  reject('--maintenance-images', env, 'plan', 'digest');
  overrides.SABALAN_DATABASE_TRANSPORT = 'native-postgres-v1';
  reject('--native-checkpoint', env);
  delete overrides.SABALAN_DATABASE_TRANSPORT;
  overrides.DEPLOYMENT_QA_REHEARSAL_PLAN_FILE = '/fake';
  overrides.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256 = 'a'.repeat(64);
  reject('--native-checkpoint', env);
  delete overrides.DEPLOYMENT_QA_REHEARSAL_PLAN_FILE;
  delete overrides.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256;
  rmSync(path.join(root, 'native-recovery.json'));
  reject('--native-checkpoint', env);
});
