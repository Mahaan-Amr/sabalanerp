import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';

export interface WorkstationConfig {
  commandSecretBase64: string;
  activeTransportKeyId: string;
  transportKeysBase64: Record<string, string>;
}
export type ConfigDocument = Record<string, WorkstationConfig>;

const limit = 256 * 1024;
const filename = 'workstations.json';
const validId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const invalid = (): never => { throw new Error('Invalid biometric registry or duplicate credentials'); };

function key(value: unknown): string {
  if (typeof value !== 'string' || value.length !== 44) return invalid();
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length !== 32 || bytes.toString('base64') !== value) return invalid();
  return value;
}

// The registry accepts new identities only. Existing environment entries always stay authoritative.
function parse(text: string, base: ConfigDocument, environment = false): ConfigDocument {
  if (Buffer.byteLength(text) > limit) return invalid();
  let document;
  try { document = JSON.parse(text); } catch { return invalid(); }
  // JSON.parse silently accepts duplicate keys. Identifiers and base64 use plain ASCII.
  if (text.replace(/[\t\r\n ]/g, '') !== JSON.stringify(document)) return invalid();
  if (!document || typeof document !== 'object' || Array.isArray(document)) return invalid();
  const ids = new Set(Object.keys(base).map(id => id.toUpperCase()));
  const keys = new Set(Object.values(base).flatMap(c => [c.commandSecretBase64, ...Object.values(c.transportKeysBase64)]));
  for (const [id, c] of Object.entries(document as ConfigDocument)) {
    if (!validId.test(id) || ids.has(id.toUpperCase()) || !c ||
        Object.keys(c).sort().join(',') !== 'activeTransportKeyId,commandSecretBase64,transportKeysBase64' ||
        typeof c.activeTransportKeyId !== 'string' || !validId.test(c.activeTransportKeyId) ||
        !c.transportKeysBase64 || typeof c.transportKeysBase64 !== 'object' || Array.isArray(c.transportKeysBase64) ||
        (!environment && Object.keys(c.transportKeysBase64).length !== 1) ||
        Object.keys(c.transportKeysBase64).some(name => !validId.test(name)) ||
        !Object.prototype.hasOwnProperty.call(c.transportKeysBase64, c.activeTransportKeyId)) return invalid();
    ids.add(id.toUpperCase());
    for (const secret of [key(c.commandSecretBase64), ...Object.values(c.transportKeysBase64).map(key)]) {
      if (keys.has(secret)) return invalid();
      keys.add(secret);
    }
  }
  return document;
}

export function parseRegistryBase(text: string): ConfigDocument {
  const base = parse(text, {}, true);
  if (!Object.keys(base).length) return invalid();
  return base;
}

export function parseRegistrySnapshot(text: string, base: ConfigDocument): ConfigDocument {
  return parse(text, base);
}

function checkDirectory(directory: string) {
  if (!path.isAbsolute(directory) || fs.realpathSync(directory) !== directory) return invalid();
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || (process.platform !== 'win32' &&
      (stat.uid !== process.getuid!() || (stat.mode & 0o7777) !== 0o700))) return invalid();
}

export function readRegistry(directory: string, base: ConfigDocument, required = false): ConfigDocument {
  checkDirectory(directory);
  const file = path.join(directory, filename);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return required ? invalid() : {};
  if (!stat.isFile() || stat.isSymbolicLink()) return invalid();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  try {
    const actual = fs.fstatSync(fd);
    if (!actual.isFile() || actual.size > limit || actual.nlink > 1 ||
        (process.platform !== 'win32' && (actual.uid !== process.getuid!() || (actual.mode & 0o7777) !== 0o600))) return invalid();
    return parse(fs.readFileSync(fd, 'utf8'), base);
  } finally { fs.closeSync(fd); }
}

export function prepareAddition(directory: string, base: ConfigDocument, expected: string, input: string) {
  const current = readRegistry(directory, base);
  const incoming = parse(input, { ...base, ...current });
  if (Object.keys(incoming).length !== 1 || Object.keys(incoming)[0] !== expected) return invalid();
  const next = JSON.stringify({ ...current, ...incoming });
  if (Buffer.byteLength(next) > limit) return invalid();
  return next;
}

// Called only by the private operator tool. The serving process needs a read-only directory mount.
export function addWorkstation(directory: string, base: ConfigDocument, expected: string, input: string) {
  publish(directory, () => prepareAddition(directory, base, expected, input));
}

// Compare again under the writer lock. Recovery may fill missing entries but never discard a newer one.
export function publishRegistry(directory: string, base: ConfigDocument, before: string | null, after: string) {
  publish(directory, () => {
    const current = readRegistry(directory, base, before !== null);
    if (before === null ? fs.existsSync(path.join(directory, filename)) : JSON.stringify(current) !== before) return invalid();
    const next = parse(after, base);
    for (const [id, config] of Object.entries(current)) {
      if (!Object.prototype.hasOwnProperty.call(next, id) || !isDeepStrictEqual(next[id], config)) return invalid();
    }
    return JSON.stringify(next);
  });
}

function publish(directory: string, prepare: () => string) {
  checkDirectory(directory);
  const lock = path.join(directory, '.register');
  fs.mkdirSync(lock, { mode: 0o700 });
  const pending = path.join(lock, filename);
  try {
    const next = prepare();
    const fd = fs.openSync(pending, 'wx', 0o600);
    try { fs.writeFileSync(fd, next); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(pending, path.join(directory, filename));
    if (process.platform !== 'win32') {
      for (const dir of [lock, directory]) {
        const handle = fs.openSync(dir, 'r');
        try { fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
      }
    }
  } finally {
    fs.rmSync(pending, { force: true });
    fs.rmdirSync(lock);
  }
}
