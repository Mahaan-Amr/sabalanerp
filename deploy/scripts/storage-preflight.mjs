import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deploymentCapacityRequirements, filesystemCapacities, measureDeploymentSources, readTransferCapacityPlan } from '../../scripts/deployment-capacity.mjs';
import { assertRetainedCheckpointPairs, dockerStorageAdapter, executeStorageCleanup, planStorageCleanup } from '../../scripts/deployment-storage.mjs';

export async function readBrowserServingImages({repository, project, containers, journalRoots = []}) {
  const legacy = path.join(repository, '.deploy-state/online-publications');
  const erpDirectory = path.join(repository, '.deploy-state/erp-blue-green');
  const erp = path.join(erpDirectory, 'publications');
  const roots = new Map([[legacy, false], [erp, fs.lstatSync(path.join(erpDirectory, 'adopted.json'), {throwIfNoEntry:false}) !== undefined]]);
  for (const container of containers) {
    if (container.Config?.Labels?.['com.docker.compose.project'] !== project) continue;
    for (const mount of container.Mounts ?? []) {
      if (['/run/sabalan-publications','/run/sabalan-erp-publications'].includes(mount.Destination)) {
        if (!path.isAbsolute(mount.Source)) throw Error('STORAGE_BROWSER_PUBLICATION_ROOT_INVALID');
        roots.set(mount.Source, true);
      }
    }
  }
  const images = new Set();
  for (const [root, required] of roots) {
    let entries;
    try { entries = fs.readdirSync(root); }
    catch (error) {
      if (error.code === 'ENOENT' && !required) continue;
      throw error;
    }
    if (!entries.length) {
      if (required) throw Error('STORAGE_BROWSER_PUBLICATION_MISSING');
      continue;
    }
    if (entries.some(name => name.startsWith('.prepared-'))) throw Error('STORAGE_BROWSER_PUBLICATION_PENDING');
    const {BrowserRoutingStore} = await import('./browser-routing-store.mjs');
    const registry = await new BrowserRoutingStore({directory:root}).read();
    for (const build of registry.builds) images.add(build.image);
    for (const binding of registry.apiBindings ?? []) images.add(binding.image);
  }
  if (fs.lstatSync(path.join(repository,'.deploy-state/erp-edge-history'),{throwIfNoEntry:false})) {
    const {readArchivedErpEpochs} = await import('./erp-edge-epochs.mjs');
    for (const epoch of await readArchivedErpEpochs(repository, journalRoots)) {
      if (Date.now() >= epoch.supportUntil) continue;
      for (const build of epoch.builds) images.add(build.image);
      for (const binding of epoch.publication.registry.apiBindings) images.add(binding.image);
    }
  }
  return [...images];
}

export function forecastInventory(inventory) {
  const plan = planStorageCleanup(inventory);
  const qualifiedHolds = {};
  for (const { reason } of inventory.qualified.held) {
    qualifiedHolds[reason] = (qualifiedHolds[reason] ?? 0) + 1;
  }
  return {
    eligibleContainers: plan.containers.length,
    eligibleImages: plan.images.length,
    eligibleQualifiedRoles: inventory.qualified.eligible.length,
    protectedReferences: new Set(inventory.protectedImages).size,
    qualifiedHolds,
  };
}

export function nativeRetirementAuthority({ stage, mode, repository, manageRetries, watch, roots, source }) {
  if (stage !== 'retire' || mode !== 'apply' || repository !== '/opt/sabalanerp' || !manageRetries || watch !== '1'
    || roots.length !== 2 || roots[0] !== '/var/lib/docker/volumes/sabalanerp_backend_recovery/_data/packages'
    || roots[1] !== '/mnt/sabalanerp-independent-recovery' || !/^sabalan-backup@[A-Za-z0-9._:-]+:\/checkpoints$/.test(source)) {
    throw new Error('STORAGE_NATIVE_MUTATION_NOT_ADMITTED');
  }
  let mount;
  return () => {
    const current = execFileSync('/usr/bin/findmnt', ['--noheadings', '--raw', '--output',
      'ID,SOURCE,FSTYPE,TARGET', '--target', roots[1]], { timeout: 8000, encoding: 'utf8' }).trim();
    mount ??= current;
    if (mount !== current || !/^\d+ /.test(current)
      || current.slice(current.indexOf(' ') + 1) !== [source, 'fuse.sshfs', roots[1]].join(' ')) {
      throw new Error('STORAGE_BACKUP_MOUNT_IDENTITY_MISMATCH');
    }
    return observeNativeRetention('--retirement');
  };
}

function observeNativeRetention(command = '--retention') {
  const script = fileURLToPath(new URL('./storage-native.py', import.meta.url));
  return execFileSync('/usr/bin/python3', ['-IB', script, command], {
    env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin' }, timeout: 180_000, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe', ...Array(6).fill('ignore'), 9],
  }).trimEnd();
}

export async function nativeRetentionInventory(roots, observe, scan) {
  const before = observe();
  if (roots.length !== 2 || !/^[a-f0-9]{64}( sha256:[a-f0-9]{64}){3}$/.test(before)) {
    throw new Error('STORAGE_NATIVE_AUTHORITY_UNPROVEN');
  }
  await assertRetainedCheckpointPairs(...roots, { minimum: 2, readback: true });
  const inventory = await scan(before.split(' ').slice(1));
  if (observe() !== before) throw new Error('STORAGE_NATIVE_AUTHORITY_CHANGED');
  return inventory;
}

export async function storagePreflight(args) {
  const values = new Map();
  const allowed = new Set(['--native-backup-source', '--lock-file', '--lock-fd', '--checkpoint-root', '--journal-root', '--project', '--storage-root', '--required-bytes', '--document', '--protected-image', '--audit', '--mode', '--stage', '--repository-root', '--postgres-root', '--recovery-root', '--source-root', '--report-root', '--transfer-plan', '--image-root', '--content-root', '--forecast-image-bytes', '--retiring-inquiry-root', '--qualified-retention', '--scanner-coordination-root']);
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    if (!allowed.has(key) || args[index + 1] === undefined) throw new Error('STORAGE_ARGUMENT_INVALID');
    values.set(key, [...(values.get(key) ?? []), args[index + 1]]);
  }
  const one = key => {
    const entries = values.get(key);
    if (entries?.length !== 1 || !entries[0]) throw new Error(`STORAGE_ARGUMENT_REQUIRED:${key}`);
    return entries[0];
  };
  const lockPath = fs.realpathSync(one('--lock-file'));
  const lockDescriptor = Number(one('--lock-fd'));
  if (!Number.isInteger(lockDescriptor) || lockDescriptor < 3 || lockDescriptor > 20) throw new Error('STORAGE_LOCK_INVALID');
  const assertLock = async () => {
    const file = fs.statSync(lockPath, { bigint: true });
    const descriptor = fs.fstatSync(lockDescriptor, { bigint: true });
    if (file.dev !== descriptor.dev || file.ino !== descriptor.ino) throw new Error('STORAGE_LOCK_INVALID');
    const held = fs.readFileSync(`/proc/self/fdinfo/${lockDescriptor}`, 'utf8');
    const locks = held.matchAll(/^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+[0-9a-f]+:[0-9a-f]+:(\d+)\s+0\s+EOF\s*$/gm);
    if (![...locks].some(row => row[1] === String(descriptor.ino))) throw new Error('STORAGE_LOCK_INVALID');
  };
  await assertLock();
  const checkpointRoots = values.get('--checkpoint-root');
  if (!checkpointRoots?.length) throw new Error('STORAGE_CHECKPOINT_ROOT_REQUIRED');
  const project = one('--project');
  const storageRoot = one('--storage-root');
  const requiredBytes = Number(one('--required-bytes'));
  if (!Number.isSafeInteger(requiredBytes) || requiredBytes < 0) throw new Error('STORAGE_CAPACITY_INVALID');
  const readBrowserImages = async containers => {
    if (!values.has('--repository-root')) return [];
    return readBrowserServingImages({repository:one('--repository-root'),project,containers,journalRoots:values.get('--journal-root')});
  };
  let qualifiedRepository;
  if (values.has('--qualified-retention')) {
    if (one('--qualified-retention') !== 'production' || project !== 'sabalanerp' || lockDescriptor !== 9
      || process.platform !== 'linux' || process.getuid() !== 0 || process.env.DOCKER_HOST || process.env.DOCKER_CONTEXT
      || !values.has('--journal-root')) throw new Error('STORAGE_QUALIFIED_CONTEXT_INVALID');
    qualifiedRepository = one('--repository-root');
    const { assertLock: assertDeploymentLock } = await import('./maintenance-image-selection.mjs');
    assertDeploymentLock(qualifiedRepository);
  }
  const scannerCoordination = values.has('--scanner-coordination-root') ? one('--scanner-coordination-root') : undefined;
  if (scannerCoordination && !qualifiedRepository) throw new Error('STORAGE_QUALIFIED_CONTEXT_INVALID');
  const manageRetries = process.env.SABALAN_STORAGE_MANAGE === '1' && ['forecast', 'retire'].includes(one('--stage'));
  const makeAdapter = (serving = [], nativeAuthority) => dockerStorageAdapter({
    project, storageRoot, checkpointRoots, documents: values.get('--document') ?? [],
    journalRoots: values.get('--journal-root') ?? [], readBrowserImages, qualifiedRepository, manageRetries,
    scannerCoordination, nativeAuthority,
    protectedImages: [...serving, ...(values.get('--protected-image') ?? [])], auditPath: one('--audit'), assertLock,
  });
  const mode = one('--mode');
  if (!['plan', 'apply', 'forecast', 'measure'].includes(mode)) throw new Error('STORAGE_MODE_INVALID');
  const stage = values.has('--stage') ? one('--stage') : null;
  if (stage && !['maintenance', 'transfer', 'forecast', 'retire'].includes(stage)) throw new Error('STORAGE_STAGE_INVALID');
  if (stage && (mode === 'forecast') !== (stage === 'forecast')) throw new Error('STORAGE_STAGE_INVALID');
  const nativeData = values.has('--postgres-root') && one('--postgres-root') === '/var/lib/sabalan-postgres/data';
  const nativeHost = qualifiedRepository === '/opt/sabalanerp' && [
    '/etc/sabalan-postgres', '/run/sabalan-postgres', '/var/lib/sabalan-postgres',
    '/etc/sabalan-ingress', '/run/sabalan-ingress', '/etc/sabalan-runtime/native-recovery.json',
  ].some(marker => fs.lstatSync(marker, { throwIfNoEntry: false }));
  let nativeAuthority;
  if (mode === 'apply' && (nativeHost || nativeData || values.has('--native-backup-source'))) {
    if (!nativeData || !values.has('--native-backup-source')) throw new Error('STORAGE_NATIVE_MUTATION_NOT_ADMITTED');
    nativeAuthority = nativeRetirementAuthority({ stage, mode, repository: qualifiedRepository, manageRetries,
      watch: process.env.SABALAN_STORAGE_WATCH, roots: checkpointRoots, source: one('--native-backup-source') });
  }
  const adapter = makeAdapter([], nativeAuthority);
  if (stage && mode !== 'forecast') {
    if (checkpointRoots.length !== 2) throw new Error('STORAGE_CHECKPOINT_ROOT_REQUIRED');
    await assertRetainedCheckpointPairs(checkpointRoots[0], checkpointRoots[1], { minimum: manageRetries ? 2 : 0, native: Boolean(nativeAuthority) });
  }

  if (mode === 'measure' && (stage !== 'maintenance' || !qualifiedRepository
    || one('--postgres-root') !== '/var/lib/sabalan-postgres/data')) throw new Error('STORAGE_NATIVE_BACKUP_INVALID');
  if (stage === 'retire') {
    if (!qualifiedRepository || mode !== 'apply') throw new Error('STORAGE_QUALIFIED_CONTEXT_INVALID');
    return { ok: true, project, mode, stage, ...await executeStorageCleanup(adapter, { qualifiedOnly: true }) };
  }

  let requirements = async () => ({ local: [{ phase: 'checkpoint', root: storageRoot, bytes: requiredBytes, purpose: 'checkpoint' }] });
  if (stage) {
    const repository = one('--repository-root');
    const postgresRoot = one('--postgres-root');
    const recoveryRoot = one('--recovery-root');
    const sourceRoots = values.get('--source-root') ?? [];
    const imageRoot = values.has('--image-root') ? one('--image-root') : storageRoot;
    const contentRoot = values.has('--content-root') ? one('--content-root') : imageRoot;
    const transfer = stage === 'transfer' ? await readTransferCapacityPlan(one('--transfer-plan'), repository)
      : stage === 'forecast' ? {
        directory: path.join(repository, '.deploy-state'),
        archiveBytes: Number(one('--forecast-image-bytes')), installArchiveBytes: Number(one('--forecast-image-bytes')),
        uncompressedBytes: Number(one('--forecast-image-bytes')),
      } : undefined;
    requirements = async () => deploymentCapacityRequirements({
      ...await measureDeploymentSources(postgresRoot, sourceRoots, values.has('--retiring-inquiry-root') ? one('--retiring-inquiry-root') : undefined),
      postgresRoot, recoveryRoot, dockerRoot: storageRoot, reportRoot: one('--report-root'), imageRoot, contentRoot,
      dockerTempRoot: path.join(storageRoot, 'tmp'),
      workRoot: path.join(recoveryRoot, 'work'), packageRoot: path.join(recoveryRoot, 'packages'),
      safetyRoot: path.join(recoveryRoot, 'safety'), walRoot: path.join(postgresRoot, 'pg_wal'),
      buildBytes: requiredBytes, transfer,
    });
  }
  const estimate = await requirements();
  const reserve = stage ? undefined : { reserveBytes: 0 };
  const capacityBefore = await filesystemCapacities(estimate.local, reserve);
  const cleanup = mode === 'apply' ? await executeStorageCleanup(adapter)
    : mode === 'plan' ? { plan: planStorageCleanup(await adapter.snapshot()) } : {};
  const measured = mode === 'apply' && stage ? await requirements() : estimate;
  const capacity = mode === 'apply' ? await filesystemCapacities(measured.local, reserve) : capacityBefore;
  const tightest = capacity.reduce((left, right) =>
    right.availableBytes - right.requiredBytes < left.availableBytes - left.requiredBytes ? right : left);
  const sufficient = tightest.shortfallBytes === 0;
  const result = {
    ok: mode === 'forecast' || sufficient, project, mode, ...(stage ? { stage, remoteRequiredBytes: measured.remoteBytes } : {}),
    ...cleanup, requiredBytes: tightest.requiredBytes, availableBytes: tightest.availableBytes, capacityBefore, capacity, sufficient,
  };
  const forecastSnapshot = async () => {
    if (!manageRetries || one('--postgres-root') !== '/var/lib/sabalan-postgres/data') return adapter.snapshot();
    if (qualifiedRepository !== '/opt/sabalanerp') throw new Error('STORAGE_NATIVE_AUTHORITY_UNPROVEN');
    return nativeRetentionInventory(checkpointRoots, observeNativeRetention, serving => makeAdapter(serving).snapshot());
  };
  if (mode === 'forecast') return {
    ...result,
    ...(qualifiedRepository ? productionFreeSpace() : {}),
    ...(qualifiedRepository && process.env.SABALAN_STORAGE_WATCH === '1'
      ? { inventory: forecastInventory(await forecastSnapshot()) } : {}),
    ...(sufficient ? {} : { warning: 'STORAGE_NEXT_RELEASE_CAPACITY', action: 'Reclaim verified eligible artifacts or add usable capacity before the next release.' }),
  };
  if (mode === 'measure') {
    if (!sufficient) throw new Error('STORAGE_CAPACITY_INSUFFICIENT');
    return result;
  }
  const report = {
    capacityBefore, capacity, shortfallBytes: tightest.shortfallBytes,
    observedReclaimedBytes: cleanup.observedReclaimedBytes, protectedAllocations: cleanup.protectedAllocations,
    held: cleanup.qualified?.held,
  };
  await adapter.record({
    event: 'CAPACITY_CHECK', requiredBytes: result.requiredBytes, availableBytes: result.availableBytes, sufficient,
    ...report, ...(stage ? { stage, remoteRequiredBytes: measured.remoteBytes } : {}),
  });
  if (!sufficient) throw Object.assign(new Error('STORAGE_CAPACITY_INSUFFICIENT'), { report });
  return result;
}

function verifyBackup(target, mode, bytes, input = fs.readFileSync(0, 'utf8')) {
  if (mode === 'measure' && target === 'production') {
    const forecast = verifyBackup(target, 'forecast', bytes, input);
    if (!forecast.sufficient) throw new Error('STORAGE_BACKUP_CAPACITY_INSUFFICIENT');
    return forecast;
  }
  const invalid = new Error('STORAGE_BACKUP_RECEIPT_INVALID');
  let receipt;
  try { receipt = JSON.parse(input); } catch { throw invalid; }
  const project = target === 'qa' ? 'sabalanerp-qa-backup' : 'sabalanerp-backup';
  const required = Number(bytes);
  const available = receipt?.availableBytes;
  const capacity = receipt?.capacity;
  if (!['qa', 'production'].includes(target) || !['forecast', 'apply'].includes(mode)
    || !Number.isSafeInteger(required) || required < 0 || !Number.isSafeInteger(available) || available < 0
    || receipt.ok !== true || receipt.project !== project || receipt.mode !== mode
    || receipt.requiredBytes !== required || receipt.sufficient !== (available >= required)
    || (mode === 'apply' && !receipt.sufficient) || !Array.isArray(capacity) || capacity.length !== 1
    || capacity[0]?.requiredBytes !== required || capacity[0].availableBytes !== available
    || capacity[0].shortfallBytes !== Math.max(0, required - available)) throw invalid;
  return receipt.sufficient ? receipt : { ...receipt, warning: 'STORAGE_NEXT_RELEASE_CAPACITY' };
}

// Report headroom separately. It never authorizes cleanup or changes release admission.
function headroomFor(rootFreeBytes) {
  if (!Number.isSafeInteger(rootFreeBytes) || rootFreeBytes < 0) throw Error('STORAGE_ROOT_FREE_INVALID');
  const GiB = 1024 ** 3;
  return { toFloorBytes: Math.max(0, 20 * GiB - rootFreeBytes),
    toGoalBytes: Math.max(0, 25 * GiB - rootFreeBytes) };
}

function productionFreeSpace() {
  const { bavail, bsize } = fs.statfsSync('/', { bigint: true });
  const rootFreeBytes = Number(bavail * bsize);
  return { rootFreeBytes, headroom: headroomFor(rootFreeBytes) };
}

function watchForecast() {
  const invalid = new Error('STORAGE_WATCH_RECEIPT_INVALID');
  const rows = fs.readFileSync(0, 'utf8').trim().split('\n');
  if (rows.length !== 3) throw invalid;
  const prerequisites = JSON.parse(rows[0]);
  const local = JSON.parse(rows[1]);
  const count = value => Number.isSafeInteger(value) && value >= 0;
  const { eligibleContainers, eligibleImages, eligibleQualifiedRoles, protectedReferences, qualifiedHolds } = local.inventory ?? {};
  if (prerequisites.format !== 'sabalan-host-backup-retention-prerequisites/v1'
    || prerequisites.inspected !== true || prerequisites.sshStarted !== false || prerequisites.mutation !== false
    || local.ok !== true || local.project !== 'sabalanerp' || local.stage !== 'forecast' || local.mode !== 'forecast'
    || !count(local.remoteRequiredBytes) || !Array.isArray(local.capacity) || !local.capacity.length
    || !qualifiedHolds || typeof qualifiedHolds !== 'object' || Array.isArray(qualifiedHolds)
    || !Object.keys(qualifiedHolds).every(key => /^[a-z-]+$/.test(key))
    || ![eligibleContainers, eligibleImages, eligibleQualifiedRoles, protectedReferences,
      ...Object.values(qualifiedHolds)].every(count)) throw invalid;
  const backup = verifyBackup('production', 'forecast', local.remoteRequiredBytes, rows[2]);
  const summarize = ({ requiredBytes, availableBytes, shortfallBytes }) => {
    if (!count(requiredBytes) || !count(availableBytes)
      || shortfallBytes !== Math.max(0, requiredBytes - availableBytes)) throw invalid;
    return { requiredBytes, availableBytes, shortfallBytes };
  };
  const production = local.capacity.map(summarize);
  if (local.sufficient !== production.every(row => row.shortfallBytes === 0)) throw invalid;
  const sufficient = local.sufficient && backup.sufficient;
  const headroom = headroomFor(local.rootFreeBytes);
  const event = !sufficient ? 'STORAGE_NEXT_RELEASE_CAPACITY'
    : headroom.toFloorBytes ? 'STORAGE_BELOW_FREE_SPACE_FLOOR' : 'STORAGE_FORECAST_OK';
  if (!sufficient || headroom.toFloorBytes) process.exitCode = 2;
  return { event, rootFreeBytes: local.rootFreeBytes, headroom,
    production, backup: summarize(backup.capacity[0]),
    inventory: { eligibleContainers, eligibleImages, eligibleQualifiedRoles, protectedReferences, qualifiedHolds } };
}

function engineStatus() {
  const invalid = new Error('STORAGE_ENGINE_STATUS_INVALID');
  let info;
  try { info = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { throw invalid; }
  if (typeof info?.version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+~][a-zA-Z0-9._+~-]+)?$/.test(info.version)
    || typeof info.liveRestore !== 'boolean') throw invalid;
  const warnings = [];
  if (/^29\.2\.1(?:$|[-+~])/.test(info.version)) warnings.push('STORAGE_ENGINE_29_2_1_INCIDENT');
  if (!info.liveRestore) warnings.push('STORAGE_LIVE_RESTORE_DISABLED');
  return { event: 'STORAGE_ENGINE_STATUS', version: info.version, liveRestore: info.liveRestore, warnings };
}

async function main(args) {
  if (args[0] === '--watch' && args.length === 1) return watchForecast();
  if (args[0] === '--manage-plan' && args.length === 1) {
    const report = watchForecast();
    if (report.inventory.eligibleQualifiedRoles && (report.headroom.toGoalBytes
      || report.production.some(row => row.shortfallBytes))) process.exitCode = 3;
    return report;
  }
  if (args[0] === '--engine-status' && args.length === 1) return engineStatus();
  if (args[0] === '--verify-backup' && args.length === 4) return verifyBackup(...args.slice(1));
  return storagePreflight(args);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(result => console.log(JSON.stringify(result))).catch(error => {
    // Error codes only: Docker's stderr may include private paths or configuration.
    console.error(JSON.stringify({ ok: false, code: /^STORAGE_[A-Z_]+(?::--[a-z-]+)?$/.test(error.message) ? error.message : 'STORAGE_PREFLIGHT_FAILED', ...error.report }));
    process.exitCode = 1;
  });
}
