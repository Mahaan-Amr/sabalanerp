"""Single-object SFTP v3 adapter for the locked Engine transfer account."""
from contextlib import contextmanager
import os
import select
import subprocess
import time

from docker_engine_controller import Blocked, require
from native_engine_transfer import _endpoint

_PACKET = 256 * 1024
_BLOCK = 240 * 1024  # leave room for the handle and packet fields
_SYNC = b'fsync@openssh.com'


def _uint(n):
    return n.to_bytes(4, 'big')


def _string(raw):
    return _uint(len(raw)) + raw


def _take(data):
    require(len(data) >= 4)
    end = 4 + int.from_bytes(data[:4], 'big')
    require(end <= len(data))
    return data[4:end], data[end:]


class _Channel:
    """One outstanding request. Every packet has an absolute I/O deadline."""
    def __init__(self, process, check):
        self.process = process
        self.check = check
        self.sequence = 0

    def _wait(self, readers, writers, deadline):
        while True:
            remaining = min(self.check(), deadline - time.monotonic())
            require(remaining > 0)
            ready, writable, _ = select.select(readers, writers, [], min(1, remaining))
            if ready or writable:
                return

    def _receive(self, length, deadline):
        result = bytearray()
        while len(result) < length:
            self._wait([self.process.stdout], [], deadline)
            part = os.read(self.process.stdout.fileno(), length - len(result))
            require(part)
            result.extend(part)
        return bytes(result)

    def exchange(self, packet):
        deadline = time.monotonic() + 60
        pending = memoryview(_string(packet))
        while pending:
            self._wait([], [self.process.stdin], deadline)
            count = os.write(self.process.stdin.fileno(), pending)
            require(count > 0)
            pending = pending[count:]
        length = int.from_bytes(self._receive(4, deadline), 'big')
        require(5 <= length <= _PACKET)
        return self._receive(length, deadline)

    def start(self):
        reply = self.exchange(bytes([1]) + _uint(3))
        require(reply[:5] == bytes([2]) + _uint(3))
        extensions = memoryview(reply)[5:]
        sync = False
        while extensions:
            name, extensions = _take(extensions)
            version, extensions = _take(extensions)
            if name == _SYNC:
                require(not sync and version == b'1')
                sync = True
        require(sync)

    def request(self, code, body, expected=101):
        self.sequence += 1
        seq = _uint(self.sequence)
        reply = self.exchange(bytes([code]) + seq + body)
        require(reply[1:5] == seq)
        if reply[0] == 101:  # STATUS, including EOF
            status = reply[5:9]
            _, rest = _take(reply[9:])
            _, rest = _take(rest)
            require(not rest and ((expected == 101 and status == _uint(0))
                                  or (expected == 103 and status == _uint(1))))
            return b''
        require(reply[0] == expected and expected in (102, 103))
        value, rest = _take(reply[5:])
        require(value and not rest)
        return value


@contextmanager
def _session(writer, operation, check, bound):
    try:
        require(type(bound) is int and 0 < bound < 2**63)
        argv, root, _ = _endpoint(operation, guard=check, timeout=86400, **writer)
        options = argv[argv.index(f"-oIdentityFile={writer['identity']}"):]
        command = ['/usr/bin/ssh', '-F', '/dev/null', '-T', '-oClearAllForwardings=yes',
                   '-p', str(writer['port']), '-s', *options, 'sftp']
        deadline_all = time.monotonic() + check()

        def remaining_time():
            budget = min(check(), deadline_all - time.monotonic())
            require(budget > 0)
            return budget

        remaining_time()
        child = subprocess.Popen(command, env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'},
                                 stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                 stderr=subprocess.DEVNULL, start_new_session=True)
        try:
            os.set_blocking(child.stdin.fileno(), False)
            channel = _Channel(child, remaining_time)
            channel.start()
            yield channel, (root + '-bulk').encode()
            child.stdin.close()
            deadline = time.monotonic() + 60
            while True:
                remaining = min(remaining_time(), deadline - time.monotonic())
                require(remaining > 0)
                try:
                    require(child.wait(timeout=min(1, remaining)) == 0)
                    break
                except subprocess.TimeoutExpired:
                    continue
            os.set_blocking(child.stdout.fileno(), False)
            require(child.stdout.read(1) == b'' and remaining_time() > 0)
        finally:
            if child.poll() is None:
                try:
                    os.killpg(child.pid, 9)
                except ProcessLookupError:
                    pass
                child.wait(timeout=5)
            child.stdin.close()
            child.stdout.close()
    except (OSError, ValueError, TypeError, KeyError, OverflowError, subprocess.SubprocessError):
        raise Blocked('Engine stream unavailable') from None


class _Object:
    def __init__(self, channel, root, flags, bound):
        self.channel = channel
        self.bound = bound
        self.offset = 0
        attrs = _uint(0) if flags == 1 else _uint(4) + _uint(0o600)
        handle = channel.request(3, _string(root + b'/bulk.enc') + _uint(flags) + attrs, 102)
        require(len(handle) <= 256)
        self.handle = _string(handle)

    def position(self):
        return self.handle + self.offset.to_bytes(8, 'big')


class _Sink(_Object):
    def __init__(self, channel, root, flags, bound):
        super().__init__(channel, root, flags, bound)
        self.pending = bytearray()
        self.failed = False

    def _send(self):
        # Never retry a packet whose acknowledgement is uncertain.
        self.failed = True
        self.channel.request(6, self.position() + _string(self.pending))
        self.offset += len(self.pending)
        self.pending.clear()
        self.failed = False

    def write(self, data):
        data = memoryview(data).cast('B')
        require(not self.failed and self.offset + len(self.pending) + len(data) <= self.bound)
        start = 0
        while start < len(data):
            end = min(len(data), start + _BLOCK - len(self.pending))
            self.pending.extend(data[start:end])
            start = end
            if len(self.pending) == _BLOCK:
                self._send()
        return len(data)

    def flush(self):
        require(not self.failed)
        if self.pending:
            self._send()
        self.failed = True
        self.channel.request(200, _string(_SYNC) + self.handle)
        self.failed = False


class _Source(_Object):
    def read(self, size):
        require(type(size) is int and size >= 0)
        if size == 0:
            return b''
        count = min(_BLOCK, size, self.bound - self.offset or 1)
        data = self.channel.request(5, self.position() + _uint(count), 103)
        require(len(data) <= count and bool(data) == (self.offset < self.bound))
        self.offset += len(data)
        return data


@contextmanager
def upload(writer, operation, check, limit):
    with _session(writer, operation, check, limit) as (channel, root):
        channel.request(14, _string(root) + _uint(4) + _uint(0o700))
        sink = _Sink(channel, root, 2 | 8 | 32, limit)  # WRITE | CREAT | EXCL
        yield sink
        require(sink.offset or sink.pending)
        sink.flush()
        channel.request(4, sink.handle)


@contextmanager
def readback(writer, operation, check, size):
    with _session(writer, operation, check, size) as (channel, root):
        source = _Source(channel, root, 1, size)
        yield source
        require(source.offset == size and source.read(1) == b'')
        channel.request(4, source.handle)
