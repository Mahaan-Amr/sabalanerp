import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { DeploymentStore } from './deploymentControl';
import { appendDeploymentHostJournal, validateDeploymentHostJournal } from './deploymentHostJournal';
import { biometricStorage, BiometricStorage, privateRegistryPath, registryDigest, requireRegistry, syncRegistryPath } from './biometricRegistryStorage';
import { parseRegistryBase, parseRegistrySnapshot, readRegistry } from './biometricWorkstationRegistry';

const actions = ['initialize', 'check', 'add', 'checkpoint', 'verify', 'restore', 'reconcile'];
const lock = '/opt/sabalanerp/.deploy-state/deployment.lock';
const registryDir = '/var/lib/sabalanerp/biometric-registry';
const id = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);

interface Owner extends BiometricStorage {
  store: Pick<DeploymentStore, 'findActive'>;
  deploymentId: string;
  deploymentReleaseId: string;
  leaseToken: string;
  actor: string;
  releaseId: string;
  operationId: string;
  action: string;
  workstationId?: string;
  baseJson: string;
  journalRoot: string;
  journalAnchor: string | null;
  sealPreparation(evidence: {
    journalAnchor: string; operationId: string; previous: string | null; reference: string;
  }): Promise<boolean>;
  assertControllerOwnership(): Promise<boolean>;
  assertFirstInstallation(): Promise<boolean>;
}

export function biometricHostIdentity() {
  const stat = fs.lstatSync(lock, { bigint: true });
  const held = fs.fstatSync(9, { bigint: true });
  requireRegistry(process.platform === 'linux' && process.geteuid!() === 0 &&
    fs.realpathSync(lock) === lock && stat.isFile() && stat.nlink === 1n && stat.uid === 0n &&
    (stat.mode & 0o022n) === 0n && stat.dev === held.dev && stat.ino === held.ino &&
    fs.readFileSync('/proc/self/fdinfo/9', 'utf8').split('\n').some(line =>
      /^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\d+\s+[0-9a-f]+:[0-9a-f]+:\d+\s+0\s+EOF$/.test(line) &&
      line.endsWith(':' + stat.ino + ' 0 EOF')));
  return stat.dev + ':' + stat.ino;
}

async function create(owner: Owner) {
  const { actor, operationId, releaseId, action, workstationId, deploymentId, journalRoot } = owner;
  requireRegistry(actions.includes(action) && [actor, operationId, releaseId, deploymentId].every(id) &&
    (['check', 'add'].includes(action) ? id(workstationId) : workstationId === undefined));
  const roots = [journalRoot, owner.localRoot, owner.remoteRoot, owner.memoryRoot, registryDir];
  for (const [i, root] of roots.entries()) {
    requireRegistry(root !== '/' && roots.slice(i + 1).every(other =>
      root !== other && !root.startsWith(other + '/') && !other.startsWith(root + '/')));
  }
  const identity = biometricHostIdentity();
  async function assertOwnership(): Promise<true> {
    requireRegistry(await owner.assertControllerOwnership() === true);
    const active = await owner.store.findActive();
    requireRegistry(active && active.deploymentId === deploymentId && active.releaseId === owner.deploymentReleaseId &&
      owner.leaseToken && active.leaseToken === owner.leaseToken && active.leaseExpiresAt.getTime() > Date.now() + 30000 &&
      !['COMPLETED', 'ABORTED', 'ROLLED_BACK', 'COMPLETED_WITH_NOTIFICATION_FAILURE'].includes(active.phase) &&
      biometricHostIdentity() === identity);
    return true;
  }
  await assertOwnership();
  const storage = biometricStorage(owner, assertOwnership);
  const journal = path.join(journalRoot, 'biometric-registry.jsonl');
  await privateRegistryPath(journalRoot, true);
  const exists = fs.lstatSync(journal, { throwIfNoEntry: false });
  if (exists) {
    await privateRegistryPath(journal);
    requireRegistry((await fs.promises.readFile(journal, 'utf8')).endsWith('\n'));
  }
  const entries = await validateDeploymentHostJournal(journal);
  if (owner.journalAnchor === null) {
    requireRegistry(!exists && action === 'initialize' && await owner.assertFirstInstallation() === true);
  } else {
    requireRegistry(registryDigest(owner.journalAnchor) && entries.some(e => e.hash === owner.journalAnchor));
  }
  let head: string | null = entries.at(-1)?.hash ?? null;
  let committed: string | null = null;
  let generation = 0;
  function commit(ref: string) {
    if (ref !== committed) generation++;
    committed = ref;
  }
  let pending: { sequence: number; operationId: string; reference: string; previous: string | null } | undefined;
  const bindings = new Map<string, Record<string, unknown>>();
  for (const entry of entries) {
    const d = entry.details;
    requireRegistry(entry.phase === 'BIOMETRIC_REGISTRY' && d && d.operationId !== operationId &&
      id(d.operationId) && id(d.actor) && id(d.releaseId) && actions.includes(String(d.action)));
    requireRegistry(['started', 'stored', 'protected', 'prepared', 'completed', 'blocked',
      'reconcile', 'resolved', 'unpublished'].includes(entry.event));
    if (entry.event === 'stored') {
      requireRegistry(registryDigest(d.reference) && d.previous === committed && !bindings.has(d.reference));
      bindings.set(d.reference, { deploymentId: entry.deploymentId, ...d });
    }
    if (entry.event === 'prepared') {
      requireRegistry(!pending && registryDigest(d.reference) && bindings.has(d.reference) && d.previous === committed);
      const binding = bindings.get(d.reference)!;
      requireRegistry((d.action === 'restore' && d.reference === committed) ||
        (binding.operationId === d.operationId && ((d.action === 'add' && binding.phase === 'proposed') ||
          (d.action === 'initialize' && binding.phase === 'initial' && committed === null))));
      pending = { sequence: entry.sequence, operationId: String(d.operationId), reference: d.reference, previous: committed };
    }
    if (entry.event === 'completed' || entry.event === 'resolved' || entry.event === 'unpublished') {
      if (pending) {
        requireRegistry(d.reference === pending.reference && (entry.event === 'completed'
          ? d.operationId === pending.operationId : d.interrupted === pending.operationId));
        if (entry.event !== 'unpublished') commit(pending.reference);
        pending = undefined;
      } else requireRegistry(entry.event === 'completed' && ['check', 'checkpoint', 'verify'].includes(String(d.action)));
    }
  }
  requireRegistry(Boolean(pending) === (action === 'reconcile'));
  const recoveryReference = committed;
  requireRegistry(action === 'reconcile' || (action === 'initialize') === (committed === null));
  const details = { actor, operationId, releaseId, action, ...(workstationId ? { workstationId } : {}), previous: committed };
  async function append(event: string, extra: Record<string, unknown> = {}) {
    await assertOwnership();
    if (head) await privateRegistryPath(journal);
    const before = await validateDeploymentHostJournal(journal);
    requireRegistry((before.at(-1)?.hash ?? null) === head);
    const entry = await appendDeploymentHostJournal(journal, {
      deploymentId, phase: 'BIOMETRIC_REGISTRY', event, details: { ...details, ...extra },
    });
    requireRegistry(entry.previousHash === head);
    await syncRegistryPath(journalRoot);
    head = entry.hash;
  }
  async function open(ref: string, independent: boolean) {
    const expected = bindings.get(ref);
    requireRegistry(expected);
    const { binding, bytes } = await storage.open(ref, independent);
    requireRegistry(isDeepStrictEqual({ ...binding, reference: ref }, expected));
    return bytes;
  }

  let state = 'new';
  let prepared: string | undefined;
  const verified = new Set<string>();
  async function saveEncrypted(phase: string, bytes: Buffer) {
    requireRegistry((phase === 'current' && state === 'started' && ['add', 'checkpoint'].includes(action)) ||
      (phase === 'proposed' && state === 'protected' && action === 'add') ||
      (phase === 'initial' && state === 'started' && action === 'initialize' && committed === null));
    const binding = { deploymentId, ...details, phase };
    const reference = await storage.save(binding, bytes);
    await append('stored', { phase, reference });
    bindings.set(reference, { ...binding, reference });
    requireRegistry((await open(reference, false)).equals(bytes) && (await open(reference, true)).equals(bytes));
    verified.add(reference);
    return reference;
  }

  async function audit(event: Record<string, unknown>) {
    const { result, reference } = event;
    requireRegistry(action !== 'reconcile' && event.actor === actor && event.operationId === operationId &&
      event.releaseId === releaseId && event.action === action && event.workstationId === workstationId &&
      (reference === undefined || registryDigest(reference)));
    switch (result) {
      case 'started': requireRegistry(state === 'new'); break;
      case 'protected': requireRegistry(action === 'add' && state === 'started' && verified.has(String(reference))); break;
      case 'prepared':
        requireRegistry(registryDigest(reference) && (
          (action === 'restore' && state === 'started' && reference === committed) ||
          (action === 'add' && state === 'protected' && verified.has(reference) && bindings.get(reference)?.['phase'] === 'proposed') ||
          (action === 'initialize' && state === 'started' && verified.has(reference))));
        prepared = reference;
        break;
      case 'completed':
        requireRegistry(prepared ? state === 'prepared' && reference === prepared : state === 'started' &&
          ((action === 'check' && reference === undefined) || (action === 'verify' && reference === committed) ||
          (action === 'checkpoint' && verified.has(String(reference)))));
        break;
      case 'blocked': case 'reconcile': requireRegistry(state !== 'completed'); break;
      default: throw new Error('Invalid registry event');
    }
    await append(result, reference ? { reference } : {});
    if (result === 'prepared') {
      requireRegistry(prepared && head && await owner.sealPreparation({
        journalAnchor: head, operationId, previous: committed, reference: prepared,
      }) === true);
      await assertOwnership();
    }
    state = result;
    if (result === 'completed' && prepared) commit(prepared);
    return true;
  }

  // Resolve only the outcome of an already journaled rename. Never republish credentials here.
  async function reconcile() {
    requireRegistry(pending && action === 'reconcile' && state === 'new');
    const interrupted = pending.operationId;
    await append('started', { interrupted });
    const base = parseRegistryBase(owner.baseJson);
    const matches = async (ref: string) => {
      const local = await open(ref, false);
      requireRegistry(local.equals(await open(ref, true)));
      const saved = JSON.parse(local.toString('utf8'));
      requireRegistry(saved.schema === 'sabalan-biometric-registry/v1' && isDeepStrictEqual(saved.base, base));
      return parseRegistrySnapshot(JSON.stringify(saved.entries), base);
    };
    const after = await matches(pending.reference);
    const before = pending.previous ? await matches(pending.previous) : null;
    await assertOwnership();
    const file = path.join(registryDir, 'workstations.json');
    const current = readRegistry(registryDir, base, before !== null);
    const live = fs.lstatSync(file, { throwIfNoEntry: false }) ? current : null;
    const published = isDeepStrictEqual(live, after);
    requireRegistry(published || isDeepStrictEqual(live, before));
    // Never clear a writer's lock from recovery. Its owner must be fenced first.
    requireRegistry(!fs.lstatSync(path.join(registryDir, '.register'), { throwIfNoEntry: false }));
    if (published) {
      // The trusted prefix must include the exact prepared event before promotion.
      const sealed = entries.find(entry => entry.hash === owner.journalAnchor);
      requireRegistry(sealed && sealed.sequence >= pending.sequence);
      await syncRegistryPath(file);
      await syncRegistryPath(registryDir);
    }
    const result = published ? 'resolved' : 'unpublished';
    await append(result, { interrupted, reference: pending.reference });
    if (published) commit(pending.reference);
    state = 'completed';
    return { result, recoveryReference: committed, journalAnchor: head };
  }

  async function evidence() {
    await assertOwnership();
    await privateRegistryPath(journal);
    const entries = await validateDeploymentHostJournal(journal);
    requireRegistry(entries.at(-1)?.hash === head && (!(pending || prepared) || state === 'completed'));
    return { generation, recoveryReference: committed, journalAnchor: head };
  }

  return { actor, releaseId, operationId, generation, recoveryReference, assertOwnership, saveEncrypted, audit, reconcile,
    openLocal: (ref: string) => open(ref, false),
    openIndependent: (ref: string) => open(ref, true),
    currentBiometricReference: async () => (await evidence()).recoveryReference, evidence };
}

// Keep parser, path, crypto and storage exceptions inside the private operator boundary.
export async function createBiometricRecoveryAdapter(owner: Owner) {
  try { return await create(owner); }
  catch { throw new Error('Biometric recovery adapter unavailable'); }
}
