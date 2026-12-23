import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nativeArtifactCommand} from '../../deploy/scripts/qualified-erp-artifacts.mjs';

test('native preparation binds the remote operator to the full revision and rejects alternate actions',()=>{
  const commit='a'.repeat(40);
  const args=nativeArtifactCommand('production',commit,'native-preflight',['abc']);
  assert.ok(args.at(-1).includes('/operator-'+commit));
  assert.ok(args.at(-1).includes('flock -xn 9'));
  for (const [host,rev,mode,arg] of [['-oProxyCommand=x',commit,'native-preflight','abc'],['production',commit.slice(0,7),'native-preflight','abc'],
    ['production',commit,'receive','abc'],['production',commit,'native-stage','a;id']]) {
    assert.throws(()=>nativeArtifactCommand(host,rev,mode,[arg]));
  }
});
