from io import BytesIO
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

import erp_sms_stage_channel as primary
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
try:
    import erp_sms_workstation_owner as workstation
finally:
    sys.path.pop(0)


class Transfer(unittest.TestCase):
    def test_fragmented_input_and_exact_length(self):
        for size in (1, 200, 4096):
            with self.subTest(size=size):
                data = bytearray(b'x' * size)
                pipe = BytesIO()
                workstation._send_pc03(pipe, data)
                self.assertEqual(data, bytes(size))
                self.assertEqual(len(pipe.getvalue()), 4098)
                self.assertEqual(self.receive(pipe.getvalue()), b'x' * size)

    def test_malformed_lengths_padding_and_extra_input(self):
        for msg in (bytes(4098), b'\x10\x01' + bytes(4096), b'\x00\x01xY' + bytes(4094),
                    b'\x00\x01x' + bytes(4094), b'\x00\x01x' + bytes(4096)):
            with self.assertRaises(ValueError):
                self.receive(msg)

    def receive(self, msg):
        pipe = BytesIO(msg)
        poll = Mock()
        poll.poll.side_effect = lambda _: [(0, 1)] if pipe.tell() < len(msg) else []
        sent = []
        def send(frame):
            sent.append(bytes(frame))
            return len(frame)
        stream = Mock()
        stream.send.side_effect = send
        def read(fd, views):
            return pipe.readinto(views[0][:333])
        with patch.object(primary, 'select', Mock(POLLIN=1, poll=Mock(return_value=poll))), patch.object(
                primary, 'os', Mock(readv=read, write=Mock(return_value=5))) as system:
            primary._send_private_frame(stream, Mock())
            system.write.assert_called_once_with(1, b'PC03\n')
        self.assertEqual(len(sent), 1)
        return sent[0]

    def test_digest_precedes_custody_and_rejects_other_frames(self):
        valid = b'BOUND ' + b'a'*64 + b'\n'
        self.assertTrue(primary._matches_stage(valid, primary._STAGES[0]))
        self.assertEqual(workstation._binding(BytesIO(valid)), 'a'*64)
        for frame in (valid.upper(), valid[:-1], valid[:-2]+b'\n', b'BEFORE\n', valid[:-1]+b'0\n'):
            self.assertFalse(primary._matches_stage(frame, primary._STAGES[0]))
            with self.assertRaises((ValueError, RuntimeError)):
                workstation._binding(BytesIO(frame))

class IssuerRelay(unittest.TestCase):
    def test_two_fresh_challenges_only(self):
        import json
        operation = 'a'*64
        selector = (operation, 'installation-preflight','installation-gate')
        encode = lambda x: (json.dumps(x, separators=(',', ':'))+'\n').encode()
        frames = [encode(dict(format='sabalan-biometric-observe/v1',operationId=operation,
                              command=selector[1],kind=selector[2],nonce=n*64)) for n in 'bc']
        replies = [b'{"source":{}}\n', b'{"source":{"fresh":true}}\n']
        response = b''.join(len(x).to_bytes(4,'big')+x for x in replies)
        primary, backup = Mock(), Mock()
        primary.stdin, backup.stdin = BytesIO(), BytesIO()
        primary.stdout, backup.stdout = BytesIO(response), BytesIO(b''.join(frames))
        workstation._forward_reviews(primary, backup, selector, lambda:None)
        self.assertEqual(primary.stdin.getvalue(), b''.join(frames))
        self.assertEqual(backup.stdin.getvalue(), b''.join(replies))
        primary.stdout, backup.stdout = BytesIO(response), BytesIO(frames[0]*2)
        with self.assertRaises(RuntimeError):
            workstation._forward_reviews(primary, backup, selector, lambda:None)
