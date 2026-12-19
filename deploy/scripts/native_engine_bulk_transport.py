"""Private staging and dedicated backup verifier. No admission or retention decisions."""
from contextlib import contextmanager, ExitStack, nullcontext
import hashlib
import json
import os
import re
from pathlib import Path
import secrets
import stat
import sys

from docker_engine_controller import require
from native_engine_bulk_pack import _protected_stream
from native_engine_bulk_seal import verify_sealed_bulk
from native_engine_cold import VOLUMES, _identity, _read_only
from native_engine_seal import _canonical, _scratch
from native_engine_transfer import _endpoint, _protected, _session
from native_engine_verifier import _directory, _exchange, _response

_COMMAND = 'verify-engine-bulk-v1'
_LIMIT = 16384


def _request(data):
    require(len(data) <= _LIMIT)
    request = json.loads(data)
    require(_canonical(request) == data and set(request) == {'operation', 'receipt', 'pin', 'nonce'})
    require(re.fullmatch('[a-zA-Z0-9_-]{1,128}', request['operation']))
    receipt = request['receipt']
    require(set(receipt) == {'header_sha256', 'sha256', 'size', 'bulk', 'complete_recovery'})
    require(type(receipt['size']) is int and 0 < receipt['size'] < 2**63)
    bulk = receipt['bulk']
    require(set(bulk) == {'operation', 'bulk_digest', 'sha256', 'references', 'complete_recovery'})
    require(receipt['complete_recovery'] is False and bulk['complete_recovery'] is False)
    require(bulk['operation'] == request['operation'])
    for digest in (request['nonce'], request['pin'], receipt['header_sha256'], receipt['sha256'],
                   bulk['bulk_digest'], bulk['sha256']):
        require(re.fullmatch('[a-f0-9]{64}', digest))
    require(isinstance(bulk['references'], dict) and len(bulk['references']) in (0, 2))
    for name, pair in bulk['references'].items():
        path = Path(name)
        require(path.as_posix() == name and path.parent.is_relative_to(VOLUMES)
                and '..' not in path.parts and path.suffix == '.sabrec')
        digest, size = pair
        require(isinstance(pair, list) and re.fullmatch('[a-f0-9]{64}', digest)
                and type(size) is int and 0 < size < 2**63)
    return request


@contextmanager
def _pinned(path, size):
    with _directory(path.parent) as directory:
        target = directory / path.name
        info = target.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size == size)
        with _read_only(target) as source:
            require(_identity(info) == _identity(os.fstat(source.fileno())))
            yield source
            require(_identity(info) == _identity(target.lstat()) == _identity(os.fstat(source.fileno())))


class _Challenge:
    """Bind the SSH response to a fresh request and every ciphertext byte."""
    def __init__(self, source, data):
        self.source = source
        self.digest = hashlib.sha256(data)

    def read(self, size):
        block = self.source.read(size)
        self.digest.update(block)
        return block


@_protected_stream
def answer(data, *, root, private_pem, guard, catalog=None):
    """Backup policy supplies an exact logical name -> (digest, size, Path) catalog.

    Catalog and independently retained files must be outside writer control.
    No path from the archive or client is used to locate those files.
    """
    request = _request(data)
    require(guard() is not False)
    path = root / (request['operation'] + '-bulk') / 'bulk.enc'
    receipt = request['receipt']
    with ExitStack() as stack:
        refs = {}
        for name, pair in receipt['bulk']['references'].items():
            digest, size, independent = catalog[name]
            require([digest, size] == pair and type(size) is int and not independent.is_relative_to(root))
            package = stack.enter_context(_pinned(independent, size))
            refs[name] = (digest, size, lambda package=package: nullcontext(package))
        source = stack.enter_context(_pinned(path, receipt['size']))
        reader = _Challenge(source, data)
        verify_sealed_bulk(reader, receipt, private_pem=private_pem, references=refs or None,
                           pin=request['pin'], guard=guard)
        return _response(data, reader.digest.hexdigest())


def forced_command(*, root, private_pem, guard, catalog=None):
    """Dedicated SSH account only. The site wrapper owns key custody and wall deadline."""
    try:
        require(os.environ.get('SSH_ORIGINAL_COMMAND') == _COMMAND and guard() is not False)
        data = sys.stdin.buffer.read(_LIMIT + 1)
        reply = answer(data, root=root, private_pem=private_pem, guard=guard, catalog=catalog)
        require(guard() is not False)
        sys.stdout.buffer.write(reply)
        sys.stdout.buffer.flush()
    except Exception:
        raise SystemExit(1) from None


def transfer_bulk(directory, *, upload, **options):
    """Upload once to a new sibling directory and challenge the backup verifier."""
    require(isinstance(upload, dict))
    return _prove(directory, upload=upload, **options)


def verify_remote_bulk(directory, **options):
    """Repeat the independent verification without writing any remote data."""
    return _prove(directory, upload=None, **options)


@_protected_stream
@_protected
def _prove(directory, *, operation, receipt, pin, verifier, guard, upload, timeout=3600):
    def supervised():
        require(guard() is not False)

    verifier = dict(verifier)
    argv, root, check = _endpoint(operation, guard=supervised, timeout=timeout, **verifier)
    data = _canonical(dict(operation=operation, receipt=receipt, pin=pin, nonce=secrets.token_hex(32)))
    frozen = _request(data)['receipt']
    if upload is not None:
        require(upload['user'] != verifier['user'] and upload['identity'] != verifier['identity'])
        writer, _, _ = _endpoint(operation, guard=supervised, timeout=timeout, **upload)
    check()
    directory = Path(directory)
    _scratch(directory)
    with _pinned(directory / 'bulk.enc', frozen['size']) as source:
        reader = _Challenge(source, data)
        digest = hashlib.sha256()
        while chunk := reader.read(1024 * 1024):
            check()
            digest.update(chunk)
        require(digest.hexdigest() == frozen['sha256'] and source.tell() == frozen['size'])
        if upload is not None:
            _session(writer, directory, [f'mkdir {root}-bulk',
                                         f'put -f bulk.enc {root}-bulk/bulk.enc'], check)
        proof = _exchange(argv, verifier['port'], verifier['identity'], _COMMAND, data, check)
        require(proof == reader.digest.hexdigest())
    check()
    require(_canonical(receipt) == _canonical(frozen))
    return dict(operation=operation, receipt=frozen, proof=proof, complete_recovery=False)


def seal_and_prove_stream(*, operation, pin, verifier, writer, guard, limit,
                          public_pem, inventory, bulk, references, root):
    """Seal once directly to the exclusive writer, then prove the closed object."""
    options = dict(public_pem=public_pem, inventory=inventory, bulk=bulk,
                   references=references, root=root)
    return _stream_proof(operation, pin, verifier, writer, guard, None, limit, options)


def verify_remote_stream(*, operation, pin, verifier, writer, guard, receipt):
    """Read back and challenge again without creating or changing any object."""
    return _stream_proof(operation, pin, verifier, writer, guard, receipt, None, None)


@_protected_stream
@_protected
def _stream_proof(operation, pin, verifier, writer, guard, receipt, limit, capture):
    from native_engine_bulk_seal import seal_bulk
    from native_engine_stream import upload, readback

    def supervised():
        require(guard() is not False)

    verifier, writer = dict(verifier), dict(writer)
    require(writer['user'] != verifier['user']
            and Path(writer['identity']).resolve() != Path(verifier['identity']).resolve())
    argv, _, check = _endpoint(operation, guard=supervised, timeout=3600, **verifier)
    if capture is not None:
        with upload(writer, operation, check, limit) as sink:
            receipt = seal_bulk(sink, operation=operation, pin=pin, guard=check, **capture)
    data = _canonical(dict(operation=operation, receipt=receipt, pin=pin, nonce=secrets.token_hex(32)))
    frozen = _request(data)['receipt']
    with readback(writer, operation, check, frozen['size']) as source:
        reader = _Challenge(source, data)
        digest = hashlib.sha256()
        while chunk := reader.read(1024 * 1024):
            check()
            digest.update(chunk)
        require(digest.hexdigest() == frozen['sha256'])
    require(_canonical(receipt) == _canonical(frozen))
    proof = _exchange(argv, verifier['port'], verifier['identity'], _COMMAND, data, check)
    require(proof == reader.digest.hexdigest())
    check()
    require(_canonical(receipt) == _canonical(frozen))
    return dict(operation=operation, receipt=frozen, proof=proof, complete_recovery=False)
