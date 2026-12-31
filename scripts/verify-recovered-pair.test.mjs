import test from 'node:test';
import assert from 'node:assert/strict';
import {compareLivePair} from './verify-recovered-pair.mjs';

const worker = {container:'1'.repeat(64),image:'sha256:'+'2'.repeat(64),pin:'3'.repeat(64)};
const api = {container:'4'.repeat(64),image:'sha256:'+'5'.repeat(64),pin:'6'.repeat(64)};
const expected = {worker,api,grant:'7'.repeat(64),configured:'8'.repeat(64)};
const observed = {...expected,activeWorker:worker.pin};

test('a recovered API may retain only the independently attested prior Worker setting', () => {
  assert.doesNotThrow(()=>compareLivePair(expected,observed));
  for (const change of [{activeWorker:expected.configured},{configured:worker.pin},{grant:api.pin},
    {worker:{...worker,pin:expected.configured}},{api:{...api,container:worker.container}},
    {worker:{...worker,image:api.image}},{api:{...api,pin:worker.pin}}]) {
    assert.throws(()=>compareLivePair(expected,{...observed,...change}));
  }
});
