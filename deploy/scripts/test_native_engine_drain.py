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
        self.m = NativeEngineMasks(Mock(operation='op'), Mock(owner=('host','session','op')))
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

    def closed(self):
        self.prepare()
        terminal = dict(self.active, phase='QUIESCENT', nativeReaped=True, databaseQuiet=True,
                        nativeStatus=0, stoppedBySignal=True, activeClaimSha256=self.d.original.pin['activeSha256'])
        self.enterContext(patch.object(owner, 'assert_closed', return_value=(terminal, owner.encode(terminal))))
        self.enterContext(patch.object(owner, 'assert_no_online_fleet'))
        self.enterContext(patch.object(drain.fleet.recovery, 'verify_old_namespace'))
        self.enterContext(patch('native_lease.holder_sql', return_value='holder'))
        self.query = self.enterContext(patch('native_postgres.bounded_query', return_value={'quiet':True}))
        self.d.original.binding[2]['operator'] = 'operator'
        self.advance()
        self.rows[self.index-1]['ns'] = 1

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
