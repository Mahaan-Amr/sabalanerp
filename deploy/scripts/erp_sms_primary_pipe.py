"""Primary-side private SSH pipe. ACK means transport closure only."""
import os
import re
import signal
import stat
import sys
import time

from erp_sms_admin_channel import _admin_session
from erp_sms_source_peer import _connect_source


def _read_pipe(terminal_ms=None):
    """Run once in the dedicated isolated interpreter owned by the SSH session."""
    deadline = time.monotonic() + 720
    if terminal_ms is not None:
        now = time.monotonic()
        if type(terminal_ms) is not int:
            raise RuntimeError('SMS_TERMINAL_DEADLINE_INVALID')
        left = (terminal_ms * 1_000_000 - time.time_ns()) / 1e9
        if not 0 < left <= 900:
            raise RuntimeError('SMS_TERMINAL_DEADLINE_EXPIRED')
        deadline = min(deadline, now + left)

    def stop(*_):
        raise SystemExit(1)

    def require(ok):
        if not ok:
            stop()

    try:
        require(sys.flags.isolated and sys.dont_write_bytecode and sys.argv[0] == '-c'
                and os.getresuid() == os.getresgid() == (0, 0, 0))
        ends = tuple(os.fstat(fd) for fd in (0, 1))
        require(all((stat.S_ISFIFO(end.st_mode) or stat.S_ISSOCK(end.st_mode))
                    and not os.isatty(fd) for fd, end in enumerate(ends))
                and not os.path.samestat(ends[1], os.fstat(2)))
        owner = os.getpid()

        def guard():
            require(time.monotonic() < deadline and os.getpid() == owner
                    and os.getresuid() == os.getresgid() == (0, 0, 0)
                    and all(os.path.samestat(end, os.fstat(fd)) for fd, end in enumerate(ends)))

        def send(raw):
            with memoryview(raw) as data:
                pos = 0
                while pos < len(data):
                    guard()
                    count = os.write(1, data[pos:pos + 262144])
                    require(count > 0)
                    pos += count

        # Cover blocked stdin, stdout and the peer's own socket deadlines with
        # one non-renewable timer. Never consume a byte from the next command.
        require(signal.getitimer(signal.ITIMER_REAL) == (0, 0))
        previous = signal.signal(signal.SIGALRM, stop)
        try:
            require(signal.SIGALRM not in signal.pthread_sigmask(signal.SIG_BLOCK, set()))
            remaining = deadline - time.monotonic()
            require(remaining > 0)
            signal.setitimer(signal.ITIMER_REAL, remaining)
            seen = set()
            admin = _admin_session()
            bound = False
            with _connect_source(terminal_deadline=deadline if terminal_ms is not None else None) as (read, bind_result):
                while True:
                    guard()
                    line = bytearray()
                    while len(line) < (8192 if bound == b'DRAIN' else 72):
                        byte = os.read(0, 1)
                        require(byte)
                        line.extend(byte)
                        if byte == b'\n':
                            break
                    if line == b'CLOSE\n':
                        require(seen and os.read(0, 1) == b'')
                        guard()
                        break
                    admin()
                    if bound == b'DRAIN' and line.startswith(b'ISSUE '):
                        require(re.fullmatch(rb'ISSUE [a-f0-9]{64} [A-Za-z0-9+/]+={0,2}\n', line))
                        bind_result(bytes(line))
                        admin()
                        bound = b'ISSUED'
                        send(b'BOUND\n')
                        continue
                    require(not bound)
                    if line.startswith((b'STORED ', b'DRAIN ')):
                        require(seen and re.fullmatch(rb'(STORED|DRAIN) [0-9a-f]{64}\n', line))
                        bind_result(bytes(line))
                        admin()
                        bound = bytes(line.split(b' ', 1)[0])
                        send(b'BOUND\n')
                        continue
                    match = re.fullmatch(rb'READ ([0-9a-f]{64})\n', line)
                    require(match is not None)
                    nonce = match[1].decode('ascii')
                    require(nonce not in seen)
                    seen.add(nonce)
                    guard()
                    raw = read(nonce)
                    require(type(raw) is bytes and 0 < len(raw) <= 96 * 1024**2
                            and raw.endswith(b'\n') and raw.count(b'\n') == 1)
                    send(raw)
                    del raw
            # The source peer has now verified owner EOF under the original FD9.
            send(b'ACK\n')
        finally:
            signal.setitimer(signal.ITIMER_REAL, 0)
            signal.signal(signal.SIGALRM, previous)
    except BaseException:
        raise SystemExit(1) from None
