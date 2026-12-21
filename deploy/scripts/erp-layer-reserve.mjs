import assert from 'node:assert/strict';

// Only for the containerd overlay snapshotter with live pins under the deployment lock.
// Even when a prefix is mounted, reserve the entire compressed import and load workspace.
export function reserveForQualifiedInstall(selected, layers, mountedChains) {
  const {rootfsDiffIds,archiveBytes} = selected.archiveGraph;
  assert.deepEqual(layers.map(row=>row.diffId),rootfsDiffIds);
  assert.ok(layers.every(row=>Number.isSafeInteger(row.bytes) && row.bytes>0));
  assert.equal(layers.reduce((sum,row)=>sum+row.bytes,0),selected.uncompressedBytes);
  let shared = 0;
  for (const chain of mountedChains) {
    let count = 0;
    while (count < rootfsDiffIds.length && chain[count] === rootfsDiffIds[count]) count++;
    shared = Math.max(shared,count);
  }
  const expanded = layers.slice(shared).reduce((sum,row)=>sum+row.bytes,0);
  return {installArchiveBytes:archiveBytes,uncompressedBytes:expanded};
}
