"""Synthetic SFTP v3 peer, no network or credentials."""
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from docker_engine_controller import Blocked
from native_engine_stream import upload, readback

WRITER = dict(host='backup.invalid', user='transfer', port=2233,
              identity='/key', known_hosts='/pins')

PEER = """
import os, struct, sys
from pathlib import Path
source = sys.stdin.buffer
data = Path(sys.argv[1])
directory = b'/engine-recovery/demo-bulk'
def number(n):
    return struct.pack('>I', n)
def string(b):
    return number(len(b)) + b
def receive():
    size = int.from_bytes(source.read(4), 'big')
    return source.read(size)
def reply(packet):
    os.write(1, string(packet))

assert receive() == bytes([1]) + number(3)
reply(bytes([2]) + number(3) + string(b'fsync@openssh.com') + string(b'1'))
handle = string(b'file')
synced = False
while packet := receive():
    code, seq, body = packet[0], packet[1:5], packet[5:]
    def send(kind, value):
        reply(bytes([kind]) + seq + value)
    def status(n):
        send(101, number(n) + string(b'') + string(b''))
    if code == 14:
        assert body == string(directory) + number(4) + number(0o700)
        data.parent.mkdir()
    elif code == 3:
        name = string(directory + b'/bulk.enc')
        if body == name + number(42) + number(4) + number(0o600):
            file = data.open('xb')
        else:
            assert body == name + number(1) + number(0)
            file = data.open('rb')
        send(102, handle)
        continue
    elif code in (5, 6):
        assert body.startswith(handle)
        offset, count = struct.unpack('>QI', body[len(handle):len(handle)+12])
        assert offset == file.tell() and 0 < count <= 256 * 1024
        if code == 5:
            chunk = file.read(count)
            if chunk:
                send(103, string(chunk))
            else:
                status(1)
            continue
        chunk = body[len(handle)+12:]
        assert len(chunk) == count
        file.write(chunk)
        synced = False
    elif code == 200:
        assert body == string(b'fsync@openssh.com') + handle
        file.flush()
        os.fsync(file.fileno())
        synced = True
    else:
        assert code == 4 and body == handle and (synced or file.readable())
        file.close()
        status(0)
        assert not source.read(1)
        break
    status(0)
"""


class Stream(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.data = Path(temp.name) / 'demo-bulk' / 'bulk.enc'
        self.peer = PEER
        self.children = []
        popen = subprocess.Popen

        def connect(argv, **kwargs):
            self.assertEqual(argv[0], '/usr/bin/ssh')
            self.assertEqual(argv[-2:], ['transfer@backup.invalid', 'sftp'])
            for option in ('-s', '-T', '-oIdentityFile=/key', '-oUserKnownHostsFile=/pins',
                           '-oStrictHostKeyChecking=yes', '-oIdentityAgent=none'):
                self.assertIn(option, argv)
            child = popen([sys.executable, '-B', '-c', self.peer, self.data], **kwargs)
            self.children.append(child)
            return child

        mock = patch('subprocess.Popen', connect)
        mock.start()
        self.addCleanup(mock.stop)

    def test_exclusive_fsynced_upload_and_fresh_full_readback(self):
        payload = bytes(range(256)) * 4097
        with upload(WRITER, 'demo', lambda: 10, len(payload)) as target:
            self.assertEqual(target.write(payload), len(payload))
            target.flush()
        with readback(WRITER, 'demo', lambda: 10, len(payload)) as source:
            self.assertEqual(b''.join(iter(lambda: source.read(1048576), b'')), payload)
        self.assertEqual([p.returncode for p in self.children], [0, 0])

    def test_small_records_share_packets_and_flush_before_sync(self):
        self.peer = PEER.replace('file.write(chunk)', '''
        assert count == (240*1024 if not offset else 7)
        file.write(chunk)''')
        payload = b'abc' * (80*1024) + b'pending'
        with upload(WRITER, 'demo', lambda: 5, len(payload)) as target:
            for start in range(0, len(payload), 31):
                target.write(payload[start:start+31])
            with self.assertRaises(Blocked):
                target.write(b'!')
            target.flush()
            self.assertEqual(self.data.read_bytes(), payload)

    def test_failed_tail_write_blocks_completion(self):
        self.peer = PEER.replace('file.write(chunk)', 'status(4); continue')
        with self.assertRaises(Blocked):
            with upload(WRITER, 'demo', lambda: 5, 10) as target:
                target.write(b'tail')
                target.flush()

    def test_stalled_peer_is_reaped_within_budget(self):
        import time
        self.peer = 'import time; time.sleep(2)'
        start = time.monotonic()
        with self.assertRaises(Blocked):
            with upload(WRITER, 'demo', lambda: 0.1, 100):
                self.fail('unexpected open')
        self.assertLess(time.monotonic() - start, 1)
        self.assertIsNotNone(self.children[0].returncode)

    def test_refusals_leave_evidence_and_never_report_success(self):
        for fault in ('fsync', 'close', 'oversize', 'sequence'):
            with self.subTest(fault=fault):
                self.data = self.data.parents[1] / fault / 'bulk.enc'
                self.peer = {
                    'fsync': PEER.replace('synced = True', 'file.flush(); status(4); continue'),
                    'close': PEER + '\nsys.exit(1)',
                    'oversize': PEER.replace('send(102, handle)', 'os.write(1, number(2**31))'),
                    'sequence': PEER.replace('send(102, handle)', 'seq = number(22); send(102, handle)'),
                }[fault]
                with self.assertRaises(Blocked):
                    with upload(WRITER, 'demo', lambda: 5, 10) as target:
                        target.write(b'keep')
                self.assertTrue(self.data.exists())
                if fault in ('fsync', 'close'):
                    self.assertEqual(self.data.read_bytes(), b'keep')

    def test_existing_directory_and_invalid_operation_are_refused(self):
        self.data.parent.mkdir()
        self.data.write_bytes(b'old')
        for operation in ('../demo', 'demo'):
            with self.assertRaises(Blocked):
                with upload(WRITER, operation, lambda: 5, 10):
                    self.fail('unexpected open')
        self.assertEqual(len(self.children), 1)
        self.assertEqual(self.data.read_bytes(), b'old')

    def test_bound_and_exact_consumption_enforced(self):
        with self.assertRaises(Blocked):
            with upload(WRITER, 'demo', lambda: 5, 4) as target:
                target.write(b'keep')
                target.flush()
                target.write(b'extra')
        self.assertEqual(self.data.read_bytes(), b'keep')
        for size, requested in ((3, 3), (5, 5), (4, 2)):
            with self.assertRaises(Blocked):
                with readback(WRITER, 'demo', lambda: 5, size) as source:
                    source.read(requested)

    def test_guard_loss_stops_further_writes(self):
        active = True

        def check():
            return 5 if active else 0

        with self.assertRaises(Blocked):
            with upload(WRITER, 'demo', check, 100) as target:
                target.write(b'keep')
                target.flush()
                active = False
                target.write(b'abort')
        self.assertEqual(self.data.read_bytes(), b'keep')
        self.assertIsNotNone(self.children[0].returncode)
