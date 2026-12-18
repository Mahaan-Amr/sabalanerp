"""Offline v1 bulk envelope. Protect the entire receipt independently.

Magic + RSA-wrapped fresh key, then length-prefixed AES-GCM records of
independent zlib blocks. An authenticated empty record ends the stream.
The trusted header digest pins the wrapped key before any decoding because
any public key holder can otherwise construct valid GCM records.
"""
import hashlib
import os
import zlib

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from docker_engine_controller import require
from native_engine_bulk_pack import pack_bulk, verify_bulk, _protected_stream
from native_engine_seal import _oaep, _protected, _read, _write

_MAGIC = b'SABALAN-BULK-1\0'
_BLOCK = 1024 * 1024


def _check(public, pin):
    require(isinstance(public, rsa.RSAPublicKey) and public.key_size >= 2048)
    der = public.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
    require(hashlib.sha256(der).hexdigest() == pin)


class _Envelope:
    def __init__(self, header, key, guard):
        require(len(key) == 32)
        self.cipher = AESGCM(key)
        self.guard = guard
        self.digest = hashlib.sha256(header)
        self.header = self.digest.digest()
        self.size = len(header)
        self.index = 0

    def nonce(self):
        require(self.index < 2**32)
        self.index += 1
        return self.index.to_bytes(12, 'big')

    def record(self, frame):
        self.size += len(frame)
        self.digest.update(frame)

    def receipt(self, bulk):
        return dict(header_sha256=self.header.hex(), sha256=self.digest.hexdigest(),
                    size=self.size, bulk=bulk, complete_recovery=False)


@_protected_stream
@_protected
def seal_bulk(destination, *, public_pem, pin, guard, **options):
    """Supply pack_bulk options. Caller discards all output on failure."""
    def check():
        require(guard() is not False)

    check()
    public = serialization.load_pem_public_key(public_pem)
    _check(public, pin)
    key = os.urandom(32)
    header = _MAGIC + public.encrypt(key, _oaep())
    stream = _Envelope(header, key, check)
    _write(destination, header, check)

    def emit(block):
        check()
        compressed = zlib.compress(block) if block else b''
        length = len(compressed).to_bytes(4, 'big')
        frame = length + stream.cipher.encrypt(stream.nonce(), compressed, stream.header + length)
        _write(destination, frame, check)
        stream.record(frame)

    pending = bytearray()

    class Sink:
        def write(self, data):
            rest = memoryview(data)
            while rest:
                count = min(len(rest), _BLOCK - len(pending))
                pending.extend(rest[:count])
                rest = rest[count:]
                if len(pending) == _BLOCK:
                    emit(pending)
                    pending.clear()
            return len(data)

    bulk = pack_bulk(Sink(), guard=check, **options)
    if pending:
        emit(pending)
    emit(b'')
    destination.flush()
    check()
    return stream.receipt(bulk)


class _Source:
    def __init__(self, source, stream):
        self.source = source
        self.stream = stream
        self.pending = memoryview(b'')
        self.finished = False

    def read(self, size):
        if self.finished:
            return b''
        if not self.pending:
            stream = self.stream
            length = _read(self.source, 4, stream.guard)
            count = int.from_bytes(length, 'big')
            require(count <= _BLOCK + 1024)
            encrypted = _read(self.source, count + 16, stream.guard)
            compressed = stream.cipher.decrypt(stream.nonce(), encrypted, stream.header + length)
            stream.record(length + encrypted)
            if not compressed:
                stream.guard()
                require(self.source.read(1) == b'')
                self.finished = True
                return b''
            decoder = zlib.decompressobj()
            block = decoder.decompress(compressed, _BLOCK + 1)
            require(0 < len(block) <= _BLOCK and decoder.eof and not decoder.unused_data)
            self.pending = memoryview(block)
        result = bytes(self.pending[:size])
        self.pending = self.pending[size:]
        return result


@_protected_stream
@_protected
def verify_sealed_bulk(source, receipt, *, private_pem, pin, guard, references=None):
    """Verify independently retrieved bytes against the trusted seal_bulk receipt."""
    def check():
        require(guard() is not False)

    check()
    require(receipt['complete_recovery'] is False and receipt['bulk']['complete_recovery'] is False)
    require(type(receipt['size']) is int and receipt['size'] > 0)
    private = serialization.load_pem_private_key(private_pem, password=None)
    require(isinstance(private, rsa.RSAPrivateKey))
    _check(private.public_key(), pin)
    header = _read(source, len(_MAGIC) + (private.key_size + 7) // 8, check)
    require(header.startswith(_MAGIC) and hashlib.sha256(header).hexdigest() == receipt['header_sha256'])
    stream = _Envelope(header, private.decrypt(header[len(_MAGIC):], _oaep()), check)
    reader = _Source(source, stream)
    bulk = verify_bulk(reader, receipt['bulk'], guard=check, references=references)
    actual = stream.receipt(bulk)
    require(reader.finished and actual == receipt)
    check()
    return actual
