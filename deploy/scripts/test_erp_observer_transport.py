"""Fault injection on encrypted SSH transport offsets, without an SSH server."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
try:
    from erp_observer_transport import Window, Hold
finally:
    sys.path.pop(0)


class Continuity(unittest.TestCase):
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
