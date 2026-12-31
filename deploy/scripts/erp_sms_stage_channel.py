"""One authenticated stage stream. No release commands, grants or delivery data."""
from contextlib import contextmanager
import os
import re
import select
import socket
import stat
import time

from erp_sms_admin_channel import _admin_session
from erp_sms_source_peer import _CRED, _SOCKET, _node, _require, _socket_pin, _systemd_owner


_PATH = _SOCKET.with_name('sms-stage.sock')
_STAGES = (b'BOUND\n', b'BEFORE\n', b'AFTER\n', b'TERMINAL\n', b'DONE\n')


def _matches_stage(frame, expected):
    if expected == b'BOUND\n':
        return re.fullmatch(rb'BOUND [a-f0-9]{64}\n', frame) is not None
    if expected != b'TERMINAL\n':
        return frame == expected
    restored = re.fullmatch(rb'RESTORED ([1-9][0-9]{12}) ([1-9][0-9]{0,9})\n', frame)
    if restored:
        return int(restored[2]) <= 4294967295 and 0 < int(restored[1]) - time.time_ns() // 1_000_000 <= 900000
    return (re.fullmatch(rb'TERMINAL [1-9][0-9]{12}\n', frame) is not None
            and 0 < int(frame[9:-1]) - time.time_ns() // 1_000_000 <= 900000)


def _scope(operation, target, unit):
    _require(re.fullmatch('deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release', operation)
             and re.fullmatch('[a-f0-9]{40}', target) and re.fullmatch('[a-f0-9]{64}', unit))
    return (operation + ' ' + target + ' ' + unit).encode('ascii')


def _endpoint():
    info = _node(_PATH)
    _require(stat.S_ISSOCK(info.st_mode) and info.st_gid == 0 and stat.S_IMODE(info.st_mode) == 0o600)
    return info.st_dev, info.st_ino, info.st_ctime_ns


def _credentials(stream):
    pid, uid, gid = _CRED.unpack(stream.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, _CRED.size))
    _require(pid > 1 and uid == gid == 0)
    return pid


def _send_private_frame(stream, check):
    """One bounded workstation response on the original authenticated SSH pipe."""
    buf = bytearray(4098)
    try:
        until = time.monotonic() + 8
        ready = select.poll()
        ready.register(0, select.POLLIN)
        check()
        _require(os.write(1, b'PC03\n') == 5)
        offset = 0
        while offset < len(buf):
            check()
            _require(ready.poll(max(0, int((until-time.monotonic())*1000))) == [(0, select.POLLIN)])
            n = os.readv(0, [memoryview(buf)[offset:]])
            _require(n > 0 and time.monotonic() < until)
            offset += n
        length = int.from_bytes(buf[:2], 'big')
        _require(0 < length <= 4096 and not any(memoryview(buf)[2+length:]) and not ready.poll(0))
        check()
        _require(stream.send(memoryview(buf)[2:2+length]) == length)
        check()
    finally:
        buf[:] = bytes(len(buf))


def _watch(operation, target, unit, release):
    """Run on a dedicated primary SSH connection before the systemd launch."""
    from erp_sms_biometric_channel import _reviews
    _require(release[1:3] == (operation, target))
    scope = _scope(operation, target, unit)
    admin = _admin_session()
    parent = _PATH.parent
    info = parent.lstat()
    _require(parent.resolve(strict=True) == parent and stat.S_ISDIR(info.st_mode)
             and info.st_uid == info.st_gid == 0 and stat.S_IMODE(info.st_mode) == 0o700)
    # Includes preflight, drain, encrypted transfer and restore verification.
    # This bounds the observer only. No grant or mutation clock is renewed.
    end = time.monotonic() + 3600 + 900
    poll = select.poll()
    poll.register(0, select.POLLIN)
    poll.register(1, 0)
    with _reviews(release, unit, admin) as (requests, accept_review), socket.socket(
            socket.AF_UNIX, socket.SOCK_SEQPACKET) as listener:
        old = os.umask(0o177)
        try:
            listener.bind(str(_PATH))
        finally:
            os.umask(old)
        node = _endpoint()
        try:
            def check():
                admin()
                _require(_endpoint() == node and os.path.samestat(info, parent.lstat())
                         and time.monotonic() < end)

            def wait(stream):
                check()
                poll.register(stream, select.POLLIN)
                try:
                    while True:
                        events = poll.poll(max(0, int((end - time.monotonic()) * 1000)))
                        if events != [(requests.fileno(), select.POLLIN)]:
                            break
                        check()
                        accept_review(owner)
                        check()
                    _require(events == [(stream.fileno(), select.POLLIN)])
                finally:
                    poll.unregister(stream)
                check()

            listener.listen(1)
            check()
            _require(os.write(1, b'LISTEN\n') == 7)
            wait(listener)
            stream, _ = listener.accept()
            with stream:
                listener.close()
                stream.settimeout(10)
                pid = _credentials(stream)
                owner = _systemd_owner(pid)
                _require(owner[2] == ('0::/system.slice/sabalan-erp-' + unit + '.service\n').encode('ascii'))
                pidfd = os.pidfd_open(pid)
                try:
                    poll.register(pidfd, select.POLLIN)
                    poll.register(requests, select.POLLIN)
                    restored = False
                    for stage in (scope, *_STAGES):
                        wait(stream)
                        frame = stream.recv(256)
                        expected = b'HELD\n' if restored and stage == _STAGES[-1] else stage
                        _require(_matches_stage(frame, expected) and _credentials(stream) == pid
                                 and _systemd_owner(pid) == owner)
                        check()
                        if stage == _STAGES[-2]:
                            restored = frame.startswith(b'RESTORED ')
                        if stage == scope:
                            def peer_check():
                                check()
                                _require(_credentials(stream) == pid and _systemd_owner(pid) == owner)
                            _send_private_frame(stream, peer_check)
                        else:
                            if stage in _STAGES[1:-1]:
                                _socket_pin()
                            _require(os.write(1, frame) == len(frame))
                        check()
                        _require(stream.send(frame) == len(frame))
                finally:
                    os.close(pidfd)
        finally:
            _require(_endpoint() == node)
            os.unlink(_PATH)


@contextmanager
def _stage_channel(lock, operation, target):
    """Keep the original SSH observer and original FD9 until independent retention."""
    pid = os.getpid()
    owner = _systemd_owner(pid)
    unit = owner[2].split(b'sabalan-erp-', 1)[1].split(b'.', 1)[0].decode('ascii')
    scope = _scope(operation, target, unit)
    held = lock.check()
    node = _endpoint()
    with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as stream:
        stream.settimeout(10)
        stream.connect(str(_PATH))
        peer = _credentials(stream)
        admin = _admin_session(peer)
        idle = select.poll()
        idle.register(stream, select.POLLIN)
        index = 0
        restored = False

        def guard():
            _require(os.getpid() == pid and lock.check() == held and _systemd_owner(pid) == owner)
            if index < len(_STAGES):
                admin()
                _require(_endpoint() == node and _credentials(stream) == peer and not idle.poll(0))

        def exchange(frame):
            guard()
            _require(stream.send(frame) == len(frame) and stream.recv(256) == frame)

        def notify(stage):
            nonlocal index, restored
            _require(index < len(_STAGES))
            expected = b'HELD\n' if restored and index == len(_STAGES) - 1 else _STAGES[index]
            _require(_matches_stage(stage, expected))
            if index == len(_STAGES) - 2:
                restored = stage.startswith(b'RESTORED ')
            exchange(stage)
            index += 1
            guard()

        guard()
        _require(stream.send(scope) == len(scope))
        buf = bytearray(4097)
        try:
            n = stream.recv_into(buf)
            _require(0 < n <= 4096 and stream.recv(256) == scope)
            del buf[n:]
            guard()
            yield (guard, notify), buf
        finally:
            buf[:] = bytes(len(buf))
        _require(index == len(_STAGES))
        guard()
