// Advisory only. Run as root under the production deployment flock on fd 9.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const repository = '/opt/sabalanerp';
const operations = '/opt/sabalanerp-storage-f011890ae821bc33ea7bf7106e94d668c3928f66';
const root = '/var/lib/docker';
const pg = root + '/volumes/sabalanerp_postgres_data/_data';
const runtimeBytes = 106242048; // measured PostgreSQL 15.16 runtime.raw
const walBudgetBytes = 128 * 1024 ** 2;

function requireValue(value, reason = 'ENGINE_CAPACITY_INVALID') {
  if (!value) throw Error(reason);
}
function bytes(n) {
  requireValue(Number.isSafeInteger(n) && n >= 0);
  return n;
}
function capacity(base, additional = 0) {
  const availableBytes = bytes(base.availableBytes);
  const requiredBytes = bytes(bytes(base.requiredBytes) + Math.ceil(bytes(additional) * 1.05));
  return { availableBytes, requiredBytes, shortfallBytes: Math.max(0, requiredBytes - availableBytes),
    surplusBytes: Math.max(0, availableBytes - requiredBytes) };
}

export function forecast({ fs, run }) {
  run('node', [operations + '/scripts/deployment-storage.mjs', '--engine-idle', repository]);
  verifyFleet(fs, run);
  const rows = run('sh', [operations + '/deploy/scripts/storage-preflight.sh', repository + '/deploy/.env.prod',
    repository, operations, '0', '0', 'docker-compose.prod.yml']).trim().split('\n').map(s => JSON.parse(s));
  const [check, local, remote] = rows;
  requireValue(rows.length === 3 && check.inspected === true && check.mutation === false && check.sshStarted === false
    && check.format === 'sabalan-host-backup-retention-prerequisites/v1'
    && local.ok === true && local.project === 'sabalanerp' && local.stage === 'forecast' && local.mode === 'forecast'
    && remote.ok === true && remote.project === 'sabalanerp-backup' && remote.mode === 'forecast'
    && remote.requiredBytes === local.remoteRequiredBytes, 'ENGINE_FORECAST_RECEIPT_INVALID');
  requireValue(local.capacity.length === 1 && [root, pg].every(p => local.capacity[0].roots.includes(p)),
    'ENGINE_FORECAST_FILESYSTEM_UNPROVEN');
  const [production] = local.capacity;
  let retainedWalBytes = 0;
  const device = fs.lstatSync(root).dev;
  function measure(p, optional = false, nested = false) {
    let st;
    try { st = fs.lstatSync(p); }
    catch (error) {
      if (optional && error.code === 'ENOENT') return 0;
      throw error;
    }
    requireValue((nested || fs.realpathSync(p) === p) && st.dev === device && (st.isDirectory() || st.isFile()), 'ENGINE_SOURCE_INVALID');
    let size = bytes(Math.max(st.size, st.blocks * 512, 4096));
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(p)) {
        if (p.startsWith(root + '/buildkit') && /^(content|blobs|snapshots|executor|runc|containerd|overlayfs)$/.test(name)) continue;
        size = bytes(size + measure(p + '/' + name, false, true));
      }
    } else if (p.startsWith(pg + '/pg_wal/') && /^[0-9A-F]{24}$/.test(p.slice(pg.length + 8))
        && st.size === 16 * 1024 ** 2) retainedWalBytes += size;
    return size;
  }
  const postgresBytes = measure(pg);
  const metadata = {
    volumeIndex: measure(root + '/volumes/metadata.db'),
    containerd: measure('/var/lib/containerd/io.containerd.metadata.v1.bolt/meta.db'),
    overlay: measure('/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/metadata.db'),
    buildkit: measure(root + '/buildkit'),
    controls: ['network','plugins/storage','swarm','engine-id','image/overlayfs/distribution']
      .reduce((n, name) => n + measure(root + '/' + name, true), 0)
      + measure('/etc/docker', true) + measure('/etc/containerd', true),
    configs: 0,
  };
  for (const id of fs.readdirSync(root + '/containers')) {
    requireValue(/^[a-f0-9]{64}$/.test(id));
    const dir = root + '/containers/' + id;
    metadata.configs += measure(dir + '/config.v2.json') + measure(dir + '/hostconfig.json');
  }
  const metadataBytes = bytes(Object.values(metadata).reduce((a,b) => a+b));
  function scenario(postgresBytes) {
    const copy = bytes(postgresBytes + runtimeBytes);
    return { postgresBytes, production: capacity(production, 2 * copy + metadataBytes),
      backup: capacity(remote, copy + metadataBytes) };
  }
  return { mutationAllowed: false, unbounded: ['writableLayers', 'generatedWal'],
    ordinary: { production: capacity(production), backup: capacity(remote) },
    metadataBytes, metadata, runtimeBytes, retainedWalBytes, walBudgetBytes, reservePercent: 5,
    raw: scenario(postgresBytes), streamed: scenario(postgresBytes - retainedWalBytes + walBudgetBytes) };
}

function verifyFleet(fs, run) {
  const identity = ok => requireValue(ok, 'ENGINE_IDENTITY_UNPROVEN');
  const docker = (...args) => run('docker', args).trim();
  identity(docker('info', '--format', '{{.DockerRootDir}} {{.Driver}} {{.ServerVersion}}') === root + ' overlayfs 29.2.1');
  const ids = docker('ps', '--no-trunc', '-q', '--filter', 'label=com.docker.compose.project=sabalanerp').split('\n');
  identity(ids.length === 4 && ids.every(id => /^[a-f0-9]{64}$/.test(id)));
  const fleet = JSON.parse(docker('inspect', '--type=container', ...ids));
  const graph = {
    postgres: { postgres_data: '/var/lib/postgresql/data' },
    backend: { backend_uploads: '/app/uploads', backend_recovery: '/app/storage/recovery',
      recovery_coordination: '/app/recovery-coordination' },
    frontend: {},
    nginx: { recovery_coordination: '/app/recovery-coordination', certbot_www: '/var/www/certbot', certbot_conf: '/etc/letsencrypt' },
  };
  for (const folder of ['contracts','hr-hiring','accounting-contracts','dispatch-documents','support-tickets','performance-exports']) {
    graph.backend['backend_storage_' + folder.replaceAll('-', '_')] = '/app/storage/' + folder;
  }
  const names = new Set(Object.values(graph).flatMap(role => Object.keys(role).map(k => 'sabalanerp_' + k)));
  const volumes = JSON.parse(docker('volume','inspect', ...names));
  identity(volumes.length === names.size);
  const mounted = fs.readFileSync('/proc/self/mountinfo', 'utf8').trim().split('\n').map(line => line.split(' ')[4]);
  identity(!mounted.some(p => p === root + '/volumes' || p?.startsWith(root + '/volumes/')));
  for (const name of names) {
    const volume = volumes.find(v => v.Name === name);
    const path = root + '/volumes/' + name + '/_data';
    identity(volume?.Driver === 'local' && volume.Mountpoint === path
      && (volume.Options === null || JSON.stringify(volume.Options) === '{}')
      && fs.realpathSync(path) === path && fs.lstatSync(path).isDirectory());
  }
  identity(fleet.length === 4);
  for (const [role, targets] of Object.entries(graph)) {
    const item = fleet.find(c => c.Config.Labels['com.docker.compose.service'] === role);
    identity(item && ids.includes(item.Id) && item.Config.Labels['com.docker.compose.project'] === 'sabalanerp'
      && item.State.Running && Number.isSafeInteger(item.State.Pid) && item.State.Pid > 1);
    identity(item.Mounts.filter(m => m.Type === 'volume').length === Object.keys(targets).length);
    for (const [key, dest] of Object.entries(targets)) {
      const mount = item.Mounts.find(m => m.Destination === dest);
      const name = 'sabalanerp_' + key;
      identity(mount?.Type === 'volume' && mount.Driver === 'local' && mount.Name === name
        && mount.Source === root + '/volumes/' + name + '/_data'
        && mount.RW === !(role === 'nginx' && key === 'recovery_coordination'));
      const actual = fs.statSync('/proc/' + item.State.Pid + '/root' + dest, { bigint: true });
      const expected = fs.lstatSync(mount.Source, { bigint: true });
      identity(actual.dev === expected.dev && actual.ino === expected.ino);
    }
  }
}
function assertLock() {
  try {
    const file = repository + '/.deploy-state/deployment.lock';
    const lock = fs.lstatSync(file, { bigint: true });
    const fd = fs.fstatSync(9, { bigint: true });
    const line = /^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+[0-9a-f]+:[0-9a-f]+:(\d+)\s+0\s+EOF\s*$/gm;
    requireValue(process.platform === 'linux' && process.getuid() === 0 && process.argv.length === 2
      && fs.realpathSync(file) === file && lock.isFile() && lock.dev === fd.dev && lock.ino === fd.ino
      && [...fs.readFileSync('/proc/self/fdinfo/9', 'utf8').matchAll(line)].some(m => m[1] === String(fd.ino)));
  } catch { throw Error('ENGINE_LOCK_UNPROVEN'); }
}

function run(command, args) {
  const env = { PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', HOME: '/root',
    DEPLOYMENT_APPLICATION_TOPOLOGY: 'erp-only', DEPLOYMENT_STORAGE_STAGE: 'forecast' };
  try {
    return execFileSync(command, args, {
      env, cwd: repository, encoding: 'utf8', maxBuffer: 8 * 1024 ** 2,
      timeout: command === 'sh' ? 300000 : 30000,
      stdio: ['ignore', 'pipe', 'pipe', ...Array(6).fill('ignore'), 9],
    });
  } catch { throw Error('ENGINE_PROBE_' + command.toUpperCase() + '_FAILED'); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    assertLock();
    const result = forecast({ fs, run });
    assertLock();
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(/^ENGINE_[A-Z_]+$/.test(error.message) ? error.message : 'ENGINE_MEASUREMENT_FAILED');
    process.exitCode = 1;
  }
}
