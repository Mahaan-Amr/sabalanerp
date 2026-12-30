/** Administrative bootstrap only. No CLI, key discovery, signing or rotation. */
import fs from 'node:fs';
import { assertLock } from '../deploy/scripts/maintenance-image-selection.mjs';
import { createHash, createPublicKey } from 'node:crypto';

const directory = '/etc/sabalan-runtime';
const destination = directory + '/biometric-admission.der';
const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW, O_CREAT, O_EXCL, O_RDWR } = fs.constants;

function requireSafe(condition) {
  if (!condition) throw new Error('BIOMETRIC_PUBLIC_INSTALL_UNPROVEN');
}

function trustedDirectory(name) {
  const info = fs.lstatSync(name, { bigint: true });
  requireSafe(fs.realpathSync(name) === name && info.isDirectory() &&
    info.uid === 0n && !(info.mode & 0o022n));
  return info;
}

function identical(a, b) {
  return a.dev === b.dev && a.ino === b.ino;
}

/**
 * The independent administrative owner must authenticate the SHA-256 of
 * the SPKI DER out of band before calling. Never use a request, controller
 * response or a digest computed from the offered bytes as the trust anchor.
 * Equality checks consistency only. The caller owns provenance.
 */
export function installBiometricAdmissionPublicKey(publicDer, independentlyVerifiedSha256) {
  try {
    requireSafe(process.platform === 'linux' && process.getuid() === 0 && process.geteuid() === 0 &&
      process.getgid() === 0 && process.getegid() === 0 && Buffer.isBuffer(publicDer) &&
      publicDer.length > 0 && publicDer.length <= 128 &&
      typeof independentlyVerifiedSha256 === 'string' && /^[a-f0-9]{64}$/.test(independentlyVerifiedSha256));
    const bytes = Buffer.from(publicDer);
    requireSafe(createHash('sha256').update(bytes).digest('hex') === independentlyVerifiedSha256);
    const key = createPublicKey({ key: bytes, type: 'spki', format: 'der' });
    requireSafe(key.asymmetricKeyType === 'ed25519' &&
      key.export({ type: 'spki', format: 'der' }).equals(bytes));

    trustedDirectory('/');
    trustedDirectory('/etc');
    const original = trustedDirectory(directory);
    const parent = fs.openSync(directory, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
    try {
      function checkParent() {
        assertLock('/opt/sabalanerp');
        for (const file of ['/opt/sabalanerp/reports/deploy/active-deployment-session.json',
          '/opt/sabalanerp/reports/deploy/protected-configuration.current.json',
          '/var/lib/sabalanerp/biometric-registry']) {
          requireSafe(fs.lstatSync(file, { throwIfNoEntry:false }) === undefined);
        }
        trustedDirectory('/');
        trustedDirectory('/etc');
        requireSafe(identical(original, fs.fstatSync(parent, { bigint: true })) &&
          identical(original, trustedDirectory(directory)));
      }
      checkParent();
      // Create relative to the pinned directory on Linux. An existing name,
      // including a broken symlink or interrupted install, always blocks.
      const fd = fs.openSync('/proc/self/fd/' + parent + '/biometric-admission.der',
        O_CREAT | O_EXCL | O_RDWR | O_NOFOLLOW, 0o000);
      try {
        function checkFile(mode, length) {
          checkParent();
          const info = fs.fstatSync(fd, { bigint: true });
          requireSafe(info.isFile() && info.uid === 0n && info.gid === 0n &&
            info.nlink === 1n && (info.mode & 0o7777n) === mode && info.size === BigInt(length) &&
            fs.realpathSync(destination) === destination &&
            identical(info, fs.lstatSync(destination, { bigint: true })));
        }
        function verifyStored(mode) {
          checkFile(mode, bytes.length);
          const stored = Buffer.alloc(bytes.length);
          requireSafe(fs.readSync(fd, stored, 0, stored.length, 0) === stored.length &&
            stored.equals(bytes) && createPublicKey({key:stored, type:'spki', format:'der'}).equals(key));
          checkFile(mode, bytes.length);
        }
        checkFile(0n, 0);
        fs.fsyncSync(parent);
        // admissionTrust requires mode 0400. Incomplete bytes must never
        // satisfy the reader, even if the installer exits during a write.
        requireSafe(fs.writeSync(fd, bytes, 0, bytes.length, 0) === bytes.length);
        fs.fsyncSync(fd);
        verifyStored(0n);
        fs.fchmodSync(fd, 0o400);
        fs.fsyncSync(fd);
        fs.fsyncSync(parent);
        verifyStored(0o400n);
      } finally {
        fs.closeSync(fd);
      }
    } finally {
      fs.closeSync(parent);
    }
  } catch {
    // Never repair or remove a name on failure. Reconcile under its owner.
    throw new Error('BIOMETRIC_PUBLIC_INSTALL_UNPROVEN');
  }
}
