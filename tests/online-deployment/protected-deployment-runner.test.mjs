import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { delimiter, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { validateQaRuntimeEnvironment } from '../../deploy/scripts/qa-rehearsal-target.mjs';

const source = fs.readFileSync(new URL('../../deploy/scripts/deploy.sh', import.meta.url), 'utf8').replaceAll('\r\n', '\n');

test('protected release runner records legacy risk before maintenance and keeps canonical release and rollback gates', () => {
  const legacyPreflight = source.indexOf('legacy-backend-signal.py" --preflight');
  const sessionPreparation = source.indexOf(' control prepare\n');
  const incidentSchemaVerification = source.indexOf('node dist/scripts/deployment-owned-migrations.js --verify-current');
  const migration = source.indexOf('node dist/scripts/deployment-owned-migrations.js\n');
  const releaseGate = source.indexOf('node dist/scripts/deployment-gates.js', migration);
  const opened = source.indexOf('\nphase TRAFFIC_OPENED\n', releaseGate);
  const retiredPipeRefusal = source.indexOf('Online bootstrap is unavailable in this protected maintenance runner.');
  const firstExternalPreflight = source.indexOf('for command in git docker awk curl df flock grep mkdir node python3 timeout; do');
  assert.ok(legacyPreflight > 0 && legacyPreflight < sessionPreparation);
  assert.ok(retiredPipeRefusal > 0 && retiredPipeRefusal < firstExternalPreflight);
  assert.ok(incidentSchemaVerification > legacyPreflight && incidentSchemaVerification < sessionPreparation);
  assert.ok(migration > sessionPreparation && releaseGate > migration && opened > releaseGate);
  assert.match(source, /DEPLOYMENT_GATE_MODE=ROLLBACK run_backend node dist\/scripts\/deployment-gates\.js/);
  const chequePreflight = source.indexOf('\nverify_cheque_promotion_allowed || exit 1');
  const chequeAdmission = source.indexOf('node dist/scripts/deployment-control.js admit-customer-cheques');
  assert.ok(chequePreflight > 0 && chequePreflight < sessionPreparation);
  assert.ok(chequeAdmission > migration && chequeAdmission < releaseGate);
  assert.match(source, /DEPLOYMENT_RUNTIME_RELEASE_ID=\nexport DEPLOYMENT_RUNTIME_RELEASE_ID/);
  const exactRuntime = source.indexOf('customer-cheque-release.mjs" verify-started');
  const gatesPassed = source.indexOf('\nphase GATES_PASSED\n', releaseGate);
  const chequeReadback = source.indexOf('verify_cheque_admission_readback || exit 1');
  assert.ok(releaseGate < exactRuntime && exactRuntime < gatesPassed && gatesPassed < chequeReadback && chequeReadback < opened);
  assert.match(source, /phase REMOTE_CHECKPOINT_VERIFIED[\s\S]+verify_cheque_promotion_allowed[\s\S]+admit-customer-cheques/);
  assert.doesNotMatch(source, /DEPLOYMENT_CUSTOMER_CHEQUE_(EVIDENCE_DIR|AUTHORITY_DIR|APPROVER_SHA256|QUALIFICATION_SHA256)/);
  assert.doesNotMatch(source, /deployment-online-bootstrap-gate\.js|online_bootstrap_boundary|docker-compose\.online(?:-storage)?\.yml|retire-protected-online-legacy-records\.py/);
});

test('protected cheque recovery uses the committed publication state even if the host phase file is behind', () => {
  const history = source.slice(source.indexOf('\ncustomer_cheque_serving_state()'), source.indexOf('\nverify_cheque_promotion_allowed()'));
  assert.match(history, /'TRAFFIC_OPENED', 'COMPLETED', 'COMPLETED_WITH_NOTIFICATION_FAILURE', 'RECOVERY_REQUIRED'/);
  const crashReadback = source.indexOf('cheque_publication="$(customer_cheque_interrupted_publication)"');
  const restore = source.indexOf('Mutation had started. Running the single permitted automatic rollback attempt.');
  assert.ok(crashReadback > 0 && crashReadback < restore);
  assert.match(source.slice(crashReadback, restore), /POSSIBLE\) PUBLIC_TRAFFIC_OPEN=1[\s\S]+new writes may exist/);
});

test('a failed protected cheque readback keeps traffic in maintenance', {
  skip: process.platform === 'win32' && !process.env.SABALAN_TEST_SHELL,
}, () => {
  const readback = source.slice(source.indexOf('\nverify_cheque_admission_readback()'), source.indexOf('\nverify_cheque_rollback_runtime()'));
  const publication = source.slice(source.indexOf('\nphase GATES_PASSED\n'), source.indexOf('\nFINISHED=1\n'));
  for (const [databaseReply, status, trafficOpen] of [['READY', 0, true], ['MISMATCH', 1, false], ['OFFLINE', 1, false]]) {
    const result = spawnSync(process.env.SABALAN_TEST_SHELL ?? '/bin/sh', ['-s'], {
      encoding: 'utf8',
      input: `
set -eu
DEPLOYMENT_ID=deploy-test
DEPLOYMENT_RELEASE_ID=test
DEPLOYMENT_TARGET_COMMIT=target
DEPLOYMENT_CUSTOMER_CHEQUE_QUALIFICATION='{"receipt":true,"lifecycle":true}'
CONFIGURATION_ACTIVE=0
ERP_EDGE_FALLBACK=0
compose() {
  cat >/dev/null
  case "${databaseReply}" in
    OFFLINE) return 1 ;;
    *) printf '%s\\n' "${databaseReply}" ;;
  esac
}
phase() { printf '%s\\n' "$1"; }
control() { printf '%s\\n' "$1"; }
remaining_mutation_seconds() { printf '%s\\n' 120; }
finish_with_notification_result() { printf '%s\\n' "$1"; }
cleanup_configuration_snapshot() { :; }
adopt_erp_edge_under_maintenance() { :; }
${readback}
${publication}
`,
    });
    assert.ifError(result.error);
    assert.equal(result.status, status, result.stderr);
    assert.match(result.stdout, /^GATES_PASSED$/m);
    assert.equal(result.stdout.includes('TRAFFIC_OPENED'), trafficOpen);
    assert.equal(result.stdout.includes('maintenance-off'), trafficOpen);
    assert.equal(result.stdout.includes('COMPLETED'), trafficOpen);
  }
});

test('ordinary releases require capable candidate and retained cheque backends before opening intake', {
  skip: process.platform === 'win32' && !process.env.SABALAN_TEST_SHELL,
}, () => {
  const preparation = source.slice(source.indexOf('\ncheque_backend_capability()'), source.indexOf('\nverify_cheque_admission_readback()'));
  const candidateCommit = 'a'.repeat(40);
  const retainedCommit = 'b'.repeat(40);
  const candidateImage = 'sha256:' + 'c'.repeat(64);
  const retainedImage = 'sha256:' + 'd'.repeat(64);
  const catalog = 'e'.repeat(64);
  for (const [priorScope, candidate, retained, expected] of [
    ['CLOSED', 'capable', 'capable', 'RECEIPT'],
    ['CLOSED', 'older', 'capable', 'CLOSED'],
    ['CLOSED', 'capable', 'older', 'CLOSED'],
    ['CLOSED', 'missing', 'capable', 'ERROR'],
    ['CLOSED', 'capable', 'failed', 'ERROR'],
    ['LIFECYCLE', 'older', 'capable', 'ERROR'],
    ['RECEIPT', 'capable', 'older', 'ERROR'],
  ]) {
    const result = spawnSync(process.env.SABALAN_TEST_SHELL ?? '/bin/sh', ['-s'], {
      encoding: 'utf8',
      env: { ...process.env, PATH: dirname(process.execPath) + delimiter + process.env.PATH },
      input: `
set -eu
export DEPLOYMENT_ID=deploy-test DEPLOYMENT_RELEASE_ID=test APP_COMMIT=${candidateCommit}
export DEPLOYMENT_TARGET_COMMIT=${candidateCommit} DEPLOYMENT_BACKEND_IMAGE=${candidateImage}
export DEPLOYMENT_FRONTEND_IMAGE=${candidateImage} DEPLOYMENT_INQUIRY_IMAGE=${candidateImage}
export DEPLOYMENT_PREVIOUS_BACKEND_IMAGE=${retainedImage} DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE=${retainedImage}
export DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE=${retainedImage}
export DEPLOYMENT_PREVIOUS_PERFORMANCE_ENVIRONMENT='{"PERFORMANCE_RELEASE_COMMIT":"${retainedCommit}","DEPLOYMENT_RELEASE_ID":"retained"}'
OPERATIONS_ROOT=.
CAPTURE_ONLY=0
FIRST_ROLE_FORWARD=0
CHEQUE_LIFECYCLE_ONLY=0
CHEQUE_CONTINUITY_ONLY=0
protected_backend_role=RESTRICTED
cheque_prior_state=${priorScope}
timeout() { shift; "$@"; }
git() {
  case "$4" in
    ${candidateCommit}) fixture=${candidate} ;;
    ${retainedCommit}) fixture=${retained} ;;
    *) return 1 ;;
  esac
  if [ "$fixture" != older ]; then printf '%s\\n' source-file; fi
}
docker() {
  [ "$5" = --network ] && [ "$6" = none ] && [ "$7" = --read-only ] && [ "$8" = --entrypoint ] && [ "$9" = node ] || return 1
  case "${'$'}{10}" in
    ${candidateImage}) fixture=${candidate} ;;
    ${retainedImage}) fixture=${retained} ;;
    *) return 1 ;;
  esac
  case "$fixture" in
    capable) printf '%s' ${catalog} ;;
    older|missing) printf '%s' ABSENT ;;
    failed) return 1 ;;
  esac
}
${preparation}
prepare_cheque_admission || exit 1
printf '%s' "${'$'}{DEPLOYMENT_CUSTOMER_CHEQUE_QUALIFICATION:-CLOSED}"
`,
    });
    const description = [priorScope, candidate, retained].join(', ');
    assert.ifError(result.error);
    if (expected === 'ERROR') {
      assert.equal(result.status, 1, description + '\n' + result.stderr);
      assert.equal(result.stdout, '');
    } else {
      assert.equal(result.status, 0, description + '\n' + result.stderr);
      if (expected === 'CLOSED') assert.equal(result.stdout, 'CLOSED');
      else assert.equal(JSON.parse(result.stdout).receipt, true);
    }
  }
});

test('rollback permits the proven retained cheque runtime and rejects missing or uncertain continuity', {
  skip: process.platform === 'win32' && !process.env.SABALAN_TEST_SHELL,
}, () => {
  const runner = source.slice(source.indexOf('\nverify_cheque_rollback_runtime()'), source.indexOf('\ncustomer_cheque_interrupted_publication()'));
  assert.ok(runner.length > 0);
  const result = spawnSync(process.env.SABALAN_TEST_SHELL ?? '/bin/sh', ['-s'], {
    encoding: 'utf8',
    input: `
set -eu
OPERATIONS_ROOT=/mock-ops
SESSION_HOST_PATH=/mock-session
DEPLOYMENT_ID=deploy-test
compose() { printf '%s\\n' "$3"; }
docker() {
  case "$1" in
    inspect) printf '%s\\n' mock-inspect ;;
    exec) printf '%s\\n' "${'$'}{embedded_commit}" ;;
  esac
}
node() {
  read -r inspected
  [ "$inspected" = mock-inspect ] || return 1
  case "$2" in
    capture) printf '%s\\n' '{}' ;;
    verify-retained) [ "$3" = /mock-session ] && [ "$4" = deploy-test ] && [ "$identity_proven" = true ] ;;
  esac
}
customer_cheque_serving_state() { printf '%s\\n' "$state"; }
verify_database_role_pin() { [ "$role_proven" = true ]; }
session_value() { printf '%s\\n' exact-commit; }
${runner}
embedded_commit=exact-commit
identity_proven=true
role_proven=true
state=LIFECYCLE
verify_cheque_rollback_runtime
embedded_commit=different-commit
if verify_cheque_rollback_runtime; then exit 1; fi
embedded_commit=exact-commit
identity_proven=false
if verify_cheque_rollback_runtime; then exit 2; fi
identity_proven=true
role_proven=false
if verify_cheque_rollback_runtime; then exit 3; fi
state=UNPROVEN
role_proven=true
if verify_cheque_rollback_runtime; then exit 4; fi
state=CLOSED
identity_proven=false
verify_cheque_rollback_runtime
`,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});

test('protected startup omits Inquiry forward, restores it on legacy rollback, and rejects a remaining live writer', {
  skip: process.platform === 'win32' && !process.env.SABALAN_TEST_SHELL,
}, () => {
  const topology = source.slice(source.indexOf('\nselect_application_topology()'), source.indexOf('\nruntime_compose_file()'));
  const start = source.slice(source.indexOf('\nstart_release_services()'), source.indexOf('\nrun_backend()'));
  for (const [mode, running, mount, status] of [
    ['erp-only', '', '', 0], ['legacy-inquiry', '', '', 0],
    ['erp-only', 'unexpected-writer', '', 1], ['erp-only', '', '/app/recovery-sources/inquiry', 1],
  ]) {
    const script = [
      'set -eu',
      'CAPTURE_ONLY=0 DB_LEASE_ACQUIRED=1 LEGACY_RELEASE_GRAPH=0 MUTATION_STARTED=1',
      'ERP_EDGE_FALLBACK=0',
      'DEPLOYMENT_CLAMAV_REPAIR=false DEPLOYMENT_CLAMAV_OPERATION=repair',
      "compose() { case \"$1\" in ps) printf '%s\\n' backend-id;; *) printf '%s\\n' \"$*\";; esac; }",
      'docker() { case "$*" in *".Mounts"*) echo "$mount_fixture";; inspect*) echo sabalanerp;; ps*) echo "$live_inquiry_fixture";; esac; }',
      'verify_database_role_pin() { :; }',
      "verify_public_maintenance() { printf '%s\\n' checked-both-origins; }",
      topology, start, 'live_inquiry_fixture=' + running, 'mount_fixture=' + mount,
      'select_application_topology ' + mode, 'start_release_services 120',
    ].join('\n').replaceAll('\\\"', '"').replaceAll('\\\\\\n', '\\n');
    const result = spawnSync(process.env.SABALAN_TEST_SHELL ?? '/bin/sh', ['-s'], { encoding: 'utf8', input: script });
    assert.ifError(result.error);
    assert.equal(result.status, status, result.stderr);
    const lines = result.stdout.trim().split(/\r?\n/);
    const apps = mode === 'legacy-inquiry' ? ' backend frontend inquiry' : ' backend frontend';
    assert.deepEqual(lines.slice(0, 2), [
      'up -d --no-build --wait --wait-timeout 120 postgres' + apps,
      'up -d --no-deps --force-recreate --wait --wait-timeout 120 nginx',
    ]);
    assert.equal(lines.includes('checked-both-origins'), mode === 'erp-only' && status === 0);
  }
});

test('qualified handoff accepts the first and later ERP releases and refuses a mismatched source graph', {
  skip: process.platform === 'win32' && !process.env.SABALAN_TEST_SHELL,
}, () => {
  const topology = source.slice(source.indexOf('\nselect_application_topology()'), source.indexOf('\nobserve_running_application_topology()'));
  const earlyStart = source.lastIndexOf('\nif [ "${PREBUILT_RELEASE}" -eq 1 ]; then', source.indexOf('# Original-session recovery above'));
  const early = source.slice(earlyStart, source.indexOf('\nif [ -f "${CONFIGURATION_STATE}" ]; then', earlyStart));
  const choiceStart = source.indexOf('\nDEPLOYMENT_TARGET_COMMIT="$(git rev-parse HEAD)"');
  const choice = source.slice(choiceStart, source.indexOf('\nif [ "${DEPLOYMENT_MODE}" = "release"', choiceStart));
  for (const [installed, gitlink, qualified, status] of [
    ['legacy-inquiry', '', 'erp-only', 0], ['erp-only', '', 'erp-only', 0],
    ['legacy-inquiry', 'legacy-gitlink', 'legacy-inquiry', 0],
    ['legacy-inquiry', 'legacy-gitlink', 'erp-only', 1], ['erp-only', 'legacy-gitlink', 'legacy-inquiry', 1],
  ]) {
    const retained = 'sha256:' + 'b'.repeat(64);
    const script = `
set -eu
PREBUILT_RELEASE=1 MAINTENANCE_IMAGE_SELECTION=1 CAPTURE_ONLY=0
DEPLOYMENT_MODE=release DEPLOYMENT_CLAMAV_REPAIR=false FIRST_ROLE_FORWARD=0
CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK=0 ALLOCATION_EVIDENCE_DIR=''
DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY=legacy-inquiry
verify_prebuilt_release() { echo 'export DEPLOYMENT_APPLICATION_TOPOLOGY=${qualified}'; }
preserved_clamav_guard() { :; }
git() { case "$1" in rev-parse) echo 'candidate-commit';; ls-tree) echo '${gitlink}';; esac; }
compose() { [ "$DEPLOYMENT_APPLICATION_TOPOLOGY" = legacy-inquiry ]; echo 'backend-id'; }
observe_running_application_topology() { echo '${installed}'; }
docker() {
  case "$1:$*" in
    ps:*) ${installed === 'legacy-inquiry' ? 'echo 0123456789ab' : ':'} ;;
    *State.Health.Status*) echo healthy ;;
    *Image*) echo '${retained}' ;;
  esac
}
${topology}
${early}
${choice}
printf '%s:%s:%s\\n' "$DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY" "$DEPLOYMENT_APPLICATION_TOPOLOGY" "$DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE"
`;
    const result = spawnSync(process.env.SABALAN_TEST_SHELL ?? '/bin/sh', ['-s'], { encoding: 'utf8', input: script });
    assert.ifError(result.error);
    assert.equal(result.status, status, result.stderr);
    assert.equal(result.stdout.trim(), status ? '' : `${installed}:${qualified}:${installed === 'legacy-inquiry' ? retained : ''}`);
  }
});

test('completed publication reports retirement and forecast failures without entering recovery', {
  skip: process.platform === 'win32' && !process.env.SABALAN_TEST_SHELL,
}, () => {
  const completed = source.lastIndexOf('\nfinish_with_notification_result COMPLETED\n');
  assert.ok(completed > 0);
  const publication = source.slice(completed);
  for (const [topology, composeFile, retires] of [
    ['erp-only', 'docker-compose.prod.yml', true],
    ['legacy-inquiry', 'docker-compose.prod.yml', false],
    ['erp-only', 'docker-compose.rehearsal.yml', false],
  ]) {
    const script = `
set -eu
DEPLOYMENT_ID=test DEPLOYMENT_MODE=release CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK=0
ERP_EDGE_FALLBACK=0 ERP_EDGE_ADOPTION_STARTED=0
OPERATIONS_ROOT=/operations REPO_ROOT=/repository ENV_FILE=/private/env
DEPLOYMENT_APPLICATION_TOPOLOGY=${topology} COMPOSE_FILE=${composeFile}
trap 'echo recovery >&2' EXIT
finish_with_notification_result() { echo "finished $1"; }
cleanup_configuration_snapshot() { :; }
cleanup_locks() { echo 'unlocked'; }
sh() { echo "$DEPLOYMENT_STORAGE_STAGE"; return 75; }
${publication}
`;
    const result = spawnSync(process.env.SABALAN_TEST_SHELL ?? '/bin/sh', ['-s'], { encoding: 'utf8', input: script });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, retires ? /finished COMPLETED\nretire\nforecast\nunlocked\n/ : /finished COMPLETED\nforecast\nunlocked\n/);
    assert.equal(result.stderr.includes('STORAGE_RETIREMENT_UNAVAILABLE'), retires);
    assert.match(result.stderr, /STORAGE_FORECAST_UNAVAILABLE/);
    assert.doesNotMatch(result.stderr, /recovery/);
  }
});

test('ERP edge baseline matches the verified QA owner selector for first adoption and attached fallback', {
  skip: process.platform === 'win32' && !process.env.SABALAN_TEST_SHELL,
}, t => {
  const values = source.slice(source.indexOf('\nenv_value()'), source.indexOf('\nrequire_command()'));
  const topology = source.slice(source.indexOf('\nselect_application_topology()'), source.indexOf('\nobserve_running_application_topology()'));
  const baseline = source.slice(source.indexOf('\nunset COMPOSE_PROFILES'), source.indexOf('\nif [ "${SYSTEM_RECOVERY_BACKUP}" -eq 1 ] && [ "${COMPOSE_FILE}"'));
  for (const [target, adoption, selection, configured, expected, state] of [
    ['rehearsal', 1, 1, 'erp-only', 'erp-only/'],
    ['rehearsal', 0, 1, 'erp-only', 'erp-only/', 'adopted'],
    ['rehearsal', 0, 1, 'erp-only', 'legacy-inquiry/legacy-inquiry', 'detached'],
    ['prod', 0, 1, 'erp-only', 'legacy-inquiry/legacy-inquiry', 'adopted'],
    ['prod', 1, 1, 'erp-only', 'legacy-inquiry/legacy-inquiry'],
    ['rehearsal', 0, 1, 'erp-only', 'legacy-inquiry/legacy-inquiry'],
    ['rehearsal', 1, 0, 'erp-only', 'legacy-inquiry/legacy-inquiry'],
    ['rehearsal', 1, 1, 'legacy-inquiry', 'legacy-inquiry/legacy-inquiry'],
  ]) {
    const cwd = fs.mkdtempSync(join(tmpdir(), 'edge-baseline-'));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const edge = join(cwd, '.deploy-state', 'erp-blue-green');
    if (state) {
      fs.mkdirSync(edge, { recursive: true });
      fs.writeFileSync(join(edge, 'adopted.json'), '{}');
      if (state === 'detached') fs.writeFileSync(join(edge, 'protected-detach.json'), '{}');
    }
    const result = spawnSync(process.env.SABALAN_TEST_SHELL ?? '/bin/sh', ['-s'], {
      cwd, encoding: 'utf8',
      input: [
        'set -eu', 'REPO_ROOT=.', values, topology, 'ENV_FILE=/dev/stdin', 'DEPLOYMENT_APPLICATION_TOPOLOGY=erp-only',
        'COMPOSE_FILE=docker-compose.' + target + '.yml', 'ERP_EDGE_ADOPTION=' + adoption,
        'MAINTENANCE_IMAGE_SELECTION=' + selection, '{', baseline, '} <<EOF',
        'DEPLOYMENT_APPLICATION_TOPOLOGY=' + configured, 'EOF',
        'echo "$DEPLOYMENT_APPLICATION_TOPOLOGY/$COMPOSE_PROFILES"',
      ].join('\n') + '\n',
    });
    assert.equal(result.status, 0, result.stderr);
    if (state === 'adopted' && target === 'rehearsal') {
      validateQaRuntimeEnvironment({
        WEB_PUSH_VAPID_SUBJECT: '', WEB_PUSH_VAPID_PUBLIC_KEY: '', WEB_PUSH_VAPID_PRIVATE_KEY: '',
        TAXPAYER_DELIVERY_BROKER_ENDPOINT: '', TAXPAYER_BROKER_URL: '',
        BIOMETRIC_CONNECTOR_MODE: '', BIOMETRIC_WORKSTATIONS_JSON: '',
        DEPLOYMENT_APPLICATION_TOPOLOGY: configured,
      }, { DEPLOYMENT_APPLICATION_TOPOLOGY: result.stdout.trim().split('/')[0] });
    }
    assert.equal(result.stdout.trim(), expected);
  }
});
