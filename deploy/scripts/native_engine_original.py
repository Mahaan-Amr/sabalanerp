"""Read-only rollback proof from stopped Engine files and the original supervised journal."""
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import stat

from docker_engine_controller import Blocked, require
from native_checkpoint import _parse
from native_engine_cold import BLOBS, DOCKER, _identity, _offline, _read_only
from native_engine_fleet import GATES, RETAINED, owner
from native_engine_overlay import _ids, _sha
from native_engine_packages import NEW, OLD, _install_phases, _validate
from native_engine_stage import _copy

ROOT = Path('/')
LIMIT = 16 * 1024**2
OCI = 'application/vnd.oci.image.'
DOCKER_MEDIA = 'application/vnd.docker.'


def _read(path, a, descriptor=None, diff=None):
    a._guard()
    for directory in path.parents:
        if directory == ROOT:
            break
        parent = directory.lstat()
        require(stat.S_ISDIR(parent.st_mode) and parent.st_uid == 0
                and (os.name != 'posix' or not parent.st_mode & 0o022))
    info = path.lstat()
    pin = _identity(info)
    require(path.resolve(strict=True) == path and stat.S_ISREG(info.st_mode)
            and info.st_nlink == 1 and info.st_uid == 0 and info.st_size > 0
            and (os.name != 'posix' or not info.st_mode & 0o022))
    if path.name == 'config.v2.json' and os.name == 'posix':
        require(stat.S_IMODE(info.st_mode) == 0o600)
    if descriptor:
        require(a.bulk[path.relative_to(ROOT).as_posix()] == ['blob', pin]
                and type(descriptor['size']) is int and info.st_size == descriptor['size'])
    with _read_only(path) as stream:
        require(_identity(os.fstat(stream.fileno())) == pin)
        if diff is None:
            require(info.st_size <= LIMIT)
            output = io.BytesIO()
            digest = _copy(stream, a._guard, output)
            raw = output.getvalue()
        else:
            raw = None
            digest = _copy(stream, a._guard)
            media = descriptor['mediaType']
            if media in (OCI+'layer.v1.tar+gzip', DOCKER_MEDIA+'image.rootfs.diff.tar.gzip'):
                stream.seek(0)
                with gzip.GzipFile(fileobj=stream) as layer:
                    uncompressed = _copy(layer, a._guard)
            else:
                require(media in (OCI+'layer.v1.tar', DOCKER_MEDIA+'image.rootfs.diff.tar'))
                uncompressed = digest
            require(diff == 'sha256:' + uncompressed)
        require(not descriptor or digest == path.name)
        require(_identity(os.fstat(stream.fileno())) == pin == _identity(path.lstat()))
        return raw


def _blob(a, descriptor, diff=None):
    digest = descriptor['digest']
    require(re.fullmatch('sha256:[0-9a-f]{64}', digest) and not descriptor.get('urls')
            and 'data' not in descriptor)
    return _read(ROOT / BLOBS / digest[7:], a, descriptor, diff)


def _image(a, descriptor, image, commit):
    require(descriptor['mediaType'] in (OCI+'manifest.v1+json', DOCKER_MEDIA+'distribution.manifest.v2+json'))
    manifest = _parse(_blob(a, descriptor))
    config = manifest['config']
    require(manifest['schemaVersion'] == 2 and manifest.get('mediaType', descriptor['mediaType']) == descriptor['mediaType']
            and config['mediaType'] in (OCI+'config.v1+json', DOCKER_MEDIA+'container.image.v1+json')
            and config['digest'] == image)
    data = _parse(_blob(a, config))
    require(data['os'] == 'linux' and data['architecture'] == 'amd64' and data['rootfs']['type'] == 'layers')
    if commit:
        require(data['config']['Labels']['io.sabalan.performance.source-commit'] == commit)
    diffs, layers = data['rootfs']['diff_ids'], manifest['layers']
    require(type(diffs) is list and type(layers) is list and len(diffs) == len(layers) > 0)
    for layer, diff in zip(layers, diffs):
        require(re.fullmatch('sha256:[0-9a-f]{64}', diff))
        _blob(a, layer, diff)


def _stopped(f, a):
    serving = f.pin['fleet']
    require(set(serving) == {'backend', 'frontend', 'nginx'}
            and set(f.containers) == set(serving) | RETAINED
            and _ids(cid for cid, _ in f.containers.values()) == a.ids
            and f.commit == f.pin['release']['commit'] and re.fullmatch('[a-f0-9]{40}', f.commit)
            and _read(ROOT / DOCKER / 'engine-id', a).decode().strip() == f.engine_id)
    base = ROOT / DOCKER / 'containers'
    require({path.name for path in base.iterdir()} == set(a.ids))
    stopped = {}
    for role, (cid, image) in f.containers.items():
        if role in serving:
            require(serving[role] == dict(container=cid, image=image))
        raw = _read(base / cid / 'config.v2.json', a)
        row = _parse(raw)
        labels, state = row['Config']['Labels'], row['State']
        require(row['ID'] == cid and row['Image'] == image and row['HasBeenManuallyStopped'] is True
                and labels['com.docker.compose.project'] == 'sabalanerp'
                and labels['com.docker.compose.service'] == role
                and state['Running'] is False and state['Pid'] == 0)
        commit = f.commit if role in ('backend', 'frontend') else None
        if commit:
            require(labels['io.sabalan.performance.source-commit'] == commit)
        if role == 'backend':
            pairs = row['Config']['Env']
            env = dict(pair.split('=', 1) for pair in pairs)
            require(len(env) == len(pairs) and env['APP_COMMIT'] == commit
                    and env['DEPLOYMENT_RELEASE_ID'] == f.pin['release']['release'])
        _image(a, row['ImageManifest'], image, commit)
        stopped[role] = ((cid, image), row['RestartCount'], state['StartedAt'], state['FinishedAt'],
                         hashlib.sha256(raw).hexdigest())
    return stopped


def verify_original_release(original, recovery, masks, *, before_restore=False):
    f, a = original, recovery
    try:
        require(f.operation == a.operation == masks.journal.operation and f.index == len(GATES)
                and masks.version == OLD and masks.journal is a.journal and masks.supervisor is a.supervisor)
        phases = _install_phases(OLD)
        expected = phases[:phases.index('verify-cold-state-and-original-release')]
        offset = len(expected)
        if before_restore:
            expected = phases + ['PACKAGE_STARTED', 'PACKAGE_PID', 'PACKAGE_EXIT', 'PACKAGES_REVERSE_VERIFIED']
        masks.expected = a.expected = expected
        a._check()
        a._check_receipt()
        _validate(a.rows, expected, a.operation)
        mask = expected.index('mask-units-and-package-hooks', len(_install_phases(NEW)))
        require(masks._guard() == a.rows and a.rows[mask]['sha256'] == masks.digest)
        if before_restore:
            require(a.rows[offset]['sha256'] == a.reverse_digest)
        require(a.rows[expected.index('cold-state-independent-recovery')]['sha256'] == a.digest)
        for i, gate in enumerate(GATES):
            evidence = [a.operation, gate, f.binding, f.release, f.engine_id, f.containers,
                        f.snapshot, f.pin, f.report if i >= 2 else None]
            require(hashlib.sha256(owner.encode(evidence)).hexdigest() == a.rows[expected.index(gate)]['sha256'])
        _offline(ROOT, a._guard)
        stopped = _stopped(f, a)
        for version, start in ((NEW, 0), (OLD, len(_install_phases(NEW)))):
            index = expected.index('stop-engine-and-socket', start)
            evidence = [a.operation, 'stop', a.rows[index-1]['sha256'], f.engine_id, version, stopped]
            require(hashlib.sha256(json.dumps(evidence, sort_keys=True).encode()).hexdigest()
                    == a.rows[index]['sha256'])
        _offline(ROOT, a._guard)
        a._check_receipt()
        a._check()
        require(masks._guard() == a.rows)
        proof = _sha([a.rows[:offset], stopped, a.reverse_digest])
        if before_restore:
            require(a.original_release_proof == proof)
        else:
            a.original_release_proof = proof
        return proof
    except Exception:
        raise Blocked('Offline original release unproven') from None
