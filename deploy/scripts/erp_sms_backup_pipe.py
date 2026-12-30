"""Backup comparison only. The guardian authenticates both endpoints before entry."""
import fcntl
import os
import re
import select
import stat
import threading
import time

from erp_sms_initial_source import _hold_initial_source


def _compare_pipe():
    """Use only the guardian's private pipes. No receipt or admission is returned."""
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
        pins = descriptors()
        idle = select.poll()
        idle.register(0, select.POLLIN)
        idle.register(1, 0)  # POLLERR/HUP/NVAL remain observable without POLLOUT.
        seen = set()
        live()
        # The context performs fresh comparisons on both entry and exit.
        with _hold_initial_source(read=read, live=live, deadline=deadline):
            live()
        check(seen)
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
