import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { databaseRoleIdentity } from '../../deploy/scripts/protected-database-role-pin.mjs';

const repository = fileURLToPath(new URL('../..', import.meta.url));
const source = fs.readFileSync(new URL('../../deploy/scripts/deploy.sh', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const deployFunction = name => {
  const start = source.indexOf(`\n${name}() {`);
  assert.ok(start >= 0, name);
  const end = source.indexOf('\n}\n', start);
  assert.ok(end > start, name);
  return source.slice(start + 1, end + 2);
};

const url = 'postgresql://qa_owner:fixture-password@postgres:5432/fixture?schema=public&connection_limit=10&pool_timeout=10&application_name=sabalanerp-backend';
const rendered = {
  services: {
    backend: { environment: { DATABASE_URL: url } },
    deployment: { environment: { DATABASE_URL: url } },
    postgres: { environment: { POSTGRES_USER: 'qa_owner', POSTGRES_PASSWORD: 'fixture-password', POSTGRES_DB: 'fixture' } },
  },
};

for (const [mode, command] of [
  ['untimed', 'run_backend node fixture-control.js'],
  ['timed', 'run_backend_timed 60 node fixture-control.js'],
]) {
  test(`${mode} control failure reaches the EXIT rollback with the original database role pin and FD9`, {
    skip: process.platform !== 'linux' && 'requires Linux /bin/sh and a native flock',
  }, t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sabalan-deployment-control-environment-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const state = path.join(directory, '.deploy-state');
    fs.mkdirSync(state);
    fs.writeFileSync(path.join(state, 'database-roles-fixture.sha256'), databaseRoleIdentity(rendered) + '\n', {
      mode: 0o400, flag: 'wx',
    });

    const result = spawnSync('/bin/sh', ['-s'], {
      cwd: repository,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH,
        REPO_ROOT: directory,
        ROLE_FIXTURE: JSON.stringify(rendered),
      },
      input: `
set -eu
OPERATIONS_ROOT=.
DEPLOYMENT_ID=fixture
DEPLOYMENT_MODE=release
DEPLOYMENT_OWNER=fixture
DEPLOYMENT_RELEASE_ID=fixture
DEPLOYMENT_PHASE=MUTATION_STARTED
DEPLOYMENT_TARGET_COMMIT=target
DEPLOYMENT_BACKEND_IMAGE=retained
DEPLOYMENT_TARGET_BACKEND_IMAGE=candidate
DEPLOYMENT_PREVIOUS_BACKEND_IMAGE=retained
DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE=retained
DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE=retained
DEPLOYMENT_PREVIOUS_NGINX_IMAGE=retained
DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE=retained
DEPLOYMENT_PREVIOUS_CLAMAV_IMAGE=
DEPLOYMENT_CLAMAV_OPERATION=repair
DEPLOYMENT_CLAMAV_REPAIR=false
DEPLOYMENT_CLAMAV_TARGET_IMAGE=
DEPLOYMENT_APPLICATION_TOPOLOGY=erp-only
DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY=legacy-inquiry
DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY=erp-only
SYSTEM_RECOVERY_BACKUP=0
CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK=0
FIRST_ROLE_RUNTIME_RESTRICTED=0
FIRST_ROLE_ROLLBACK_RESUME=0
COMPOSE_FILE=docker-compose.rehearsal.yml
COMPOSE_PROFILES=
ENV_FILE=/fictional
unset BACKEND_DB_CONNECTION_LIMIT DATABASE_APPLICATION_NAME

lock="$REPO_ROOT/.deploy-state/deployment.lock"
exec 9<>"$lock"
flock -xn 9
verify_original_owner() {
  [ "$(stat -Lc '%d:%i' /proc/self/fd/9)" = "$(stat -c '%d:%i' "$lock")" ] || return 1
  ! flock -n "$lock" true
}

runtime_compose_file() { printf '%s\\n' "$COMPOSE_FILE"; }
run_compose() {
  node -e '
    const fixture = JSON.parse(process.env.ROLE_FIXTURE);
    const pool = process.env.BACKEND_DB_CONNECTION_LIMIT || "10";
    const app = process.env.DATABASE_APPLICATION_NAME || "sabalanerp-backend";
    for (const role of ["backend", "deployment"]) {
      const current = new URL(fixture.services[role].environment.DATABASE_URL);
      current.searchParams.set("connection_limit", pool);
      current.searchParams.set("application_name", app);
      fixture.services[role].environment.DATABASE_URL = current.href;
    }
    process.stdout.write(JSON.stringify(fixture));
  '
}
timeout() {
  [ "$1" = 60 ] || return 87
  shift
  "$@"
}
docker() {
  [ "$BACKEND_DB_CONNECTION_LIMIT" = 2 ] || return 81
  [ "$DATABASE_APPLICATION_NAME" = sabalanerp-deployment ] || return 82
  [ "$DEPLOYMENT_BACKEND_IMAGE" = candidate ] || return 83
  verify_original_owner || return 84
  case " $* " in *" -e BACKEND_RUNTIME_ROLE=control "*" deployment node fixture-control.js ") ;; *) return 85 ;; esac
  printf '%s\\n' CONTROL_CHILD_PROVEN
  return 71
}

${['protected_compose_config', 'database_role_pin_path', 'verify_database_role_pin', 'run_control_compose',
        'run_backend', 'run_backend_timed'].map(deployFunction).join('\n')}

recover_failure() {
  failed_status="$1"
  trap - EXIT INT TERM
  verify_original_owner || exit 91
  verify_database_role_pin || exit 92
  [ "$DEPLOYMENT_BACKEND_IMAGE" = retained ] || exit 93
  if BACKEND_DB_CONNECTION_LIMIT=3 verify_database_role_pin 2>/dev/null; then exit 94; fi
  printf '%s\\n' ROLLBACK_PIN_AND_OWNERSHIP_PROVEN
  exit "$failed_status"
}
trap 'recover_failure $?' EXIT
${command}
printf '%s\\n' UNEXPECTED_SUCCESS
`,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 71, result.stderr);
    assert.equal(result.stdout, 'CONTROL_CHILD_PROVEN\nROLLBACK_PIN_AND_OWNERSHIP_PROVEN\n');
  });
}
