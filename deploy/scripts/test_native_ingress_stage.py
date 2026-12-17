import hashlib
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import unittest

SOURCE = Path(__file__).resolve().parents[1] / 'host-ingress'


class Config(unittest.TestCase):
    def test_only_dedicated_edge_is_loaded(self):
        main = (SOURCE / 'nginx.conf').read_text()
        self.assertEqual(main.count('include '), 1)
        for directive in ('include /etc/sabalan-ingress/edge.conf;', 'pid /run/nginx.pid;',
                          'user www-data;', 'access_log off;', 'error_log stderr emerg;',
                          'proxy_buffering off;', 'proxy_request_buffering off;'):
            self.assertIn(directive, main)


@unittest.skipUnless(hasattr(os, 'geteuid') and os.geteuid() == 0, 'Linux root fixture')
class Stage(unittest.TestCase):
    def setUp(self):
        from native_ingress_stage import stage
        self.stage = stage
        fixture = tempfile.TemporaryDirectory(dir='/root')
        self.addCleanup(fixture.cleanup)
        self.root = Path(fixture.name)
        self.dest = self.root / 'stage'

    def test_only_fenced_files_are_staged(self):
        evidence = self.stage(self.dest, 'prepare-26')
        self.assertEqual(stat.S_IMODE(self.dest.stat().st_mode), 0o700)
        files = {f.name: f.read_bytes() for f in self.dest.iterdir()}
        self.assertEqual(set(files), {'policy.inc', 'edge.conf', 'nginx.conf'})
        self.assertEqual(evidence, {n: hashlib.sha256(b).hexdigest() for n, b in files.items()})
        for name in files:
            info = (self.dest / name).stat()
            self.assertEqual((info.st_uid, info.st_gid, stat.S_IMODE(info.st_mode)), (0, 0, 0o600))
        self.assertRegex(files['policy.inc'], rb'^add_header X-Sabalan-Fence prepare-26 always;\n'
                         rb'add_header X-Sabalan-Instance [0-9a-f]{32} always;\n'
                         rb'add_header Cache-Control no-store always;\nreturn 503;\n\Z')

    def test_source_drift_blocks_before_creation(self):
        from docker_engine_controller import Blocked
        source = self.root / 'input'
        source.mkdir()
        for changed in ('nginx.conf', 'edge.conf', 'normal.inc'):
            with self.subTest(changed=changed):
                for name in ('nginx.conf', 'edge.conf', 'normal.inc'):
                    shutil.copyfile(SOURCE / name, source / name)
                with (source / changed).open('ab') as stream:
                    stream.write(b'include /tmp/other;\n')
                with self.assertRaises(Blocked):
                    self.stage(self.dest, 'prepare', source=source)
                self.assertFalse(self.dest.exists())

    def test_requires_fresh_destination_under_private_root_control(self):
        from docker_engine_controller import Blocked
        self.root.chmod(0o755)
        with self.assertRaises(Blocked):
            self.stage(self.dest, 'prepare')
        self.root.chmod(0o700)
        link = self.root / 'redirect'
        link.symlink_to(self.root)
        with self.assertRaises(Blocked):
            self.stage(link / 'stage', 'prepare')
        with self.assertRaises(ValueError):
            self.stage(self.dest, 'bad;')
        self.stage(self.dest, 'prepare')
        original = (self.dest / 'policy.inc').read_bytes()
        with self.assertRaises(FileExistsError):
            self.stage(self.dest, 'second')
        self.assertEqual(original, (self.dest / 'policy.inc').read_bytes())

    @unittest.skipUnless(os.environ.get('NGINX_BIN'), 'set NGINX_BIN to Noble nginx')
    def test_noble_dump_changes_only_by_policy_bytes(self):
        self.stage(self.dest, 'prepare')
        subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
                        '-subj', '/CN=sabalanerp.com', '-days', '1',
                        '-keyout', 'privkey.pem', '-out', 'fullchain.pem'],
                       cwd=self.root, check=True, capture_output=True)
        for name in ('nginx.conf', 'edge.conf'):
            path = self.dest / name
            text = path.read_text().replace('/etc/sabalan-ingress', str(self.dest))
            text = text.replace('/etc/letsencrypt/live/sabalanerp.com', str(self.root))
            text = text.replace('/run/nginx.pid', str(self.root / 'nginx.pid'))
            temps = ('client_body', 'proxy', 'fastcgi', 'uwsgi', 'scgi')
            path.write_text(text.replace('http {\n', 'http {\n' + ''.join(
                f'    {key}_temp_path {self.root}/{key};\n' for key in temps)))

        def dump():
            return subprocess.run([os.environ['NGINX_BIN'], '-T', '-e', 'stderr',
                                   '-c', self.dest / 'nginx.conf', '-g',
                                   'daemon on; master_process on;'],
                                  check=True, stdout=subprocess.PIPE).stdout

        policy = self.dest / 'policy.inc'
        fence = policy.read_bytes()
        fenced = dump()
        self.assertEqual(fenced.count(b'# configuration file '), 3)
        self.assertEqual(fenced.count(f'# configuration file {policy}:\n'.encode() + fence), 1)
        normal = (SOURCE / 'normal.inc').read_bytes()
        policy.write_bytes(normal)
        self.assertEqual(dump(), fenced.replace(fence, normal))
