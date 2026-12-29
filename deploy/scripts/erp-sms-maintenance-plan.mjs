import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { reviewMaintenanceCandidate } from './erp-maintenance-candidate-source.mjs';
import { assertLock } from './maintenance-image-selection.mjs';
import { readPinnedContent } from './prebuilt-release-plan.mjs';
import { sha } from './qualified-erp-artifacts.mjs';

const serving = '/opt/sabalanerp';
const base = '/var/lib/sabalan-blue-green';
const maximum = 8 * 1024 ** 2;

// Private owner entry. Accept only the independently authenticated candidate
// pins. Neither plan bytes, a review result nor a destination are caller inputs.
export async function _storeSmsMaintenancePlan({
  applicationCommit, manifestSha256, registryReceipt, operatorCommit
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
  const file = path.join(base, 'review-maintenance-' + review.planSha256 + '.json');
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
      const saved = readPinnedContent(file, review.planSha256, { privatePlan: true, maximum });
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
  return review;
}
