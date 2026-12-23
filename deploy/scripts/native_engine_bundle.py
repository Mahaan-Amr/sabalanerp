"""In-process staging only. Caller owns private scratch, discards failed output
and keeps the returned receipt pinned separately from untrusted ciphertext.
"""
import copy
import hashlib
from io import BytesIO
import json
import os
import stat

from docker_engine_controller import Blocked, require
from native_engine_cold import _identity, _read_only
from native_engine_pack import _private
from native_engine_seal import METADATA_LIMIT, seal_cold, verify_metadata


def _canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()


def _seal_file(path, source, evidence, options):
    with os.fdopen(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'wb') as out:
        sealed = seal_cold(source, out, evidence=evidence, **options)
        os.fsync(out.fileno())
        created = os.fstat(out.fileno())
    identity = _private(path)
    require(os.path.samestat(created, path.lstat()) and identity[5] == sealed['size'])
    digest = hashlib.sha256()
    with _read_only(path) as check:
        require(_identity(os.fstat(check.fileno())) == identity)
        while chunk := check.read(1024 * 1024):
            options['guard']()
            digest.update(chunk)
    require(digest.hexdigest() == sealed['sha256'])
    return sealed, identity


def seal_pair(directory, *, operation, cold, writable, inventory, container_ids, public_pem, pin, guard):
    """Seal both pack_cold results and bind their ciphertext identities to private metadata."""
    try:
        inputs = (cold, writable, inventory, container_ids)
        frozen = copy.deepcopy(inputs)
        cold, writable, inventory, container_ids = frozen
        guard()
        require(directory.is_absolute() and directory.resolve(strict=True) == directory)
        stage = directory.lstat()
        require(stat.S_ISDIR(stage.st_mode))
        if os.name == 'posix':
            require(stage.st_uid == os.geteuid() and stat.S_IMODE(stage.st_mode) == 0o700)
        options = dict(operation=operation, public_pem=public_pem, pin=pin, guard=guard)
        artifacts = {}
        identities = {}
        for role, evidence in [('cold', cold), ('writable', writable)]:
            name = role + '.enc'
            require(evidence['name'] == role + '.tar' and evidence['compression'] == 'gzip')
            require(evidence['original']['complete_recovery'] is False)
            path = directory / (role + '.tar.gz')
            identities[path] = evidence['archive']
            require(_private(path) == identities[path])
            with _read_only(path) as source:
                require(_identity(os.fstat(source.fileno())) == identities[path])
                output = directory / name
                artifacts[name], identities[output] = _seal_file(output, source, evidence, options)

        data = _canonical(dict(cold=cold, writable=writable, inventory=inventory,
                               container_ids=container_ids, artifacts=artifacts, complete_recovery=False))
        require(len(data) <= METADATA_LIMIT)
        # In-memory metadata has no inode. Only its byte length occupies the archive size slot.
        metadata = dict(name='metadata.json', archive=[None] * 5 + [len(data)],
                        sha256=hashlib.sha256(data).hexdigest(), complete_recovery=False)
        with BytesIO(data) as source:
            output = directory / 'metadata.enc'
            artifacts[output.name], identities[output] = _seal_file(output, source, metadata, options)
        if os.name == 'posix':
            fd = os.open(directory, os.O_DIRECTORY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        guard()
        require(_canonical(inputs) == _canonical(frozen))
        require(os.path.samestat(stage, directory.lstat()))
        for path, identity in identities.items():
            require(_private(path) == identity)
        return dict(artifacts=artifacts, metadata=metadata, complete_recovery=False)
    except (OSError, ValueError, KeyError, TypeError, IndexError):
        raise Blocked('Cold bundle unavailable') from None


def read_metadata(data, *, receipt, operation, private_pem, pin, guard):
    """Authenticate private metadata against a trusted receipt. Archives still require verification."""
    try:
        frozen = copy.deepcopy(receipt)
        require(isinstance(data, bytes) and frozen['complete_recovery'] is False)
        with BytesIO(data) as source:
            sealed, clear = verify_metadata(source, operation=operation, evidence=frozen['metadata'],
                                            private_pem=private_pem, pin=pin, guard=guard)
        require(_canonical(sealed) == _canonical(frozen['artifacts']['metadata.enc']))
        metadata = json.loads(clear)
        require(_canonical(metadata) == clear and metadata['complete_recovery'] is False)
        require(set(metadata['artifacts']) == {'cold.enc', 'writable.enc'})
        expected = {**metadata['artifacts'], 'metadata.enc': sealed}
        require(_canonical(expected) == _canonical(frozen['artifacts']))
        guard()
        require(_canonical(frozen) == _canonical(receipt))
        return metadata
    except (OSError, ValueError, KeyError, TypeError, IndexError, RecursionError):
        raise Blocked('Cold metadata unavailable') from None
