import hashlib
import json
import os
import sys
import tempfile
from pathlib import Path
from native_handoff import QUIET
import subprocess
import unittest
from unittest.mock import patch

from docker_engine_controller import Supervisor
from native_source import DockerSource, InheritedHost
from native_postgres import IMAGE_SHA
from test_host_postgres import SOURCE


class SourceTest(unittest.TestCase):
    def setUp(self):
        self.pin = dict(auth='scram', database='sabalan', databaseOid='12700',
                        operator='admin', imageSha256=IMAGE_SHA, systemIdentifier=SOURCE['system'])
        self.session = (125, '1718000000.123456', 'postgres', SOURCE['system'])
        self.containers = dict(postgres=('a'*64, 'sha256:'+'1'*64),
                               backend=('b'*64, 'sha256:'+'2'*64))
        self.rows = [dict(Id=cid, Image=image, State=dict(Status=status),
                          Config=dict(Labels={'com.docker.compose.project': 'sabalanerp',
                                              'com.docker.compose.service': service},
                                      Env=['APP_COMMIT='+'c'*40, 'DEPLOYMENT_RELEASE_ID=current']))
                     for (service, (cid, image)), status in zip(self.containers.items(), ['running', 'exited'])]
        self.lock = self.enterContext(patch('native_host_packages._lock', return_value=(1, 2)))
        self.source = DockerSource(InheritedHost(), self.pin, self.session, self.containers,
                                   'deploy-test', 'd'*64, 'candidate', 'e'*40,
                                   serving_release='current', serving_commit='c'*40)
        self.run = self.enterContext(patch('subprocess.run', side_effect=self.docker))

    def docker(self, command, **options):
        if 'inspect' in command:
            output = json.dumps(self.rows).encode()
        elif b'UPDATE public.' in options['input']:
            self.assertIn(b"\"releaseId\" = 'candidate'", options['input'])
            self.assertIn(b"\"targetCommit\" = '" + b'e'*40 + b"'", options['input'])
            output = b'1\n'
        elif b'pg_authid' in options['input']:
            output = json.dumps(SOURCE).encode() + b'\n'
        else:
            output = b't\n'
        return subprocess.CompletedProcess(command, 0, output)

    def test_borrows_original_session_without_exposing_lease_token(self):
        with Supervisor(self.source) as supervisor:
            self.assertEqual(supervisor.owner, ((1, 2), self.session, 'deploy-test'))
        self.assertNotIn('d'*64, repr(self.run.call_args_list))
        self.assertTrue(any('sabalan' in call.args[0] for call in self.run.call_args_list))

    def test_drained_source_proves_quiet_and_returns_checked_inventory_digest(self):
        owner = self.source()
        self.assertTrue(self.source.source_quiet(owner, QUIET.format(holder=125)))
        self.assertEqual(self.source.source_inventory(owner, self.pin),
                         hashlib.sha256(json.dumps(SOURCE, sort_keys=True).encode()).hexdigest())

    def test_transient_startup_requires_a_second_fully_quiet_sample(self):
        owner = self.source()
        replies = iter([b'starting\n', b't\n'])

        def docker(command, **options):
            if b'pg_prepared_xacts' in options['input']:
                return subprocess.CompletedProcess(command, 0, next(replies))
            return self.docker(command, **options)

        self.run.side_effect = docker
        self.assertTrue(self.source.source_quiet(owner, QUIET.format(holder=125)))
        self.assertIsNone(next(replies, None))

    def test_persistent_startup_blocks_and_latches_after_one_retry(self):
        owner = self.source()
        replies = iter([b'starting\n', b'starting\n'])

        def docker(command, **options):
            if b'pg_prepared_xacts' in options['input']:
                return subprocess.CompletedProcess(command, 0, next(replies))
            return self.docker(command, **options)

        self.run.side_effect = docker
        with self.assertRaises(RuntimeError):
            self.source.source_quiet(owner, QUIET.format(holder=125))
        self.assertIsNone(next(replies, None))
        with self.assertRaises(RuntimeError):
            self.source()

    def test_rejects_unapproved_query(self):
        owner = self.source()
        with self.assertRaises(RuntimeError):
            self.source.source_quiet(owner, 'SELECT true')

    def test_operation_release_cannot_replace_serving_release(self):
        self.rows[1]['Config']['Env'][1] = 'DEPLOYMENT_RELEASE_ID=candidate'
        with self.assertRaises(RuntimeError):
            self.source()
        self.assertEqual(self.run.call_count, 1)

    def test_operation_commit_cannot_replace_serving_commit(self):
        self.rows[1]['Config']['Env'][0] = 'APP_COMMIT=' + 'e'*40
        with self.assertRaises(RuntimeError):
            self.source()
        self.assertEqual(self.run.call_count, 1)

    def test_release_drift_prevents_renewal_even_if_restored(self):
        env = self.rows[1]['Config']['Env']
        env.append('APP_COMMIT=other')
        with self.assertRaises(RuntimeError):
            self.source()
        env.pop()
        with self.assertRaises(RuntimeError):
            self.source()
        self.assertEqual(self.run.call_count, 1)

    def test_lock_drift_prevents_any_docker_call(self):
        self.lock.return_value = (1, 3)
        with self.assertRaises(RuntimeError):
            self.source()
        self.run.assert_not_called()

    def test_inconclusive_session_after_renewal_permanently_aborts(self):
        self.run.side_effect = [subprocess.CompletedProcess([], 0, output) for output in
                                (json.dumps(self.rows).encode(), b'1\n', b'f\n')]
        for _ in range(2):
            with self.assertRaises(RuntimeError):
                self.source()
        self.assertEqual(self.run.call_count, 3)

@unittest.skipUnless(sys.platform == 'linux' and os.geteuid() == 0, 'Linux root flock proof')
class BorrowedLockTest(unittest.TestCase):
    def test_shell_retains_the_original_flock_after_python_returns(self):
        # Exercise util-linux flock as in deploy.sh. Only redirect the fixed lock pathname.
        child = """
import os
from pathlib import Path
import sys
import native_host_packages
from native_advisory import InheritedHost

def redirect(path):
    if path == '/opt/sabalanerp/.deploy-state/deployment.lock':
        return Path(sys.argv[1])
    return Path(path)

native_host_packages.Path = redirect
host = InheritedHost()
assert host.check() == (os.fstat(9).st_dev, os.fstat(9).st_ino)
assert 'WRITE ' + str(os.getpid()) + ' ' not in Path('/proc/self/fdinfo/9').read_text()
"""
        shell = """
set -eu
exec 9>"$1"
flock -xn 9
"$2" -B -c "$3" "$1"
if flock -xn "$1" true; then exit 1; fi
flock -u 9
flock -xn "$1" true
"""
        with tempfile.TemporaryDirectory() as directory:
            subprocess.run(['/bin/sh', '-c', shell, 'proof', str(Path(directory).resolve() / 'lock'),
                            sys.executable, child], cwd=Path(__file__).parent, check=True, timeout=10)
