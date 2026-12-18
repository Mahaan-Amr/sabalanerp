"""Private, one-operation bulk coverage under the original deployment lock."""
import base64
from contextlib import contextmanager
import hashlib
import os
from pathlib import Path
import re
import time

from docker_engine_controller import Blocked, require
import native_checkpoint as archive
from native_engine_bulk_seal import seal_bulk
from native_engine_bulk_transport import transfer_bulk, verify_remote_bulk
from native_engine_checkpoint import NativeEngineCheckpoint
from native_engine_cold import VOLUMES, _read_only
from native_engine_custody import NativeEngineCustody
from native_engine_pack import _private
from native_engine_producer import NativeEngineProducer
from native_engine_recovery import NativeEngineRecovery
from native_engine_seal import _canonical
from native_engine_session import REPORTS, _read

ROOT = Path('/')


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _points(operation, pin):
    raw = _read(REPORTS / f'remote-retention-{operation}-AFTER_CHECKPOINT.json', 0o400, 8388608)
    require(_sha(raw) == pin)
    report = archive._parse(raw)
    require(report['format'] == 'sabalan-original-host-backup-retention/v1'
            and report['deploymentId'] == operation and report['stage'] == 'AFTER_CHECKPOINT')
    data = base64.b64decode(report['responseRawBase64'], validate=True)
    require(_sha(data) == report['responseSha256'])
    response = archive._parse(data)
    points = response['retainedPoints']
    require(response['deploymentId'] == operation and len(points) == 2
            and len({p['id'] for p in points}) == 2)
    for point in points:
        name = point['id']
        require(re.fullmatch('[a-zA-Z0-9_-]{1,160}', name)
                and name in response['plan']['keepIds'] and name not in response['plan']['deleteIds'])
    return points


def _references(points, checkpoint, check):
    require(archive._mount(checkpoint.backup, archive._REMOTE) == checkpoint.mount)
    refs = {}
    for point in points:
        check()
        name = point['id']
        local = ROOT / VOLUMES / 'sabalanerp_backend_recovery/_data/packages' / (name+'.sabrec')
        side = Path(str(local)+'.json')
        require(archive._snapshot(side).st_size <= 64 * 1024**2)
        metadata = archive._parse(side.read_bytes())['canonicalMetadata']
        release = metadata['releaseId']
        require(re.fullmatch('[a-zA-Z0-9_-]{1,160}', release)
                and metadata['id'] == metadata['deploymentId'] == name
                and metadata['captureMethod'] == 'PROTECTED_MAINTENANCE_COMPLETE'
                and metadata['remoteVerified'] is True and metadata['checksum'] == point['checksum']
                and metadata['size'] == point['size']
                and metadata['remotePath'] == f'/app/deployment-remote/{release}/{local.name}')
        remote = archive._REMOTE / release / local.name
        other = Path(str(remote)+'.json')
        for path in (remote, other):
            require(archive._mount(checkpoint.backup, path) == checkpoint.mount)
        require(archive._snapshot(other).st_size <= 64 * 1024**2)
        raw = other.read_bytes()
        require(_sha(raw) == point['metadataSha256']
                and archive._canonical(archive._parse(raw)['canonicalMetadata']) == archive._canonical(metadata))
        refs[local.relative_to(ROOT).as_posix()] = (
            point['checksum'], point['size'], lambda path=remote: _package(path, checkpoint))
    return refs


@contextmanager
def _package(path, checkpoint):
    require(archive._mount(checkpoint.backup, path) == checkpoint.mount)
    pin = archive._identity(archive._snapshot(path))
    with _read_only(path) as source:
        require(archive._identity(os.fstat(source.fileno())) == pin)
        archive._header(source.read(65536+32))
        source.seek(0)
        yield source
        require(archive._identity(os.fstat(source.fileno())) == pin == archive._identity(archive._snapshot(path)))
    require(archive._mount(checkpoint.backup, path) == checkpoint.mount)


@contextmanager
def _create(path):
    with os.fdopen(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'wb') as out:
        yield out
        out.flush()
        os.fsync(out.fileno())
        require(os.path.samestat(path.lstat(), os.fstat(out.fileno())))
    fd = os.open(path.parent, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


class NativeEngineCoverage:
    def __init__(self, custody, checkpoint):
        require(type(custody) is NativeEngineCustody and type(checkpoint) is NativeEngineCheckpoint
                and type(checkpoint.capture) is NativeEngineProducer)
        self.custody, self.checkpoint = custody, checkpoint
        self.step = 3

    def __call__(self, *, operation, bulk, guard):
        try:
            step, self.step = self.step, None
            c, gate = self.custody, self.checkpoint
            recovery = guard.__self__
            require(type(recovery) is NativeEngineRecovery and guard == recovery._guard
                    and recovery.coverage is self and recovery.bulk == bulk
                    and operation == c.operation == recovery.operation == gate.fleet.operation
                    and c.directory == recovery.directory and c.pin == recovery.pin
                    and c.verifier['host'] == gate.backup == c.transfer['host']
                    and step == gate.step and step in (3, 4)
                    and (recovery.digest is None) == (step == 3))

            checked = None

            def check():
                nonlocal checked
                require(guard() is not False)
                now = time.monotonic()
                require(now < c.deadline)
                if checked is None or now - checked >= 1:
                    c.check()
                    checked = now

            check()
            retention = gate.capture.retention
            points = _points(operation, retention)
            refs = _references(points, gate, check)
            path = c.directory / 'bulk.enc'
            record = c.directory / 'bulk-receipt.json'
            options = dict(operation=operation, guard=check, pin=c.pin, verifier=c.verifier)
            if step == 3:
                with _create(path) as out:
                    receipt = seal_bulk(out, public_pem=c.public_pem, pin=c.pin, guard=check,
                                        operation=operation, inventory=recovery.inventory,
                                        bulk=bulk, references=refs, root=ROOT)
                require(receipt['bulk']['bulk_digest'] == recovery.local_bulk)
                self.cipher = _private(path)
                result = transfer_bulk(c.directory, receipt=receipt, upload=dict(c.transfer), **options)
                self.data = _canonical(dict(result, retention=retention, pin=c.pin))
                with _create(record) as out:
                    require(out.write(self.data) == len(self.data))
                self.record = _private(record)
            else:
                require(_private(record) == self.record and record.read_bytes() == self.data)
                evidence = archive._parse(self.data)
                receipt = evidence['receipt']
                require(evidence['retention'] == retention and evidence['pin'] == c.pin
                        and receipt['bulk']['bulk_digest'] == recovery.local_bulk
                        and _private(path) == self.cipher)
                result = verify_remote_bulk(c.directory, receipt=receipt, **options)
            require(result['complete_recovery'] is False and result['receipt'] == receipt
                    and result['operation'] == operation and re.fullmatch('[a-f0-9]{64}', result['proof'])
                    and _private(path) == self.cipher and _private(record) == self.record
                    and record.read_bytes() == self.data and _points(operation, retention) == points)
            require(_references(points, gate, check).keys() == refs.keys())
            check()
            c.check()
            self.step = step + 1
            return _sha(self.data)
        except Exception:
            raise Blocked('Independent Engine bulk coverage unavailable') from None
