
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readPinnedContent, validateInstalledApplicationGraph } from './prebuilt-release-plan.mjs';
import { manifestFrom, verifyArchiveBytes, syncDirectory, installPrivate, sha } from './qualified-erp-artifacts.mjs';
import { readErpFrontendHistory } from './erp-edge-epochs.mjs';
import { maintenanceImageBinding, readMaintenanceRecord, validateMaintenanceRecord } from '../../backend/scripts/maintenance-image-binding.mjs';

const roles = ['backend', 'frontend'];
const bundleName = /^qualified-erp-([a-f0-9]{64})$/;
const finalPhase = new Set(['COMPLETED', 'COMPLETED_WITH_NOTIFICATION_FAILURE']);
const blockingPhase = new Set(['ABORTED', 'ROLLED_BACK', 'ROLLBACK_STARTED', 'RECOVERY_REQUIRED']);
const label = (row, key) => row.Config?.Labels?.[key];
const legacyScanner = reference => /^(?:docker\.io\/library\/)?clamav\/clamav(?:[:@]|$)/.test(reference)
  || /^(?:docker\.io\/library\/)?sabalanerp-clamav(?:[:@]|$)/.test(reference);
const releaseReferences = (role, browser) => {
  const name = `sabalanerp-${role}:qualified-${browser}`;
  return [name, 'docker.io/library/' + name];
};

export function qualifiedReference(reference) {
  return /^(?:docker\.io\/library\/)?sabalanerp-(?:backend|frontend):qualified-erp_[a-f0-9]{32}$/.test(reference);
}

export function ownedReferences(native, role, browser, index) {
  const tags = native.RepoTags;
  const digests = native.RepoDigests ?? [];
  if (!Array.isArray(tags) || tags.length !== 1 || !releaseReferences(role, browser).includes(tags[0])
    || !Array.isArray(digests)) return false;
  // Only the canonical digest of this exact local OCI index can accompany its tag.
  return digests.length === 0 || (digests.length === 1 && native.Id === index
    && digests[0] === tags[0].split(':')[0] + '@' + index);
}

export function scannerResidues(project, containers, images, protectedImages) {
  const held = new Set(protectedImages);
  const relatedContainers = containers.filter(row => label(row, 'com.docker.compose.project') === project
    && label(row, 'com.docker.compose.service') === 'clamav');
  const relatedImages = new Set(relatedContainers.map(row => row.Image));
  return {
    containers: relatedContainers.map(row => ({ id: row.Id, image: row.Image, state: row.State.Status, reason: 'scanner-specific-retirement-proof-required' })),
    images: images.filter(row => relatedImages.has(row.Id)
      || (label(row, 'com.docker.compose.project') === project && label(row, 'com.docker.compose.service') === 'clamav')
      || [...(row.RepoTags ?? []), ...(row.RepoDigests ?? [])].some(legacyScanner))
      .map(row => ({ id: row.Id, references: [...(row.RepoTags ?? []), ...(row.RepoDigests ?? [])],
        reason: held.has(row.Id) ? 'referenced' : 'scanner-specific-retirement-proof-required' })),
  };
}

function safeDirectory(directory, privateMode = false) {
  const stat = fs.lstatSync(directory);
  assert.equal(fs.realpathSync(directory), directory);
  assert.ok(stat.isDirectory() && stat.uid === 0 && !(stat.mode & (privateMode ? 0o077 : 0o022)));
}

function provesSuccess(entries) {
  const final = entries.at(-1);
  const gates = entries.findIndex(entry => entry.phase === 'GATES_PASSED' && entry.event === 'phase-transition');
  const opening = entries.findIndex(entry => entry.phase === 'TRAFFIC_OPENED' && entry.event === 'phase-transition');
  return finalPhase.has(final?.phase) && final.event === 'deployment-finished'
    && (final.details?.originalResult === undefined || final.details.originalResult === 'COMPLETED')
    && Number.isFinite(Date.parse(final.at)) && gates > 0 && opening > gates
    && !entries.some(entry => blockingPhase.has(entry.phase));
}

function provesAbort(entries) {
  const final = entries.at(-1);
  const aborted = final.phase === 'ABORTED'
    || (final.phase === 'COMPLETED_WITH_NOTIFICATION_FAILURE' && final.details?.originalResult === 'ABORTED');
  if (!aborted) return false;
  if (final.event === 'preflight-cancelled-before-database-lease') {
    return final.phase === 'ABORTED' && entries.slice(0, -1).every(entry => entry.phase === 'PREFLIGHT');
  }
  return final.event === 'deployment-finished' && entries.slice(0, -1).every(entry =>
    !blockingPhase.has(entry.phase) && !['MUTATION_STARTED', 'TRAFFIC_OPENED'].includes(entry.phase));
}

export function verifyRetryRelease(receipt, identity, journals) {
  const { supersedingMain } = receipt;
  assert.match(supersedingMain, /^[a-f0-9]{40}$/);
  assert.notEqual(supersedingMain, identity.commit);
  assert.deepEqual(receipt, { ...identity, format: 'sabalan-unused-erp-retry/v1',
    decision: 'release-never-started-retry', supersedingMain });
  assert.ok(!journals.some(({ entries }) => JSON.stringify(entries).includes(identity.planSha256)));
}

function unusedRetry(release, { repository, journals, journalRoots }) {
  const { directory, pin, planPin, manifest } = release;
  const raw = readPinnedContent(path.join(directory, 'retry-released.json'), undefined, { privatePlan: true, maximum: 4096 });
  const receipt = JSON.parse(raw);
  verifyRetryRelease(receipt, { manifestSha256: pin, planSha256: planPin, commit: manifest.commit }, journals);
  execFileSync('git', ['--no-replace-objects', 'merge-base', '--is-ancestor', manifest.commit, receipt.supersedingMain],
    { cwd: repository, stdio: 'ignore', timeout: 10000, env: { PATH: process.env.PATH, GIT_NO_LAZY_FETCH: '1' } });
  const identities = [manifest.commit, manifest.browserId, pin, planPin, ...roles.flatMap(role => {
    const graph = manifest.images[role].archiveGraph;
    return [graph.index, graph.config, graph.platform];
  })];
  const unrelated = value => {
    const text = JSON.stringify(value);
    assert.ok(!identities.some(id => text.includes(id)));
  };
  assert.ok(journalRoots.length && journals.length);
  for (const { entries } of journals) {
    // Historical recovery and rollback journals remain references even
    // after their active sessions have closed.
    assert.ok(entries.length);
    unrelated(entries);
  }
  for (const root of journalRoots) {
    for (const name of fs.readdirSync(root).filter(name => /^maintenance-images-.*\.json$/.test(name))) {
      const saved = JSON.parse(readPinnedContent(path.join(root, name), undefined, { maximum: 12 * 1024 ** 2 }));
      unrelated(validateMaintenanceRecord(saved, saved.binding).binding);
    }
  }
  const state = path.dirname(directory);
  for (const name of fs.readdirSync(state)) {
    const otherPin = bundleName.exec(name)?.[1];
    if (!otherPin || otherPin === pin) continue;
    const other = readPinnedContent(path.join(state, name, 'release.json'), otherPin, { privatePlan: true, maximum: 64 * 1024 });
    unrelated(manifestFrom(other, otherPin));
  }
  assert.ok(!fs.readdirSync(directory).some(name => name.startsWith('online-publication-')));
  return { ...release, unused: true, retirementSha256: sha(raw) };
}

function assertBundlePlan(directory, manifest, plan) {
  assert.equal(plan.format, 'sabalan-maintenance-image-selection/v2');
  assert.equal(plan.target.composeFile, 'docker-compose.prod.yml');
  assert.equal(plan.uploadPolicy, 'no-malware-scan');
  assert.equal(plan.applicationCommit, manifest.commit);
  assert.equal(plan.applicationTree, manifest.tree);
  assert.equal(plan.applicationSourceHash, manifest.sourceHash);
  assert.equal(sha(JSON.stringify(plan.operations)), manifest.operations);
  for (const role of roles) {
    const { archiveGraph, browser } = manifest.images[role];
    assert.deepEqual(plan.images[role], { image: plan.imageStore === 'containerd' ? archiveGraph.index : archiveGraph.config,
      archiveFile: path.join(directory, role + '.tar'), archiveGraph, browser });
  }
  assert.notEqual(plan.images.backend.image, plan.images.frontend.image);
}

// Diagnostic only. A journal-bound copy can identify the missing selection,
// but cannot replace the local plan or establish retention eligibility.
function hasSavedBundlePlan(directory, manifest, journals) {
  for (const { root, entries } of journals) {
    const first = entries[0];
    const binding = first?.details?.maintenanceImages;
    if (first?.event !== 'deployment-prepared' || first.phase !== 'PREFLIGHT'
      || binding?.format !== 'sabalan-maintenance-image-binding/v2'
      || binding.content?.applicationCommit !== manifest.commit
      || binding.content?.images?.frontend?.browser?.id !== manifest.browserId
      || !/^deploy-[a-zA-Z0-9_-]+$/.test(first.deploymentId)) continue;
    try {
      const file = path.join(root, 'maintenance-images-' + first.deploymentId + '.json');
      const saved = readMaintenanceRecord(file, binding);
      assertBundlePlan(directory, manifest, JSON.parse(Buffer.from(saved.planRawBase64, 'base64')));
      return true;
    } catch {
      // Unavailable or mismatched evidence cannot identify this bundle.
    }
  }
  return false;
}

function bundle(directory, pin, recordsByPlan, retryContext) {
  safeDirectory(directory, true);
  const manifest = manifestFrom(readPinnedContent(path.join(directory, 'release.json'), pin, {
    privatePlan: true, maximum: 64 * 1024,
  }), pin);
  const planRaw = readPinnedContent(path.join(directory, 'maintenance-images.json'), undefined, {
    privatePlan: true, maximum: 8 * 1024 ** 2,
  });
  const planPin = sha(planRaw);
  const plan = JSON.parse(planRaw);
  const binding = maintenanceImageBinding(plan, planPin);
  assertBundlePlan(directory, manifest, plan);
  const records = recordsByPlan.get(planPin);
  if (!records && retryContext && hasReceipt(path.join(directory, 'retry-released.json'))) {
    return unusedRetry({ directory, pin, planPin, plan, manifest }, retryContext);
  }
  assert.ok(records?.length, 'journal-unavailable');
  const successes = [];
  const aborts = [];
  for (const { root, entries } of records) {
    const [first] = entries;
    const final = entries.at(-1);
    assert.deepEqual(first.details.maintenanceImages, binding);
    assert.equal(first.event, 'deployment-prepared');
    assert.equal(first.phase, 'PREFLIGHT');
    const finished = Date.parse(final.at);
    assert.ok(Number.isFinite(finished));
    const saved = readMaintenanceRecord(path.join(root, 'maintenance-images-' + final.deploymentId + '.json'), binding);
    assert.ok(Buffer.from(saved.planRawBase64, 'base64').equals(planRaw), 'record-bytes-disagree');
    if (provesSuccess(entries)) successes.push({ deploymentId: final.deploymentId, finished, journalSha256: final.hash });
    else {
      assert.ok(provesAbort(entries), 'journal-does-not-prove-success');
      aborts.push(finished);
    }
  }
  successes.sort((a, b) => b.finished - a.finished || a.deploymentId.localeCompare(b.deploymentId));
  assert.ok(successes.length && aborts.every(finished => finished < successes[0].finished), 'journal-does-not-prove-success');
  return { directory, pin, planPin, plan, manifest, ...successes[0] };
}

function onlineBundle(directory, pin, history, managedImages, journals) {
  safeDirectory(directory, true);
  const manifest = manifestFrom(readPinnedContent(path.join(directory, 'release.json'), pin, {
    privatePlan: true, maximum: 64 * 1024,
  }), pin);
  const { archiveGraph, browser } = manifest.images.frontend;
  managedImages.add(archiveGraph.index);
  managedImages.add(archiveGraph.config);
  const promotion = history?.promotedFrontends.get(manifest.browserId);
  if (!promotion && hasSavedBundlePlan(directory, manifest, journals)) throw Error('maintenance-plan-file-missing');
  assert.ok(promotion, 'online-publication-unavailable');
  const intent = JSON.parse(readPinnedContent(path.join(directory, 'online-publication-' + promotion.predecessor + '.json'),
    undefined, { privatePlan: true, maximum: 4096 }));
  assert.ok(['classic', 'containerd'].includes(intent.imageStore));
  const image = intent.imageStore === 'containerd' ? archiveGraph.index : archiveGraph.config;
  assert.deepEqual(intent, { format: 'sabalan-qualified-erp-online-publication/v1', manifestSha256: pin,
    predecessor: promotion.predecessor, imageStore: intent.imageStore, image, buildId: manifest.browserId });
  assert.equal(promotion.build.image, image);
  const retirement = history.retiredFrontends.get(manifest.browserId);
  assert.ok(retirement, 'online-browser-still-enrolled');
  assert.equal(retirement.build.image, image);
  assert.equal(retirement.build.slotId, promotion.build.slotId);
  assert.ok(Date.parse(retirement.build.supportUntil) <= Date.now(), 'online-browser-still-enrolled');
  return { directory, pin, manifest, online: true, publicationSha256: promotion.publicationSha256,
    retirementSha256: retirement.publicationSha256, plan: { imageStore: intent.imageStore,
      images: { frontend: { image, archiveGraph, browser, archiveFile: path.join(directory, 'frontend.tar') } } } };
}

function matchingImage(native, release, role) {
  validateInstalledApplicationGraph(release.plan.images[role], native, release.plan.imageStore);
  assert.equal(label(native, 'io.sabalan.performance.source-commit'), release.manifest.commit);
  assert.equal(label(native, 'io.sabalan.performance.source-hash'), release.manifest.sourceHash);
  if (role === 'frontend') assert.equal(label(native, 'io.sabalan.browser.build-id'), release.manifest.browserId);
  else {
    assert.equal(label(native, 'io.sabalan.release.application-topology'), 'erp-only');
    assert.equal(label(native, 'io.sabalan.release.upload-policy'), 'no-malware-scan');
  }
}

function receiptBase(release, role, kind) {
  return path.join(release.directory, 'retirement-' + role + '-' + kind + '-' + (release.retirementSha256 ?? release.journalSha256));
}

function hasReceipt(file) {
  return Boolean(fs.lstatSync(file, { throwIfNoEntry: false }));
}

export async function inspectQualifiedRetention({ repository, project, journalRoots, journals, documents, containers, images, protectedImages, manageRetries }) {
  const state = path.join(repository, '.deploy-state');
  safeDirectory(state);
  const result = { eligible: [], held: [], managedImages: new Set(), scannerFreeBoundary: false };
  const directories = fs.readdirSync(state).filter(name => bundleName.test(name));
  const operationActive = journalRoots.some(root => ['active-deployment-session.json', 'active-deployment.jsonl']
    .some(name => fs.lstatSync(path.join(root, name), { throwIfNoEntry: false })))
    || hasReceipt(path.join(state, 'erp-blue-green', 'ingress-transition.json'))
    || documents.some(file => path.basename(file) === 'pending-restore.json' && fs.lstatSync(file, { throwIfNoEntry: false }));
  const records = new Map();
  for (const journal of journals) {
    const binding = journal.entries[0]?.details?.maintenanceImages;
    if (!binding?.planSha256) continue;
    records.set(binding.planSha256, [...(records.get(binding.planSha256) ?? []), journal]);
    // Image IDs that have qualified custody must not fall through to the
    // legacy age-and-Compose-label decision if any newer proof is unavailable.
    if (binding.format === 'sabalan-maintenance-image-binding/v2') {
      for (const role of roles) if (binding.content?.images?.[role]?.image) result.managedImages.add(binding.content.images[role].image);
    }
  }
  if (!directories.length) return result;
  const known = [];
  const unused = [];
  const online = [];
  const history = await readErpFrontendHistory(repository, journalRoots);
  for (const name of directories) {
    const pin = bundleName.exec(name)[1];
    const directory = path.join(state, name);
    try {
      if (hasReceipt(path.join(directory, 'maintenance-images.json'))) {
        const release = bundle(directory, pin, records, manageRetries && { repository, journals, journalRoots });
        (release.unused ? unused : known).push(release);
      } else online.push(onlineBundle(directory, pin, history, result.managedImages, journals));
    } catch (error) {
      result.held.push({ pin, reason: ['journal-unavailable', 'journal-does-not-prove-success', 'maintenance-plan-file-missing',
        'online-publication-unavailable', 'online-browser-still-enrolled'].includes(error.message)
        ? error.message : 'bundle-proof-unavailable' });
    }
  }
  known.sort((a, b) => b.finished - a.finished || a.pin.localeCompare(b.pin));
  const [active, previous] = known;
  // A missing qualified bundle or record cannot silently reorder the healthy
  // release chain. An older healthy release then remains an ambiguous predecessor.
  const unboundSuccess = journals.some(({ entries }) => provesSuccess(entries)
    && Date.parse(entries.at(-1).at) >= (previous?.finished ?? 0)
    && entries[0]?.details?.maintenanceImages?.format === 'sabalan-maintenance-image-binding/v2'
    && !known.some(release => release.planPin === entries[0].details.maintenanceImages.planSha256));
  const imageById = new Map(images.map(row => [row.Id, row]));
  const referenced = new Set([...protectedImages, ...containers.map(row => row.Image)]);
  let activeHealthy = Boolean(active) && roles.every(role => {
    const running = containers.filter(row => row.State?.Status === 'running'
      && label(row, 'com.docker.compose.project') === project
      && label(row, 'com.docker.compose.service') === role);
    return running.length === 1 && running[0].State.Health?.Status === 'healthy' && running[0].Image === active.plan.images[role].image;
  });
  if (activeHealthy) {
    try { for (const role of roles) matchingImage(imageById.get(active.plan.images[role].image), active, role); }
    catch { activeHealthy = false; }
  }
  result.scannerFreeBoundary = Boolean(activeHealthy && previous && !operationActive && !unboundSuccess);
  const provisional = new Set(known.filter(release => !previous || release.finished >= previous.finished)
    .flatMap(release => roles.map(role => release.plan.images[role].image)));
  for (const release of [...known, ...online, ...unused]) {
    const retainedSuccess = !release.unused && (!previous || release.finished >= previous.finished);
    if (operationActive || (!release.online && (unboundSuccess || !activeHealthy || retainedSuccess))) {
      result.held.push({ pin: release.pin, reason: operationActive ? 'deployment-active'
        : unboundSuccess ? 'recent-successful-release-history-ambiguous'
          : !activeHealthy ? 'serving-release-unproven' : 'active-or-previous-healthy-release' });
      continue;
    }
    // Either role in use contradicts an assertion that the whole retry was unused.
    const retryReferenced = release.unused && roles.some(role => {
      const { index, platform, config } = release.plan.images[role].archiveGraph;
      return [index, platform, config].some(id => referenced.has(id) || provisional.has(id));
    });
    for (const role of release.online ? ['frontend'] : roles) {
      const selection = release.plan.images[role];
      const tags = releaseReferences(role, release.manifest.browserId);
      const native = imageById.get(selection.image);
      let reason;
      if (retryReferenced || referenced.has(selection.image) || provisional.has(selection.image)) reason = 'referenced';
      else if (images.some(row => row.Id !== selection.image && (row.RepoTags ?? []).some(ref => tags.includes(ref)))) reason = 'qualified-tag-remapped';
      else if (native) {
        try {
          matchingImage(native, release, role);
          const nativeProject = label(native, 'com.docker.compose.project');
          const nativeRole = label(native, 'com.docker.compose.service');
          assert.ok(!nativeProject || nativeProject === project);
          assert.ok(!nativeRole || nativeRole === role);
        } catch { reason = 'native-image-identity-unproven'; }
        if (!reason && !ownedReferences(native, role, release.manifest.browserId, selection.archiveGraph.index)) {
          reason = 'foreign-or-unproven-image-reference';
        }
      }
      const present = { image: Boolean(native), archive: hasReceipt(selection.archiveFile) };
      const outstanding = Object.entries(present).map(([kind, exists]) => {
        const base = receiptBase(release, role, kind);
        if (hasReceipt(base + '-complete.json')) {
          if (exists) reason = 'retired-artifact-reappeared-without-new-success';
          return false;
        }
        return exists || hasReceipt(base + '-intent.json');
      }).some(Boolean);
      if (reason) result.held.push({ pin: release.pin, role, image: selection.image, reason });
      else if (outstanding) result.eligible.push({ release, role, selection, tag: native?.RepoTags[0] });
    }
  }
  return result;
}

function readReceipt(file, expected) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return false;
  const record = JSON.parse(readPinnedContent(file, undefined, { privatePlan: true, maximum: 4096 }));
  assert.deepEqual(record.artifact, expected, 'STORAGE_QUALIFIED_RETIREMENT_RECEIPT_CHANGED');
  return true;
}

function recordReceipt(file, artifact, release, observation) {
  const raw = Buffer.from(JSON.stringify({ at: new Date().toISOString(), artifact,
    ...(release.online ? { publicationSha256: release.publicationSha256, retirementSha256: release.retirementSha256 }
      : release.unused ? { retryReleaseSha256: release.retirementSha256 }
        : { deploymentId: release.deploymentId, terminalJournalSha256: release.journalSha256 }), observation }) + '\n');
  installPrivate(file, raw, sha(raw));
  syncDirectory(path.dirname(file));
}

export async function retireQualifiedRole(task, { assertLock, removeTag, snapshot }) {
  const { release, role, selection } = task;
  const find = async () => (await snapshot()).qualified.eligible.find(row => row.release.pin === release.pin && row.role === role
    && row.release.retirementSha256 === release.retirementSha256 && row.release.journalSha256 === release.journalSha256);
  const removed = [];
  if (hasReceipt(selection.archiveFile)) {
    try {
      const owned = fs.lstatSync(selection.archiveFile);
      assert.ok(owned.uid === 0 && (owned.mode & 0o777) === 0o400, 'STORAGE_QUALIFIED_ARCHIVE_OWNERSHIP_CHANGED');
      await verifyArchiveBytes(selection.archiveFile, selection.archiveGraph);
    } catch {
      return { removed, held: [{ pin: release.pin, role, image: selection.image, reason: 'archive-bytes-or-ownership-unproven' }] };
    }
  }
  for (const kind of ['image', 'archive']) {
    await assertLock();
    const current = await find();
    if (!current) break;
    const note = receiptBase(release, role, kind);
    const artifact = { kind, role, manifestSha256: release.pin, image: selection.image,
      ...(release.online ? { publicationSha256: release.publicationSha256, retirementSha256: release.retirementSha256 }
        : { planSha256: release.planPin }),
      ...(kind === 'archive' ? { file: selection.archiveFile, archiveSha256: selection.archiveGraph.archiveSha256,
        archiveBytes: selection.archiveGraph.archiveBytes } : { references: releaseReferences(role, release.manifest.browserId) }),
    };
    const intent = note + '-intent.json';
    const done = note + '-complete.json';
    const claimed = readReceipt(intent, artifact);
    const completed = readReceipt(done, artifact);
    assert.ok(!completed || claimed, 'STORAGE_QUALIFIED_RETIREMENT_RECEIPT_CHANGED');
    const present = kind === 'image' ? current.tag : fs.lstatSync(selection.archiveFile, { throwIfNoEntry: false });

    // A native absence or an absent archive without our durable intent is
    // never attributed to this cleanup.
    if (!present && !claimed) continue;
    if (present) {
      const observed = await find();
      if (!observed || observed.tag !== current.tag) continue;
    }
    if (present) {
      if (!claimed) recordReceipt(intent, artifact, current.release, kind === 'image' ? { tag: current.tag } : { path: selection.archiveFile });
      await assertLock();
      if (kind === 'image') {
        await removeTag(current.tag);
        assert.equal((await snapshot()).nativeImages.some(row => row.Id === selection.image), false, 'STORAGE_QUALIFIED_IMAGE_STILL_PRESENT');
      } else {
        const owned = fs.lstatSync(selection.archiveFile);
        assert.ok(owned.uid === 0 && (owned.mode & 0o777) === 0o400, 'STORAGE_QUALIFIED_ARCHIVE_OWNERSHIP_CHANGED');
        await verifyArchiveBytes(selection.archiveFile, selection.archiveGraph);
        await assertLock();
        fs.unlinkSync(selection.archiveFile);
        syncDirectory(release.directory);
      }
    }
    if (!completed) recordReceipt(done, artifact, current.release, { absent: true, reconciled: !present });
    if (present || !completed) removed.push(artifact);
  }
  return { removed, held: [] };
}
