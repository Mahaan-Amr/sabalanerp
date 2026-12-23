import ast
import hashlib
import importlib.util
from pathlib import Path
import unittest

root = Path(__file__).resolve().parents[2] / 'deploy/scripts'
spec = importlib.util.spec_from_file_location('owner', root / 'backend-runtime-owner.py')
owner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(owner)


spec = importlib.util.spec_from_file_location('host', root / 'same-release-host.py')
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)


class ProductionRecovery(unittest.TestCase):
    def test_native_observer_pins_the_exact_recovery_query(self):
        pin = hashlib.sha256(host.SQL.encode()).hexdigest()
        self.assertIn('"' + pin + '"', (root / 'native_postgres.py').read_text())
        self.assertEqual(host.NATIVE_OBSERVER, root / 'native_postgres.py')

    def setUp(self):
        self.active = dict(format='sabalan-runtime-native/v1', phase='ACTIVE', role='standalone',
                           instanceId='a'*48, namespace='sabalan-rt-'+'a'*48,
                           guardian=dict(pid=1, bootId='12345678-aaaa-4444-aaaa-123456789abc',
                                         pidNamespace='pid:[4567]', startTicks='123'),
                           commandSha256=hashlib.sha256(owner.encode(['sh', 'scripts/start-backend.sh'])).hexdigest(),
                           connection=dict(host='postgres', port=5432, user='sabalan_application_runtime'),
                           clusterIdentifier='123', initialDatabase=dict(name='sabalanerp', oid='77'),
                           lock=dict(device='12', inode='345'), previousSha256=None)
        self.next = dict(self.active, instanceId='b'*48, namespace='sabalan-rt-'+'b'*48,
                         guardian=dict(self.active['guardian'], pidNamespace='pid:[8900]', startTicks='456'),
                         previousSha256=hashlib.sha256(owner.encode(self.active)).hexdigest())
        self.observed = dict(system='123', sourceOid='77', allTagged=0, sessions=0, prepared=0, visible=True)

    def test_interruption_never_certifies_completion(self):
        for boot, reason in [(self.active['guardian']['bootId'], 'CONTAINER_RESTART'),
                             ('99999999-aaaa-4444-aaaa-123456789abc', 'HOST_REBOOT')]:
            successor = dict(self.next, guardian=dict(self.next['guardian'], bootId=boot))
            result = owner.production_interruption(owner.encode(self.active), successor, self.observed)
            self.assertEqual(result['cause'], reason)
            self.assertFalse(result['nativeReaped'])
            self.assertFalse(result['externalEffectsCompleted'])
            self.assertEqual(result['activeSha256'], self.next['previousSha256'])


    def test_refuse_mismatched_or_busy_replacement(self):
        for change in (dict(guardian=self.active['guardian']), dict(initialDatabase=dict(name='x', oid='77')),
                       dict(clusterIdentifier='456'), dict(role='control'), dict(onlineScope={}),
                       dict(commandSha256='0'*64), dict(lock=dict(device='12', inode='999')),
                       dict(previousSha256='1'*64), dict(instanceId='a'*48)):
            with self.subTest(change=change), self.assertRaises(RuntimeError):
                owner.production_interruption(owner.encode(self.active), dict(self.next, **change), self.observed)
        for key, value in dict(system='999', sourceOid='1', visible=False, sessions=1, allTagged=1, prepared=1).items():
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                owner.production_interruption(owner.encode(self.active), self.next, dict(self.observed, **{key: value}))


    def test_require_exact_armed_release_and_no_uncertain_work(self):
        release = dict(commit='1'*40, release='build1', system='123', oid='77', operation='op')
        source = (root.parents[1] / 'backend/src/services/deploymentGates.ts').read_text()
        names = source.split('mandatoryReleaseDeploymentGateNames = [')[1].split(']')[0]
        gates = [dict(name=name, passed=True) for name in ast.literal_eval('[' + names + ']')]
        retired = {'inquiry-sqlite-integrity': 'retired-inquiry-archive', 'inquiry-health': 'retired-inquiry-ingress'}
        for gate in gates:
            gate['name'] = retired.get(gate['name'], gate['name'])
        report = dict(format='sabalan-deployment-report', version=2, mode='RELEASE',
                      applicationTopology='erp-only', gates=gates)
        observed = dict(release, idle=True, quiet=True, deliveriesClear=True, heldBuyerSms=None, report=report)
        for override in (dict(version='2'), dict(version=1), dict(version=None), dict(format='invalid'),
                         dict(gates=gates[:-1]), dict(gates=gates[:-1]+[gates[0]]),
                         dict(gates=gates[:-1]+[dict(gates[-1], passed=1)])):
            with self.subTest(override=override), self.assertRaises(RuntimeError):
                host.verify_database(release, dict(observed, report=dict(report, **override)), interrupted=True)
        host.verify_database(release, observed, interrupted=True)
        for invalid in (False, {}, dict(count=True, sha256='d'*64), dict(count=1, sha256='bad')):
            with self.subTest(invalid=invalid), self.assertRaises(RuntimeError):
                host.verify_database(release, dict(observed, heldBuyerSms=invalid), interrupted=True)
        for key in observed:
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                host.verify_database(release, dict(observed, **{key: False}), interrupted=True)


    def test_review_holds_never_grants_recovery(self):
        release = dict(commit='1'*40, release='build1', system='123', oid='77', operation='deploy-test')
        image = 'sha256:' + 'b'*64
        held = dict(count=3, sha256='c'*64)
        review = host.buyer_sms_review(release, image, held)
        self.assertEqual(review, dict(release, backendImage=image, heldBuyerSms=held))
        with self.assertRaises(RuntimeError):
            host.verify_buyer_sms_review(review, owner.encode(review))
        approved = dict(review, format='sabalan-buyer-sms-hold/v1',
                        unknownExcludedFromWorkerAndDirectSend=True, preserveForReconciliation=True)
        raw = owner.encode(approved)
        self.assertEqual(host.verify_buyer_sms_review(review, raw), hashlib.sha256(raw).hexdigest())
        for key in approved:
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                host.verify_buyer_sms_review(review, owner.encode(dict(approved, **{key: False})))
        for change in (None, raw+b' ', owner.encode(dict(approved, heldBuyerSms=dict(held, count=2))),
                       owner.encode(dict(approved, heldBuyerSms=dict(held, sha256='e'*64)))):
            with self.assertRaises(RuntimeError):
                host.verify_buyer_sms_review(review, change)

    def test_empty_hold_set_must_not_consume_a_stale_receipt(self):
        self.assertIsNone(host.verify_buyer_sms_review(None, None))
        with self.assertRaises(RuntimeError):
            host.verify_buyer_sms_review(None, b'{}')

    def test_review_holds_cli_requires_matching_nonempty_observations(self):
        import contextlib
        import io
        import json
        review = dict(operation='deploy-test', heldBuyerSms=dict(count=1, sha256='d'*64))
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            host.report_holds(review, review)
        self.assertEqual(json.loads(output.getvalue()), review)
        for changed in (None, dict(review, operation='deploy-other')):
            with self.assertRaises(RuntimeError):
                host.report_holds(review, changed)
        with self.assertRaises(RuntimeError):
            host.report_holds(None, None)

    def test_hold_predicate_rejects_one_invalid_intent_among_valid_ones(self):
        # Exercise the actual eligibility predicate against private rows. SQLite
        # MIN over IS TRUE bits implements PostgreSQL bool_and for a nonempty set.
        import sqlite3
        from contextlib import closing
        predicate = host.SQL.split('WHEN bool_and(', 1)[1].split(')\n     THEN jsonb_build_object', 1)[0]
        joins = host.SQL.split('FROM public.dispatch_buyer_sms_intents i', 1)[1].split(
            "WHERE i.status='UNKNOWN'", 1)[0]
        query = f"""SELECT min({predicate}) FROM (SELECT 10 AS "startedAt") current_deployment
                    CROSS JOIN public.dispatch_buyer_sms_intents i {joins} WHERE i.status='UNKNOWN'"""
        query = query.replace('SELECT FROM', 'SELECT 1 FROM')
        with closing(sqlite3.connect(':memory:')) as db:
            db.executescript("""
                ATTACH ':memory:' AS public;
                CREATE TABLE public.dispatch_buyer_sms_intents
                  (id, status, physicalExitId, manualOutageExitId, sessionId, attemptCount,
                   sentAt, providerMessageId, unknownAt);
                INSERT INTO public.dispatch_buyer_sms_intents VALUES
                  ('a','UNKNOWN','p',NULL,'s',1,NULL,NULL,2), ('b','UNKNOWN','q',NULL,'t',2,NULL,NULL,3);
                CREATE TABLE public.dispatch_confirmation_alerts (id, sessionId, alertType, payload, createdAt);
                INSERT INTO public.dispatch_confirmation_alerts VALUES
                  (1,'s','BUYER_EXIT_SMS_UNKNOWN','{"smsIntentId":"a"}',4),
                  (2,'t','BUYER_EXIT_SMS_UNKNOWN','{"smsIntentId":"b"}',5);
                CREATE TABLE public.sales_invoice_buyer_confirmations (initialSmsIntentId);
            """)
            self.assertEqual(db.execute(query).fetchone(), (1,))
            changes = [f"UPDATE public.dispatch_buyer_sms_intents SET {value} WHERE id='b'" for value in (
                "physicalExitId=NULL", "manualOutageExitId='x'", "sessionId=NULL", "attemptCount=0",
                "sentAt=8", "providerMessageId='x'", "unknownAt=NULL", "unknownAt=10")]
            changes += [f"UPDATE public.dispatch_confirmation_alerts SET {value} WHERE id=2" for value in (
                "sessionId='s'", "alertType='wrong'", "payload='{}'", "createdAt=10")]
            changes.append("INSERT INTO public.sales_invoice_buyer_confirmations VALUES ('b')")
            for change in changes:
                with self.subTest(change=change):
                    db.execute(change)
                    self.assertEqual(db.execute(query).fetchone(), (0,))
                    db.rollback()

    def test_rotation_keeps_old_arm_after_observer_upgrade(self):
        pin = dict(release=dict(erpEdge=dict(head='1'*64)), fleet={'frontend': {}}, activeSha256='2'*64)
        legacy = host.authority_file(root, pin)
        pin['release']['erpEdge']['policySha256'] = '3'*64
        self.assertNotEqual(host.authority_file(root, pin), legacy)

    def test_api_grant(self):
        digest = hashlib.sha256(b'erp_build_1').hexdigest()
        service = 'backend-api-'+digest[:48]
        row = dict(image='sha256:'+'1'*64,container='2'*64,slot=digest)
        pin = dict(fleet={service:row,'backend':{}}, activeSha256='3'*64)
        grants = host.api_grants(pin)
        self.assertEqual(grants,[(Path('/var/lib/sabalan-blue-green/api-grants') / digest / ('3'*64+'.json'),
            dict(format='sabalan-api-rebind/v1',service=service,container='2'*64,
                 image='sha256:'+'1'*64,workerSha256='3'*64))])
        row['slot'] = 'a'*64
        with self.assertRaises(RuntimeError):
            host.api_grants(pin)

    def test_rotating_fleet(self):
        edge = dict(operations='a'*40, format='sabalan-erp-edge-recovery/v2')
        fleet = []
        for i, role in enumerate(['backend','nginx','erp-release-edge','frontend-green','frontend-staging','frontend'],1):
            networks = {'sabalanerp_app_network': {}}
            files = host.NATIVE_COMPOSE
            if role in ('nginx','erp-release-edge'):
                base = '/var/lib/sabalan-blue-green/' + edge['operations'] + '/deploy/'
                files += ',' + base + 'docker-compose.erp-blue-green-edge.yml,' + base + 'docker-compose.erp-native-edge.yml'
                networks['sabalanerp_erp_edge_ingress'] = {}
            labels = {'com.docker.compose.project': 'sabalanerp', 'com.docker.compose.service': role,
                      'com.docker.compose.project.config_files': files}
            if role.startswith('frontend'):
                labels['io.sabalan.erp-preview.owner'] = 'b'*64
                labels.pop('com.docker.compose.project.config_files')
            fleet.append(dict(Id=str(i)*64, Image='sha256:'+str(i)*64, Config=dict(Labels=labels), Mounts=[],
                HostConfig=dict(NetworkMode='sabalanerp_app_network', PortBindings={}, PublishAllPorts=False,
                    Privileged=False, ReadonlyRootfs=True, Memory=768*1024**2),
                NetworkSettings=dict(Ports={'80/tcp': None}, Networks=networks),
                State=dict(Status='running', Health=dict(Status='healthy'))))
        for size in (5,6):
            self.assertEqual(len(host.identities(fleet[:size],False,native=True,edge=edge)),size)
        fleet[-1]['HostConfig']['Privileged'] = True
        with self.assertRaises(RuntimeError):
            host.identities(fleet,False,native=True,edge=edge)

    def test_only_enrolled_private_fleet_can_arm_without_a_postgres_container(self):
        files = ('/opt/sabalanerp/docker-compose.prod.yml,'
                 '/etc/sabalan-runtime/docker-compose.native-postgres.yml,'
                 '/etc/sabalan-runtime/docker-compose.host-ingress.yml')
        fleet = [dict(Id=str(i)*64, Image='sha256:'+str(i)*64, Config=dict(Labels={
            'com.docker.compose.project': 'sabalanerp', 'com.docker.compose.service': service,
            'com.docker.compose.project.config_files': files}),
            HostConfig=dict(NetworkMode='sabalanerp_app_network', PortBindings={}, PublishAllPorts=False,
                            Privileged=False),
            NetworkSettings=dict(Ports={'80/tcp': None}, Networks={'sabalanerp_app_network': {}}),
            State=dict(Status='running', Health=dict(Status='healthy')))
            for i, service in enumerate(['backend', 'frontend', 'nginx'], 1)]
        with self.assertRaises(RuntimeError):
            host.identities(fleet, False)
        self.assertEqual(set(host.identities(fleet, False, native=True)), {'backend', 'frontend', 'nginx'})
        for section, key, change in (
                ('HostConfig', 'NetworkMode', 'host'), ('HostConfig', 'PublishAllPorts', True),
                ('HostConfig', 'PortBindings', {'80/tcp': [{}]}),
                ('NetworkSettings', 'Ports', {'443/tcp': [{}]}),
                ('NetworkSettings', 'Networks', {'other': {}}),
                ('Config', 'Labels', dict(fleet[2]['Config']['Labels'], **{
                    'com.docker.compose.project.config_files': files.split(',')[0]}))):
            changed = dict(fleet[2], **{section: dict(fleet[2][section], **{key: change})})
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                host.identities(fleet[:2] + [changed], True, native=True)

    def test_recovery_requires_same_enrolled_native_services_after_reboot(self):
        release = dict(system='123', oid='77')
        policy = dict(format='sabalan-native-recovery/v1', postgresPinSha256='a'*64,
                      nginxBinarySha256='b'*64, nginxUnitSha256='c'*64, nginxConfigSha256='d'*64,
                      policySha256='e'*64)
        pg = dict(database='sabalanerp', databaseOid='77', systemIdentifier='123', pid=71,
                  imageSha256='a'*64, unit='sabalan-postgres.service',
                  auth='scram', operator='postgres', peerRole='postgres')
        def observe(identity, live=policy):
            return host.native_pin(release, owner.encode(policy), live, identity)
        pin = dict(release=dict(release, native=observe(pg)), fleet={}, activeSha256='a'*64)
        reboot = dict(pin, release=dict(release, native=observe(dict(pg, pid=302))))
        host.verify_authority(reboot, pin, None, None)
        for key in policy:
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                observe(pg, dict(policy, **{key: 'f'*64}))
        for key in ('database', 'systemIdentifier', 'databaseOid', 'unit', 'auth', 'peerRole'):
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                observe(dict(pg, **{key: 'other'}))
        changed = observe(dict(pg, imageSha256='f'*64))
        for stale in (dict(release, native=changed), release):
            with self.assertRaises(RuntimeError):
                host.verify_authority(dict(pin, release=stale), pin, None, None)

    def test_native_state_never_falls_back_to_container_recovery(self):
        self.assertFalse(host.native_mode(None, False, False))
        self.assertTrue(host.native_mode(b'{}', True, True))
        for args in ((None, True, True), (b'{}', False, True), (None, False, True), (b'{}', True, False)):
            with self.subTest(args=args), self.assertRaises(RuntimeError):
                host.native_mode(*args)

    def test_native_containers_cannot_share_authority_or_mount_the_host_policy(self):
        mounts = {'backend': ['/run/sabalan-postgres'], 'frontend': [], 'nginx': ['/run/sabalan-ingress']}
        host.verify_private_sources(mounts)
        for source in ('/', '/etc', '/run', '/run/sabalan-postgres', '/run/sabalan-policy/admitted',
                       '/etc/sabalan-runtime', '/run/sabalan-ingress', '/var/run/docker.sock'):
            with self.subTest(source=source), self.assertRaises(RuntimeError):
                host.verify_private_sources(dict(mounts, frontend=[source]))

    def test_native_ingress_requires_exclusive_live_nginx_listeners(self):
        def listener(address, port, inode):
            return f'1: {address}:{port:04X} 0 0A 0 0 0 0 0 {inode}'
        ports = [listener('00000000', 80, 5), listener('00000000', 443, 7)]
        host.verify_listeners(ports, {'socket:[5]', 'socket:[7]'})
        for lines in (ports[:1], ports + [listener('0'*32, 443, 8)], ports + [ports[0]]):
            with self.assertRaises(RuntimeError):
                host.verify_listeners(lines, {'socket:[5]', 'socket:[7]'})
        with self.assertRaises(RuntimeError):
            host.verify_listeners(ports, {'socket:[5]'})

    def test_hold_needs_both_verified_tls_paths_and_retired_inquiry(self):
        from unittest.mock import patch
        def curl(args):
            url = args[-1]
            if url.endswith('/healthz'):
                return b'410' if 'inquiry.' in url else b'200'
            return b'503'
        with patch.object(host.subprocess, 'check_output', side_effect=curl) as calls:
            host.probe_ingress(True)
            for path in ('/', '/api/ready'):
                requests = [item.args[0] for item in calls.call_args_list
                            if item.args[0][-1] == 'https://sabalanerp.com' + path]
                self.assertEqual({'--unix-socket' in args for args in requests}, {True, False})
        for failure in (b'200', b'503'):
            with patch.object(host.subprocess, 'check_output', return_value=failure), self.assertRaises(RuntimeError):
                host.probe_ingress(True)

    def test_inventory_must_be_the_exact_healthy_erp_fleet(self):
        fleet = [dict(Id=str(i)*64, Image='sha256:'+str(i)*64, Config=dict(Labels={
            'com.docker.compose.project': 'sabalanerp', 'com.docker.compose.service': service}),
            State=dict(Status='running', Health=dict(Status='healthy')))
            for i, service in enumerate(['backend', 'frontend', 'nginx', 'postgres'], 1)]
        pin = host.identities(fleet, False)
        for malformed in (fleet[:-1], fleet + [fleet[0]]):
            with self.assertRaises(RuntimeError):
                host.identities(malformed, False)
        fleet[0]['State']['Health']['Status'] = 'starting'
        self.assertEqual(host.identities(fleet, True), pin)
        with self.assertRaises(RuntimeError):
            host.identities(fleet, False)
        fleet[1]['Id'] = 'f'*64
        self.assertNotEqual(host.identities(fleet, True), pin)


    def test_refuse_nonterminal_or_incomplete_deployment_evidence(self):
        for marker in ('deployment-maintenance.json', '.state-write.tmp', 'pending-restore.json',
                       'online', 'deployment-maintenance.json.tmp'):
            with self.subTest(marker=marker), self.assertRaises(RuntimeError):
                host.require_normal({'state.json', marker}, dict(mode='NORMAL', updatedAt='2026-01-01T00:00:00Z'))


    def test_exact_arm_or_durable_pending_successor_required_to_close_and_resume(self):
        pin = dict(release=dict(commit='1'*40), fleet=dict(backend='a'), activeSha256='a'*64)
        successor = dict(pin, activeSha256='b'*64)
        marker = dict(activeSha256='a'*64)
        intent = dict(predecessor=pin, successor=successor)
        host.verify_authority(pin, pin, None, None)
        host.verify_authority(pin, pin, marker, None)
        host.verify_authority(successor, None, marker, intent)
        host.verify_authority(successor, successor, marker, intent)
        for armed, hold, pending in [
                (None, None, None), (pin, None, None), (None, marker, None),
                (None, None, intent), (None, dict(activeSha256='c'*64), intent),
                (None, marker, dict(intent, predecessor=dict(pin, fleet={}))),
                (None, marker, dict(intent, successor=dict(successor, release={}))),
                (pin, marker, intent)]:
            with self.assertRaises(RuntimeError):
                host.verify_authority(successor, armed, hold, pending)

    def test_authorize_exact_publication_before_reply(self):
        request = owner.production_interruption(owner.encode(self.active), self.next, self.observed)
        pin = dict(release=dict(commit='1'*40), fleet={}, activeSha256=request['activeSha256'])
        hold = dict(activeSha256=pin['activeSha256'])
        reply, successor = host.propose(pin, hold, request, self.next)
        actual = dict(self.next, productionInterruptionSha256=hashlib.sha256(owner.encode(reply)).hexdigest())
        self.assertEqual(successor, dict(pin, activeSha256=hashlib.sha256(owner.encode(actual)).hexdigest()))
        for change in (dict(previousSha256='f'*64), dict(instanceId='c'*48)):
            with self.assertRaises(RuntimeError):
                host.propose(pin, hold, request, dict(self.next, **change))

    def test_disconnected_peer_does_not_start_or_strand_the_successor(self):
        import socket
        channel, peer = socket.socketpair()
        with channel:
            peer.close()
            self.assertFalse(owner.acknowledge_publication(channel))

    def test_arming_refuses_online_or_nonstandard_owner(self):
        owner.verify_standalone(self.active)
        for override in (dict(onlineScope={}), dict(commandSha256='f'*64),
                         dict(connection=dict(host='postgres', port=5432, user='privileged'))):
            with self.assertRaises(RuntimeError):
                owner.verify_standalone(dict(self.active, **override))

    def test_owner_refuses_unauthenticated_or_unmounted_supervisor(self):
        with self.assertRaises(RuntimeError):
            owner.production_guard(Path('/tmp'), self.active)


if __name__ == '__main__':
    unittest.main()
