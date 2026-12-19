"""Synthetic custody and loopback SSH. No service access."""
import base64
import hashlib
import json
import os
from pathlib import Path
import tempfile
import subprocess
import sys
import native_engine_storage as storage
from test_native_engine_stream import PEER
import unittest
from unittest.mock import patch

from docker_engine_controller import Blocked
import native_checkpoint as archive
from native_engine_cold import VOLUMES, _render
from native_engine_checkpoint import NativeEngineCheckpoint
from native_engine_coverage import NativeEngineCoverage
from native_engine_custody import NativeEngineCustody
from native_engine_producer import NativeEngineProducer
from native_engine_recovery import NativeEngineRecovery
import test_native_checkpoint as packages
import test_native_engine_bulk_transport as transport


def sha(data):
    return hashlib.sha256(data).hexdigest()


@unittest.skipUnless(os.name == 'posix' and os.geteuid() == 0, 'Linux root fixture')
class CoverageTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        transport.TransportTest.setUpClass()

    def setUp(self):
        t = self.t = transport.TransportTest()
        self.addCleanup(t.doCleanups)
        popen, killpg = subprocess.Popen, os.killpg
        t.setUp()
        self.enterContext(patch('os.killpg', killpg))
        def connect(argv, **kwargs):
            if argv[-1] == 'sftp':
                peer = PEER.replace('demo-bulk', 'engine-1-bulk')
                return popen([sys.executable, '-B', '-c', peer, t.remote/'bulk.enc'], **kwargs)
            return t.process.return_value
        t.process.side_effect = connect
        (t.local / 'bulk.enc').unlink()
        t.catalog = {}
        f = t.fixture.f
        root = f.f.root
        vault = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch('native_engine_coverage.ROOT', root))
        self.enterContext(patch.object(storage, 'SOURCE_ROOT', root))
        self.enterContext(patch('native_engine_coverage.REPORTS', t.local))
        self.enterContext(patch.object(archive, '_REMOTE', vault))
        self.mount = self.enterContext(patch.object(archive, '_mount', return_value='42'))
        points = []
        operation = 'engine-1'
        self.packages = {}
        for name in [operation, 'previous', 'earlier']:
            p = packages.ReadbackTest()
            self.addCleanup(p.doCleanups)
            p.setUp()
            data = p.local.read_bytes() + name.encode()
            p.local = root / VOLUMES / 'sabalanerp_backend_recovery/_data/packages' / (name+'.sabrec')
            p.remote = vault / 'candidate' / p.local.name
            for path in (p.local, p.remote):
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
            for key in ('localPath', 'archivePath', 'remotePath'):
                p.metadata[key] = p.metadata[key].replace('deploy-test', name)
            p.metadata.update(id=name, deploymentId=name, checksum=sha(data), size=len(data),
                              remoteFingerprint=dict(size=len(data), mtimeMs=p.remote.stat().st_mtime_ns//1000000))
            self.packages[name] = p
            p.seal(drilled=name != operation)
            side = Path(str(p.remote)+'.json')
            if name != operation:
                points.append(dict(id=name, checksum=sha(data), size=len(data), metadataSha256=sha(side.read_bytes())))
            if name == 'earlier':
                p.local.unlink()
                Path(str(p.local)+'.json').unlink()
                continue
            t.catalog[p.local.relative_to(root).as_posix()] = (sha(data), len(data), p.remote)
        response = archive._canonical(dict(deploymentId=operation, retainedPoints=points,
            plan=dict(keepIds=[operation, 'previous', 'earlier'], deleteIds=[]))) + b'\n'
        raw = archive._canonical(dict(deploymentId=operation, stage='AFTER_CHECKPOINT',
            format='sabalan-original-host-backup-retention/v1', responseSha256=sha(response),
            responseRawBase64=base64.b64encode(response).decode()))
        self.report = t.local / 'remote-retention-engine-1-AFTER_CHECKPOINT.json'
        self.original = raw
        self.report.write_bytes(raw)
        self.report.chmod(0o400)
        import native_engine_custody as policy
        scratch = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(policy, 'ROOT', scratch))
        self.enterContext(patch.object(policy, '_lock', return_value=1))
        custody = object.__new__(NativeEngineCustody)
        vars(custody).update(operation=operation, public_pem=t.fixture.public,
                             pin=t.fixture.pin, deadline=float('inf'), verifier=t.endpoint, transfer=t.upload,
                             _lock=1, _root=policy._directory(scratch), _files={}, _failed=False, _scratch=None)
        gate = self.gate = object.__new__(NativeEngineCheckpoint)
        gate.capture = object.__new__(NativeEngineProducer)
        gate.capture.retention = sha(raw)
        gate.fleet = unittest.mock.Mock(operation=operation, release='candidate')
        gate.row = json.dumps(self.packages[operation].metadata)
        gate.step, gate.backup, gate.mount = 3, 'backup', '42'
        r = self.recovery = object.__new__(NativeEngineRecovery)
        r.operation, r.pin = operation, custody.pin
        r.inventory = f.options['inventory']
        records = {}
        _render(root, r.inventory['ids'], lambda: None, inventory=records)
        r.bulk = f.options['bulk'] = {k:v for k,v in records.items() if v[0] != 'metadata'}
        r.local_bulk = f.digest()
        g = storage.GIB
        r.endpoint = t.upload
        s = self.storage = storage.NativeEngineStorage(r.operation, transfer=r.endpoint, custody=custody)
        for key, value in dict(_lock=1, _pins=('backup', 'pin', '42'),
                               _forecast=(5*g, 2*g, 'proof', g), _packages=(90000000, g),
                               _independent=50*g).items():
            self.enterContext(patch.object(storage, key, return_value=value))
        self.enterContext(patch.object(storage, '_views', return_value={}))
        self.sources = self.enterContext(patch.object(storage, '_sources',
                                                      return_value=((g, 10*g), {}, r.inventory)))
        self.space = self.enterContext(patch.object(storage, '_space', return_value=(50*g, g, 50*g)))
        s.preflight()
        s.evidence(r.operation, 'both-storage-hosts')
        r.directory = custody.open(operation).directory
        r.coverage = NativeEngineCoverage(custody, gate, s)
        r.receipt = dict(artifacts={name: dict(size=1024) for name in
                                    ('cold.enc', 'writable.enc', 'metadata.enc')})
        r.digest = None
        self.enterContext(patch.object(NativeEngineRecovery, '_guard', lambda self: None))

    def test_live_ceiling_includes_unverified_packages_without_raw_inventory_floor(self):
        r = self.recovery
        packages = sum(pair.local.stat().st_size for pair in self.packages.values() if pair.local.exists())
        self.assertGreater(r.coverage.limit, packages + self.t.fixture.f.file.stat().st_size)
        self.assertLess(r.coverage.limit, storage.GIB)

    def test_reverse_rejects_unexpected_local_bulk_object(self):
        verify = self.reverse()
        (self.recovery.directory/'bulk.enc').symlink_to('absent')
        with self.assertRaises(Blocked):
            verify()

    def test_remote_object_drift_blocks_reverse_before_verifier(self):
        verify = self.reverse()
        path = self.t.remote/'bulk.enc'
        path.write_bytes(path.read_bytes()[:-1])
        self.t.process.reset_mock()
        with self.assertRaises(Blocked):
            verify()
        self.assertEqual([call.args[0][-1] for call in self.t.process.call_args_list], ['sftp'])

    def journaled(self):
        from native_engine_packages import _install_phases, NEW
        from native_engine_pack import _private
        from unittest.mock import Mock
        r = self.recovery
        r.covered = r._coverage()
        r.ids, r.originals = r.inventory['ids'], {}
        r.state_pin = r._state()
        path = r.directory / 'receipt.json'
        path.write_bytes(archive._canonical(dict(state=r.state_pin)))
        path.chmod(0o600)
        r.receipt_pin, r.digest = _private(path), sha(path.read_bytes())
        phases = _install_phases(NEW)
        rows = [dict(phase=name, operation=r.operation, sha256='a'*64)
                for name in phases[:phases.index('cold-state-independent-recovery')+1]]
        rows[-1]['sha256'] = r.digest
        r.host, r.journal, r.supervisor = Mock(), Mock(), Mock()
        r.host.history.return_value = rows
        self.gate.digest = 'a'*64
        return rows

    def test_storage_rejects_receipt_drift_during_space_probe(self):
        self.journaled()
        r = self.recovery
        def space():
            (r.directory/'bulk-receipt.json').write_bytes(b'{}')
            return 50*storage.GIB, storage.GIB, 50*storage.GIB
        with patch.object(storage, '_space', space), self.assertRaises(Blocked):
            self.storage.evidence(r.operation, 'both-storage-hosts', recovery=r)

    def test_storage_credits_only_journaled_recovery_and_rejects_replay(self):
        from native_engine_packages import _install_phases, OLD
        rows = self.journaled()
        r, s, g = self.recovery, self.storage, storage.GIB
        with patch.object(storage, '_space', return_value=(12*g, g, 3*g)):
            self.assertRegex(s.evidence(r.operation, 'both-storage-hosts', recovery=r), '^[a-f0-9]{64}$')
            self.gate.step = 4
            self.assertEqual(r._coverage(), r.covered)
            r.reverse_digest = 'b'*64
            rows.extend(dict(phase=name, operation=r.operation, sha256='a'*64)
                        for name in _install_phases(OLD)[len(rows):-3])
            rows[-1]['sha256'] = r.reverse_digest
            self.assertRegex(s.evidence(r.operation, 'both-storage-hosts', recovery=r), '^[a-f0-9]{64}$')
            with self.assertRaises(Blocked):
                s.evidence(r.operation, 'both-storage-hosts', recovery=r)

    def test_reverse_challenges_exact_retained_pair_and_every_other_byte(self):
        r = self.recovery
        pin = r._coverage()
        self.assertFalse((r.directory / 'bulk.enc').exists())
        receipt = json.loads((r.directory / 'bulk-receipt.json').read_bytes())
        self.assertEqual(set(receipt['receipt']['bulk']['references']), set(self.t.catalog))
        self.assertEqual(receipt['receipt']['bulk']['bulk_digest'], r.local_bulk)
        self.assertIs(receipt['complete_recovery'], False)
        r.digest, self.gate.step = 'a'*64, 4
        self.assertEqual(r._coverage(), pin)
        self.assertEqual([call.args[0][-1] for call in self.t.process.call_args_list],
                         ['sftp', 'sftp', 'verify-engine-bulk-v1', 'sftp', 'verify-engine-bulk-v1'])

    def reverse(self):
        r = self.recovery
        r._coverage()
        r.digest, self.gate.step = 'a'*64, 4
        return r._coverage

    def test_each_of_three_checkpoints_requires_unambiguous_retention(self):
        for name in self.packages:
            for field in ('keepIds', 'deleteIds'):
                with self.subTest(name=name, field=field):
                    report = json.loads(self.original)
                    response = json.loads(base64.b64decode(report['responseRawBase64']))
                    if field == 'keepIds':
                        response['plan'][field].remove(name)
                    else:
                        response['plan'][field].append(name)
                    data = archive._canonical(response)
                    report.update(responseSha256=sha(data), responseRawBase64=base64.b64encode(data).decode())
                    raw = archive._canonical(report)
                    self.report.write_bytes(raw)
                    self.gate.capture.retention = sha(raw)
                    with self.assertRaises(Blocked):
                        self.recovery._coverage()
                    self.t.process.assert_not_called()
                    self.recovery.coverage = NativeEngineCoverage(self.recovery.coverage.custody, self.gate, self.storage)

    def test_remote_only_healthy_point_is_read_back_again_on_reverse(self):
        verify = self.reverse()
        older = self.packages['earlier'].remote
        older.write_bytes(older.read_bytes()[:-1]+b'!')
        with self.assertRaises(Blocked):
            verify()

    def test_older_point_must_remain_held_during_remote_challenge(self):
        verify = self.reverse()
        exchange = self.t.exchange
        def changed(*args, **kwargs):
            exchange(*args, **kwargs)
            self.packages['earlier'].remote.unlink()
        self.t.process.return_value.communicate.side_effect = changed
        with self.assertRaises(Blocked):
            verify()

    def test_fresh_remote_transport_must_match_checkpoint_row(self):
        side = Path(str(self.packages['engine-1'].remote)+'.json')
        envelope = json.loads(side.read_bytes())
        envelope['releaseId'] = 'other'
        side.write_bytes(archive._canonical(envelope))
        with self.assertRaises(Blocked):
            self.recovery._coverage()
        self.t.process.assert_not_called()

    def test_reverse_rejects_resealed_current_metadata_even_with_unchanged_payload(self):
        verify = self.reverse()
        current = self.packages['engine-1']
        current.metadata['createdAt'] = '2026-12-17T10:00:00.000Z'
        current.seal()
        self.gate.row = json.dumps(current.metadata)
        with self.assertRaises(Blocked):
            verify()

    def test_reverse_rejects_mount_loss_during_challenge(self):
        verify = self.reverse()
        exchange = self.t.exchange
        def changed(*args, **kwargs):
            exchange(*args, **kwargs)
            self.mount.return_value = 'new'
        self.t.process.return_value.communicate.side_effect = changed
        with self.assertRaises(Blocked):
            verify()

    def test_wrong_checkpoint_owner_cannot_supply_retention(self):
        self.gate.fleet.operation = 'other'
        with self.assertRaises(Blocked):
            self.recovery._coverage()
        self.t.process.assert_not_called()

    def test_wrong_local_digest_blocks_upload(self):
        self.recovery.local_bulk = '0'*64
        with self.assertRaises(Blocked):
            self.recovery._coverage()
        self.t.process.assert_not_called()

    def test_changed_retention_report_blocks_reverse(self):
        verify = self.reverse()
        self.report.write_bytes(self.report.read_bytes()+b' ')
        with self.assertRaises(Blocked):
            verify()

    def test_missing_independent_archive_blocks_reverse(self):
        verify = self.reverse()
        self.t.catalog.clear()
        with self.assertRaises(Blocked):
            verify()

    def test_damaged_receipt_blocks_reverse(self):
        verify = self.reverse()
        (self.recovery.directory / 'bulk-receipt.json').write_bytes(b'{}')
        with self.assertRaises(Blocked):
            verify()

    def test_remote_archive_corruption_prevents_upload(self):
        _, _, path = next(iter(self.t.catalog.values()))
        path.write_bytes(path.read_bytes()[:-1]+b'!')
        with self.assertRaises(Blocked):
            self.recovery._coverage()
        self.t.process.assert_not_called()

    def test_growth_cannot_expand_first_approved_limit_even_if_compressible(self):
        f = self.t.fixture.f
        f.file.write_bytes(b'x' * (self.recovery.coverage.limit + 1))
        self.recovery.local_bulk = f.digest()
        with self.assertRaises(Blocked):
            self.recovery._coverage()
        self.t.process.assert_not_called()
        self.assertFalse((self.recovery.directory/'bulk-receipt.json').exists())
        self.assertFalse((self.recovery.directory/'bulk.enc').exists())

    def test_replaced_immutable_blob_with_valid_cold_inventory_blocks_before_upload(self):
        f = self.t.fixture.f
        source = f.blob.rename(f.f.private/'old')
        f.blob.write_bytes(source.read_bytes())
        records = {}
        _render(f.f.root, self.recovery.inventory['ids'], lambda: None, inventory=records)
        self.recovery.bulk = f.options['bulk'] = {k:v for k,v in records.items() if v[0] != 'metadata'}
        self.recovery.local_bulk = f.digest()
        with self.assertRaises(Blocked):
            self.recovery._coverage()
        self.t.process.assert_not_called()

    def test_backup_equality_after_checkpoint_and_cold_staging_blocks_before_stream(self):
        g = storage.GIB
        required = g + ((2*g + self.recovery.coverage.limit)*105 + 99)//100
        self.space.return_value = (50*g, g, required)
        with self.assertRaises(Blocked):
            self.recovery._coverage()
        self.t.process.assert_not_called()

    def test_staged_bulk_growth_does_not_duplicate_remote_payload_or_add_local_scratch(self):
        self.journaled()
        r, g = self.recovery, storage.GIB
        self.sources.return_value = ((g, 30*g), {}, r.inventory)
        self.space.return_value = (12*g, g, 3*g)
        self.assertRegex(self.storage.evidence(r.operation, 'both-storage-hosts', recovery=r), '^[a-f0-9]{64}$')

    def test_actual_larger_cold_ciphertext_is_charged_before_upload(self):
        g = storage.GIB
        self.recovery.receipt['artifacts']['cold.enc']['size'] = 3*g
        self.space.return_value = (50*g, g, 4*g)
        with self.assertRaises(Blocked):
            self.recovery._coverage()
        self.t.process.assert_not_called()

    def test_capacity_probe_cannot_hide_source_change_before_stream(self):
        def changed():
            self.t.fixture.f.file.write_bytes(b'changed')
            return 50*storage.GIB, storage.GIB, 50*storage.GIB
        self.space.side_effect = changed
        with self.assertRaises(Blocked):
            self.recovery._coverage()
        self.t.process.assert_not_called()
