import test from 'node:test';
import assert from 'node:assert/strict';
import { reserveForQualifiedInstall } from '../../deploy/scripts/erp-layer-reserve.mjs';

const hash = n => 'sha256:' + String(n).padStart(64,'0');
const selected = {archiveGraph:{archiveBytes:10000,rootfsDiffIds:[1,2,3].map(hash)},uncompressedBytes:600};
const layers = [1,2,3].map(n=>({diffId:hash(n),bytes:100*n}));

test('only the uninterrupted running snapshot chain saves expansion space',()=>{
  assert.deepEqual(reserveForQualifiedInstall(selected,layers,[[1,4,3].map(hash)]),
    {installArchiveBytes:10000,uncompressedBytes:500});
});

test('rejects understated or reordered layer measurements before granting credit',()=>{
  const plan = rows=>reserveForQualifiedInstall(selected,rows,[[1,2,3].map(hash)]);
  assert.throws(()=>plan(layers.map(row=>({...row,bytes:1}))));
  assert.throws(()=>plan([...layers].reverse()));
  assert.throws(()=>plan(layers.map((row,i)=>({...row,bytes:[-100,400,300][i]}))));
});

test('credits only measured content retained by a running image and never reduces load workspace',()=>{
  const measured=layers.map((layer,i)=>({...layer,digest:hash(i+10),compressed:10}));
  const content=new Map([[hash(10),10],[hash(11),11]]);
  assert.deepEqual(reserveForQualifiedInstall(selected,measured,[],content),
    {installArchiveBytes:9990,uncompressedBytes:600,loadWorkspaceBytes:10000});
});
