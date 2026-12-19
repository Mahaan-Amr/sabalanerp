"""Private, one-operation bulk coverage under the original deployment lock."""
import base64
from contextlib import contextmanager
import hashlib
import os
from pathlib import Path
import re
import stat
import time

from docker_engine_controller import Blocked, require
import native_checkpoint as archive
from native_engine_bulk import bulk_digest
from native_engine_bulk_pack import _readback
from native_engine_bulk_transport import seal_and_prove_stream, verify_remote_stream
from native_engine_checkpoint import NativeEngineCheckpoint
from native_engine_cold import VOLUMES, _read_only
from native_engine_custody import NativeEngineCustody
from native_engine_pack import _private
from native_engine_producer import NativeEngineProducer
from native_engine_recovery import NativeEngineRecovery
from native_engine_seal import _canonical
from native_engine_storage import NativeEngineStorage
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
    keep, delete = response['plan']['keepIds'], response['plan']['deleteIds']
    require(response['deploymentId'] == operation and isinstance(points, list) and len(points) == 2
            and isinstance(keep, list) and isinstance(delete, list)
            and len(keep) == len(set(keep)) and not set(keep).intersection(delete))
    required = {operation, *(point['id'] for point in points)}
    require(len(required) == 3 and required.issubset(keep)
            and all(re.fullmatch('[a-zA-Z0-9_-]{1,160}', name) for name in required))
    for point in points:
        require(type(point['size']) is int and point['size'] > 0
                and all(re.fullmatch('[a-f0-9]{64}', point[k]) for k in ('checksum', 'metadataSha256')))
    return points


def _older_archive(point, checkpoint, check):
    # The receipt binds the metadata digest, but supplies no release path.
    # Resolve a unique independent copy without requiring a third local file.
    name = point['id'] + '.sabrec'
    matches = []
    with os.scandir(archive._REMOTE) as entries:
        for entry in entries:
            check()
            if entry.is_dir(follow_symlinks=False) and re.fullmatch('[a-zA-Z0-9_-]{1,160}', entry.name):
                side = Path(entry.path) / (name + '.json')
                try:
                    side.lstat()
                except FileNotFoundError:
                    continue
                matches.append(side)
    side, = matches
    remote = side.with_suffix('')
    for path in (remote, side):
        require(archive._mount(checkpoint.backup, path) == checkpoint.mount)
    require(archive._snapshot(side).st_size <= 64 * 1024**2)
    raw = side.read_bytes()
    require(_sha(raw) == point['metadataSha256'])
    metadata = archive._parse(raw)
    require(metadata['id'] == point['id'] and metadata['releaseId'] == side.parent.name
            and metadata['remoteVerified'] is True and metadata['lastDrill']['status'] == 'HEALTHY'
            and metadata['size'] == point['size'] and metadata['checksum'] == point['checksum'])
    return remote


def _references(points, checkpoint, check):
    require(archive._mount(checkpoint.backup, archive._REMOTE) == checkpoint.mount)
    older = _older_archive(points[1], checkpoint, check)
    pins = {older: archive._identity(archive._snapshot(older))}
    current = archive._parse(checkpoint.row.encode())
    archive._validate(current)
    require(current['id'] == checkpoint.fleet.operation and current['releaseId'] == checkpoint.fleet.release)
    # The producer sorts healthy replacements newest first. The fresh checkpoint
    # is active and independently read back, but has no independent drill yet.
    refs = _reference_pair(current, points[0], checkpoint, check, pins, completed=False)
    return refs, older, pins


def _reference_pair(current, previous, checkpoint, check, pins, *, completed):
    refs = {}
    for point in (current, previous):
        check()
        name = point['id']
        local = ROOT / VOLUMES / 'sabalanerp_backend_recovery/_data/packages' / (name+'.sabrec')
        side = Path(str(local)+'.json')
        require(archive._snapshot(side).st_size <= 64 * 1024**2)
        envelope = archive._parse(side.read_bytes())
        metadata = envelope['canonicalMetadata']
        if completed:
            archive._validate(metadata)
            require(type(metadata['size']) is int and metadata['size'] > 0
                    and not {'lastDrill', 'metadataPath', 'canonicalMetadata',
                             'canonicalMetadataSha256'} & metadata.keys())
        seal = _sha(archive._canonical(metadata))
        expected = dict(metadata, canonicalMetadata=metadata, canonicalMetadataSha256=seal)
        locator = f'/app/storage/recovery/packages/{local.name}'
        require(metadata['localPath'] == metadata['archivePath'] == locator
                and archive._canonical(envelope) == archive._canonical(dict(expected, metadataPath=locator+'.json')))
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
        if completed:
            info = archive._snapshot(remote)
            fingerprint = metadata['remoteFingerprint']
            require(info.st_size == fingerprint['size'] == metadata['size']
                    and info.st_mtime_ns // 1000000 == int(fingerprint['mtimeMs']))
        require(archive._snapshot(other).st_size <= 64 * 1024**2)
        raw = other.read_bytes()
        transport = archive._parse(raw)
        del expected['archivePath'], expected['localPath']
        if point is current:
            require(archive._canonical(metadata) == archive._canonical(current))
            if completed:
                # A completed release has since been drilled. This annotation
                # is never accepted for the fresh maintenance checkpoint.
                require(transport['lastDrill']['status'] == 'HEALTHY')
                expected.update(lastDrill=transport['lastDrill'], independentRestoreVerified=True)
        else:
            # Retention verified the complete drill, including this exact annotation.
            require(_sha(raw) == point['metadataSha256'] and transport['lastDrill']['status'] == 'HEALTHY')
            expected.update(lastDrill=transport['lastDrill'], independentRestoreVerified=True)
        require(archive._canonical(transport) == archive._canonical(expected))
        for path in (local, side, remote, other):
            info = archive._snapshot(path)
            if completed:
                owner = 997 if path.is_relative_to(archive._REMOTE) else 0
                modes = (0o600, 0o644) if path == local else (0o600,)
                require(info.st_uid == info.st_gid == owner and stat.S_IMODE(info.st_mode) in modes)
            pins[path] = archive._identity(info)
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
    def __init__(self, custody, checkpoint, storage):
        require(type(custody) is NativeEngineCustody and type(checkpoint) is NativeEngineCheckpoint
                and type(checkpoint.capture) is NativeEngineProducer and type(storage) is NativeEngineStorage)
        self.storage = storage
        self.limit = storage.bulk_limit(custody)
        self.custody, self.checkpoint = custody, checkpoint
        self.step = 3

    def check_record(self, recovery):
        c, gate = self.custody, self.checkpoint
        c.check()
        record = c.directory / 'bulk-receipt.json'
        require(_private(record) == self.record and record.read_bytes() == self.data
                and _private(record) == self.record)
        evidence = archive._parse(self.data)
        receipt = evidence['receipt']
        require(evidence['retention'] == gate.capture.retention
                and evidence['checkpoint'] == _sha(gate.row.encode())
                and evidence['operation'] == recovery.operation == c.operation
                and evidence['pin'] == c.pin == recovery.pin
                and evidence['limit'] == self.limit == self.storage.bulk_limit(c)
                and evidence['bound'] == self.storage.stream_proof(c)
                and type(receipt['size']) is int and 0 < receipt['size'] <= self.limit
                and receipt['bulk']['bulk_digest'] == recovery.local_bulk)
        return receipt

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
            row = _sha(gate.row.encode())
            points = _points(operation, retention)
            refs, older, pins = _references(points, gate, check)
            with _package(older, gate) as stream:
                require(_readback(stream, check, points[1]['size']) == points[1]['checksum'])
            record = c.directory / 'bulk-receipt.json'
            options = dict(operation=operation, guard=check, pin=c.pin, verifier=c.verifier,
                           writer=c.transfer)
            require(self.limit == self.storage.bulk_limit(c))
            bound = self.storage.stream_bound(recovery, refs, check, reverse=step == 4)
            if step == 3:
                self.storage.before_upload(recovery)
                check()
                # Reject known source or dependency drift before opening the
                # exclusive remote object. Sealing repeats both checks.
                require(bulk_digest(operation=operation, bulk=bulk, inventory=recovery.inventory,
                                    guard=check, root=ROOT) == recovery.local_bulk)
                require(_points(operation, retention) == points and gate.capture.retention == retention
                        and _sha(gate.row.encode()) == row and _references(points, gate, check)[2] == pins)
                result = seal_and_prove_stream(**options, limit=self.limit, public_pem=c.public_pem,
                                               inventory=recovery.inventory, bulk=bulk,
                                               references=refs, root=ROOT)
                receipt = result['receipt']
                require(receipt['bulk']['bulk_digest'] == recovery.local_bulk)
                self.data = _canonical(dict(result, retention=retention, checkpoint=row,
                                            pin=c.pin, limit=self.limit, bound=bound))
                with _create(record) as out:
                    require(out.write(self.data) == len(self.data))
                self.record = _private(record)
            else:
                receipt = self.check_record(recovery)
                result = verify_remote_stream(**options, receipt=receipt)
            require(result['complete_recovery'] is False
                    and result['operation'] == operation and re.fullmatch('[a-f0-9]{64}', result['proof'])
                    and _points(operation, retention) == points)
            require(gate.capture.retention == retention and _sha(gate.row.encode()) == row
                    and _references(points, gate, check)[2] == pins)
            check()
            require(result['receipt'] == self.check_record(recovery))
            self.step = step + 1
            return _sha(self.data)
        except Exception:
            raise Blocked('Independent Engine bulk coverage unavailable') from None
