import { createHash } from 'node:crypto';
import { posix as path } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { nativeApiSlotBind } from './erp-api-carrier.mjs';
import { registrySource, registryTarget } from './biometric-registry-binding.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const workerVolumes = new Map([
  ['/app/uploads', 'backend_uploads'],
  ['/app/storage/recovery', 'backend_recovery'],
  ['/app/recovery-coordination', 'recovery_coordination'],
  ...['contracts', 'hr-hiring', 'accounting-contracts', 'dispatch-documents', 'support-tickets', 'performance-exports']
    .map(folder => ['/app/storage/' + folder, 'backend_storage_' + folder.replaceAll('-', '_')]),
]);
const legacyReadOnlyTargets = new Set([
  '/run/sabalan-runtime',
  '/run/deployment-secrets/partner-release-trust-public.der',
  '/run/deployment-secrets/system-recovery-owner-public.pem',
]);
const socket = '/run/sabalan-postgres';

function check(ok) {
  if (!ok) throw new Error('ERP_LEGACY_ENGINE_STORAGE_UNPROVEN');
}

function absolute(value) {
  return typeof value === 'string' && value.startsWith('/') && value !== '/' &&
    !/[\0\r\n:]/.test(value) && path.resolve(value) === value;
}

// Only inside the verified restore callback. The inventory digest cannot
// supply the member tuples or attest current Engine volume existence.
// The owner must pin the volume observations through submission and check
// verifyLegacyCreated afterwards. NoCopy alone cannot prevent volume creation.
export function legacyEngineStorage(graph, service, old, evidence = undefined) {
  const worker = service === 'backend';
  check(old.service === service && (worker || /^backend-api-[a-f0-9]{48}$/.test(service)) &&
    graph.name === 'sabalanerp' && same(Object.keys(graph.services), [service]));
  const spec = graph.services[service];
  check(spec.image === old.image && spec.restart === 'no' && spec.pull_policy === 'never' &&
    !Object.hasOwn(spec.environment, 'BIOMETRIC_WORKSTATION_REGISTRY_DIR') &&
    Array.isArray(spec.volumes) && spec.volumes.length === 13);
  check(Array.isArray(evidence?.mounts) && Array.isArray(evidence.volumes) &&
    evidence.mounts.length === spec.volumes.length &&
    hash(evidence.mounts.map(tuple => hash(tuple)).sort()) === old.mountsSha256);
  const remaining = new Map();
  for (const tuple of evidence.mounts) {
    check(Array.isArray(tuple) && tuple.length === 7 && !remaining.has(tuple[3]));
    remaining.set(tuple[3], tuple);
  }
  const live = new Map(evidence.volumes.map(row => [row.Name, row]));
  check(live.size === evidence.volumes.length);
  const external = {};
  const Binds = [];
  const Mounts = [];
  let slotSeen = false;
  for (const item of spec.volumes) {
    const {type, source, target, read_only: readOnly} = item;
    check(absolute(target) && target !== registryTarget && remaining.has(target));
    const [Type, Name, Source, Destination, RW, Mode, Propagation] = remaining.get(target);
    remaining.delete(target);
    check(Type === type && typeof RW === 'boolean' && readOnly === !RW && absolute(Source));
    if (Type === 'volume') {
      check(typeof Name === 'string' && (worker
        ? workerVolumes.has(target) && source === workerVolumes.get(target) && Name === 'sabalanerp_' + source
        : source === Name && /^sabalanerp_(?:backend_(?:uploads|storage_[a-z_]+)|recovery_coordination)$/.test(Name)) &&
        Source === '/var/lib/docker/volumes/' + Name + '/_data' && Propagation === '');
      const row = live.get(Name);
      check(live.delete(Name) && row.Driver === 'local' && row.Scope === 'local' &&
        row.Mountpoint === Source && (row.Options === null || same(row.Options, {})));
      external[source] = {external:true, name:Name};
      if (worker) {
        check(RW && Mode === 'rw' && same(item, {type, source, target, read_only:false}));
        Binds.push(Name + ':' + target + ':rw');
      } else {
        check(Mode === 'z' && same(item, {type, source, target, read_only:readOnly, volume:{nocopy:true}}));
        Mounts.push({Type, Source:Name, Target:target, ReadOnly:readOnly, VolumeOptions:{NoCopy:true}});
      }
      continue;
    }
    check(Type === 'bind' && Name === null && Source !== registrySource &&
      !Source.startsWith(registrySource + '/') && !registrySource.startsWith(Source + '/') &&
      source === (worker ? Source.replaceAll('$', () => '$$') : Source));
    const bind = {create_host_path:false};
    if (worker && item.bind?.propagation === 'rprivate') bind.propagation = 'rprivate';
    check(same(item, {type, source, target, read_only:readOnly, bind}));
    // Only the pinned Worker tuple may encode its read-only flag in Mode.
    // Keep the original tuple intact for the owner's post-create comparison.
    if (worker) check(legacyReadOnlyTargets.has(target) || (target === socket && Source === socket));
    const legacyReadOnly = worker && legacyReadOnlyTargets.has(target) &&
      Mode === 'ro' && RW === false && Propagation === 'rprivate';
    const slot = !worker && nativeApiSlotBind({Type, Source, Destination, RW, Mode, Propagation}, service);
    check((Mode === '' || legacyReadOnly) && (!worker || !RW) && (Propagation === 'rprivate' || slot));
    slotSeen ||= slot;
    Mounts.push({Type, Source, Target:target, ReadOnly:readOnly,
      // Match the native slot's implicit rslave under the Engine root.
      BindOptions:slot ? {CreateMountpoint:false} : {CreateMountpoint:false, Propagation}});
  }
  check(!remaining.size && !live.size && same(graph.volumes, external) &&
    (worker ? Binds.length === workerVolumes.size : slotSeen));
  return {Binds, Mounts};
}
