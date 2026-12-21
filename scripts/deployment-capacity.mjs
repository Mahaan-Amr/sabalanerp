import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';

const gib = 1024 ** 3;
const checkedBytes = bytes => {
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error('STORAGE_CAPACITY_INVALID');
  return bytes;
};
const sumBytes = sizes => checkedBytes(sizes.reduce((total, size) => total + checkedBytes(size), 0));

async function measureTree(file) {
  const stat = await fs.lstat(file);
  if (stat.isSymbolicLink()) throw new Error('STORAGE_SOURCE_SYMLINK');
  if (stat.isFile()) return Math.max(stat.size, stat.blocks * 512, 4096);
  if (!stat.isDirectory()) throw new Error('STORAGE_SOURCE_INVALID');
  let size = Math.max(stat.size, stat.blocks * 512, 4096);
  for (const entry of await fs.readdir(file)) size = sumBytes([size, await measureTree(path.join(file, entry))]);
  return size;
}

export function deploymentCapacityRequirements({
  sourceBytes, postgresBytes, retiringInquiryBytes = 0, recoveryRoot, postgresRoot, dockerRoot, imageRoot = dockerRoot,
  contentRoot = imageRoot, dockerTempRoot = dockerRoot, workRoot = recoveryRoot, packageRoot = recoveryRoot, safetyRoot = recoveryRoot, walRoot = postgresRoot,
  reportRoot = dockerRoot, buildBytes = 0, transfer,
}) {
  checkedBytes(sourceBytes);
  checkedBytes(postgresBytes);
  checkedBytes(retiringInquiryBytes);
  const businessFileBytes = checkedBytes(sourceBytes - postgresBytes);
  // The protected checkpoint also generates a column map (1 MiB) and dormant
  // role snapshot (4 MiB). Neither file exists in the source trees we measure.
  const protectedMetadataBytes = 5 * 1024 ** 2;
  const checkpoint = sumBytes([Math.ceil(sourceBytes * 1.15), protectedMetadataBytes]);
  const local = [];
  const allocation = (phase, root, purpose, bytes) => local.push({ phase, root, purpose, bytes: checkedBytes(bytes) });

  // createRecoveryPackage holds the payload, compressed tar and encrypted
  // package concurrently. Validation deletes the decrypted tar before creating
  // its temporary PostgreSQL database. The rollback retains a file safety copy.
  for (const phase of ['capture', 'validate', 'rollback']) {
    allocation(phase, packageRoot, 'encryptedCheckpoint', checkpoint);
    allocation(phase, workRoot, 'checkpointPayload', checkpoint);
    if (phase === 'capture') allocation(phase, workRoot, 'checkpointTar', checkpoint);
    else {
      allocation(phase, postgresRoot, 'stagedDatabase', postgresBytes);
      allocation(phase, walRoot, 'postgresWorkingReserve', Math.ceil(postgresBytes * 0.25));
    }
    if (phase === 'rollback') allocation(phase, safetyRoot, 'rollbackFileCopies', Math.ceil(businessFileBytes * 1.25));
  }
  allocation('validate-extract', packageRoot, 'encryptedCheckpoint', checkpoint);
  allocation('validate-extract', workRoot, 'decryptedTarAndPayload', checkpoint * 2);
  allocation('capture', reportRoot, 'reports', 0);
  allocation('capture', dockerRoot, 'controlContainers', 0);

  const retirementPhases = [];
  let remoteRetirementBytes = 0;
  if (retiringInquiryBytes > 0) {
    // The final retained rollback checkpoint and remote SQLite archive overlap.
    // The local integrity check keeps the extracted, encrypted and reopened DB.
    const encryptedSqlite = sumBytes([retiringInquiryBytes, 64 * 1024]);
    remoteRetirementBytes = sumBytes([encryptedSqlite, 64 * 1024]);
    retirementPhases.push('retire-inquiry-extract', 'retire-inquiry-verify');
    for (const phase of retirementPhases) allocation(phase, packageRoot, 'retainedCheckpoint', checkpoint);
    allocation('retire-inquiry-extract', workRoot, 'decryptedCheckpointAndSqlite', sumBytes([checkpoint, retiringInquiryBytes]));
    allocation('retire-inquiry-verify', workRoot, 'sqliteEncryptionAndReadback',
      sumBytes([retiringInquiryBytes, encryptedSqlite, retiringInquiryBytes]));
  }

  if (transfer) {
    const { directory, archiveBytes, installArchiveBytes, uncompressedBytes } = transfer;
    for (const phase of ['install', 'capture', 'validate-extract', 'validate', 'rollback', ...retirementPhases]) {
      allocation(phase, directory, 'candidateArchivesAndSidecars', archiveBytes);
      allocation(phase, contentRoot, 'candidateContent', installArchiveBytes);
      allocation(phase, imageRoot, 'candidateUnpackedLayers', uncompressedBytes);
    }
    allocation('install', dockerTempRoot, 'dockerLoadWorkspace', Math.max(installArchiveBytes,transfer.loadWorkspaceBytes ?? 0));
  } else if (buildBytes) {
    allocation('build', dockerRoot, 'imageBuildWorkspace', buildBytes);
    for (const phase of ['capture', 'validate-extract', 'validate', 'rollback']) {
      allocation(phase, dockerRoot, 'installedBuildReserve', buildBytes);
    }
  }
  return { local, remoteBytes: sumBytes([checkpoint, Math.ceil(checkpoint * 0.05), remoteRetirementBytes]) };
}

async function existingDirectory(root) {
  if (!path.isAbsolute(root) || path.normalize(root) !== root) throw new Error('STORAGE_ROOT_INVALID');
  let directory = root;
  for (;;) {
    let stat;
    try { stat = await fs.lstat(directory); }
    catch (error) {
      if (error.code !== 'ENOENT' || directory === path.dirname(directory)) throw error;
      directory = path.dirname(directory);
      continue;
    }
    if (!stat.isDirectory() || await fs.realpath(directory) !== directory) throw new Error('STORAGE_ROOT_INVALID');
    return { directory, device: stat.dev };
  }
}

export async function filesystemCapacities(requirements, { reserveBytes = gib } = {}) {
  const roots = await Promise.all([...new Set(requirements.map(entry => entry.root))].map(async root => [root, await existingDirectory(root)]));
  const locations = new Map(roots);
  const mounts = new Map();
  for (const { phase, root, purpose, bytes } of requirements) {
    const { device, directory } = locations.get(root);
    if (!mounts.has(device)) mounts.set(device, { directory, roots: new Set(), phases: new Map() });
    const mount = mounts.get(device);
    mount.roots.add(root);
    if (!mount.phases.has(phase)) mount.phases.set(phase, []);
    mount.phases.get(phase).push({ purpose, bytes });
  }
  return await Promise.all([...mounts.values()].map(async ({ directory, roots, phases }) => {
    const observed = await fs.statfs(directory);
    const availableBytes = checkedBytes(observed.bavail * observed.bsize);
    const peaks = [...phases].map(([phase, allocations]) => ({
      phase, allocations,
      requiredBytes: sumBytes([reserveBytes, ...allocations.map(entry => entry.bytes)]),
    }));
    const peak = peaks.reduce((largest, current) => current.requiredBytes > largest.requiredBytes ? current : largest);
    return {
      roots: [...roots], phase: peak.phase, allocations: peak.allocations, reserveBytes,
      requiredBytes: peak.requiredBytes, availableBytes, shortfallBytes: Math.max(0, peak.requiredBytes - availableBytes),
    };
  }));
}

export async function readTransferCapacityPlan(file, repository) {
  const fromDescriptor = file === '/proc/self/fd/8';
  const source = fromDescriptor ? 8 : fsSync.openSync(file, fsSync.constants.O_RDONLY | fsSync.constants.O_NOFOLLOW | fsSync.constants.O_NONBLOCK);
  try {
    const stat = fsSync.fstatSync(source);
    if (stat.uid !== 0 || !stat.isFile() || (stat.mode & 0o777) !== 0o400 || stat.nlink > 1 || stat.size < 1 || stat.size > 4096) {
      throw new Error('STORAGE_TRANSFER_PLAN_INVALID');
    }
    if (!fromDescriptor && (!path.isAbsolute(file) || await fs.realpath(file) !== file || stat.nlink !== 1)) throw new Error('STORAGE_TRANSFER_PLAN_INVALID');
    const raw = Buffer.alloc(stat.size);
    if (fsSync.readSync(source, raw, 0, raw.length, 0) !== raw.length) throw new Error('STORAGE_TRANSFER_PLAN_INVALID');
    const result = JSON.parse(raw);
    const native = fromDescriptor && result.format === 'sabalan-storage-transfer/v2'
      && process.env.DEPLOYMENT_STORAGE_STAGE === 'private-erp-transfer';
    if (native) {
      if (Object.keys(result).sort().join(',') !== 'archiveBytes,directory,format,installArchiveBytes,loadWorkspaceBytes,uncompressedBytes'
        || checkedBytes(result.loadWorkspaceBytes)<result.installArchiveBytes) throw new Error('STORAGE_TRANSFER_PLAN_INVALID');
    } else if (Object.keys(result).sort().join(',') !== 'archiveBytes,directory,format,installArchiveBytes,uncompressedBytes'
      || result.format !== 'sabalan-storage-transfer/v1') throw new Error('STORAGE_TRANSFER_PLAN_INVALID');
    const state = path.join(repository, '.deploy-state');
    const directory = result.directory;
    if (typeof directory !== 'string' || path.normalize(directory) !== directory
      || !directory.startsWith(state + path.sep)) throw new Error('STORAGE_TRANSFER_DIRECTORY_INVALID');
    const existing = await existingDirectory(directory);
    if (existing.directory !== state && !existing.directory.startsWith(state + path.sep)) {
      throw new Error('STORAGE_TRANSFER_DIRECTORY_INVALID');
    }
    if (existing.directory === directory) {
      const owned = await fs.lstat(directory);
      if (owned.uid !== 0 || (owned.mode & 0o777) !== 0o700) throw new Error('STORAGE_TRANSFER_DIRECTORY_INVALID');
    }
    for (const key of ['archiveBytes', 'installArchiveBytes', 'uncompressedBytes']) checkedBytes(result[key]);
    return result;
  } finally {
    if (!fromDescriptor) fsSync.closeSync(source);
  }
}

export async function measureDeploymentSources(postgresRoot, sourceRoots, retiringInquiryRoot) {
  if (!sourceRoots.length) throw new Error('STORAGE_SOURCE_INVALID');
  const roots = [...new Set([postgresRoot, ...sourceRoots, ...(retiringInquiryRoot ? [retiringInquiryRoot] : [])])];
  const bytes = await Promise.all(roots.map(root => measureTree(root)));
  return { postgresBytes: bytes[0], sourceBytes: sumBytes(bytes),
    retiringInquiryBytes: retiringInquiryRoot ? bytes[roots.indexOf(retiringInquiryRoot)] : 0 };
}
