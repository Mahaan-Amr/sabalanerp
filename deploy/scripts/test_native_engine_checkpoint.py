"""Private Engine controller gates exercised against synthetic host observations."""
import unittest
from unittest.mock import Mock, patch

import native_checkpoint as archive
import native_engine_checkpoint as engine
from native_advisory import NativeAdvisory
from native_engine_drain import NativeEngineDrain
from native_engine_fleet import NativeEngineFleet
from native_engine_masks import NativeEngineMasks
from native_engine_packages import OLD, _install_phases
from native_lease import NativeLease
import test_native_checkpoint as fixtures
from docker_engine_controller import Blocked


class Gates(unittest.TestCase):
    def setUp(self):
        sample = fixtures.ReadbackTest()
        self.addCleanup(sample.doCleanups)
        sample.setUp()
        self.sample = sample
        f = object.__new__(NativeEngineFleet)
        f.operation, f.release, f.commit = 'deploy-test', 'candidate', 'e'*40
        f.index, f.engine_id = 4, 'engine'
        f.containers = {k: (v[7:], v) for k, v in sample.metadata['rollbackReleaseSet'].items()}
        f.containers['inquiry'] = ('6'*64, 'sha256:'+'6'*64)
        pin = dict(database='sabalan', databaseOid='12700', systemIdentifier='12345',
                   operator='admin', auth='scram', imageSha256=engine.pg.IMAGE_SHA)
        f.binding = ('host', (42, '123.000000', 'postgres', '12345'), pin)
        advisory = object.__new__(NativeAdvisory)
        lease = NativeLease(advisory, f.operation, 'b'*64, f.release, f.commit)
        supervisor = Mock(renew=lease, owner=(*f.binding[:2], f.operation))
        self.m = NativeEngineMasks(Mock(operation=f.operation), supervisor)
        self.m.host = Mock()
        self.phases = _install_phases(OLD)
        self.rows = [dict(operation=f.operation, phase=p, sha256='d'*64)
                     for p in self.phases[:self.phases.index(engine.GATES[0])]]
        self.m.host.history.side_effect = lambda *_: [r.copy() for r in self.rows]
        self.d = NativeEngineDrain(self.m, f)
        self.d.step = 3
        self.d.watch = Mock()
        self.d.assert_closed = Mock()
        self.d.stopped = {}
        self.d.service._fleet = Mock(return_value={})
        self.capture = Mock(return_value=True)
        self.continuity = Mock(return_value='f'*64)
        self.adapter = engine.NativeEngineCheckpoint(self.d, backup_host='independent',
            capture=self.capture, continuity=self.continuity)
        self.query = self.enterContext(patch.object(engine.pg, 'bounded_query'))
        self.query.side_effect = lambda *_: (dict(start=1700000000000) if not self.capture.called
                                             else dict(row=fixtures.encode(sample.metadata).decode()))
        self.mount = self.enterContext(patch.object(archive, '_mount', return_value='44'))
        self.enterContext(patch.object(archive, '_paths', return_value=(
            sample.local, sample.remote, sample.coordination)))

    def gate(self, index):
        gate = engine.GATES[index]
        receipt = self.adapter.evidence('deploy-test', gate)
        self.assertRegex(receipt, '^[a-f0-9]{64}$')
        self.rows.append(dict(operation='deploy-test', phase=gate, sha256=receipt))

    def test_fresh_checkpoint_requires_an_empty_owned_row_and_matching_images(self):
        self.sample.metadata['rollbackReleaseSet']['backend'] = 'sha256:'+'f'*64
        with self.assertRaises(Blocked):
            self.gate(0)
        self.capture.assert_called_once()
        with self.assertRaises(Blocked):
            self.gate(0)
        self.capture.assert_called_once()


    def forward(self):
        for index in range(3):
            self.gate(index)

    def test_reads_both_archives_and_rechecks_after_engine_stop(self):
        self.forward()
        self.reverse()
        self.gate(3)
        self.capture.assert_called_once()

    def reverse(self):
        self.m.version = OLD
        self.d.step = 5
        for phase in self.phases[len(self.rows):self.phases.index(engine.GATES[3])]:
            self.rows.append(dict(operation='deploy-test', phase=phase, sha256='d'*64))
        self.d.service.stopped = OLD, 'd'*64, len(self.rows)-1
        self.d.service._fleet.side_effect = AssertionError('Engine offline')


    def test_interrupted_write_exclusion_blocks_reverse(self):
        self.forward()
        self.reverse()
        self.continuity.return_value = 'a'*64
        with self.assertRaises(Blocked):
            self.gate(3)

    def test_rechecks_remote_payload_even_offline(self):
        self.forward()
        self.reverse()
        path = self.sample.remote
        path.write_bytes(path.read_bytes()[:-1]+b'y')
        with self.assertRaises(Blocked):
            self.gate(3)

    def test_rejects_replaced_remote_sidecar(self):
        self.gate(0)
        self.gate(1)
        self.sample.seal(drilled=True)
        with self.assertRaises(Blocked):
            self.gate(2)

    def test_rejects_unverified_local_decrypt(self):
        self.sample.metadata['localRestoreVerified'] = False
        self.sample.seal()
        with self.assertRaises(Blocked):
            self.gate(0)

    def test_mount_change_during_capture_stops_before_receipt(self):
        self.mount.side_effect = ['44', '45']
        with self.assertRaises(Blocked):
            self.gate(0)

    def test_file_alarm_during_capture_blocks_receipt(self):
        def capture(*, operation, guard):
            self.d.watch.check.side_effect = Blocked()
            guard()
            return True

        self.capture.side_effect = capture
        with self.assertRaises(Blocked):
            self.gate(0)

    def test_nested_failed_attempt_latches(self):
        def capture(**kwargs):
            with self.assertRaises(Blocked):
                self.gate(0)
            return True

        self.capture.side_effect = capture
        with self.assertRaises(Blocked):
            self.gate(0)

    def test_swallowed_producer_guard_failure_blocks_receipt(self):
        def capture(*, operation, guard):
            self.rows[-1]['sha256'] = '0'*64
            try:
                guard()
            except Blocked:
                pass
            finally:
                self.rows[-1]['sha256'] = 'd'*64
            return True

        self.capture.side_effect = capture
        with self.assertRaises(Blocked):
            self.gate(0)

    def test_empty_lease_observation_stops_before_capture(self):
        self.query.side_effect = ValueError('no row')
        with self.assertRaises(Blocked):
            self.gate(0)
        self.capture.assert_not_called()
