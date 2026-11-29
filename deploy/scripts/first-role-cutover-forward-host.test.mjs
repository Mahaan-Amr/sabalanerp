import assert from 'node:assert/strict';
import test from 'node:test';
import { validateFirstRoleForwardPlan } from './first-role-cutover-forward-host.mjs';

test('first-role forward plan pins a control image, existing release and rehearsed database evidence', () => {
  const plan = {
    format: 'sabalan-first-role-forward-plan/v1',
    operationsCommit: '1'.repeat(40), runtimeCommit: '2'.repeat(40),
    controlImage: 'sha256:' + '3'.repeat(64),
    beforeSha256: '4'.repeat(64), stagedSha256: '5'.repeat(64), migrationSha256: '6'.repeat(64),
  };
  assert.deepEqual(validateFirstRoleForwardPlan(plan), plan);
  assert.throws(() => validateFirstRoleForwardPlan({ ...plan, controlImage: 'sabalanerp-backend:current' }));
  assert.throws(() => validateFirstRoleForwardPlan({ ...plan, stagedSha256: plan.beforeSha256 }));
  assert.throws(() => validateFirstRoleForwardPlan({ ...plan, runtimeImage: 'sha256:' + 'f'.repeat(64) }));
});
