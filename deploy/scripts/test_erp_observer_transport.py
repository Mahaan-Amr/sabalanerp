"""Fault injection on encrypted SSH transport offsets, without an SSH server."""
from pathlib import Path
import base64
import zlib
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
try:
    from erp_observer_transport import Window, Hold, _carrier_environment, _carrier, _LIFETIME
finally:
    sys.path.pop(0)


class Continuity(unittest.TestCase):
    def test_initial_carrier_covers_checkpoint_mutation_and_return_without_restarting_clock(self):
        self.assertEqual(_LIFETIME, 105 * 60)
        for initial in (True, False):
            command = _carrier('a' * 64, initial, '')[-1]
            code = zlib.decompress(base64.b64decode(command.split('b64decode("')[1].split('"')[0])).decode()
            self.assertEqual(code.count('RuntimeMaxSec=' + str(_LIFETIME)), int(initial))
            self.assertEqual(code.count('systemd-run'), int(initial))

    def test_nested_windows_ssh_uses_its_own_pipes_and_preserves_auth_settings(self):
        env = {'C28FC6F98A2C44ABBBD89D6A3037D0D9_POSIX_FD_STATE': 'parent',
               'SSH_AUTH_SOCK': 'agent', 'USERPROFILE': 'home', 'PATH': 'path'}
        self.assertEqual(_carrier_environment(env),
                         {'SSH_AUTH_SOCK': 'agent', 'USERPROFILE': 'home', 'PATH': 'path'})
        self.assertEqual(len(env), 4)

    def test_lost_ack_and_partial_transmission_never_duplicate_bytes(self):
        client, host = Window(), Window()
        client.append(b'first')
        lost = client.frame()
        self.assertEqual(host.accept(lost), b'first')
        client.append(b'second')
        client.restart()
        self.assertEqual(host.accept(client.frame()), b'second')
        host.append(b'result')
        self.assertEqual(client.accept(host.frame()), b'result')
        self.assertEqual(client.pending, b'')
        host.restart()
        self.assertEqual(client.accept(host.frame()), b'')
        host.accept(client.frame())
        self.assertEqual(host.pending, b'')

    def test_gaps_and_forged_or_regressing_ack_fail_closed(self):
        a, b = Window(), Window()
        initial = b.frame()
        a.append(b'a')
        first = a.frame()
        a.append(b'b')
        with self.assertRaises(Hold):
            b.accept(a.frame())
        b.accept(first)
        ack = b.frame()
        with self.assertRaises(Hold):
            Window().accept(ack)
        a.accept(ack)
        with self.assertRaises(Hold):
            a.accept(initial)

    def test_bounded_frames_and_ambiguous_end_are_rejected(self):
        a, b = Window(), Window()
        a.append(b'data')
        packet = a.frame()
        for broken in (packet[:2], packet[:-1], packet+b'x'):
            with self.assertRaises(Hold):
                b.accept(broken)
        self.assertEqual(b.rx, 0)
        with self.assertRaises(Hold):
            a.append(bytes(2**21))


if __name__ == '__main__':
    unittest.main()
