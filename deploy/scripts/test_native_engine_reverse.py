"""Synthetic offline scratch only. No package or service operations."""
import os
import unittest

from docker_engine_controller import Blocked
from native_engine_reverse import reverse_candidate
import test_native_engine_stage as fixtures


@unittest.skipUnless(os.name == 'posix' and os.geteuid() == 0, 'Linux root fixture')
class ReverseCandidateTest(unittest.TestCase):
    def setUp(self):
        self.fixture = f = fixtures.StageTest()
        self.addCleanup(f.doCleanups)
        f.setUp()
        self.options = dict(**f.options, root=f.root, bulk=f.restore()['bulk'],
                            covered='a'*64, coverage=lambda: 'a'*64)

    def candidate(self):
        f = self.fixture
        return reverse_candidate(f.private, f.cold, f.writable, **self.options)

    def test_candidate_keeps_failed_state_and_exclusions_in_place(self):
        f = self.fixture
        target = f.root / f.upper
        target.write_bytes(b'failed target')
        before = (f.root / f.blob).stat()
        result = self.candidate()
        self.assertFalse(result['complete_recovery'])
        self.assertRegex(result['sha256'], '^[a-f0-9]{64}$')
        self.assertEqual(target.read_bytes(), b'failed target')
        self.assertEqual((f.stage / 'writable' / f.upper).read_bytes(), b'payload')
        self.assertTrue(os.path.samestat(before, (f.root / f.blob).stat()))

    def test_stage_drift_or_external_link_blocks(self):
        f = self.fixture
        staged = f.stage / 'writable' / f.upper
        os.link(staged, f.private / 'external')
        with self.assertRaises(Blocked):
            self.candidate()
        (f.private / 'external').unlink()
        timestamp = staged.stat().st_mtime_ns
        staged.write_bytes(b'changed')
        os.utime(staged, ns=(timestamp, timestamp))
        with self.assertRaises(Blocked):
            self.candidate()

    def test_changed_owner_or_added_configuration_blocks(self):
        f = self.fixture
        metadata = f.stage / 'metadata'
        (metadata / 'etc').mkdir(exist_ok=True)
        (metadata / 'etc/docker').mkdir(exist_ok=True)
        (metadata / 'etc/docker/daemon.json').write_bytes(b'{}')
        with self.assertRaises(Blocked):
            self.candidate()
        (metadata / 'etc/docker/daemon.json').unlink()
        (metadata / 'etc/docker').rmdir()
        (metadata / 'etc').rmdir()
        os.chown(metadata, 1234, 1234)
        with self.assertRaises(Blocked):
            self.candidate()

    def test_missing_original_archive_blocks(self):
        (self.fixture.private / 'cold.tar').unlink()
        with self.assertRaises(Blocked):
            self.candidate()

    def test_bulk_replacement_or_addition_blocks(self):
        f = self.fixture
        blob = f.root / f.blob
        extra = blob.with_name('a'*64)
        extra.write_bytes(blob.read_bytes())
        with self.assertRaises(Blocked):
            self.candidate()
        extra.replace(blob)
        with self.assertRaises(Blocked):
            self.candidate()

    def test_lost_coverage_and_supervision_block(self):
        self.options.update(covered=None, coverage=lambda: None)
        with self.assertRaises(Blocked):
            self.candidate()
        self.options.update(covered='a'*64, coverage=lambda: 'b'*64)
        with self.assertRaises(Blocked):
            self.candidate()
        self.options.update(coverage=lambda: 'a'*64, guard=lambda: False)
        with self.assertRaises(Blocked):
            self.candidate()

    def test_external_change_during_coverage_blocks(self):
        def coverage():
            (self.fixture.root / self.fixture.upper).write_bytes(b'drift')
            return 'a'*64

        self.options.update(coverage=coverage)
        with self.assertRaises(Blocked):
            self.candidate()

    def test_receipt_must_be_complete_and_stable(self):
        f = self.fixture
        original = f.writable.pop('source')
        with self.assertRaises(Blocked):
            self.candidate()
        f.writable['source'] = original

        def coverage():
            f.cold['sha256'] = 'f' * 64
            return 'a'*64

        self.options.update(coverage=coverage)
        with self.assertRaises(Blocked):
            self.candidate()

    def test_untrusted_original_daemon_config_is_not_a_candidate(self):
        f = self.fixture
        (f.private / 'cold.tar').rename(f.private / 'first.tar')
        config = f.root / 'etc/docker/daemon.json'
        config.parent.mkdir(parents=True)
        config.write_bytes(b'{}')
        os.chown(config, 1234, 1234)
        f.cold = fixtures.capture_cold(f.private, root=f.root,
                                       container_ids=f.options['container_ids'],
                                       guard=f.options['guard'])
        f.stage.rename(f.private / 'first-stage')
        self.options['bulk'] = f.restore()['bulk']
        with self.assertRaises(Blocked):
            self.candidate()
