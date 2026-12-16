import test from 'node:test';
import assert from 'node:assert/strict';
import { forecast } from './engine-capacity.mjs';

const docker = '/var/lib/docker';
const pg = docker + '/volumes/sabalanerp_postgres_data/_data';
const segment = '000000010000000000000001';
const mib = 1024 ** 2;
function fixture() {
  const files = new Map([
    [pg + '/pg_wal/' + segment, 16 * mib],
    [pg + '/pg_wal/' + segment + '.partial', 16 * mib],
    [pg + '/pg_wal/000000010000000000000002', 8192],
    [pg + '/base', 4096],
    [docker + '/buildkit/cache.db', 8192],
    [docker + '/volumes/metadata.db', 8192],
    ['/var/lib/containerd/io.containerd.metadata.v1.bolt/meta.db', 8192],
    ['/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/metadata.db', 8192],
    [docker + '/containers/' + '1'.repeat(64) + '/config.v2.json', 8192],
    [docker + '/containers/' + '1'.repeat(64) + '/hostconfig.json', 8192],
    [docker + '/network/files/local-kv.db', 8192],
  ]);
  const fs = {
    realpathSync: p => p, statSync: () => ({dev:1,ino:2}), readFileSync: () => '',
    lstatSync(p) {
      const file = files.has(p);
      if (!file && ![...files.keys()].some(k => k.startsWith(p + '/')) && !p.endsWith('/_data')) {
        throw Object.assign(Error(p), { code: 'ENOENT' });
      }
      return { isFile: () => file, isDirectory: () => !file, size: files.get(p) ?? 4096, blocks: 8, dev: 1, ino: 2 };
    },
    readdirSync(p) {
      assert.doesNotMatch(p, /content|snapshots|blobs/);
      return [...new Set([...files.keys()].filter(k => k.startsWith(p + '/')).map(k => k.slice(p.length + 1).split('/')[0]))];
    },
  };
  const volumes = {
    certbot_www: '/var/www/certbot', certbot_conf: '/etc/letsencrypt', postgres_data: '/var/lib/postgresql/data', backend_uploads: '/app/uploads',
    recovery_coordination: '/app/recovery-coordination', backend_recovery: '/app/storage/recovery',
    ...Object.fromEntries(['contracts','hr-hiring','accounting-contracts','dispatch-documents','support-tickets','performance-exports']
      .map(s => ['backend_storage_' + s.replaceAll('-', '_'), '/app/storage/' + s])),
  };
  const inspected = Object.keys(volumes).map(key => ({
    Driver: 'local', Name: 'sabalanerp_' + key, Options: null, Mountpoint: docker + '/volumes/sabalanerp_' + key + '/_data',
  }));
  const fleet = ['postgres','backend','frontend','nginx'].map((role, i) => ({
    Id: String(i+1).repeat(64), State: { Running: true, Pid: i+50 }, Config: { Labels: {
      'com.docker.compose.project': 'sabalanerp', 'com.docker.compose.service': role,
    } },
    Mounts: inspected.filter(v => (v.Name.endsWith('postgres_data') ? 'postgres' : v.Name.includes('certbot') ? 'nginx' : 'backend') === role || (role === 'nginx' && v.Name.endsWith('coordination')))
      .map(v => ({ Type: 'volume', Driver: 'local', RW: role !== 'nginx' || !v.Name.endsWith('coordination'), Source: v.Mountpoint, Destination: volumes[v.Name.slice(11)], Name: v.Name })),
  }));
  function run(command, args) {
    if (command === 'node') return '';
    if (command === 'sh') return [
      { inspected: true, mutation: false, sshStarted: false, format: 'sabalan-host-backup-retention-prerequisites/v1' },
      { ok: true, project: 'sabalanerp', mode: 'forecast', stage: 'forecast', remoteRequiredBytes: 500,
        capacity: [{ availableBytes: 1e9, requiredBytes: 1000, roots: [docker,pg] }] },
      { ok: true, project: 'sabalanerp-backup', mode: 'forecast', requiredBytes: 500, availableBytes: 1e9 },
    ].map(v => JSON.stringify(v)).join('\n');
    assert.equal(command, 'docker');
    switch (args[0]) {
      case 'info': return docker + ' overlayfs 29.2.1';
      case 'ps': return fleet.map(c => c.Id).join('\n');
      case 'inspect': return JSON.stringify(fleet);
      case 'volume': return JSON.stringify(inspected);
      default: assert.fail(args.join(' '));
    }
  }
  return { fs, run, files, fleet, inspected };
}

test('raw and streamed forecasts preserve ordinary requirements and only replace complete WAL segments', () => {
  const result = forecast(fixture());
  assert.equal(result.mutationAllowed, false);
  assert.equal(result.raw.postgresBytes, 33574912);
  assert.equal(result.streamed.postgresBytes, 151015424);
  assert.equal(result.runtimeBytes, 106242048);
  assert.ok(result.metadataBytes >= 57344);
  assert.equal(result.raw.backup.requiredBytes, 500 + Math.ceil((139816960 + result.metadataBytes) * 1.05));
  assert.equal(result.raw.production.requiredBytes, 1000 + Math.ceil((279633920 + result.metadataBytes) * 1.05));
});
test('rejects redirected volumes, stale mounts and wrong fleet before measuring the database', () => {
  for (const change of [
    f => { f.inspected[0].Options = { type: 'bind' }; },
    f => { f.fleet[1].Mounts[0].Source = '/other'; },
    f => { f.fleet.pop(); },
    f => { f.fs.realpathSync = p => p === pg ? '/other' : p; },
  ]) {
    const input = fixture();
    change(input);
    assert.throws(() => forecast(input), /ENGINE_IDENTITY/);
  }
});

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
test('CLI fails closed without inherited deployment lock', () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./engine-capacity.mjs', import.meta.url))], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /ENGINE_LOCK_UNPROVEN/);
});
test('refuses symlinked metadata ancestors and mismatched backup receipts', () => {
  const redirected = fixture();
  redirected.fs.realpathSync = p => p.includes('io.containerd.') ? '/unexpected' : p;
  assert.throws(() => forecast(redirected), /ENGINE_SOURCE_INVALID/);
  const mismatch = fixture();
  const original = mismatch.run;
  mismatch.run = (...args) => original(...args).replace('"remoteRequiredBytes":500', '"remoteRequiredBytes":501');
  assert.throws(() => forecast(mismatch), /ENGINE_FORECAST_RECEIPT_INVALID/);
});
test('counts exited container logs, systemd overrides and BuildKit metadata without its layer trees', () => {
  const f = fixture();
  const base = forecast(f).metadataBytes;
  f.files.set(docker + '/containers/' + 'a'.repeat(64) + '/log.json', mib);
  f.files.set('/etc/systemd/system/docker.service.d/override.conf', mib);
  f.files.set(docker + '/buildkit/containerd-overlayfs/cache.db', mib);
  f.files.set(docker + '/buildkit/containerd-overlayfs/snapshots/1/fs/layer', 8 * mib);
  f.files.set(docker + '/buildkit/containerd-overlayfs/content/blobs/layer', 8 * mib);
  assert.equal(forecast(f).metadataBytes - base, 3158016);
});
