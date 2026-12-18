"""Synthetic filesystem and paused supervisor only."""
import gzip
import hashlib
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from docker_engine_controller import Blocked
from native_engine_cold import BLOBS, DOCKER, _identity
from native_engine_fleet import GATES, owner
from native_engine_packages import OLD, NEW, _install_phases
from native_engine_service import NativeEngineService
from native_engine_masks import NativeEngineMasks
import native_engine_original as original


@unittest.skipIf(os.name == 'posix' and os.geteuid() != 0, 'Root-owned synthetic Engine files')
class OfflineRelease(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.enterContext(patch.object(original, 'ROOT', self.root))
        self.enterContext(patch.object(original, '_offline'))
        self.bulk = {}
        self.operation = 'engine-test'
        self.commit = 'a'*40
        self.pin = dict(release=dict(commit=self.commit, release='serving'), fleet={})
        self.containers = {}
        self.stopped = {}
        (self.root / DOCKER).mkdir(parents=True)
        (self.root / DOCKER / 'engine-id').write_bytes(b'engine')
        for i, role in enumerate(('backend', 'frontend', 'nginx', 'postgres', 'clamav', 'inquiry'), 1):
            self.container(role, str(i)*64)
        self.f = SimpleNamespace(operation=self.operation, binding=[], release='maintenance',
            engine_id='engine', pin=self.pin, commit=self.commit, index=len(GATES),
            containers=self.containers, snapshot=[], report='f'*64)
        phases = _install_phases(OLD)
        phases = phases[:phases.index('verify-cold-state-and-original-release')]
        rows = [dict(phase=p, sha256='d'*64, operation=self.operation) for p in phases]
        journal = SimpleNamespace(operation=self.operation)
        self.a = SimpleNamespace(operation=self.operation, journal=journal, rows=rows, expected=phases,
            ids=sorted(cid for cid, _ in self.containers.values()), digest='d'*64, reverse_digest='b'*64,
            bulk=self.bulk, supervisor=object(), _check=lambda: None, _check_receipt=lambda: None,
            _guard=lambda: None, host=SimpleNamespace(cold=lambda operation: None))
        self.m = object.__new__(NativeEngineMasks)
        vars(self.m).update(journal=journal, supervisor=self.a.supervisor, version=OLD,
            digest='d'*64, _guard=lambda: rows)
        for i, gate in enumerate(GATES):
            evidence = [self.operation, gate, [], 'maintenance', 'engine', self.containers,
                        [], self.pin, self.f.report if i >= 2 else None]
            rows[phases.index(gate)]['sha256'] = hashlib.sha256(owner.encode(evidence)).hexdigest()
        service = NativeEngineService(self.m, 'engine', self.containers, lambda: None)
        for version, offset in ((NEW, 0), (OLD, len(_install_phases(NEW)))):
            index = phases.index('stop-engine-and-socket', offset)
            rows[index]['sha256'] = service._receipt('stop', version, self.stopped)

    def blob(self, content, media):
        raw = content if isinstance(content, bytes) else json.dumps(content).encode()
        digest = hashlib.sha256(raw).hexdigest()
        name = BLOBS + '/' + digest
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(raw)
        self.bulk[name] = ['blob', _identity(path.lstat())]
        return dict(mediaType='application/vnd.oci.image.' + media, size=len(raw), digest='sha256:' + digest)

    def container(self, role, cid):
        data = role.encode()
        layer = self.blob(gzip.compress(data), 'layer.v1.tar+gzip')
        self.layer = self.root / BLOBS / layer['digest'][7:]
        labels = {'io.sabalan.performance.source-commit': self.commit}
        config = self.blob(dict(os='linux', architecture='amd64', config=dict(Labels=labels),
            rootfs=dict(type='layers', diff_ids=['sha256:' + hashlib.sha256(data).hexdigest()])), 'config.v1+json')
        manifest = self.blob(dict(schemaVersion=2, mediaType='application/vnd.oci.image.manifest.v1+json',
                                  config=config, layers=[layer]), 'manifest.v1+json')
        image = config['digest']
        self.containers[role] = cid, image
        if role in ('backend', 'frontend', 'nginx'):
            self.pin['fleet'][role] = dict(container=cid, image=image)
        labels.update({'com.docker.compose.project': 'sabalanerp', 'com.docker.compose.service': role})
        raw = json.dumps(dict(ID=cid, Image=image, ImageManifest=manifest, RestartCount=0,
            State=dict(Running=False, Pid=0, StartedAt='start', FinishedAt='end'), HasBeenManuallyStopped=True,
            Config=dict(Labels=labels, Env=['APP_COMMIT='+self.commit, 'DEPLOYMENT_RELEASE_ID=serving']))).encode()
        path = self.root / DOCKER / 'containers' / cid / 'config.v2.json'
        path.parent.mkdir(parents=True)
        path.write_bytes(raw)
        path.chmod(0o600)
        self.stopped[role] = ((cid, image), 0, 'start', 'end', hashlib.sha256(raw).hexdigest())

    def verify(self):
        return original.verify_original_release(self.f, self.a, self.m)

    def test_checks_every_stopped_image_before_reversal(self):
        self.assertRegex(self.verify(), '^[a-f0-9]{64}$')
        self.layer.unlink()
        with self.assertRaises(Blocked):
            self.verify()


    def test_restore_requires_same_proof_after_reverse_packages(self):
        proof = self.verify()
        phases = _install_phases(OLD) + ['PACKAGE_STARTED', 'PACKAGE_PID', 'PACKAGE_EXIT',
                                         'PACKAGES_REVERSE_VERIFIED']
        index = len(self.a.rows)
        rows = self.a.rows + [dict(phase=p, sha256='d'*64, operation=self.operation)
                              for p in phases[index:]]
        rows[index]['sha256'] = self.a.reverse_digest
        def check():
            self.assertEqual(self.a.expected, phases)
            self.a.rows = rows
        self.a._check = check
        self.m._guard = lambda: rows
        self.assertEqual(original.verify_original_release(self.f, self.a, self.m, before_restore=True), proof)
        rows[index]['sha256'] = '0'*64
        with self.assertRaises(Blocked):
            original.verify_original_release(self.f, self.a, self.m, before_restore=True)

    def test_refuses_substituted_layer_even_with_matching_file_inventory(self):
        self.layer.write_bytes(gzip.compress(b'altered'))
        self.bulk[self.layer.relative_to(self.root).as_posix()] = ['blob', _identity(self.layer.lstat())]
        with self.assertRaises(Blocked):
            self.verify()

    def test_requires_exact_armed_fleet_and_both_stop_receipts(self):
        for row in self.a.rows:
            if row['phase'] in (*GATES, 'stop-engine-and-socket'):
                previous = row['sha256']
                row['sha256'] = '0'*64
                with self.assertRaises(Blocked):
                    self.verify()
                row['sha256'] = previous

    @unittest.skipUnless(os.name == 'posix', 'Unix permission bits')
    def test_rejects_noncanonical_container_permissions(self):
        path = self.root / DOCKER / 'containers' / ('1'*64) / 'config.v2.json'
        path.chmod(0o644)
        with self.assertRaises(Blocked):
            self.verify()
