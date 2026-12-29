import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

export function required(value, code = 'BIOMETRIC_CONFIGURATION_UNPROVEN') {
  if (!value) throw new Error(code);
}
export const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function privateDocument(file, mode, limit) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd, {bigint: true});
    required(stat.isFile() && stat.uid === 0n && stat.nlink === 1n && Number(stat.mode & 0o7777n) === mode &&
      stat.size <= BigInt(limit) && fs.realpathSync(file) === file);
    const bytes = fs.readFileSync(fd);
    const current = fs.lstatSync(file, {bigint: true});
    required(current.dev === stat.dev && current.ino === stat.ino && current.ctimeNs === stat.ctimeNs);
    return JSON.parse(bytes.toString('utf8'));
  } finally { fs.closeSync(fd); }
}

function read(file) {
  if (!fs.lstatSync(file, {throwIfNoEntry: false})) return null;
  return privateDocument(file, 0o400, 1024);
}

function replace(file, expected, value, createOnlyUntil, onLinked) {
  const tmp = file + '.' + randomUUID() + '.pending';
  const fd = fs.openSync(tmp, 'wx', 0o400);
  let created;
  try {
    fs.writeFileSync(fd, JSON.stringify(value) + '\n');
    fs.fsyncSync(fd);
    if (createOnlyUntil !== undefined) created = fs.fstatSync(fd, {bigint: true});
  } finally { fs.closeSync(fd); }
  required(isDeepStrictEqual(read(file), expected));
  if (createOnlyUntil !== undefined) {
    // Pointer recovery must lose a race to any existing name, including a
    // dangling link. Never fall back to a replacing rename on link failure.
    required(expected === null && Number.isSafeInteger(createOnlyUntil) && createOnlyUntil > Date.now() + 30000);
    const sameName = (name, links) => {
      const observed = fs.lstatSync(name, {bigint: true});
      return observed.dev === created.dev && observed.ino === created.ino && observed.nlink === links;
    };
    required(sameName(tmp, 1n));
    fs.linkSync(tmp, file);
    onLinked();
    required(sameName(file, 2n) && sameName(tmp, 2n));
    fs.unlinkSync(tmp);
  } else fs.renameSync(tmp, file);
  const dir = fs.openSync(path.dirname(file), fs.constants.O_DIRECTORY | fs.constants.O_RDONLY);
  try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
  required(isDeepStrictEqual(read(file), value));
}

// The protected owner already holds the host and database leases. The public
// checkpoint reader accepts exactly these two fields. Never put preparation in it.
export function configurationState(reports) {
  const stat = fs.lstatSync(reports);
  required(process.platform === 'linux' && process.geteuid() === 0 && fs.realpathSync(reports) === reports &&
    stat.isDirectory() && stat.uid === 0 && !(stat.mode & 0o022));
  const pointer = path.join(reports, 'protected-configuration.current.json');
  const preparation = path.join(reports, 'biometric-registry.prepared.json');
  function current() {
    const value = read(pointer);
    if (value !== null) required(Object.keys(value).sort().join() === 'generation,recoveryReference' &&
      Number.isSafeInteger(value.generation) && value.generation > 0 && digest(value.recoveryReference));
    else required(!fs.lstatSync(pointer, {throwIfNoEntry: false}));
    return value;
  }
  // Only inspection may classify a crash between link and unlink. Never
  // make a two-name pointer acceptable to current(), publish() or Compose.
  function inspectGenerationOne() {
    const stat = fs.lstatSync(pointer, {bigint: true, throwIfNoEntry: false});
    if (!stat) return null;
    const names = fs.readdirSync(reports).filter(name => name.startsWith(path.basename(pointer) + '.'));
    const pending = stat.nlink === 2n;
    required(stat.isFile() && stat.uid === 0n && (stat.mode & 0o7777n) === 0o400n &&
      stat.size <= 1024n && fs.realpathSync(pointer) === pointer &&
      (pending ? names.length === 1 && /^protected-configuration\.current\.json\.[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.pending$/.test(names[0]) :
        stat.nlink === 1n && !names.length));
    const sameFile = other => other.dev === stat.dev && other.ino === stat.ino &&
      other.ctimeNs === stat.ctimeNs && other.nlink === stat.nlink;
    const fd = fs.openSync(pointer, fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    try {
      required(sameFile(fs.fstatSync(fd, {bigint: true})));
      const bytes = fs.readFileSync(fd);
      const value = JSON.parse(bytes.toString('utf8'));
      required(value.generation === 1 && digest(value.recoveryReference) &&
        bytes.equals(Buffer.from(JSON.stringify({generation: 1, recoveryReference: value.recoveryReference}) + '\n')));
      if (pending) required(sameFile(fs.lstatSync(path.join(reports, names[0]), {bigint: true})));
      required(sameFile(fs.lstatSync(pointer, {bigint: true})));
      return {value, pending: names[0] ?? null, dev: stat.dev, ino: stat.ino, ctime: stat.ctimeNs};
    } finally { fs.closeSync(fd); }
  }
  async function sealBiometricPreparation(evidence, owner) {
    await owner.guard();
    const previous = current();
    required((previous?.recoveryReference ?? null) === evidence.previous &&
      digest(evidence.reference) && digest(evidence.journalAnchor) && evidence.operationId === owner.operationId);
    const generation = (previous?.generation ?? 0) + Number(evidence.reference !== evidence.previous);
    required(Number.isSafeInteger(generation) && generation > 0);
    const record = { generation, previous: evidence.previous, reference: evidence.reference,
      journalAnchor: evidence.journalAnchor, operationId: owner.operationId };
    required(await owner.pinPreparation(record) === true);
    await owner.guard();
    required(isDeepStrictEqual(current(), previous));
    replace(preparation, read(preparation), record);
    return true;
  }
  async function publish(evidence, owner) {
    await owner.guard();
    const previous = current();
    const next = { generation: evidence.generation, recoveryReference: evidence.recoveryReference };
    if (owner.createOnlyUntil !== undefined) required(previous === null && next.generation === 1 &&
      typeof owner.onLinked === 'function');
    if (isDeepStrictEqual(previous, next) || (!previous && next.generation === 0 && next.recoveryReference === null)) return;
    const pending = read(preparation);
    required(pending && digest(next.recoveryReference) && digest(evidence.journalAnchor) &&
      next.generation === (previous?.generation ?? 0) + 1 && pending.generation === next.generation &&
      pending.previous === (previous?.recoveryReference ?? null) && pending.reference === next.recoveryReference &&
      pending.reference !== pending.previous && await owner.verifyPreparation(pending, evidence) === true);
    await owner.guard();
    required(isDeepStrictEqual(read(preparation), pending));
    replace(pointer, previous, next, owner.createOnlyUntil, owner.onLinked);
  }
  return { current, inspectGenerationOne, sealBiometricPreparation, publish };
}
