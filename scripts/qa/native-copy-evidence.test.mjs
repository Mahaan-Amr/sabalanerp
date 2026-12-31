import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {checkApplied,checkLedger,checkNativeInputs} from './native-copy-evidence.mjs';
const git=(...args)=>execFileSync('git',args,{maxBuffer:32*1024**2});
test('restore admits only the complete retained ledger, never the candidate',()=>{
  const root='backend/prisma/migrations/';
  const files=git('ls-tree','-r','--name-only','c7cc8358d',root).toString().trim().split('\n').filter(f=>f.endsWith('/migration.sql'));
  const objects=execFileSync('git',['cat-file','--batch'],{input:files.map(f=>'c7cc8358d:'+f+'\n').join(''),maxBuffer:32*1024**2});
  let start=0;
  const rows=files.map(f=>{
    const end=objects.indexOf(10,start);
    const n=Number(objects.subarray(start,end).toString().split(' ')[2]);
    start=end+1+n+1;
    return [f.split('/').at(-2),objects.subarray(end+1,start-1)];
  });
  const applied=rows.map(([name,data])=>({name,checksum:createHash('sha256').update(data).digest('hex'),finished:true,rolledBack:false}));
  assert.equal(checkLedger(rows),checkApplied(applied));
  for(const change of [{finished:false},{rolledBack:true},{checksum:'0'.repeat(64)}]){
    assert.throws(()=>checkApplied([{...applied[0],...change},...applied.slice(1)]));
  }
  for(const changed of [rows.slice(1),[...rows,rows[0]],[...rows].reverse(),
    [[rows[0][0],Buffer.from('changed')],...rows.slice(1)]]){
    assert.throws(()=>checkLedger(changed));
  }
});
test('empty, swapped and unrelated recovery objects cannot identify a source',()=>{
  for (const data of [null,{},[],{independentRestoreVerified:true}])assert.throws(()=>checkNativeInputs(data,{}));
});
