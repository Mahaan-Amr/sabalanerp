"""Independent backup comparison and scoped first installation under administrative SSH."""
from contextvars import ContextVar
from pathlib import Path
import sys
import fcntl
import os
import re
import select
import stat
import threading
import time

from erp_sms_initial_source import _hold_initial_source


_writers = ContextVar('independent_sms_writer', default=None)


def _active_custodian():
    owner = _writers.get()
    if owner is None:
        raise RuntimeError('SMS_INDEPENDENT_CUSTODIAN_UNAVAILABLE')
    return owner


def _admin_session():
    """Only the dedicated root SSH command, with the original sshd pipes."""
    def require(ok):
        if not ok:
            raise RuntimeError('SMS_ADMIN_CHANNEL_UNPROVEN')

    pid = os.getppid()
    parent = Path('/proc') / str(pid)
    binary = Path('/usr/sbin/sshd')
    require(pid > 1 and sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode
            and sys.argv == ['-c'] and os.getresuid() == os.getresgid() == (0, 0, 0))
    executable = binary.lstat()
    require(stat.S_ISREG(executable.st_mode) and executable.st_uid == 0 and not executable.st_mode & 0o022)
    birth = (parent / 'stat').read_bytes().rsplit(b') ', 1)[1].split()[19]
    def peer(fd, mode):
        info = os.fstat(fd)
        require(stat.S_ISFIFO(info.st_mode))
        matches = []
        for name in (parent / 'fd').iterdir():
            try:
                if os.path.samestat(name.stat(), info):
                    matches.append(name.name)
            except FileNotFoundError:
                continue
        number, = matches
        flags = (parent / 'fdinfo' / number).read_text('ascii')
        require(int(re.search(r'^flags:\s+([0-7]+)$', flags, re.M)[1], 8) & os.O_ACCMODE == mode)
        return info.st_dev, info.st_ino, number

    def snapshot():
        require(os.getppid() == pid and os.path.samestat(executable, (parent / 'exe').stat())
                and (parent / 'stat').read_bytes().rsplit(b') ', 1)[1].split()[19] == birth
                and re.search(rb'^Uid:\s+0[ \t]+0[ \t]+0[ \t]+0$', (parent / 'status').read_bytes(), re.M))
        return peer(0, os.O_WRONLY), peer(1, os.O_RDONLY)

    original = snapshot()
    def check():
        require(snapshot() == original)
    return check


def _compare_pipe():
    _exchange(None)


def _retain_pipe(operation, target, checkpoint_sha256):
    """Fixed scope from the trusted workstation's SSH launch, never from stdin."""
    if not (re.fullmatch(r'deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release', operation)
            and re.fullmatch('[a-f0-9]{40}', target) and re.fullmatch('[a-f0-9]{64}', checkpoint_sha256)):
        raise RuntimeError('SMS_ADMIN_SCOPE_UNPROVEN')
    _exchange((operation, target, checkpoint_sha256))


def _exchange(expected_scope):
    deadline = time.monotonic() + 720

    def check(ok):
        if not ok:
            raise RuntimeError('ERP_SMS_BACKUP_PIPE_HOLD')

    def descriptors():
        pins = []
        for fd, mode in ((0, os.O_RDONLY), (1, os.O_WRONLY)):
            info = os.fstat(fd)
            flags = fcntl.fcntl(fd, fcntl.F_GETFL)
            check(stat.S_ISFIFO(info.st_mode) and not os.isatty(fd)
                  and flags & os.O_ACCMODE == mode and not flags & os.O_DIRECT)
            pins.append((info.st_dev, info.st_ino, flags))
        check(pins[0][:2] != pins[1][:2])
        return pins

    def guard():
        check((os.getpid(), os.getppid(), threading.current_thread()) == owner
              and os.geteuid() == os.getegid() == 0 and descriptors() == pins)
        remaining = deadline - time.monotonic()
        check(remaining > 0)
        return remaining

    def live():
        # While holding the storage locks the peer must stay connected and
        # may not queue any unsolicited bytes, including an early ACK.
        guard()
        if admin is not None:
            admin()
        check(not idle.poll(0))
        guard()
        return True

    def send(line):
        live()
        writable = select.poll()
        writable.register(0, select.POLLIN)
        writable.register(1, select.POLLOUT)
        while True:
            events = writable.poll(min(1000, int(guard() * 1000)))
            if events:
                check(events == [(1, select.POLLOUT)])
                live()
                # Both fixed frames fit in PIPE_BUF and have a single writer.
                check(os.write(1, line) == len(line))
                guard()
                return

    def receive(limit, *, closing=False):
        while True:
            events = idle.poll(min(1000, int(guard() * 1000)))
            if not events:
                continue
            guard()
            check(len(events) == 1 and events[0][0] == 0)
            mask = events[0][1]
            check(mask == select.POLLIN or
                  (closing and mask in (select.POLLHUP, select.POLLIN | select.POLLHUP)))
            chunk = os.read(0, limit)
            guard()
            return chunk

    def read(nonce):
        check(type(nonce) is str and re.fullmatch('[a-f0-9]{64}', nonce) and nonce not in seen)
        seen.add(nonce)
        send(b'READ ' + nonce.encode('ascii') + b'\n')
        # No buffered stream or lookahead. Only one response can be outstanding.
        # Reject any suffix in the same pipe read instead of saving it for later.
        raw = bytearray()
        maximum = 96 * 1024**2
        while len(raw) < maximum:
            chunk = receive(min(65536, maximum - len(raw)))
            check(chunk and chunk.isascii())
            raw.extend(chunk)
            if b'\n' in chunk:
                check(chunk.find(b'\n') == len(chunk) - 1)
                live()
                return bytes(raw)
        raise RuntimeError('ERP_SMS_BACKUP_PIPE_HOLD')

    try:
        owner = os.getpid(), os.getppid(), threading.current_thread()
        check(owner[2] is threading.main_thread())
        admin = _admin_session() if expected_scope is not None else None
        pins = descriptors()
        idle = select.poll()
        idle.register(0, select.POLLIN)
        idle.register(1, 0)  # POLLERR/HUP/NVAL remain observable without POLLOUT.
        seen = set()
        live()
        # The context performs fresh comparisons on both entry and exit.
        with _hold_initial_source(read=read, live=live, deadline=deadline) as observation:
            before = observation.binding()
            live()
            retained = None
            if expected_scope is not None:
                from erp_sms_custody import retain_authenticated_receipt
                check(_writers.get() is None and observation.release_scope() == expected_scope)

                class InitialOwner:
                    def binding(self):
                        check(_active_custodian() is self and live()
                              and observation.release_scope() == expected_scope
                              and observation.binding() == before)
                        return observation.binding()

                    def read_authenticated_receipts(self):
                        self.binding()
                        pair = observation.readback()
                        check(set(pair) == {'installation_bytes', 'installation_sha256'})
                        self.binding()
                        return pair

                # Reject directory drift between the large ciphertext
                # comparison and the first append, under the same locks.
                from erp_sms_custody_preflight import check_initial_sms_custody
                check_initial_sms_custody()
                writer = InitialOwner()
                token = _writers.set(writer)
                try:
                    retained = retain_authenticated_receipt()
                    check(retained == writer.read_authenticated_receipts()['installation_sha256'])
                finally:
                    _writers.reset(token)
            check(observation.binding() == before)
        check(seen)
        if retained is not None:
            send(b'STORED ' + retained.encode('ascii') + b'\n')
        send(b'CLOSE\n')
        expected = b'ACK\n'
        while expected:
            part = receive(len(expected), closing=True)
            check(part and expected.startswith(part))
            expected = expected[len(part):]
        check(receive(1, closing=True) == b'')
        guard()
    except Exception:
        raise RuntimeError('ERP_SMS_BACKUP_PIPE_HOLD') from None
