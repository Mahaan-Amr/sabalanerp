import json
import os
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

import native_bootstrap_capacity as capacity
import native_owner_bridge
import test_native_owner_bridge as fixtures


def host(required):
    return dict(requiredBytes=required, availableBytes=600000000,
                shortfallBytes=0, surplusBytes=600000000-required)


class CapacityTest(unittest.TestCase):
    def setUp(self):
        fixture = self.fixture = fixtures.OwnerTest()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        fixture.run.side_effect = self.command
        fixture.checkpoint['targetCommit'] = 'c'*40
        self.options = dict(images=fixture.images, serving_release='current', serving_commit='c'*40)
        self.enterContext(patch.dict(os.environ, {}, clear=True))
        self.enterContext(patch.object(capacity, '_ENV_FILE', self))
        self.available = [600000000, 600000000]
        self.mount = '10'
        self.report = dict(mutationAllowed=False, metadataBytes=100, writableBytes=100,
                           reservePercent=5, runtimeBytes=106242048, walBudgetBytes=134217728,
                           ordinary=dict(production=host(1100), backup=host(900)),
                           engineOnly=dict(transferBytesExcluded=100,
                               ordinary=dict(production=host(1000), backup=host(900)),
                               streamed=dict(postgresBytes=134217752,
                                             production=host(504966790), backup=host(252483900))))

    def read_bytes(self):
        return b'DEPLOYMENT_BACKUP_HOST=backup\nDEPLOYMENT_REMOTE_MOUNT_HOST=/mnt/sabalanerp-independent-recovery\n'

    def command(self, command, **options):
        if command[0] == '/usr/bin/node':
            self.assertEqual(options['pass_fds'], (9,))
            self.assertEqual(Path(command[1]).name, 'engine-capacity.mjs')
            data = json.dumps(self.report)
        elif command[0] == '/usr/bin/findmnt':
            data = self.mount + ' sabalan-backup@backup:/checkpoints fuse.sshfs /mnt/sabalanerp-independent-recovery'
        elif '--format=%d' in command:
            data = '1\n1\n1'
        elif command[0] == '/usr/bin/stat':
            data = '\n'.join(f'{v} 1' for v in self.available)
        elif 'info' in command:
            data = '/var/lib/docker overlayfs 29.2.1'
        else:
            return self.fixture.docker(command, **options)
        return subprocess.CompletedProcess(command, 0, (data+'\n').encode())

    def preflight(self, cap=134217752):
        return capacity.preflight(**self.options, backup_host='backup', maximum_bytes=cap)

    def test_idle_forecast_requires_sufficient_streamed_budget(self):
        self.assertRegex(self.preflight().sha256, '^[a-f0-9]{64}$')
        with self.assertRaises(RuntimeError):
            self.preflight(134217753)
        self.report['engineOnly']['streamed']['backup']['requiredBytes'] -= 1
        with self.assertRaises(RuntimeError):
            self.preflight()

    def bound(self):
        proof = self.preflight()
        bridge = native_owner_bridge.capture('deploy-test', 'candidate', 'c'*40, **self.options)
        proof.bind(bridge)
        self.fixture.drain()
        return proof, bridge

    def test_original_bridge_remeasures_both_filesystems_after_drain(self):
        proof, bridge = self.bound()
        with bridge.begin('d'*64) as supervisor:
            digest = proof.evidence(bridge, supervisor, 'both-storage-hosts')
            self.assertRegex(digest, '^[a-f0-9]{64}$')
            self.assertNotEqual(proof.sha256, digest)

    def test_new_commit_and_planned_transfer_denied(self):
        proof = self.preflight()
        with self.assertRaises(RuntimeError):
            proof.bind(self.fixture.capture())
        os.environ['DEPLOYMENT_STORAGE_TRANSFER_PLAN'] = 'candidate'
        with self.assertRaises(RuntimeError):
            self.preflight()

    def test_mount_or_capacity_loss_after_checkpoint_blocks_both_hosts(self):
        for fault in ('mount', 'local', 'backup', 'replacement'):
            with self.subTest(fault=fault):
                self.fixture.rows['1'*64][4] = self.fixture.rows['2'*64][4] = 'running'
                self.mount = '10'
                self.available = [600000000]*2
                replacement = native_owner_bridge.capture('deploy-test', 'candidate', 'c'*40, **self.options)
                proof, bridge = self.bound()
                with bridge.begin('d'*64) as supervisor:
                    if fault == 'mount':
                        self.mount = '11'
                    elif fault == 'replacement':
                        bridge = replacement
                    elif fault == 'local':
                        self.available[0] = 504966790
                    else:
                        self.available[1] = 252483899
                    with self.assertRaises(RuntimeError):
                        proof.evidence(bridge, supervisor, 'both-storage-hosts')
