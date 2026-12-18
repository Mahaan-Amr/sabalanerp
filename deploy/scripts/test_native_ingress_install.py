import unittest
from unittest.mock import patch

import native_ingress_install as ingress


class Install(unittest.TestCase):
    def test_refuses_unowned_install(self):
        with patch('subprocess.run') as run, self.assertRaises(RuntimeError):
            ingress.install(None, None, None)
        run.assert_not_called()

    def fixture(self):
        import hashlib
        import os
        from pathlib import Path
        import stat
        import tempfile
        from types import SimpleNamespace
        from unittest.mock import Mock

        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.main = root / 'etc/nginx/nginx.conf'
        self.main.parent.mkdir(parents=True)
        self.main.write_bytes(b'stock')
        self.edge = root / 'etc/sabalan-ingress'
        self.rows = []
        self.journal = Mock(operation='prepare-31')
        self.journal.record.side_effect = lambda phase, **kw: self.rows.append(
            dict(operation='prepare-31', phase=phase, **kw))
        self.verify = self.enterContext(patch.object(ingress.mounts, 'verify', return_value='a' * 64))
        for phase in ingress.mounts.PREFIX:
            self.journal.record(phase, sha256='a' * 64, pid=42, status=0)
        for phase in ('CERT_MOUNTS_STARTED', 'CERT_MOUNTS_VERIFIED'):
            self.journal.record(phase, sha256='a' * 64)
        self.enterContext(patch.multiple(ingress, ROOT=root, STOCK=hashlib.sha256(b'stock').hexdigest(),
                                         BIN=hashlib.sha256(b'bin').hexdigest(),
                                         UNIT=hashlib.sha256(b'unit').hexdigest(), _sync=Mock()))
        self.enterContext(patch.multiple(ingress.packages, _guard=Mock(side_effect=lambda *_: self.rows.copy()),
                                         _masked=Mock(), _mask_identity=Mock(), _parents=Mock()))
        for name, data in [('usr/sbin/nginx', b'bin'), ('usr/lib/systemd/system/nginx.service', b'unit')]:
            path = root / name
            path.parent.mkdir(parents=True)
            path.write_bytes(data)
        self.enterContext(patch.object(os, 'geteuid', return_value=0, create=True))
        self.enterContext(patch.object(os, 'getegid', return_value=0, create=True))
        self.enterContext(patch.object(ingress.staging, '_sync'))
        for flag in ('O_NOFOLLOW', 'O_NONBLOCK'):
            if not hasattr(os, flag):
                self.enterContext(patch.object(os, flag, 0, create=True))
        original = type(root).stat

        def metadata(path, **kw):
            info = original(path, **kw)
            mode = stat.S_IFDIR | 0o700
            if stat.S_ISREG(info.st_mode):
                perms = 0o755 if path.name == 'nginx' else 0o600
                if path.name == 'nginx.service' or (path == self.main and path.read_bytes() == b'stock'):
                    perms = 0o644
                mode = stat.S_IFREG | perms
            return SimpleNamespace(st_mode=mode, st_uid=0, st_gid=0, st_nlink=1, st_size=info.st_size)

        self.enterContext(patch.object(type(root), 'stat', metadata))
        self.enterContext(patch.object(type(root), 'lstat', metadata))
        self.run = self.enterContext(patch('subprocess.run'))

        def dump(*args, **kwargs):
            files = [self.main, self.edge / 'edge.conf', self.edge / 'policy.inc']
            data = b''.join(f'# configuration file /{p.relative_to(root).as_posix()}:\n'.encode() +
                            p.read_bytes() + b'\n' for p in files)
            return SimpleNamespace(returncode=0, stdout=data, stderr=b'private')

        self.run.side_effect = dump
        return root

    def test_installs_only_fence_and_preserves_original(self):
        root = self.fixture()
        ingress.install(None, self.journal, None)
        self.assertEqual(self.rows[-1]['phase'], 'INGRESS_CONFIG_VERIFIED')
        self.assertEqual((root / 'etc/.sabalan-ingress-install/stock.conf').read_bytes(), b'stock')
        self.assertEqual(sorted(p.name for p in self.edge.iterdir()), ['edge.conf', 'policy.inc'])
        self.assertIn(b'include /etc/sabalan-ingress/edge.conf;', self.main.read_bytes())
        policy = (self.edge / 'policy.inc').read_bytes()
        self.assertIn(b'X-Sabalan-Fence prepare-31 always;', policy)
        self.assertTrue(policy.endswith(b'return 503;\n'))
        self.run.assert_called_once()
        self.assertIn('-T', self.run.call_args.args[0])

    def test_refuses_changed_stock_before_staging(self):
        root = self.fixture()
        self.main.write_bytes(b'changed')
        with self.assertRaises(RuntimeError):
            ingress.install(None, self.journal, None)
        self.assertFalse((root / 'etc/.sabalan-ingress-install').exists())
        self.run.assert_not_called()

    def test_mount_drift_prevents_verification(self):
        self.fixture()
        self.verify.side_effect = ['a' * 64, 'b' * 64]
        with self.assertRaises(RuntimeError):
            ingress.install(None, self.journal, None)
        self.assertEqual(self.rows[-1]['phase'], 'CONTROLLED_RECOVERY')
        self.run.assert_not_called()

    def test_unexpected_dump_never_grants_verification(self):
        from types import SimpleNamespace
        root = self.fixture()
        self.run.side_effect = None
        self.run.return_value = SimpleNamespace(returncode=0, stdout=b'private')
        with self.assertRaises(RuntimeError) as error:
            ingress.install(None, self.journal, None)
        self.assertNotIn('private', str(error.exception))
        self.assertEqual(self.rows[-1]['phase'], 'CONTROLLED_RECOVERY')
        self.assertEqual((root / 'etc/.sabalan-ingress-install/stock.conf').read_bytes(), b'stock')

    def test_timeout_does_not_expose_partial_dump(self):
        import subprocess
        self.fixture()
        self.run.side_effect = subprocess.TimeoutExpired('nginx', 15, output=b'private')
        with self.assertRaises(RuntimeError) as error:
            ingress.install(None, self.journal, None)
        self.assertIsNone(error.exception.__context__)
        self.assertEqual(self.rows[-1]['phase'], 'CONTROLLED_RECOVERY')

    def test_rejects_policy_for_other_operation_even_when_stage_hash_matches(self):
        self.fixture()
        from host_ingress import render_fence
        with patch.object(ingress.staging, 'render_fence', return_value=render_fence('other')):
            with self.assertRaises(RuntimeError):
                ingress.install(None, self.journal, None)
        self.assertFalse(self.edge.exists())
        self.run.assert_not_called()

    def test_broken_provision_evidence_stops_before_staging(self):
        root = self.fixture()
        self.rows[11]['sha256'] = 'b' * 64
        with self.assertRaises(RuntimeError):
            ingress.install(None, self.journal, None)
        self.assertFalse((root / 'etc/.sabalan-ingress-install').exists())
        self.run.assert_not_called()

class PortRecovery(unittest.TestCase):
    def simulate_loss(self, *, proof='control', owner=(1, 2), parent=1, holder='session', delayed=False, preflight_holder='session'):
        import hashlib
        import json
        import threading
        from unittest.mock import Mock
        from native_lease import NativeLease

        addresses = ('public', 'observer')
        expected = hashlib.sha256(b'closed').hexdigest()
        journal = Mock(operation='op')
        journal.path.read_bytes.return_value = b'\n'.join(json.dumps(dict(operation='op', phase=p,
            sha256=expected, control='control')).encode() for p in
            ('CERT_MOUNTS_VERIFIED', 'INGRESS_CONFIG_VERIFIED', 'SOURCE_ISOLATED'))
        target = Mock(owner=((1, 2), 'session', 'op'), lock=threading.RLock(),
                      renew=object.__new__(NativeLease))
        self.services = []
        self.parent = 42

        if delayed:
            import re
            import native_postgres as pg
            from native_advisory import NativeAdvisory
            advisory = Mock(spec=NativeAdvisory)
            pin = dict(auth='scram', database='qa', databaseOid='12345', operator='admin',
                       peerRole='admin', systemIdentifier='7373737373737373737', imageSha256=pg.IMAGE_SHA)
            session = (125, '1718000000.123456', 'postgres', pin['systemIdentifier'])
            advisory.binding.return_value = ((1, 2), session, pin)
            advisory.check.return_value = session
            target.renew = NativeLease(advisory, 'op', 'b'*64, 'release', 'c'*40)
            target.owner = ((1, 2), session, 'op')
            target.check.side_effect = target.renew
            self.elapsed = 0

        def destination():
            if self.parent == 42 and not delayed:
                return ((1, 2), preflight_holder, 'op')
            if delayed:
                if self.ttl <= self.elapsed + 20:
                    raise RuntimeError('expired')
                return target.owner
            return ((1, 2), holder, 'op')

        def stop(*args):
            if delayed:
                # A normal supervisor tick just before shell loss must
                # preserve the stop budget. No heartbeat after reparenting.
                target.check()
                self.elapsed = args[1] + 30

            self.parent = parent
            target.check.side_effect = RuntimeError('parent lost')

        def docker(command, *args):
            if command == 'ps':
                return b'db'
            return json.dumps([dict(Id='old', Image='image', RestartCount=0,
                Config=dict(StopSignal='SIGQUIT'), HostConfig=dict(PortBindings={
                    p + '/tcp': [dict(HostIp='0.0.0.0', HostPort=p)] for p in ('80', '443')}),
                State=dict(ExitCode=0, Error='', Status='exited', OOMKilled=False, StartedAt='then'))])

        def run(args, **kw):
            if delayed and args[0] == pg.PSQL:
                self.assertEqual(self.parent, 42)
                sql = kw['input'].decode()
                self.ttl = int(re.search(r"leaseExpiresAt.*?interval '([0-9]+) seconds'", sql).group(1))
                if self.ttl > 60:
                    self.assertIn("l.phase = 'REMOTE_CHECKPOINT_VERIFIED'", sql)
                    self.assertIn('d'*64, sql)
                return Mock(returncode=0, stdout=b'1\n')
            if args[0] == '/usr/bin/systemctl':
                self.services.append(args[1])
            return Mock(stdout=b'closed')

        for path, effect in [('subprocess.run', run), ('os.getppid', lambda: self.parent),
                             ('native_source._docker', docker), ('native_source_fence.stop_exact', stop)]:
            self.enterContext(patch(path, side_effect=effect))
        for path, value in [('native_source_fence.manual_stop', True), ('native_source_fence.live_ingress', 'born'),
                            ('native_host_packages._lock', owner), ('native_ingress_install._absent', None),
                            ('native_ingress_install._read', None), ('native_ingress_install.observer_addresses', addresses),
                            ('native_source_fence.recovery.verify_nginx_master', 77),
                            ('host_ingress.NativeBinding', Mock())]:
            self.enterContext(patch(path, return_value=value))
        self.enterContext(patch.multiple(ingress.packages, _masked=Mock(), _mask_identity=Mock()))
        self.enterContext(patch.object(ingress.mounts, 'verify', return_value=expected))
        with self.assertRaises(RuntimeError):
            ingress.take_ports(target, journal, lambda: 'control',
                               dict(nginx=('old', 'image'), postgres=('db', 'pg')), addresses,
                               checkpoint='d'*64, maintenance_proof=lambda: proof,
                               destination_proof=destination)
        journal.record.assert_called_once_with('INGRESS_TRANSFER_INTENT', sha256=expected, predecessor='born')

    def test_destination_binding_drift_prevents_stop(self):
        self.simulate_loss(preflight_holder='replacement')
        self.assertEqual(self.parent, 42)
        self.assertEqual(self.services, ['unmask', 'enable'])

    def test_parent_loss_during_full_drain_preserves_time_to_prove_closed_service(self):
        self.simulate_loss(delayed=True)
        self.assertEqual(self.services, ['unmask', 'enable', 'start'])

    def test_parent_loss_can_only_start_closed_service_and_abort(self):
        self.simulate_loss()
        self.assertEqual(self.services, ['unmask', 'enable', 'start'])

    def test_inherited_lock_drift_blocks_even_closed_service(self):
        self.simulate_loss(owner=(1, 3))
        self.assertEqual(self.services, ['unmask', 'enable'])

    def test_changed_source_proof_blocks_even_closed_service(self):
        self.simulate_loss(proof='changed')
        self.assertEqual(self.services, ['unmask', 'enable'])

    def test_supervisor_failure_without_reparenting_cannot_use_recovery(self):
        self.simulate_loss(parent=42)
        self.assertEqual(self.services, ['unmask', 'enable'])

    def test_simultaneous_destination_holder_and_parent_loss_blocks_start(self):
        self.simulate_loss(holder='replacement')
        self.assertEqual(self.services, ['unmask', 'enable'])
