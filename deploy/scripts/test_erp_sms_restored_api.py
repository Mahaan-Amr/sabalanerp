"""Rollback evidence across the historical and restored database identities."""

import hashlib
import json
import unittest
import time
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import Mock, patch

import erp_sms_restored_api as restored

from erp_native_release import observer
from erp_sms_restored_api import _restored_binding


class RestoredApi(unittest.TestCase):
    def setUp(self):
        self.host = observer()
        self.encode = self.host.owner.encode
        self.slot = hashlib.sha256(b'api-build').hexdigest()
        self.service = 'backend-api-' + self.slot[:48]
        self.api = dict(container='c'*64, image='sha256:' + 'd'*64, slot=self.slot)
        self.pin = dict(release=dict(oid='123', system='987'), activeSha256='a'*64,
                        fleet={self.service: self.api})
        self.database = dict(database='sabalanerp', databaseOid='456', systemIdentifier='987')
        self.original = dict(format='sabalan-runtime-native/v1', phase='ACTIVE', role='erp-api',
            instanceId='a'*48, namespace='sabalan-rt-' + 'a'*48, workerSha256='a'*64,
            buildId='api-build', commit='c'*40, edgeAddress='172.31.0.2', previousSha256=None,
            clusterIdentifier='987', initialDatabase=dict(name='sabalanerp', oid='123'),
            connection=dict(host=self.host.PG_SOCKET, port=5432, user='sabalan_application_runtime'),
            commandSha256=self.digest(['sh', 'scripts/start-backend.sh']), lock=dict(device='1', inode='2'),
            guardian=dict(pid=1, bootId='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', pidNamespace='pid:[2]', startTicks='23'))
        self.worker = dict(self.original, role='standalone', instanceId='b'*48, namespace='sabalan-rt-' + 'b'*48,
                           initialDatabase=dict(name='sabalanerp', oid='456'),
                           guardian=dict(self.original['guardian'], pidNamespace='pid:[3]'))
        for key in ('workerSha256', 'buildId', 'commit', 'edgeAddress'):
            del self.worker[key]
        self.active = self.digest(self.worker)

    def digest(self, claim):
        return hashlib.sha256(self.encode(claim)).hexdigest()

    def bind(self):
        prior = self.digest(self.original)
        self.closed = dict(self.original, phase='QUIESCENT', activeClaimSha256=prior,
                           nativeReaped=True, databaseQuiet=True, nativeStatus=0, stoppedBySignal=True)
        return _restored_binding(self.host, self.pin, self.database, self.service, prior,
                                 self.closed, self.worker, self.active)

    def test_grant_names_original_container_and_new_worker(self):
        file, grant, _ = self.bind()
        self.assertEqual(file.name, self.active + '.json')
        self.assertEqual(grant, dict(format='sabalan-api-rebind/v1', service=self.service,
            image=self.api['image'], container='c'*64, workerSha256=self.active))

    def test_terminal_must_still_name_the_pre_restore_oid(self):
        self.original['initialDatabase']['oid'] = '456'
        with self.assertRaises(ValueError):
            self.bind()

    def test_only_a_fresh_api_on_the_restored_database_can_join_the_worker(self):
        _, _, check = self.bind()
        current = dict(self.original, initialDatabase=self.worker['initialDatabase'],
                       workerSha256=self.active, previousSha256=self.digest(self.closed),
                       instanceId='f'*48, namespace='sabalan-rt-' + 'f'*48,
                       guardian=dict(self.original['guardian'], pidNamespace='pid:[4]', startTicks='101'))
        self.assertEqual(check(current), (current['namespace'], self.digest(current)))
        for key in ('previousSha256', 'workerSha256', 'initialDatabase', 'guardian', 'namespace'):
            with self.subTest(key=key), self.assertRaises(ValueError):
                check(dict(current, **{key: self.original[key]}))

    def test_recycled_pid_namespace_requires_a_later_birth_on_the_same_boot(self):
        _, _, check = self.bind()
        def claim(**guardian):
            return dict(self.original, initialDatabase=self.worker['initialDatabase'],
                        workerSha256=self.active, previousSha256=self.digest(self.closed),
                        instanceId='f'*48, namespace='sabalan-rt-' + 'f'*48,
                        guardian=dict(self.original['guardian'], **guardian))
        fresh = claim(startTicks='101')
        self.assertEqual(check(fresh), (fresh['namespace'], self.digest(fresh)))
        for changes in (dict(startTicks='23'), dict(startTicks='9'), dict(startTicks='024'),
                        dict(startTicks='101', pidNamespace='pid:[3]'),
                        dict(startTicks='101', bootId='bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee')):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                check(claim(**changes))

    def test_owner_publishes_once_and_holds_on_changed_api_lifetime(self):
        self.check_launch()

    def test_manual_restart_before_first_claim_holds_even_with_zero_restarts(self):
        self.check_launch(restarted=True)

    def test_returned_api_gets_a_fresh_grant_after_the_original_claim_closes(self):
        self.check_launch(returned=True)

    def test_original_rebound_api_keeps_its_immutable_environment_on_rollback(self):
        import erp_reader_census_source as census
        original = '57b9b17193fc38626e1cb9e892663189b6f11e5f9394ff127b225c438a405e7e'
        with patch.object(census, '_RECOVERED_API', (self.api['container'], self.digest(self.original))), \
                patch.dict(census._RETAINED_PAIRS, {self.digest(self.original): self.pin['activeSha256']}):
            self.check_launch(configured=original)

    def test_second_signed_rebind_is_not_interchangeable_with_first(self):
        import erp_reader_census_source as census
        cid = '54af2b78e0ab4edb2b6c35d831ea25127316a88b17818d10bbb383b4f2361f8c'
        api = 'ca4a61d898ccb0d6beb0c25ff47aa70b73b08bcf9d753cfe47559d037b2181b4'
        worker = '8c2ae1d3e8f7a53eb31844ac4e911b9e42e63837d49c1fb6b46c4d63f2b53171'
        self.assertEqual(census.configured_retained_worker(cid, api, worker), '57b9b17193fc38626e1cb9e892663189b6f11e5f9394ff127b225c438a405e7e')
        self.assertEqual(census.configured_retained_worker('f'*64, api, worker), worker)
        latest = 'c46f31403f9f797c143005143faf5b06206260a3dd177d8bf60923fdfeff2983'
        active = '25aedd46e6bb51936760664321daeb76b1a3c6fb62208dbd054f89c85e16693e'
        self.assertEqual(census.configured_retained_worker(cid, latest, active),
                         census.configured_retained_worker(cid, api, worker))
        returned = '7ddc214657a87af628d34f5463fe57479ce5bdf88d883eb2158fda0733b50285'
        live = '5b32c65b718c162f4e038db64dcb80917aa6642ff6fbfa860c0e5087f1fc25db'
        self.assertEqual(census.configured_retained_worker(cid, returned, live),
                         census.configured_retained_worker(cid, api, worker))
        recovered = '1269c6d9f8874926c7d9df0cc5b6c56ecc12aed96cff7b7e708accdb26504f80'
        current = 'c080603c891e6ca2b7e139b3e0bc2202722ccb52ccc791cc653d8b05c4cc6a3b'
        self.assertEqual(census.configured_retained_worker(cid, recovered, current),
                         census.configured_retained_worker(cid, api, worker))
        resumed = '3a007442a427b9d8f3b0301cc08fbe070140138165ab2f6970c7f16a9e75c8eb'
        rebound = '65113a49ab0681d2437ab0b2f7f8dd2978608c3a780f7d585ed39616b93bb042'
        self.assertEqual(census.configured_retained_worker(cid, resumed, rebound),
                         census.configured_retained_worker(cid, api, worker))
        restored = '2cd7e56069b74bd163061454922b87aa036ecbfe7e85f9b23633da5ace6f74fa'
        restored_worker = 'd9fc2f7cb1ba5adfb0cb63703e6c9bd27725deef7b7807af164fa2d63026db4a'
        self.assertEqual(census.configured_retained_worker(cid, restored, restored_worker),
                         census.configured_retained_worker(cid, api, worker))
        for claim, mismatched in [(restored, rebound), (resumed, restored_worker), (resumed, current), (recovered, rebound), (recovered, live), (returned, current), (returned, active), (latest, live), (api, active),
                                  (latest, worker), (latest, census._RECOVERED_WORKER)]:
            with self.assertRaises((ValueError, RuntimeError)):
                census.configured_retained_worker(cid, claim, mismatched)
        with self.assertRaises((ValueError, RuntimeError)):
            census.configured_retained_worker(cid, api, census._RECOVERED_WORKER)
        with self.assertRaises((ValueError, RuntimeError)):
            census.configured_retained_worker(cid, census._RECOVERED_API[1], worker)

    def test_replacement_rejects_original_immutable_environment(self):
        original = '57b9b17193fc38626e1cb9e892663189b6f11e5f9394ff127b225c438a405e7e'
        self.check_launch(returned=True, configured=original, rejected=True)

    def test_unrelated_original_rejects_unbound_worker(self):
        self.check_launch(configured='b'*64, rejected=True)

    def check_launch(self, restarted=False, returned=False, rejected=False, configured='a'*64):
        self.bind()
        start = '2025-01-01T00:00:00.000000000Z'
        stop = '2025-01-01T00:01:00.000000000Z'
        api = self.api['container']
        image = self.api['image']
        host = self.host
        worker = Mock(return_value=(self.worker['namespace'], self.active))
        worker.observe_pair.return_value = worker.return_value
        self.pin['fleet'].update({role: dict(container=str(i)*64, image=image)
            for i, role in enumerate(('backend', 'frontend', 'frontend-green', 'nginx', 'erp-release-edge'))})
        session = dict(phase='ROLLBACK_STARTED', bootstrap=False, releaseId='20250101T000000Z-aaaaaaaaaaaaaaaa-release',
            leaseToken='e'*64, previousApplicationTopology='erp-only', targetApplicationTopology='erp-only',
            rollbackReleaseSet=dict(backend=image))
        session['deploymentId'] = 'deploy-' + session['releaseId']
        file, _ = host.api_grants(dict(activeSha256=self.active, fleet=self.pin['fleet']))[0]
        directory = restored._DIRECTORY / 'erp-api' / self.slot
        row = [api, image, '/sabalanerp-' + self.service + '-1', 'sabalanerp', self.service, 'False',
               'exited', 0, 0, False, False, False, False, False, '', start, stop, 0, 'unhealthy',
               image, api[:12], ['sh', 'scripts/with-backend-control-ownership.sh', 'sh', 'scripts/start-backend.sh'],
               self.original['commit'], 'api-build', 'unless-stopped', 0, False, '', False, False, False, {}, {}, {},
               [dict(Destination=target, Source=source, Type=kind, RW=rw, Name=restored._VOLUME)
                for target, source, kind, rw in (
                    (restored._TARGET, str(restored._DIRECTORY), 'volume', False),
                    (restored._TARGET + '/erp-api/' + self.slot, str(directory), 'bind', True),
                    ('/run/sabalan-api-grants', str(file.parent), 'bind', False),
                    (host.PG_SOCKET, host.PG_SOCKET, 'bind', False))],
               'APP_COMMIT=' + self.original['commit'], 'BACKEND_RUNTIME_ROLE=erp-api', 'ERP_API_IMAGE=' + image,
               'ERP_API_BUILD_ID=api-build', 'ERP_API_WORKER_SHA256=' + configured, 'ERP_API_EDGE_IPV4=172.31.0.2',
               'SABALAN_DATABASE_TRANSPORT=native-postgres-v1']
        baseline = ({self.service: row[:18]}, {}, ('a'*64, self.digest(self.original)))
        if returned:
            baseline[0][self.service][0] = '9'*64
            row[6] = 'created'
            row[24] = 'no'
            row[15] = row[16] = '0001-01-01T00:00:00Z'
            self.api.update(originalId='9'*64, returnedRow=row[:18])
        lock = object.__new__(restored.InheritedHost)
        lock.check = lambda: 10
        host.trusted = host.verify_old_namespace = host.verify_fd9 = Mock()
        host.verify_guardian = Mock()
        host.owner.assert_closed = Mock(return_value=(self.closed, self.encode(self.closed)))
        host.owner.assert_api_fleet_closed = Mock()
        current = dict(self.original, initialDatabase=self.worker['initialDatabase'],
                       workerSha256=self.active, previousSha256=self.digest(self.closed),
                       instanceId='f'*48, namespace='sabalan-rt-' + 'f'*48,
                       guardian=dict(self.original['guardian'], pidNamespace='pid:[4]', startTicks='101'))
        def read(path):
            claim = self.worker if path.parent == restored._DIRECTORY else current
            return claim, self.encode(claim)
        host.owner.read_state = read
        host.publish = Mock()
        def private(host, path, mode, limit):
            grant = host.publish.call_args.args[1]
            return grant, (1, hashlib.sha256(self.encode(grant)).digest())
        def verify(claims):
            self.assertEqual(claims(), claims())
        with (patch.object(restored, 'observer', return_value=host),
              patch.object(restored, 'ROOT', Path.cwd()),
              patch.object(restored.os, 'geteuid', return_value=0, create=True),
              patch.object(restored.os, 'getegid', return_value=0, create=True),
              patch.object(restored, '_private', side_effect=private),
              patch.object(restored, '_docker', side_effect=lambda *args: json.dumps(row).encode()),
              patch.object(restored.os.path, 'lexists', return_value=False),
              patch.object(Path, 'read_text', return_value=api),
              patch.object(Path, 'lstat', return_value=Mock(st_mode=0o40700))):
            kwargs = dict(lock=lock, session=session, pin=self.pin, observed=self.database, baseline=baseline,
                          worker=worker, guard=lambda: None, deadline=time.monotonic() + 60., verify_runtime=verify)
            with patch.object(restored.os.path, 'lexists', return_value=True):
                with self.assertRaises(RuntimeError):
                    restored._restored_api(**kwargs)
                host.publish.assert_not_called()
            if rejected:
                with self.assertRaisesRegex(RuntimeError, 'ERP_SMS_RESTORED_API_HOLD'):
                    restored._restored_api(**kwargs)
                host.publish.assert_not_called()
                return
            container, pair = restored._restored_api(**kwargs)
            self.assertEqual(container, api)
            host.publish.assert_called_once()
            self.assertEqual(host.publish.call_args.args[0], file)
            row[6:8] = ['running', 77]
            row[10] = True
            time.sleep(0.002)
            row[15] = datetime.now(timezone.utc).isoformat(timespec='microseconds').replace('+00:00', 'Z')
            row[18] = 'healthy'
            row[33] = {'sabalanerp_app_network': dict(Aliases=[self.service])}
            pair.accept_start(row[:18])
            if restarted:
                # A manual start can reuse the PID and leave RestartCount zero.
                time.sleep(0.002)
                row[15] = datetime.now(timezone.utc).isoformat(timespec='microseconds').replace('+00:00', 'Z')
                with self.assertRaises(RuntimeError):
                    pair()
                host.verify_guardian.assert_not_called()
                return
            self.assertEqual(pair(), (worker.return_value, (current['namespace'], self.digest(current))))
            row[7] = 78
            with self.assertRaises(RuntimeError):
                pair()
            row[7] = 77
            with self.assertRaises(RuntimeError):
                pair()


if __name__ == '__main__':
    unittest.main()
