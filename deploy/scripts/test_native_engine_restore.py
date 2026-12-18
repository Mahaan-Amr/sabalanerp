"""Synthetic journal and Linux temporary files only."""
import hashlib
import os
import unittest
from unittest.mock import patch

from docker_engine_controller import Blocked
from native_engine_cold import DOCKER
from native_engine_masks import NativeEngineMasks
from native_engine_pack import _private
from native_engine_packages import NEW, OLD, _install_phases
from native_engine_restore import restore_compatible
import test_native_engine_bulk as fixtures
import test_native_engine_recovery as recovery


@unittest.skipUnless(os.name == 'posix' and os.geteuid() == 0, 'Linux root fixture')
class RestoreTest(unittest.TestCase):
    def setUp(self):
        bulk = fixtures.BulkTest()
        self.addCleanup(bulk.doCleanups)
        bulk.setUp()
        f = bulk.f
        self.volume = bulk.file
        self.upper = f.root / f.upper
        self.db = f.root / DOCKER / 'network/files/local-kv.db'
        self.root = f.root
        self.enterContext(patch('native_engine_restore.ROOT', f.root))
        gate = recovery.ColdGate()
        self.addCleanup(gate.doCleanups)
        gate.setUp()
        a = self.adapter = gate.adapter
        a.operation = a.journal.operation = bulk.options['operation']
        a.ids = f.options['container_ids']
        a.directory = f.private
        a.inventory = f.options['inventory']
        a.originals = dict(cold=f.cold, writable=f.writable)
        a.bulk = bulk.options['bulk']
        a.covered = 'e'*64
        a.local_bulk = bulk.digest()
        a.receipt = {}
        a.state_pin = a._state()
        receipt = a.directory / 'receipt.json'
        receipt.write_bytes(b'fixture')
        receipt.chmod(0o600)
        a.receipt_pin = _private(receipt)
        a.digest = hashlib.sha256(b'fixture').hexdigest()
        a.reverse_digest = 'c'*64
        phases = _install_phases(OLD) + ['PACKAGE_STARTED', 'PACKAGE_PID', 'PACKAGE_EXIT',
                                         'PACKAGES_REVERSE_VERIFIED']
        rows = self.rows = gate.rows
        rows[:] = [dict(operation=a.operation, phase=p, sha256='a'*64) for p in phases]
        rows[phases.index('cold-state-independent-recovery')]['sha256'] = a.digest
        offset = phases.index('verify-cold-state-and-original-release')
        rows[offset]['sha256'] = a.reverse_digest
        for index, version in ((phases.index('PACKAGE_STARTED'), NEW), (len(rows)-4, OLD)):
            rows[index]['version'] = version
            rows[index+1]['pid'] = 999
            rows[index+2]['status'] = 0
        a.rows = rows[:offset]
        masks = self.masks = NativeEngineMasks(a.journal, a.supervisor)
        masks.version = OLD
        masks.prefix = rows[:phases.index('mask-units-and-package-hooks', len(_install_phases(NEW)))]
        masks.digest = 'a'*64
        masks.created = dict.fromkeys(masks.paths, (1, 2, 3))
        masks.pins = dict.fromkeys(masks.drops.values(), (1, 2, 3))
        # Substitute the host mask probes. Never inspect real systemd or policy paths.
        self.enterContext(patch.object(masks, '_guard', side_effect=lambda: rows))
        self.enterContext(patch.object(masks, '_identity', return_value=(1, 2, 3)))
        self.db.write_bytes(b'failed')

    def test_restore_preserves_failed_metadata_and_excluded_volume(self):
        before = self.volume.stat()
        result = restore_compatible(self.adapter, self.masks)
        self.assertRegex(result, '^[a-f0-9]{64}$')
        self.assertEqual(self.db.read_bytes(), b'fixture')
        saved = self.adapter.directory / 'failed' / self.db.relative_to(self.root)
        self.assertEqual(saved.read_bytes(), b'failed')
        self.assertEqual(self.volume.stat(), before)
        self.assertEqual(self.volume.read_bytes(), b'volume')

    def test_mask_receipt_from_wrong_phase_blocks_before_replacement(self):
        self.masks.prefix = self.rows[:1]
        with self.assertRaises(Blocked):
            restore_compatible(self.adapter, self.masks)
        self.assertEqual(self.db.read_bytes(), b'failed')

    def test_late_volume_change_during_independent_check_blocks(self):
        def coverage(**kwargs):
            if (self.adapter.directory / 'failed').exists():
                self.volume.write_bytes(b'late change')
            return 'e'*64

        self.adapter.coverage = coverage
        with self.assertRaises(Blocked):
            restore_compatible(self.adapter, self.masks)
        self.assertEqual(self.db.read_bytes(), b'failed')

    def test_engine_identity_file_replacement_blocks_even_with_same_content(self):
        identity = self.root / DOCKER / 'engine-id'
        identity.rename(self.root / 'old-id')
        identity.write_bytes(b'fixture')
        with self.assertRaises(Blocked):
            restore_compatible(self.adapter, self.masks)
        self.assertEqual(self.db.read_bytes(), b'failed')

    def test_guard_loss_during_final_mask_validation_prevents_exchange(self):
        def identity(path):
            if (self.adapter.directory / 'failed').exists():
                self.adapter.guard = lambda: False
            return (1, 2, 3)

        self.masks._identity.side_effect = identity
        with self.assertRaises(Blocked):
            restore_compatible(self.adapter, self.masks)
        self.assertEqual(self.db.read_bytes(), b'failed')

    def test_guard_loss_after_exchange_keeps_both_files_and_blocks_retry(self):
        def guard():
            return self.db.read_bytes() == b'failed'

        self.adapter.guard = guard
        with self.assertRaises(Blocked):
            restore_compatible(self.adapter, self.masks)
        saved = self.adapter.directory / 'failed' / self.db.relative_to(self.root)
        self.assertEqual(saved.read_bytes(), b'failed')
        self.assertEqual(self.db.read_bytes(), b'fixture')
        self.adapter.guard = lambda: True
        with self.assertRaises(Blocked):
            restore_compatible(self.adapter, self.masks)

    def test_added_configuration_blocks(self):
        path = self.root / 'etc/docker/daemon.json'
        path.parent.mkdir(parents=True)
        path.write_bytes(b'{}')
        with self.assertRaises(Blocked):
            restore_compatible(self.adapter, self.masks)
        self.assertEqual(self.db.read_bytes(), b'failed')

    def test_writable_drift_blocks(self):
        self.upper.write_bytes(b'drift')
        with self.assertRaises(Blocked):
            restore_compatible(self.adapter, self.masks)
        self.assertEqual(self.db.read_bytes(), b'failed')

    def test_failed_database_hard_link_cannot_be_silently_split(self):
        os.link(self.db, self.root / 'outside')
        with self.assertRaises(Blocked):
            restore_compatible(self.adapter, self.masks)
        self.assertEqual(self.db.read_bytes(), b'failed')

    def test_unrelated_replacement_of_database_is_ambiguous(self):
        self.db.rename(self.root / 'moved')
        self.db.write_bytes(b'other')
        with self.assertRaises(Blocked):
            restore_compatible(self.adapter, self.masks)
        self.assertEqual(self.db.read_bytes(), b'other')
