'use strict';
const fs = require('node:fs');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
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
  fs.writeFileSync(join(files.scratch, 'role-inventory.json'), JSON.stringify(plan) + '\n', { flag: 'wx', mode: 0o400 });
}

function removePlaintext(directory) {
  check(fs.lstatSync(directory).isDirectory());
  fs.rmSync(join(directory, 'authenticated.tgz'), { force: true });
  fs.rmdirSync(directory);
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

  // Neither matching copy authenticates the independent custodian's installation pin.
  phase = 'SMS_INSTALLATION_PIN_REQUIRED';
  throw new Error('INDEPENDENT_ROLE_INVENTORY_REJECTED');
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
  checkSmsInstallation(source, metadata);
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
    snapshotSha256: matches[0].sha256, sourceDatabase: { name, oid, systemIdentifier }, owner, roles };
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
    docker(['start', '--attach', id]);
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
    superviseWorker(docker, ['--pull=never',
      '--network=none', '--read-only', '--user=0:0', '--cap-drop=ALL', '--cap-add=DAC_OVERRIDE',
      '--security-opt=no-new-privileges', '--log-driver=none', '--entrypoint=node',
      ...bind(__filename, '/inventory.cjs'), ...bind(sidecar, mounts.metadata), ...bind(archive, mounts.archive),
      ...bind(key, mounts.key), ...bind(scratch, mounts.scratch, false),
      image, '/inventory.cjs', '--worker', sidecar, pin, digest(observed), nonce],
      () => Atomics.wait(pause, 0, 0, 5000), directory);
    phase = 'READBACK';
    check(read(sidecar, maxBytes).equals(observed));
    const result = canonical(join(scratch, 'role-inventory.json'));
    check(result.uid === 0 && (result.mode & 0o7777) === 0o400 && fs.readdirSync(scratch).length === 1);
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
    const child = /^INDEPENDENT_ROLE_INVENTORY_REJECTED (METADATA|DIGEST|DECRYPT|MANIFEST|COMPONENT|SMS_INSTALLATION_PIN_REQUIRED|ROLES|OUTPUT|CLEANUP)$/m.exec(error.stderr?.toString());
    if (child) phase = child[1];
  }
  console.error('INDEPENDENT_ROLE_INVENTORY_REJECTED ' + phase);
  process.exitCode = 1;
});
