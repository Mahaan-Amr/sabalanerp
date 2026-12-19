"""Private, operation-specific Engine backup enrollment under deployment fd 9."""
import json
import os
from pathlib import Path
import re
import stat
import time
from types import MappingProxyType

from cryptography.hazmat.primitives import serialization as keys
from cryptography.hazmat.primitives.asymmetric import ed25519, rsa

from docker_engine_controller import Blocked, require
from native_engine_admission import ROOT, RUNTIME, NativeEngineAdmission, _digest, _encode, _read
from native_engine_session import ENV
from native_engine_packages import _trusted
from native_host_packages import _lock


def _backup_keys(host, env):
    def value(name):
        prefix = 'DEPLOYMENT_BACKUP_' + name + '='
        line, = [line for line in env.decode().splitlines() if line.startswith(prefix)]
        return line[len(prefix):]

    require(host == value('HOST'))
    return [Path(value(name)) for name in ('SSH_KEY_FILE', 'OPERATIONS_SSH_KEY_FILE')]


def _fingerprint(data):
    key = keys.load_ssh_private_key(data, password=None)
    return _digest(key.public_key().public_bytes(keys.Encoding.DER, keys.PublicFormat.SubjectPublicKeyInfo))


def _stamp(path):
    info = _trusted(path)
    return info.st_dev, info.st_ino, info.st_ctime_ns, info.st_size


def _directory(path):
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == info.st_gid == 0
            and stat.S_IMODE(info.st_mode) == 0o700 and info.st_dev == Path('/').stat().st_dev)
    return info.st_dev, info.st_ino


class NativeEngineCustody:
    def __init__(self, admission):
        try:
            self._lock = _lock()
            self._root = _directory(ROOT)
            for parent in ROOT.parents:
                info = parent.lstat()
                require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022)
            self._scratch = None
            self._failed = False
            self._files = {}

            def read(path, limit=16384):
                self._files[path] = _stamp(path)
                return _read(path, limit)

            require(type(admission) is NativeEngineAdmission)
            admission.settings()
            self.operation = admission.binding[0]
            raw = read(RUNTIME/'engine-custody.json')
            policy = json.loads(raw)
            host, port, timeout = policy['host'], policy['port'], policy['timeout']
            require(re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}', host)
                    and type(port) is int and 0 < port <= 65535
                    and type(timeout) is int and 0 < timeout <= 86400)
            self.deadline = time.monotonic() + timeout
            self.public_pem = read(RUNTIME/'engine-public.pem')
            public = keys.load_pem_public_key(self.public_pem)
            fmt = keys.PublicFormat.SubjectPublicKeyInfo
            require(isinstance(public, rsa.RSAPublicKey) and public.key_size >= 2048
                    and public.public_bytes(keys.Encoding.PEM, fmt) == self.public_pem)
            self.pin = _digest(public.public_bytes(keys.Encoding.DER, fmt))
            hosts = RUNTIME/'engine-known_hosts'
            known = read(hosts)
            name = host if port == 22 else f'[{host}]:{port}'
            key = keys.load_ssh_public_key(known.split(b' ', 1)[1])
            require(isinstance(key, ed25519.Ed25519PublicKey)
                    and known == name.encode()+b' '+key.public_bytes(keys.Encoding.OpenSSH,
                                                                     keys.PublicFormat.OpenSSH)+b'\n')

            def endpoint(role):
                return MappingProxyType(dict(host=host, port=port, user='sabalan-engine-'+role,
                                             identity=RUNTIME/('engine-'+role), known_hosts=hosts))

            self.transfer = endpoint('transfer')
            self.verifier = endpoint('verifier')
            transfer, verifier = (read(ep['identity']) for ep in (self.transfer, self.verifier))
            backup = _backup_keys(host, read(ENV, 1024**2))
            existing = [read(path, 65536) for path in backup]
            identities = set(map(_fingerprint, [transfer, verifier, *existing]))
            require(len(identities | {self.pin, _digest(key.public_bytes(keys.Encoding.DER, fmt))}) == 6)
            require(raw == _encode(dict(format='sabalan-engine-custody/v1', operation=self.operation,
                    admission=admission.pin, host=host, port=port, timeout=timeout, pin=self.pin,
                    transfer=_digest(transfer), verifier=_digest(verifier), knownHosts=_digest(known))))
            self.check()
        except Exception:
            raise Blocked('Native Engine recovery custody unavailable') from None

    def check(self):
        try:
            require(not self._failed and time.monotonic() < self.deadline and self._lock == _lock()
                    and self._root == _directory(ROOT)
                    and all(_stamp(path) == stamp for path, stamp in self._files.items()))
            path = ROOT/('recovery-' + self.operation)
            if self._scratch is not None:
                require(self.directory == path and self._scratch == _directory(path))
                path = path/'bulk.enc'
            # No previous workspace before exclusive creation, no local bulk
            # envelope afterwards. A dangling symlink also blocks custody.
            try:
                path.lstat()
            except FileNotFoundError:
                pass
            else:
                raise Blocked('Unexpected Engine recovery artifact')
        except Exception:
            self._failed = True
            raise Blocked('Native Engine recovery custody changed') from None

    def open(self, operation):
        try:
            self.check()
            require(operation == self.operation and self._scratch is None)
            self.directory = ROOT/('recovery-' + operation)
            self.directory.mkdir(mode=0o700)
            self._scratch = _directory(self.directory)
            fd = os.open(ROOT, os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
            self.check()
            return self
        except Exception:
            self._failed = True
            raise Blocked('Native Engine recovery custody unavailable') from None
