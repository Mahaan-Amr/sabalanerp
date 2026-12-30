import {nativeApiSlotBind} from './erp-api-carrier.mjs';
import {isDeepStrictEqual as same} from 'node:util';
import {registrySource, registryTarget} from './biometric-registry-binding.mjs';
import {withRetainedApiStaging} from './erp-retained-api-staging.mjs';

const setting = 'BIOMETRIC_WORKSTATION_REGISTRY_DIR';
const failure = () => new Error('ERP_RETAINED_API_ROLLBACK_UNPROVEN');
function check(ok) { if (!ok) throw failure(); }

function rollbackBytes(staged, row) {
  const graph = JSON.parse(staged.toString('utf8'));
  const name = row.Config.Labels['com.docker.compose.service'];
  check(graph.name === 'sabalanerp' && same(Object.keys(graph.services), [name]));
  const service = graph.services[name];
  check(service.image === row.Image && service.pull_policy === 'never' && service.restart === 'no');
  const {environment, volumes} = service;
  check(Object.hasOwn(environment, setting) && environment[setting] === registryTarget);
  delete environment[setting];

  // Compare the Compose representation, including literal dollars and empty
  // values. Never reconstruct the API environment from the current Worker.
  const entries = row.Config.Env.map(line => {
    const split = line.indexOf('=');
    check(split > 0 && line.slice(0,split) !== setting);
    return [line.slice(0,split), line.slice(split+1).replaceAll('$', () => '$$')];
  });
  const expected = Object.fromEntries(entries);
  check(Object.keys(expected).length === entries.length && same(environment, expected));

  const matches = volumes.filter(m => m.target === registryTarget || m.source === registrySource);
  check(same(matches, [{type:'bind',source:registrySource,target:registryTarget,read_only:true,
    bind:{create_host_path:false,propagation:'rprivate'}}]));
  volumes.splice(volumes.indexOf(matches[0]), 1);

  // Staging already checked the authenticated mount hash, including Docker
  // Mode. Reconcile each projected target with the same stopped inspect.
  const remaining = new Map(row.Mounts.map(m => [m.Destination,m]));
  check(remaining.size === row.Mounts.length && volumes.length === remaining.size);
  const external = {};
  for (const mount of volumes) {
    const target = mount.target;
    const old = remaining.get(target);
    check(remaining.delete(target) && target !== registryTarget && old.Source !== registrySource);
    if (old.Type === 'volume') {
      check(same(mount, {type:'volume',source:old.Name,target,read_only:!old.RW,volume:{nocopy:true}}));
      external[old.Name] = {external:true,name:old.Name};
    } else {
      check(old.Type === 'bind' && (old.Propagation === 'rprivate' || nativeApiSlotBind(old,name)) &&
        same(mount, {type:'bind',source:old.Source,target,read_only:!old.RW,bind:{create_host_path:false}}));
    }
  }
  check(!remaining.size && same(graph.volumes, external));
  return Buffer.from(JSON.stringify(graph));
}

// Private preparation inside the pre-enrollment installation owner only.
// The owner supplies the same stopped predecessor and live ownership check
// as staging. No restore, startup, rebind or post-enrollment authority.
export async function withRetainedApiRollback(input, consume) {
  try {
    check(typeof consume === 'function');
    const {row, assertOwnership} = input;
    // Staging brackets this entire callback with the owner's live check and
    // clears its own buffer even if validation or the consumer fails.
    await withRetainedApiStaging({...input, row, assertOwnership}, async staged => {
      const bytes = rollbackBytes(staged, row);
      try {
        check(await consume(bytes) === undefined);
      } finally {
        bytes.fill(0);
      }
    });
  } catch {
    throw failure();
  }
}
