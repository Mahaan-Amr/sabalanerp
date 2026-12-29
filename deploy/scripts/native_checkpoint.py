"""Read back protected ERP checkpoints. No restore, retention or release authority."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import time

from docker_engine_controller import Supervisor, require


# Canonical metadata, encrypted payload and independent post-drill sidecar.
_DEC16_ARCHIVE = (
    '50f14d0417dd9500744f03850f2276c8a6f42ba9ec556c4bd4fb0018f665536e',
    '6018f4e369055469ed48ae698434faa663864d019e2f30a5864d842a8c34b464',
    'e3ce5d90858324e98ab94a9f76b5e32eed86f28ff5c29d9c25cd37f980b35e49',
)


def _unique(items):
    result = dict(items)
    require(len(items) == len(result))
    return result


def _parse(data):
    return json.loads(data.decode('utf-8'), object_pairs_hook=_unique)


def _canonical(value):
    # The checkpoint producer emits ASCII field names and safe integer counts.
    return json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False,
                      separators=(',', ':')).encode()


def _snapshot(path):
    require(path.is_absolute() and path.resolve(strict=True) == path)
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
    return info


def _identity(info):
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns,
            info.st_mode, info.st_uid, info.st_gid)


def _header(data):
    require(data[:8] == b'SABREC01')
    end = 12 + int.from_bytes(data[8:12], 'big')
    require(end <= 65536 and len(data) > end + 16)
    header = _parse(data[12:end])
    local, remote = header['recipients']
    require(header['format'] == 'sabalan-recovery' and header['version'] == 2
            and header['cipher'] == 'aes-256-gcm' and header['keyWrapping'] == 'multi-recipient-v1'
            and local['keyId'] == 'local-rollback' and local['algorithm'] == 'scrypt-aes-256-gcm'
            and remote['keyId'] == 'remote-recovery' and remote['algorithm'] == 'rsa-oaep-sha256')
    for item, key, size in ((header, 'iv', 12), (local, 'salt', 16), (local, 'iv', 12),
                            (local, 'wrappedKey', 32), (local, 'tag', 16)):
        require(len(base64.b64decode(item[key], validate=True)) == size)
    require(len(base64.b64decode(remote['wrappedKey'], validate=True)) >= 256)


def _verify(local, remote, coordination, check, *, current=None, synthetic_seed=None):
    side = Path(str(local)+'.json')
    other = Path(str(remote)+'.json')
    files = {path: _snapshot(path) for path in (local, remote, side, other, coordination)}
    require(len(files) == 5)
    for path in (side, other, coordination):
        require(files[path].st_size <= 64 * 1024**2)
    raw = side.read_bytes()
    require(raw == coordination.read_bytes())
    envelope = _parse(raw)
    metadata = envelope['canonicalMetadata']
    require(not {'canonicalMetadata', 'canonicalMetadataSha256', 'metadataPath', 'lastDrill'} & metadata.keys())
    seal = hashlib.sha256(_canonical(metadata)).hexdigest()
    expected = dict(metadata, canonicalMetadata=metadata, canonicalMetadataSha256=seal)
    require(_canonical(envelope) == _canonical(dict(expected, metadataPath=metadata['localPath']+'.json')))
    del expected['archivePath'], expected['localPath']
    independent = other.read_bytes()
    transport = _parse(independent)
    historical = current is None and (
        seal, metadata['checksum'], hashlib.sha256(independent).hexdigest()
    ) == _DEC16_ARCHIVE
    if current is None and 'lastDrill' in transport:
        # Historical transport annotations carry no authority here.
        del transport['lastDrill']
        transport['independentRestoreVerified'] = metadata['independentRestoreVerified']
    require(_canonical(transport) == _canonical(expected))
    if current is not None:
        require(_canonical(metadata) == _canonical(current))
    if synthetic_seed is not None:
        require(current is not None and not historical and current['syntheticBinding'] == synthetic_seed)
    _validate(metadata, historical=historical, synthetic_seed=synthetic_seed)
    size = metadata['size']
    fingerprint = metadata['remoteFingerprint']
    require(type(size) is int and size > 0 and fingerprint['size'] == size
            and files[remote].st_mtime_ns // 1000000 == int(fingerprint['mtimeMs']))
    for path in (local, remote):
        check()
        last = time.monotonic()
        require(files[path].st_size == size)
        digest = hashlib.sha256()
        with path.open('rb') as stream:
            if os.name == "posix":
                require(_identity(os.fstat(stream.fileno())) == _identity(files[path]))
            first = stream.read(1024**2)
            _header(first)
            digest.update(first)
            while chunk := stream.read(1024**2):
                digest.update(chunk)
                if time.monotonic() - last >= 5:
                    check()
                    last = time.monotonic()
            require(stream.tell() == size and digest.hexdigest() == metadata['checksum'])
        check()
    for path, info in files.items():
        require(_identity(_snapshot(path)) == _identity(info))


def readback(local, remote, coordination):
    """Offline consistency check on sealed archive pairs. Does not issue a receipt."""
    _verify(local, remote, coordination, lambda: None)


def _validate(metadata, *, historical=False, synthetic_seed=None):
    operation = metadata['id']
    release = metadata['releaseId']
    local = f'/app/storage/recovery/packages/{operation}.sabrec'
    require(operation == metadata['deploymentId'] and re.fullmatch('[a-zA-Z0-9_-]{1,50}', operation)
            and re.fullmatch('[a-zA-Z0-9_-]{1,160}', release)
            and re.fullmatch('[a-f0-9]{40}', metadata['targetCommit'])
            and metadata['captureMethod'] == 'PROTECTED_MAINTENANCE_COMPLETE'
            and metadata['localPath'] == metadata['archivePath'] == local
            and metadata['remotePath'] == f'/app/deployment-remote/{release}/{operation}.sabrec'
            and metadata['independentRestoreVerified'] is False
            and all(metadata[key] is True for key in ('manifestReadable', 'restoreVerified',
                    'localVerified', 'localRestoreVerified', 'remoteVerified')))
    compatibility = metadata['compatibility']
    require(compatibility['local'] == compatibility['remote']
            and compatibility['local']['compatible'] is True)
    rollback = metadata['rollbackReleaseSet']
    required = {'backend', 'frontend', 'postgres', 'nginx'}
    if historical:
        required.add('inquiry')
    require(required <= rollback.keys() <= required | {'clamav'}
            and all(re.fullmatch('sha256:[a-f0-9]{64}', value) for value in rollback.values()))
    manifest = metadata['manifest']
    if historical:
        # Retirement produced the receipt after packaging the v1 checkpoint.
        receipt = metadata.get('inquiryRetirementArchive')
        require(manifest['formatVersion'] == 1 and 'inquiryRetirementArchive' not in manifest
                and isinstance(receipt, dict) and receipt.get('format') == 'sabalan-retired-inquiry-archive/v1'
                and receipt.get('deploymentId') == operation
                and receipt.get('rollbackCheckpointSha256') == metadata['checksum'])
    else:
        require(manifest['formatVersion'] == 2 and manifest['applicationTopology'] == 'erp-only'
                and manifest.get('inquiryRetirementArchive') == metadata.get('inquiryRetirementArchive'))
    require(manifest['format'] == 'sabalan-recovery' and manifest['packageType'] == 'COMPLETE'
            and manifest['sanitized'] is False and manifest['commit'] == metadata['targetCommit'])
    paths = {}
    for component in manifest['components']:
        path = component['path']
        if path.startswith('inquiry/'):
            require(historical and path == 'inquiry/inquiry.db'
                    and receipt.get('plaintextSqliteSha256') == component['sha256'])
        require(path not in paths and chr(92) not in path
                and all(part not in ('', '.', '..') for part in path.split('/'))
                and re.fullmatch('[a-f0-9]{64}', component['sha256'])
                and type(component['size']) is int and component['size'] >= 0)
        paths[path] = component['size']
    if historical:
        require(paths.get('inquiry/inquiry.db', 0) > 0)
    roles = {'database/protected-role-acls.json',
             'recovery-coordination/deployment-protected-dormant-acl.json'} & paths.keys()
    require(len(roles) == 1 and paths[roles.pop()] > 0 and paths.get('database/main.dump', 0) > 0)
    catalog = 'recovery-coordination/deployment-protected-catalog-source.json'
    if synthetic_seed is None:
        require(paths.get(catalog, 0) > 0)
    else:
        # No protected SQL has ever run at 439. Require its own encrypted
        # prefix observation and restored ledger instead of a later receipt.
        require(not historical and re.fullmatch('[a-f0-9]{64}', synthetic_seed)
                and metadata['sourceDatabase']['name'] == 'sabalanerp_qa_road_legacy'
                and metadata['syntheticSeedDigest'] == '6af61eefc035a0e625ddffb53a005ea581082bcf47650582539d55fe974bdd60'
                and re.fullmatch('[a-f0-9]{64}', metadata['syntheticPrefixSha256'])
                and metadata['syntheticBinding'] == synthetic_seed and catalog not in paths
                and paths.get('database/protected-role-acls.json', 0) > 0
                and paths.get('recovery-coordination/deployment-synthetic-seed.json', 0) > 0)


_REMOTE = Path('/mnt/sabalanerp-independent-recovery')


def _mount(host, target):
    result = subprocess.run(['/usr/bin/findmnt', '--noheadings', '--raw', '--output',
                             'ID,SOURCE,FSTYPE,TARGET', '--target', str(target)],
                            env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}, timeout=8,
                            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    mount, source, kind, root = result.stdout.decode('ascii').split()
    require(result.returncode == 0 and mount.isdigit() and source == f'sabalan-backup@{host}:/checkpoints'
            and kind == 'fuse.sshfs' and root == _REMOTE.as_posix())
    return mount


def _paths(operation, release):
    volumes = Path('/var/lib/docker/volumes')
    local = volumes / 'sabalanerp_backend_recovery/_data/packages' / (operation+'.sabrec')
    remote = _REMOTE / release / (operation+'.sabrec')
    coordination = volumes / 'sabalanerp_recovery_coordination/_data/deployment-checkpoint.json'
    for path in (local, remote, Path(str(local)+'.json'), Path(str(remote)+'.json'), coordination):
        info = _snapshot(path)
        owner = 997 if path.is_relative_to(_REMOTE) else 0
        modes = (0o600, 0o644) if path == local else (0o600,)
        require(info.st_uid == info.st_gid == owner and stat.S_IMODE(info.st_mode) in modes)
    return local, remote, coordination


class Checkpoint:
    """The protected caller pins the backup hostname and supplies its running source."""
    def __init__(self, source, backup_host):
        from native_source import DockerSource
        require(type(source) is Supervisor and type(source.renew) is DockerSource
                and source.thread.is_alive() and source.owner == source.renew._owner
                and re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9.-]*', backup_host))
        self._source = source
        self._callback = source.renew
        self._backup = backup_host

    def _row(self, original, release, commit):
        source = self._source
        callback = self._callback
        with source.lock:
            require(source.thread.is_alive() and source.renew is callback
                    and original == source.owner == callback._owner)
            source.check()
            return _checkpoint_row(callback, original, release, commit)

    def remote_checkpoint(self, original, release, commit, inventory, check):
        # The default read-only setting changes inventory. Its independent proof
        # belongs to the source closure. Bind the receipt to the exact JSONB text.
        require(re.fullmatch('[a-f0-9]{64}', inventory))
        check()
        row = self._row(original, release, commit)
        metadata = _parse(row)
        callback = self._callback
        pin = callback._pin
        require(metadata['sourceDatabase'] == dict(name=pin['database'], oid=pin['databaseOid'],
                                                    systemIdentifier=pin['systemIdentifier'])
                and metadata['id'] == original[2] and metadata['releaseId'] == release
                and metadata['targetCommit'] == commit
                and all(metadata['rollbackReleaseSet'][name] == image
                        for name, (_, image) in callback._containers.items()))
        mount = _mount(self._backup, _REMOTE)
        paths = _paths(original[2], release)
        targets = (paths[1], Path(str(paths[1])+'.json'))
        for target in targets:
            require(_mount(self._backup, target) == mount)
        _verify(*paths, check, current=metadata)
        for target in targets:
            require(_mount(self._backup, target) == mount)
        require(_mount(self._backup, _REMOTE) == mount and _paths(original[2], release) == paths)
        require(self._row(original, release, commit) == row)
        check()
        return hashlib.sha256(row).hexdigest()


def _checkpoint_row(callback, original, release, commit):
    lease = callback._lease
    require((original[2], release, commit) == (lease._operation, lease._release, lease._commit))
    sql = f"""
        SELECT "checkpointJson"::text FROM public.deployment_operations
         WHERE id = '{lease._operation}' AND "activeKey" = 'production'
           AND "completedAt" IS NULL AND phase = 'REMOTE_CHECKPOINT_VERIFIED'
           AND "releaseId" = '{lease._release}' AND "targetCommit" = '{lease._commit}'
           AND sha256(convert_to("leaseToken", 'UTF8')) = decode('{lease._digest}', 'hex')
           AND "leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') + interval '20 seconds'
           AND ("checkpointJson"->'manifest'->>'createdAt')::timestamptz
               BETWEEN ("startedAt" AT TIME ZONE 'UTC') AND ("checkpointJson"->>'createdAt')::timestamptz
           AND ("checkpointJson"->>'createdAt')::timestamptz <= clock_timestamp()
           AND ({callback._holder});
    """
    row = callback._query(sql)
    require(row.endswith(b'\n') and row.count(b'\n') == 1)
    if callback._checkpoint_digest is not None:
        require(hashlib.sha256(row[:-1]).digest() == callback._checkpoint_digest)
    return row[:-1]
