from contextlib import nullcontext
import copy
import unittest

from native_source_fence import verify_fleet


class SourceFenceTest(unittest.TestCase):
    def setUp(self):
        self.pins = {}
        self.rows = []
        for i, service in enumerate(('postgres', 'backend', 'frontend', 'nginx', 'clamav', 'inquiry')):
            cid, image = self.pins[service] = (str(i)*64, 'sha256:' + str(i)*64)
            live = service in ('postgres', 'nginx')
            self.rows.append(dict(Id=cid, Image=image, RestartCount=0,
                Config=dict(Labels={'com.docker.compose.project': 'sabalanerp',
                                    'com.docker.compose.service': service}),
                HostConfig=dict(RestartPolicy=dict(Name='unless-stopped', MaximumRetryCount=0)),
                State=dict(Status='running' if live else 'exited', Running=live,
                           Restarting=False, Paused=False, Pid=i+10 if live else 0,
                           StartedAt='start', FinishedAt='end')))

    def test_only_original_database_and_edge_can_run(self):
        original = verify_fleet(self.pins, self.rows)
        self.assertEqual(original, verify_fleet(self.pins, self.rows[::-1]))
        for i in [1, 2, 4, 5]:
            rows = copy.deepcopy(self.rows)
            rows[i]['State'].update(Status='running', Running=True, Pid=18)
            with self.assertRaises(RuntimeError):
                verify_fleet(self.pins, rows)
        with self.assertRaises(RuntimeError):
            verify_fleet(self.pins, self.rows + [self.rows[1]])
        self.rows[1]['RestartCount'] += 1
        self.assertNotEqual(original, verify_fleet(self.pins, self.rows))

    def test_only_the_target_operation_can_hold_maintenance(self):
        from native_source_fence import verify_maintenance
        marker = dict(deploymentId='deploy-123', releaseId='candidate',
                      message='maintenance', activatedAt='2026-12-01T10:00:00.000Z')
        verify_maintenance(marker, 'deploy-123', 'candidate')
        for change in (dict(deploymentId='other'), dict(releaseId='old'), dict(activatedAt='')):
            with self.assertRaises(RuntimeError):
                verify_maintenance(dict(marker, **change), 'deploy-123', 'candidate')

    def test_no_reuse_after_probe_loss(self):
        from native_source_fence import SourceFence
        from test_native_source import SourceTest
        from docker_engine_controller import Supervisor
        from unittest.mock import patch
        fixture = SourceTest()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        self.pins.update(fixture.containers)
        with Supervisor(fixture.source) as supervisor:
            with patch('native_source_fence.observe', side_effect=['a'*64, 'a'*64, 'b'*64, 'a'*64]), \
                    patch('native_source_fence.runtime_lock', return_value=nullcontext(10)):
                with SourceFence(supervisor, self.pins) as fence:
                    args = supervisor.owner, 'candidate', 'e'*40
                    self.assertEqual(fence.fenced(*args), 'a'*64)
                    for _ in range(2):
                        with self.assertRaises(RuntimeError):
                            fence.fenced(*args)
                with self.assertRaises(RuntimeError):
                    fence.fenced(*args)

    def test_https_maintenance_requires_both_origins_and_readiness(self):
        import native_source_fence as fence
        from unittest.mock import patch
        with patch('subprocess.check_output', return_value=b'503') as curl:
            fence.probe()
            self.assertEqual({call.args[0][-1] for call in curl.call_args_list},
                             {'https://' + domain + path for domain in
                              ('sabalanerp.com', 'inquiry.sabalanerp.com') for path in ('/', '/api/ready')})
            curl.side_effect = [b'503', b'503', b'503', b'410']
            with self.assertRaises(RuntimeError):
                fence.probe()

    def test_exact_erp_only_nginx_config(self):
        from native_source_fence import verify_nginx
        from pathlib import Path
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            template = Path(__file__).parent.parent / 'nginx'
            for name in ['maintenance-check.conf', 'nginx.conf']:
                (root / name).write_bytes((template / name).read_bytes())
            (root / 'conf.d').mkdir()
            conf = root / 'conf.d/default.conf'
            conf.write_bytes((template / 'conf.d/erp-only.conf.template').read_bytes()
                             .replace(b'${DOMAIN}', b'sabalanerp.com')
                             .replace(b'${INQUIRY_DOMAIN}', b'inquiry.sabalanerp.com'))
            verify_nginx(root)
            extra = root / 'conf.d/extra.conf'
            extra.touch()
            with self.assertRaises(RuntimeError):
                verify_nginx(root)
            extra.unlink()
            conf.write_bytes(b'changed')
            with self.assertRaises(RuntimeError):
                verify_nginx(root)

    def test_requires_stable_closed_receipts(self):
        import native_source_fence as fence
        from types import SimpleNamespace
        from unittest.mock import patch
        source = SimpleNamespace(_lease=SimpleNamespace(_operation='deploy-test', _release='candidate'),
                                 _pin=dict(database='erp', databaseOid='42', systemIdentifier='100'))
        marker = dict(deploymentId='deploy-test', releaseId='candidate',
                      message='maintenance', activatedAt='2026-12-01T10:00:00.000Z')
        claim = dict(lock=dict(device='3', inode='7'), clusterIdentifier='100', initialDatabase=dict(name='erp', oid='42'))
        values = {'deployment-maintenance.json': marker,
                  'state.json': dict(mode='NORMAL', updatedAt=marker['activatedAt'])}
        def read(path):
            value = values.get(path.name)
            return value, fence.owner.encode(value) if value else None
        with patch.object(fence.owner, 'read_state', side_effect=read), \
                patch.object(fence.owner, 'assert_closed', return_value=(claim, fence.owner.encode(claim))) as check, \
                patch.object(fence.os, 'listdir', return_value=list(values)), \
                patch.object(fence.owner, 'assert_no_online_fleet'):
            fence.receipts(source, (3, 7))
            values['deployment-bootstrap-native.json'] = dict(phase='ACTIVE')
            with self.assertRaises(RuntimeError):
                fence.receipts(source, (3, 7))
            del values['deployment-bootstrap-native.json']
            for lock in (None, dict(device='4', inode='7'), dict(device='3', inode='8')):
                with self.subTest(lock=lock):
                    stale = claim.copy()
                    if lock is None:
                        del stale['lock']
                    else:
                        stale['lock'] = lock
                    check.return_value = stale, fence.owner.encode(stale)
                    with self.assertRaises(RuntimeError):
                        fence.receipts(source, (3, 7))
            check.return_value = None, None
            with self.assertRaises(RuntimeError):
                fence.receipts(source, (3, 7))

    def test_persisted_stop_cannot_be_inferred_from_exited(self):
        import native_source_fence as fence
        from unittest.mock import patch
        row = self.rows[1]
        row['Created'] = 'birth'
        state = dict(ID=row['Id'], Image=row['Image'], RestartCount=0, Created='birth',
                     HasBeenManuallyStopped=True, State=row['State'])
        with patch.object(fence.legacy, 'private', return_value=(state, 'receipt')):
            self.assertEqual(fence.manual_stop(row), 'receipt')
            state['HasBeenManuallyStopped'] = False
            with self.assertRaises(RuntimeError):
                fence.manual_stop(row)

    def test_extra_worker_outside_the_project_is_also_rejected(self):
        import native_source_fence as fence
        from unittest.mock import patch
        output = ' '.join(self.pins[k][0] for k in ('nginx', 'postgres'))
        with patch.object(fence, '_docker', return_value=output.encode()) as docker:
            fence.only_edge_and_database(self.pins)
            docker.return_value += b' ' + b'f'*64
            with self.assertRaises(RuntimeError):
                fence.only_edge_and_database(self.pins)

    def test_native_forward_receipt_is_required_without_signal_intent(self):
        import native_source_fence as fence
        from pathlib import Path
        from types import SimpleNamespace
        from unittest.mock import patch
        source = SimpleNamespace(_lease=SimpleNamespace(_operation='deploy-test', _release='candidate'),
                                 _host=SimpleNamespace(path=Path('/state/deployment.lock')))
        backend = self.rows[1]
        backend['Config']['Cmd'] = fence.legacy.NATIVE_COMMAND
        container = dict(kind='NATIVE_WRAPPER_NOT_REQUIRED', containerId=backend['Id'],
                         image=backend['Image'], startedAt='start')
        identity = dict(format=fence.legacy.FORMAT, deploymentId='deploy-test', releaseId='candidate')
        plan = dict(identity, snapshot=dict(container=container))
        result = dict(identity, planSha256='a'*64, passResult=True, action='NOT_REQUIRED', interrupted=False,
                      signalDelivered=False, dockerContAttempted=False)
        def read(path, mode):
            return (result, 'result') if path.name.endswith('.signal-result.json') else (plan, 'a'*64)
        with patch.object(fence.legacy, 'private', side_effect=read), \
                patch.object(fence.os.path, 'lexists', side_effect=lambda p: p.name.endswith('.signal-result.json')):
            fence._native_plan(source, backend)
            result.pop('planSha256')
            with self.assertRaises(RuntimeError):
                fence._native_plan(source, backend)
            result['planSha256'] = 'b'*64
            with self.assertRaises(RuntimeError):
                fence._native_plan(source, backend)
            result.update(planSha256='a'*64, interrupted=True)
            with self.assertRaises(RuntimeError):
                fence._native_plan(source, backend)

    def isolated_callbacks(self):
        import json
        import threading
        from pathlib import Path
        from unittest.mock import Mock, patch
        from native_advisory import NativeAdvisory
        from native_lease import NativeLease
        from native_source_fence import SourceFence, isolate_database
        from test_native_source import SourceTest

        fixture = SourceTest()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        source = fixture.source
        self.pins.update(fixture.containers)
        original = Mock(renew=source, owner=source._owner)
        fence = SourceFence(original, self.pins)
        fence.active, fence.lock = True, 10
        advisory = Mock(spec=NativeAdvisory, _host=source._host)
        lease = NativeLease(advisory, 'deploy-test', 'd'*64, 'candidate', 'e'*40)
        target = Mock(lock=threading.RLock(), owner=((1, 2), advisory.check(), 'deploy-test'))
        closure = Mock(_receipts=('a'*64, 'b'*64))
        closure._journal.operation = 'deploy-test'

        db = self.rows[0]
        db['Id'], db['Image'] = self.pins['postgres']
        db['Config']['StopSignal'] = 'SIGINT'
        db['Mounts'] = [dict(Type='volume', Name='sabalanerp_postgres_data',
                             Source='/var/lib/docker/volumes/sabalanerp_postgres_data/_data',
                             Destination='/var/lib/postgresql/data')]
        links = {'sabalanerp_app_network': dict(NetworkID='a'*64, IPAMConfig=None,
                 DriverOpts=None, Aliases=['sabalanerp-postgres-1', 'postgres'])}
        db['NetworkSettings'] = dict(Networks=links)
        db['HostConfig']['PortBindings'] = {}

        def docker(command, *args):
            if command == 'network':
                links.clear()
            else:
                return json.dumps([db]).encode()

        self.enterContext(patch('native_source_fence._docker', side_effect=docker))
        self.enterContext(patch.object(Path, 'resolve', lambda path, **kwargs: path))
        for name in ('manual_stop', 'receipts', '_control', 'live_ingress'):
            self.enterContext(patch('native_source_fence.' + name))
        before_apps, isolated, *_ = isolate_database(fence, target, lease, Mock(), closure)
        return fixture, target, before_apps, isolated

    def test_ingress_and_application_checks_wait_for_supervisor_source_probe(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Event

        fixture, target, before_apps, isolated = self.isolated_callbacks()
        with ThreadPoolExecutor(max_workers=1) as pool:
            for observe in (before_apps, isolated):
                started, queried = Event(), Event()

                def docker(command, **options):
                    queried.set()
                    return fixture.docker(command, **options)

                def transfer():
                    started.set()
                    return observe()

                fixture.run.side_effect = docker
                with target.lock:
                    expected = before_apps()
                    queried.clear()
                    result = pool.submit(transfer)
                    self.assertTrue(started.wait(2))
                    self.assertFalse(queried.wait(.2))
                self.assertEqual(result.result(timeout=2), expected)

    def test_isolated_source_checks_newborn_client_once_without_old_app(self):
        import subprocess
        fixture, _, _, isolated = self.isolated_callbacks()
        fixture.rows.pop()  # the previous backend has already been replaced
        probes = []

        def docker(command, **options):
            sql = options['input']
            if b'pg_prepared_xacts' in sql:
                probes.append(sql)
                return subprocess.CompletedProcess(command, 0, next(results))
            return fixture.docker(command, **options)

        fixture.run.side_effect = docker
        for final in (b't\n', b'f\n'):
            results = iter([b'starting\n', final])
            probes.clear()
            if final == b't\n':
                isolated()
            else:
                with self.assertRaises(RuntimeError):
                    isolated()
            self.assertEqual(len(probes), 2)
            self.assertIn(b'query_start IS NULL', probes[0])
            self.assertIn(b'NOT EXISTS (SELECT * FROM pg_stat_activity', probes[1])
            for sql in probes:
                self.assertIn(b'REMOTE_CHECKPOINT_VERIFIED', sql)
                self.assertIn(b'default_transaction_read_only=on', sql)

    def test_isolated_source_rejects_an_additional_peer_without_retry(self):
        import subprocess
        fixture, _, before_apps, isolated = self.isolated_callbacks()
        probes = []

        def docker(command, **options):
            sql = options['input']
            if b'pg_stat_activity' in sql and b'pg_prepared_xacts' in sql:
                self.assertIn(b'NOT EXISTS (SELECT FROM peers)', sql)
                self.assertIn(b'pid NOT IN (pg_backend_pid(), 125)', sql)
                probes.append(sql)
                return subprocess.CompletedProcess(command, 0, b'f\n')
            return fixture.docker(command, **options)

        fixture.run.side_effect = docker
        for observe in (before_apps, isolated):
            probes.clear()
            with self.assertRaises(RuntimeError):
                observe()
            self.assertEqual(len(probes), 1)
