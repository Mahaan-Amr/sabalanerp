import hashlib
import json
import subprocess
import unittest
from unittest.mock import patch

import native_owner_bridge as bridge


class OwnerTest(unittest.TestCase):
    def setUp(self):
        self.rows = {}
        self.images = {}
        for i, name in enumerate(('backend', 'frontend', 'postgres', 'nginx', 'inquiry', 'clamav')):
            cid = str(i+1)*64
            image = 'sha256:'+str(i)*64
            if i < 4:
                self.images[name] = image
            env = {'backend': ['DEPLOYMENT_APPLICATION_TOPOLOGY=erp-only',
                               'DEPLOYMENT_RELEASE_ID=current', 'APP_COMMIT='+'c'*40],
                   'postgres': ['POSTGRES_USER=admin', 'POSTGRES_DB=sabalan']}.get(name, [])
            self.rows[cid] = [cid, image, 'sabalanerp', name, 'running' if i < 4 else 'exited',
                              'healthy' if i < 4 else '', 'birth', *env]
        self.enterContext(patch('native_host_packages._lock', return_value=(1, 2)))
        self.password = 'test-password'
        self.session = '125|1718000000.123456'
        self.checkpoint = dict(id='deploy-test', deploymentId='deploy-test', releaseId='candidate',
                               targetCommit='e'*40, rollbackReleaseSet=self.images.copy(),
                               sourceDatabase=dict(name='sabalan', oid='16384',
                                                   systemIdentifier='7299123456789012345'))
        self.run = self.enterContext(patch('subprocess.run', side_effect=self.docker))

    def docker(self, command, **options):
        self.assertEqual(command[:2], ['/usr/bin/docker', '--host=unix:///var/run/docker.sock'])
        if 'ps' in command:
            data = '\n'.join(self.rows)
        elif 'inspect' in command and '--format' not in command:
            data = json.dumps([dict(Id=cid, Image=row[1], State=dict(Status=row[4]),
                                    Config=dict(Labels={'com.docker.compose.project': row[2],
                                                        'com.docker.compose.service': row[3]}, Env=row[7:]))
                               for cid in command if cid in self.rows for row in [self.rows[cid]]])
        elif 'inspect' in command and 'POSTGRES_PASSWORD' in str(command):
            data = json.dumps(self.password)
        elif 'inspect' in command:
            data = '\n'.join(json.dumps(self.rows[cid]) for cid in command if cid in self.rows)
        else:
            self.assertIn('psql', command)
            self.assertIn('/var/run/postgresql', command)
            sql = options['input']
            if b'rolpassword' in sql:
                data = ('SCRAM-SHA-256$4096:MDEyMzQ1Njc4OWFiY2RlZg==$'
                        'XsoIrEz3gOmu+XcvpRftNyw7YjWgMXEz5g8RraEbTnA=:DTFCY+oAenPTZMp1/UJOFpa3b3zkRTB749eMDPNiFV0=')
            elif b'PgSleep' in sql:
                self.assertIn(b'SABALAN_DEPLOYMENT_LOCK_deploy-test', sql)
                if self.session.encode().split(b'|')[1] not in sql:
                    data = 'f'
                elif b'UPDATE public.' in sql:
                    data = '1'
                elif b'checkpointJson' in sql:
                    self.assertIn(b'REMOTE_CHECKPOINT_VERIFIED', sql)
                    valid_digest = hashlib.sha256(b'd'*64).hexdigest().encode()
                    if valid_digest not in sql:
                        return subprocess.CompletedProcess(command, 0, b'')
                    data = json.dumps(self.checkpoint)
                else:
                    data = 't'
            elif b'pg_stat_activity' in sql:
                data = self.session
            else:
                data = '7299123456789012345|16384|admin|sabalan'
        return subprocess.CompletedProcess(command, 0, (data+'\n').encode())

    def test_inventory_reads_only_public_fields_before_ownership(self):
        pin, containers = bridge.probe(self.images, 'current', 'c'*40)
        self.assertEqual(pin['databaseOid'], '16384')
        self.assertEqual(containers['backend'], ('1'*64, self.images['backend']))
        self.assertEqual(len(containers), 6)
        for forbidden in ('POSTGRES_PASSWORD', 'rolpassword', 'UPDATE ', 'pg_advisory_lock'):
            self.assertNotIn(forbidden, repr(self.run.call_args_list))

    def capture(self):
        return bridge.capture('deploy-test', 'candidate', 'e'*40, images=self.images,
                              serving_release='current', serving_commit='c'*40)

    def drain(self):
        for cid in ('1'*64, '2'*64):
            self.rows[cid][4] = 'exited'

    def test_only_original_sleeper_and_serving_set_can_enter_supervision(self):
        owner = self.capture()
        self.drain()
        with owner.begin('d'*64) as supervisor:
            self.assertTrue(supervisor.thread.is_alive())
            self.assertEqual(supervisor.owner, ((1, 2), (125, '1718000000.123456', 'postgres',
                                                        '7299123456789012345'), 'deploy-test'))
            self.assertEqual(owner.password, b'test-password')
        self.assertNotIn(self.password, repr(self.run.call_args_list))
        self.assertNotIn('d'*64, repr(self.run.call_args_list))
        with self.assertRaises(RuntimeError):
            with owner.begin('d'*64):
                self.fail()

    def test_checkpoint_replacement_before_readback_is_blocked(self):
        from native_checkpoint import Checkpoint
        owner = self.capture()
        self.drain()
        with owner.begin('d'*64) as supervisor:
            proof = Checkpoint(supervisor, 'backup')
            self.checkpoint['checksum'] = 'f'*64
            with self.assertRaises(RuntimeError):
                proof.remote_checkpoint(supervisor.owner, 'candidate', 'e'*40, '1'*64, supervisor.check)

    def test_reused_pid_cannot_replace_the_original_session(self):
        owner = self.capture()
        self.drain()
        self.session = '125|1718000000.123457'
        self.refuse(owner)

    def refuse(self, owner):
        with self.assertRaises(RuntimeError):
            with owner.begin('d'*64):
                self.fail()
        self.assertNotIn('UPDATE public.', repr(self.run.call_args_list))

    def test_wrong_token_blocks_password_and_verifier_reads(self):
        owner = self.capture()
        self.drain()
        with self.assertRaises(RuntimeError):
            with owner.begin('a'*64):
                self.fail()
        calls = repr(self.run.call_args_list)
        self.assertIn('checkpointJson', calls)
        for forbidden in ('POSTGRES_PASSWORD', 'rolpassword', 'UPDATE public.'):
            self.assertNotIn(forbidden, calls)

    def test_wrong_password_is_never_sent_to_the_server(self):
        owner = self.capture()
        self.drain()
        self.password = 'invalid-secret'
        self.refuse(owner)
        self.assertNotIn(self.password, repr(self.run.call_args_list))

    def test_other_rollback_edge_image_is_not_the_serving_set(self):
        owner = self.capture()
        self.drain()
        self.checkpoint['rollbackReleaseSet']['nginx'] = 'sha256:'+'f'*64
        self.refuse(owner)
        for forbidden in ('POSTGRES_PASSWORD', 'rolpassword'):
            self.assertNotIn(forbidden, repr(self.run.call_args_list))

    def test_restarted_backend_even_if_exited_again_is_not_the_original_drain(self):
        owner = self.capture()
        self.drain()
        self.rows['1'*64][6] = 'new birth'
        self.refuse(owner)

    def test_legacy_or_unhealthy_services_block_discovery(self):
        for cid, index, changed in [('1'*64, 7, 'DEPLOYMENT_APPLICATION_TOPOLOGY=legacy-inquiry'),
                                    ('3'*64, 5, 'unhealthy'), ('5'*64, 4, 'running'),
                                    ('6'*64, 4, 'running'), ('2'*64, 1, 'sha256:'+'f'*64)]:
            with self.subTest(cid=cid):
                old = self.rows[cid][index]
                self.rows[cid][index] = changed
                with self.assertRaises(RuntimeError):
                    self.capture()
                self.rows[cid][index] = old
