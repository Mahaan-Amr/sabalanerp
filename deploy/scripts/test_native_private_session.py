import os
from pathlib import PurePosixPath
import stat
import traceback
import unittest
from unittest.mock import Mock, patch

import native_private_session as session


class Proc(PurePosixPath):
    def stat(self):
        return Mock(st_uid=0)

    def samefile(self, other):
        return (str(self), str(other)) in {
            ('/proc/57/exe', '/bin/sh'),
            ('/proc/57/fd/9', '/proc/self/fd/9'),
            ('/proc/57/fd/10', '/trusted/deploy.sh'),
            ('/proc/57/cwd/deploy/scripts/deploy.sh', '/trusted/deploy.sh'),
        }

    def read_bytes(self):
        return b'sh\0deploy/scripts/deploy.sh\0'

    def iterdir(self):
        return [self / str(i) for i in (7, 8, 9, 10)]

    flock = 'lock: 1: FLOCK ADVISORY WRITE 55 08:01:99 0 EOF\n'
    parent_flock = flock

    def read_text(self):
        if self.name == '9':
            return self.parent_flock if '57' in self.parts else self.flock
        return 'flags:\t0000000' + ('1' if self.name == '7' else '0') + '\n'


class SessionTest(unittest.TestCase):
    def setUp(self):
        self.events = []
        self.serving = dict(images={'backend': 'image'}, serving_release='old', serving_commit='a'*40)
        self.args = dict(self.serving, directory='/package', indexes='/indexes', image='/image',
                         backup_host='backup', maximum_bytes=8192)
        self.capture = b'CAPTURE op target ' + b'b'*40 + b'\n'
        self.validate = b'VALIDATE ' + b'c'*64 + b'\n'
        self.frames = [self.capture, self.validate]
        self.prepare = self.enterContext(patch('native_private_operator.prepare'))
        self.capture_call = self.enterContext(patch('native_owner_bridge.capture'))
        self.plan = self.prepare.return_value
        self.prepare.side_effect = lambda **kw: self.events.append('prepare') or self.plan
        self.capture_call.side_effect = lambda *a, **kw: self.events.append('capture') or self.capture_call.return_value
        self.plan.bind.side_effect = lambda bridge: self.events.append('bind')
        self.plan.validate_private.side_effect = lambda bridge, token: self.events.append('validate')
        self.enterContext(patch('native_host_packages._lock', return_value=(8, 99)))
        self.capture_call.return_value.host = session.native_advisory.InheritedHost()
        self.os = self.enterContext(patch.object(session, 'os', wraps=os))
        self.os.O_ACCMODE = 3
        self.os.fsdecode = os.fsdecode
        self.os.getppid.return_value = 57
        self.os.pidfd_open = Mock(return_value=20)
        self.os.close = Mock()
        self.os.read.side_effect = lambda fd, size: self.frames.pop(0)
        self.os.write.side_effect = lambda fd, data: self.events.append(data) or len(data)
        self.os.fstat.side_effect = lambda fd: Mock(st_mode=stat.S_IFIFO, st_ino=100+fd, st_uid=0)
        self.os.readlink.side_effect = lambda path: 'pipe:[' + str(100+int(path.name) % 7) + ']'
        self.select = self.enterContext(patch('select.select', side_effect=lambda r, w, x, t: (r[:1] if t else [], w, [])))
        self.enterContext(patch.object(session, 'Path', Proc))
        self.enterContext(patch.object(session, '_SCRIPT', Proc('/trusted/deploy.sh')))

    def transfer_session(self, *commands):
        from threading import Lock
        self.frames = [self.capture, b'TRANSFER ' + b'c'*64 + b'\n', b'COMMIT\n', *commands]
        self.enterContext(patch('native_ingress_install.observer_addresses', return_value=('ip', 'backup')))
        self.enterContext(patch.object(session, '_runtime_directories'))
        self.enterContext(patch('native_postgres.verify', return_value={'socketGid': 42}))
        self.enterContext(patch('native_postgres.verify_units'))
        self.enterContext(patch('subprocess.run'))
        self.enterContext(patch('subprocess.check_output', return_value=b'enabled\n'))
        self.enterContext(patch.object(session, '_check_apps'))
        self.os.path.lexists.return_value = False
        target = Mock(lock=Lock())
        transfer = Mock(return_value=(Mock(), lambda: 'proof', 'proof', Mock(), Mock(), Mock(), True))
        self.plan.hold_destination.return_value.__enter__.return_value = (Mock(), target, Mock(), transfer)
        return target

    def test_gate_advisory_query_excludes_background_socket_use(self):
        target = self.transfer_session(b'GATES\n')
        bridge = self.capture_call.return_value
        bridge.pin = dict(operator='operator', database='app')
        bridge._operation = 'op'
        report = dict(format='sabalan-deployment-report', version=2, mode='RELEASE',
                      deploymentId='op', releaseId='target', targetCommit='b'*40,
                      applicationTopology='erp-only')
        from native_source_fence import recovery
        report['gates'] = [dict(name=name, passed=True) for name in recovery.REQUIRED_GATES]
        raw = session.json.dumps(report).encode()
        bridge._release, bridge._commit = 'target', 'b'*40
        target.owner = ('host', 'socket', 'op')
        observations = []
        target.renew._advisory.check.side_effect = lambda: observations.append(target.lock.locked()) or 'socket'
        with patch('subprocess.run', return_value=Mock(returncode=0, stdout=raw)), \
                patch('pathlib.Path.read_bytes', return_value=raw), self.assertRaises(RuntimeError):
            session.run(**self.args, transfer=True)
        self.assertIn(b'RETURNABLE\n', self.events)
        self.assertEqual(observations, [True])

    def test_retains_original_plan_and_owner_across_two_barriers(self):
        session.run(**self.args)
        self.assertEqual(self.events, ['prepare', b'READY\n', 'capture', 'bind', b'BOUND\n',
                                       'validate', b'PRIVATE_RESET_MAINTENANCE_HELD\n'])
        self.prepare.assert_called_once_with(**self.args)
        self.capture_call.assert_called_once_with('op', 'target', 'b'*40, **self.serving)
        self.plan.bind.assert_called_once_with(self.capture_call.return_value)
        self.plan.validate_private.assert_called_once_with(self.capture_call.return_value, 'c'*64)

    def test_transient_fd_closes_while_waiting_for_capture(self):
        class ClosingFd(Proc):
            def samefile(self, other):
                raise FileNotFoundError(2, 'No such file or directory', str(self))

        def descriptors(fds):
            if self.events == ['prepare', b'READY\n']:
                yield ClosingFd(fds / '6')
            yield fds / '10'

        with patch.object(Proc, 'iterdir', descriptors):
            session.run(**self.args)
        self.capture_call.assert_called_once()

    def test_descriptor_scan_fails_closed_without_proof_or_on_other_errors(self):
        for name, error in [('10', FileNotFoundError), ('7', FileNotFoundError),
                            ('8', FileNotFoundError), ('9', FileNotFoundError),
                            ('6', PermissionError)]:
            class FailedFd(Proc):
                def samefile(self, other):
                    raise error(2, 'descriptor unavailable', str(self))

            entries = [FailedFd('/proc/57/fd', name)]
            if name != '10':
                entries.append(Proc('/proc/57/fd/10'))
            with self.subTest(name=name), patch.object(Proc, 'iterdir', return_value=entries):
                with self.assertRaises(RuntimeError):
                    session.run(**self.args)
                self.prepare.assert_not_called()

    def test_same_inode_reopened_or_different_flock_cannot_prepare(self):
        for record in ('', Proc.flock.replace('WRITE 55', 'WRITE 56')):
            with patch.object(Proc, 'parent_flock', record), self.assertRaises(RuntimeError):
                session.run(**self.args)
        self.prepare.assert_not_called()

    def test_bad_parent_cannot_prepare(self):
        self.enterContext(patch.object(Proc, 'samefile', return_value=False))
        with self.assertRaises(RuntimeError):
            session.run(**self.args)
        self.prepare.assert_not_called()

    def test_parent_lost_after_bound(self):
        def read(fd, size):
            if len(self.frames) == 1:
                self.os.getppid.return_value = 1
            return self.frames.pop(0)
        self.os.read.side_effect = read
        with self.assertRaises(RuntimeError):
            session.run(**self.args)
        self.plan.validate_private.assert_not_called()

    def test_parent_loss_during_validation_blocks_next_protected_action(self):
        def validate(bridge, token):
            bridge.host.check()
            self.events.append('validated')
            self.os.getppid.return_value = 1
            bridge.host.check()
            self.events.append('reset')

        self.plan.validate_private.side_effect = validate
        with self.assertRaises(RuntimeError):
            session.run(**self.args)
        self.assertEqual(self.events[-1], 'validated')

    def test_named_fifo_cannot_prepare(self):
        self.os.readlink.side_effect = None
        self.os.readlink.return_value = '/tmp/fifo'
        with self.assertRaises(RuntimeError):
            session.run(**self.args)
        self.prepare.assert_not_called()

    def test_parent_exit_wins_over_open_writer_or_queued_frame(self):
        for ready in ([20], [0, 20]):
            with self.subTest(ready=ready):
                self.select.side_effect = lambda r, w, x, t: (ready if t and r else [], w, [])
                with self.assertRaises(RuntimeError):
                    session.run(**self.args)
                self.os.read.assert_not_called()
                self.os.close.assert_called_with(20)
                self.capture_call.assert_not_called()

    def test_timeout_does_not_read_or_capture(self):
        self.select.side_effect = lambda r, w, x, t: ([], w, [])
        with self.assertRaises(RuntimeError):
            session.run(**self.args)
        self.os.read.assert_not_called()
        self.capture_call.assert_not_called()

    def test_partial_status_stops_before_capture(self):
        self.os.write.side_effect = lambda fd, data: len(data) - 1
        with self.assertRaises(RuntimeError):
            session.run(**self.args)
        self.capture_call.assert_not_called()

    def test_truncated_oversized_repeated_or_misordered_frames_cannot_validate(self):
        for frames in ([b''], [self.validate], [self.capture + self.validate],
                       [self.capture, self.capture], [self.capture, self.validate[:-1]],
                       [self.capture, self.validate + b'x']):
            with self.subTest(), self.assertRaises(RuntimeError):
                self.frames = frames
                session.run(**self.args)
            self.plan.validate_private.assert_not_called()

    def test_operator_failure_is_redacted_and_terminal(self):
        self.plan.validate_private.side_effect = ValueError('c'*64)
        with self.assertRaises(RuntimeError) as error:
            session.run(**self.args)
        self.assertNotIn('c'*64, ''.join(traceback.format_exception(error.exception)))
        self.plan.validate_private.assert_called_once()
        self.assertEqual(self.events[-1], b'BOUND\n')

    def test_wrong_direction_or_redirected_peer_cannot_prepare(self):
        for method, result in [('read_text', 'flags:\t0000000\n'), ('read_bytes', b'sh\0-c\0')]:
            with patch.object(Proc, method, return_value=result), self.assertRaises(RuntimeError):
                session.run(**self.args)
        self.prepare.assert_not_called()

    def test_unsolicited_input_before_bound_stops_without_validation(self):
        self.select.side_effect = lambda r, w, x, t: (r[:1] if t or 'bind' in self.events else [], w, [])
        with self.assertRaises(RuntimeError):
            session.run(**self.args)
        self.plan.bind.assert_called_once()
        self.plan.validate_private.assert_not_called()
