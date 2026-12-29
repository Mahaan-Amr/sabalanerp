import { lstatSync } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { isDeepStrictEqual } from 'node:util';
import { posix as path } from 'node:path';
import { readBack, snapshot } from './biometric-registry-checkpoint.mjs';

export const registrySource = '/var/lib/sabalanerp/biometric-registry';
export const registryTarget = '/run/sabalan-biometric-registry';
const setting = 'BIOMETRIC_WORKSTATION_REGISTRY_DIR';
const baseSetting = 'BIOMETRIC_WORKSTATIONS_JSON';

function requireSafe(condition) {
  if (!condition) throw new Error('Biometric registry binding rejected');
}

const admission = new AsyncLocalStorage();

function authorized(image) {
  const grant = admission.getStore();
  requireSafe(grant?.live && Date.now() < grant.expiresAt && grant.images.has(image));
  return grant;
}

function biometricBinding(image) {
  authorized(image);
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
    requireSafe(!row.Config.Env.some(line => line.startsWith('ERP_API_QA_SHA256=')));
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

async function checkFleet(lease, grant) {
  const {expectedIds, rows} = await lease.inspectFleet();
  verifyBiometricFleet(grant.registry, grant.base, expectedIds, rows);
  for (const row of rows) requireSafe(grant.images.has(row.Image));
}

async function checkRecovery(lease, registry, base, reference) {
  requireSafe(typeof reference === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(reference));
  const live = registry.readRegistry(registrySource, base, true);
  const bytes = await readBack(lease, reference);
  const saved = JSON.parse(bytes.toString('utf8'));
  requireSafe(snapshot(saved.base, saved.entries).equals(bytes) &&
    isDeepStrictEqual(saved.base, base) && isDeepStrictEqual(saved.entries, live));
}

// Called only inside the protected controller's owning lease. The verifier authenticates
// the independent decision and its recovery evidence; no environment switch grants access.
export async function withBiometricCarriers(lease, registry, work) {
  requireSafe(process.platform === 'linux' && !admission.getStore());
  let grant;
  try {
    requireSafe(await lease.assertOwnership() === true);
    const proof = await lease.verifyBiometricAdmission();
    const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
    requireSafe(proof.format === 'sabalan-biometric-carriers/v1' && proof.target === 'production' &&
      proof.releaseId === lease.releaseId && proof.operationId === lease.operationId &&
      [proof.releaseId, proof.operationId].every(v => typeof v === 'string' && v.length > 0) &&
      [proof.encryptedBackup, proof.independentReadback, proof.restore, proof.independentAdmission].every(digest) &&
      Number.isSafeInteger(proof.expiresAt) && Date.now() < proof.expiresAt &&
      Array.isArray(proof.images) && proof.images.length > 0 &&
      proof.images.every(image => typeof image === 'string' && /^sha256:[a-f0-9]{64}$/.test(image)));
    const base = registry.parseRegistryBase(lease.baseJson);
    const reference = lease.recoveryReference;
    requireSafe(proof.recoveryReference === reference);
    if (reference === null) {
      requireSafe(await lease.assertFirstInstallation() === true);
      registry.readRegistry(registrySource, base);
      requireSafe(!lstatSync(registrySource + '/workstations.json', {throwIfNoEntry: false}));
    } else {
      await checkRecovery(lease, registry, base, reference);
    }
    grant = { live: true, registry, base, reference, expiresAt: proof.expiresAt,
      images: new Set(proof.images), composeImage: proof.compose?.image };
    if (reference !== null) await checkFleet(lease, grant);
    requireSafe(await lease.assertOwnership() === true && Date.now() < grant.expiresAt);
  } catch {
    throw new Error('Biometric carrier admission refused');
  }

  return admission.run(grant, async () => {
    try {
      const result = await work();
      try {
        const current = await lease.currentBiometricReference();
        requireSafe(grant.reference === null || current === grant.reference);
        await checkRecovery(lease, registry, grant.base, current);
        await checkFleet(lease, grant);
        requireSafe(await lease.assertOwnership() === true && Date.now() < grant.expiresAt);
      } catch {
        throw new Error('Biometric carrier verification failed');
      }
      return result;
    } finally {
      // Detached async work must not retain permission after this operation returns.
      grant.live = false;
    }
  });
}

// Final in-memory overlay for docker-compose.prod.yml. No persistent opt-in file.
export function biometricProductionOverlay(image, effectiveBaseJson) {
  const {registry, base, composeImage} = authorized(image);
  requireSafe(composeImage === image && isDeepStrictEqual(registry.parseRegistryBase(effectiveBaseJson), base));
  const {environment, mount} = biometricBinding(image);
  return {services: {backend: {image, environment, volumes: [mount]}}};
}

export function assertBiometricCarrier(row, qa = false) {
  if (admission.getStore()) {
    requireSafe(!qa);
    const {registry, base} = authorized(row.Image);
    verifyBiometricFleet(registry, base, [row.Id], [row]);
    return;
  }
  requireSafe(!row.Config.Env.some(line => line.split('=', 1)[0] === setting));
  for (const mount of row.Mounts) {
    requireSafe(!overlaps(mount.Destination, registryTarget) &&
      (!mount.Source || !overlaps(mount.Source, registrySource)));
  }
}

export function biometricApiMount(image, qa) {
  if (!admission.getStore()) return null;
  requireSafe(!qa);
  return biometricBinding(image).mount;
}
