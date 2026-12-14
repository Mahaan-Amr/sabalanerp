import assert from 'node:assert/strict';
import test from 'node:test';
import {canonicalPreviewMounts,previewIncarnationEvidence} from '../../deploy/scripts/erp-blue-green-preview.mjs';

const bind = {Type:'bind',Destination:'/run/deployment-secrets/example',Source:'/private/qa/config/example',
  Mode:'ro',RW:false,Propagation:'rprivate'};
const volume = {Type:'volume',Name:'sabalanerp_backend_storage_example',Destination:'/app/storage/example',
  Source:'/var/lib/docker/volumes/sabalanerp_backend_storage_example/_data',Driver:'local',Mode:'rw',RW:true,Propagation:''};
const tmpfs = {Type:'tmpfs',Destination:'/tmp',Source:'',Mode:'',RW:true,Propagation:''};

test('repeated Docker inspections compare equal across mount permutations', () => {
  const snapshot = [bind,volume,tmpfs];
  const canonical = canonicalPreviewMounts(snapshot);
  assert.deepEqual(canonical.map(mount => mount.Destination), [volume.Destination,bind.Destination,tmpfs.Destination]);
  assert.deepEqual(canonical,canonicalPreviewMounts([tmpfs,volume,bind]));
  assert.deepEqual(canonical,canonicalPreviewMounts([volume,tmpfs,bind]));
  assert.deepEqual(snapshot,[bind,volume,tmpfs]);
});

test('mount identity binds membership, source and options and refuses duplicate destinations', () => {
  const snapshot = canonicalPreviewMounts([bind,volume,tmpfs]);
  assert.notDeepEqual(snapshot,canonicalPreviewMounts([bind,volume]));
  assert.notDeepEqual(snapshot,canonicalPreviewMounts([bind,volume,tmpfs,{...tmpfs,Destination:'/run/extra'}]));
  for (const change of [
    {Source:'/private/qa/substitute'}, {Destination:'/run/another'}, {Type:'volume'},
    {Mode:'rw'}, {RW:true}, {Propagation:'rshared'},
  ]) {
    assert.notDeepEqual(snapshot,canonicalPreviewMounts([tmpfs,volume,{...bind,...change}]));
  }
  for (const change of [{Name:'other'},{Driver:'other'}]) {
    assert.notDeepEqual(snapshot,canonicalPreviewMounts([tmpfs,{...volume,...change},bind]));
  }
  for (const malformed of [[bind,bind],[bind,{...bind,Source:'/private/qa/substitute'}],[{...bind,RW:null}],[{...bind,Destination:'relative'}]]) {
    assert.throws(() => canonicalPreviewMounts(malformed),/ERP_PREVIEW_MOUNT_IDENTITY_UNPROVEN/);
  }
});

test('the immutable preview evidence keeps its existing fields and omits private mount sources and options', () => {
  const identity = {id:'container-id',image:'image-id',pid:42,pidNamespace:'pid:[123]',startedAt:'2026-12-14T20:00:00Z',
    restartCount:0,mounts:canonicalPreviewMounts([bind,volume])};
  assert.deepEqual(JSON.parse(JSON.stringify(previewIncarnationEvidence(identity))), {
    id:identity.id,image:identity.image,pid:identity.pid,pidNamespace:identity.pidNamespace,startedAt:identity.startedAt,restartCount:0,
    mounts:[
      {type:volume.Type,name:volume.Name,destination:volume.Destination},
      {type:bind.Type,destination:bind.Destination},
    ],
  });
});
