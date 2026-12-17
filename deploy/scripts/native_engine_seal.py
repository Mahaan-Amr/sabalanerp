"""Private cold metadata envelope. Caller supplies trusted evidence and key pin
out of band, owns binary streams and must discard failed output.
"""
import functools
import hashlib
import json
import os
import re
import zlib

from cryptography.exceptions import InvalidTag, UnsupportedAlgorithm
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

from docker_engine_controller import Blocked, require

_MAGIC = b'SABALAN-COLD-1\0'
_CHUNK = 1024 * 1024


def _oaep():
    return padding.OAEP(mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None)


def _aad(operation, evidence, pin, public):
    require(isinstance(public, rsa.RSAPublicKey) and public.key_size >= 2048)
    der = public.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
    require(hashlib.sha256(der).hexdigest() == pin)
    require(re.fullmatch(r'[a-zA-Z0-9_-]{1,128}', operation))
    require(evidence['complete_recovery'] is False and re.fullmatch('[a-f0-9]{64}', evidence['sha256']))
    size = evidence['archive'][5]
    require(type(size) is int and 0 < size <= (1 << 36) - 32)  # GCM per-message limit
    aad = json.dumps([operation, evidence, pin], sort_keys=True, separators=(',', ':'), allow_nan=False)
    return aad.encode(), size, evidence['sha256']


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

    def update(self, data, guard):
        while data:
            guard()
            require(not self.decoder.eof)
            chunk = self.decoder.decompress(data, min(_CHUNK, self.remaining + 1))
            self.remaining -= len(chunk)
            require(self.remaining >= 0 and not self.decoder.unused_data)
            self.digest.update(chunk)
            data = self.decoder.unconsumed_tail

    def verify(self):
        require(self.decoder.eof and self.remaining == 0 and self.digest.hexdigest() == self.expected)


@_protected
def verify_sealed(source, *, operation, evidence, private_pem, pin, guard):
    """Hash plaintext internally. Release only ciphertext identity after authentication."""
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
            original.update(decrypted, guard)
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
