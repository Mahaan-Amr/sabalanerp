"""Private native SMS transaction boundary. No CLI, admission or grant issuance.

The protected owner keeps host ownership, custody, the original fleet pin
and the heartbeat. Never poll PostgreSQL alongside the migration child.
"""
import hashlib
import json
import re
import stat
import time
from pathlib import Path

import native_checkpoint as archive
import native_postgres_transport as transport
from native_source import _docker
from erp_sms_control import _sms_control
from erp_sms_inputs import verified_sms_inputs
from erp_native_checkpoint import (LEDGER_SHA256, LOADINGS_LEDGER_SHA256,
                                   MEASUREMENT_SHA256, SMS_SHA256, LOADINGS_SHA256)
from erp_native_release import observer
from erp_release_operator import BASE, ENV_FILE, ROOT, require
from erp_sms_checkpoint import check_sms_checkpoint
from erp_sms_drain import _nanos, _persist_drain, _stopped, sms_drain_bytes
from erp_sms_lease import _sms_lease
from erp_sms_transaction_readback import _sms_transaction_reader


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _read_archives(session, checkpoint, identity, pin, guard, *, enrolled_worker=None):
    """Use the verified DB row as the expected contents, never the sidecar."""
    host = observer()
    operation = session['deploymentId']
    release = session['releaseId']
    require(re.fullmatch(r'deploy-\d{8}T\d{6}Z-[a-f0-9]{16}-release', operation)
            and operation == 'deploy-' + release)
    env_pin = host.file_digest(ENV_FILE)
    settings = ENV_FILE.read_text().splitlines()
    backup, = [line.partition('=')[2] for line in settings if line.startswith('DEPLOYMENT_BACKUP_HOST=')]
    require(re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9.-]*', backup)
            and [line for line in settings if line.startswith('DEPLOYMENT_REMOTE_MOUNT_HOST=')]
            == ['DEPLOYMENT_REMOTE_MOUNT_HOST=' + str(archive._REMOTE)])
    guard()
    mount = archive._mount(backup, archive._REMOTE)
    paths = archive._paths(operation, release)
    local, remote, coordination = paths
    side = Path(str(remote) + '.json')
    # The current native catalog comes from a witnessed database exchange.
    # Require the same certificate that the candidate verified in preflight.
    certificate = coordination.parent / 'deployment-protected-catalog-restore.json'
    marker = coordination.parent / 'deployment-maintenance.json'
    proof = host.restored_lineage()
    stage = BASE / ('incident-' + host.RESTORE_ID) / 'DATABASE_PROMOTED-restore.json'
    original = stage.read_bytes()
    require(_sha(original) == proof['promotedSha256'] and proof['after'] == checkpoint['sourceDatabase'])
    host.trusted(coordination.parent, True)
    for private, limit in ((marker, 8192), (certificate, 1024**2)):
        host.trusted(private)
        info = archive._snapshot(private)
        require(0 < info.st_size <= limit and stat.S_IMODE(info.st_mode) == 0o600)
    require(archive._parse(certificate.read_bytes()) == archive._parse(original)['protectedCatalogRestore'])
    state = archive._parse(marker.read_bytes())
    require(state['deploymentId'] == operation and state['releaseId'] == release)
    directory = coordination.parent.stat()
    container = pin['fleet']['backend']['container']
    require(re.fullmatch('[a-f0-9]{64}', container))
    if enrolled_worker is not None:
        require(session['phase'] == 'MIGRATIONS_APPLIED' and callable(enrolled_worker))
        replacement = enrolled_worker()
        require(re.fullmatch('[a-f0-9]{64}', replacement)
                and all(replacement != row['container'] for row in pin['fleet'].values()))
        container = replacement

    def verify_volume():
        if enrolled_worker is not None:
            require(enrolled_worker() == container)
        mount, = [item for item in json.loads(_docker('inspect', '--type=container', '--format',
                                                       '{{json .Mounts}}', container))
                  if item['Destination'] == '/app/recovery-coordination']
        require(mount['Type'] == 'volume' and mount['Name'] == 'sabalanerp_recovery_coordination'
                and mount['RW'] is True and mount['Source'] == str(coordination.parent))
        host.trusted(coordination.parent, True)
        now = coordination.parent.stat()
        require((now.st_dev, now.st_ino) == (directory.st_dev, directory.st_ino))

    verify_volume()
    files = (*paths, Path(str(local) + '.json'), side, marker, certificate)
    identities = [archive._identity(archive._snapshot(path)) for path in files]

    def current():
        guard()
        verify_volume()
        require(host.file_digest(ENV_FILE) == env_pin
                and all(archive._mount(backup, item) == mount for item in (archive._REMOTE, remote, side))
                and archive._paths(operation, release) == paths
                and [archive._identity(archive._snapshot(path)) for path in files] == identities)

    current()
    archive._verify(*paths, current, current=checkpoint)
    require(coordination.stat().st_size <= 64 * 1024**2)
    metadata = archive._parse(coordination.read_bytes())['canonicalMetadata']
    current()
    return current, metadata


def _archives(session, checkpoint, identity, pin, paper, guard):
    current, metadata = _read_archives(session, checkpoint, identity, pin, guard)
    check_sms_checkpoint(session=session, checkpoint=checkpoint, identity=identity, metadata=metadata,
                         pin=pin, paper_receipt=paper)
    current()
    return current


def _transaction_boundary(*, lock, session, identity, pin, advisory_pid, deadline):
    """Bind the existing Maintenance operation to its two verified archives.

    The grant bytes describe the exact expected approval for comparison by
    the owner. Never authorize from a digest computed here. The owner must
    separately authenticate admission before mounting anything.
    """
    try:
        require(Path.cwd() == ROOT and 0 < deadline - time.monotonic() <= 900)
        recheck, checkpoint, started, paper, pid, birth = _sms_lease(
            lock=lock, session=session, identity=identity, advisory_pid=advisory_pid)
        current = _archives(session, checkpoint, identity, pin, paper, recheck)
        drain = sms_drain_bytes(lock, current, pin=pin, checkpoint=checkpoint, started_at=started)
        observed = json.loads(drain)
        release_set = _sha((MEASUREMENT_SHA256 + '\n' + SMS_SHA256 + '\n' + LOADINGS_SHA256).encode('ascii'))
        expected = dict(format='sabalan-native-sms-tracking-grant/v1', operation=session['deploymentId'],
                        release=session['releaseId'], tokenSha256=_sha(session['leaseToken'].encode('ascii')),
                        target=session['targetCommit'], image=session['controlImage'], previous=observed['image'],
                        system=identity['systemIdentifier'], oid=identity['databaseOid'], operator=identity['operator'],
                        pid=pid, birth=birth, checkpoint=checkpoint['checksum'], rows=paper,
                        releaseSet=release_set, before=LEDGER_SHA256, after=LOADINGS_LEDGER_SHA256,
                        delivery=_sha(drain), hold=observed['hold'], worker=observed['worker'])
        grant = (json.dumps(expected, sort_keys=True, separators=(',', ':')) + '\n').encode('ascii')
        receipt = _sms_transaction_reader(lock=lock, session=session, identity=identity,
                                          advisory_pid=advisory_pid, deadline=deadline)
        started_ns = _nanos(started)
        stopped = _stopped(expected['worker'], expected['previous'], started_ns)
        require(stopped[2] == observed['finishedAt'])
        used = False

        def quiet():
            current()
            require(time.monotonic() < deadline and 0 <= time.time_ns() - _nanos(observed['observedAt']) < 180 * 10**9
                    and _stopped(expected['worker'], expected['previous'], started_ns) == stopped)

        def collect(child):
            nonlocal used
            require(not used)
            used = True
            # The reader waits for successful exit before opening its own
            # read-only catalog connection. No SQL guard before that point.
            installation, reference = receipt(child)
            current()
            require(_stopped(expected['worker'], expected['previous'], started_ns) == stopped
                    and time.monotonic() < deadline)
            return installation, reference

        # The independent owner needs this exact time-bound observation.
        # It alone publishes the grant. Never derive admission from the file.
        _persist_drain(lock=lock, guard=quiet, operation=session['deploymentId'],
                       drain=drain, hold_digest=expected['hold'])
        attempted = False

        def run(*, grant_digest, drain_digest, hold_digest, supervise):
            # One attempt only. The caller has independently authorized and
            # published the grant and owns the child's entire lifetime.
            nonlocal attempted
            require(not attempted and callable(supervise))
            attempted = True
            require(grant_digest == _sha(grant) and drain_digest == expected['delivery']
                    and hold_digest == expected['hold'])
            with verified_sms_inputs(lock, lock_guard, operation=session['deploymentId'],
                                     grant_digest=grant_digest, drain_digest=drain_digest,
                                     hold_digest=hold_digest) as paths:
                quiet()
                graph = transport.render_graph(ENV_FILE, identity, ROOT)
                roles = transport.verify_control_graph(pin['release']['operation'], graph)
                require(re.fullmatch(rb'[a-f0-9]{64}\n', roles))
                image, = json.loads(_docker('image', 'inspect', expected['image']))
                argv, env = _sms_control(session=session, identity=identity, paths=paths,
                                         deployment_environment=graph['services']['deployment']['environment'],
                                         image_inspect=image, grant_sha256=grant_digest,
                                         drain_sha256=drain_digest, hold_sha256=hold_digest)
                result = None

                def consume(child):
                    nonlocal result
                    require(result is None and list(child.args) == argv)
                    result = collect(child)

                try:
                    quiet()
                    require(supervise(tuple(argv), env, consume) is None)
                    require(used and type(result[0]) is bytes and 0 < len(result[0]) <= 16384
                            and type(result[1]) is dict)
                finally:
                    env.clear()
                current()
                return result

        held = lock.check()

        def lock_guard():
            # The input context also exits on launch failure. A failing
            # supervisor may still be fencing the child. Never query then.
            require(lock.check() == held and time.monotonic() < deadline)

        return drain, grant, run
    except Exception:
        raise RuntimeError('ERP_SMS_TRANSACTION_BOUNDARY_UNPROVEN') from None
