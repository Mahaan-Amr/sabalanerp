import hashlib
import json
import time
import native_checkpoint as archive
from native_engine_checkpoint import NativeEngineCheckpoint, GATES
from types import SimpleNamespace as Record
import unittest
from unittest.mock import Mock, patch

from docker_engine_controller import Blocked
from native_engine_packages import OLD, NEW
from native_engine_site import NativeEngineSite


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
        self.site = NativeEngineSite.__new__(NativeEngineSite)
        self.site.original, self.site.drain = original, drain
        self.site.closed, drain.failed = False, False
        self.site.deadline = time.monotonic() + 300
        drain.assert_closed = Mock()
        self.site.lease = object()
        self.masks.supervisor = Record(renew=self.site.lease, transferred=False,
                                       thread=Record(is_alive=lambda: True), stop=Record(is_set=lambda: False),
                                       last=time.monotonic())
        self.enterContext(patch('native_source._docker', side_effect=lambda *args: json.dumps(self.rows)))
        self.enterContext(patch('native_postgres_transport.render_graph', return_value={}))
        self.roles = self.enterContext(patch('native_postgres_transport.verify_original_roles', return_value=b'role'))
        self.install_database()
        self.pin_checkpoint(3)

    def pin_checkpoint(self, step):
        gate = self.site.checkpoint = NativeEngineCheckpoint.__new__(NativeEngineCheckpoint)
        gate.step, gate.drain, gate.fleet = step, self.site.drain, self.site.original
        gate.lease = self.site.lease
        gate.prefix, gate.row, gate.witness = [], '{"id": "upgrade"}', 'd'*64
        phase = GATES[step-1]
        gate.digest = hashlib.sha256(archive._canonical([[], phase, gate.row, gate.witness])).hexdigest()
        self.masks.prefix.insert(0, dict(phase=phase, sha256=gate.digest))
        self.expected = hashlib.sha256(gate.row.encode()).hexdigest()

    def test_both_versions_require_serving_roles_and_remain_closed(self):
        for version in (NEW, OLD):
            if version == OLD:
                self.masks.version = None
                self.site.drain.step = 5
                self.masks.prefix = [dict(phase='restore-compatible-cold-state-and-configuration')]
                self.pin_checkpoint(4)
            with self.subTest(version=version, fault='active boot permit'), patch.object(self.masks, '_start_fd', 9):
                with self.assertRaisesRegex(Blocked, 'Stopped release'):
                    self.site.unchanged_release(version)
            with self.subTest(version=version, fault='lease replaced'), patch.object(self.masks.supervisor, 'renew', object()):
                with self.assertRaisesRegex(Blocked, 'Stopped release'):
                    self.site.unchanged_release(version)
            self.roles.assert_not_called()
            with self.subTest(version=version, fault='journal drift'), patch.dict(self.masks.prefix[0], sha256='e'*64):
                with self.assertRaisesRegex(Blocked, 'Stopped release'):
                    self.site.unchanged_release(version)
            self.roles.reset_mock()
            with self.assertRaisesRegex(Blocked, 'worker handoff and live release gates unavailable'):
                self.site.unchanged_release(version)
            self.assertEqual(self.roles.call_args.args[2], 'serving')
            self.assertEqual(self.roles.call_args.kwargs['running'], self.rows[0])
            self.roles.reset_mock()

    def test_substitutions_between_inventory_and_role_probe_are_rejected(self):
        for row in self.rows:
            for field, replacement in [('Id', 'f'*64), ('Image', 'sha256:' + 'f'*64), ('Mounts', [])]:
                with self.subTest(field=field, role=row['Mounts']), patch.dict(row, {field: replacement}):
                    with self.assertRaisesRegex(Blocked, 'Stopped release'):
                        self.site.unchanged_release(NEW)
        with patch.dict(self.rows[0]['Config'], Env=['APP_COMMIT=' + 'd'*40]):
            with self.assertRaisesRegex(Blocked, 'Stopped release'):
                self.site.unchanged_release(NEW)

    def install_database(self):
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
        def query(argv):
            sql = argv[-1]
            if ("l.phase = 'REMOTE_CHECKPOINT_VERIFIED'" not in sql or
                    'MAINTENANCE_REQUESTED' in sql or
                    'sha256(convert_to(l."checkpointJson"::text' not in sql or self.expected not in sql):
                raise Blocked('No matching deployment')
            return observed

        self.enterContext(patch('native_postgres.bounded_query', side_effect=query))

    def test_initial_fleet_requires_maintenance_with_no_checkpoint(self):
        import native_engine_fleet as fleet

        f = fleet.NativeEngineFleet.__new__(fleet.NativeEngineFleet)
        f.__dict__.update(vars(self.site.original), index=0, enrollment={})
        with patch.object(fleet, '_armed', return_value=(f.pin, {})), \
                patch.object(fleet, '_inventory', return_value=(f.engine_id, f.containers, f.snapshot, {})), \
                patch.object(fleet, '_serving'), patch.object(fleet.pg, 'verify', return_value=f.binding[2]), \
                patch.object(fleet.pg, 'bounded_query', return_value=self.observed) as query:
            for gate in fleet.GATES:
                f.evidence(f.operation, gate)
        self.assertEqual(query.call_count, 2)
        for call in query.call_args_list:
            sql = call.args[0][-1]
            self.assertIn("l.phase = 'MAINTENANCE_REQUESTED'", sql)
            self.assertIn('l."checkpointJson" IS NULL', sql)
            self.assertNotIn('REMOTE_CHECKPOINT_VERIFIED', sql)
        self.assertEqual(f.report, self.site.original.report)

    def test_checkpoint_must_match_the_drained_operation_and_journal(self):
        for field, value in [('step', 2), ('drain', object()), ('lease', object()),
                             ('fleet', object()), ('digest', 'e'*64), ('row', '{"id":"other"}')]:
            with self.subTest(field=field), patch.object(self.site.checkpoint, field, value):
                with self.assertRaisesRegex(Blocked, 'Stopped release'):
                    self.site.unchanged_release(NEW)
        with patch.dict(self.masks.prefix[0], sha256='e'*64):
            with self.assertRaisesRegex(Blocked, 'Stopped release'):
                self.site.unchanged_release(NEW)
        self.observed['report']['extra'] = 'changed'
        with self.assertRaisesRegex(Blocked, 'Stopped release'):
            self.site.unchanged_release(NEW)

    def test_completed_release_report_cannot_replace_the_migration_ledger(self):
        for ledger in (None, '', 'b'*64):
            self.observed['migrationLedger'] = ledger
            with self.assertRaisesRegex(Blocked, 'Stopped release'):
                self.site.unchanged_release(NEW)
