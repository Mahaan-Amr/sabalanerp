import os
from pathlib import Path

import unittest
from unittest.mock import patch, Mock

from docker_engine_controller import HostOwner
import native_postgres as pg
from native_advisory import NativeAdvisory


class AdvisoryTest(unittest.TestCase):
    def setUp(self):
        self.host = Mock(spec=HostOwner, fd=7)
        self.host.check.return_value = (1, 2)
        self.lock = self.enterContext(patch.object(Path, 'read_text', return_value=
            f"lock:\t1: FLOCK ADVISORY WRITE {os.getpid()} 00:01:2 0 EOF\n"))
        self.pin = dict(auth='scram', database='qa', databaseOid='12345',
                        operator='admin', peerRole='admin',
                        systemIdentifier='7373737373737373737', imageSha256=pg.IMAGE_SHA)
        self.enterContext(patch.object(pg, 'preflight', return_value=(self.pin, 3, 4)))
        self.enterContext(patch.object(pg, 'process', return_value=(55, '123')))
        self.owner = NativeAdvisory(self.host, 'deploy-test')

    def server(self, replies):
        import threading

        def start(command, stdin, stdout, env, **kwargs):
            self.assertIn('dbname=postgres require_auth=scram-sha-256 passfile=/etc/sabalan-postgres/pgpass',
                          command)
            self.assertEqual(env['PGAPPNAME'], 'sabalan-lock-deploy-test')
            self.assertNotIn('PGPASSWORD', env)
            peer = stdin.dup()
            self.addCleanup(peer.close)

            def respond():
                try:
                    for reply in replies:
                        if not peer.recv(4096):
                            return
                        peer.sendall(reply + b'\n')
                finally:
                    peer.close()
            thread = threading.Thread(target=respond)
            thread.start()
            self.addCleanup(thread.join, 1)
            self.client = Mock(**{'poll.return_value': None, 'wait.return_value': 0})
            return self.client
        self.enterContext(patch('subprocess.Popen', side_effect=start))

    row = b'125|1718000000.123456|postgres|7373737373737373737|t'

    def test_persistent_session_across_checks(self):
        self.server([self.row] * 4)
        with self.owner as owner:
            self.assertEqual(owner.check(), (125, '1718000000.123456', 'postgres', '7373737373737373737'))

    def test_loss_permanently_disqualifies_owner(self):
        for drift in (self.row.replace(b'125', b'126'), self.row.replace(b'123456', b'123457'),
                      self.row.replace(b'|t', b'|f'), self.row.replace(b'737', b'738'), b''):
            with self.subTest(drift=drift):
                self.server([self.row, self.row, drift, self.row])
                lease = NativeAdvisory(self.host, 'deploy-test')
                with self.assertRaises(RuntimeError), lease as owner:
                    with self.assertRaises(RuntimeError):
                        owner.check()
                    owner.check()
                with self.assertRaises(RuntimeError), lease:
                    self.fail('reacquired after loss')

    def test_denies_peer_and_oversize_application_names_before_connecting(self):
        for auth, operation in [('peer', 'deploy-test'), ('scram', 'x'*51), ('scram', "x'")]:
            self.pin['auth'] = auth
            with self.subTest(operation=operation), patch('subprocess.Popen') as launch:
                with self.assertRaises(RuntimeError), NativeAdvisory(self.host, operation):
                    self.fail('unexpected admission')
                launch.assert_not_called()

    def test_refuses_contention_and_reaps_client(self):
        self.server([self.row.replace(b'|t', b'|f')])
        with self.assertRaises(RuntimeError), self.owner:
            self.fail('unexpected admission')
        self.client.wait.assert_called_once_with(timeout=2)

    def test_refuses_unconfirmed_shutdown_and_kills_only_its_client(self):
        import subprocess
        self.server([self.row] * 3)
        with self.assertRaises(RuntimeError), self.owner:
            self.client.wait.side_effect = [subprocess.TimeoutExpired('psql', 2)] * 2
        self.client.kill.assert_called_once()

    def test_release_of_host_lock_invalidates_even_a_healthy_database_owner(self):
        self.server([self.row] * 4)
        with self.assertRaises(RuntimeError), self.owner as owner:
            self.lock.return_value = ''
            owner.check()
            self.fail('accepted lost host ownership')

    def test_requires_existing_exclusive_host_lock(self):
        self.lock.return_value = ''
        with self.assertRaises(RuntimeError), self.owner:
            self.fail('accepted unlocked file')


if __name__ == '__main__':
    unittest.main()
