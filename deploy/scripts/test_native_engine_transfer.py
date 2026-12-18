import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from docker_engine_controller import Blocked
from native_engine_transfer import transfer_sealed


class TransferTest(unittest.TestCase):
    def setUp(self):
        if not hasattr(os, 'statvfs'):
            from types import SimpleNamespace
            self.enterContext(patch.object(os, 'statvfs', create=True,
                                           return_value=SimpleNamespace(f_frsize=4096, f_bavail=1000)))
        self.directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.artifacts = {}
        for name in ('cold.enc', 'writable.enc', 'metadata.enc'):
            data = b'encrypted-' + name.encode()
            (self.directory / name).write_bytes(data)
            self.artifacts[name] = dict(size=len(data), sha256=hashlib.sha256(data).hexdigest(),
                                        complete_recovery=False)
        self.options = dict(operation='engine-1', artifacts=self.artifacts, user='backup',
                            host='backup.example', port=2222, identity='/private/id',
                            known_hosts='/private/hosts', guard=lambda: None)
        self.popen = subprocess.Popen
        # A mocked PID must never be passed to a real process-group signal.
        self.enterContext(patch.object(os, 'killpg', create=True))
        self.launch = self.enterContext(patch('subprocess.Popen'))
        self.child = self.launch.return_value
        self.child.returncode = 0
        self.child.communicate.side_effect = self.sftp
        self.sessions = []
        self.remote = {}
        self.root = '/engine-recovery/engine-1'

    def sftp(self, batch, timeout):
        cwd = Path(self.launch.call_args.kwargs['cwd'])
        self.sessions.append(cwd)
        for line in batch.decode().splitlines():
            match line.split():
                case ['mkdir', path] if path == self.root:
                    if path in self.remote:
                        self.child.returncode = 1
                        return
                    self.remote[path] = {}
                case ['put', '-f', local, remote]:
                    self.assertEqual(remote, self.root + '/' + local)
                    self.remote[self.root][local] = (cwd / local).read_bytes()
                case ['get', remote, local]:
                    self.assertEqual(remote, self.root + '/' + local)
                    self.assertFalse((cwd / local).exists())
                    (cwd / local).write_bytes(self.remote[self.root][local])
                case _:
                    self.fail('unexpected batch instruction')

    def transfer(self, **changes):
        return transfer_sealed(self.directory, **(self.options | changes))

    def test_insufficient_readback_space_blocks_before_remote_creation(self):
        from types import SimpleNamespace
        fs = SimpleNamespace(f_frsize=4096, f_bavail=4)
        with patch.object(os, 'statvfs', return_value=fs, create=True):
            with self.assertRaises(Blocked):
                self.transfer()
        self.launch.assert_not_called()

    def test_existing_operation_aborts_before_upload(self):
        self.remote[self.root] = {'cold.enc': b'preserved'}
        with self.assertRaises(Blocked):
            self.transfer()
        self.assertEqual(self.remote[self.root], {'cold.enc': b'preserved'})
        self.assertEqual(len(self.sessions), 1)
        argv = self.launch.call_args.args[0]
        self.assertEqual(argv[:3], ['/usr/bin/sftp', '-b', '-'])

    def test_pinned_sessions_read_back_every_file_in_a_new_private_directory(self):
        result = self.transfer()
        self.assertEqual(result, dict(operation='engine-1', artifacts=self.artifacts, complete_recovery=False))
        self.assertEqual(set(self.remote[self.root]), set(self.artifacts))
        self.assertEqual(len(self.sessions), 4)
        self.assertEqual(self.sessions[1:], [self.sessions[1]] * 3)
        for call, item in zip(self.launch.call_args_list[1:], self.artifacts.values(), strict=True):
            self.assertEqual(call.args[0][:4], ['/usr/bin/prlimit', f"--fsize={item['size']}",
                                                '--', '/usr/bin/sftp'])
        self.assertFalse(self.sessions[1].exists())
        for call in self.launch.call_args_list:
            argv = call.args[0]
            self.assertEqual(argv[-1], 'backup@backup.example')
            for option in ('-oIdentityFile=/private/id', '-oPreferredAuthentications=publickey',
                           '-oUserKnownHostsFile=/private/hosts', '-oStrictHostKeyChecking=yes',
                           '-oIdentityAgent=none', '-oForwardAgent=no', '-oIdentitiesOnly=yes',
                           '-oGlobalKnownHostsFile=/dev/null', '-oBatchMode=yes'):
                self.assertIn(option, argv)
            for flag, value in (('-F', '/dev/null'), ('-P', '2222')):
                self.assertEqual(argv[argv.index(flag) + 1], value)
            self.assertTrue(call.kwargs['start_new_session'])
            self.assertNotIn('SSH_AUTH_SOCK', call.kwargs['env'])

    @unittest.skipUnless(os.name == 'posix' and os.geteuid() == 0, 'Linux root fixture')
    def test_oversize_remote_hits_kernel_limit_during_write(self):
        from native_engine_transfer import retrieve_sealed

        def oversized(argv, **kwargs):
            # Keep the actual resource limiter, replace only the network client.
            prefix = argv[:argv.index('/usr/bin/sftp')]
            script = "from pathlib import Path; Path('cold.enc').write_bytes(b'x' * 65536)"
            return self.popen([*prefix, '/usr/bin/python3', '-c', script], **kwargs)

        self.launch.side_effect = oversized
        scratch = self.directory / 'retrieved'
        with self.assertRaises(Blocked):
            retrieve_sealed(scratch, **self.options)
        self.launch.assert_called_once()
        self.assertEqual((scratch / 'cold.enc').stat().st_size, self.artifacts['cold.enc']['size'])

    def test_equal_length_readback_corruption_never_receives_a_receipt(self):
        def damaged(batch, timeout):
            if self.sessions:
                self.remote[self.root]['writable.enc'] = b'X' * self.artifacts['writable.enc']['size']
            self.sftp(batch, timeout)
        self.child.communicate.side_effect = damaged
        with self.assertRaises(Blocked):
            self.transfer()
        self.assertFalse(self.sessions[1].exists())

    def test_bad_evidence_or_unsafe_inputs_never_reach_transport(self):
        for changes in (dict(operation='../base'), dict(operation='a\n!whoami'),
                        dict(user='-F'), dict(host='host:/tmp'), dict(port=True),
                        dict(known_hosts='/key %h'), dict(identity='relative'),
                        dict(artifacts=self.artifacts | {'extra': {}}),
                        dict(artifacts=self.artifacts | {'metadata.enc': {}})):
            with self.subTest(changes=changes), self.assertRaises(Blocked):
                self.transfer(**changes)
        self.artifacts['cold.enc']['size'] += 1
        with self.assertRaises(Blocked):
            self.transfer()
        self.launch.assert_not_called()

    def test_expired_guard_during_upload_kills_group_and_reaps_child(self):
        def guard():
            if self.child.communicate.called:
                raise Blocked('lease lost')
        self.child.communicate.side_effect = subprocess.TimeoutExpired('sftp', 1)
        with patch.object(os, 'killpg', create=True) as kill:
            with self.assertRaisesRegex(Blocked, 'lease lost'):
                self.transfer(guard=guard)
            kill.assert_called_once_with(self.child.pid, 9)
            self.child.wait.assert_called_once()
            self.launch.assert_called_once()

    def test_deadline_bounds_stalled_transport_even_while_guard_is_valid(self):
        ticks = [0]
        def stall(batch, timeout):
            ticks[0] += 1
            if ticks[0] > 4:
                self.fail('unbounded wait')
            raise subprocess.TimeoutExpired('sftp', timeout)
        self.child.communicate.side_effect = stall
        with patch('time.monotonic', side_effect=lambda: ticks[0]), patch.object(os, 'killpg', create=True) as kill:
            with self.assertRaises(Blocked):
                self.transfer(timeout=2)
            kill.assert_called_once_with(self.child.pid, 9)
            self.child.wait.assert_called_once()
