import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { reviewMaintenanceCandidate } from './erp-maintenance-candidate-source.mjs';
import { _smsFallbackPair } from './erp-edge-fallback.mjs';
import { _observeSmsFleet } from './erp-blue-green-preview.mjs';
import { assertLock } from './maintenance-image-selection.mjs';
import { readPinnedContent } from './prebuilt-release-plan.mjs';
import { maintenanceImageBinding } from '../../backend/scripts/maintenance-image-binding.mjs';
import { sha } from './qualified-erp-artifacts.mjs';

const serving = '/opt/sabalanerp';
const base = '/var/lib/sabalan-blue-green';
const maximum = 8 * 1024 ** 2;

// Private owner entry. Accept only the independently authenticated candidate
// pins. Neither plan bytes, a review result nor a destination are caller inputs.
export async function _storeSmsMaintenancePlan(input) {
  const {bytes, fleetBytes, review} = await observePlan(input);
  store('maintenance', bytes, review.planSha256);
  store('fleet', fleetBytes, review.fleetSha256);
  assertLock(serving);
  return review;
}

// Reopen both reviews against the live fleet and the original OCI archives.
// No publication or admission. A new operator must refresh the reviews first.
export async function _recheckSmsMaintenancePlan(input) {
  const {bytes, review, live} = await observePlan(input);
  assert.equal(review.planSha256, input.priorPlan);
  assert.equal(review.fleetSha256, input.priorFleet);
  assertLock(serving);
  const {old,previous,active} = await _smsFallbackPair({
    target:live.fleet.candidate, head:live.publicationSha256
  });
  assert.equal(old.image,live.previousBackendImage);
  assert.equal(old.manifestSha256,sha(Buffer.from(old.image + ':' + live.fleet.worker)));
  assert.equal(active.manifestSha256,sha(Buffer.from(active.image + ':' + live.fleet.api)));
  const binding = maintenanceImageBinding(JSON.parse(bytes), review.planSha256);
  assert.notEqual(binding.content.images.backend.image,old.image);
  assertLock(serving);
  return {binding,rollback:{backend:old.image,frontend:previous.image}};
}

async function observePlan({
  applicationCommit, manifestSha256, registryReceipt, operatorCommit, priorPlan, priorFleet, armed
}) {
  assert.ok(process.platform === 'linux' && process.getuid() === 0 && process.getgid() === 0);
  assertLock(serving);
  let bytes;
  const review = await reviewMaintenanceCandidate({
    applicationCommit, manifestSha256, registryReceipt, operatorCommit
  }, raw => {
    assert.ok(bytes === undefined && Buffer.isBuffer(raw) && raw.length > 0 && raw.length <= maximum);
    bytes = Buffer.from(raw);
  });

  // An older evaluator returning only the digest cannot publish a plan.
  assertLock(serving);
  assert.ok(bytes && review.releaseAdmission === false && review.applicationCommit === applicationCommit &&
    review.operatorCommit === operatorCommit && sha(bytes) === review.planSha256);
  // Bind the new operations tree to the same frozen application and to
  // the original ARMED observation. No new reader may be silently dropped.
  const prior = (kind, pin) => {
    assert.match(pin, /^[a-f0-9]{64}$/);
    return JSON.parse(readPinnedContent(path.join(base, 'review-' + kind + '-' + pin + '.json'),
      pin, {privatePlan:true, maximum}));
  };
  const old = prior('maintenance', priorPlan);
  const selected = JSON.parse(bytes);
  assert.deepEqual({...selected, operations:old.operations}, old);
  const live = await _observeSmsFleet(manifestSha256);
  assertLock(serving);
  assert.equal(live.publicationSha256, armed.release.erpEdge.head);
  assert.equal(live.workerSha256, armed.activeSha256);
  assert.equal(live.previousBackendImage, armed.fleet.backend.image);
  assert.equal(live.fleet.candidate, applicationCommit);
  const comparison = {format:'sabalan-backend-sms-comparison/v1', fleet:live.fleet,
    previousBackendImage:live.previousBackendImage, maintenanceSha256:priorPlan};
  assert.deepEqual(prior('fleet', priorFleet), comparison);
  comparison.maintenanceSha256 = review.planSha256;
  const fleetBytes = Buffer.from(JSON.stringify(comparison) + '\n');
  const fleetSha256 = sha(fleetBytes);
  assertLock(serving);
  return {bytes, fleetBytes, live, review:{...review, fleetSha256}};
}

function store(kind, bytes, digest) {
  assert.ok(['maintenance','fleet'].includes(kind) && sha(bytes) === digest);
  const file = path.join(base, 'review-' + kind + '-' + digest + '.json');
  const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW, O_WRONLY, O_CREAT, O_EXCL } = fs.constants;
  const directory = fs.openSync(base, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  try {
    const guard = () => {
      assertLock(serving);
      assert.equal(fs.realpathSync(base), base);
      const held = fs.fstatSync(directory, { bigint: true });
      const named = fs.lstatSync(base, { bigint: true });
      assert.ok(held.isDirectory() && held.dev === named.dev && held.ino === named.ino &&
        held.uid === 0n && held.gid === 0n && (held.mode & 0o7777n) === 0o700n);
    };
    guard();
    // Never truncate, replace, retry or remove an ambiguous previous attempt.
    const fd = fs.openSync(file, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o400);
    try {
      const created = fs.fstatSync(fd, { bigint: true });
      assert.ok(created.isFile() && created.uid === 0n && created.gid === 0n &&
        created.nlink === 1n && (created.mode & 0o7777n) === 0o400n);
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
      fs.fsyncSync(directory);
      guard();
      const saved = readPinnedContent(file, digest, { privatePlan: true, maximum });
      const named = fs.lstatSync(file, { bigint: true });
      assert.ok(saved.equals(bytes) && named.dev === created.dev && named.ino === created.ino &&
        named.gid === 0n && (named.mode & 0o7777n) === 0o400n);
    } finally {
      fs.closeSync(fd);
    }
    guard();
  } finally {
    fs.closeSync(directory);
  }
}
