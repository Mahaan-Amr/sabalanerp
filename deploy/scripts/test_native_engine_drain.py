"""Synthetic Engine gates, without live containers or database access."""
import hashlib
import unittest
from unittest.mock import Mock, patch

import native_engine_drain as drain
from docker_engine_controller import Blocked
from native_source_fence import owner


class Drain(unittest.TestCase):
    def test_only_clean_terminal_record_of_original_guardian_is_accepted(self):
        active = dict(phase='ACTIVE', guardian={'pid': 12}, lock=dict(device='3', inode='4'))
        digest = hashlib.sha256(owner.encode(active)).hexdigest()
        terminal = dict(active, phase='QUIESCENT', nativeReaped=True, databaseQuiet=True,
                        nativeStatus=0, stoppedBySignal=True, activeClaimSha256=digest)
        drain.verify_terminal(digest, terminal, (3, 4))
        for change in (dict(guardian={'pid': 99}), dict(nativeStatus=125), dict(databaseQuiet=False),
                       dict(activeClaimSha256='f'*64), dict(lock=dict(device='3', inode='8'))):
            with self.assertRaises(Blocked):
                drain.verify_terminal(digest, terminal | change, (3, 4))

    def prepare(self):
        from native_engine_packages import _install_phases, NEW, OLD
        from native_engine_masks import NativeEngineMasks
        from native_engine_fleet import NativeEngineFleet
        f = object.__new__(NativeEngineFleet)
        f.operation, f.index, f.commit, f.release = 'op', 4, 'a'*40, 'release'
        f.binding = ('host', 'session', {})
        f.engine_id, f.report, f.postgres = 'engine', 'report', {}
        roles = ('backend', 'frontend', 'nginx', 'postgres', 'clamav', 'inquiry')
        f.containers = {role: (str(i)*64, 'sha256:'+'1'*64) for i, role in enumerate(roles)}
        f.snapshot = ({r:[0,'start','finish',22,[]] for r in roles}, {})
        self.active = dict(phase='ACTIVE', lock=dict(device='3', inode='4'))
        f.pin = dict(activeSha256=hashlib.sha256(owner.encode(self.active)).hexdigest(), release={})
        self.rows = [dict(operation='op', phase=p, sha256='d'*64) for p in _install_phases(OLD)]
        self.index = _install_phases(NEW).index('inhibit-workers-and-auto-restarts')
        from docker_engine_controller import Supervisor
        self.m = NativeEngineMasks(Mock(operation='op'), Supervisor(lambda: ('host','session','op')))
        self.m.supervisor.check()
        self.m.host = Mock()
        self.m.host.history.side_effect = lambda *_: self.rows[:self.index]
        def fake(name, result=None):
            return self.enterContext(patch(name, return_value=result))
        fake('native_engine_fleet._armed', (f.pin, self.active))
        self.inventory = fake('native_engine_fleet._inventory', (f.engine_id,f.containers,f.snapshot,
                              {r:dict(Config={}) for r in roles[:3]}))
        fake('native_engine_fleet._database', f.report)
        fake('native_postgres.verify', {})
        self.retained = fake('native_source_fence._docker', b'[]')
        import json
        self.retained.return_value = json.dumps([dict(Id=cid, Image=image) for cid, image in list(f.containers.values())[3:]])
        self.manual = fake('native_source_fence.manual_stop', 'manual')
        self.stop = fake('native_source_fence.stop_exact')
        self.lock = fake('native_source_fence.runtime_lock', Mock())
        fake('native_source_fence._control', (3,4))
        self.stopped = fake('native_engine_service.NativeEngineService._fleet',
                            {r:(f.containers[r],0,'start','finish','manual') for r in roles})
        self.d = drain.NativeEngineDrain(self.m, f)
        self.addCleanup(self.d.close)

    def fleet_observer(self):
        from native_advisory import NativeAdvisory
        advisory = NativeAdvisory(Mock(path=drain.fleet.STATE / 'deployment.lock'), 'op')
        advisory.binding = Mock(return_value=('host', 'session', {}))
        return drain.fleet.NativeEngineFleet(advisory, 'op', 'release', 'a'*40, {})

    def test_failed_fleet_observation_permanently_blocks_drain(self):
        self.prepare()
        self.enterContext(patch('native_postgres.check_identity'))
        self.enterContext(patch('native_engine_fleet._serving'))
        gates = drain.fleet.GATES
        for passed in range(len(gates) + 1):
            with self.subTest(passed=passed):
                f = self.fleet_observer()
                for gate in gates[:passed]:
                    f.evidence('op', gate)
                if passed == len(gates):
                    drain.NativeEngineDrain(self.m, f).close()
                attempt = gates[passed] if passed < len(gates) else gates[-1]
                with patch('native_engine_fleet._inventory', side_effect=RuntimeError()):
                    with self.assertRaises(Blocked):
                        f.evidence('op', attempt)
                with self.assertRaises(Blocked):
                    drain.NativeEngineDrain(self.m, f)
                with self.assertRaises(Blocked):
                    f.evidence('op', attempt)
                with self.assertRaises(Blocked):
                    drain.NativeEngineDrain(self.m, f)

    def test_nested_failed_observation_cannot_be_overwritten_by_outer_success(self):
        self.prepare()
        f = self.fleet_observer()

        def observe(*args):
            with self.assertRaises(Blocked):
                f.evidence('op', drain.fleet.GATES[0])
            return self.inventory.return_value

        self.inventory.side_effect = observe
        with self.assertRaises(Blocked):
            f.evidence('op', drain.fleet.GATES[0])

    def test_existing_drain_loses_closure_after_fleet_or_operation_failure(self):
        for failure in ('fleet', 'operation'):
            with self.subTest(failure=failure):
                self.closed()
                self.advance()
                self.advance()
                self.d.assert_closed()
                with self.assertRaises(Blocked):
                    if failure == 'fleet':
                        self.d.original.evidence('op', drain.fleet.GATES[-1])
                    else:
                        self.d.evidence('other', drain.GATES[1])
                with self.assertRaises(Blocked):
                    self.d.assert_closed()
                self.doCleanups()

    def advance(self):
        row = self.rows[self.index]
        row['sha256'] = self.d.evidence('op', row['phase'])
        self.assertRegex(row['sha256'], '^[a-f0-9]{64}$')
        self.index += 1

    def test_inhibition_stops_only_active_ids_after_guard_and_latches_error(self):
        self.prepare()
        self.stop.side_effect = [None, RuntimeError()]
        with self.assertRaises(Blocked):
            self.advance()
        with self.assertRaises(Blocked):
            self.advance()
        self.assertEqual([c.args[0] for c in self.stop.call_args_list], ['0'*64,'1'*64])

    def closed(self, changes="a"*64):
        self.prepare()
        terminal = dict(self.active, phase='QUIESCENT', nativeReaped=True, databaseQuiet=True,
                        nativeStatus=0, stoppedBySignal=True, activeClaimSha256=self.d.original.pin['activeSha256'])
        self.enterContext(patch.object(owner, 'assert_closed', return_value=(terminal, owner.encode(terminal))))
        self.enterContext(patch.object(owner, 'assert_no_online_fleet'))
        self.enterContext(patch.object(drain.fleet.recovery, 'verify_old_namespace'))
        self.enterContext(patch('native_lease.holder_sql', return_value='holder'))
        self.query = self.enterContext(patch('native_postgres.bounded_query', return_value={'quiet':True, 'changes':changes}))
        self.d.original.binding[2]['operator'] = 'operator'
        self.watch = self.enterContext(patch('native_engine_drain.BusinessWatch')).return_value
        self.watch.check.return_value = 'b'*64
        self.advance()
        self.rows[self.index-1]['ns'] = 1

    def test_quiet_sample_without_business_change_tracking_blocks_drain(self):
        with self.assertRaises(Blocked):
            self.closed(changes=None)

    def test_quiet_database_with_changed_counters_blocks_closure(self):
        self.closed()
        self.advance()
        self.advance()
        self.query.return_value = {'quiet': True, 'changes': 'b'*64}
        with self.assertRaises(Blocked):
            self.d.assert_closed()

    def test_nested_business_file_alarm_stays_pending_until_close(self):
        import tempfile
        from pathlib import Path
        import native_engine_watch as monitor
        directory = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        names = ('storage_contracts', 'storage_hr_hiring', 'storage_accounting_contracts',
                 'storage_dispatch_documents', 'storage_support_tickets',
                 'storage_performance_exports', 'uploads')
        paths = {'sabalanerp_backend_' + name: directory / name for name in names}
        for path in paths.values():
            path.mkdir()
        (directory / 'uploads' / 'nested').mkdir()
        self.enterContext(patch.object(monitor.transport, 'verify_backing', return_value=paths))
        kernel = self.enterContext(patch.object(monitor.ctypes, 'CDLL')).return_value
        kernel.inotify_init1.return_value = 42
        kernel.inotify_add_watch.side_effect = range(1, 9)
        self.enterContext(patch.object(monitor.os, 'O_CLOEXEC', 1, create=True))
        self.enterContext(patch.object(monitor.os, 'O_NONBLOCK', 2, create=True))
        self.enterContext(patch.object(monitor.select, 'POLLIN', 1, create=True))
        poll = self.enterContext(patch.object(monitor.select, 'poll', create=True)).return_value
        poll.poll.return_value = []
        close = self.enterContext(patch.object(monitor.os, 'close'))
        watch = monitor.BusinessWatch(Mock(), Mock())
        self.assertRegex(watch.check(), '^[a-f0-9]{64}$')
        self.assertEqual(kernel.inotify_add_watch.call_count, 8)
        poll.poll.return_value = [(42, 1)]
        with self.assertRaises(Blocked):
            watch.check()
        watch.close()
        close.assert_called_once_with(42)
        with self.assertRaises(Blocked):
            watch.check()

    def test_file_alarm_after_forward_drain_permanently_blocks_reverse(self):
        self.closed()
        self.advance()
        self.advance()
        self.index = next(i+1 for i,r in enumerate(self.rows) if r['phase']=='TARGET_FAILED')
        self.m.version = '29.2.1'
        self.d.service.original = self.stopped.return_value
        self.watch.check.side_effect = Blocked()
        with self.assertRaises(Blocked):
            self.advance()
        self.watch.check.side_effect = None
        with self.assertRaises(Blocked):
            self.advance()

    def test_quiet_database_and_unchanged_lock_required_even_when_engine_is_offline(self):
        self.closed()
        self.advance()
        self.advance()
        self.d.assert_closed()
        self.query.return_value = {'quiet':False}
        with self.assertRaises(Blocked):
            self.d.assert_closed()
        self.query.return_value = {'quiet':True}
        with self.assertRaises(Blocked):
            self.d.assert_closed()

    def test_quiet_query_excludes_concurrent_supervisor_renewal(self):
        from threading import Event, Thread
        self.closed()
        self.advance()
        self.advance()
        attempting, renewed = Event(), Event()

        def renew():
            renewed.set()
            return ('host', 'session', 'op')

        def watch():
            attempting.set()
            self.m.supervisor.check()

        worker = Thread(target=watch)
        self.m.supervisor.renew = renew

        def query(command):
            worker.start()
            self.assertTrue(attempting.wait(2))
            return {'quiet': not renewed.wait(0.1), 'changes':'a'*64}

        self.query.side_effect = query
        self.d.assert_closed()
        worker.join(2)
        self.assertTrue(renewed.is_set())

    def test_reverse_rechecks_target_without_replaying_forward_stops(self):
        self.closed()
        self.advance()
        self.advance()
        self.index = next(i+1 for i,r in enumerate(self.rows) if r['phase']=='TARGET_FAILED')
        self.m.version = '29.2.1'
        self.d.service.original = self.stopped.return_value
        self.advance()
        self.assertEqual(self.stopped.call_args.args, ('29.10.2',))
        self.stopped.return_value = {}
        with self.assertRaises(Blocked):
            self.advance()
        self.assertEqual(self.stop.call_count, 3)

    def test_incomplete_or_unsafe_preflight_never_stops_anyone(self):
        for drift in ('journal', 'wrong-owner', 'unsafe-signal', 'unarmed', 'retained'):
            with self.subTest(drift=drift):
                self.prepare()
                if drift == 'journal':
                    self.rows[1]['phase'] = 'unknown'
                elif drift == 'wrong-owner':
                    self.m.supervisor.owner = ('host','different','op')
                elif drift == 'unsafe-signal':
                    self.inventory.return_value[-1]['backend']['Config']['StopSignal'] = 'SIGQUIT'
                else:
                    if drift == 'retained':
                        self.manual.side_effect = Blocked()
                    else:
                        self.d.original.index = 0
                with self.assertRaises(Blocked):
                    self.advance()
                self.stop.assert_not_called()
                self.doCleanups()
