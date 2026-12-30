from copy import deepcopy
import unittest

from erp_sms_rollback_census import _returned_carriers


class CarrierReturn(unittest.TestCase):
    def setUp(self):
        api = 'backend-api-' + 'e' * 48
        old = 'sha256:' + 'b' * 64
        self.pin = dict(fleet={'backend': dict(container='1'*64, image=old),
                               api: dict(container='2'*64, image='sha256:'+'c'*64, slot='e'*64)})
        self.session = dict(deploymentId='deploy-release', releaseId='release', targetCommit='0'*40,
                            phase='RELEASE_STARTED', rollbackReleaseSet=dict(backend=old),
                            controlImage='sha256:'+'d'*64)
        self.staged = ['3'*64, '4'*64]
        self.result = dict(format='sabalan-enrolled-rollback-carriers/v1',
                           deploymentId='deploy-release', releaseId='release', targetCommit='0'*40,
                           phase='RELEASE_STARTED', inventorySha256='a'*64, recoveryReference='b'*64,
                           journalAnchor='f'*64, carriers=[])
        self.events = []
        common = dict(inventorySha256='a'*64, recoveryReference='b'*64, decisionSha256='c'*64)
        def event(name, details):
            self.events.append(dict(event='biometric-enrolled-'+name, details=details,
                                    phase='RELEASE_STARTED', hash='f'*64))
        event('return-prepared', dict(common, stagedIds=self.staged))
        zero = '0001-01-01T00:00:00Z'
        for role, cid in zip(('backend', api), ('5'*64, '6'*64)):
            orig = self.pin['fleet'][role]
            item = dict(service=role, originalId=orig['container'], id=cid, image=orig['image'])
            event('reader-created', item)
            row = [cid, orig['image'], '/sabalanerp-'+role+'-1', 'sabalanerp', role, 'False', 'created',
                   0, 0, False, False, False, False, False, '', zero, zero, 0]
            self.result['carriers'].append(dict(item, row=row))
        event('return-completed', dict(common, createdIds=['5'*64, '6'*64]))

    def read(self):
        return _returned_carriers(self.session, self.pin, self.result, self.events, self.staged, 'a'*64, 'b'*64)

    def test_exact_images_and_fresh_never_started_pair(self):
        original = deepcopy(self.pin)
        observed = self.read()
        self.assertEqual(self.pin, original)
        self.assertEqual(observed['fleet']['backend']['container'], '5'*64)
        for key, value in [('phase', 'TRAFFIC_OPENED'), ('journalAnchor', '0'*64), ('recoveryReference', '1'*64)]:
            old = self.result[key]
            self.result[key] = value
            self.assertRaises(ValueError, self.read)
            self.result[key] = old
        for item in self.result['carriers']:
            for key, value in [('image', self.session['controlImage']), ('originalId', '9'*64), ('id', '4'*64)]:
                old = item[key]
                item[key] = value
                self.assertRaises(ValueError, self.read)
                item[key] = old
            for index, value in ((6, 'running'), (7, False), (10, True), (17, 1)):
                old = item['row'][index]
                item['row'][index] = value
                self.assertRaises(ValueError, self.read)
                item['row'][index] = old
        self.events[2]['details']['id'] = '8'*64
        self.assertRaises(ValueError, self.read)

    def test_returned_worker_starts_only_after_exact_created_readback(self):
        import json
        import time
        from datetime import datetime, timezone
        from unittest.mock import patch, Mock
        import erp_sms_restored_launch as owner
        self.pin['fleet'].update({role: dict(container=str(i)*64, image='sha256:'+'1'*64)
                                 for i, role in enumerate(('frontend','frontend-green'), 7)})
        runtime = self.read()
        lock = object.__new__(owner.InheritedHost)
        lock.check = lambda: 21
        session = dict(self.session, phase='ROLLBACK_STARTED', bootstrap=False,
                       previousApplicationTopology='erp-only', targetApplicationTopology='erp-only')
        base, rows, calls = {}, {}, []
        for role, item in runtime['fleet'].items():
            cid = item['container']
            row = [cid, item['image'], '/sabalanerp-'+role+'-1', 'sabalanerp', role, 'False', 'exited',
                   0, 0, False, False, False, False, False, '', '2026-01-01T10:00:00.000Z', '2026-01-01T10:05:00.000Z', 0]
            base[role] = [item.get('originalId', cid), *row[1:]]
            rows[cid] = item.get('returnedRow', row) + [None]

        def docker(*args):
            cid = args[-1]
            row = rows[cid]
            if args[0] == 'inspect':
                return json.dumps(row).encode()
            self.assertEqual(args[:2], ('container', 'start'))
            calls.append(row[4])
            row[6:8] = ['running', 123]
            row[10] = True
            time.sleep(.002)
            row[15] = datetime.now(timezone.utc).isoformat(timespec='microseconds').replace('+00:00', 'Z')
            row[18] = 'healthy'
            return (cid+'\n').encode()

        with patch.object(owner, '_docker', docker), patch.object(owner, '_restored_api', return_value=('6'*64, Mock())):
            launch = owner._restored_launch(lock=lock, session=session, pin=runtime, observed={}, baseline=(base,),
                worker=Mock(), guard=lambda: None, closed=lambda: None, deadline=time.monotonic()+60,
                verify_runtime=lambda: None)
            launch()
            self.assertEqual(calls, ['backend', 'backend-api-'+'e'*48, 'frontend', 'frontend-green'])
            self.assertRaises(ValueError, launch)

    def test_return_requires_a_quiet_enrolled_pair_before_replacement(self):
        from erp_sms_rollback_census import _return_enrolled
        from unittest.mock import Mock
        dispatch = Mock(return_value=self.result)
        history = Mock()
        history.enrolled.return_value = ('a'*64, 'b'*64, 'c'*64, lambda: (self.events, Mock()))
        def seal():
            return ((dict(generation=1, recoveryReference='b'*64), (1,)),
                    (dict(reference='b'*64, operationId='c'*64), (2,)))
        def recover(pair, quiet):
            return _return_enrolled(session=self.session, pin=self.pin, history=history,
                pair=pair, seal=seal, initialized=initialized, dispatch=dispatch, quiet=quiet, guard=lambda: None)
        initialized = seal()
        with self.assertRaises(RuntimeError):
            recover(lambda: self.staged, Mock(side_effect=RuntimeError()))
        dispatch.assert_not_called()
        with self.assertRaises(ValueError):
            recover(Mock(side_effect=[self.staged, list(reversed(self.staged))]), lambda: None)
        dispatch.assert_not_called()
        initialized = (initialized[0], (initialized[1][0], (99,)))
        with self.assertRaises(ValueError):
            recover(lambda: self.staged, lambda: None)
        dispatch.assert_not_called()
        initialized = seal()
        runtime, verify, check = recover(lambda: self.staged, lambda: None)
        dispatch.assert_called_once_with()
        self.assertEqual(runtime['fleet']['backend']['container'], '5'*64)
        verify()
        check('ROLLBACK_STARTED')
        self.session['phase'] = 'TRAFFIC_OPENED'
        with self.assertRaises(ValueError):
            recover(lambda: self.staged, lambda: None)
        dispatch.assert_called_once_with()

    def test_completion_renews_before_handoff_and_rechecks_the_exact_pair(self):
        from erp_sms_checkpoint_phases import _renew_enrollment
        calls = []
        def read(name, value):
            def observe():
                calls.append(name)
                return value
            return observe
        saved = (({'generation': 1}, (1,)), ({'operationId': 'c'*64}, (2,)))
        result = _renew_enrollment(check=read('check', None), seal=read('seal', saved),
                                   pair=read('pair', self.staged), renew=read('renew', True))
        self.assertEqual(result, (saved, self.staged))
        self.assertEqual(calls, ['check', 'seal', 'pair', 'renew', 'check', 'seal', 'pair'])

    def test_failed_heartbeat_or_changed_evidence_never_arms_return(self):
        from erp_sms_checkpoint_phases import _renew_enrollment
        from unittest.mock import Mock
        for changes in (dict(renew=lambda: False), dict(renew=lambda: 1),
                        dict(pair=Mock(side_effect=[self.staged, self.staged[::-1]])),
                        dict(seal=Mock(side_effect=[(1, 2), (1, 3)])),
                        dict(check=Mock(side_effect=[None, ValueError()]))):
            options = dict(check=lambda: None, seal=lambda: (1, 2), pair=lambda: self.staged, renew=lambda: True)
            self.assertRaises(ValueError, _renew_enrollment, **dict(options, **changes))

    def test_return_never_accepts_uncertain_dispatch_or_lost_ownership(self):
        from erp_sms_rollback_census import _return_enrolled
        from unittest.mock import Mock
        saved = ((dict(generation=1, recoveryReference='b'*64), (1,)),
                 (dict(reference='b'*64, operationId='c'*64), (2,)))
        for failure in ('dispatch', 'seal', 'quiet', 'guard'):
            with self.subTest(failure=failure):
                history, accept = Mock(), Mock()
                history.enrolled.return_value = ('a'*64, 'b'*64, 'c'*64, accept)
                dispatch = Mock(return_value=self.result)
                options = dict(session=self.session, pin=self.pin, history=history,
                               pair=lambda: self.staged, seal=lambda: saved, initialized=saved,
                               dispatch=dispatch, quiet=lambda: None, guard=lambda: None)
                if failure == 'dispatch':
                    dispatch.side_effect = RuntimeError()
                elif failure == 'seal':
                    options['seal'] = Mock(side_effect=[saved, saved, (saved[0], (saved[1][0], (3,)))])
                else:
                    options[failure] = Mock(side_effect=[None, None, RuntimeError()])
                self.assertRaises((RuntimeError, ValueError), _return_enrolled, **options)
                dispatch.assert_called_once_with()
                accept.assert_not_called()
