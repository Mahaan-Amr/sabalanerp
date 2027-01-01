"""Bounded carrier for the two long-running production observer SSH connections.

OpenSSH still owns authentication, encryption, channel lifetime and exit status.
Only the outer byte carrier may reconnect. There is one connection to local
sshd per observer, no network listener, command retry or saved session.
"""
import base64
import hashlib
import os
from pathlib import Path
import queue
import re
import secrets
import socket
import struct
import subprocess
import sys
import threading
import time
import zlib

_HEADER = struct.Struct('!QQI')
_CHUNK = 32768
_LIMIT = 16 * _CHUNK
_GAP = 45
# Covers checkpoint creation and potential return. Reconnects never reset the owner clock.
_LIFETIME = 105 * 60


class Hold(Exception):
    pass


def require(ok):
    if not ok:
        raise Hold()


class Window:
    """Offsets count encrypted bytes delivered to the original SSH stream."""
    def __init__(self):
        self.acked = self.sent = self.rx = self.high = 0
        self.pending = bytearray()

    def append(self, data):
        require(0 < len(data) <= _CHUNK and len(self.pending) + len(data) <= _LIMIT)
        self.pending.extend(data)

    def restart(self):
        self.sent = self.acked

    def frame(self):
        at = self.sent - self.acked
        data = self.pending[at:at + _CHUNK]
        result = _HEADER.pack(self.sent, self.rx, len(data)) + data
        self.sent += len(data)
        self.high = max(self.high, self.sent)
        return bytes(result)

    def accept(self, packet):
        require(len(packet) >= _HEADER.size)
        offset, ack, size = _HEADER.unpack_from(packet)
        require(offset <= self.rx and self.acked <= ack <= self.high and
                size == len(packet) - _HEADER.size and size <= _CHUNK)
        data = packet[_HEADER.size + self.rx - offset:]
        self.rx += len(data)
        del self.pending[:ack - self.acked]
        self.acked = ack
        self.sent = max(self.sent, ack)
        return data


def write_all(fd, data):
    view = memoryview(data)
    while view:
        try:
            n = os.write(fd, view)
        except BlockingIOError:
            import select
            if select.select([], [fd], [], 4)[1]:
                continue
            raise
        require(n > 0)
        view = view[n:]


def _pump(fd, events, tag, stop, backlog):
    try:
        while not stop.is_set():
            data = os.read(fd, _CHUNK)
            if backlog is not None:
                backlog.put(data)
                events.put((None, None))
            else:
                events.put((tag, data))
            if not data:
                return
    except OSError:
        if backlog is not None:
            backlog.put(b'')
            events.put((None, None))
        else:
            events.put((tag, b''))


def _reader(fd, events, tag, backlog=None):
    stop = threading.Event()
    threading.Thread(target=_pump, args=(fd, events, tag, stop, backlog), daemon=True).start()
    return stop


class End(Exception):
    """EOF on the permanent stream is terminal."""


class Lost(Exception):
    """Only a physical carrier loss is recoverable."""


class Channel:
    def __init__(self, source, sink):
        self.window = Window()
        self.sink = sink
        self.events = queue.Queue(64)
        self.backlog = queue.Queue(8)
        self.permanent = _reader(source, self.events, None, self.backlog)
        self.ended = False
        self.end = time.monotonic() + _LIFETIME
        self.until = time.monotonic() + _GAP
        self.epoch = 0

    def exchange(self, source, sink):
        self.epoch += 1
        epoch = self.epoch
        self.window.restart()
        buf = bytearray()
        stop = _reader(source, self.events, epoch)
        try:
            next_send = 0
            last = time.monotonic()
            while True:
                now = time.monotonic()
                require(now < min(self.end, self.until))
                if now - last > 9:
                    raise Lost()
                if not self.ended and len(self.window.pending) <= _LIMIT - _CHUNK:
                    try:
                        data = self.backlog.get_nowait()
                    except queue.Empty:
                        pass
                    else:
                        if data:
                            self.window.append(data)
                            next_send = 0
                        else:
                            self.ended = True
                if self.ended and not self.window.pending:
                    try:
                        write_all(sink, _HEADER.pack(self.window.sent, self.window.rx, 0xffffffff))
                    finally:
                        raise End()
                if now >= next_send:
                    try:
                        write_all(sink, self.window.frame())
                    except OSError:
                        raise Lost() from None
                    next_send = now + (0 if self.window.sent < self.window.acked + len(self.window.pending) else 1)
                try:
                    tag, data = self.events.get(timeout=max(0, next_send - time.monotonic()))
                except queue.Empty:
                    continue
                if tag == epoch:
                    if not data:
                        raise Lost()
                    buf.extend(data)
                    while len(buf) >= _HEADER.size:
                        offset, ack, size = _HEADER.unpack_from(buf)
                        if size == 0xffffffff:
                            require(offset == self.window.rx and self.window.acked <= ack <= self.window.high)
                            raise End()
                        require(size <= _CHUNK)
                        length = _HEADER.size + size
                        if len(buf) < length:
                            break
                        payload = self.window.accept(buf[:length])
                        del buf[:length]
                        if payload:
                            write_all(self.sink, payload)
                        if size:
                            next_send = 0
                        last = time.monotonic()
                        self.until = last + _GAP
        finally:
            stop.set()


def _address(token):
    require(re.fullmatch('[0-9a-f]{64}', token))
    return '\0sabalan-observer-' + token


def _peer(sock):
    pid, uid, gid = struct.unpack('3i', sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    require(pid > 1 and uid == gid == 0 and os.geteuid() == 0)


def _host(token):
    """Only a local root SSH carrier may submit its pipe descriptors."""
    import signal
    import stat
    signal.alarm(_LIFETIME)
    with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as server:
        server.bind(_address(token))
        server.listen(1)
        channel = None
        while True:
            left = 8 if channel is None else channel.until - time.monotonic()
            require(left > 0)
            server.settimeout(left)
            with server.accept()[0] as peer:
                _peer(peer)
                peer.settimeout(4)
                phase, fds, flags, _ = socket.recv_fds(peer, 1, 2)
                require(not flags and len(fds) == 2 and phase == (b'N' if channel is None else b'R'))
                require(all(stat.S_ISFIFO(os.fstat(fd).st_mode) for fd in fds))
                if channel is None:
                    target = socket.create_connection(('127.0.0.1', 22), timeout=4)
                    target.settimeout(None)
                    channel = Channel(target.fileno(), target.fileno())
                try:
                    # Discard only a stalled attachment, never the inner stream.
                    os.set_blocking(fds[1], False)
                    channel.exchange(*fds)
                except Lost:
                    pass
                except End:
                    return
                finally:
                    for fd in fds:
                        os.close(fd)


def _attach(token, initial):
    # The authenticated root shell remains alive until the owner closes this
    # attachment. It cannot select a destination or request new SSH commands.
    import signal
    signal.alarm(_LIFETIME)
    with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as peer:
        for attempt in range(60 if initial else 1):
            try:
                peer.connect(_address(token))
                break
            except ConnectionRefusedError:
                time.sleep(.05)
        else:
            raise Hold()
        _peer(peer)
        require(socket.send_fds(peer, [b'N' if initial else b'R'], [0, 1]) == 1)
        require(peer.recv(1) == b'')


def _bootstrap(script):
    data = base64.b64encode(zlib.compress(script.encode(), 9)).decode()
    return "import base64,zlib;exec(zlib.decompress(base64.b64decode(\"" + data + "\")))"


def _carrier(token, initial, remote_source):
    endpoint = _bootstrap(remote_source + '\n_host("' + token + '")')
    launch = ''
    if initial:
        launch = ("subprocess.run(['/usr/bin/systemd-run','--quiet','--service-type=exec',"
                  "'--unit=sabalan-observer-" + token + "','--collect','--property=Restart=no',"
                  f"'--property=RuntimeMaxSec={_LIFETIME}','--property=UMask=0077','--property=LimitCORE=0',"
                  "'--property=StandardOutput=null','--property=StandardError=null',"
                  "'/usr/bin/python3','-ISB','-c'," + repr(endpoint) + "],check=True)\n")
    program = remote_source + '\n' + launch + '_attach("' + token + '",' + str(initial) + ')'
    return [r'C:\Windows\System32\OpenSSH\ssh.exe', '-T', '-a', '-x', '-l', 'root',
            '-oBatchMode=yes', '-oIdentitiesOnly=yes', '-oStrictHostKeyChecking=yes',
            '-oUpdateHostKeys=no', '-oClearAllForwardings=yes', '-oControlPath=none',
            '-oConnectTimeout=5', '-oConnectionAttempts=1', '-oServerAliveInterval=3',
            '-oServerAliveCountMax=2', 'sabalan-prod',
            "exec /usr/bin/python3 -ISB -c '" + _bootstrap(program) + "'"]


def _carrier_environment(environ):
    # Win32 OpenSSH passes its descriptor map to ProxyCommand. A second
    # ssh.exe must use the new Popen pipes, never the parent session's map.
    return {k: v for k, v in environ.items() if not k.upper().endswith('_POSIX_FD_STATE')}


def _client(source):
    import msvcrt
    for fd in (0, 1):
        msvcrt.setmode(fd, os.O_BINARY)
    token = secrets.token_hex(32)
    channel = Channel(0, 1)
    initial = True
    while time.monotonic() < min(channel.end, channel.until):
        cmd = _carrier(token, initial, source)
        require(len(subprocess.list2cmdline(cmd)) < 30000)
        with subprocess.Popen(cmd, stdin=-1, stdout=-1, stderr=subprocess.DEVNULL,
                              env=_carrier_environment(os.environ), creationflags=subprocess.CREATE_NO_WINDOW, bufsize=0) as outer:
            done = threading.Event()

            def watch(proc=outer, stop=done):
                while not stop.wait(.25):
                    if time.monotonic() >= min(channel.until, channel.end):
                        proc.kill()
                        break

            thread = threading.Thread(target=watch, daemon=True)
            thread.start()
            try:
                channel.exchange(outer.stdout.fileno(), outer.stdin.fileno())
            except End:
                return
            except Lost:
                # A failed first attachment never authorizes a second launch.
                initial = False
            finally:
                done.set()
                thread.join()
                if outer.poll() is None:
                    outer.kill()
                outer.wait(timeout=3)
        time.sleep(.5)
    raise Hold()


if __name__ == '__main__':
    try:
        require(os.name == 'nt' and len(sys.argv) == 2 and sys.flags.isolated and
                sys.flags.no_site and sys.dont_write_bytecode and not sys.flags.optimize)
        raw = Path(__file__).read_bytes()
        require(hashlib.sha256(raw).hexdigest() == sys.argv[1])
        _client(raw.decode().split('\ndef _bootstrap(')[0])
    except BaseException:
        sys.exit(1)
