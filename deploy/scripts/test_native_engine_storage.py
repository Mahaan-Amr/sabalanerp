import unittest
from unittest.mock import patch

from docker_engine_controller import Blocked
import native_engine_storage as storage
import native_engine_overlay as overlay


G = 1024**3


class StorageFixture(unittest.TestCase):
    def setUp(self):
        def fake(name, value):
            return self.enterContext(patch.object(storage, name, return_value=value))

        fake('_lock', (7, 42))
        self.pins = fake('_pins', ('backup', 'pin', '42'))
        self.forecast = fake('_forecast', (5*G, 2*G, 'proof', 0))
        fake('_packages', (90_000_000, G))
        self.space = fake('_space', (100*G, G, 100*G))
        self.backup = fake('_independent', 100*G)
        self.storage = storage.NativeEngineStorage('op', transfer={})

    def check(self):
        return self.storage.evidence('op', 'both-storage-hosts')


class Storage(StorageFixture):
    def setUp(self):
        super().setUp()
        self.enterContext(patch.object(storage, '_sources', return_value=((G, 3*G), {}, {'sha256': 'a'*64})))

    def test_engine_gate_cannot_obtain_a_new_idle_forecast(self):
        with self.assertRaises(Blocked):
            self.check()
        self.forecast.assert_not_called()

    def test_offline_gate_rechecks_both_roots_without_docker(self):
        self.assertRegex(self.storage.preflight(), '^[a-f0-9]{64}$')
        self.space.return_value = (90*G, G, 100*G)
        self.assertRegex(self.check(), '^[a-f0-9]{64}$')
        self.backup.return_value = 4*G
        with self.assertRaises(Blocked):
            self.check()
        self.forecast.assert_called_once()


    def test_real_transfer_shortfall_preserves_only_redacted_measurements(self):
        import json
        self.backup.return_value = 4*G
        self.pins.return_value = ('secret.host', 'secret.pin', '42')
        with self.assertRaises(Blocked) as failure:
            self.storage.preflight()
        report = json.loads(str(failure.exception))
        self.assertNotIn('secret', str(failure.exception))
        self.assertIs(report['mutationAllowed'], False)
        self.assertEqual(report['backupMount']['availableBytes'], 100*G)
        self.assertEqual(report['backupMount']['shortfallBytes'], 0)
        self.assertEqual(report['transferEndpoint'], dict(availableBytes=4*G, requiredBytes=7784628225,
                                                          shortfallBytes=3489660929))
        self.assertEqual(report['production']['availableBytes'], 100*G)
        self.assertEqual(report['runtime']['availableBytes'], G)
        self.assertEqual(report['protectedAllocations']['productionBaseBytes'], 5*G)
        self.assertEqual(report['protectedAllocations']['backupBaseBytes'], 2*G)
        self.assertEqual(report['protectedAllocations']['uploadBytes'], 4*G)
        self.backup.return_value = 100*G
        with self.assertRaises(Blocked):
            self.storage.preflight()

    def test_bulk_readback_streams_the_staged_file(self):
        self.space.return_value = (18*G, G, 100*G)
        self.storage.preflight()
        self.space.return_value = (17*G, G, 100*G)
        with self.assertRaises(Blocked):
            self.check()

    def test_mount_drift_invalidates_the_operation(self):
        self.storage.preflight()
        self.pins.return_value = ('backup', 'pin', '43')
        with self.assertRaises(Blocked):
            self.check()
        self.pins.return_value = ('backup', 'pin', '42')
        with self.assertRaises(Blocked):
            self.check()

    def test_package_cache_on_run_cannot_borrow_persistent_space(self):
        self.space.return_value = (100*G, 90_000_000, 100*G)
        with self.assertRaises(Blocked):
            self.storage.preflight()

    def test_rollback_staging_is_charged_beyond_ordinary_preflight(self):
        self.space.return_value = (15*G, G, 100*G)
        with self.assertRaises(Blocked):
            self.storage.preflight()


class Forecast(unittest.TestCase):
    def setUp(self):
        self.check = dict(format='sabalan-host-backup-retention-prerequisites/v1',
                          inspected=True, mutation=False, sshStarted=False)
        self.peak = dict(availableBytes=100*G, requiredBytes=5*G, shortfallBytes=0, reserveBytes=G,
                         roots=['/var/lib/docker', '/var/lib/sabalan-postgres/data',
                                '/var/lib/sabalan-postgres/data/pg_wal',
                                '/var/lib/docker/volumes/sabalanerp_backend_recovery/_data/packages',
                                '/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs',
                                '/opt/sabalanerp/reports/deploy'])
        self.local = dict(ok=True, project='sabalanerp', stage='forecast', mode='forecast',
                          availableBytes=100*G, requiredBytes=5*G, sufficient=True,
                          remoteRequiredBytes=2*G, inventory=dict(protectedReferences=4), capacity=[self.peak])
        self.remote = dict(ok=True, project='sabalanerp-backup', mode='forecast', sufficient=True,
                           requiredBytes=2*G, availableBytes=100*G,
                           capacity=[dict(requiredBytes=2*G, availableBytes=100*G, shortfallBytes=0)])

    def forecast(self):
        import json
        data = b'\n'.join(json.dumps(row).encode() for row in [self.check, self.local, self.remote])
        with patch.object(storage, '_run', return_value=data):
            return storage._forecast()

    def test_only_verified_forecast_candidate_cost_is_excluded(self):
        images = ['candidateArchivesAndSidecars', 'candidateContent', 'candidateUnpackedLayers']
        self.peak.update(phase='rollback', allocations=[
            dict(purpose='encryptedCheckpoint', bytes=G),
            dict(purpose='checkpointPayload', bytes=G),
            dict(purpose='stagedDatabase', bytes=G//2),
            dict(purpose='postgresWorkingReserve', bytes=G//8),
            dict(purpose='rollbackFileCopies', bytes=5*G//8),
            *[dict(purpose=name, bytes=G//4) for name in images]])
        self.local['remoteRequiredBytes'] = self.remote['requiredBytes'] = (
            self.remote['capacity'][0]['requiredBytes']) = 1127428916
        self.assertEqual(self.forecast()[0], 4563402752)
        self.assertEqual(self.forecast()[3], G)
        self.peak['allocations'][-1]['purpose'] = 'futureAllocation'
        self.assertEqual(self.forecast()[0], 5*G)

    def test_reconciles_peak_roots_and_independent_checkpoint_requirement(self):
        self.assertEqual(self.forecast()[:2], (5*G, 2*G))
        for row, changes in [(self.check, dict(mutation=True)), (self.peak, dict(roots=[])),
                             (self.remote, dict(mode='apply')), (self.local, dict(remoteRequiredBytes=G)),
                             (self.peak, dict(reserveBytes=0)), (self.remote, dict(availableBytes=True))]:
            with patch.dict(row, changes), self.assertRaises(Blocked):
                self.forecast()


class Independent(unittest.TestCase):
    def test_counts_only_sftp_unprivileged_blocks_and_rejects_bad_totals(self):
        endpoint = dict(user='engine', host='backup', identity='/key', known_hosts='/hosts', port=22)
        header = b'Size Used Avail (root) %Capacity\n'
        with patch.object(storage, '_run', return_value=header + b'100 40 50 60 40%\n') as run:
            self.assertEqual(storage._independent(endpoint), 51200)
            run.return_value = header + b'100 95 50 60 95%\n'
            with self.assertRaises(Blocked):
                storage._independent(endpoint)


    def test_backup_and_operations_accounts_cannot_be_used_for_engine_uploads(self):
        env = b"""DEPLOYMENT_BACKUP_HOST=backup
DEPLOYMENT_REMOTE_MOUNT_HOST=/mnt/sabalanerp-independent-recovery
DEPLOYMENT_BACKUP_USER=sabalan-backup
DEPLOYMENT_BACKUP_OPERATIONS_USER=sabalan-backup-ops
DEPLOYMENT_BACKUP_SSH_KEY_FILE=/backup
DEPLOYMENT_BACKUP_OPERATIONS_SSH_KEY_FILE=/ops
DEPLOYMENT_BACKUP_KNOWN_HOSTS_FILE=/hosts
"""
        endpoint = dict(user='engine', host='backup', identity='/key', known_hosts='/hosts', port=22)

        def read(path, *args):
            return env if path == storage.ENV else path.as_posix().encode()

        self.enterContext(patch.object(storage, '_root_pins', return_value=[]))
        with patch.object(storage, '_read', read), patch.object(storage, '_mount', return_value='45'):
            self.assertEqual(storage._pins(endpoint)[0], 'backup')
            for change in (dict(host='elsewhere'), dict(user='sabalan-backup-ops'),
                           dict(identity='/ops'), dict(identity='/backup'), dict(user='sabalan-backup')):
                with self.subTest(change=change), self.assertRaises(Blocked):
                    storage._pins(endpoint | change)


class Sources(unittest.TestCase):
    def test_docker_volume_metadata_is_reserved_in_the_cold_archive(self):
        from types import SimpleNamespace
        info = SimpleNamespace(st_size=G, st_blocks=0, st_dev=42)
        snapshots = '/' + storage.SNAPSHOTS
        volumes = '/' + storage.VOLUMES
        cold = [volumes + '/metadata.db', volumes + '/data', snapshots,
                snapshots + '/1/fs', snapshots + '/1/fs/file', snapshots + '/7/fs/file']
        bulk = [volumes + '/data/_data', volumes + '/data/_data/package',
                volumes + '/backingFsBlockDev', '/' + storage.BLOBS + '/' + 'a'*64,
                snapshots + '/1', snapshots + '/1/work', snapshots + '/1/fs2',
                snapshots + '/10/fs/file', snapshots + '/9/fs']
        entries = [(path, info) for path in cold + bulk]
        self.assertEqual(storage.archive_bytes(entries, 42, {'1', '7'}),
                         (6*(G+4096), 9*(G+4096)))
        with self.assertRaises(Blocked):
            storage.archive_bytes(entries, 43, {'1', '7'})


class Mounts(StorageFixture):
    def setUp(self):
        super().setUp()
        from pathlib import PurePosixPath
        from types import SimpleNamespace
        info = SimpleNamespace(st_size=4096, st_blocks=8, st_dev=42)
        ids = [c*64 for c in 'abc']
        self.base = '/var/lib/docker/rootfs/overlayfs'
        self.mounts = ['1 0 8:1 / / rw - ext4 /dev/root rw'] + [
            f'{i} 1 0:{i} / {self.base}/{cid} rw - overlay overlay rw'
            for i, cid in enumerate(ids, 2)]
        rows = [f'{cid} sabalanerp {role} running' for cid, role in zip(ids, ('backend', 'frontend', 'nginx'))]
        retained = [c*64 for c in 'def']
        rows += [f'{cid} sabalanerp {role} exited'
                 for cid, role in zip(retained, ('postgres', 'clamav', 'inquiry'))]
        self.keys = ids + retained + ['extra']
        self.snapshots = {str(i): [[42, i], [42, i+10]] for i in range(1, 9)}
        self.enterContext(patch.object(overlay, '_snapshot_pins',
                                      side_effect=lambda *args: self.snapshots.copy()))

        def ctr(argv, **kwargs):
            if argv[-1] == 'ls':
                output = 'KEY PARENT KIND\n' + '\n'.join(k+' parent Active' for k in self.keys)
            else:
                number = self.keys.index(argv[-1])+1
                path = '/' + storage.SNAPSHOTS
                output = (f'mount -t overlay overlay /nonexistent -o workdir={path}/{number}/work,'
                          f'upperdir={path}/{number}/fs,lowerdir={path}/8/fs')
            return SimpleNamespace(returncode=0, stderr=b'', stdout=output.encode())

        self.ctr = self.enterContext(patch.object(overlay.subprocess, 'run', side_effect=ctr))
        self.run = self.enterContext(patch.object(storage, '_run', return_value='\n'.join(rows).encode()))
        fixture = self

        class Host(PurePosixPath):
            def read_text(self):
                fixture.assertEqual(str(self), '/proc/self/mountinfo')
                return '\n'.join(fixture.mounts)

            def resolve(self, strict):
                return self

            def is_dir(self):
                return True

            def stat(self):
                return info

            lstat = stat

        self.omit = None

        def walk(root, onerror):
            if str(root) == '/var/lib/docker':
                dirs = ids.copy() if len(self.mounts) > 1 else []
                yield self.base, dirs, [], 1
                if dirs:
                    raise OSError('crossed overlay')
            if str(root) == '/var/lib/containerd':
                yield '/' + storage.SNAPSHOTS, list(self.snapshots), [], 2
                for number in self.snapshots:
                    if number != self.omit:
                        base = '/' + storage.SNAPSHOTS + '/' + number
                        yield base, ['fs'], [], int(number)
                        yield base+'/fs', [], [], int(number)+10

        self.enterContext(patch.object(storage, 'Path', Host))
        import posixpath
        host_os = SimpleNamespace(fwalk=walk, stat=lambda *a, **kw: info, path=posixpath,
                                  fstat=lambda fd: SimpleNamespace(st_dev=42, st_ino=fd))
        self.enterContext(patch.object(storage, 'os', host_os))

    def test_live_views_are_pruned_and_offline_sources_need_no_engine(self):
        self.storage.preflight()
        self.check()
        self.mounts = self.mounts[:1]
        self.assertRegex(self.storage.writable_digest, '^[a-f0-9]{64}$')
        self.ctr.side_effect = self.run.side_effect = OSError('offline')
        self.assertRegex(self.check(), '^[a-f0-9]{64}$')

    def test_non_container_active_layer_change_invalidates_first_receipt(self):
        self.storage.preflight()
        self.keys.pop()
        with self.assertRaises(Blocked):
            self.check()

    def test_offline_snapshot_replacement_invalidates_receipt_without_engine(self):
        self.storage.preflight()
        self.check()
        self.mounts = self.mounts[:1]
        self.run.reset_mock()
        self.ctr.reset_mock()
        self.snapshots['8'] = [[42, 90], [42, 91]]
        with self.assertRaises(Blocked):
            self.check()
        self.run.assert_not_called()
        self.ctr.assert_not_called()

    def test_walk_must_cover_every_pinned_snapshot_including_committed(self):
        for number in ('7', '8'):
            self.omit = number
            with self.subTest(number=number), self.assertRaises(Blocked):
                storage.NativeEngineStorage('op', transfer={}).preflight()

    def test_unexpected_and_stacked_mounts_block_preflight(self):
        for extra in [self.mounts[-1], '9 1 0:9 / /var/lib/docker/volumes rw - overlay overlay rw']:
            with self.subTest(extra=extra), self.assertRaises(Blocked):
                self.mounts[4:] = [extra]
                storage.NativeEngineStorage('op', transfer={}).preflight()

    def test_foreign_running_container_cannot_authorize_view(self):
        self.run.return_value = self.run.return_value.replace(b'sabalanerp', b'other')
        with self.assertRaises(Blocked):
            self.storage.preflight()

    def test_stopped_gate_rejects_lingering_views_without_docker(self):
        self.storage.preflight()
        self.check()
        self.run.reset_mock()
        with self.assertRaises(Blocked):
            self.check()
        self.run.assert_not_called()

    def test_remount_between_preflight_and_first_receipt_blocks(self):
        self.storage.preflight()
        self.mounts[-1] = '99' + self.mounts[-1]
        with self.assertRaises(Blocked):
            self.check()
