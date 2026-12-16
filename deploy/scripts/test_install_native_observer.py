"""Offline installer contract. No system accounts, real keys or remote peers."""
import base64
import contextlib
import io
import os
from pathlib import Path
import runpy
import stat
from subprocess import CompletedProcess
import tempfile
import unittest
from unittest.mock import patch


def public(byte):
    return 'ssh-ed25519 ' + base64.b64encode(
        b'\0\0\0\x0bssh-ed25519\0\0\0 ' + byte * 32).decode()


class Installation(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.stage = Path(directory.name)
        self.home = self.stage / 'sabalan-observer'
        script = self.stage / 'install-native-observer.py'
        script.write_bytes(Path(__file__).with_name(script.name).read_bytes())
        self.main = runpy.run_path(str(script))['main']
        self.main.__globals__['HOME'] = self.home
        self.main.__globals__['RELEASE'] = self.stage / 'os-release'
        (self.stage / 'os-release').write_text('ID=ubuntu\nVERSION_ID="24.04"\n')
        self.client = ['client', '--observer-ip', '8.8.8.8', '--host-key', public(b'h')]
        real_lstat = Path.lstat

        def metadata(path):
            original = list(real_lstat(path))
            original[0] = stat.S_IFMT(original[0]) | 0o700
            original[4:6] = [0, 0]
            return os.stat_result(original)

        for mock in (patch.object(Path, 'lstat', metadata), patch('os.geteuid', create=True, return_value=0),
                     patch('subprocess.run', side_effect=self.command)):
            mock.start()
            self.addCleanup(mock.stop)

    def server(self):
        (self.stage / 'os-release').write_text('ID=ubuntu\nVERSION_ID="22.04"\n')
        args = ['server', '--production-ip', '1.1.1.1', '--ingress-ip', '9.9.9.9',
                '--public-key', public(b'c')]
        for name in ('native_observer.py', 'host_ingress.py', 'engine_fence.py'):
            (self.stage / name).write_bytes(b'abc')
            args.extend(['--sha256', name + '=ba7816bf8f01cfea414140de5dae2223'
                         'b00361a396177a9cb410ff61f20015ad'])
        return args

    def test_server_installs_one_source_bound_forced_key_and_locked_user(self):
        self.main(self.server())
        self.assertEqual((self.home / '.ssh/authorized_keys').read_text(),
                         'restrict,from="1.1.1.1",command="/etc/sabalan-observer/run" '
                         + public(b'c') + '\n')
        self.assertIn('/usr/bin/python3 -IB', (self.home / 'run').read_text())
        self.assertEqual((self.home / 'address').read_text(), '9.9.9.9\n')
        self.assertEqual(self.account[-1], 'observe')
        self.assertIn('!', self.account)
        self.assertIn(str(self.home / 'run'), self.account)

    def test_existing_account_blocks_publication_even_if_home_missing(self):
        self.existing = True
        with self.assertRaises(ValueError):
            self.main(self.server())
        self.assertFalse(self.home.exists())

    def test_refuse_external_key_provider(self):
        self.provider = '/usr/bin/other'
        with self.assertRaises(ValueError):
            self.main(self.server())
        self.assertFalse(self.home.exists())

    def test_refuse_unreviewed_module_or_key_options(self):
        args = self.server()
        (self.stage / 'engine_fence.py').write_bytes(b'different')
        with self.assertRaises(ValueError):
            self.main(args)
        args = self.server()
        args[6] += '\n' + public(b'x')
        with self.assertRaises(ValueError):
            self.main(args)
        self.assertFalse(self.home.exists())

    def command(self, args, **kwargs):
        if args[0] == '/usr/sbin/sshd':
            return CompletedProcess(args, 0, """usepam yes
pubkeyauthentication yes
strictmodes yes
permituserenvironment no
trustedusercakeys none
forcecommand none
authorizedkeysfile .ssh/authorized_keys .ssh/authorized_keys2
authorizedkeyscommand """ + getattr(self, 'provider', 'none'))
        if args[0] == '/usr/bin/getent':
            return CompletedProcess(args,
                                    0 if getattr(self, 'existing', False) else 2)
        if args[0] == '/usr/sbin/useradd':
            self.account = args
            return
        if args[0] == '/usr/bin/ssh-keygen':
            (self.home / 'key').write_text('private')
            (self.home / 'key.pub').write_text(public(b'c') + '\n')
        else:
            self.fail(args)

    def test_client_exports_only_public_identity_and_pins_exact_host(self):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            self.main(self.client)
        self.assertEqual(output.getvalue(), public(b'c') + '\n')
        self.assertEqual((self.home / 'known_hosts').read_text(), '8.8.8.8 ' + public(b'h') + '\n')
        with self.assertRaises(FileExistsError):
            self.main(self.client)


if __name__ == '__main__':
    unittest.main()
