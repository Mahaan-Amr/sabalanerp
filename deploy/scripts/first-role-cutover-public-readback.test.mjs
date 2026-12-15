import assert from 'node:assert/strict';
import test from 'node:test';
import { firstRolePublicEvidenceKind } from './first-role-cutover-public-readback.mjs';

test('publication readback has distinct forward and rollback custody', () => {
  assert.deepEqual(firstRolePublicEvidenceKind('GATES_PASSED', 'COMPLETED'), {
    prefix: 'first-role-forward-public', format: 'sabalan-first-role-forward-public/v1',
  });
  assert.deepEqual(firstRolePublicEvidenceKind('ROLLBACK_STARTED', 'ROLLED_BACK'), {
    prefix: 'first-role-rollback-public', format: 'sabalan-first-role-rollback-public/v1',
  });
  assert.throws(() => firstRolePublicEvidenceKind('ROLLBACK_STARTED', 'COMPLETED'));
  assert.throws(() => firstRolePublicEvidenceKind('GATES_PASSED', 'ROLLED_BACK'));
});
