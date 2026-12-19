"""Synthetic trees. No live Docker, database, or network access."""
import json
import os
from pathlib import Path
import unittest
from unittest.mock import patch

from docker_engine_controller import Blocked
import native_engine_coverage as coverage
import native_engine_storage as storage
import test_native_engine_coverage as fixtures
import native_engine_forecast as diagnostic


@unittest.skipUnless(os.name == 'posix' and os.geteuid() == 0, 'Linux root fixture')
class ForecastTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixtures.CoverageTest.setUpClass()

    def setUp(self):
        self.f = f = fixtures.CoverageTest()
        self.addCleanup(f.doCleanups)
        f.setUp()
        current = f.packages['engine-1']
        current.seal(drilled=True)
        for pair in (current, f.packages['previous']):
            Path(str(pair.local)+'.json').chmod(0o600)
            for path in (pair.remote, Path(str(pair.remote)+'.json')):
                path.chmod(0o600)
                os.chown(path, 997, 997)
        self.coordination = coverage.ROOT / coverage.VOLUMES / 'sabalanerp_recovery_coordination/_data/deployment-checkpoint.json'
        self.coordination.parent.mkdir(parents=True, exist_ok=True)
        self.coordination.write_bytes(current.coordination.read_bytes())
        self.coordination.chmod(0o600)
        g = storage.GIB
        for key, value in dict(_lock=1, _forecast=(5*g, 2*g, 'proof', g, 30*g, 30*g),
                               _packages=(90000000, g), _sources=((g, 10*g), {}, f.recovery.inventory),
                               _space=(12*g, g, 30*g)).items():
            self.enterContext(patch.object(storage, key, return_value=value))
        self.enterContext(patch.object(diagnostic, '_idle', return_value=(
            current.metadata, 'backup', f.t.fixture.public, 'armed')))

    def test_idle_uses_existing_pair_without_granting_maintenance(self):
        result = diagnostic.forecast()
        self.assertIs(result['mutationAllowed'], False)
        self.assertIs(result['releaseReady'], False)
        self.assertEqual(result['production']['requiredBytes'], 15_610_069_357)
        ceiling = result['streamLimitBytes']
        self.assertLess(ceiling, storage.GIB)
        self.assertGreater(ceiling, result['bulkBoundBytes'])
        self.assertEqual(result['backupBulkBytes'], ceiling)
        self.assertEqual(result['inventoryBulkBytes'], 10*storage.GIB)
        self.assertEqual(result['backup']['requiredBytes'],
                         2*storage.GIB + ((2*storage.GIB + ceiling)*105 + 99)//100)
        self.assertGreater(result['production']['shortfallBytes'], 0)
        self.assertGreater(result['backup']['surplusBytes'], 0)
        self.assertLess(result['bulkBoundBytes'], storage.GIB)
        self.assertNotIn('engine-1', json.dumps(result))

    def test_completed_rollback_coordination_cannot_be_substituted(self):
        self.coordination.write_bytes(self.f.packages['previous'].coordination.read_bytes())
        with self.assertRaises(Blocked):
            diagnostic.forecast()

    def test_backup_cannot_borrow_blocks_from_the_sshfs_view(self):
        g = storage.GIB
        with patch.object(storage, '_forecast', return_value=(5*g, 2*g, 'proof', g, 30*g, 3*g)):
            result = diagnostic.forecast()
        self.assertEqual(result['backup']['availableBytes'], 3*g)
        self.assertGreater(result['backup']['shortfallBytes'], 0)

    def test_remote_fingerprint_cannot_drift_even_with_identical_ciphertext(self):
        path = self.f.packages['previous'].remote
        os.utime(path, (123456, 123456))
        with self.assertRaises(Blocked):
            diagnostic.forecast()

    def test_rejects_archive_or_sidecar_substitution_on_either_host(self):
        for name in ('engine-1', 'previous'):
            pair = self.f.packages[name]
            for archive in (pair.local, pair.remote):
                for path in (archive, Path(str(archive)+'.json')):
                    with self.subTest(path=path):
                        data = path.read_bytes()
                        st = path.stat()
                        path.write_bytes(data[:-1]+b'!')
                        os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns))
                        with self.assertRaises(Blocked):
                            diagnostic.forecast()
                        path.write_bytes(data)
                        os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns))

    def test_lost_lock_or_mount_cannot_produce_a_budget(self):
        with patch.object(storage, '_lock', side_effect=[1, 2]), self.assertRaises(Blocked):
            diagnostic.forecast()
        self.f.mount.side_effect = ['42', '43']
        with self.assertRaises(Blocked):
            diagnostic.forecast()

    def test_group_writable_local_archive_is_ineligible(self):
        self.f.packages['previous'].local.chmod(0o660)
        with self.assertRaises(Blocked):
            diagnostic.forecast()
