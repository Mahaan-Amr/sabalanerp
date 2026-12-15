import assert from 'node:assert/strict';
import { buildContractSearchConditions, parseContractStatuses, readContractProjectText } from '../contractListQuery';

assert.deepEqual(parseContractStatuses('SIGNED'), ['SIGNED']);
assert.deepEqual(parseContractStatuses('CANCELLED,EXPIRED'), ['CANCELLED', 'EXPIRED']);
assert.deepEqual(parseContractStatuses('SIGNED,UNKNOWN,SIGNED'), ['SIGNED']);
assert.deepEqual(parseContractStatuses(undefined), []);

const creatorSearchConditions = buildContractSearchConditions('فروشنده نمونه');
assert.ok(creatorSearchConditions.some((condition) => condition.createdByUser?.firstName));
assert.ok(creatorSearchConditions.some((condition) => condition.createdByUser?.lastName));
assert.ok(creatorSearchConditions.some((condition) => condition.createdByUser?.username));
assert.ok(creatorSearchConditions.some((condition) => Array.isArray(condition.AND) && condition.AND.length === 2));
assert.ok(!creatorSearchConditions.some((condition) => condition.creatorSequenceNumber));

const numericSearchConditions = buildContractSearchConditions('1002');
assert.ok(numericSearchConditions.some((condition) => condition.creatorSequenceNumber === 1002));

const projectSearch = buildContractSearchConditions('رضا رضایی معالی‌آباد', new Map([
  ['same-project', 'شیراز، معالی‌آباد'],
  ['other-project', 'شیراز، بلوار مدرس'],
]));
const mixedSearch = projectSearch.find(condition => Array.isArray(condition.AND) && condition.AND.length === 4
  && condition.AND.some(term => term.OR?.some(part => part.contractData)));
assert.ok(mixedSearch && Array.isArray(mixedSearch.AND));
assert.ok(mixedSearch.AND[0].OR?.some(part => JSON.stringify(part.customer ?? null).includes('"equals":"رضا"')));
assert.ok(mixedSearch.AND[3].OR?.some(part => JSON.stringify(part.contractData ?? null).includes('"string_contains":"آباد"')));
assert.ok(mixedSearch.AND[3].OR?.some(part => JSON.stringify(part.AND ?? null).includes('"same-project"')));
assert.ok(!JSON.stringify(mixedSearch.AND[3]).includes('"other-project"'));
const projectSnapshot = { project: { address: '  شیراز، معالی آباد  ', projectName: '  مجتمع آفتاب  ' } };
assert.equal(readContractProjectText(projectSnapshot, 'address'), 'شیراز، معالی آباد');
assert.equal(readContractProjectText(projectSnapshot, 'projectName'), 'مجتمع آفتاب');
assert.equal(readContractProjectText({ projectId: 'legacy' }, 'address'), '');
assert.equal(readContractProjectText({ project: { address: 'شیراز' } }, 'projectName'), '');

console.log('backend contract list query tests passed');
