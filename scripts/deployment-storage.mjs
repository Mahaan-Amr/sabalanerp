import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';

const exec = promisify(execFile);
const imageId = /^sha256:[a-f0-9]{64}$/;

/** A stopped container is not evidence that its release can be discarded. */
export function planStorageCleanup(inventory) {
  if (!inventory.evidenceComplete) throw new Error('STORAGE_PROTECTION_EVIDENCE_INCOMPLETE');
  if (!/^[a-z][a-z0-9_-]*$/.test(inventory.project)) throw new Error('STORAGE_PROJECT_INVALID');
  if (inventory.images.some(image => !imageId.test(image.id))) throw new Error('STORAGE_IMAGE_ID_INVALID');
  if (inventory.protectedImages.some(id => !imageId.test(id))) throw new Error('STORAGE_PROTECTED_IMAGE_INVALID');
  const now = inventory.now ?? Date.now();
  if (!Number.isFinite(now)) throw new Error('STORAGE_CLOCK_INVALID');
  const protectedImages = new Set(inventory.protectedImages);
  const protectedContainers = new Set(inventory.protectedContainers);
  const containers = inventory.containers.filter(container =>
    container.project === inventory.project && container.service !== 'clamav' && container.state === 'exited'
    && container.operationTerminal === true && !protectedContainers.has(container.id)
    && !protectedImages.has(container.image));
  const removing = new Set(containers.map(container => container.id));
  for (const container of inventory.containers) {
    if (!removing.has(container.id)) protectedImages.add(container.image);
  }
  return {
    containers: containers.map(container => container.id).sort(),
    images: inventory.images.filter(image => image.project === inventory.project && image.service !== 'clamav' && !image.foreignReference && !protectedImages.has(image.id)
      && Number.isFinite(Date.parse(image.createdAt)) && now - Date.parse(image.createdAt) > 24 * 60 * 60 * 1000)
      .map(image => image.id).sort(),
  };
}

/** The adapter owns the deployment/recovery exclusion lock for this entire call. */
export async function executeStorageCleanup(adapter, { qualifiedOnly = false } = {}) {
  const availableBeforeBytes = await adapter.availableBytes();
  const inventory = await adapter.snapshot();
  const initial = qualifiedOnly ? { containers: [], images: [] } : planStorageCleanup(inventory);
  const removed = { containers: [], images: [] };
  for (const kind of ['containers', 'images']) {
    for (const id of initial[kind]) {
      const current = planStorageCleanup(await adapter.snapshot());
      if (!current[kind].includes(id)) continue;
      await adapter.record({ event: 'CLEANUP_INTENT', kind, id });
      if (kind === 'containers') await adapter.removeContainer(id);
      else await adapter.removeImage(id);
      removed[kind].push(id);
      await adapter.record({ event: 'CLEANUP_COMPLETED', kind, id });
    }
  }
  const qualified = { removed: [], held: [] };
  for (const task of inventory.qualified?.eligible ?? []) {
    const result = await adapter.retireQualifiedRole(task);
    qualified.removed.push(...result.removed);
    qualified.held.push(...result.held);
  }
  const legacyScanner = await adapter.collectLegacyScanner?.();
  const remaining = await adapter.snapshot();
  if (inventory.qualified) qualified.held.push(...remaining.qualified.held);
  const protectedIds = new Set(remaining.protectedImages);
  const inUse = new Set(remaining.containers.filter(row => row.project === remaining.project).map(row => row.image));
  const protectedAllocations = [];
  for (const { Id: image, Size } of remaining.nativeImages ?? []) {
    const reason = protectedIds.has(image) ? 'protected-reference'
      : inUse.has(image) ? 'container-reference'
      : remaining.qualified?.managedImages.has(image) ? 'qualified-release' : null;
    if (reason) protectedAllocations.push({ image, logicalBytes: Number.isSafeInteger(Size) && Size >= 0 ? Size : null, reason });
  }
  const availableBytes = await adapter.availableBytes();
  return { removed, protectedAllocations, availableBeforeBytes, availableBytes, observedReclaimedBytes: availableBytes - availableBeforeBytes,
    ...(inventory.qualified ? { qualified } : {}),
    ...(inventory.scannerResidues ? { scannerResidues: inventory.scannerResidues } : {}),
    ...(legacyScanner ? { legacyScanner } : {}),
  };
}

export async function readStorageProtection(roots, documents = []) {
  const images = new Set();
  const visit = (value, found) => {
    if (typeof value === 'string' && imageId.test(value)) found.add(value);
    else if (Array.isArray(value)) value.forEach(item => visit(item, found));
    else if (value && typeof value === 'object') Object.values(value).forEach(item => visit(item, found));
  };
  const read = async (file, checkpoint = false) => {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024 * 1024) throw new Error('STORAGE_EVIDENCE_INVALID');
    const found = new Set();
    visit(JSON.parse(await fs.readFile(file, 'utf8')), found);
    if (checkpoint && found.size === 0) throw new Error('STORAGE_EVIDENCE_INVALID');
    for (const id of found) images.add(id);
  };
  const walk = async root => {
    const entries = await fs.readdir(root, { withFileTypes: true });
    for (const entry of entries) {
      const file = path.join(root, entry.name);
      if (entry.isSymbolicLink()) throw new Error('STORAGE_EVIDENCE_SYMLINK');
      if (entry.isDirectory()) await walk(file);
      else if (entry.name.endsWith('.sabrec.json')) await read(file, true);
    }
  };
  for (const root of roots) {
    if ((await fs.lstat(root)).isSymbolicLink()) throw new Error('STORAGE_EVIDENCE_SYMLINK');
    await walk(root);
  }
  for (const file of documents) {
    try { await read(file); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return [...images];
}

const checkpointId = /^[a-zA-Z0-9_-]{1,160}$/;
const deployedArchive = /^deploy-[a-zA-Z0-9_-]{1,153}\.sabrec$/;

async function retainedFile(file, missingCode) {
  let stat;
  try { stat = await fs.lstat(file); }
  catch (error) {
    if (error.code === 'ENOENT') throw new Error(missingCode);
    throw error;
  }
  if (!stat.isFile() || stat.nlink !== 1 || await fs.realpath(file) !== file) throw new Error('STORAGE_RETAINED_CHECKPOINT_PATH_INVALID');
  return stat;
}

async function retainedSidecar(file) {
  const stat = await retainedFile(file, 'STORAGE_RETAINED_CHECKPOINT_SIDECAR_MISSING');
  if (stat.size > 16 * 1024 * 1024) throw new Error('STORAGE_RETAINED_CHECKPOINT_SIDECAR_INVALID');
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

async function retiredLocalCheckpoint(root, point) {
  const file = path.join(root, 'retention-audit.jsonl');
  try {
    const stat = await retainedFile(file, 'STORAGE_RETENTION_AUDIT_MISSING');
    if (stat.size > 32 * 1024 * 1024) throw new Error('STORAGE_RETENTION_AUDIT_INVALID');
    return (await fs.readFile(file, 'utf8')).split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
      .some(entry => entry.id === point.id && entry.checksum === point.checksum && entry.event === 'RETENTION_INTENT');
  } catch (error) {
    if (error.message === 'STORAGE_RETENTION_AUDIT_MISSING') return false;
    throw error;
  }
}

async function checkIndependentInventory(remote, localPoints) {
  const localIds = new Set(localPoints.map(point => point.id));
  const independentOnly = [];
  for (const release of await fs.readdir(remote, { withFileTypes: true })) {
    if (!release.isDirectory() || !checkpointId.test(release.name)) continue;
    const directory = path.join(remote, release.name);
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const archive = entry.name.slice(0, -5);
      if (!entry.name.endsWith('.json') || !deployedArchive.test(archive)) continue;
      const id = archive.slice(0, -7);
      if (localIds.has(id)) continue;
      const report = await retainedSidecar(path.join(directory, entry.name));
      if (report.id !== id || report.releaseId !== release.name || !Number.isFinite(Date.parse(report.createdAt))) {
        throw new Error('STORAGE_RETAINED_CHECKPOINT_SIDECAR_INVALID');
      }
      independentOnly.push(report);
    }
  }
  const combined = [...localPoints, ...independentOnly].sort(newestCheckpointFirst);
  if (combined.some((point, index) => !localIds.has(point.id) && (index < 2 || point.active || point.incidentOpen))) {
    throw new Error('STORAGE_RETAINED_CHECKPOINT_SIDECAR_MISSING');
  }
}

function newestCheckpointFirst(left, right) {
  return Date.parse(right.createdAt) - Date.parse(left.createdAt) || right.id.localeCompare(left.id);
}

async function verifyArchive(file, before, expected) {
  const handle = await fs.open(file, 'r');
  try {
    const hash = createHash('sha256');
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
    const after = await retainedFile(file, 'STORAGE_RETAINED_CHECKPOINT_ARCHIVE_MISSING');
    const opened = await handle.stat();
    if (hash.digest('hex') !== expected || ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs']
      .some(key => before[key] !== opened[key] || before[key] !== after[key])) {
      throw new Error('STORAGE_RETAINED_CHECKPOINT_IDENTITY_CHANGED');
    }
  } finally { await handle.close(); }
}

async function rollbackIdentity(point, report) {
  const { readIndependentCheckpointTransport } = await import('./lib/independent-checkpoint-transport.mjs');
  const { localArchive, ...local } = point;
  // Drill annotations never replace the producer's sealed checkpoint identity.
  if ('lastDrill' in report) {
    delete report.lastDrill;
    report.independentRestoreVerified = report.canonicalMetadata?.independentRestoreVerified;
  }
  try {
    const source = readIndependentCheckpointTransport(Buffer.from(JSON.stringify(local)));
    const backup = readIndependentCheckpointTransport(Buffer.from(JSON.stringify(report)));
    const rollback = source.metadata.rollbackReleaseSet;
    if (source.sha256 === backup.sha256 && ['backend', 'frontend', 'nginx', 'postgres'].every(role => imageId.test(rollback[role]))
      && Object.values(rollback).every(value => typeof value === 'string' && imageId.test(value))) return source.sha256;
  } catch { /* Missing or inconsistent producer evidence cannot authorize deletion. */ }
  throw new Error('STORAGE_NATIVE_ROLLBACK_UNPROVEN');
}

export async function assertRetainedCheckpointPairs(packageRoot, backupRoot, { minimum = 0, readback = false, native = false } = {}) {
  const identities = [];
  const local = await fs.realpath(packageRoot);
  const remote = await fs.realpath(backupRoot);
  if (local !== packageRoot || remote !== backupRoot) throw new Error('STORAGE_RETAINED_CHECKPOINT_PATH_INVALID');
  const entries = new Set(await fs.readdir(local));
  const points = [];
  for (const name of entries) {
    if (deployedArchive.test(name) && !entries.has(name + '.json')) throw new Error('STORAGE_RETAINED_CHECKPOINT_SIDECAR_MISSING');
    const archive = name.slice(0, -5);
    if (!name.endsWith('.json') || !deployedArchive.test(archive)) continue;
    const metadata = await retainedSidecar(path.join(local, name));
    const { id, releaseId, createdAt, checksum, size } = metadata;
    const runtimeArchive = path.posix.join('/app/storage/recovery/packages', archive);
    const localArchive = path.join(local, archive);
    if (typeof id !== 'string' || !checkpointId.test(id) || typeof releaseId !== 'string'
      || !checkpointId.test(releaseId) || archive !== id + '.sabrec'
      || (metadata.deploymentId !== undefined && metadata.deploymentId !== id)
      || !Number.isFinite(Date.parse(createdAt)) || typeof checksum !== 'string' || !/^[a-f0-9]{64}$/.test(checksum)
      || !Number.isSafeInteger(size) || size <= 0
      || ![runtimeArchive, localArchive].includes(metadata.archivePath)
      || metadata.metadataPath !== metadata.archivePath + '.json') {
      throw new Error('STORAGE_RETAINED_CHECKPOINT_SIDECAR_INVALID');
    }
    points.push({ ...metadata, localArchive });
  }

  // This is the same newest-two ordering as enforceTwoNewestLocalCheckpoints.
  await checkIndependentInventory(remote, points);
  if (points.length < minimum) throw new Error('STORAGE_RETAINED_CHECKPOINT_PAIRS_REQUIRED');
  points.sort(newestCheckpointFirst);
  for (const [index, point] of points.entries()) {
    const required = index < 2 || point.active === true || point.incidentOpen === true;
    if (!required && !entries.has(path.basename(point.localArchive)) && await retiredLocalCheckpoint(local, point)) continue;
    const localStat = await retainedFile(point.localArchive, 'STORAGE_RETAINED_CHECKPOINT_ARCHIVE_MISSING');
    if (localStat.size !== point.size) throw new Error('STORAGE_RETAINED_CHECKPOINT_IDENTITY_CHANGED');
    if (!required) continue;
    if (point.localVerified !== true || point.remoteVerified !== true || point.restoreVerified !== true || point.manifest?.packageType !== 'COMPLETE') {
      throw new Error('STORAGE_RETAINED_CHECKPOINT_UNVERIFIED');
    }
    // Sidecars record container paths. Translate only the canonical bound
    // release/object key to the independently verified host mount.
    const key = path.posix.join(point.releaseId, point.id + '.sabrec');
    const remoteArchive = path.join(remote, key);
    if (!['/app/deployment-remote/' + key, remoteArchive].includes(point.remotePath)) throw new Error('STORAGE_RETAINED_CHECKPOINT_PATH_INVALID');
    const [remoteStat, report] = await Promise.all([
      retainedFile(remoteArchive, 'STORAGE_RETAINED_CHECKPOINT_ARCHIVE_MISSING'),
      retainedSidecar(remoteArchive + '.json'),
    ]);
    if (remoteStat.size !== point.size || report.size !== point.size || report.id !== point.id
      || (report.deploymentId !== undefined && report.deploymentId !== point.id)
      || report.releaseId !== point.releaseId || report.checksum !== point.checksum
      || report.remoteVerified !== true || report.manifest?.packageType !== 'COMPLETE') {
      throw new Error('STORAGE_RETAINED_CHECKPOINT_IDENTITY_CHANGED');
    }
    if (native) identities.push(await rollbackIdentity(point, report));
    if (readback) {
      await verifyArchive(point.localArchive, localStat, point.checksum);
      await verifyArchive(remoteArchive, remoteStat, point.checksum);
    }
  }
  if (native) return identities.join(' ');
}
async function readDeploymentJournals(roots, privateEvidence = false) {
  const readPinnedContent = privateEvidence ? (await import('../deploy/scripts/prebuilt-release-plan.mjs')).readPinnedContent : null;
  const result = [];
  for (const root of roots) {
    const directory = await fs.lstat(root);
    if (!directory.isDirectory() || (privateEvidence && (directory.uid !== 0 || (directory.mode & 0o022)
      || await fs.realpath(root) !== root))) throw new Error('STORAGE_JOURNAL_INVALID');
    for (const file of await fs.readdir(root, { withFileTypes: true })) {
      if (!file.name.endsWith('.journal.jsonl')) continue;
      if (!file.isFile() || file.isSymbolicLink()) throw new Error('STORAGE_JOURNAL_INVALID');
      const absolute = path.join(root, file.name);
      if ((await fs.stat(absolute)).size > 32 * 1024 * 1024) throw new Error('STORAGE_JOURNAL_INVALID');
      const raw = privateEvidence ? readPinnedContent(absolute, undefined, { maximum: 32 * 1024 ** 2 }).toString('utf8')
        : await fs.readFile(absolute, 'utf8');
      const entries = raw.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
      let previousHash = null;
      for (const [index, entry] of entries.entries()) {
        const { hash, ...unsigned } = entry;
        if (entry.sequence !== index + 1 || entry.previousHash !== previousHash
          || `${entry.deploymentId}.journal.jsonl` !== file.name
          || createHash('sha256').update(JSON.stringify(unsigned)).digest('hex') !== hash) {
          throw new Error('STORAGE_JOURNAL_INVALID');
        }
        previousHash = hash;
      }
      result.push({ root, entries });
    }
  }
  return result;
}

function terminalDeployments(journals) {
  const terminal = new Set();
  for (const { entries } of journals) {
    const last = entries.at(-1);
    if (last && ['COMPLETED', 'ABORTED', 'ROLLED_BACK', 'COMPLETED_WITH_NOTIFICATION_FAILURE'].includes(last.phase)
      && ['deployment-finished', 'preflight-cancelled-before-database-lease'].includes(last.event)) {
      terminal.add(last.deploymentId);
    }
  }
  return terminal;
}

export async function readTerminalDeployments(roots) {
  return terminalDeployments(await readDeploymentJournals(roots));
}

async function refuseMarkers(directory, names) {
  const entries = await fs.readdir(directory);
  if (names.some(name => entries.includes(name))) throw new Error('STORAGE_OPERATION_ACTIVE');
}

export async function assertEngineIdle(repository) {
  await refuseMarkers(path.join(repository, '.deploy-state'), ['engine.active']);
}

function pinFleet(containers, images, arm) {
  const roles = ['backend', 'frontend', 'nginx', 'postgres', 'clamav', 'inquiry'];
  const installed = new Set(images.map(row => row.Id));
  const invalid = new Error('STORAGE_NATIVE_FLEET_UNPROVEN');
  if (containers.length !== roles.length || new Set(containers.map(row => row.Id)).size !== roles.length
    || arm.some(id => !installed.has(id))) throw invalid;
  return roles.map((role, index) => {
    const row = containers.find(item => item.Config?.Labels?.['com.docker.compose.service'] === role);
    if (!row || row.Config.Labels['com.docker.compose.project'] !== 'sabalanerp'
      || !/^[a-f0-9]{64}$/.test(row.Id) || !imageId.test(row.Image) || !installed.has(row.Image)
      || (index < 3 ? row.State.Status !== 'running' || row.Image !== arm[index]
        : row.State.Status !== 'exited' || row.State.Running !== false || row.State.Pid !== 0)
      || (role === 'postgres' && row.Image !== arm[6])) throw invalid;
    return [row.Id, row.Image];
  });
}

export function dockerStorageAdapter({ project, checkpointRoots, documents, journalRoots = [], protectedImages, readBrowserImages = async () => [], auditPath, storageRoot, assertLock: verifyLock, qualifiedRepository, scannerCoordination, manageRetries, nativeAuthority }) {
  let authority;
  let fleet;
  const observe = async () => {
    if (!nativeAuthority) return [];
    await assertLock();
    const current = nativeAuthority();
    if (!manageRetries || !/^[a-f0-9]{64}( sha256:[a-f0-9]{64}){7,9}$/.test(current)) {
      throw new Error('STORAGE_NATIVE_AUTHORITY_UNPROVEN');
    }
    authority ??= current;
    if (authority !== current) throw new Error('STORAGE_NATIVE_AUTHORITY_CHANGED');
    await assertLock();
    return current.split(' ').slice(1);
  };
  const assertIdle = async () => {
    if (!qualifiedRepository && !manageRetries) return;
    if (!qualifiedRepository) throw new Error('STORAGE_QUALIFIED_CONTEXT_INVALID');
    await assertEngineIdle(qualifiedRepository);
    if (!manageRetries) return;
    if (!scannerCoordination || !journalRoots.length) throw new Error('STORAGE_COORDINATION_REQUIRED');
    await refuseMarkers(path.join(qualifiedRepository, '.deploy-state'), ['system-recovery-backup-active.json']);
    await refuseMarkers(scannerCoordination, ['runtime-recovery-closed.json', 'pending-restore.json']);
    for (const root of journalRoots) {
      await refuseMarkers(root, ['active-deployment-session.json', 'active-deployment.jsonl']);
    }
  };
  const assertLock = async () => {
    await assertIdle();
    await verifyLock();
  };
  const docker = async args => {
    await assertLock();
    const result = await exec('docker', args, { maxBuffer: 32 * 1024 * 1024, timeout: 60_000 });
    return result.stdout;
  };
  const inspect = async (args, command = ['inspect']) => {
    const ids = (await docker(args)).trim().split(/\s+/).filter(Boolean);
    const expected = [...new Set(ids)];
    const rows = expected.length ? JSON.parse(await docker([...command, ...expected])) : [];
    if (nativeAuthority && JSON.stringify(rows.map(row => row.Id).sort()) !== JSON.stringify(expected.sort())) {
      throw new Error('STORAGE_NATIVE_INVENTORY_INCOMPLETE');
    }
    return rows;
  };
  const adapter = {
    async snapshot() {
      await assertIdle();
      const rollbackAndServing = await observe();
      const evidence = await readStorageProtection(checkpointRoots, documents);
      const journals = await readDeploymentJournals(journalRoots, Boolean(qualifiedRepository));
      const terminal = terminalDeployments(journals);
      const containers = await inspect(nativeAuthority ? ['ps', '-aq', '--no-trunc'] : ['ps', '-aq']);
      const images = await inspect(['image', 'ls', '-q', '--no-trunc'], ['image', 'inspect']);
      if (nativeAuthority) {
        const observed = JSON.stringify(pinFleet(containers, images, rollbackAndServing));
        fleet ??= observed;
        if (fleet !== observed) throw new Error('STORAGE_NATIVE_FLEET_CHANGED');
      }
      const held = [...evidence, ...await readBrowserImages(containers), ...protectedImages, ...rollbackAndServing];
      if (nativeAuthority) held.push(...containers.map(row => row.Image));
      const retention = qualifiedRepository ? await import('../deploy/scripts/qualified-erp-retention.mjs') : null;
      const qualified = retention ? await retention.inspectQualifiedRetention({
        repository: qualifiedRepository, project, journalRoots, journals, documents, containers, images, protectedImages: held, manageRetries,
      }) : undefined;
      const scannerResidues = retention?.scannerResidues(project, containers, images, held);
      const scannerImages = new Set(scannerResidues?.images.map(image => image.id));
      await observe();
      return {
        project, evidenceComplete: true, protectedImages: held,
        protectedContainers: nativeAuthority ? containers.map(row => row.Id) : [], qualified,
        nativeImages: images, nativeContainers: containers, journals, scannerResidues,
        containers: containers.map(container => ({
          id: container.Id, image: container.Image, state: container.State.Status,
          project: container.Config.Labels?.['com.docker.compose.project'],
          service: container.Config.Labels?.['com.docker.compose.service'],
          // The controller emits the immutable deployment label; only a validated
          // finalized journal can prove that operation no longer owns this container.
          operationTerminal: terminal.has(container.Config.Labels?.['io.sabalan.deployment.id']),
        })),
        images: images.map(image => ({
          id: image.Id,
          project: image.Config.Labels?.['com.docker.compose.project'],
          service: image.Config.Labels?.['com.docker.compose.service'],
          createdAt: image.Created,
          foreignReference: scannerImages.has(image.Id) || qualified?.managedImages.has(image.Id) || [...(image.RepoTags ?? []), ...(image.RepoDigests ?? [])]
            .some(reference => retention?.qualifiedReference(reference) || !reference.startsWith(project + '-')),
        })),
      };
    },
    ...(scannerCoordination && !manageRetries ? {
      async collectLegacyScanner() {
        const { collectLegacyScanner } = await import('../deploy/scripts/legacy-scanner-retention.mjs');
        const [coordinationVolume] = JSON.parse(await docker(['volume', 'inspect', 'sabalanerp_recovery_coordination']));
        if (coordinationVolume?.Name !== 'sabalanerp_recovery_coordination' || coordinationVolume?.Mountpoint !== scannerCoordination) {
          throw new Error('STORAGE_SCANNER_COORDINATION_IDENTITY_CHANGED');
        }
        const name = 'sabalanerp_clamav_database';
        return collectLegacyScanner({
          repository: qualifiedRepository, coordination: scannerCoordination, storageRoot, checkpointRoots, assertLock,
          snapshot: () => adapter.snapshot(),
          async readBank() {
            const names = (await docker(['volume', 'ls', '-q', '--filter', 'name=^' + name + '$'])).trim().split(/\s+/).filter(Boolean);
            if (!names.length) return null;
            if (names.length !== 1 || names[0] !== name) throw new Error('STORAGE_SCANNER_VOLUME_IDENTITY_CHANGED');
            const rows = JSON.parse(await docker(['volume', 'inspect', name]));
            if (rows.length !== 1 || rows[0].Name !== name) throw new Error('STORAGE_SCANNER_VOLUME_IDENTITY_CHANGED');
            return rows[0];
          },
          remove: (kind, id) => docker(kind === 'image' ? ['image', 'rm', '--no-prune', id] : [kind, 'rm', id]),
        });
      },
    } : {}),
    removeContainer: id => docker(['container', 'rm', id]),
    removeImage: id => docker(['image', 'rm', '--no-prune', id]),
    async retireQualifiedRole(task) {
      const { retireQualifiedRole } = await import('../deploy/scripts/qualified-erp-retention.mjs');
      return retireQualifiedRole(task, {
        beforeRemoval: nativeAuthority && (async current => {
          await observe();
          if (checkpointRoots.length !== 2) throw new Error('STORAGE_CHECKPOINT_ROOT_REQUIRED');
          const options = { minimum: 2, native: true };
          const verified = await assertRetainedCheckpointPairs(...checkpointRoots, { ...options, readback: true });
          const fresh = await adapter.snapshot();
          if (verified !== await assertRetainedCheckpointPairs(...checkpointRoots, options)) {
            throw new Error('STORAGE_NATIVE_REFERENCES_CHANGED');
          }
          await observe();
          const latest = await readStorageProtection(checkpointRoots, documents);
          await assertLock();
          if (latest.some(id => !fresh.protectedImages.includes(id))
            || !fresh.qualified.eligible.some(row => row.release.pin === current.release.pin
            && row.role === current.role && row.tag === current.tag && row.selection.image === current.selection.image
            && row.release.retirementSha256 === current.release.retirementSha256
            && row.release.journalSha256 === current.release.journalSha256)) {
            throw new Error('STORAGE_NATIVE_REFERENCES_CHANGED');
          }
        }),
        assertLock, snapshot: () => adapter.snapshot(), removeTag: tag => docker(['image', 'rm', '--no-prune', tag]),
      });
    },
    async availableBytes() {
      const stat = await fs.statfs(storageRoot);
      return stat.bavail * stat.bsize;
    },
    async record(event) {
      await assertLock();
      await fs.mkdir(path.dirname(auditPath), { recursive: true, mode: 0o700 });
      const handle = await fs.open(auditPath, 'a', 0o600);
      try { await handle.writeFile(`${JSON.stringify({ at: new Date().toISOString(), project, ...event })}\n`); await handle.sync(); }
      finally { await handle.close(); }
    },
  };
  return adapter;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 4 || process.argv[2] !== '--engine-idle') process.exit(64);
  await assertEngineIdle(process.argv[3]);
}
