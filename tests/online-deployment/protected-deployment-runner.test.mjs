import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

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
  assert.match(source, /customer-cheque-release\.mjs" verify-started[\s\S]+phase GATES_PASSED\s+if/);
  assert.match(source, /phase REMOTE_CHECKPOINT_VERIFIED[\s\S]+verify_cheque_promotion_allowed[\s\S]+admit-customer-cheques/);
  assert.doesNotMatch(source, /deployment-online-bootstrap-gate\.js|online_bootstrap_boundary|docker-compose\.online(?:-storage)?\.yml|retire-protected-online-legacy-records\.py/);
});
