import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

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
