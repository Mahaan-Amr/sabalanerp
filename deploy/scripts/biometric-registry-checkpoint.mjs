const schema = 'sabalan-biometric-registry/v1';

export function snapshot(base, entries) {
  return Buffer.from(JSON.stringify({ schema, base, entries }));
}

export async function readBack(lease, ref, expected) {
  const local = await lease.openLocal(ref);
  const remote = await lease.openIndependent(ref);
  if (!(Buffer.isBuffer(local) && Buffer.isBuffer(remote) && local.length <= 525000 &&
    local.equals(remote) && (!expected || expected.equals(remote)))) {
    throw new Error('Biometric checkpoint readback rejected');
  }
  return remote;
}
