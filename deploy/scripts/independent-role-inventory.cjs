'use strict';
const fs = require('node:fs');
const { join } = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

let phase = 'INPUT';
function check(ok) {
  if (!ok) throw new Error('INDEPENDENT_ROLE_INVENTORY_REJECTED');
}

const digest = data => createHash('sha256').update(data).digest('hex');
const maxBytes = 32 * 1024 ** 2;
const component = 'database/protected-role-acls.json';
const catalog = 'recovery-coordination/deployment-protected-catalog-source.json';
const dormantAcl = 'recovery-coordination/deployment-protected-dormant-acl.json';

function read(file, limit) {
  const stat = fs.lstatSync(file);
  check(stat.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size <= limit);
  return fs.readFileSync(file);
}

// Public worker entry. Production paths and crypto are fixed by the container entrypoint below.
async function inventory(sidecar, pin, files, crypto, observed, nonce = randomUUID()) {
  phase = 'METADATA';
  const raw = read(files.metadata, maxBytes);
  check(digest(raw) === observed);
  const metadata = JSON.parse(raw);
  const { id, releaseId, size, checksum } = metadata;
  check(typeof id === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(id) && metadata.deploymentId === id);
  check(typeof releaseId === 'string' && id === 'deploy-' + releaseId);
  const suffix = releaseId + '/' + id + '.sabrec';
  check(sidecar === '/srv/sabalanerp-recovery/checkpoints/' + suffix + '.json'
    && metadata.remotePath === '/app/deployment-remote/' + suffix && metadata.remoteVerified === true);
  phase = 'DIGEST';
  check(/^[a-f0-9]{64}$/.test(pin) && checksum === pin && size > 0 && size === fs.statSync(files.archive).size
    && await crypto.sha256File(files.archive) === pin);
  check(!fs.readdirSync(files.scratch).length);
  check(/^[a-f0-9-]{36}$/.test(nonce));
  const directory = join(files.scratch, nonce);
  fs.mkdirSync(directory, { mode: 0o700 });
  let plan;
  try {
    plan = await extract(files, pin, metadata, join(directory, 'authenticated.tgz'), crypto);
  } finally {
    const failedPhase = phase;
    phase = 'CLEANUP';
    removePlaintext(directory);
    phase = failedPhase;
  }
  phase = 'OUTPUT';
  if (plan.smsInstallationSha256) {
    // This is a private, untrusted proposal. Only the locked parent publishes
    // the inventory after comparing its own authenticated installation.
    check(__filename === '/inventory.cjs' && process.argv[2] === '--worker' && fs.fstatSync(1).isFIFO());
    process.stdout.write(JSON.stringify(plan) + '\n');
    return;
  }
  fs.writeFileSync(join(files.scratch, 'role-inventory.json'), JSON.stringify(plan) + '\n', { flag: 'wx', mode: 0o400 });
}

function removePlaintext(directory) {
  check(fs.lstatSync(directory).isDirectory());
  fs.rmSync(join(directory, 'authenticated.tgz'), { force: true });
  fs.rmdirSync(directory);
}

// The host compares these bytes against both independent append-only records
// under the original storage lock. The archive worker never receives either
// record, its directory or a writable channel to the independent owner.
function installationBytes(metadata) {
  const { sourceDatabase: db, smsInstallation: installation } = metadata;
  check(db.name === 'sabalanerp' && [db.oid, db.systemIdentifier].every(value =>
    typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value)) && db.oid.length <= 10);
  return Buffer.from(JSON.stringify({ activation_micros: installation.activationMicros,
    database: db.name, databaseOid: db.oid, deployment_id: installation.deploymentId,
    receipt_sha256: installation.receiptSha256, systemIdentifier: db.systemIdentifier,
    target_commit: installation.targetCommit }) + '\n');
}

function independentInstallation(meta, archivePin, lockFd) {
  if (!Object.hasOwn(meta, 'smsInstallation')) return undefined;
  phase = 'SMS_INSTALLATION_PIN_REQUIRED';
  check(hostIdentity('/sys/class/dmi/id/product_uuid') ===
    '70becec97c288df695e8c48ab0bda8ee0b36e974debf0858de019e770cadb90a');
  const root = '/var/lib/sabalanerp-sms-custody';
  const lock = '/run/lock/sabalan-backup-storage.lock';
  const held = fs.fstatSync(lockFd);
  const guard = () => {
    const current = canonical(lock);
    check(current.dev === held.dev && current.ino === held.ino && current.uid === 0 && !(current.mode & 0o022));
    check(fs.readFileSync('/proc/self/fdinfo/' + lockFd, 'utf8').split('\n').some(line =>
      /^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+[a-f0-9]+:[a-f0-9]+:\d+\s+0\s+EOF$/.test(line)));
    for (const dir of ['/', '/var', '/var/lib', root]) {
      const row = fs.lstatSync(dir);
      check(row.isDirectory() && row.uid === 0 && !(row.mode & 0o022));
      if (dir === root) check(row.gid === 0 && (row.mode & 0o7777) === 0o700);
    }
  };
  guard();
  check(typeof meta.id === 'string' && /^deploy-[A-Za-z0-9_-]{1,43}$/.test(meta.id)
    && meta.deploymentId === meta.id && meta.smsInstallation.deploymentId !== meta.id
    && typeof meta.targetCommit === 'string' && /^[a-f0-9]{40}$/.test(meta.targetCommit)
    && meta.checksum === archivePin && meta.remoteVerified === true);
  const readBack = (name, expected) => {
    const file = join(root, name);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const first = fs.fstatSync(fd, { bigint: true });
      check(first.isFile() && first.uid === 0n && first.gid === 0n && first.nlink === 1n &&
        (first.mode & 0o7777n) === 0o400n && first.size <= 16384n && first.size === BigInt(expected.length)
        && first.dev === fs.statSync(root, { bigint: true }).dev);
      const raw = fs.readFileSync(fd);
      check(raw.equals(expected));
      for (const row of [fs.fstatSync(fd, { bigint: true }), fs.lstatSync(file, { bigint: true })])
        for (const field of ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs']) check(first[field] === row[field]);
      return digest(raw);
    } finally { fs.closeSync(fd); }
  };
  const installation = readBack('installation.json', installationBytes(meta));
  const db = meta.sourceDatabase;
  readBack('checkpoint-' + meta.id + '.json', Buffer.from(JSON.stringify({
    checkpoint_sha256: archivePin, database: db.name, databaseOid: db.oid, installation_sha256: installation,
    latest_deployment_id: meta.id, latest_target_commit: meta.targetCommit, systemIdentifier: db.systemIdentifier,
  }) + '\n'));
  guard();
  return installation;
}

function checkSmsInstallation(source, metadata) {
  const installation = source.smsInstallation;
  if (source.migrationName !== '20261228170000_sms_tracking') {
    check(installation === undefined && metadata.smsInstallation === undefined);
    return;
  }
  check(source.physicalColumns === null && source.accountingRowsSha256 === undefined
    && installation && typeof installation === 'object' && !Array.isArray(installation)
    && Object.keys(installation).sort().join(',') === 'activationMicros,deploymentId,receiptSha256,targetCommit'
    && Object.values(installation).every(value => typeof value === 'string')
    && /^deploy-[A-Za-z0-9_-]{1,43}$/.test(installation.deploymentId)
    && /^[a-f0-9]{40}$/.test(installation.targetCommit)
    && /^[1-9][0-9]{0,15}000$/.test(installation.activationMicros)
    && installation.receiptSha256 === source.receiptSha256
    && installation.receiptSha256 === metadata.directCatalogReceiptSha256
    && isDeepStrictEqual(installation, metadata.smsInstallation));

  phase = 'SMS_INSTALLATION_PIN_REQUIRED';
  return digest(installationBytes(metadata));
}

// The archive can exceed the manifest buffer. Verify its actual bytes in
// the authenticated COMPLETE package without writing plaintext or unpacking
// any journal-supplied path. Legacy checkpoints have no edge component.
async function verifyEdgeArchive(tar, manifest, id) {
  const prefix = 'recovery-coordination/erp-edge-' + id + '/';
  const matches = manifest.components.filter(entry => entry.path.startsWith(prefix));
  if (!matches.length) return;
  phase = 'EDGE_ARCHIVE';
  check(matches.length === 1);
  const [entry] = matches;
  check(/^[a-f0-9]{64}$/.test(entry.sha256) && entry.path === prefix + 'state-' + entry.sha256 + '.tar'
    && Number.isSafeInteger(entry.size) && entry.size > 0 && entry.size % 10240 === 0);
  const child = spawn('tar', ['-xOzf', tar, './' + entry.path], {
    stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: process.env.PATH }, timeout: 300000,
  });
  const result = new Promise(resolve => {
    child.once('error', () => resolve(false));
    child.once('close', (code, signal) => resolve(code === 0 && signal === null));
  });
  const hash = createHash('sha256');
  let length = 0;
  try {
    for await (const chunk of child.stdout) {
      length += chunk.length;
      check(length <= entry.size);
      hash.update(chunk);
    }
    check(await result && length === entry.size && hash.digest('hex') === entry.sha256);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await result;
  }
}

async function extract(files, pin, metadata, tar, crypto) {
  const { id, size, manifest, sourceDatabase } = metadata;
  phase = 'DECRYPT';
  await crypto.decryptRecoveryArchive(files.archive, tar, read(files.key, 65536).toString(), pin);

  // Stream literal members to bounded buffers. Never unpack paths to disk.
  const member = (name, maxBuffer = maxBytes) => execFileSync('tar', ['-xOzf', tar, './' + name],
    { maxBuffer, stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH } });
  phase = 'MANIFEST';
  check(manifest.packageType === 'COMPLETE' && isDeepStrictEqual(JSON.parse(member('manifest.json')), manifest));
  await verifyEdgeArchive(tar, manifest, id);
  phase = 'COMPONENT';
  const verified = (entry, limit) => {
    const bytes = member(entry.path, limit);
    check(entry.size === bytes.length && entry.sha256 === digest(bytes));
    return JSON.parse(bytes);
  };
  const certificates = manifest.components.filter(c => c.path === catalog);
  check(certificates.length === 1);
  const source = verified(certificates[0], 1024 ** 2);
  check(source.format === 'sabalan-protected-catalog-source/v1' && source.deploymentId === id
    && isDeepStrictEqual(source.database, sourceDatabase)
    && /^\d{14}_[a-zA-Z0-9_]+$/.test(source.migrationName) && /^[a-f0-9]{64}$/.test(source.receiptSha256)
    && (source.physicalColumns === null || (Array.isArray(source.physicalColumns)
      && source.physicalColumns.every(row => typeof row.name === 'string' && Array.isArray(row.columns)
        && row.columns.every(column => typeof column.name === 'string' && Number.isInteger(column.number))))));
  const smsInstallationSha256 = checkSmsInstallation(source, metadata);
  const matches = manifest.components.filter(c => [component, dormantAcl].includes(c.path));
  check(matches.length === 1);
  const dormant = matches[0].path === dormantAcl;
  const snapshot = verified(matches[0], dormant ? 4 * 1024 ** 2 : maxBytes);
  phase = 'ROLES';
  const { control: owner, roles, objects, version, sourceDatabase: database } = snapshot;
  const identifier = value => typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(value);
  const number = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
  const { name, oid, systemIdentifier } = sourceDatabase;
  check(version === 1 && identifier(name) && database === name && number(oid) && number(systemIdentifier));
  check(identifier(owner) && !/^(?:pg_|public$|current_user$|session_user$|current_role$)/i.test(owner));
  const databases = objects.filter(o => o.kind === 'DATABASE');
  check(databases.length === 1 && databases[0].owner === owner && databases[0].name === '');
  const principals = ['sabalan_allocation_controller', 'sabalan_application_runtime', 'sabalan_sepidar_opening_controller'];
  check(!principals.includes(owner) && Array.isArray(roles) && [2, 3].includes(roles.length));
  roles.forEach((role, i) => {
    const { name, login, connectionLimit, validUntil } = role;
    check(isDeepStrictEqual(role, { name, login, connectionLimit, validUntil })
      && name === principals[i] && typeof login === 'boolean' && (dormant ? !login : i !== 1 || login)
      && Number.isInteger(connectionLimit) && connectionLimit >= -1 && connectionLimit <= 2147483647
      && (validUntil === null || (typeof validUntil === 'string'
        && /^(?:-?infinity|\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d{1,6})?[+-]\d\d(?::\d\d)?)$/.test(validUntil))));
  });
  return { checkpointId: id, ciphertextSha256: pin, ciphertextSize: size,
    snapshotSha256: matches[0].sha256, ...(smsInstallationSha256 && { smsInstallationSha256 }), sourceDatabase: { name, oid, systemIdentifier }, owner, roles };
}
exports.inventory = inventory;

const mounts = { archive: '/archive.sabrec', metadata: '/sidecar.json', key: '/recovery-key', scratch: '/scratch' };

function canonical(file) {
  check(/^\/[A-Za-z0-9._/-]+$/.test(file) && fs.realpathSync(file) === file);
  const stat = fs.lstatSync(file);
  check(stat.isFile() && stat.nlink === 1);
  return stat;
}

function hostIdentity(file) {
  const uuid = fs.readFileSync(file, 'utf8').trim().toLowerCase();
  check(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(uuid) && !/^[0-]+$|^[f-]+$/.test(uuid));
  return digest(uuid);
}

// Only a successful non-forced removal proves this exact daemon-owned
// container can no longer access the archive or scratch. An unavailable
// daemon or ambiguous removal keeps the original lock held for inspection.
function superviseWorker(docker, options, hold, directory) {
  const id = docker(['create', ...options]).trim();
  check(/^[0-9a-f]{64}$/.test(id));
  try {
    return docker(['start', '--attach', id]);
  } finally {
    for (;;) {
      try {
        check(docker(['rm', id]).trim() === id);
        break;
      } catch {
        hold();
      }
    }
    if (fs.lstatSync(directory, { throwIfNoEntry: false })) {
      phase = 'CLEANUP';
      removePlaintext(directory);
      throw new Error('INDEPENDENT_ROLE_INVENTORY_REJECTED');
    }
  }
}
exports.superviseWorker = superviseWorker;

function launch(sidecar, pin, image, key, scratch) {
  check(/^\/srv\/sabalanerp-recovery\/checkpoints\/[A-Za-z0-9_-]{1,160}\/deploy-[A-Za-z0-9_-]{1,160}\.sabrec\.json$/.test(sidecar)
    && /^[a-f0-9]{64}$/.test(pin) && /^sha256:[a-f0-9]{64}$/.test(image));
  phase = 'STORAGE_LOCK';
  const lock = '/run/lock/sabalan-backup-storage.lock';
  const fd = fs.openSync(lock, fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600);
  try {
    const stat = canonical(lock);
    check(stat.uid === 0 && !(stat.mode & 0o022) && stat.ino === fs.fstatSync(fd).ino);
    execFileSync('flock', ['-n', '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] });
    phase = 'SOURCE';
    const archive = sidecar.slice(0, -5);
    canonical(sidecar);
    canonical(archive);
    const observed = read(sidecar, maxBytes);
    const meta = JSON.parse(observed);
    for (const [source, file] of [[meta.sourceMachineUuidSha256, '/sys/class/dmi/id/product_uuid'],
      [meta.sourceKernelBootIdSha256, '/proc/sys/kernel/random/boot_id']]) {
      check(typeof source === 'string' && /^[a-f0-9]{64}$/.test(source) && source !== hostIdentity(file));
    }
    const installation = independentInstallation(meta, pin, fd);
    phase = 'MOUNTS';
    const secret = canonical(key);
    check(secret.uid === 0 && (secret.mode & 0o7777) === 0o400);
    check(/^\/[A-Za-z0-9._/-]+$/.test(scratch) && fs.realpathSync(scratch) === scratch);
    const dir = fs.lstatSync(scratch);
    check(dir.isDirectory() && dir.uid === 0 && (dir.mode & 0o7777) === 0o700 && !fs.readdirSync(scratch).length);
    const script = canonical(__filename);
    check(script.uid === 0 && !(script.mode & 0o022));
    const bind = (src, dst, ro = true) => ['--mount', 'type=bind,src=' + src + ',dst=' + dst + (ro ? ',readonly' : '')];
    phase = 'WORKER';
    const nonce = randomUUID();
    const directory = join(scratch, nonce);
    const docker = args => execFileSync('docker', ['--host', 'unix:///var/run/docker.sock', ...args],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe', fd] });
    const pause = new Int32Array(new SharedArrayBuffer(4));
    for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM']) process.on(signal, () => {});
    const proposal = superviseWorker(docker, ['--pull=never',
      '--network=none', '--read-only', '--user=0:0', '--cap-drop=ALL', '--cap-add=DAC_OVERRIDE',
      '--security-opt=no-new-privileges', '--log-driver=none', '--entrypoint=node',
      ...bind(__filename, '/inventory.cjs'), ...bind(sidecar, mounts.metadata), ...bind(archive, mounts.archive),
      ...bind(key, mounts.key), ...bind(scratch, mounts.scratch, false),
      image, '/inventory.cjs', '--worker', sidecar, pin, digest(observed), nonce],
      () => Atomics.wait(pause, 0, 0, 5000), directory);
    phase = 'READBACK';
    check(read(sidecar, maxBytes).equals(observed));
    check(independentInstallation(meta, pin, fd) === installation);
    const output = join(scratch, 'role-inventory.json');
    if (installation) {
      check(typeof proposal === 'string' && Buffer.byteLength(proposal) <= 16384 && !fs.readdirSync(scratch).length);
      const plan = JSON.parse(proposal);
      check(proposal === JSON.stringify(plan) + '\n' && plan.smsInstallationSha256 === installation &&
        plan.checkpointId === meta.id && plan.ciphertextSha256 === pin && plan.ciphertextSize === meta.size &&
        isDeepStrictEqual(plan.sourceDatabase, meta.sourceDatabase));
      fs.writeFileSync(output, proposal, { flag: 'wx', mode: 0o400 });
    }
    const result = canonical(output);
    check(result.uid === 0 && (result.mode & 0o7777) === 0o400 && fs.readdirSync(scratch).length === 1);
    check(JSON.parse(read(output, 16384)).smsInstallationSha256 === installation);
  } finally {
    fs.closeSync(fd);
  }
}

async function main(args) {
  check(process.platform === 'linux' && process.getuid() === 0);
  process.umask(0o077);
  if (__filename === '/inventory.cjs' && args.length === 5 && args[0] === '--worker') {
    return inventory(args[1], args[2], mounts, require('/app/dist/services/recoveryCrypto.js'), args[3], args[4]);
  }
  check(args.length === 5);
  launch(...args);
}

if (require.main === module) main(process.argv.slice(2)).catch(error => {
  if (phase === 'WORKER') {
    const child = /^INDEPENDENT_ROLE_INVENTORY_REJECTED (METADATA|DIGEST|DECRYPT|MANIFEST|EDGE_ARCHIVE|COMPONENT|SMS_INSTALLATION_PIN_REQUIRED|ROLES|OUTPUT|CLEANUP)$/m.exec(error.stderr?.toString());
    if (child) phase = child[1];
  }
  console.error('INDEPENDENT_ROLE_INVENTORY_REJECTED ' + phase);
  process.exitCode = 1;
});
