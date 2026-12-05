import assert from 'node:assert/strict';
import test from 'node:test';
import { loadingFinalizationPrerequisite } from './loadingFinalization';

test('the allocation prerequisite is a property of ordinary draft loadings', () => {
  const draft = { status: 'DRAFT', finalizationPrerequisite: 'CANONICAL_ALLOCATION_REQUIRED' } as const;
  assert.equal(loadingFinalizationPrerequisite(draft), 'CANONICAL_ALLOCATION_REQUIRED');
  assert.equal(loadingFinalizationPrerequisite({ ...draft, finalizationPrerequisite: 'CANONICAL_ALLOCATION_PRESENT' }), 'CANONICAL_ALLOCATION_PRESENT');
  assert.equal(loadingFinalizationPrerequisite({ ...draft, sourceKind: 'PARTNER_CASE' }), null);
  assert.equal(loadingFinalizationPrerequisite({ ...draft, status: 'FINALIZED' }), null);
});
