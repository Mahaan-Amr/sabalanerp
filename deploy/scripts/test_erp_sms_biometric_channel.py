import json
import unittest
from unittest.mock import Mock

from erp_sms_biometric_channel import _challenge, _exchange, _preflight


class BiometricReview(unittest.TestCase):
    def setUp(self):
        self.selector = ('a'*64, 'installation-preflight', 'installation-gate')
        self.frames = [dict(format='sabalan-biometric-observe/v1', operationId='a'*64,
                            command=self.selector[1], kind=self.selector[2], nonce=x*64) for x in 'bc']

    def test_review_budgets_nest_without_restarting_the_session(self):
        from pathlib import Path
        import sys
        from erp_sms_biometric_channel import _review_seconds, _sample_seconds
        from erp_biometric_backup_pipe import _review_seconds as backup
        sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
        try:
            from erp_sms_workstation_owner import _review_seconds as relay
        finally:
            sys.path.pop(0)
        for command, kind, sample, issuer in (
                ('installation-inventory', 'installation-gate', 10, 24),
                ('installation-prepare', 'installation-gate', 60, 264),
                ('installation-stage', 'installation-staged', 60, 144),
                ('installation-initialize', 'installation-completion', 60, 144),
                ('verify-enrollment', 'carrier', 60, 144),
                ('verify-enrollment', 'deployment', 60, 144),
                ('register-pc03', 'registration', 12, 28),
                ('register-pc03', 'registration-prepared', 12, 28)):
            with self.subTest(command=command, kind=kind):
                request = dict(command=command)
                pc03 = command == 'register-pc03'
                self.assertEqual(_sample_seconds(dict(scope=request) if pc03 else request,
                                                 9 if pc03 else None), sample)
                self.assertLess(2*sample + (120 if command == 'installation-prepare' else 0), issuer)
                self.assertLess(issuer, backup(command))
                self.assertLess(backup(command), _review_seconds(command, kind))
                self.assertLess(_review_seconds(command, kind), relay(command))
        self.assertLess(2*relay('register-pc03'), 120-30)

    def test_exact_nonce_and_cut(self):
        for key in self.frames[0]:
            frame = dict(self.frames[0], **{key:'other'})
            with self.assertRaises(ValueError):
                _challenge(json.dumps(frame, separators=(',', ':')).encode()+b'\n', self.selector)
        sent = []
        sample = dict(source=dict(generation=0),deployment=None,readback=None)
        _exchange(iter(self.frames).__next__, lambda: sample, sent.append)
        self.assertEqual([frame['nonce'] for frame in sent], ['b'*64,'c'*64])
        self.assertTrue(all(frame['source'] == sample['source'] for frame in sent))
        with self.assertRaises(ValueError):
            _exchange(lambda:self.frames[0],lambda:sample, Mock())

    def test_cannot_reuse_first_observation_after_change(self):
        samples = [dict(source=dict(generation=n), deployment=None, readback=None) for n in (0,1)]
        with self.assertRaises(ValueError):
            _exchange(iter(self.frames).__next__,iter(samples).__next__,Mock())

    def test_no_preflight_with_existing_enrollment_or_active_session(self):
        absent = Mock(return_value=False)
        source = _preflight('1'*64, '2'*64, absent)
        self.assertEqual(source['source']['registry'],'absent')
        self.assertIsNone(source['deployment'])
        for call in absent.call_args_list:
            with self.assertRaises(ValueError):
                _preflight('1'*64, '2'*64,lambda path:path == call.args[0])

class InitializationReview(unittest.TestCase):
    def setUp(self):
        self.steps = [(format(i, '064x'), 'installation-' + name, 'installation-gate', (i, 1))
                      for i, name in enumerate(('preflight','inventory','drain-check','drain','drained','prepare','stage'), 1)]
        self.steps.append(('7'.zfill(64), 'installation-stage', 'installation-staged', (7, 1)))
        self.steps.extend((op*64, 'installation-initialize', kind, (8, 1)) for op, kind in
                          [('a','installation-gate'),('b','installation'),('b','initial'),('a','installation-completion')])
        self.steps.append(('c'*64, 'enrolled-rollback-carriers', 'enrolled-return', (9, 1)))

    def test_candidate_stop_review_order(self):
        from erp_sms_biometric_channel import _review_sequence
        def prefix():
            accept = _review_sequence()
            for row in self.steps[:-1]:
                accept(*row)
            return accept
        commands = [([op*64,*self.steps[-1][1:3],(n,1)],step)
                    for n,(op,step) in enumerate(zip('cde',('api','worker','closed')),9)]
        for i in range(3):
            for j in range(3):
                accept = prefix()
                for args, step in commands[:i]:
                    accept(*args,return_step=step)
                args, step = commands[j]
                if i != j:
                    self.assertRaises(ValueError,accept,*args,return_step=step)
                else:
                    accept(*args,return_step=step)
                    self.assertRaises(ValueError,accept,*args,return_step=step)
        for completed in (False,True):
            accept = prefix()
            accept('f'*64,'verify-enrollment','carrier',(40,1))
            if completed:
                accept('f'*64,'verify-enrollment','deployment',(40,1))
            self.assertRaises(ValueError,accept,*commands[0][0],return_step='api')
        for field in (0,3):
            accept = prefix()
            accept(*commands[0][0],return_step='api')
            bad = commands[1][0].copy()
            bad[field] = commands[0][0][field]
            self.assertRaises(ValueError,accept,*bad,return_step='worker')

    def test_primary_requires_both_reviews_in_one_original_initialization(self):
        from erp_sms_biometric_channel import _review_sequence
        accept = _review_sequence()
        for step in self.steps:
            accept(*step)
        with self.assertRaises(ValueError):
            accept(*self.steps[-1])

    def test_skipped_duplicate_rebound_or_foreign_review_rejected(self):
        from erp_sms_biometric_channel import _review_sequence
        for index in range(8, 12):
            operation, command, kind, child = self.steps[index]
            invalid = [self.steps[index+1], self.steps[index-1], (operation,'installation-stage',kind,child)]
            if index != 8:
                invalid.append((operation, command, kind, (8, 2)))
            invalid.append(('a'*64 if index == 9 else '7'.zfill(64), command, kind, child))
            for bad in invalid:
                with self.subTest(index=index,kind=bad[2]):
                    accept = _review_sequence()
                    for step in self.steps[:index]:
                        accept(*step)
                    self.assertRaises(ValueError, accept, *bad)
                    self.assertRaises(ValueError, accept, *self.steps[index])

    def test_reader_recovery_consumes_forward_path_and_pins_owner(self):
        from erp_sms_biometric_channel import _review_sequence
        command = 'installation-drain-recover'
        gate = ('d'*64, command, 'installation-gate', (22, 1))
        step = ('e'*64, command, 'reader-recovery-step', (22, 1))
        for end in (4, 5):
            for bad in [step, gate, self.steps[end], ('f'*64, command, step[2], (22, 2))]:
                accept = _review_sequence()
                for row in [*self.steps[:end], gate, step]:
                    accept(*row)
                self.assertRaises(ValueError, accept, *bad)
                self.assertRaises(ValueError, accept, 'f'*64, command, step[2], (22, 1))
        for end in (0,3,6):
            accept = _review_sequence()
            for row in self.steps[:end]:
                accept(*row)
            self.assertRaises(ValueError, accept, *gate)

    def test_workstation_and_backup_allow_only_matching_commands(self):
        import sys
        from pathlib import Path
        from erp_biometric_backup_pipe import _review_kind
        sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
        try:
            from erp_sms_workstation_owner import _review_selector
        finally:
            sys.path.pop(0)
        pairs = {(command,kind) for _,command,kind,_ in self.steps}
        for command in {c for c,_ in pairs} | {'initialize','installation-unknown'}:
            for kind in {k for _,k in pairs} | {'evidence'}:
                selector = ('a'*64, command, kind)
                line = ('REVIEW ' + ' '.join(selector) + '\n').encode()
                if (command,kind) in pairs:
                    self.assertTrue(_review_kind(command,kind))
                    self.assertEqual(_review_selector(line), selector)
                else:
                    self.assertFalse(_review_kind(command,kind))
                    self.assertRaises(RuntimeError, _review_selector, line)

class ObserverLock(unittest.TestCase):
    def test_stream_line_leaves_descriptor_marker_for_recvmsg(self):
        import time
        from unittest.mock import patch
        import erp_sms_biometric_channel as channel
        data = bytearray(b'abc\nF')
        def read(_, size):
            part = bytes(data[:size])
            del data[:size]
            return part
        with patch.object(channel.select, 'select', return_value=([7], [], [])), patch.object(channel.os, 'read', read):
            self.assertEqual(channel._line(7, time.monotonic()+1, selector=True), b'abc\n')
            self.assertEqual(data, b'F')

    def test_only_two_live_commands_can_borrow_original_lock(self):
        from erp_sms_biometric_channel import _preview
        for command in ('installation-drain', 'installation-drain-check'):
            self.assertTrue(_preview(command, 'installation-gate'))
            self.assertFalse(_preview(command, 'initial'))
        for command in ('installation-inventory', 'installation-drained', 'installation-stage', 'installation-initialize'):
            self.assertFalse(_preview(command, 'installation-gate'))

    def test_one_cloexec_descriptor_only_and_cleanup_after_failure(self):
        from unittest.mock import patch
        import array
        import erp_sms_biometric_channel as channel
        stream = Mock()
        sock = Mock(SOL_SOCKET=1, SCM_RIGHTS=2, MSG_CMSG_CLOEXEC=8)
        sock.CMSG_SPACE.return_value = 24
        for marker, fds, flags in ((b'F',[7],0), (b'F',[7,8],0), (b'X',[7],0), (b'F',[7],4), (b'F',[],0)):
            stream.recvmsg.return_value = (marker, [(1,2,array.array('i',fds).tobytes())], flags, None)
            closed = []
            with patch.object(channel, 'socket', sock), patch.object(channel.os, 'close', closed.append), \
                    patch.object(channel.os, 'get_inheritable', return_value=False):
                with self.assertRaises((ValueError,RuntimeError)):
                    with channel._received_lock(stream) as fd:
                        self.assertEqual((marker, fds, flags, fd), (b'F',[7],0,7))
                        raise RuntimeError()
            self.assertEqual(closed,fds)
        stream.recvmsg.assert_called_with(1,24,8)

    def test_require_the_owner_flock_not_an_independent_open(self):
        from unittest.mock import patch
        import stat
        import erp_sms_biometric_channel as channel
        owner = (512, b'111', b'owner', 23, 45)
        info = Mock(st_mode=stat.S_IFREG | 0o600, st_dev=23, st_ino=45)
        proc = Mock()
        proc.stat.return_value = info
        with patch.object(channel, 'Path', return_value=proc), patch.object(channel, 'os') as system:
            system.fstat.return_value = info
            system.get_inheritable.return_value = False
            system.path.samestat.return_value = True
            system.major.return_value = 8
            system.minor.return_value = 17
            correct = 'lock: 1: FLOCK ADVISORY WRITE 512 08:11:45 0 EOF'
            proc.read_text.return_value = correct
            channel._assert_borrowed(7, owner)
            for record in ('', correct+'\n'+correct, correct.replace('512','510'),
                           correct.replace('08:11','08:12'), correct.replace('WRITE','READ')):
                proc.read_text.return_value = record
                self.assertRaises(ValueError,channel._assert_borrowed,7,owner)
            proc.read_text.return_value = correct
            system.get_inheritable.return_value = True
            self.assertRaises(ValueError,channel._assert_borrowed,7,owner)

    def test_borrowed_lock_observer_killed_on_peer_loss(self):
        from unittest.mock import patch
        import erp_sms_biometric_channel as channel
        child = Mock()
        child.communicate.side_effect = channel.subprocess.TimeoutExpired('observer', 0.25)
        child.poll.return_value = None
        check = Mock(side_effect=[None,ValueError()])
        with patch.object(channel.subprocess, 'Popen') as spawn:
            spawn.return_value.__enter__.return_value = child
            self.assertRaises(ValueError, channel._observe, 'reviewer', '/root', {}, check, 11)
            self.assertEqual(spawn.call_args.kwargs['pass_fds'], (11,))
            child.kill.assert_called_once_with()

    @unittest.skipUnless(__import__('sys').platform == 'linux', 'Linux SCM_RIGHTS and fdinfo')
    def test_linux_borrowed_flock_closes_even_on_aborted_sample(self):
        import array
        import fcntl
        import os
        import socket
        import tempfile
        import time
        from pathlib import Path
        from unittest.mock import patch
        import erp_sms_biometric_channel as channel
        with tempfile.TemporaryFile() as original:
            fcntl.flock(original.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            info = os.fstat(original.fileno())
            owner = (os.getpid(), None, None, info.st_dev, info.st_ino)
            sender, receiver = socket.socketpair()
            with sender, receiver:
                sender.sendall(b'review\n')
                sender.sendmsg([b'F'], [(socket.SOL_SOCKET,socket.SCM_RIGHTS,array.array('i',[original.fileno()]))])
                self.assertEqual(channel._line(receiver.fileno(),time.monotonic()+1,selector=True), b'review\n')
                def path(name):
                    return Path(f'/proc/self/fd/{original.fileno()}' if name == f'/proc/{os.getpid()}/fd/9' else name)
                with patch.object(channel,'Path',path), self.assertRaises(RuntimeError):
                    with channel._received_lock(receiver) as borrowed:
                        channel._assert_borrowed(borrowed, owner)
                        raise RuntimeError()
                self.assertRaises(OSError,os.fstat,borrowed)
                self.assertEqual(os.fstat(original.fileno()).st_ino, info.st_ino)
