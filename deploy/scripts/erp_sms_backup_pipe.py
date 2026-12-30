"""Independent backup comparison and scoped first installation under administrative SSH."""
from contextvars import ContextVar
import fcntl
import os
import re
import select
import stat
import threading
import time

from erp_sms_admin_channel import _admin_session
from erp_sms_initial_source import _hold_initial_source


_writers = ContextVar('independent_sms_writer', default=None)


def _active_custodian():
    owner = _writers.get()
    if owner is None:
        raise RuntimeError('SMS_INDEPENDENT_CUSTODIAN_UNAVAILABLE')
    return owner


def _compare_pipe():
    _exchange(None)


def _scope(operation, target, checkpoint_sha256):
    """Fixed scope from the trusted workstation's SSH launch, never from stdin."""
    if not (re.fullmatch(r'deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release', operation)
            and re.fullmatch('[a-f0-9]{40}', target) and re.fullmatch('[a-f0-9]{64}', checkpoint_sha256)):
        raise RuntimeError('SMS_ADMIN_SCOPE_UNPROVEN')
    return operation, target, checkpoint_sha256


def _retain_pipe(operation, target, checkpoint_sha256):
    _exchange(_scope(operation, target, checkpoint_sha256))


def _before_pipe(operation, target, checkpoint_sha256):
    _exchange(_scope(operation, target, checkpoint_sha256), pre=True)


def _terminal_pipe(operation, target, checkpoint_sha256, terminal_ms):
    if type(terminal_ms) is not int:
        raise RuntimeError("SMS_TERMINAL_DEADLINE_INVALID")
    _exchange(_scope(operation, target, checkpoint_sha256), terminal_ms=terminal_ms)


def _restored_pipe(operation, target, checkpoint_sha256, terminal_ms, stored, restored_oid):
    if not (re.fullmatch('[a-f0-9]{64}', stored) and re.fullmatch('[1-9][0-9]{0,9}', restored_oid)
            and type(terminal_ms) is int):
        raise RuntimeError('ERP_SMS_RESTORED_CUSTODY_HOLD')
    _exchange(_scope(operation, target, checkpoint_sha256), terminal_ms=terminal_ms,
              restored=(stored, restored_oid))


def _exchange(expected_scope, *, pre=False, terminal_ms=None, restored=None):
    terminal = terminal_ms is not None
    deadline = time.monotonic() + (180 if pre else 720)
    if terminal_ms is not None:
        now = time.monotonic()
        if type(terminal_ms) is not int:
            raise RuntimeError('SMS_TERMINAL_DEADLINE_INVALID')
        left = (terminal_ms * 1_000_000 - time.time_ns()) / 1e9
        if not 0 < left <= 900:
            raise RuntimeError('SMS_TERMINAL_DEADLINE_EXPIRED')
        deadline = min(deadline, now + left)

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
        if restored is not None:
            from erp_sms_restored_custody import _observe_restored_source
            check(terminal and not pre and expected_scope is not None and _writers.get() is None)
            retained = _observe_restored_source(expected_scope, *restored, read, live)
            check(retained == restored[0] and _writers.get() is None)
        elif pre:
            from erp_sms_initial_admission import _hold_before_sms
            with _hold_before_sms(operation=expected_scope[0], target=expected_scope[1],
                                  checkpoint_sha256=expected_scope[2], read=read,
                                  live=live, deadline=deadline) as delivery:
                check(live() and re.fullmatch('[a-f0-9]{64}', delivery))
        else:
            if terminal:
                from erp_sms_terminal_archive import _hold_terminal_source
                context = _hold_terminal_source(read, live, deadline, expected_scope)
            else:
                context = _hold_initial_source(read=read, live=live, deadline=deadline)
            with context as observation:
                before = observation.binding()
                live()
                retained = None
                if expected_scope is not None:
                    from erp_sms_custody import retain_authenticated_receipt
                    check(_writers.get() is None and observation.release_scope() == expected_scope)

                    class ReceiptOwner:
                        def binding(self):
                            check(_active_custodian() is self and live()
                                  and observation.release_scope() == expected_scope
                                  and observation.binding() == before)
                            return observation.binding()

                        def read_authenticated_receipts(self):
                            self.binding()
                            pair = observation.readback()
                            keys = {'installation_bytes', 'installation_sha256'}
                            if terminal:
                                keys.update(('latest_bytes', 'latest_sha256'))
                            check(set(pair) == keys)
                            self.binding()
                            return pair

                    # Reject directory drift between the large ciphertext
                    # comparison and the first append, under the same locks.
                    from erp_sms_custody_preflight import check_initial_sms_custody
                    if not terminal:
                        check_initial_sms_custody()
                    writer = ReceiptOwner()
                    token = _writers.set(writer)
                    try:
                        retained = retain_authenticated_receipt()
                        key = 'latest_sha256' if terminal else 'installation_sha256'
                        check(retained == writer.read_authenticated_receipts()[key])
                    finally:
                        _writers.reset(token)
                check(observation.binding() == before)
        check(seen)
        # Both locks and the observation scope have exited successfully.
        # ACK closes the transport only. The relay must still verify our exit.
        if pre:
            send(b'DRAIN ' + delivery.encode('ascii') + b'\n')
        elif expected_scope is None:
            check(retained is None)
        else:
            check(type(retained) is str and re.fullmatch('[a-f0-9]{64}', retained))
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
