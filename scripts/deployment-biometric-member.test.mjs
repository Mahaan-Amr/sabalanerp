import {test} from 'node:test';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';

const sha = bytes=>createHash('sha256').update(bytes).digest('hex');
const digest = value=>/^[a-f0-9]{64}$/.test(value);
const program = fs.readFileSync(new URL('../deploy/scripts/erp_worker_custody.py',import.meta.url),'utf8')
  .split('WORKER = r"""')[1].split('"""')[0];
const measure = runInNewContext(program.slice(program.indexOf('function registryMeasurement'),program.indexOf('async function main'))+
  '\nregistryMeasurement',{Buffer,digest,sha,check:assert.ok});
const binding = {deploymentId:'deploy-live',actor:'controller',operationId:sha('operation'),releaseId:'live',
  action:'initialize',previous:null,phase:'initial'};
const snapshot = {schema:'sabalan-biometric-registry/v1',base:{PC02:{key:'fixture-secret'}},entries:{}};
const bytes = (header,obj)=>Buffer.from(JSON.stringify(header)+'\n'+JSON.stringify(obj));

test('independent initial member projection returns only two authenticated digests',()=>{
  const expected = sha(JSON.stringify(snapshot));
  const result = measure(bytes(binding,snapshot),expected);
  assert.equal(result.toString('ascii'),sha(JSON.stringify(binding))+expected);
  assert.ok(!result.includes('fixture-secret'));
});

test('registry custody refuses substitution, a nonempty first generation or any other operation',()=>{
  for (const [header,member] of [[{...binding,action:'checkpoint'},snapshot],[{...binding,previous:sha('old')},snapshot],
    [binding,{...snapshot,base:{}}],[binding,{...snapshot,entries:{PC03:{}}}],[binding,{...snapshot,extra:true}]])
    assert.throws(()=>measure(bytes(header,member),sha(JSON.stringify(member))));
  assert.throws(()=>measure(bytes(binding,snapshot),sha('other')));
});
