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
