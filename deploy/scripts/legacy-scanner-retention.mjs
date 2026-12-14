import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readPinnedContent } from './prebuilt-release-plan.mjs';
import { installPrivate, sha, syncDirectory } from './qualified-erp-artifacts.mjs';
import { validateBinding } from '../../backend/scripts/preserved-clamav-policy.mjs';

const project = 'sabalanerp';
const bank = 'sabalanerp_clamav_database';
const hash = /^[a-f0-9]{64}$/;
const published = /^deploy-[A-Za-z0-9_-]{1,153}$/;
const ownedTag = /^(?:docker\.io\/library\/)?sabalanerp-clamav:[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/;
const exists = file => Boolean(fs.lstatSync(file, { throwIfNoEntry: false }));
const labels = row => row?.Config?.Labels ?? {};

function readJson(file, maximum = 1024 ** 2) {
  const raw = readPinnedContent(file, undefined, { maximum });
  return { value: JSON.parse(raw), sha256: sha(raw) };
}

function record(file, value) {
  const raw = Buffer.from(JSON.stringify(value) + '\n');
  installPrivate(file, raw, sha(raw));
  syncDirectory(path.dirname(file));
}

function terminal(entries) {
  const last = entries.at(-1);
  return last?.event === 'deployment-finished'
    && ['COMPLETED', 'COMPLETED_WITH_NOTIFICATION_FAILURE', 'ABORTED', 'ROLLED_BACK'].includes(last.phase);
}

function checkpointOrigin(roots, container, volume) {
  if (roots.length !== 2) return null;
  const [local, remote] = roots;
  for (const name of fs.readdirSync(local)) {
    if (!name.endsWith('.sabrec.json') || !name.startsWith('deploy-')) continue;
    const file = path.join(local, name);
    const { value: point, sha256 } = readJson(file, 16 * 1024 ** 2);
    if (point.rollbackReleaseSet?.clamav !== container.Image || !published.test(point.id)
      || !Number.isFinite(Date.parse(point.createdAt)) || Date.parse(point.createdAt) < Date.parse(container.Created)
      || Date.parse(point.createdAt) < Date.parse(volume.birth)
      || name !== point.id + '.sabrec.json' || !/^[A-Za-z0-9_-]{1,160}$/.test(point.releaseId)
      || !hash.test(point.checksum) || point.localVerified !== true || point.remoteVerified !== true
      || point.restoreVerified !== true || point.manifest?.packageType !== 'COMPLETE'
      || !Number.isSafeInteger(point.size) || point.size <= 0) continue;
    const archive = point.id + '.sabrec';
    const localArchive = path.join(local, archive);
    const remoteArchive = path.join(remote, point.releaseId, archive);
    // Retention can leave a sidecar after an interrupted unlink. Origin is
    // recorded only while both verified archive copies still exist.
    if (!exists(localArchive) || !exists(remoteArchive)) continue;
    if ([localArchive, remoteArchive].some(entry => {
      const row = fs.lstatSync(entry);
      return !row.isFile() || row.nlink !== 1 || row.size !== point.size || fs.realpathSync(entry) !== entry;
    })) continue;
    const remoteReport = readJson(remoteArchive + '.json', 16 * 1024 ** 2);
    const copy = remoteReport.value;
    if (copy.id === point.id && copy.releaseId === point.releaseId && copy.checksum === point.checksum
      && copy.size === point.size && copy.remoteVerified === true && copy.manifest?.packageType === 'COMPLETE') {
      return { checkpoint: point.id, checksum: point.checksum, localSidecarSha256: sha256, remoteSidecarSha256: remoteReport.sha256 };
    }
  }
  return null;
}

function sourceProof(snapshot, roots, container, volume) {
  for (const { root, entries } of snapshot.journals) {
    const first = entries[0];
    const binding = first?.details?.preservedClamav;
    if (!terminal(entries) || !binding || binding.selection?.containerId !== container.Id) continue;
    validateBinding(binding);
    assert.equal(first.event, 'deployment-prepared');
    assert.match(first.deploymentId, /^[A-Za-z0-9_-]{1,160}$/);
    const file = path.join(root, 'preserved-clamav-' + first.deploymentId + '.json');
    if (!exists(file) || binding.selection.startedAt !== container.State.StartedAt) continue;
    const stored = readJson(file);
    assert.deepEqual(stored.value, binding);
    assert.equal(binding.selection.image, container.Image);
    return { bindingSha256: stored.sha256, journalSha256: entries.at(-1).hash, deployment: first.deploymentId };
  }
  return checkpointOrigin(roots, container, volume);
}

function bankIdentity(volume, storageRoot) {
  const mountpoint = path.join(storageRoot, 'volumes', bank, '_data');
  assert.equal(volume.Name, bank);
  assert.equal(volume.Driver, 'local');
  assert.equal(volume.Scope, 'local');
  assert.equal(volume.Mountpoint, mountpoint);
  assert.equal(volume.Labels?.['com.docker.compose.project'], project);
  assert.equal(volume.Labels?.['com.docker.compose.volume'], 'clamav_database');
  assert.ok(!volume.Options || Object.keys(volume.Options).length === 0);
  assert.ok(Number.isFinite(Date.parse(volume.CreatedAt)));
  assert.equal(fs.realpathSync(mountpoint), mountpoint);
  const local = fs.lstatSync(mountpoint, { bigint: true });
  assert.ok(local.isDirectory());
  return { name: bank, driver: volume.Driver, birth: volume.CreatedAt, mountpoint, device: String(local.dev), inode: String(local.ino) };
}

function containerIdentity(row, volume) {
  assert.match(row.Id, hash);
  assert.match(row.Image, /^sha256:[a-f0-9]{64}$/);
  assert.equal(row.Name, '/sabalanerp-clamav-1');
  assert.equal(labels(row)['com.docker.compose.project'], project);
  assert.equal(labels(row)['com.docker.compose.service'], 'clamav');
  assert.equal(labels(row)['com.docker.compose.oneoff']?.toLowerCase(), 'false');
  assert.ok(Number.isFinite(Date.parse(row.Created)) && Date.parse(volume.birth) <= Date.parse(row.Created));
  assert.ok(Number.isFinite(Date.parse(row.State.StartedAt)) && Date.parse(row.Created) <= Date.parse(row.State.StartedAt));
  assert.deepEqual(row.Mounts.filter(mount => mount.Destination === '/var/lib/clamav')
    .map(mount => [mount.Type, mount.Name, mount.Source, mount.RW]), [['volume', bank, volume.mountpoint, true]]);
  return { id: row.Id, birth: row.Created, startedAt: row.State.StartedAt, image: row.Image,
    configurationSha256: sha(JSON.stringify({ Config: row.Config, HostConfig: row.HostConfig, Mounts: row.Mounts })) };
}

function openScannerOperation(state, coordination, journals) {
  for (const directory of [state, coordination]) {
    if (fs.realpathSync(directory) !== directory) return true;
    for (const name of fs.readdirSync(directory)) {
      if (!name.startsWith('clamav-checkpoint-')) continue;
      const id = name.slice('clamav-checkpoint-'.length);
      const unit = path.join(directory, name);
      const journal = journals.find(({ entries }) => entries[0]?.deploymentId === id);
      if (!published.test(id) || fs.realpathSync(unit) !== unit || !fs.lstatSync(unit).isDirectory()
        || !journal || !terminal(journal.entries) || exists(path.join(unit, 'incident-snapshot.json'))) return true;
    }
  }
  return false;
}

function scannerImageReference(native, image) {
  if (!native) return null;
  assert.equal(native.Id, image);
  const tags = native.RepoTags ?? [];
  const owner = labels(native)['com.docker.compose.project'];
  assert.ok(!owner || owner === project);
  assert.ok(!native.RepoDigests?.length && tags.length <= 1 && tags.every(tag => ownedTag.test(tag)));
  return tags[0] ?? image;
}

function referencesBank(mount, volume) {
  if (mount.Name === volume.name) return true;
  if (typeof mount.Source !== 'string' || !path.isAbsolute(mount.Source)) return false;
  const overlaps = source => source === volume.mountpoint || source.startsWith(volume.mountpoint + '/')
    || volume.mountpoint.startsWith(source.replace(/\/$/, '') + '/');
  if (overlaps(mount.Source)) return true;
  if (mount.Type !== 'bind') return false;
  try { return overlaps(fs.realpathSync(mount.Source)); }
  catch { return true; }
}

export async function collectLegacyScanner({ repository, coordination, storageRoot, checkpointRoots, assertLock, snapshot, readBank, remove }) {
  const state = path.join(repository, '.deploy-state');
  const held = (reason, volume, image) => ({ removed: [], held: [{ reason, ...(volume ? { volume: bank } : {}), ...(image ? { image } : {}) }] });
  await assertLock();
  const first = await snapshot();
  const volume = await readBank();
  const candidates = first.nativeContainers.filter(row => labels(row)['com.docker.compose.project'] === project
    && labels(row)['com.docker.compose.service'] === 'clamav');
  const records = fs.readdirSync(state).filter(name => /^clamav-retirement-[a-f0-9]{64}\.json$/.test(name));
  if (!volume && !candidates.length && !records.length) return { removed: [], held: [] };
  if (candidates.length > 1 || records.length > 1) return held('multiple-legacy-scanner-identities', volume);
  let file;
  let proof;
  try {
    if (records.length) {
      file = path.join(state, records[0]);
      proof = JSON.parse(readPinnedContent(file, undefined, { privatePlan: true, maximum: 4096 }));
      assert.equal(proof.format, 'sabalan-legacy-scanner-retirement/v1');
      assert.match(proof.container.id, hash);
      assert.match(proof.container.image, /^sha256:[a-f0-9]{64}$/);
      assert.equal(records[0], 'clamav-retirement-' + proof.container.id + '.json');
      assert.equal(proof.volume.name, bank);
    } else {
      const [row] = candidates;
      if (!row || !volume) return held('legacy-scanner-container-or-bank-origin-unavailable', volume, row?.Image);
      const exactVolume = bankIdentity(volume, storageRoot);
      const exactContainer = containerIdentity(row, exactVolume);
      const origin = sourceProof(first, checkpointRoots, row, exactVolume);
      if (!origin) return held('no-verified-checkpoint-or-preserved-binding', volume, row.Image);
      proof = { format: 'sabalan-legacy-scanner-retirement/v1', container: exactContainer, volume: exactVolume, origin };
      file = path.join(state, 'clamav-retirement-' + row.Id + '.json');
      record(file, proof);
    }
  } catch {
    return held('legacy-scanner-origin-or-ownership-unproven', volume, candidates[0]?.Image);
  }

  const removed = [];
  for (const kind of ['container', 'volume', 'image']) {
    await assertLock();
    const current = await snapshot();
    const currentBank = await readBank();
    const id = proof.container.id;
    const image = proof.container.image;
    const scanner = current.nativeContainers.find(row => row.Id === id);
    const native = current.nativeImages.find(row => row.Id === image);
    let reference;
    try {
      if (currentBank) assert.deepEqual(bankIdentity(currentBank, storageRoot), proof.volume);
      if (scanner) assert.deepEqual(containerIdentity(scanner, proof.volume), proof.container);
      reference = scannerImageReference(native, image);
    } catch { return { removed, held: held('native-scanner-bank-birth-or-image-reference-changed', currentBank, image).held }; }
    if (!current.qualified?.scannerFreeBoundary || openScannerOperation(state, coordination, current.journals)) {
      return { removed, held: held('scanner-free-rollback-boundary-or-operation-unproven', currentBank, image).held };
    }
    if (current.protectedImages.includes(image) || current.nativeContainers.some(row => row.Id !== id && (
      (labels(row)['com.docker.compose.project'] === project && labels(row)['com.docker.compose.service'] === 'clamav')
      || row.Image === image || row.Mounts?.some(mount => referencesBank(mount, proof.volume))
    ))) return { removed, held: held('scanner-image-or-bank-referenced', currentBank, image).held };
    if (scanner && (scanner.State.Status !== 'exited' || scanner.State.Running || scanner.State.Restarting || scanner.State.Dead)) {
      return { removed, held: held('legacy-scanner-container-not-exited', currentBank, image).held };
    }
    const identity = kind === 'container' ? id : kind === 'volume' ? bank : reference;
    const present = kind === 'container' ? Boolean(scanner) : kind === 'volume' ? Boolean(currentBank) : Boolean(native);
    const key = file.slice(0, -5) + '-' + kind;
    const intent = key + '-intent.json';
    const completion = key + '-complete.json';
    const durable = { kind, provenanceSha256: sha(readPinnedContent(file, undefined, { privatePlan: true })),
      id: kind === 'image' ? image : identity };
    const read = receipt => JSON.parse(readPinnedContent(receipt, undefined, { privatePlan: true, maximum: 4096 }));
    const intended = exists(intent);
    if (intended) assert.deepEqual(read(intent).asset, durable);
    if (exists(completion)) {
      assert.deepEqual(read(completion).asset, durable);
      if (present) return { removed, held: held('retired-scanner-asset-reappeared', currentBank, image).held };
      continue;
    }
    if (!present && !intended) continue;
    if (present) {
      if (!intended) record(intent, { at: new Date().toISOString(), asset: durable, nativeArgument: identity });
      await remove(kind, identity);
      if (kind === 'volume') assert.equal(await readBank(), null, 'STORAGE_SCANNER_VOLUME_STILL_PRESENT');
      else {
        const observed = await snapshot();
        assert.ok(!(kind === 'image' ? observed.nativeImages : observed.nativeContainers)
          .some(row => row.Id === durable.id), 'STORAGE_SCANNER_ASSET_STILL_PRESENT');
      }
    }
    record(completion, { at: new Date().toISOString(), asset: durable, absent: true, reconciled: !present });
    removed.push(durable);
  }
  return { removed, held: [] };
}
