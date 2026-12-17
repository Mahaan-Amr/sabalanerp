import subprocess
import unittest
from unittest.mock import patch

from docker_engine_controller import Supervisor
from native_lease import NativeLease
import test_native_advisory as advisory


class LeaseTest(unittest.TestCase):
    # Exercise a real NativeAdvisory talking to a synthetic psql peer.
    setUp = advisory.AdvisoryTest.setUp
    server = advisory.AdvisoryTest.server
    row = advisory.AdvisoryTest.row

    def test_supervisor_renews_on_application_database_without_disclosing_token(self):
        self.server([self.row] * 5)
        token = 'b' * 64
        with self.owner as owner, patch('subprocess.run') as run:
            run.return_value = subprocess.CompletedProcess([], 0, b'1\n')
            renew = NativeLease(owner, 'deploy-test', token, 'release', 'c' * 40)
            with Supervisor(renew) as supervisor:
                self.assertEqual(supervisor.owner, ((1, 2), owner.session, 'deploy-test'))
            self.assertNotIn(token, repr(run.call_args))
            self.assertIn('dbname=qa require_auth=scram-sha-256 passfile=/etc/sabalan-postgres/pgpass',
                          run.call_args.args[0])
            self.assertLessEqual(run.call_args.kwargs['timeout'], 10)

    def test_only_closed_source_gets_physical_copy_window(self):
        self.server([self.row] * 5)
        with self.owner as owner:
            lease = NativeLease(owner, 'deploy-test', 'a'*64, 'release', 'c'*40)
            _, session, pin = owner.binding('deploy-test')
            source = lease._sql.renewal(pin, session, sleeping=True)
            self.assertIn("l.phase = 'REMOTE_CHECKPOINT_VERIFIED' AND current_setting('default_transaction_read_only') = 'on' THEN interval '300 seconds'", source)
            self.assertNotIn("300 seconds", lease._sql.renewal(pin, session))
            self.assertIn('l."leaseExpiresAt" >', source)

    def test_inconclusive_renewal_permanently_stops_heartbeats(self):
        for status, data in [(0, b''), (1, b'1\n'), (0, b'1\n1\n')]:
            with self.subTest(status=status, data=data):
                self.server([self.row] * 5)
                with advisory.NativeAdvisory(self.host, 'deploy-test') as owner, patch('subprocess.run') as run:
                    run.return_value = subprocess.CompletedProcess([], status, data)
                    renew = NativeLease(owner, 'deploy-test', 'a'*64, 'release', 'c'*40)
                    for _ in range(2):
                        with self.assertRaises(RuntimeError):
                            renew()
                    self.assertEqual(run.call_count, 1)

    def test_refuses_a_different_operation_before_opening_application_connection(self):
        self.server([self.row] * 3)
        with self.owner as owner, patch('subprocess.run') as run:
            with self.assertRaises(RuntimeError):
                NativeLease(owner, 'deploy-other', 'a'*64, 'release', 'c'*40)()
            run.assert_not_called()

    def test_session_loss_during_write_invalidates_success(self):
        self.server([self.row] * 3 + [self.row.replace(b'125', b'126')])
        with self.assertRaisesRegex(RuntimeError, 'native lease renewal unproven'), self.owner as owner:
            with patch('subprocess.run', return_value=subprocess.CompletedProcess([], 0, b'1\n')):
                NativeLease(owner, 'deploy-test', 'a'*64, 'release', 'c'*40)()
                self.fail('accepted a replacement holder')
