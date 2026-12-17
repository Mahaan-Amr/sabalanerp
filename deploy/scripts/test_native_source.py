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

class SourceCloseTest(unittest.TestCase):
    def setUp(self):
        from unittest.mock import Mock
        import native_cert_mounts as mounts
        from docker_engine_controller import Journal
        import native_host_install as install
        SourceTest.setUp(self)
        self.closed = False
        self.actions = []
        self.supervisor = self.enterContext(Supervisor(self.source))
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.journal = self.enterContext(Journal(root, 'deploy-test'))
        for phase in mounts.PREFIX[1:] + ['CERT_MOUNTS_STARTED', 'CERT_MOUNTS_VERIFIED',
                                         'INGRESS_CONFIG_STARTED', 'INGRESS_CONFIG_VERIFIED',
                                         'CHECKPOINT_REVERIFIED']:
            pin_hash = hashlib.sha256(json.dumps(self.pin, sort_keys=True).encode()).hexdigest()
            self.journal.record(phase, sha256=pin_hash if phase.startswith('POSTGRES_') else 'a'*64,
                                pid=42, status=0)
        self.enterContext(patch.object(install, '_guard', side_effect=lambda *_: self.history()))
        self.site = Mock()
        self.site.fenced.return_value = 'b'*64
        self.site.remote_checkpoint.return_value = 'a'*64
        self.site.aborted_before_cutover.return_value = True

    def history(self):
        return [json.loads(line) for line in self.journal.path.read_bytes().splitlines()]

    def docker(self, command, **options):
        sql = options['input']
        if b'ALTER DATABASE' in sql:
            self.actions.append((self.history()[-1]['phase'], sql))
            self.closed = b' SET default_transaction_read_only' in sql
        if b'pg_authid' in sql and self.closed and b's.setconfig' not in sql:
            return subprocess.CompletedProcess(command, 0, json.dumps(dict(SOURCE, roles='3'*64)).encode())
        if b'checkpointJson' in sql and b'ALTER DATABASE' not in sql:
            return subprocess.CompletedProcess(command, 0, b't\n')
        return SourceTest.docker(self, command, **options)

    def close(self):
        from native_source_close import close
        return close(self.source._host, self.journal, self.supervisor, self.site, self.pin,
                     'deploy-test', 'd'*64, 'candidate', 'e'*40)

    def test_destination_record_excludes_monitor_until_journal_matches(self):
        import threading
        proof = self.close()
        observed = []
        append = self.journal.record

        def record(*args, **kwargs):
            append(*args, **kwargs)
            def monitor():
                acquired = self.supervisor.lock.acquire(blocking=False)
                observed.append(acquired)
                if acquired:
                    self.supervisor.lock.release()
            thread = threading.Thread(target=monitor)
            thread.start()
            thread.join(2)
        with patch.object(self.journal, 'record', side_effect=record):
            proof._record('DESTINATION_ENABLE_VERIFIED', sha256='c'*64)
        self.assertEqual(observed, [False])
        proof._check()

    def test_expiry_during_last_abort_confirmation_never_sends_reset(self):
        proof = self.close()
        expired = False

        def confirm(*_):
            nonlocal expired
            expired = self.history()[-1]['phase'] == 'SOURCE_RESET_STARTED'
            return True

        def check_time():
            if expired:
                raise RuntimeError('expired')

        self.site.aborted_before_cutover.side_effect = confirm
        with self.assertRaisesRegex(RuntimeError, 'expired'):
            proof.abort(check_time=check_time)
        self.assertTrue(self.closed)
        self.assertEqual(len(self.actions), 1)
        self.assertEqual(self.history()[-1]['phase'], 'CONTROLLED_RECOVERY')

    def test_expiry_in_final_quiet_probe_never_sends_reset(self):
        proof = self.close()
        expired = False

        def delayed_probe(command, **options):
            nonlocal expired
            if (b'WITH peers' in options['input']
                    and self.history()[-1]['phase'] == 'SOURCE_RESET_STARTED'):
                expired = True
            return self.docker(command, **options)

        def check_time():
            if expired:
                raise RuntimeError('expired')

        self.run.side_effect = delayed_probe
        with self.assertRaisesRegex(RuntimeError, 'expired'):
            proof.abort(check_time=check_time)
        self.assertTrue(self.closed)
        self.assertEqual(len(self.actions), 1)
        self.assertEqual(self.history()[-1]['phase'], 'CONTROLLED_RECOVERY')

    def test_scoped_close_then_proven_abort_restores_original_inventory(self):
        proof = self.close()
        self.assertTrue(self.closed)
        self.assertEqual(self.history()[-1]['phase'], 'SOURCE_CLOSE_VERIFIED')
        proof.abort()
        self.assertFalse(self.closed)
        self.assertEqual(self.history()[-1]['phase'], 'SOURCE_RESET_VERIFIED')
        self.assertEqual([phase for phase, _ in self.actions], ['SOURCE_CLOSE_STARTED', 'SOURCE_RESET_STARTED'])
        for (_, sql), action in zip(self.actions, (b'SET default_transaction_read_only = on', b'RESET default_transaction_read_only')):
            self.assertIn(b'ALTER DATABASE "sabalan" '+action, sql)
            for term in (b'BEGIN READ WRITE', b'FOR UPDATE NOWAIT', b'REMOTE_CHECKPOINT_VERIFIED',
                         b'pg_db_role_setting', b'pg_prepared_xacts', b'pg_advisory_lock', b'rolsuper'):
                self.assertIn(term, sql)
        with self.assertRaises(RuntimeError):
            proof.abort()
        self.assertEqual(len(self.actions), 2)

    def test_checkpoint_drift_during_capture_stops_overlap_and_latches_recovery(self):
        from native_handoff import overlap
        proof = self.close()
        self.site.source_quiet.side_effect = self.source.source_quiet
        self.site.source_inventory.side_effect = self.source.source_inventory

        def changed(command, **options):
            sql = options["input"]
            if b'checkpointJson' in sql:
                for term in (b'REMOTE_CHECKPOINT_VERIFIED', b'a'*64, b'pg_advisory_lock',
                             hashlib.sha256(b'd'*64).hexdigest().encode(), b'leaseExpiresAt'):
                    self.assertIn(term, sql)
                self.assertNotIn(b'walsender', sql)
                return subprocess.CompletedProcess(command, 0, b'f\n')
            return self.docker(command, **options)

        def capture(owner, checkpoint, check):
            self.run.side_effect = changed
            check()
            return 'c'*64

        self.site.capture.side_effect = capture
        with self.assertRaises(RuntimeError), overlap(
                self.source._host, self.supervisor, self.site, self.pin,
                'deploy-test', 'd'*64, 'candidate', 'e'*40, closure=proof):
            self.fail('unexpected handoff')
        self.site.capture.assert_called_once()
        self.site.verify_backup.assert_not_called()
        self.run.side_effect = self.docker
        with self.assertRaises(RuntimeError):
            proof.abort()
        self.assertTrue(self.closed)
        self.assertEqual(self.history()[-1]['phase'], 'CONTROLLED_RECOVERY')
        self.assertTrue(self.history()[-1]['unresolved'])

    def test_overlap_refuses_changed_checkpoint_before_capture(self):
        from native_handoff import overlap
        proof = self.close()
        self.site.source_quiet.side_effect = self.source.source_quiet
        self.site.source_inventory.side_effect = self.source.source_inventory
        self.site.remote_checkpoint.return_value = 'f'*64
        with self.assertRaises(RuntimeError), overlap(
                self.source._host, self.supervisor, self.site, self.pin,
                'deploy-test', 'd'*64, 'candidate', 'e'*40, closure=proof):
            pass
        self.site.capture.assert_not_called()
        self.assertEqual(self.site.remote_checkpoint.call_count, 2)
        self.assertTrue(self.closed)

    def test_transient_probe_gets_one_strict_resample_before_each_change(self):
        observations = []
        def probe(command, **options):
            sql = options["input"]
            if b"checkpointJson" in sql and b"ALTER DATABASE" not in sql:
                observations.append(b"'starting'" in sql)
                if observations[-1]:
                    self.assertIn(b'walsender', sql)
                    return subprocess.CompletedProcess(command, 0, b'starting\n')
            return self.docker(command, **options)
        self.run.side_effect = probe
        with patch("native_source.time.sleep"):
            self.close().abort()
        self.assertEqual(observations, [True, False]*7)
        self.assertEqual(len(self.actions), 2)

    def test_uncertain_close_is_never_retried(self):
        def lost_reply(command, **options):
            result = self.docker(command, **options)
            if b'ALTER DATABASE' in options['input']:
                raise TimeoutError
            return result

        self.run.side_effect = lost_reply
        with self.assertRaises(TimeoutError):
            self.close()
        self.assertTrue(self.closed)
        self.assertEqual(len(self.actions), 1)
        self.assertEqual(self.history()[-1]['phase'], 'CONTROLLED_RECOVERY')

    def test_explicit_setting_or_peer_blocks_mutation(self):
        def reject(command, **options):
            if b'pg_db_role_setting' in options['input'] and b'pg_authid' not in options['input']:
                return subprocess.CompletedProcess(command, 0, b'f\n')
            return self.docker(command, **options)
        self.run.side_effect = reject
        with self.assertRaises(RuntimeError):
            self.close()
        self.assertEqual(self.actions, [])
        self.assertEqual(self.history()[-1]['phase'], 'CONTROLLED_RECOVERY')

    def test_prechange_checkpoint_mismatch_preserves_defaults(self):
        self.site.remote_checkpoint.return_value = 'f'*64
        with self.assertRaises(RuntimeError):
            self.close()
        self.assertEqual(self.actions, [])

    def test_fence_loss_during_reverification_blocks_mutation(self):
        def reverify(*args):
            self.site.fenced.return_value = 'f'*64
            return 'a'*64
        self.site.remote_checkpoint.side_effect = reverify
        with self.assertRaises(RuntimeError):
            self.close()
        self.assertEqual(self.actions, [])

    def test_proof_cannot_reset_after_transition(self):
        proof = self.close()
        self.journal.record('SWITCH_INTENT')
        with self.assertRaises(RuntimeError):
            proof.abort()
        self.assertTrue(self.closed)
        self.assertEqual(len(self.actions), 1)

    def test_without_verified_abort_source_stays_closed(self):
        proof = self.close()
        self.site.aborted_before_cutover.return_value = False
        with self.assertRaises(RuntimeError):
            proof.abort()
        self.assertTrue(self.closed)
        self.assertEqual(self.history()[-1]['phase'], 'CONTROLLED_RECOVERY')

    def test_source_pins_must_remain_exact_through_reset(self):
        proof = self.close()
        replacement = ('f'*64, self.containers['postgres'][1])
        self.source._containers['postgres'] = replacement
        self.rows[0]['Id'] = replacement[0]
        with self.assertRaises(RuntimeError):
            proof.abort()
        self.assertTrue(self.closed)

    def test_consumed_proof_cannot_reenter_overlap(self):
        from native_handoff import overlap
        proof = self.close()
        self.site.source_quiet.side_effect = self.source.source_quiet
        self.site.source_inventory.side_effect = self.source.source_inventory
        self.site.capture.side_effect = RuntimeError('copy failed')
        for _ in range(2):
            with self.assertRaises(RuntimeError), overlap(
                    self.source._host, self.supervisor, self.site, self.pin,
                    'deploy-test', 'd'*64, 'candidate', 'e'*40, closure=proof):
                pass
        self.site.capture.assert_called_once()

    def test_unrelated_inventory_drift_prevents_verified_close(self):
        def drift(command, **options):
            if self.closed and b'pg_authid' in options['input']:
                changed = dict(SOURCE, ownership='4'*64)
                return subprocess.CompletedProcess(command, 0, json.dumps(changed).encode())
            return self.docker(command, **options)
        self.run.side_effect = drift
        with self.assertRaises(RuntimeError):
            self.close()
        self.assertTrue(self.closed)
        self.assertEqual(self.history()[-1]['phase'], 'CONTROLLED_RECOVERY')
