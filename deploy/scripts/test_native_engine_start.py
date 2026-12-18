import json
from types import SimpleNamespace as Record
import unittest
from unittest.mock import Mock, patch

from docker_engine_controller import Blocked
from native_engine_packages import OLD, NEW
import native_engine_start as start


class ProtectedStartTest(unittest.TestCase):
    def setUp(self):
        names = ('backend', 'frontend', 'nginx', 'postgres', 'clamav', 'inquiry')
        pins = {name: (str(i)*64, 'sha256:' + str(i)*64) for i, name in enumerate(names)}
        release = dict(commit='c'*40, operation='serving', release='build')
        self.rows = [dict(Id=cid, Image=image, Config=dict(Labels={
            'com.docker.compose.service': name, 'com.docker.compose.project': 'sabalanerp'}),
            Mounts=[name], HostConfig=dict(GroupAdd=['42'])) for name, (cid, image) in pins.items()]
        self.rows[0]['Config']['Env'] = ['APP_COMMIT=' + release['commit'], 'DEPLOYMENT_RELEASE_ID=build']
        original = Record(containers=pins, engine_id='daemon', operation='upgrade', pin=dict(release=release),
                          commit=release['commit'], release='target', report='pinned', binding=(),
                          postgres=dict(socketGid=42), snapshot=({n: [0, '', '', 0, [n]] for n in names}, {}))
        self.masks = Record(version=OLD, created={}, _start_fd=None, prefix=[dict(phase='PACKAGES_FORWARD_VERIFIED')],
                            journal=Record(operation='upgrade'))
        self.masks._guard = lambda: self.masks.prefix
        stopped = {name: (pin, 0, '', '', 'hash') for name, pin in pins.items()}
        service = Record(original=stopped, containers=pins.copy(), ids=sorted(p[0] for p in pins.values()),
                         engine_id='daemon', stopped=None, _fleet=lambda version: stopped)
        drain = Record(original=original, masks=self.masks, service=service, step=3, stopped=stopped)
        self.site = Record(original=original, drain=drain, _guard=Mock())
        self.enterContext(patch('native_source._docker', side_effect=lambda *args: json.dumps(self.rows)))
        self.enterContext(patch('native_postgres_transport.render_graph', return_value={}))
        self.roles = self.enterContext(patch('native_postgres_transport.verify_original_roles', return_value=b'role'))
        self.install_database()

    def test_both_versions_require_serving_roles_and_remain_closed(self):
        for version in (NEW, OLD):
            if version == OLD:
                self.masks.version = None
                self.site.drain.step = 5
                self.masks.prefix = [dict(phase='restore-compatible-cold-state-and-configuration')]
            with self.assertRaisesRegex(Blocked, 'worker'):
                start.unchanged_release(self.site, version)
            self.assertEqual(self.roles.call_args.args[2], 'serving')
            self.assertEqual(self.roles.call_args.kwargs['running'], self.rows[0])
            self.roles.reset_mock()

    def test_substitutions_between_inventory_and_role_probe_are_rejected(self):
        for row in self.rows:
            for field, replacement in [('Id', 'f'*64), ('Image', 'sha256:' + 'f'*64), ('Mounts', [])]:
                with self.subTest(field=field, role=row['Mounts']), patch.dict(row, {field: replacement}):
                    with self.assertRaisesRegex(Blocked, 'Stopped release'):
                        start.unchanged_release(self.site, NEW)
        with patch.dict(self.rows[0]['Config'], Env=['APP_COMMIT=' + 'd'*40]):
            with self.assertRaisesRegex(Blocked, 'Stopped release'):
                start.unchanged_release(self.site, NEW)

    def install_database(self):
        import hashlib
        import native_postgres as pg
        from native_source_fence import recovery, owner

        original = self.site.original
        pin = dict(database='sabalanerp', operator='operator', auth='scram', systemIdentifier='321',
                   databaseOid='42', imageSha256=pg.IMAGE_SHA)
        original.binding = (None, (123, '123.456789', 'postgres', '321'), pin)
        observed = dict(original.pin['release'], report=dict(
            format='sabalan-deployment-report', version=2, mode='RELEASE', applicationTopology='erp-only',
            gates=[dict(name=name, passed=True) for name in sorted(recovery.REQUIRED_GATES)]))
        observed['migrationLedger'] = 'a'*64
        self.observed = observed
        original.report = hashlib.sha256(owner.encode(observed)).hexdigest()
        self.enterContext(patch('native_postgres.bounded_query', return_value=observed))

    def test_completed_release_report_cannot_replace_the_migration_ledger(self):
        for ledger in (None, '', 'b'*64):
            self.observed['migrationLedger'] = ledger
            with self.assertRaisesRegex(Blocked, 'Stopped release'):
                start.unchanged_release(self.site, NEW)
