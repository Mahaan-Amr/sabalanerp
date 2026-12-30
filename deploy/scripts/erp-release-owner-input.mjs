import { Buffer } from 'node:buffer';
import { types } from 'node:util';

const fields = ['enrolledId', 'stagedFleetSha256', 'enrolledCutSha256'];
// Insertion order of _release_performance, including the two identical hashes.
const hashes = [
  'PERFORMANCE_RELEASE_SCHEMA_HASH',
  'PERFORMANCE_RELEASE_POLICY_HASH',
  'PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH',
  'PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH',
];
const failure = () => new Error('ERP_RELEASE_OWNER_INPUT_UNPROVEN');

function select(object, keys) {
  return Object.freeze(Object.fromEntries(keys.map(key => {
    const value = object[key];
    if (!Object.hasOwn(object, key) || typeof value !== 'string' || value.length !== 64 ||
        !/^[0-9a-f]{64}$/.test(value)) throw failure();
    return [key, value];
  })));
}

// One attempt in the private bootstrap, including malformed frames. The
// transport owner still authenticates the peer and rechecks all observations.
let consumed = false;
export function decodeReleaseOwnerInput(bytes) {
  if (consumed) throw failure();
  consumed = true;
  try {
    if (!Buffer.isBuffer(bytes) || types.isSharedArrayBuffer(bytes.buffer) ||
        bytes.length === 0 || bytes.length > 1024) throw failure();
    const input = JSON.parse(bytes.toString('utf8'));
    const enrollment = select(input, fields);
    const performance = select(input.performance, hashes);
    // Rebuild in producer order. This rejects duplicate, reordered, escaped
    // or unknown keys, noncanonical values, whitespace and trailing bytes.
    const canonical = Buffer.from(JSON.stringify({ ...enrollment, performance }), 'ascii');
    if (!canonical.equals(bytes) ||
        performance.PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH !== performance.PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH)
      throw failure();
    return Object.freeze({ ...enrollment, performance });
  } catch {
    throw failure();
  }
}
