import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';

const gib = 1024 ** 3;
const checkedBytes = bytes => {
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error('STORAGE_CAPACITY_INVALID');
  return bytes;
};
const sumBytes = sizes => checkedBytes(sizes.reduce((total, size) => total + checkedBytes(size), 0));

// Reviewed systemRecoveryEngine.copyComponent excludes deployment-* from
// recovery-coordination. Only count the exact known continuation layout here.
// Unknown engines keep the full estimate, including all incident material.
export function excludedCoordinationFile(image, file) {
  const root = '/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data/';
  return image === 'sha256:2f35cb0f631ca81e7d4c99dfde14c80aa713857506b677a819711b65a8e26b92' &&
    file.startsWith(root) && /^deployment-clamav-continuation-[0-9a-f]{32}[/]unit[/]/.test(file.slice(root.length));
}

async function measureTree(file, wal, skipped) {
  const stat = await fs.lstat(file);
  if (stat.isSymbolicLink()) throw new Error('STORAGE_SOURCE_SYMLINK');
  if (stat.isFile()) {
    // Count only ordinary full WAL segments in the same PGDATA traversal.
    // Unknown files and layouts keep the larger estimate.
    if (wal && path.dirname(file) === wal.directory && /^[0-9A-F]{24}$/.test(path.basename(file)) &&
        stat.size === 16 * 1024 ** 2 && stat.nlink === 1) wal.bytes = sumBytes([wal.bytes, stat.size]);
    if (skipped && stat.nlink === 1 && excludedCoordinationFile(skipped.image, file)) {
      skipped.bytes = sumBytes([skipped.bytes, stat.size]);
    }
    return Math.max(stat.size, stat.blocks * 512, 4096);
  }
  if (!stat.isDirectory()) throw new Error('STORAGE_SOURCE_INVALID');
  let size = Math.max(stat.size, stat.blocks * 512, 4096);
  for (const entry of await fs.readdir(file)) size = sumBytes([size, await measureTree(path.join(file, entry), wal, skipped)]);
  return size;
}

// Match deployment-capacity.mjs: charge at least 4 KiB per object and
// preserve the filesystem's 1 GiB margin. This is only the on-volume copy;
// the encrypted package and rollback allocations remain in storage preflight.
export function edgeCheckpointCapacity(directory) {
  const {bsize}=fsSync.statfsSync(directory,{bigint:true});
  if(bsize<=0n)throw Error('STORAGE_CAPACITY_INVALID');
  const reserveBytes=1024n**3n;
  const round=(bytes,unit=bsize)=>((bytes+unit-1n)/unit)*unit;
  // Exclusive operation directory and its temporary staging directory.
  // Allow another destination block for the existing volume root's new entry.
  let snapshotBytes=2n*round(4096n)+bsize, snapshotInodes=2n;
  // Uncompressed GNU tar of both journal and publication roots. The closed inventory
  // fits short names. Reserve an extra header and both end-of-archive blocks.
  const record=512n;
  let archiveSize=3n*record;
  return {
    count(stat) {
      const allocated=stat.blocks*512n;
      const bytes=stat.size>allocated?stat.size:allocated;
      snapshotBytes+=round(bytes>4096n?bytes:4096n);
      snapshotInodes++;
      archiveSize+=record+(stat.isFile()?round(stat.size,record):0n);
    },
    estimate() {
      const archive = round(round(archiveSize, 20n * record));
      return {
        root: directory,
        retained: checkedBytes(Number(archive + round(4096n) + bsize)),
        staging: checkedBytes(Number(archive + snapshotBytes)),
      };
    },
    check(beforeCopy) {
      const disk=fsSync.statfsSync(directory,{bigint:true});
      // Default blocking factor is 20 records. Retain tar space even after
      // state has been copied; packaging is owned by the checkpoint caller.
      const tarBytes=round(round(archiveSize,20n*record));
      const requiredBytes=reserveBytes+tarBytes+(beforeCopy?snapshotBytes:0n);
      const requiredInodes=1n+(beforeCopy?snapshotInodes:0n);
      if(disk.bsize!==bsize || disk.bavail<0n || disk.bavail>disk.blocks ||
        disk.files<=0n || disk.ffree>disk.files || disk.ffree<=requiredInodes ||
        disk.bavail*bsize<requiredBytes)throw Error('ERP_EDGE_CHECKPOINT_CAPACITY_UNPROVEN');
    }
  };
}


// Before drain only count objects. The protected capture revalidates the
// closed inventory and free inodes immediately before making its copy.
export function measureEdgeCheckpoint(repository, directory) {
  const root = path.join(repository, '.deploy-state/erp-blue-green');
  const marker = fsSync.lstatSync(path.join(root, 'adopted.json'), { throwIfNoEntry: false });
  if (!marker) return undefined;
  if (!directory || !marker.isFile() || marker.uid !== 0 || fsSync.realpathSync(root) !== root
    || fsSync.realpathSync(directory) !== directory) throw Error('STORAGE_EDGE_ROOT_INVALID');
  const capacity = edgeCheckpointCapacity(directory);
  const visit = file => {
    const stat = fsSync.lstatSync(file, { bigint: true });
    if (stat.isSocket() && file === path.join(root, 'journals/retirement.sock')) return;
    if (stat.isSymbolicLink() || !(stat.isFile() || stat.isDirectory())) throw Error('STORAGE_EDGE_SOURCE_INVALID');
    capacity.count(stat);
    if (stat.isDirectory()) {
      for (const name of fsSync.readdirSync(file)) visit(path.join(file, name));
    }
  };
  visit(path.join(root, 'publications'));
  visit(path.join(root, 'journals'));
  return capacity.estimate();
}

export function deploymentCapacityRequirements({
  sourceBytes, postgresBytes, rollbackFileBytes, excludedFileBytes = 0, logicalWalBytes = 0, retiringInquiryBytes = 0, recoveryRoot, postgresRoot, dockerRoot, imageRoot = dockerRoot,
  contentRoot = imageRoot, dockerTempRoot = dockerRoot, workRoot = recoveryRoot, packageRoot = recoveryRoot, safetyRoot = recoveryRoot, walRoot = postgresRoot,
  reportRoot = dockerRoot, buildBytes = 0, transfer, edgeCheckpoint,
}) {
  checkedBytes(sourceBytes);
  checkedBytes(postgresBytes);
  checkedBytes(retiringInquiryBytes);
  // The new archive does not yet exist in recovery_coordination. Count it
  // both in checkpoint inputs and on its own volume while the package exists.
  if (edgeCheckpoint) sourceBytes = sumBytes([sourceBytes, edgeCheckpoint.retained]);
  const nonDatabaseBytes = checkedBytes(sourceBytes - postgresBytes);
  // Only directories replaced by systemRecoveryEngine.replaceDirectoryContents
  // have a second copy in safety/. The COMPLETE payload and encrypted package
  // still include all packaged coordination data and the forthcoming Edge archive.
  const businessFileBytes = checkedBytes(rollbackFileBytes ?? nonDatabaseBytes);
  if (sumBytes([businessFileBytes, checkedBytes(excludedFileBytes)]) > nonDatabaseBytes) throw Error('STORAGE_CAPACITY_INVALID');
  // The protected checkpoint also generates a column map (1 MiB) and dormant
  // role snapshot (4 MiB). Neither file exists in the source trees we measure.
  const protectedMetadataBytes = 5 * 1024 ** 2;
  // Preserve the growth margin even on bytes excluded by the engine.
  const checkpoint = sumBytes([Math.ceil(sourceBytes * 1.15) - excludedFileBytes, protectedMetadataBytes]);
  // The COMPLETE logical pg_dump and its tar never contain pg_wal segments.
  // Keep the entire PGDATA allowance for staging and its 25% WAL reserve,
  // full 15% headroom, encrypted archive and independent host reservation.
  if (checkedBytes(logicalWalBytes) > postgresBytes) throw Error('STORAGE_CAPACITY_INVALID');
  const logicalWork = checkedBytes(checkpoint - logicalWalBytes);
  const local = [];
  const allocation = (phase, root, purpose, bytes) => local.push({ phase, root, purpose, bytes: checkedBytes(bytes) });

  // createRecoveryPackage holds the payload, compressed tar and encrypted
  // package concurrently. Validation deletes the decrypted tar before creating
  // its temporary PostgreSQL database. The rollback retains a file safety copy.
  for (const phase of ['capture', 'validate', 'rollback']) {
    allocation(phase, packageRoot, 'encryptedCheckpoint', checkpoint);
    allocation(phase, workRoot, 'checkpointPayload', logicalWork);
    if (phase === 'capture') allocation(phase, workRoot, 'checkpointTar', logicalWork);
    else {
      allocation(phase, postgresRoot, 'stagedDatabase', postgresBytes);
      allocation(phase, walRoot, 'postgresWorkingReserve', Math.ceil(postgresBytes * 0.25));
    }
    if (phase === 'rollback') allocation(phase, safetyRoot, 'rollbackFileCopies', Math.ceil(businessFileBytes * 1.25));
  }
  allocation('validate-extract', packageRoot, 'encryptedCheckpoint', checkpoint);
  allocation('validate-extract', workRoot, 'decryptedTarAndPayload', logicalWork * 2);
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

  const dataPhases = ['capture', 'validate-extract', 'validate', 'rollback', ...retirementPhases];
  if (edgeCheckpoint) {
    allocation('edge-stage', edgeCheckpoint.root, 'edgeStagingAndArchive', edgeCheckpoint.staging);
    for (const phase of dataPhases) allocation(phase, edgeCheckpoint.root, 'edgeArchive', edgeCheckpoint.retained);
    dataPhases.push('edge-stage');
  }
  if (transfer) {
    const { directory, archiveBytes, installArchiveBytes, uncompressedBytes } = transfer;
    for (const phase of ['install', ...dataPhases]) {
      allocation(phase, directory, 'candidateArchivesAndSidecars', archiveBytes);
      allocation(phase, contentRoot, 'candidateContent', installArchiveBytes);
      allocation(phase, imageRoot, 'candidateUnpackedLayers', uncompressedBytes);
    }
    allocation('install', dockerTempRoot, 'dockerLoadWorkspace', Math.max(installArchiveBytes,transfer.loadWorkspaceBytes ?? 0));
  } else if (buildBytes) {
    allocation('build', dockerRoot, 'imageBuildWorkspace', buildBytes);
    for (const phase of ['capture', 'validate-extract', 'validate', 'rollback', ...(edgeCheckpoint ? ['edge-stage'] : [])]) {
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

export function checkpointSizing({ mode, repository, topology, stage, operation }) {
  const qualified = mode === 'plan' && repository === '/opt/sabalanerp' && topology === 'erp-only';
  const preparation = qualified && ((stage === 'maintenance' && operation === 'native-build') ||
    (stage === 'transfer' && ['private-erp-transfer', 'private-frontend-transfer'].includes(operation)));
  // The final native checkpoint uses the same logical dump as preparation.
  const admission = qualified && stage === 'maintenance' && operation === 'native-erp-checkpoint';
  return { logical: preparation || admission, deductWal: preparation || admission };
}

// Exact native ERP-only layout from storage-preflight.sh. Keep the full
// estimate for any other layout, including an Inquiry transition. No size
// or path exclusion can be supplied by an artifact or a CLI option.
function nativeRollbackRoots(postgresRoot, sourceRoots, retiringInquiryRoot, coordination) {
  const volume = name => '/var/lib/docker/volumes/sabalanerp_' + name + '/_data';
  if (postgresRoot !== '/var/lib/sabalan-postgres/data' || retiringInquiryRoot ||
      coordination !== volume('recovery_coordination')) return;
  const replaced = ['backend_uploads', 'backend_storage_contracts', 'backend_storage_hr_hiring',
    'backend_storage_accounting_contracts', 'backend_storage_dispatch_documents',
    'backend_storage_support_tickets', 'backend_storage_performance_exports'].map(volume);
  if (sourceRoots.length === replaced.length + 1 &&
      [...replaced, coordination].every(root => sourceRoots.includes(root))) return replaced;
}

export async function measureDeploymentSources(postgresRoot, sourceRoots, retiringInquiryRoot, coordination, deductWal = true, checkpointImage) {
  if (!sourceRoots.length) throw new Error('STORAGE_SOURCE_INVALID');
  const roots = [...new Set([postgresRoot, ...sourceRoots, ...(retiringInquiryRoot ? [retiringInquiryRoot] : [])])];
  const replaced = nativeRollbackRoots(postgresRoot, sourceRoots, retiringInquiryRoot, coordination);
  const wal = replaced && { directory: path.join(postgresRoot, 'pg_wal'), bytes: 0 };
  const skipped = replaced && checkpointImage && { image: checkpointImage, bytes: 0 };
  const bytes = await Promise.all(roots.map(root => measureTree(root, root === postgresRoot ? wal : undefined,
    root === coordination ? skipped : undefined)));
  return { postgresBytes: bytes[0], sourceBytes: sumBytes(bytes),
    ...(replaced && { excludedFileBytes: skipped?.bytes ?? 0, logicalWalBytes: deductWal ? wal.bytes : 0, rollbackFileBytes: sumBytes(replaced.map(root => bytes[roots.indexOf(root)])) }),
    retiringInquiryBytes: retiringInquiryRoot ? bytes[roots.indexOf(retiringInquiryRoot)] : 0 };
}
