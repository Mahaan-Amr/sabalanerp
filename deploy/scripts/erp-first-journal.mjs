// Run from the reviewed operator tree on the native host. The only writable
// routing store is an unmounted fresh directory. It has no production reader.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {BrowserRoutingStore,BrowserRoutingPublicationLock} from './browser-routing-store.mjs';
import {erpApiSlot,BROWSER_SUPPORT_MS,compileBrowserRoutingRegistry,selectBrowserRelease} from './browser-release-routing.mjs';
import {compileApiRoutingRegistry,selectApiRelease} from './api-release-routing.mjs';

export async function witnessFirstJournal({blue,green,binding,candidate=binding}) {
  assert.equal(process.getuid(),0);
  assert.equal(fs.realpathSync('/run'),'/run');
  assert.equal(binding.slotId,'backend_single');
  assert.equal(blue.slotId,'frontend_blue');
  assert.notEqual(blue.id,green.id);
  if(candidate!==binding) {
    assert.equal(candidate.slotId,erpApiSlot(green.id));
    assert.notEqual(candidate.image,binding.image);
  }
  const state='/opt/sabalanerp/.deploy-state';
  const file=state+'/deployment.lock';
  const assertOwner=()=>{
    const fd=fs.fstatSync(9,{bigint:true});
    const named=fs.lstatSync(file,{bigint:true});
    assert.ok(fd.isFile() && fd.uid===0n && fd.nlink===1n && !(fd.mode & 0o022n)
      && named.dev===fd.dev && named.ino===fd.ino && fs.realpathSync(file)===file);
    assert.ok(fs.readFileSync('/proc/self/fdinfo/9','utf8').split('\n').some(line=>
      /^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+/.test(line) && line.endsWith(':'+fd.ino+' 0 EOF')));
    assert.equal(fs.lstatSync(state+'/erp-blue-green',{throwIfNoEntry:false}),undefined);
  };
  assertOwner();
  const scratch=fs.mkdtempSync('/run/sabalan-private-routing-');
  const directory=path.join(scratch,'history');
  const lock=path.join(scratch,'publication.lock');
  let fd;
  try {
    fs.mkdirSync(directory,{mode:0o700});
    fd=fs.openSync(lock,'wx+',0o600);
    assert.equal(spawnSync('/usr/bin/flock',['-nx','3'],{stdio:['ignore','ignore','ignore',fd]}).status,0);
    const stat=fs.fstatSync(fd,{bigint:true});
    const publicationLock=new BrowserRoutingPublicationLock({file:lock,descriptor:fd,
      identity:{ownerUid:0,device:String(stat.dev),inode:String(stat.ino)}});
    const open=()=>new BrowserRoutingStore({directory,publicationLock,assertReleaseOwnership:assertOwner});
    const read=async (generation,expected,current,options)=>{
      const head=await new BrowserRoutingStore({directory}).readPublication(options);
      assert.equal(head.generation,generation);
      const ui=compileBrowserRoutingRegistry(head.registry);
      assert.equal(selectBrowserRelease(ui,{application:'erp'}).buildId,current);
      const api=compileApiRoutingRegistry(head.registry,{format:'sabalan-api-routing/v1',generation,
        browserRegistryIdentity:head.registryIdentity,bindings:head.registry.apiBindings});
      assert.equal(head.registry.builds.length,expected.length);
      for(const b of expected) {
        const owner=selectApiRelease(api,b.id);
        const target=b.id===green.id?candidate:binding;
        assert.equal(owner.image,target.image);
        assert.equal(owner.manifestSha256,target.manifestSha256);
        assert.equal(owner.slotId,target.slotId);
        assert.equal(owner.browserManifestSha256,b.manifestSha256);
        const live=selectBrowserRelease(ui,{application:'erp',deploymentId:b.id});
        assert.equal(live.image,b.image);
        if(b.id!==current) {
          const retained=head.registry.builds.find(x=>x.id===b.id);
          assert.ok(Date.parse(retained.supportUntil)-Date.parse(retained.retiredAt)>=BROWSER_SUPPORT_MS);
        }
      }
      return head;
    };
    await open().bootstrapErpFrontend({...blue,retiredAt:null,supportUntil:null},binding);
    const a=await read(1,[blue],blue.id);
    // Drop the reply. A new reader must locate exactly one transition before return.
    await open().promoteErpFrontend({...green,retiredAt:null,supportUntil:null},candidate,a.publicationSha256);
    const b=await read(2,[blue,green],green.id);
    assert.equal(b.rollbackBuildId,blue.id);
    await open().rollbackErpFrontend(b.publicationSha256);
    const c=await read(3,[blue,green],blue.id,{expectedRollbackFrom:b.publicationSha256});
    // A stale return after reply loss must not append a fourth generation.
    await assert.rejects(open().rollbackErpFrontend(b.publicationSha256),/BROWSER_ROUTING_PREDECESSOR_CHANGED/);
    const again=await read(3,[blue,green],blue.id,{expectedRollbackFrom:b.publicationSha256});
    assert.equal(again.publicationSha256,c.publicationSha256);
    assert.deepEqual(b.registry.apiBindings,c.registry.apiBindings);
    assert.deepEqual(a.registry.builds[0],c.registry.builds[0]);
    assertOwner();
    return {format:'sabalan-private-routing-history/v1',productionAdmission:false,
      pairedApi:candidate!==binding,staleReturnRejected:true,heads:[a,b,c].map(row=>row.publicationSha256),defaultBuilds:[a,b,c].map(row=>row.registry.current.erp)};
  } finally {
    if(fd!==undefined) fs.closeSync(fd);
    fs.rmSync(scratch,{recursive:true});
  }
}
