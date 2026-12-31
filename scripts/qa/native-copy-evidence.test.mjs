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
test('preserve the exact historical rolled-back row, including its original metadata',async()=>{
  const {checkHistoricalRollback}=await import('./native-copy-evidence.mjs');
  const pin='9ebd7c9cda5d63a3866550a4b2eb3f7797ed4f05d070b2c0722c720c00b9ca4a';
  checkHistoricalRollback([pin]);
  for(const rows of [[],[pin,pin],['0'.repeat(64)]])assert.throws(()=>checkHistoricalRollback(rows));
});
test('empty, swapped and unrelated recovery objects cannot identify a source',()=>{
  for (const data of [null,{},[],{independentRestoreVerified:true}])assert.throws(()=>checkNativeInputs(data,{}));
});

import {checkDatabaseBoundary} from './native-copy-evidence.mjs';
test('native target requires the original private database or its proved successor',()=>{
  const target={systemIdentifier:'7845678909876543210',oid:'16396',markerSha256:'a'.repeat(64)};
  const source={systemIdentifier:'7812345678987654321',oid:'987'};
  const before={...target,name:'sabalanerp',owner:'sabalanerp',local:true,version:'15.16',locale:'en_US.utf8',admitted:true};
  const after={...before,oid:'26398'};
  checkDatabaseBoundary(target,source,before,false);
  checkDatabaseBoundary(target,source,after,true);
  for(const change of [{local:false},{oid:'1000'},{admitted:false},{name:'postgres'},{owner:'foreign'},
    {version:'15.15'},{markerSha256:'b'.repeat(64)},{systemIdentifier:source.systemIdentifier}])
    assert.throws(()=>checkDatabaseBoundary(target,source,{...before,...change},false));
  assert.throws(()=>checkDatabaseBoundary(target,target,before,false));
  assert.throws(()=>checkDatabaseBoundary(target,source,before,true));
  assert.throws(()=>checkDatabaseBoundary(target,source,{...after,oid:'0'},true));
});
