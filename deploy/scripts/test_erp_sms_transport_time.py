"""The original rollback clock also bounds the stopped-journal observer."""
from unittest import TestCase
from unittest.mock import patch
from subprocess import CompletedProcess
from erp_sms_drain_readback import _stopped_transport


class GrantDiagnostics(TestCase):
    def test_redacted_deadline_and_original_failure(self):
        from erp_sms_checkpoint_phases import _grant_step
        from unittest.mock import Mock
        sink = Mock()
        failure = RuntimeError('sensitive grant bytes')
        with patch.dict('sys.modules', syslog=sink), patch('time.time_ns', side_effect=[151*10**9,182*10**9]):
            with self.assertRaises(RuntimeError) as caught:
                with _grant_step('store', 10**9):
                    raise failure
        self.assertIs(caught.exception, failure)
        self.assertEqual([call.args[1] for call in sink.syslog.call_args_list], [
            'ERP_SMS_GRANT store start age_ms=150000 remaining_ms=30000',
            'ERP_SMS_GRANT store failed age_ms=181000 remaining_ms=-1000'])

    def test_unavailable_logging_does_not_change_control_flow(self):
        from erp_sms_checkpoint_phases import _grant_step
        with patch.dict('sys.modules', syslog=None):
            with _grant_step('store', 1):
                pass
            with self.assertRaises(TimeoutError):
                with _grant_step('store', 1):
                    raise TimeoutError


class TransportWindow(TestCase):
    def observe(self, phase, deadline=None, *, now=100, finish=100):
        session = dict(phase=phase, deploymentId='deploy-scope', targetCommit='1'*40)
        pin = dict(fleet={'nginx':dict(container='2'*64)},release=dict(erpEdge=dict(head='3'*64)))
        result = CompletedProcess([],0,b'a'*64,b'')
        with patch('erp_sms_drain_readback.time.monotonic', side_effect=[now, now, finish]), \
                patch('erp_sms_drain_readback.subprocess.run', return_value=result) as run:
            self.assertEqual(_stopped_transport(session,pin,deadline=deadline),result.stdout)
            return run.call_args.kwargs['timeout']

    def test_drain_and_rollback_limits(self):
        self.assertEqual(self.observe('TRAFFIC_BLOCKED'),420)
        self.assertEqual(self.observe('ROLLBACK_STARTED',400),120)
        self.assertEqual(self.observe('ROLLBACK_STARTED',112),12)

    def test_expired_or_unbound_observation_fails(self):
        for end in (None,95,100,1001):
            with self.subTest(end=end), self.assertRaises((ValueError,RuntimeError)):
                self.observe('ROLLBACK_STARTED',end)
        with self.assertRaises((ValueError,RuntimeError)):
            self.observe('ROLLBACK_STARTED',105,finish=105)


class CarrierProjection(TestCase):
    def test_exact_order_identity_and_bounds(self):
        import erp_sms_checkpoint_marker as marker
        ids = ('a' * 64, 'b' * 64)
        first, second = [(f'["{cid}"]\n').encode() for cid in ids]
        with patch.object(marker, '_docker', return_value=first+second) as run:
            self.assertEqual(marker._inspect_carriers(ids, 'projection', len(first)), [first, second])
            run.assert_called_once_with('inspect', '--type=container', '--format', 'projection', *ids)
        for raw in (second+first, first+first, first, first+second+first, first+second[:-1],
                    first+b' '+second, b'{}\n'+second, b'invalid\n'+second):
            with self.subTest(raw=raw), patch.object(marker, '_docker', return_value=raw):
                with self.assertRaises((ValueError, RuntimeError)):
                    marker._inspect_carriers(ids, 'projection', len(first))


class PreExecutionReturn(TestCase):
    def test_disconnect_from_first_peer_check_to_final_handoff(self):
        from erp_release_operator import _return_before_stage
        from erp_sms_acquire import _comparison_owner, _run_sms_comparison
        from unittest.mock import Mock
        for failure in ('peer', 'guard', 'prepare', 'compare', 'handoff', 'execute'):
            with self.subTest(failure=failure), patch('erp_sms_source_peer._systemd_owner', return_value='original'), \
                    patch('erp_sms_acquire._no_attempt'):
                lock = Mock(fd=9)
                disconnected = False
                events = []

                def point(name):
                    nonlocal disconnected
                    if name == failure or disconnected:
                        disconnected = True
                        raise ConnectionError

                observe, compare, returning = _comparison_owner(lock, lambda: point('peer'), 'deployment')

                def run(enter):
                    point('handoff')
                    enter(lambda: None)
                    point('execute')

                def prepare():
                    point('prepare')
                    return None, None, lambda: point('compare'), run

                def reserve():
                    events.append('reserve')
                    return prepare

                def bind():
                    observe()
                    if events != ['reserve'] or not returning():
                        raise RuntimeError
                    events.append('bind')

                    def recover():
                        observe()
                        events.append('recover')

                        def publish():
                            observe()
                            events.append('publish')
                            return 'ROLLED_BACK', None, None
                        return publish
                    return recover

                with self.assertRaises(ConnectionError):
                    _run_sms_comparison(reserve, compare, lambda: point('guard'))
                with self.assertRaises(SystemExit) as caught:
                    _return_before_stage(bind)
                self.assertEqual(caught.exception.code, 75 if failure == 'execute' else 77)
                self.assertEqual(events, ['reserve'] if failure == 'execute' else
                                 ['reserve', 'bind', 'recover', 'publish'])

    def test_interrupted_comparison_seals_forward_path_and_checks_original_owner(self):
        from erp_sms_acquire import _comparison_owner
        from unittest.mock import Mock
        lock = Mock(fd=9)
        lock.check.return_value = (1, 2)
        peer = Mock()
        with patch('erp_sms_source_peer._systemd_owner', return_value='original') as owner:
            observe, compare, returning = _comparison_owner(lock, peer, 'deploy-test')
            with self.assertRaises(TimeoutError):
                compare(Mock(side_effect=TimeoutError))
            self.assertTrue(returning())
            peer.side_effect = ConnectionError
            with patch('erp_sms_acquire._no_attempt') as absent:
                observe()
                absent.assert_called_once_with('deploy-test')
                with self.assertRaises((ValueError, RuntimeError)):
                    compare(Mock())
                owner.return_value = 'replacement'
                with self.assertRaises((ValueError, RuntimeError)):
                    observe()

    def test_expiry_during_last_peer_check_keeps_return_available(self):
        from erp_sms_acquire import _comparison_owner
        from erp_sms_checkpoint_phases import _fresh_grant
        from unittest.mock import Mock
        for clock, wall in ((180, 179), (179, 180), (179, -1)):
            with self.subTest(clock=clock, wall=wall), patch('erp_sms_source_peer._systemd_owner', return_value='original'), \
                    patch('erp_sms_acquire._no_attempt'), patch('time.monotonic', return_value=clock), \
                    patch('time.time_ns', return_value=wall * 10**9):
                observe, compare, returning = _comparison_owner(Mock(fd=9), Mock(), 'deployment')
                with self.assertRaises((ValueError, RuntimeError)):
                    compare(lambda enter: enter(lambda: _fresh_grant(180, 0)))
                self.assertTrue(returning())
                observe()

    def test_success_requires_live_peer_and_cannot_be_replayed(self):
        from erp_sms_acquire import _comparison_owner
        from unittest.mock import Mock
        lock, peer = Mock(fd=9), Mock()
        with patch('erp_sms_source_peer._systemd_owner', return_value='original'):
            observe, compare, returning = _comparison_owner(lock, peer, 'deploy-test')
            with patch('erp_sms_acquire._no_attempt'):
                compare(lambda enter: enter(lambda: None))
            self.assertFalse(returning())
            peer.side_effect = ConnectionError
            with self.assertRaises(ConnectionError):
                observe()
            with self.assertRaises((ValueError, RuntimeError)):
                compare(Mock())
            self.assertFalse(returning())

    def test_disconnect_on_both_sides_of_handoff(self):
        from erp_sms_acquire import _comparison_owner
        from unittest.mock import Mock
        for entered in (False, True):
            lock, peer = Mock(fd=9), Mock()
            with patch('erp_sms_source_peer._systemd_owner', return_value='original'), \
                    patch('erp_sms_acquire._no_attempt') as absent:
                observe, compare, returning = _comparison_owner(lock, peer, 'deploy-test')

                def transaction(enter):
                    if entered:
                        enter(lambda: None)
                    peer.side_effect = ConnectionError
                    if entered:
                        observe()
                    else:
                        enter(lambda: None)

                with self.assertRaises(ConnectionError):
                    compare(transaction)
                self.assertEqual(returning(), not entered)
                if entered:
                    with self.assertRaises(ConnectionError):
                        observe()
                else:
                    observe()
                    absent.side_effect = RuntimeError('attempt exists')
                    with self.assertRaises(RuntimeError):
                        observe()
