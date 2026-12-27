const { test } = require('node:test')
const assert = require('node:assert/strict')
const { parseOpening, review } = require('./reconcile-local-1405.cjs')
const row = '| a | 10 | 99 | p | ok | 1,200 | 0 |'
const total = '| **جمع** | | | | | **1,200** | **0** |'
test('rejects duplicate identities and inconsistent opening control totals', () => {
  assert.equal(parseOpening([row,total].join('\n'))[0].debit,'1200')
  for (const bad of [row,row.replace('1,200','200'),row.replace('1,200','12,00'),row+'\n'+row])
    assert.throws(() => parseOpening(bad === row ? row : bad+'\n'+total))
})
test('overpayments and fractional values are retained, never silently netted', () => {
  assert.deepEqual(review('101','105','0'), { over:'4', mismatch:true })
  assert.equal(review('10.02','11','0').over,'0.98')
  assert.equal(review('10.02','0','10').mismatch,true)
  assert.equal(review('10.02','10','0.02').mismatch,false)
})
