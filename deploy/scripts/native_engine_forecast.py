"""Read-only diagnostic under inherited deployment lock. No maintenance receipt."""
from hashlib import sha256
import importlib.util
import json
from pathlib import Path
import re
import subprocess
import sys
import time
from types import SimpleNamespace

from cryptography.hazmat.primitives import serialization

HERE = Path(__file__).resolve().parent
if __name__ == '__main__':
    sys.path.insert(0, str(HERE))

from docker_engine_controller import Blocked, require
import native_checkpoint as archive
from native_engine_bound import measure_bulk
from native_engine_bulk_pack import _readback
import native_engine_coverage as coverage
from native_engine_session import _read
import native_engine_storage as storage
import native_postgres as pg


def _idle():
    spec = importlib.util.spec_from_file_location('observer', HERE / 'storage-native.py')
    observer = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(observer)
    armed = observer.retention(retiring=True)
    pin, _, _ = observer.host.observe(False)
    require(armed[0] == observer.host.pin_digest(pin))
    release = pin['release']
    operation = release['operation']
    require(re.fullmatch('deploy-[a-zA-Z0-9_-]{1,43}', operation))
    identity = pg.verify()
    require(identity['systemIdentifier'] == release['system'] and identity['databaseOid'] == release['oid'])
    sql = f"""BEGIN READ ONLY;
        SELECT "checkpointJson" FROM public.deployment_operations
        WHERE id='{operation}' AND phase='COMPLETED' AND "completedAt" IS NOT NULL AND "activeKey" IS NULL
          AND "checkpointJson"->>'targetCommit'="targetCommit" AND "checkpointJson"->>'releaseId'="releaseId";
        ROLLBACK;"""
    result = subprocess.run([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET, '-p', '5432',
                             '-U', identity['operator'], '-d',
                             f"dbname={identity['database']} require_auth=scram-sha-256 passfile={pg.BASE}/pgpass"],
                            input=sql.encode('ascii'), check=True, capture_output=True, timeout=8, env=pg.ENV)
    current = archive._parse(result.stdout)
    archive._validate(current)
    require(pg.verify() == identity and current['id'] == operation
            and current['releaseId'] == release['release'] and current['targetCommit'] == release['commit']
            and current['sourceDatabase'] == dict(name=identity['database'], oid=release['oid'],
                                                  systemIdentifier=release['system'])
            and observer.rollback_images(current['rollbackReleaseSet']) == armed[4:])
    env = storage._read(storage.ENV, 1024**2)
    def value(key):
        prefix = 'DEPLOYMENT_' + key + '='
        line, = [line for line in env.decode().splitlines() if line.startswith(prefix)]
        return line[len(prefix):]
    host = value('BACKUP_HOST')
    require(re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}', host)
            and value('REMOTE_MOUNT_HOST') == str(archive._REMOTE))
    key = storage.REPO / value('SECRET_DIR') / 'remote-recovery-public.pem'
    return current, host, storage._read(key, 16384, False), (armed, sha256(env).digest())


def _balance(free, required):
    return dict(availableBytes=free, requiredBytes=required, surplusBytes=max(0, free-required),
                shortfallBytes=max(0, required-free))


def forecast():
    try:
        lock = storage._lock()
        deadline = time.monotonic() + 3600
        idle = _idle()
        current, host, pem, _ = idle
        operation = current['id']
        mount = archive._mount(host, archive._REMOTE)
        endpoint = SimpleNamespace(backup=host, mount=mount)
        last = 0

        def guard():
            nonlocal last
            now = time.monotonic()
            require(now < deadline)
            if now - last >= 1:
                require(storage._lock() == lock and archive._mount(host, archive._REMOTE) == mount)
                last = now

        def references():
            report = coverage.REPORTS / f'remote-retention-{operation}-AFTER_CHECKPOINT.json'
            digest = sha256(_read(report, 0o400, 8388608)).hexdigest()
            points = coverage._points(operation, digest)
            older = coverage._older_archive(points[1], endpoint, guard)
            pins = {older: archive._identity(archive._snapshot(older))}
            refs = coverage._reference_pair(current, points[0], endpoint, guard, pins, completed=True)
            volumes = coverage.ROOT / coverage.VOLUMES
            coordination = volumes / 'sabalanerp_recovery_coordination/_data/deployment-checkpoint.json'
            side = volumes / 'sabalanerp_backend_recovery/_data/packages' / (operation+'.sabrec.json')
            pins[coordination] = archive._identity(archive._snapshot(coordination))
            require(_read(coordination, 0o600, 64*1024**2) == _read(side, 0o600, 64*1024**2))
            return (digest, pins), refs, older, points[1]

        guard()
        local, remote, _, _, production_free, backup_free = storage._forecast(include_available=True)
        packages = storage._packages()
        (initial, raw), views, inventory = storage._sources(True, guard, None)
        evidence, refs, older, point = references()
        with coverage._package(older, endpoint) as stream:
            require(_readback(stream, guard, point['size']) == point['checksum'])
        public = serialization.load_pem_public_key(pem)
        der = public.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
        options = dict(operation=operation, public_pem=pem, pin=sha256(der).hexdigest(),
                       inventory=inventory, guard=guard, root=coverage.ROOT)
        ceiling = measure_bulk(**options)
        measured = measure_bulk(**options, references=refs)
        require(ceiling['references'] is None and measured['references']
                and ceiling['immutable'] == measured['immutable']
                and ceiling['complete_recovery'] is measured['complete_recovery'] is False
                and 0 < measured['size'] <= ceiling['size'] < 2**63)
        (cold, latest), after, _ = storage._sources(True, guard, inventory)
        require(after == views and _idle() == idle and packages == storage._packages()
                and references()[0] == evidence)
        cold = max(cold, initial)
        # The completed pair illustrates the stopped measurement only.
        # Budget the live ceiling with every mutable package included.
        bulk = ceiling['size']
        archives, installed = packages
        free, run, mounted = storage._space()
        free, mounted = min(free, production_free), min(mounted, backup_free)
        guard()
        require(storage._lock() == lock and archive._mount(host, archive._REMOTE) == mount)
        reserve = storage._reserve
        return dict(mutationAllowed=False, releaseReady=False, operationRevalidationRequired=True,
                    engineTransferVerified=False, bulkBoundBytes=measured['size'], coldBytes=cold,
                    streamLimitBytes=bulk, backupBulkBytes=bulk, inventoryBulkBytes=max(raw, latest),
                    production=_balance(free, local + reserve(6*cold + archives + 2*installed + storage.GIB)),
                    runtime=_balance(run, reserve(archives + 64*1024**2)),
                    backup=_balance(mounted, remote + reserve(cold + bulk + storage.GIB)))
    except Exception:
        raise Blocked('Engine forecast unavailable') from None


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 1 and sys.flags.isolated and sys.dont_write_bytecode)
        print(json.dumps(forecast(), sort_keys=True))
    except Exception:
        sys.exit('ENGINE_FORECAST_UNPROVEN')
