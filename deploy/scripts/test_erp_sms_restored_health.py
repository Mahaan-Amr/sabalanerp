"""Exercise restored readiness with a simulated host and command boundary."""
import json
import time
import unittest
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import erp_sms_gate_owner as gates
from erp_sms_restored_health import _restored_health


class Lock:
    fd = 9

    def check(self):
        return 17


class RestoredHealth(unittest.TestCase):
    def setUp(self):
        nginx = dict(container='1'*64, image='sha256:' + 'd'*64)
        worker = dict(container='2'*64, image='sha256:' + 'e'*64)
        session = dict(phase='ROLLBACK_STARTED', deploymentId='deploy-test', releaseId='test',
                       targetCommit='b'*40, controlImage='sha256:' + 'f'*64, bootstrap=False,
                       previousApplicationTopology='erp-only', targetApplicationTopology='erp-only',
                       rollbackReleaseSet=dict(nginx=nginx['image'], backend=worker['image']))
        self.actors = (('sabalan-rt-' + '1'*48, 'a'*64), ('sabalan-rt-' + '2'*48, 'b'*64))
        self.inputs = dict(lock=Lock(), session=session, pin=dict(release=dict(oid='10', system='123',
            operation='deploy-old'), fleet=dict(backend=worker, nginx=nginx), activeSha256='0'*64),
            observed=dict(databaseOid='11', systemIdentifier='123', database='sabalanerp'),
            pair=lambda: self.actors, deadline=time.monotonic()+300, checkpoint_hash='3'*64)
        names = ('postgres-query-and-isolated-write retired-inquiry-archive backend-readiness frontend-health '
                 'retired-inquiry-ingress nginx-health contracts-storage hr-storage accounting-storage dispatch-storage '
                 'support-storage performance-export-storage uploads-storage database-file-references '
                 'checkpoint-manifest database-connection-capacity')
        self.report = dict(format='sabalan-deployment-report', version=2, applicationTopology='erp-only',
            mode='ROLLBACK', deploymentId='deploy-test', releaseId='test', targetCommit='b'*40,
            gates=[dict(name=name, passed=True) for name in names.split()])
        self.report['gates'][-2]['details'] = dict(checksum='3'*64, releaseId='test', remoteReadBack=True)
        self.commands = []
        self.ready = None
        receipt = dict(DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256='7'*64)
        def command(*, action, **kwargs):
            self.assertEqual(action, 'rollback-gates')
            return (['compose', '--profile', 'deployment', 'run', '--no-deps', 'node', 'dist/scripts/deployment-gates.js'],
                    dict(receipt, DEPLOYMENT_GATE_MODE='ROLLBACK', DEPLOYMENT_ALLOW_MISSING_PERFORMANCE_EXPORT_TABLE='false'))
        def execute(args, **kwargs):
            if 'check' in args:
                self.assertEqual(args[-3], 'ROLLBACK')
                return SimpleNamespace(stdout=b'ingress', stderr=b'')
            if 'config' in args:
                return SimpleNamespace(stdout=json.dumps(dict(services=dict(deployment=dict(
                    network_mode='container:' + nginx['container'])))))
            self.commands.append(args[-1])
            self.ready = time.time_ns()
        def private(host, file, *args):
            self.assertIn(file.name, ('deploy-test.rollback.json', 'deployment-report.json'))
            return deepcopy(self.report), ((1, 2, 3, 4, self.ready), b'digest')
        transport = Mock()
        transport.verify_control_graph.return_value = transport.verify_original_roles.return_value = b'roles'
        self.enterContext(patch.multiple(gates, ROOT=Path.cwd(), InheritedHost=Lock, observer=Mock(),
            _docker=Mock(return_value=b'[{}]'), transport=transport, _private=private, _drained_command=command,
            _render_checkpoint=Mock(return_value=dict(services=dict(deployment=dict(networks={})))),
            _sms_checkpoint_retention=Mock(return_value=receipt)))
        self.enterContext(patch.object(gates.subprocess, 'run', execute))
        self.runtime_original = gates._verify_started
        self.runtime = self.enterContext(patch.object(gates, '_verify_started'))
        self.enterContext(patch.object(gates.pg, 'owned'))
        self.enterContext(patch.object(Path, 'lstat', return_value=SimpleNamespace(
            st_nlink=1, st_dev=1, st_ino=2, st_ctime_ns=3, st_size=4)))
        self.enterContext(patch.object(gates.os.path, 'lexists', return_value=False))

    def test_owner_can_recheck_both_private_reports_without_rerunning_rollback_gates(self):
        recheck, terminal = _restored_health(**self.inputs)
        self.assertEqual(recheck(), self.report)
        self.assertEqual(self.commands, ['dist/scripts/deployment-gates.js'])

    def test_loss_of_reader_identity_consumes_recheck_even_if_it_returns(self):
        recheck, terminal = _restored_health(**self.inputs)
        original = self.actors
        self.actors = original[::-1]
        with self.assertRaises(RuntimeError):
            recheck()
        self.actors = original
        with self.assertRaises(RuntimeError):
            recheck()

    def test_source_oid_or_unpaired_claims_stop_before_command(self):
        for changes in (dict(observed=dict(self.inputs['observed'], databaseOid='10')),
                        dict(pair=lambda: None), dict(pair=lambda: self.actors[:1]*2)):
            with self.subTest(changes=changes), self.assertRaises(RuntimeError):
                _restored_health(**dict(self.inputs, **changes))
        self.assertEqual(self.commands, [])

    def test_command_success_requires_all_rollback_gates_and_exact_remote_checkpoint(self):
        original = self.report
        for change in (lambda r: r.update(mode='RELEASE'), lambda r: r['gates'].pop(2),
                       lambda r: r['gates'][3].update(passed=False),
                       lambda r: r['gates'][-2]['details'].update(checksum='8'*64),
                       lambda r: r['gates'][-2]['details'].update(remoteReadBack=1)):
            self.report = deepcopy(original)
            change(self.report)
            with self.subTest(change=change), self.assertRaises(RuntimeError):
                _restored_health(**self.inputs)

    def test_terminal_reader_keeps_original_reports_after_maintenance(self):
        _, terminal = _restored_health(**self.inputs)
        self.runtime.assert_called_once()
        self.inputs['pair'] = None
        self.assertIsNone(terminal())
        self.ready += 1
        with self.assertRaises(Exception):
            terminal()

    def test_retained_build_uses_embedded_commit_and_journal(self):
        session = self.inputs['session']
        session['rollbackPerformanceEnvironment'] = dict(PERFORMANCE_RELEASE_COMMIT='b'*40)
        candidate = '2'*64
        raw = json.dumps([candidate, 'image', True, 'sabalanerp', 'backend', 'APP_COMMIT=x',
                          'DEPLOYMENT_RELEASE_ID=y']).encode()
        with patch.object(gates, '_docker', side_effect=[raw, b'a'*40]), patch.object(
                gates.subprocess, 'run', return_value=SimpleNamespace(stdout=b'',stderr=b'')) as child:
            with self.assertRaises(Exception):
                self.runtime_original(candidate, session, lambda: 5)
            self.assertIn('verify-retained', child.call_args.args[0])

class Continuity(unittest.TestCase):
    def test_changed_lifetime_or_claim_permanently_blocks_publication(self):
        from erp_sms_restored_health import _continuity
        for changed in [('new pid', 'original claim'), ('pid', 'new claim')]:
            sample = Mock(return_value=('pid', 'original claim'))
            validate = Mock(return_value=None)
            check = _continuity(sample, validate)
            check()
            sample.return_value = changed
            with self.assertRaises(ValueError):
                check()
            sample.return_value = ('pid', 'original claim')
            with self.assertRaises(ValueError):
                check()

    def test_change_during_closed_health_is_rejected(self):
        from erp_sms_restored_health import _continuity
        with self.assertRaises(ValueError):
            _continuity(Mock(side_effect=[1, 2]), lambda: None)

    def test_real_sample_checks_both_guardians_and_rejects_replaced_claim(self):
        import hashlib
        from erp_sms_restored_health import _restored_sample
        api = 'backend-api-' + 'e'*48
        names = ('nginx', 'erp-release-edge', 'backend', 'frontend', 'frontend-green', api)
        fleet = {name: dict(container=str(i)*64, image='image', slot='e'*64)
                 for i, name in enumerate(names)}
        rows = {item['container']: [item['container'], 'image', role, 'sabalanerp', role,
                'False', 'running', 20+i, 0, False, True, False, False, False, '', 't', '', 0, 'healthy', {}]
                for i, (role, item) in enumerate(fleet.items())}
        def inspect(*args):
            if args[0] == 'ps':
                return '\n'.join([*rows, 'retired']).encode()
            return json.dumps(rows[args[-1]]).encode()
        host = Mock()
        claims = [(dict(phase='ACTIVE', namespace=name), name.encode()) for name in ('worker', 'api')]
        actors = tuple((claim['namespace'], hashlib.sha256(raw).hexdigest()) for claim, raw in claims)
        host.owner.read_state.side_effect = lambda path: claims[int('erp-api' in path.parts)]
        with patch('native_source._docker', inspect), patch('os.listdir', return_value=[]), \
                patch('erp_sms_drain._retired_postgres', return_value=('retired',)), \
                patch('erp_sms_lease._private', return_value=({}, 'pin')):
            _restored_sample(host, fleet, 'pg', actors, 'operation')
            self.assertEqual([x.args[0] for x in host.verify_guardian.call_args_list], [22, 25])
            claims[1] = (claims[1][0], b'other')
            with self.assertRaises(ValueError):
                _restored_sample(host, fleet, 'pg', actors, 'operation')
