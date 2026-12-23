import fs from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

// Only for the containerd overlay snapshotter with live pins under the deployment lock.
// Keep the full load workspace even if a mounted image pins compressed blobs.
export function reserveForQualifiedInstall(selected, layers, mountedChains, content) {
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
  if (!content) return {installArchiveBytes:archiveBytes,uncompressedBytes:expanded};
  let installArchiveBytes = archiveBytes;
  const seen = new Set();
  for (const {digest,compressed} of layers) {
    assert.match(digest,/^sha256:[a-f0-9]{64}$/);
    assert.ok(Number.isSafeInteger(compressed) && compressed>0);
    if (!seen.has(digest) && content.get(digest)===compressed) installArchiveBytes-=compressed;
    seen.add(digest);
  }
  assert.ok(installArchiveBytes>0);
  return {installArchiveBytes,uncompressedBytes:expanded,loadWorkspaceBytes:archiveBytes};
}

// Read only content addressed by actual running ERP image indexes. Unknown
// layouts, missing descriptors and non-OCI stores receive no credit.
export async function mountedContent(indexes, requested) {
  const root = '/var/lib/containerd/io.containerd.content.v1.content/blobs/sha256';
  const content = new Map();
  if (!fs.existsSync(root) || fs.realpathSync(root)!==root) return content;
  async function verified(digest, size, metadata) {
    assert.match(digest,/^sha256:[0-9a-f]{64}$/);
    const file = root + '/' + digest.slice(7);
    const stat = fs.lstatSync(file,{throwIfNoEntry:false});
    if (!stat) return null;
    assert.ok(stat.isFile() && stat.uid===0 && !(stat.mode&0o022) && stat.size===size);
    if (metadata) assert.ok(size<=1024**2);
    const hash = createHash('sha256');
    const parts = [];
    for await (const chunk of fs.createReadStream(file,{flags:fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW})) {
      hash.update(chunk);
      if (metadata) parts.push(chunk);
    }
    assert.equal('sha256:'+hash.digest('hex'),digest);
    return metadata ? JSON.parse(Buffer.concat(parts)) : true;
  }
  for (const {digest,size} of indexes) {
    const index = await verified(digest,size,true);
    if (index?.manifests?.length!==1) continue;
    const [platform] = index.manifests;
    const manifest = await verified(platform.digest,platform.size,true);
    for (const layer of manifest?.layers??[]) {
      if (requested.has(layer.digest) && !content.has(layer.digest)
        && await verified(layer.digest,layer.size,false)) content.set(layer.digest,layer.size);
    }
  }
  return content;
}
