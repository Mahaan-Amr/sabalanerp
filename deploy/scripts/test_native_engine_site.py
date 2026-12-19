import unittest
from unittest.mock import patch

from docker_engine_controller import Blocked
from native_engine_fleet import STATE
from native_engine_site import NativeEnginePreflight, NativeEngineSite
from native_lease import NativeLease
import test_native_advisory as advisory


class EngineSiteTest(unittest.TestCase):
    server = advisory.AdvisoryTest.server
    row = advisory.AdvisoryTest.row

    def setUp(self):
        advisory.AdvisoryTest.setUp(self)
        self.server([self.row] * 16)
        self.host.path = STATE / 'deployment.lock'
        self.lease = NativeLease(self.enterContext(self.owner), 'deploy-test', 'b'*64, 'release', 'c'*40)
        import test_native_engine_admission as fixture
        admission = fixture.AdmissionTest()
        self.addCleanup(admission.doCleanups)
        admission.setUp()
        admission.decision.update(operation='deploy-test', release='release', commit='c'*40)
        self.decision = admission.decision
        from test_native_engine_custody import CustodyTest
        from test_native_engine_storage import Storage
        self.policy = CustodyTest()
        self.capacity = Storage()
        for fixture in (self.policy, self.capacity):
            self.addCleanup(fixture.doCleanups)
            fixture.setUp()
        from test_native_engine_admission import digest, encode
        self.policy.policy.update(operation='deploy-test', admission=digest(encode(self.decision)))
        self.policy.save()
        self.enterContext(patch('native_engine_storage._views', return_value={}))
        self.enterContext(patch('native_engine_storage.measure_bulk', return_value=dict(
            size=3*1024**3, immutable='a'*64, references=None, complete_recovery=False)))
        self.prepared = NativeEnginePreflight('deploy-test', 'release', 'c'*40)
        self.site = NativeEngineSite(self.lease, self.prepared)
        self.addCleanup(self.site.close)

    def test_private_stream_removes_only_local_bulk_charge_and_requires_fresh_custody(self):
        g = 1024**3
        self.capacity.space.return_value = (15*g, g, 100*g)
        NativeEnginePreflight('deploy-test', 'release', 'c'*40)
        self.capacity.backup.return_value = 7*g
        with self.assertRaises(Blocked):
            NativeEnginePreflight('deploy-test', 'release', 'c'*40)
        self.capacity.backup.return_value = 100*g
        (self.policy.root/'recovery-deploy-test').symlink_to('absent')
        with self.assertRaises(Blocked):
            NativeEnginePreflight('deploy-test', 'release', 'c'*40)

    def test_idle_forecast_is_bound_to_one_lease_and_rechecked_during_maintenance(self):
        self.capacity.forecast.assert_called_once()
        self.assertEqual(self.site.backup_host, 'backup')
        self.assertFalse((self.policy.root/'recovery-deploy-test').exists())
        with self.assertRaises(Blocked):
            NativeEngineSite(self.lease, self.prepared)
        self.capacity.backup.return_value = 0
        with self.assertRaisesRegex(Blocked, 'storage'):
            self.site.evidence('deploy-test', 'both-storage-hosts')
        self.capacity.forecast.assert_called_once()

    def test_controller_cannot_replace_missing_proofs_with_receipts(self):
        for gate in ('owner-outage-and-vendor-coverage', 'fresh-encrypted-checkpoint',
                     'checkpoint-still-valid-and-no-later-writes',
                     'restore-compatible-cold-state-and-configuration', 'unknown'):
            with self.subTest(gate=gate), self.assertRaises(Blocked):
                self.site.evidence('deploy-test', gate)
        with self.assertRaises(Blocked):
            self.site.unchanged_release('29.10.2')
        with self.assertRaises(Blocked):
            self.site.reopen(transfer=lambda commit: self.fail('unexpected transfer'))

    def test_inventory_must_remain_pinned_across_controller_gates(self):
        with patch('native_engine_fleet._armed', return_value=({}, {})), \
                patch('native_engine_fleet._inventory', side_effect=[
                    ('engine', {}, {}, {}), ('replacement', {}, {}, {})]):
            digest = self.site.evidence('deploy-test', '29.2.1-runtime-and-immutable-release')
            self.assertRegex(digest, '^[a-f0-9]{64}$')
            with self.assertRaises(Blocked):
                self.site.evidence('deploy-test', 'no-foreign-workloads')

    def test_only_the_original_supervisor_can_bind_once_and_closed_sites_cannot_start(self):
        from docker_engine_controller import Journal, Supervisor
        from native_engine_masks import NativeEngineMasks
        journal = Journal(STATE, 'deploy-test')
        other = NativeLease(self.owner, 'deploy-test', 'e'*64, 'release', 'c'*40)
        with self.assertRaises(Blocked):
            self.site.bind_masks(NativeEngineMasks(journal, Supervisor(other)))
        with self.assertRaises(Blocked):
            self.site.bind_masks(NativeEngineMasks(journal, Supervisor(self.lease)))

        roles = ('backend', 'frontend', 'nginx', 'postgres', 'clamav', 'inquiry')
        pins = {role: (str(i)*64, 'sha256:' + str(i)*64) for i, role in enumerate(roles)}
        with patch('native_engine_fleet._armed', return_value=({'release': {}}, {})), \
                patch('native_engine_fleet._inventory', return_value=('engine', pins, {}, {})), \
                patch('native_engine_fleet.pg.verify', return_value=self.pin), \
                patch('native_engine_fleet._serving'), patch('native_engine_fleet._database', return_value={}):
            for gate in ('29.2.1-runtime-and-immutable-release', 'no-foreign-workloads',
                         'native-serving-and-recovery', 'pg-and-control-plane-independent'):
                self.site.evidence('deploy-test', gate)
        masks = NativeEngineMasks(journal, Supervisor(self.lease))
        with self.assertRaises(Blocked):
            self.site.bind_masks(NativeEngineMasks(journal, Supervisor(other)))
        self.site.bind_masks(masks)
        with self.assertRaises(Blocked):
            self.site.bind_masks(masks)
        with self.assertRaisesRegex(Blocked, 'Engine drain unproven'):
            self.site.evidence('deploy-test', 'inhibit-workers-and-auto-restarts')
        self.site.close()
        with self.assertRaises(Blocked):
            self.site.start_engine()

    def ready_to_stop(self):
        from native_engine_checkpoint import NativeEngineCheckpoint
        from native_engine_producer import NativeEngineProducer
        from unittest.mock import Mock
        from threading import Event
        from native_engine_packages import NEW
        from test_native_engine_recovery import PREFIX

        supervisor = Mock(stop=Event(), last=0, transferred=False, renew=self.lease)
        supervisor.thread.is_alive.return_value = True
        masks = Mock(version=NEW, supervisor=supervisor)
        masks.journal.operation = 'deploy-test'
        self.site.drain = Mock(masks=masks, failed=False, assert_closed=Mock())
        self.site.drain.service.ids = [str(n)*64 for n in range(6)]
        self.site.checkpoint = object.__new__(NativeEngineCheckpoint)
        self.site.checkpoint.capture = object.__new__(NativeEngineProducer)
        self.site.evidence('deploy-test', 'both-storage-hosts')
        host = self.enterContext(patch('native_engine_recovery._Linux')).return_value
        host.history.return_value = [dict(operation='deploy-test', phase=p, sha256='a'*64) for p in PREFIX]
        return supervisor, self.enterContext(patch('native_engine_site.time.monotonic', return_value=0))

    def test_post_capture_storage_does_not_accept_a_digest_without_coverage(self):
        from native_engine_coverage import NativeEngineCoverage
        self.ready_to_stop()
        inventory = dict(ids=self.site.drain.service.ids, sha256='a'*64)
        with patch('native_engine_recovery.discover_writable', return_value=inventory):
            self.site.evidence('deploy-test', 'stop-engine-and-socket')
        self.site.drain.service.stop.assert_called_once()
        recovery = self.site.recovery
        self.assertIsInstance(recovery.coverage, NativeEngineCoverage)
        self.assertIs(recovery.coverage.custody, self.prepared.custody)
        self.assertIs(recovery.coverage.checkpoint, self.site.checkpoint)
        recovery.digest = 'b'*64
        with patch.object(recovery, 'capture', return_value=recovery.digest):
            self.site.evidence('deploy-test', 'cold-state-independent-recovery')
        with self.assertRaisesRegex(Blocked, 'storage'):
            self.site.evidence('deploy-test', 'both-storage-hosts')

    def test_writable_drift_blocks_before_shutdown(self):
        self.ready_to_stop()
        inventory = dict(ids=self.site.drain.service.ids, sha256='d'*64)
        with patch('native_engine_recovery.discover_writable', return_value=inventory), self.assertRaises(Blocked):
            self.site.evidence('deploy-test', 'stop-engine-and-socket')
        self.assertEqual(self.site.recovery.inventory, inventory)
        self.site.drain.service.stop.assert_not_called()

    def test_stalled_supervisor_during_discovery_blocks_before_stop(self):
        supervisor, clock = self.ready_to_stop()

        def scan(guard, container_ids):
            clock.return_value = 35
            guard()
            return dict(ids=container_ids)

        with patch('native_engine_recovery.discover_writable', side_effect=scan), self.assertRaises(Blocked):
            self.site.evidence('deploy-test', 'stop-engine-and-socket')
        self.assertTrue(supervisor.stop.is_set())
        self.site.drain.service.stop.assert_not_called()

    def test_missing_recovery_custody_stops_before_shutdown(self):
        self.ready_to_stop()
        (self.policy.root/'engine-transfer').unlink()
        with self.assertRaisesRegex(Blocked, 'recovery custody'):
            self.site.evidence('deploy-test', 'stop-engine-and-socket')
        with self.assertRaises(Blocked):
            self.site.evidence('deploy-test', 'cold-state-independent-recovery')
        with self.assertRaises(Blocked):
            self.site.evidence('deploy-test', 'verify-cold-state-and-original-release')

    def test_valid_admission_alone_still_blocks_before_creating_a_journal(self):
        import native_boundary
        import tempfile
        from pathlib import Path
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.host.path = root / 'deployment.lock'
        self.enterContext(patch.object(native_boundary, 'STATE', root))
        with self.assertRaisesRegex(Blocked, 'Native Engine site incomplete'):
            native_boundary.replace_native_engine(self.owner, 'deploy-test', 'b'*64,
                                                  'release', 'c'*40)
        self.assertEqual(list(root.iterdir()), [])

    def test_existing_docker_source_readback_cannot_certify_a_native_checkpoint(self):
        for gate in ('fresh-encrypted-checkpoint', 'local-decrypt-and-readiness',
                     'independent-full-readback-manifest-archive-sidecars',
                     'checkpoint-still-valid-and-no-later-writes'):
            with self.subTest(gate=gate), self.assertRaisesRegex(Blocked, 'Native checkpoint'):
                self.site.evidence('deploy-test', gate)

    def test_reverse_cannot_consume_archive_evidence_alone(self):
        with self.assertRaisesRegex(Blocked, 'Original release'):
            self.site.evidence('deploy-test', 'restore-compatible-cold-state-and-configuration')

    def test_admission_is_pinned_before_the_first_gate(self):
        with patch('native_engine_admission._vendor', return_value='verified'):
            self.assertRegex(self.site.evidence('deploy-test', 'owner-outage-and-vendor-coverage'),
                             '^[a-f0-9]{64}$')
        self.decision['public'] = '8.8.4.4'
        with patch('native_engine_admission._chain', return_value='valid'), self.assertRaises(Blocked):
            self.site.evidence('deploy-test', 'signed-package-chain')

    def test_quiet_watch_cannot_authorize_checkpoint_capture(self):
        from unittest.mock import Mock
        from native_engine_masks import NativeEngineMasks
        from native_engine_packages import NEW, _install_phases
        gate = 'fresh-encrypted-checkpoint'
        phases = _install_phases(NEW)
        rows = [dict(operation='deploy-test', phase=p, sha256='d'*64)
                for p in phases[:phases.index(gate)]]
        f = self.site.original
        f.index, f.engine_id = 4, 'engine'
        roles = ('backend', 'frontend', 'nginx', 'postgres', 'clamav', 'inquiry')
        f.containers = {role: (str(i)*64, 'sha256:' + str(i)*64) for i, role in enumerate(roles)}
        f.binding = ('host', 'session', {})
        supervisor = Mock(renew=self.lease, owner=('host', 'session', 'deploy-test'))
        masks = NativeEngineMasks(Mock(operation='deploy-test'), supervisor)
        masks.host = Mock()
        masks.host.history.return_value = rows
        self.site.bind_masks(masks)
        drain = self.site.drain
        drain.step, drain.stopped = 3, {}
        drain.service._fleet = Mock(return_value={})
        drain.watch = Mock()
        drain.assert_closed = Mock()
        with patch('native_checkpoint._mount') as mount:
            with self.assertRaisesRegex(Blocked, 'Native Engine checkpoint unproven'):
                self.site.evidence('deploy-test', gate)
            drain.watch.check.assert_called()
            mount.assert_not_called()

    def test_reverse_preserves_archive_digest_and_rechecks_release_before_restore(self):
        from unittest.mock import Mock
        from threading import Event
        from native_engine_packages import OLD
        supervisor = Mock(stop=Event(), last=0, transferred=False, renew=self.lease)
        supervisor.thread.is_alive.return_value = True
        masks = Mock(version=OLD, supervisor=supervisor)
        self.site.drain = Mock(masks=masks, failed=False, assert_closed=Mock())
        self.site.deadline = 90
        self.enterContext(patch('native_engine_site.time.monotonic', return_value=0))
        recovery = self.site.recovery = Mock(reverse_digest='b'*64)
        recovery.verify.return_value = recovery.reverse_digest

        def verify(fleet, archive, bound, *, before_restore=False):
            self.assertIs(fleet, self.site.original)
            self.assertIs(archive, recovery)
            self.assertIs(bound, masks)
            if before_restore:
                raise Blocked('release changed')
            return 'c'*64

        with patch('native_engine_original.verify_original_release', side_effect=verify), \
                patch('native_engine_restore.restore_compatible') as restore:
            digest = self.site.evidence('deploy-test', 'verify-cold-state-and-original-release')
            self.assertEqual(digest, 'b'*64)
            with self.assertRaisesRegex(Blocked, 'release changed'):
                self.site.evidence('deploy-test', 'restore-compatible-cold-state-and-configuration')
            restore.assert_not_called()
