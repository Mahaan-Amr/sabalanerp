import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { digest, required } from './biometric-registry-state.mjs';

// Internal reader only. The owner fixes the kind and challenge, verifies the
// envelope and binding synchronously, then checks freshness again after read.
export function matchedReview({remote, kind, challenge, guard}, inspect) {
  required(typeof kind === 'string' && /^[a-z][a-z0-9-]*$/.test(kind) &&
    typeof guard === 'function' && typeof inspect === 'function' &&
    ['format', 'kind', 'operationId'].every(key => !Object.hasOwn(challenge, key)));
  const binding = structuredClone(challenge);
  const mount = fs.lstatSync(remote, {bigint: true});
  const directory = () => {
    const st = fs.lstatSync(remote, {bigint: true});
    required(st.isDirectory() && st.dev === mount.dev && st.ino === mount.ino &&
      st.uid === mount.uid && st.mode === mount.mode && fs.realpathSync(remote) === remote);
  };
  const identity = st => [st.dev, st.ino, st.uid, st.mode, st.nlink, st.size, st.ctimeNs, st.mtimeNs];
  function bytes(file) {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const st = fs.fstatSync(fd, {bigint: true});
      required(st.isFile() && st.dev === mount.dev && st.uid === mount.uid && st.nlink === 1n &&
        !(st.mode & 0o077n) && st.size > 0n && st.size <= 65536n && fs.realpathSync(file) === file);
      const data = Buffer.alloc(65537);
      const size = fs.readSync(fd, data);
      const pin = identity(st);
      required(BigInt(size) === st.size && same(identity(fs.fstatSync(fd, {bigint: true})), pin) &&
        same(identity(fs.lstatSync(file, {bigint: true})), pin));
      return {raw: data.subarray(0, size), pin};
    } finally { fs.closeSync(fd); }
  }
  function pair() {
    directory();
    required(same(challenge, binding));
    let match;
    for (const name of fs.readdirSync(remote)) {
      const operationId = name.slice(0, 64);
      if (!digest(operationId) || name !== operationId + '-' + kind + '.json') continue;
      const expected = Buffer.from(JSON.stringify({format: 'sabalan-biometric-review/v1', kind, operationId,
        ...binding}) + '\n');
      const file = path.join(remote, name);
      if (fs.lstatSync(file).size !== expected.length) continue;
      const request = bytes(file);
      if (!request.raw.equals(expected)) continue;
      required(!match);
      match = {operationId, request};
    }
    required(match);
    const decision = bytes(path.join(remote, match.operationId + '-' + kind + '.signed'));
    directory();
    return {...match, decision};
  }
  let retained;
  return Object.freeze({async read(selector) {
    required(selector === kind);
    await guard();
    const current = pair();
    retained ??= current;
    required(same(current, retained));
    const result = inspect({operationId: current.operationId,
      request: Buffer.from(current.request.raw), decision: Buffer.from(current.decision.raw)});
    required(typeof result?.then !== 'function');
    await guard();
    required(same(pair(), retained));
    return result;
  }});
}
