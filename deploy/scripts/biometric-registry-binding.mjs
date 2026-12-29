import { isDeepStrictEqual } from 'node:util';
import { posix as path } from 'node:path';

export const registrySource = '/var/lib/sabalanerp/biometric-registry';
export const registryTarget = '/run/sabalan-biometric-registry';
const setting = 'BIOMETRIC_WORKSTATION_REGISTRY_DIR';
const baseSetting = 'BIOMETRIC_WORKSTATIONS_JSON';

function requireSafe(condition) {
  if (!condition) throw new Error('Biometric registry binding rejected');
}

export function biometricBinding() {
  return {
    environment: { [setting]: registryTarget },
    mount: { type: 'bind', source: registrySource, target: registryTarget, read_only: true,
      bind: { create_host_path: false, propagation: 'rprivate' } },
  };
}

function overlaps(a, b) {
  requireSafe(typeof a === 'string' && path.isAbsolute(a) && path.resolve(a) === a);
  return a === '/' || a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
}

// Pass the independently inventoried immutable container IDs, including stopped rollback APIs.
export function verifyBiometricFleet(registry, base, expectedIds, rows) {
  const remaining = new Set(expectedIds);
  requireSafe(remaining.size > 0 && remaining.size === expectedIds.length);
  for (const row of rows) {
    requireSafe(/^[a-f0-9]{64}$/.test(row.Id) && remaining.delete(row.Id));
    requireSafe(row.HostConfig.Privileged === false &&
      !(row.HostConfig.CapAdd ?? []).some(cap => /^(?:ALL|(?:CAP_)?SYS_ADMIN)$/i.test(cap)));
    const value = name => {
      const entries = row.Config.Env.filter(line => line.startsWith(name + '='));
      requireSafe(entries.length === 1);
      return entries[0].slice(name.length + 1);
    };
    requireSafe(value(setting) === registryTarget &&
      isDeepStrictEqual(registry.parseRegistryBase(value(baseSetting)), base));
    const matches = row.Mounts.filter(m => overlaps(m.Destination, registryTarget) ||
      (m.Type !== 'tmpfs' && overlaps(m.Source, registrySource)));
    const [mount] = matches;
    requireSafe(matches.length === 1 && mount.Type === 'bind' && mount.Source === registrySource &&
      mount.Destination === registryTarget && mount.RW === false && mount.Propagation === 'rprivate');
  }
  requireSafe(remaining.size === 0);
}
