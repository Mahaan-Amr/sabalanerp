"""Exercise the guardian's pre-spawn handoff decision without launching a service."""
import hashlib
from pathlib import Path
import runpy
import unittest

owner = runpy.run_path(str(Path(__file__).resolve().parents[2] / 'deploy/scripts/backend-runtime-owner.py'))


class PrivateHandoff(unittest.TestCase):
    def test_only_the_expected_normally_closed_worker_can_be_replaced(self):
        def admit(command, scope, prior, raw):
            owner['assert_private_handoff'](command, scope, prior, raw, '61')
        current = dict(purpose='jobs', runtimeId='a' * 64, worker={'inode': '12'},
                       database={'name': 'qa_application_native_' + '0' * 32}, admission={'scopeSha256': 'c' * 64})
        previous = dict(current, runtimeId='b' * 64)
        closed = dict(phase='QUIESCENT', nativeReaped=True, databaseQuiet=True, nativeStatus=0,
                      stoppedBySignal=False, onlineScope=dict(scope=previous), initialDatabase=dict(oid='61'))
        command = ['/usr/local/bin/node', '/app/dist/privateRuntimeEntry.js', 'jobs', '2']
        admit(command + ['first'], current, None, None)
        raw = owner['encode'](closed)
        digest = hashlib.sha256(raw).hexdigest()
        admit(command + [digest], current, closed, raw)
        for token in ['first', 'd' * 64]:
            with self.assertRaises(RuntimeError):
                admit(command + [token], current, closed, raw)
        with self.assertRaises(RuntimeError):
            admit(command + [digest], current, None, None)
        for change in [dict(nativeStatus=1), dict(nativeStatus=False), dict(stoppedBySignal=True),
                       dict(phase='ACTIVE'), dict(databaseQuiet=False), dict(nativeReaped=False),
                       dict(onlineScope=dict(scope=current)), dict(initialDatabase=dict(oid='62')),
                       dict(onlineScope=dict(scope=dict(previous, worker={'inode': '13'}))),
                       dict(onlineScope=dict(scope=dict(previous, database={'name': 'other'})))]:
            bad = dict(closed, **change)
            with self.subTest(change=change), self.assertRaises(RuntimeError):
                raw = owner['encode'](bad)
                admit(command + [hashlib.sha256(raw).hexdigest()], current, bad, raw)


if __name__ == '__main__':
    unittest.main()
