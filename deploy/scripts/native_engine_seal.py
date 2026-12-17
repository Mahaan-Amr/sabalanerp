"""Private cold metadata envelope. Caller supplies trusted evidence and key pin
out of band, owns binary streams and must discard failed output.
"""
from copy import deepcopy
import functools
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import re
import stat
import zlib

from cryptography.exceptions import InvalidTag, UnsupportedAlgorithm
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

from docker_engine_controller import Blocked, require
from native_engine_cold import ROOTS, _identity
from native_engine_pack import _private

_MAGIC = b'SABALAN-COLD-1\0'
_CHUNK = 1024 * 1024
METADATA_LIMIT = 8 * _CHUNK


def _oaep():
    return padding.OAEP(mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None)


def _canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()


def _aad(operation, evidence, pin, public):
    require(isinstance(public, rsa.RSAPublicKey) and public.key_size >= 2048)
    der = public.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
    require(hashlib.sha256(der).hexdigest() == pin)
    require(re.fullmatch(r'[a-zA-Z0-9_-]{1,128}', operation))
    require(evidence['complete_recovery'] is False and re.fullmatch('[a-f0-9]{64}', evidence['sha256']))
    size = evidence['archive'][5]
    require(type(size) is int and 0 < size <= (1 << 36) - 32)  # GCM per-message limit
    return _canonical([operation, evidence, pin]), size, evidence['sha256']


def _read(source, size, guard):
    data = bytearray()
    while len(data) < size:
        guard()
        chunk = source.read(size - len(data))
        require(chunk and len(chunk) <= size - len(data))
        data.extend(chunk)
    return bytes(data)


def _write(destination, data, guard):
    pending = memoryview(data)
    while pending:
        guard()
        count = destination.write(pending)
        require(type(count) is int and 0 < count <= len(pending))
        pending = pending[count:]


def _protected(fn):
    @functools.wraps(fn)
    def checked(*args, **kwargs):
        try:
            return fn(*args, **kwargs)
        except (KeyError, IndexError, InvalidTag, UnsupportedAlgorithm, zlib.error, ValueError, TypeError, OSError):
            raise Blocked('Cold envelope unavailable') from None
    return checked


@_protected
def seal_cold(source, destination, *, operation, evidence, public_pem, pin, guard):
    """Encrypt a verified archive or its verified gzip representation. No path, transport or durability authority."""
    guard()
    public = serialization.load_pem_public_key(public_pem)
    aad, size, expected = _aad(operation, evidence, pin, public)
    key, nonce = os.urandom(32), os.urandom(12)
    header = _MAGIC + nonce + public.encrypt(key, _oaep())
    cipher = Cipher(algorithms.AES(key), modes.GCM(nonce)).encryptor()
    cipher.authenticate_additional_data(header + aad)
    sealed = hashlib.sha256(header)
    _write(destination, header, guard)
    clear = hashlib.sha256()
    remaining = size
    while remaining:
        chunk = _read(source, min(remaining, _CHUNK), guard)
        remaining -= len(chunk)
        clear.update(chunk)
        encrypted = cipher.update(chunk)
        _write(destination, encrypted, guard)
        sealed.update(encrypted)
    guard()
    require(source.read(1) == b'' and clear.hexdigest() == expected)
    cipher.finalize()
    _write(destination, cipher.tag, guard)
    destination.flush()
    sealed.update(cipher.tag)
    guard()
    return dict(sha256=sealed.hexdigest(), size=len(header) + size + 16,
                complete_recovery=False)


class _Original:
    """Consume exactly one gzip member internally, with a bounded expansion per guard."""
    def __init__(self, evidence):
        require(evidence['compression'] == 'gzip' and evidence['name'] in ('cold.tar', 'writable.tar'))
        original = evidence['original']
        self.remaining = original['archive'][5]
        self.expected = original['sha256']
        require(original['complete_recovery'] is False and re.fullmatch('[a-f0-9]{64}', self.expected))
        require(type(self.remaining) is int and self.remaining > 0)
        self.decoder = zlib.decompressobj(wbits=31)
        self.digest = hashlib.sha256()

    def update(self, data, guard, output):
        while data:
            guard()
            require(not self.decoder.eof)
            chunk = self.decoder.decompress(data, min(_CHUNK, self.remaining + 1))
            self.remaining -= len(chunk)
            require(self.remaining >= 0 and not self.decoder.unused_data)
            self.digest.update(chunk)
            if output is not None:
                _write(output, chunk, guard)
            data = self.decoder.unconsumed_tail

    def verify(self):
        require(self.decoder.eof and self.remaining == 0 and self.digest.hexdigest() == self.expected)


@_protected
def verify_sealed(source, *, operation, evidence, private_pem, pin, guard):
    """Hash plaintext internally. Release only ciphertext identity after authentication."""
    return _decrypt(source, operation, evidence, private_pem, pin, guard, None)


@_protected
def verify_metadata(source, *, operation, evidence, private_pem, pin, guard):
    """Return ciphertext receipt and authenticated, bounded raw metadata bytes."""
    frozen = deepcopy(evidence)
    require(frozen['name'] == 'metadata.json' and 'compression' not in frozen
            and 'original' not in frozen and frozen['archive'][5] <= METADATA_LIMIT)
    with BytesIO() as output:
        receipt = _decrypt(source, operation, frozen, private_pem, pin, guard, output)
        require(_canonical(frozen) == _canonical(evidence))
        return receipt, output.getvalue()


def _decrypt(source, operation, evidence, private_pem, pin, guard, output):
    guard()
    private = serialization.load_pem_private_key(private_pem, password=None)
    require(isinstance(private, rsa.RSAPrivateKey))
    aad, size, expected = _aad(operation, evidence, pin, private.public_key())
    original = _Original(evidence) if 'compression' in evidence or 'original' in evidence else None
    start = len(_MAGIC) + 12
    header = _read(source, start + (private.key_size + 7) // 8, guard)
    require(header.startswith(_MAGIC))
    key = private.decrypt(header[start:], _oaep())
    require(len(key) == 32)
    cipher = Cipher(algorithms.AES(key), modes.GCM(header[len(_MAGIC):start])).decryptor()
    cipher.authenticate_additional_data(header + aad)
    sealed = hashlib.sha256(header)
    clear = hashlib.sha256()
    remaining = size
    while remaining:
        chunk = _read(source, min(remaining, _CHUNK), guard)
        sealed.update(chunk)
        decrypted = cipher.update(chunk)
        clear.update(decrypted)
        if original:
            original.update(decrypted, guard, output)
        elif output is not None:
            _write(output, decrypted, guard)
        remaining -= len(chunk)
    tag = _read(source, 16, guard)
    require(cipher.finalize_with_tag(tag) == b'')
    guard()
    require(source.read(1) == b'')
    sealed.update(tag)
    require(clear.hexdigest() == expected)
    if original:
        original.verify()
    guard()
    return dict(sha256=sealed.hexdigest(), size=len(header) + size + 16,
                complete_recovery=False)


def _scratch(directory):
    require(hasattr(os, 'O_TMPFILE') and os.geteuid() == 0 and isinstance(directory, Path)
            and directory.is_absolute() and '..' not in directory.parts
            and not any(directory.is_relative_to(Path('/') / root) for root in ROOTS)
            and directory.resolve(strict=True) == directory)
    owner = directory.lstat()
    require(stat.S_ISDIR(owner.st_mode) and owner.st_uid == 0 and stat.S_IMODE(owner.st_mode) == 0o700)
    for parent in directory.parents:
        p = parent.lstat()
        require(p.st_uid == 0 and (not p.st_mode & 0o022 or p.st_mode & stat.S_ISVTX))
    return owner


@_protected
def recover_cold(source, directory, *, operation, evidence, receipt, private_pem, pin, guard):
    """Publish one authenticated archive in supervised private Linux scratch.

    Receipt pins the exact ciphertext. Raw evidence must include name at sealing time. Caller discards failed scratch.
    """
    frozen = deepcopy(evidence)
    pinned = _canonical(receipt)
    name = frozen['name']
    require(name in ('cold.tar', 'writable.tar'))
    original = frozen.get('original', frozen)
    require(isinstance(original, dict) and original.get('name', name) == name
            and 'compression' not in original and 'original' not in original)
    guard()
    owner = _scratch(directory)
    fd = os.open(directory, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        require(os.path.samestat(owner, os.fstat(fd)))
        with os.fdopen(os.open('.', os.O_TMPFILE | os.O_RDWR, 0o600, dir_fd=fd), 'w+b') as out:
            sealed = _decrypt(source, operation, frozen, private_pem, pin, guard, out)
            require(_canonical(sealed) == pinned)
            out.flush()
            os.fsync(out.fileno())
            created = os.fstat(out.fileno())
            require(created.st_size == original['archive'][5] and created.st_nlink == 0
                    and stat.S_IMODE(created.st_mode) == 0o600)
            out.seek(0)
            digest = hashlib.sha256()
            remaining = created.st_size
            while remaining:
                chunk = _read(out, min(remaining, _CHUNK), guard)
                digest.update(chunk)
                remaining -= len(chunk)
            guard()
            require(digest.hexdigest() == original['sha256']
                    and _identity(created) == _identity(os.fstat(out.fileno())))
            require(_canonical(receipt) == pinned)
            require(_canonical(evidence) == _canonical(frozen) and os.path.samestat(owner, _scratch(directory)))
            # linkat follows the proc fd to the unnamed inode, never replacing an entry.
            os.link(f'/proc/self/fd/{out.fileno()}', name, dst_dir_fd=fd, follow_symlinks=True)
            os.fsync(fd)
            identity = _private(directory / name)
            require(identity == _identity(os.fstat(out.fileno())))
            return dict(original, archive=identity)
    finally:
        os.close(fd)
