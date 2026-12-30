"""Private primary-side reader for the local systemd deployment owner."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import select
import socket
import stat
import struct
import time


_SOCKET = Path('/var/lib/sabalan-blue-green/sms-source.sock')
_LOCK = Path('/opt/sabalanerp/.deploy-state/deployment.lock')
_LIMIT = 96 * 1024 * 1024
_CRED = struct.Struct('=iII')


def _require(ok):
    if not ok:
        raise ValueError('ERP_SMS_SOURCE_PEER_UNPROVEN')


def _node(path):
    for parent in path.parents:
        info = parent.lstat()
        _require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022)
    info = path.lstat()
    _require(info.st_uid == 0 and info.st_nlink == 1 and not info.st_mode & 0o022)
    return info


def _endpoint(reader):
    _require(type(reader) is bool)
    return _SOCKET.with_name('reader-observation.sock') if reader else _SOCKET


def _socket_pin(*, reader=False):
    info = _node(_endpoint(reader))
    _require(stat.S_ISSOCK(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o600)
    return info.st_dev, info.st_ino, info.st_ctime_ns


def _peer(stream, *, reader=False):
    pid, uid, gid = _CRED.unpack(stream.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, _CRED.size))
    _require(pid > 1 and uid == gid == 0 and stream.getpeername() == str(_endpoint(reader)))
    return _systemd_owner(pid)


def _systemd_owner(pid):
    _require(type(pid) is int and pid > 1)
    proc = Path('/proc') / str(pid)
    status = (proc / 'status').read_bytes()
    for key in (b'Uid', b'Gid'):
        _require(re.search(rb'^' + key + rb':[ \t]+0(?:[ \t]+0){3}$', status, re.M))
    # Field 22 follows the parenthesized comm, which may contain spaces or ')'.
    fields = (proc / 'stat').read_bytes().rsplit(b') ', 1)[1].split()
    _require(fields[1] == b'1' and fields[0] not in (b'Z', b'X') and fields[19].isdigit())
    group = (proc / 'cgroup').read_bytes()
    _require(re.fullmatch(rb'0::/system\.slice/sabalan-erp-[0-9a-f]{64}\.service\n', group))

    named = _node(_LOCK)
    fd = proc / 'fd/9'
    _require(stat.S_ISREG(named.st_mode) and os.path.samestat(named, fd.stat()))
    locks = [line for line in (proc / 'fdinfo/9').read_text('ascii').splitlines() if line.startswith('lock:')]
    record, = locks
    match = re.fullmatch(rf'lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+{pid}\s+'
                         rf'([0-9a-f]+):([0-9a-f]+):{named.st_ino}\s+0\s+EOF', record)
    _require(match and int(match[1], 16) == os.major(named.st_dev)
             and int(match[2], 16) == os.minor(named.st_dev)
             and os.path.samestat(named, fd.stat()) and os.path.samestat(named, _node(_LOCK)))
    return pid, fields[19], group, named.st_dev, named.st_ino


def _unique(pairs):
    result = dict(pairs)
    _require(len(result) == len(pairs))
    return result


@contextmanager
def _connect_source(*, terminal_deadline=None):
    """Yield read(nonce: str) -> bytes. The owner holds FD9 through the close handshake."""
    client = os.getpid()
    _require(os.getresuid() == os.getresgid() == (0, 0, 0))
    endpoint = _socket_pin()
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as stream:
        stream.settimeout(30)
        stream.connect(str(_SOCKET))
        peer = _peer(stream)
        pidfd = os.pidfd_open(peer[0])
        try:
            watch = select.poll()
            watch.register(pidfd, select.POLLIN)

            def guard():
                _require(os.getpid() == client and os.getresuid() == os.getresgid() == (0, 0, 0)
                         and not watch.poll(0) and _socket_pin() == endpoint
                         and _peer(stream) == peer and not watch.poll(0))

            def receive(limit, deadline):
                guard()
                left = deadline - time.monotonic()
                _require(left > 0)
                stream.settimeout(left)
                chunk = stream.recv(limit)
                guard()
                return chunk

            guard()
            ready = True

            def read(nonce):
                nonlocal ready
                _require(ready)
                ready = False
                try:
                    _require(type(nonce) is str and re.fullmatch('[0-9a-f]{64}', nonce))
                    guard()
                    stream.settimeout(30)
                    stream.sendall(b'READ ' + nonce.encode('ascii') + b'\n')
                    deadline = terminal_deadline if terminal_deadline is not None else time.monotonic() + 120
                    line = bytearray()
                    while True:
                        chunk = receive(min(256 * 1024, _LIMIT + 1 - len(line)), deadline)
                        _require(chunk and len(line) + len(chunk) <= _LIMIT and chunk.isascii() and b'\r' not in chunk)
                        line.extend(chunk)
                        if b'\n' in chunk:
                            _require(chunk.endswith(b'\n') and chunk.count(b'\n') == 1)
                            break
                    value = json.loads(line.decode('ascii'), object_pairs_hook=_unique,
                                       parse_constant=lambda _: _require(False))
                    _require(type(value) is dict and value.get('nonce') == nonce)
                    raw = bytes(line)
                    guard()
                    ready = True
                    return raw
                except Exception:
                    raise ValueError('ERP_SMS_SOURCE_PEER_UNPROVEN') from None

            try:
                def bind_result(frame):
                    nonlocal ready
                    _require(ready and len(frame) <= 8192 and re.fullmatch(
                        rb'(?:(?:STORED|DRAIN) [a-f0-9]{64}|ISSUE [a-f0-9]{64} [A-Za-z0-9+/]+={0,2})\n', frame))
                    ready = False
                    guard()
                    stream.sendall(frame)
                    deadline = terminal_deadline if terminal_deadline is not None else time.monotonic() + 120
                    remaining = b'BOUND\n'
                    while remaining:
                        piece = receive(len(remaining), deadline)
                        _require(piece and remaining.startswith(piece))
                        remaining = remaining[len(piece):]
                    ready = True

                yield read, bind_result
                _require(ready)
                ready = False
                guard()
                stream.settimeout(30)
                stream.sendall(b'CLOSE\n')
                _require(receive(1, time.monotonic() + 30) == b'')
                stream.shutdown(socket.SHUT_WR)
            finally:
                ready = False
        finally:
            os.close(pidfd)
