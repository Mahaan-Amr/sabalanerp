"""Loop back the SSH boundary with temporary ciphertext and an ephemeral key."""
import json
from unittest import TestCase
from unittest.mock import patch

from docker_engine_controller import Blocked
from native_engine_overlay import _sha
from native_engine_verifier import answer, verify_remote


class VerifierTest(TestCase):
    def setUp(self):
        from test_native_engine_bundle import BundleTest
        BundleTest.setUpClass()
        fixture = BundleTest()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        receipt = fixture.seal()
        self.request = dict(**fixture.options, receipt=receipt, challenge='c' * 64)
        self.endpoint = dict(host='backup', user='verify', port=22, identity='/id', known_hosts='/pins')
        self.root = fixture.directory
        self.directory = self.root / 'pair-1'
        self.directory.mkdir()
        for name in receipt['artifacts']:
            (self.root / name).rename(self.directory / name)
        self.key = fixture.private
        self.metadata = dict(**fixture.inputs, complete_recovery=False,
                             artifacts={k: v for k, v in receipt['artifacts'].items() if k != 'metadata.enc'})
        self.ssh = self.enterContext(patch('native_engine_verifier.subprocess.Popen'))
        self.ssh.return_value.returncode = 0
        self.ssh.return_value.communicate.side_effect = self.exchange

    def exchange(self, data, timeout):
        self.assertNotIn(b'private-volume', data)
        self.assertNotIn(b'/id', data)
        self.reply = answer(data, root=self.root, private_pem=self.key, guard=lambda: None)
        self.ssh.call_args.kwargs['stdout'].write(self.reply)

    def test_pinned_channel_proves_both_archives(self):
        actual = verify_remote(**self.request, **self.endpoint)
        self.assertEqual(actual, _sha(['c' * 64, 'pair-1', self.request['pin'], self.metadata]))
        argv, = self.ssh.call_args.args
        self.assertEqual(argv[-2:], ['verify@backup', 'verify-engine-v1'])
        self.assertIn('-oStrictHostKeyChecking=yes', argv)

    def test_replayed_or_malformed_reply_blocks(self):
        verify_remote(**self.request, **self.endpoint)
        for reply in (self.reply, b'{}', b'not-json'):
            self.ssh.return_value.communicate.side_effect = lambda *a, **kw: (
                self.ssh.call_args.kwargs['stdout'].write(reply))
            with self.assertRaises(Blocked):
                verify_remote(**self.request, **self.endpoint)

    def test_caller_cannot_supply_extra_receipt_fields_or_invalid_challenge(self):
        for changes in (dict(receipt=dict(self.request['receipt'], path='/other')),
                        dict(challenge='bad'), dict(pin='bad')):
            with self.assertRaises(Blocked):
                verify_remote(**{**self.request, **changes}, **self.endpoint)
            self.ssh.assert_not_called()

    def test_backup_rejects_modified_ciphertext(self):
        path = self.directory / 'cold.enc'
        path.write_bytes(path.read_bytes() + b'x')
        with self.assertRaises(Blocked):
            verify_remote(**self.request, **self.endpoint)

    def test_response_digest_covers_proof(self):
        def changed(data, timeout):
            reply = answer(data, root=self.root, private_pem=self.key, guard=lambda: None)
            proof = json.loads(reply)['proof'].encode()
            self.ssh.call_args.kwargs['stdout'].write(reply.replace(proof, b'0' * 64))
        self.ssh.return_value.communicate.side_effect = changed
        with self.assertRaises(Blocked):
            verify_remote(**self.request, **self.endpoint)

    def test_forced_command_rejects_other_commands_without_output(self):
        from io import BytesIO
        from native_engine_verifier import forced_command
        with patch.dict('os.environ', SSH_ORIGINAL_COMMAND='verify-engine-v1 extra'), (
                patch('native_engine_verifier.sys.stdout')) as out:
            out.buffer = BytesIO()
            with self.assertRaises(SystemExit) as failure:
                forced_command(root=self.root, private_pem=self.key, guard=lambda: None)
            self.assertEqual(failure.exception.code, 1)
            self.assertEqual(out.buffer.getvalue(), b'')
