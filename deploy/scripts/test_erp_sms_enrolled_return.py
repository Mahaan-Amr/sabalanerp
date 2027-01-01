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

    def test_final_remote_read_runs_once_after_promotion_under_the_same_owner(self):
        from unittest.mock import patch
        import erp_sms_checkpoint_phases as phases
        calls = []
        session = dict(phase='REMOTE_CHECKPOINT_VERIFIED')
        def read(**kwargs):
            self.assertIs(kwargs['session'], session)
            self.assertEqual(kwargs['deadline'], 910)
            calls.append('read')
        with patch.object(phases, '_check_sms_before_mutation', read), patch.object(
                phases.time, 'monotonic', side_effect=[10, 222]):
            self.assertEqual(phases._final_remote_check(session, {}, lambda: calls.append('guard'),
                lambda s: calls.append(s), lambda: calls.append('renew') or True), 222)
        self.assertEqual(calls, ['guard', session, 'guard', 'renew', 'guard', 'read', 'guard'])

    def test_failed_checkpoint_cannot_open_the_installation_window(self):
        from unittest.mock import patch, Mock
        import erp_sms_checkpoint_phases as phases
        guard = Mock()
        with patch.object(phases, '_check_sms_before_mutation', side_effect=ValueError):
            with self.assertRaises(ValueError):
                phases._final_remote_check(dict(phase='REMOTE_CHECKPOINT_VERIFIED'), {}, guard, Mock(), lambda: True)
        self.assertEqual(guard.call_count, 3)

    def test_slow_renewal_precedes_archive_and_stale_handoff_still_fails(self):
        from unittest.mock import patch, Mock
        import erp_sms_checkpoint_phases as phases
        clock = [100.]
        def renew():
            clock[0] += 50
            return True
        def read(**kwargs):
            self.assertEqual(clock[0], 150.)
            clock[0] += 210
        session = dict(phase='REMOTE_CHECKPOINT_VERIFIED')
        with patch.object(phases, '_check_sms_before_mutation', read), patch.object(
                phases.time, 'monotonic', lambda: clock[0]):
            stamp = phases._final_remote_check(session, {}, Mock(), Mock(), renew)
            self.assertEqual(stamp, 360)
            phases._check_direct_handoff(stamp)
            for delta in (-1, 30, 60):
                clock[0] = stamp + delta
                with self.assertRaisesRegex(ValueError, "ERP_RELEASE_UNPROVEN"):
                    phases._check_direct_handoff(stamp)

    def test_failed_renewal_never_opens_archive_or_arms_mutation(self):
        from unittest.mock import patch, Mock
        import erp_sms_checkpoint_phases as phases
        with patch.object(phases, '_check_sms_before_mutation') as read:
            with self.assertRaisesRegex(ValueError, "ERP_RELEASE_UNPROVEN"):
                phases._final_remote_check({}, {}, Mock(), Mock(), lambda: False)
            read.assert_not_called()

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

class EarlyReturn(unittest.TestCase):
    def setUp(self):
        self.api = 'backend-api-'+'e'*48
        old = 'sha256:'+'1'*64
        self.session = dict(deploymentId='deploy-release',releaseId='release',targetCommit='f'*40,
                            rollbackReleaseSet=dict(backend=old),phase='MUTATION_STARTED',controlImage='sha256:'+'2'*64)
        self.pin = dict(fleet={'backend':dict(container='1'*64,image=old),
                               self.api:dict(container='2'*64,image='sha256:'+'3'*64,slot='e'*64)})
        self.inventory = dict(carriers=[dict(service=s,id=i['container'],image=i['image']) for s,i in self.pin['fleet'].items()])
        from erp_sms_pre_stage_history import _hash
        for old in self.inventory['carriers']:
            old['lifetimeSha256'] = _hash(['2026-01-01T09:00:00.010Z',0])
        self.prior = dict(reference='a'*64,inventorySha256=_hash(self.inventory),
            facts=[['backend','1'*64,False,'2026-01-01T10:00:00.010Z'],[self.api,'3'*64,True,'0001-01-01T00:00:00Z']])
        self.suffix = [dict(details=dict(prior=self.prior)),
                       dict(details=dict(service=self.api,previousId='2'*64,id='4'*64),hash='c'*64)]
        item = self.pin['fleet'][self.api]
        zero = '0001-01-01T00:00:00Z'
        row = ['4'*64,item['image'],'/sabalanerp-'+self.api+'-1','sabalanerp',self.api,'False','created',
               0,0,False,False,False,False,False,'',zero,zero,0]
        self.reply = dict(format='sabalan-early-rollback-carriers/v1',deploymentId='deploy-release',releaseId='release',
            targetCommit='f'*40,phase='MUTATION_STARTED',inventorySha256=self.prior['inventorySha256'],
            workerReference='a'*64,journalAnchor='c'*64,carriers=[
               dict(service=self.api,originalId='2'*64,id='4'*64,image=item['image'],row=row)])

    def test_created_api_preserves_exited_worker_and_rejects_role_image_or_id_drift(self):
        from erp_sms_rollback_census import _early_carriers
        def read():
            return _early_carriers(self.session,self.pin,self.reply,self.suffix,self.inventory,
                                   self.prior['facts'],'a'*64)
        runtime = read()
        self.assertEqual(runtime['fleet']['backend'], dict(self.pin['fleet']['backend'], exitedAt=self.prior['facts'][0][3]))
        self.assertEqual(runtime['fleet'][self.api]['container'],'4'*64)
        self.assertEqual(self.pin['fleet'][self.api]['container'],'2'*64)
        item = self.reply['carriers'][0]
        for key, value in (('image',self.session['controlImage']),('service','backend'),('id','3'*64)):
            old = item[key]
            item[key] = value
            self.assertRaises(ValueError,read)
            item[key] = old
        item['row'][6] = 'running'
        self.assertRaises(ValueError,read)

    def test_early_return_requires_owner_removal_of_empty_directory_and_unchanged_files(self):
        from unittest.mock import Mock, patch
        import erp_sms_rollback_census as owner
        for after in ((1, 'pins'),(None, 'other'),(None,'pins')):
            dispatch, accept = Mock(return_value=self.reply),Mock(return_value=(self.suffix,Mock()))
            history = Mock()
            history.early.return_value = (self.inventory,accept)
            with patch.object(owner,'_early_files',side_effect=lambda *_: after if dispatch.called else (1,'pins')), \
                 patch.object(owner,'_early_facts',return_value=(self.prior['facts'],'a'*64)):
                def run():
                    return owner._return_early(session=self.session,pin=self.pin,host=Mock(),history=history,
                        renew=Mock(),dispatch=dispatch,quiet=Mock(),guard=Mock(),witness=Mock(),baseline=Mock())
                if after == (None,'pins'):
                    runtime,verify,_ = run()
                    verify()
                    self.assertEqual(runtime['fleet'][self.api]['container'],'4'*64)
                else:
                    self.assertRaises(ValueError,run)
                    accept.assert_not_called()
                dispatch.assert_called_once_with()
    def test_partial_census_requires_stage_receipts_and_never_started_pair_or_original(self):
        import json
        from unittest.mock import patch
        import erp_sms_rollback_census as owner
        self.session['rollbackReleaseSet']['postgres'] = 'sha256:'+'5'*64
        others = [x*64 for x in '6789']
        for cid in others:
            self.pin['fleet'][cid] = dict(container=cid)
        initial = {}
        for role, item in list(self.pin['fleet'].items())[:2]:
            initial[role] = [item['container'],item['image'],'/sabalanerp-'+role+'-1','sabalanerp',role,
                             'False','running',10,0,False,True,False,False,False,'','2026-01-01T09:00:00.010Z','',0]
        zero = '0001-01-01T00:00:00Z'
        exited = [*initial['backend'][:6],'exited',0,0,False,False,False,False,False,'',
                  initial['backend'][15],self.prior['facts'][0][3],0]
        rows = {'1'*64:exited}
        records = []
        for i, old in enumerate(reversed(self.inventory['carriers'])):
            created = str(i+3)*64
            rows[created] = [created,*initial[old['service']][1:6],'created',0,0,
                             False,False,False,False,False,'',zero,zero,0]
            for step in (2*i,2*i+1,'created-'+str(i)):
                records.append((dict(deploymentId=self.session['deploymentId'],inventory=self.prior['inventorySha256'],
                    workerReference='a'*64,decision='b'*64,step=step,service=old['service'],
                    id=created if type(step) is str else old['id']),None))
        def docker(command,*args):
            if command == 'inspect':
                return json.dumps(rows[args[-1]]).encode()
            self.assertEqual(command,'ps')
            return '\n'.join(others+['5'*64]+visible).encode()
        with patch.object(owner,'_docker',side_effect=docker), patch.object(owner,'_retired_postgres',return_value=('5'*64,)):
            for count, live in ((2,'1'),(3,'13'),(4,'13'),(5,'3'),(6,'34')):
                visible = [x*64 for x in live]
                def run():
                    return owner._early_facts(self.session,self.pin,(initial,),self.inventory,(records[:count],))
                facts, reference = run()
                self.assertEqual(reference,'a'*64)
                self.assertEqual(sorted(row[1] for row in facts),visible)
                if count in (3,4):
                    self.assertEqual(facts,self.prior['facts'])
                visible.append('f'*64)
                self.assertRaises(ValueError,run)
                visible.pop()
                row = rows[visible[-1]]
                before = row[15]
                row[15] = '2026-01-01T09:00:00.099Z'
                self.assertRaises(ValueError,run)
                row[15] = before
                records[1][0]['step'] = 0
                self.assertRaises(ValueError,run)
                records[1][0]['step'] = 1

    def test_pointer_or_prepared_temporary_file_blocks_before_backup_or_dispatch(self):
        from unittest.mock import Mock, patch
        import erp_sms_rollback_census as owner
        for name in ('protected-configuration.current.json','biometric-registry.prepared.json',
                     'biometric-registry.prepared.json.tmp','protected-configuration.current.json.pending'):
            with patch.object(owner.os,'listdir',return_value=[name]):
                self.assertRaises(ValueError, owner._early_files, Mock(), self.session)
