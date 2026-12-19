"""Synthetic Linux archives and loopback OpenSSH process boundaries only."""
from io import BytesIO
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import test_native_engine_bulk_seal as fixtures
from native_engine_bulk_transport import answer, transfer_bulk, verify_remote_bulk


@unittest.skipUnless(os.name == 'posix' and os.geteuid() == 0, 'Linux root fixture')
class TransportTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixtures.BulkSealTest.setUpClass()

    def setUp(self):
        self.fixture = fixtures.BulkSealTest()
        self.addCleanup(self.fixture.doCleanups)
        self.fixture.setUp()
        self.local = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.remote = self.root / 'engine-1-bulk'
        self.catalog = None
        self.endpoint = dict(host='backup', user='verify', port=2222, identity='/id', known_hosts='/pins')
        self.upload = dict(self.endpoint, user='writer', identity='/writer')
        self.options = dict(operation='engine-1', pin=self.fixture.pin, guard=lambda: None,
                            verifier=self.endpoint)
        self.seal()
        self.enterContext(patch('os.killpg'))
        self.process = self.enterContext(patch('subprocess.Popen'))
        self.process.return_value.returncode = 0
        self.process.return_value.communicate.side_effect = self.exchange

    def seal(self, **changes):
        data, self.options['receipt'] = self.fixture.seal(**changes)
        (self.local / 'bulk.enc').write_bytes(data)

    def exchange(self, data, timeout):
        argv, = self.process.call_args.args
        self.assertIn('-oStrictHostKeyChecking=yes', argv)
        self.assertIn('-oUserKnownHostsFile=/pins', argv)
        if argv[0] == '/usr/bin/sftp':
            self.assertEqual(argv[-1], 'writer@backup')
            self.assertEqual(data, b'mkdir /engine-recovery/engine-1-bulk\n'
                                   b'put -f bulk.enc /engine-recovery/engine-1-bulk/bulk.enc\n')
            self.remote.mkdir()
            (self.remote / 'bulk.enc').write_bytes((self.local / 'bulk.enc').read_bytes())
            return
        self.assertEqual(argv[-2:], ['verify@backup', 'verify-engine-bulk-v1'])
        self.assertIn('--fsize=512', argv)
        self.data = data
        self.reply = answer(data, root=self.root, private_pem=self.fixture.private,
                            guard=lambda: None, catalog=self.catalog)
        self.process.call_args.kwargs['stdout'].write(self.reply)

    def test_backup_reads_entire_archive_again_without_upload(self):
        result = transfer_bulk(self.local, upload=self.upload, **self.options)
        self.assertIs(result['complete_recovery'], False)
        self.assertEqual(result['receipt'], self.options['receipt'])
        again = verify_remote_bulk(self.local, **self.options)
        self.assertNotEqual(result['proof'], again['proof'])
        self.assertEqual(self.process.call_count, 3)
        self.assertEqual(list(self.local.iterdir()), [self.local / 'bulk.enc'])

    def test_invalid_request_never_uploads_or_opens_arbitrary_paths(self):
        from docker_engine_controller import Blocked
        receipt = self.options['receipt']
        for changes in (dict(operation='../other'), dict(operation='different'), dict(pin='oops'),
                        dict(receipt=dict(receipt, path='/other')), dict(guard=lambda: False),
                        dict(receipt=dict(receipt, size=True)),
                        dict(verifier=dict(self.endpoint, host='-F')),
                        dict(verifier=self.upload)):
            with self.assertRaises(Blocked):
                transfer_bulk(self.local, upload=self.upload, **(self.options | changes))
        self.process.assert_not_called()
        for request in (b'{}', b' ' * 20000, b'{"operation":"../other"}'):
            with self.assertRaises(Blocked):
                answer(request, root=self.root, private_pem=self.fixture.private, guard=lambda: None)

    def test_only_exact_independent_packages_are_accepted(self):
        import hashlib
        from docker_engine_controller import Blocked
        refs = {}
        self.catalog = {}
        vault = Path(self.enterContext(tempfile.TemporaryDirectory()))
        for i in range(2):
            name = f'{i}.sabrec'
            data = name.encode()
            digest = hashlib.sha256(data).hexdigest()
            original = self.fixture.f.file.with_name(name)
            original.write_bytes(data)
            relative = original.relative_to(self.fixture.f.f.root).as_posix()
            refs[relative] = (digest, len(data), lambda data=data: BytesIO(data))
            independent = vault / name
            independent.write_bytes(data)
            self.catalog[relative] = (digest, len(data), independent)
        self.seal(references=refs)
        transfer_bulk(self.local, upload=self.upload, **self.options)
        entry = self.catalog.pop(relative)
        self.catalog['other.sabrec'] = entry
        with self.assertRaises(Blocked):
            verify_remote_bulk(self.local, **self.options)
        self.catalog[relative] = self.catalog.pop('other.sabrec')
        independent.unlink()
        independent.symlink_to(original)
        with self.assertRaises(Blocked):
            verify_remote_bulk(self.local, **self.options)
        independent.unlink()
        independent.write_bytes(b'wrong')
        with self.assertRaises(Blocked):
            verify_remote_bulk(self.local, **self.options)

    def test_forced_command_only_replies_to_authenticated_exact_input(self):
        from native_engine_bulk_transport import forced_command
        transfer_bulk(self.local, upload=self.upload, **self.options)
        command = 'verify-engine-bulk-v1'
        def invoke(payload, name=command, valid=False):
            with patch.dict(os.environ, SSH_ORIGINAL_COMMAND=name), patch('sys.stdin') as inp, (
                    patch('sys.stdout')) as out:
                inp.buffer = BytesIO(payload)
                out.buffer = BytesIO()
                options = dict(root=self.root, private_pem=self.fixture.private, guard=lambda: None)
                if valid:
                    forced_command(**options)
                    self.assertEqual(out.buffer.getvalue(), self.reply)
                else:
                    with self.assertRaises(SystemExit):
                        forced_command(**options)
                    self.assertFalse(out.buffer.getvalue())
        invoke(self.data, valid=True)
        invoke(self.data, command + ' extra')
        invoke(self.data + b' ' * 20000)
        path = self.remote / 'bulk.enc'
        original = path.read_bytes()
        path.write_bytes(original[:-1] + bytes([original[-1] ^ 1]))
        invoke(self.data)
        path.unlink()
        path.symlink_to(self.local / 'bulk.enc')
        invoke(self.data)

    def test_replay_and_guard_loss_cannot_return_a_proof(self):
        from docker_engine_controller import Blocked
        transfer_bulk(self.local, upload=self.upload, **self.options)
        self.process.return_value.communicate.side_effect = lambda *a, **kw: (
            self.process.call_args.kwargs['stdout'].write(self.reply))
        with self.assertRaises(Blocked):
            verify_remote_bulk(self.local, **self.options)
        self.options['guard'] = lambda: self.process.call_count < 4
        with self.assertRaises(Blocked):
            verify_remote_bulk(self.local, **self.options)
        self.process.return_value.kill.assert_called_once()

    def test_endpoint_pins_survive_guard_callbacks(self):
        def guard():
            self.endpoint.update(port=1234)
        self.options['guard'] = guard
        transfer_bulk(self.local, upload=self.upload, **self.options)
        argv, = self.process.call_args.args
        self.assertEqual(argv[argv.index('-p') + 1], '2222')


@unittest.skipUnless(os.name == 'posix' and os.geteuid() == 0, 'Linux root fixture')
class StreamProofTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixtures.BulkSealTest.setUpClass()

    def setUp(self):
        import subprocess
        import sys
        from unittest.mock import Mock
        from test_native_engine_stream import PEER, WRITER

        fixture = fixtures.BulkSealTest()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.path = self.root / 'engine-1-bulk' / 'bulk.enc'
        self.options = dict(operation='engine-1', pin=fixture.pin, guard=lambda: None,
                            writer=WRITER.copy(), verifier=dict(WRITER, user='verify', identity='/id'))
        self.capture = dict(fixture.f.options, public_pem=fixture.public, references=None,
                            limit=2000000)
        self.sessions = []
        self.peer = PEER.replace('demo-bulk', 'engine-1-bulk').replace(
            'file.read(count)', 'file.read(min(count, 16383))')
        popen = subprocess.Popen

        def connect(argv, **kwargs):
            self.sessions.append(argv[-1])
            if argv[-1] == 'sftp':
                self.assertEqual(argv[-2], 'transfer@backup.invalid')
                return popen([sys.executable, '-B', '-c', self.peer, self.path], **kwargs)
            self.assertEqual(argv[-2:], ['verify@backup.invalid', 'verify-engine-bulk-v1'])
            child = Mock(returncode=0)

            def exchange(data, timeout):
                kwargs['stdout'].write(answer(data, root=self.root, private_pem=fixture.private,
                                              guard=lambda: None))
            child.communicate.side_effect = exchange
            return child

        self.enterContext(patch('subprocess.Popen', connect))

    def test_short_reads_and_fresh_proof_without_reupload(self):
        from native_engine_bulk_transport import seal_and_prove_stream, verify_remote_stream
        result = seal_and_prove_stream(**(self.capture | self.options))
        self.assertIs(result['complete_recovery'], False)
        self.assertEqual(result['receipt']['size'], self.path.stat().st_size)
        again = verify_remote_stream(receipt=result['receipt'], **self.options)
        self.assertNotEqual(result['proof'], again['proof'])
        self.assertEqual(self.sessions, ['sftp', 'sftp', 'verify-engine-bulk-v1',
                                         'sftp', 'verify-engine-bulk-v1'])

    def test_wrong_digest_or_size_stops_before_challenge(self):
        from docker_engine_controller import Blocked
        from native_engine_bulk_transport import seal_and_prove_stream, verify_remote_stream
        receipt = seal_and_prove_stream(**(self.capture | self.options))['receipt']
        for changes in (dict(size=receipt['size'] + 1), dict(size=receipt['size'] - 1),
                        dict(sha256='0' * 64)):
            self.sessions.clear()
            with self.assertRaises(Blocked):
                verify_remote_stream(receipt=receipt | changes, **self.options)
            self.assertEqual(self.sessions, ['sftp'])

    def test_writer_and_verifier_must_be_separate_before_upload(self):
        from docker_engine_controller import Blocked
        from native_engine_bulk_transport import seal_and_prove_stream
        for changes in (dict(user='transfer'), dict(identity=Path('/key'))):
            options = dict(self.options, verifier=self.options['verifier'] | changes)
            with self.assertRaises(Blocked):
                seal_and_prove_stream(**(self.capture | options))
            self.assertFalse(self.sessions)

    def test_receipt_must_survive_guard_callbacks_during_reverse_read(self):
        from docker_engine_controller import Blocked
        from native_engine_bulk_transport import seal_and_prove_stream, verify_remote_stream
        receipt = seal_and_prove_stream(**(self.capture | self.options))['receipt']
        self.sessions.clear()

        def mutate():
            if self.sessions == ['sftp']:
                receipt['size'] = 1

        self.options['guard'] = mutate
        with self.assertRaises(Blocked):
            verify_remote_stream(receipt=receipt, **self.options)
        self.assertEqual(self.sessions, ['sftp'])

    def test_loss_of_custody_during_readback_blocks_the_verifier(self):
        from docker_engine_controller import Blocked
        from native_engine_bulk_transport import seal_and_prove_stream
        self.options['guard'] = lambda: len(self.sessions) < 2
        with self.assertRaises(Blocked):
            seal_and_prove_stream(**(self.capture | self.options))
        self.assertEqual(self.sessions, ['sftp', 'sftp'])
