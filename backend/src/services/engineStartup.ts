import { createHash } from 'node:crypto';
import { fstatSync, readSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

type EnginePin = Readonly<{
  operation: string;
  release: string;
  commit: string;
  image: string;
  engine: '29.10.2' | '29.2.1';
  nativeClaim: string;
  journal: string;
}>;

// Pin the protected native controller protocol. The controller authenticates
// the receipts before pinning the digest for this probe.
const forward = [
  'BEGIN', 'owner-outage-and-vendor-coverage', 'both-storage-hosts', 'signed-package-chain',
  '29.2.1-runtime-and-immutable-release', 'no-foreign-workloads', 'native-serving-and-recovery',
  'pg-and-control-plane-independent', 'reverse-compatibility', 'observer-readiness',
  'NATIVE_FENCE_INTENT', 'independent-fence', 'inhibit-workers-and-auto-restarts',
  'drain-writers', 'assert-native-closed', 'fresh-encrypted-checkpoint', 'local-decrypt-and-readiness',
  'independent-full-readback-manifest-archive-sidecars', 'mask-units-and-package-hooks',
  'stop-engine-and-socket', 'cold-state-independent-recovery', 'both-storage-hosts',
  'reverify-six-and-roundtrip', 'FORWARD_INTENT',
  'PACKAGE_STARTED', 'PACKAGE_PID', 'PACKAGE_EXIT', 'PACKAGES_FORWARD_VERIFIED',
];
const reverse = [
  ...forward, 'TARGET_FAILED', 'drain-writers', 'assert-native-closed', 'mask-units-and-package-hooks',
  'stop-engine-and-socket', 'checkpoint-still-valid-and-no-later-writes',
  'verify-cold-state-and-original-release', 'both-storage-hosts',
  'reverify-six-and-installed-target-reverse', 'REVERSE_INTENT',
  'PACKAGE_STARTED', 'PACKAGE_PID', 'PACKAGE_EXIT', 'PACKAGES_REVERSE_VERIFIED',
  'restore-compatible-cold-state-and-configuration',
];

function atProbeBoundary(bytes: Buffer, pin: EnginePin) {
  const lines = bytes.toString('latin1').split('\n');
  const phases = pin.engine === '29.10.2' ? forward : reverse;
  if (lines.pop() !== '' || lines.length !== phases.length) return false;
  // Match Journal.record's ordered fields without rounding nanoseconds or
  // accepting duplicate keys. Bind each installation to its own plan receipt.
  const receipts = new Map<number, string>();
  return lines.every((line, index) => {
    const phase = phases[index];
    const prefix = `{"operation": "${pin.operation}", "phase": "${phase}", "ns": `;
    if (!line.startsWith(prefix)) return false;
    const fields = /^[1-9][0-9]{0,19}(.*)\}$/.exec(line.slice(prefix.length))?.[1];
    if (fields === undefined) return false;
    if (phase === 'PACKAGE_STARTED') {
      const version = index < forward.length ? '29.10.2' : '29.2.1';
      const plan = receipts.get(index - 2);
      return !!plan && fields === `, "version": "${version}", "sha256": "${plan}"`;
    }
    if (phase === 'PACKAGE_PID') return /^, "pid": [1-9][0-9]{0,9}$/.test(fields);
    if (phase === 'PACKAGE_EXIT') return fields === ', "status": 0';
    if (/^[A-Z]/.test(phase)) return fields === '';
    const receipt = /^, "sha256": "([a-f0-9]{64})"$/.exec(fields);
    if (!receipt) return false;
    receipts.set(index, receipt[1]);
    return true;
  });
}

/** One-shot contract only. No listener or application dependencies. A trusted
 * host must independently verify ownership and the named marker on every call.
 * No production authority adapter is installed. */
export function probeEngineStartup(expected: EnginePin, markerFd: number, observeOwner: () => EnginePin) {
  try {
    const pin = Object.freeze({ ...expected });
    const matches = (value: string, pattern: RegExp) => typeof value === 'string' && pattern.test(value);
    if (Object.keys(pin).length !== 7
      || !matches(pin.operation, /^[a-zA-Z0-9_-]{1,50}$/)
      || !matches(pin.release, /^[a-zA-Z0-9_-]{1,160}$/)
      || !matches(pin.commit, /^[a-f0-9]{40}$/)
      || !matches(pin.image, /^sha256:[a-f0-9]{64}$/)
      || !matches(pin.nativeClaim, /^[a-f0-9]{64}$/)
      || !matches(pin.journal, /^[a-f0-9]{64}$/)
      || (pin.engine !== '29.10.2' && pin.engine !== '29.2.1')
      || !isDeepStrictEqual(observeOwner(), pin)) throw new Error();
    const stat = fstatSync(markerFd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > 65536) throw new Error();
    const bytes = Buffer.alloc(stat.size);
    if (readSync(markerFd, bytes, 0, bytes.length, 0) !== bytes.length
      || createHash('sha256').update(bytes).digest('hex') !== pin.journal) throw new Error();
    if (!atProbeBoundary(bytes, pin) || !isDeepStrictEqual(observeOwner(), pin)) throw new Error();
    return { operation: pin.operation, engine: pin.engine, ready: false } as const;
  } catch {
    throw new Error('ENGINE_STARTUP_AUTHORITY_UNPROVEN');
  }
}
