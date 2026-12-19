"""Private Engine gate under the inherited deployment lock. No cleanup authority."""
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import time

from docker_engine_controller import Blocked, require
from native_checkpoint import _REMOTE, _mount, _parse
from native_engine_admission import ROOT, PACKAGES, _chain, _digest, _encode, _read
from native_engine_bound import measure_bulk
from native_engine_cold import ROOTS, VOLUMES, SNAPSHOTS, BLOBS, _under_root
import native_engine_overlay as overlay
from native_engine_packages import OLD, NEW, NAMES, _deb
from native_engine_session import ROOT as REPO, ENV, REPORTS
from native_host_packages import _lock

SOURCE_ROOT = Path('/')
GIB = 1024**3
PG = '/var/lib/sabalan-postgres/data'
RECOVERY = '/' + VOLUMES + '/sabalanerp_backend_recovery/_data'
OPS = Path(__file__).resolve().parents[2]


def _reserve(size):
    return size + (size + 19)//20


def _capacity(available, threshold):
    # The protected gate requires strictly more than the reserved threshold.
    required = threshold + 1
    return dict(availableBytes=available, requiredBytes=required,
                shortfallBytes=max(0, required - available))


class NativeEngineStorage:
    def __init__(self, operation, *, transfer, custody=None):
        self._custody = custody
        self.operation = operation
        self._transfer = dict(transfer)
        self._pin = None
        self._failed = False
        self._live = True
        self._staged = None
        self._ceiling = None
        self._cold_bound = None

    @property
    def writable_digest(self):
        require(not self._failed and self._pin is not None and not self._live)
        return self._inventory['sha256']

    def bulk_limit(self, custody):
        require(not self._failed and self._pin is not None and not self._live
                and custody is self._custody and custody._scratch is not None
                and custody.transfer == self._transfer and custody.operation == self.operation)
        limit = self._ceiling['size']
        require(type(limit) is int and 0 < limit < 2**63)
        return limit

    def stream_bound(self, recovery, references, guard, *, reverse):
        c = recovery.coverage.custody
        limit = self.bulk_limit(c)
        require(recovery.inventory == self._inventory and recovery.endpoint == self._transfer
                and self._pin == (_lock(), _pins(self._transfer))
                and recovery.coverage.checkpoint.mount == self._pin[1][2]
                and (self._cold_bound is not None) == reverse)
        measured = measure_bulk(operation=self.operation, public_pem=c.public_pem, pin=c.pin,
                                inventory=recovery.inventory, guard=guard, root=SOURCE_ROOT,
                                references=references, bulk=recovery.bulk)
        require(measured['immutable'] == self._ceiling['immutable']
                and measured['complete_recovery'] is False
                and re.fullmatch('[a-f0-9]{64}', measured['references'])
                and type(measured['size']) is int and 0 < measured['size'] <= limit)
        if reverse:
            require(self._cold_bound == measured)
        else:
            self._cold_bound = measured
        return self.stream_proof(c)

    def before_upload(self, recovery):
        self._measure(self.operation, 'both-storage-hosts', idle=False, recovery=recovery,
                      before_upload=True)

    def stream_proof(self, custody):
        self.bulk_limit(custody)
        require(self._cold_bound is not None)
        return _digest(_encode([self._ceiling, self._cold_bound]))

    def preflight(self):
        """Under fd 9, before Journal creates engine.active or ownership changes."""
        return self._measure(self.operation, 'both-storage-hosts', idle=True)

    def evidence(self, operation, gate, *, recovery=None):
        return self._measure(operation, gate, idle=False, recovery=recovery)

    def _measure(self, operation, gate, *, idle, recovery=None, before_upload=False):
        rejection = 'Engine storage unproven'
        try:
            require(not self._failed and idle == (self._pin is None)
                    and operation == self.operation and gate == 'both-storage-hosts'
                    and re.fullmatch('[a-zA-Z0-9_-]{1,50}', operation))
            stream = self._custody is not None
            if stream:
                from native_engine_custody import NativeEngineCustody
                c = self._custody
                require(type(c) is NativeEngineCustody and c.operation == operation
                        and c.transfer == self._transfer and (c._scratch is None) == (recovery is None))
                c.check()
            pin = _lock(), _pins(self._transfer)
            if idle:
                self.backup_host = pin[1][0]
                self._base = _forecast()
                self._packages = _packages()
                self._pin = pin
            require(self._pin == pin)
            production, backup, proof, checkpoint = self._base
            archives, installed = self._packages
            # Only preflight and the first receipt precede stop-engine-and-socket.
            def guard():
                require(_lock() == pin[0])

            current, views, inventory = _sources(self._live, guard, None if idle else self._inventory)
            if idle:
                self._inventory = inventory
                self._floor = current
                self._views = views
                if stream:
                    checked = 0

                    def watch():
                        nonlocal checked
                        now = time.monotonic()
                        require(now < c.deadline)
                        if now - checked >= 1:
                            guard()
                            c.check()
                            checked = now

                    self._ceiling = measure_bulk(operation=operation, public_pem=c.public_pem,
                                                 pin=c.pin, inventory=inventory, guard=watch,
                                                 root=SOURCE_ROOT)
                    require(self._ceiling['references'] is None
                            and self._ceiling['complete_recovery'] is False
                            and type(self._ceiling['size']) is int and 0 < self._ceiling['size'] < 2**63
                            and re.fullmatch('[a-f0-9]{64}', self._ceiling['immutable'])
                            and _views(True) == views)
            elif self._live:
                require(self._views == views and recovery is None)
                self._live = False
            cold, bulk = map(max, zip(self._floor, current, strict=True))
            # Cold and writable: tar, compressed, sealed, readback, reverse
            # extraction and failed-state copy. Only locked, exclusive custody
            # with direct streaming rules out a local bulk envelope.
            # Only the pinned sealed stream gets immutable content credit.
            staged = None
            if before_upload:
                require(stream and not self._live and self._staged is None and self._cold_bound
                        and recovery.coverage.storage is self and recovery.coverage.custody is c
                        and recovery.coverage.checkpoint.step == 3)
            elif recovery is not None:
                require(not idle and not self._live and self._staged is not False)
                staged = self._completed(recovery)
                self._staged = recovery if self._staged is None else False
            else:
                require(self._staged is None)
            scratch = 6*cold + (0 if stream else bulk)
            upload = cold + (self._ceiling['size'] if stream else bulk)
            if before_upload or staged:
                # The verified checkpoint and staged local cold files already
                # occupy blocks. Keep failed-state space and rollback reserves.
                # Before upload the entire pinned stream plus cold transfer
                # must still fit. Only journaled receipts retire those charges.
                production -= checkpoint
                backup -= checkpoint
                scratch = cold
                if before_upload:
                    artifacts = recovery.receipt['artifacts']
                    require(set(artifacts) == {'cold.enc', 'writable.enc', 'metadata.enc'})
                    sizes = [item['size'] for item in artifacts.values()]
                    require(all(type(n) is int and n > 0 for n in sizes))
                    upload = max(cold, sum(sizes)) + self._ceiling['size']
                else:
                    upload = cold - self._floor[0]
            local = production + _reserve(scratch + archives + 2*installed + GIB)
            # Charge checkpoint and Engine together even on separate mounts.
            remote = backup + _reserve(upload + GIB)
            cache = _reserve(archives + 64*1024**2)
            independent = _independent(self._transfer)
            free, run, mounted = _space()
            require(pin == (_lock(), _pins(self._transfer)))
            if stream:
                c.check()
            if not (free > local and run > cache and min(mounted, independent) > remote):
                # Only measured byte counts and fixed labels may leave custody.
                rejection = json.dumps(dict(
                    format='sabalan-engine-storage-shortfall/v1',
                    reason='ENGINE_STORAGE_SHORTFALL', mutationAllowed=False,
                    production=_capacity(free, local), runtime=_capacity(run, cache),
                    backupMount=_capacity(mounted, remote),
                    transferEndpoint=_capacity(independent, remote),
                    protectedAllocations=dict(
                        productionBaseBytes=production, backupBaseBytes=backup,
                        coldBytes=cold, bulkBytes=bulk, scratchBytes=scratch, uploadBytes=upload,
                        archiveBytes=archives, installedAndRollbackBytes=2*installed,
                        productionReserveBytes=local-production-scratch-archives-2*installed,
                        backupReserveBytes=remote-backup-upload, runtimeReserveBytes=cache-archives)),
                    sort_keys=True)
                raise Blocked(rejection)
            if staged:
                self._receipts(recovery)
            return _digest(_encode([operation, gate, pin, proof, staged, local, cache, remote,
                                    inventory['sha256'], self._ceiling, cold, bulk, free, run, mounted, independent]))
        except Exception:
            self._failed = True
            raise Blocked(rejection) from None

    def _completed(self, recovery):
        from native_engine_coverage import NativeEngineCoverage
        from native_engine_recovery import NativeEngineRecovery
        from native_engine_packages import _install_phases, _validate

        reverse = self._staged is not None
        require(type(recovery) is NativeEngineRecovery and type(recovery.coverage) is NativeEngineCoverage
                and (not reverse or recovery is self._staged))
        c = recovery.coverage
        checkpoint = c.checkpoint
        require(c.step == checkpoint.step + 1 == (5 if reverse else 4)
                and self.operation == recovery.operation == c.custody.operation == checkpoint.fleet.operation
                and self._transfer == recovery.endpoint == c.custody.transfer
                and self.backup_host == checkpoint.backup and checkpoint.mount == self._pin[1][2]
                and recovery.directory == c.custody.directory and recovery.inventory == self._inventory)
        self._receipts(recovery)
        phases = _install_phases(OLD if reverse else NEW)
        rows = recovery.host.history(recovery.journal, recovery.supervisor)
        require(phases[-3] == 'both-storage-hosts')
        _validate(rows, phases[:-3], self.operation)
        require(rows[phases.index('cold-state-independent-recovery')]['sha256'] == recovery.digest
                and rows[phases.index('checkpoint-still-valid-and-no-later-writes' if reverse else
                                      'independent-full-readback-manifest-archive-sidecars')]['sha256']
                    == checkpoint.digest
                and (not reverse or rows[-1]['sha256'] == recovery.reverse_digest))
        return rows[-1]['sha256']

    def _receipts(self, recovery):
        c = recovery.coverage
        c.custody.check()
        recovery._check_receipt()
        require(_parse((recovery.directory/'receipt.json').read_bytes())['state'] == recovery.state_pin
                and _digest(c.data) == recovery.covered
                and c.storage is self)
        c.check_record(recovery)


def _run(argv, data=b'', **env):
    # Reap the whole private group on timeout, including SSH and Node helpers.
    child = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, env=dict(PATH='/usr/sbin:/usr/bin:/sbin:/bin',
                             HOME='/root', LC_ALL='C', **env), pass_fds=(9,), start_new_session=True)
    try:
        output, _ = child.communicate(data, timeout=420 if env else 60)
    except BaseException:
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        finally:
            child.wait()
        raise
    require(child.returncode == 0)
    return output


def _pins(transfer):
    raw = _read(ENV, 1024**2)
    def value(key):
        start = 'DEPLOYMENT_' + key + '='
        line, = [line for line in raw.decode().splitlines() if line.startswith(start)]
        return line[len(start):]

    host = value('BACKUP_HOST')
    require(host == transfer['host'] and re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}', host)
            and value('REMOTE_MOUNT_HOST') == _REMOTE.as_posix()
            and value('BACKUP_USER') == 'sabalan-backup'
            and value('BACKUP_OPERATIONS_USER') == 'sabalan-backup-ops'
            and transfer['user'] not in ('root', 'sabalan-backup', 'sabalan-backup-ops')
            and re.fullmatch('[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}', transfer['user'])
            and type(transfer['port']) is int and 0 < transfer['port'] <= 65535)
    paths = [value('BACKUP_SSH_KEY_FILE'), value('BACKUP_OPERATIONS_SSH_KEY_FILE'),
             str(transfer['identity']), value('BACKUP_KNOWN_HOSTS_FILE'), str(transfer['known_hosts'])]
    require(all(re.fullmatch('/[a-zA-Z0-9_./-]+', path) for path in paths))
    keys = [_digest(_read(Path(path), 65536, i < 3)) for i, path in enumerate(paths)]
    require(len(set(keys[:3])) == 3)
    roots = _root_pins()
    pins = [_digest(raw), keys, paths, transfer['user'], transfer['port'], roots]
    return host, _digest(_encode(pins)), _mount(host, _REMOTE)


def _root_pins():
    roots = []
    for path in (ROOT, PACKAGES, REPO, REPORTS, Path('/var/lib/docker'), Path('/var/lib/containerd'),
                 Path(PG), Path(RECOVERY), Path('/run')):
        info = path.lstat()
        roots.append((path.as_posix(), info.st_dev, info.st_ino))
    return roots


def _independent(transfer):
    argv = ['/usr/bin/sftp', '-b', '-', '-F', '/dev/null', '-P', str(transfer['port']),
            '-oIdentityFile=' + str(transfer['identity']), '-oPreferredAuthentications=publickey',
            '-oIdentitiesOnly=yes', '-oIdentityAgent=none', '-oForwardAgent=no', '-oBatchMode=yes',
            '-oStrictHostKeyChecking=yes', '-oGlobalKnownHostsFile=/dev/null', '-oUpdateHostKeys=no',
            '-oUserKnownHostsFile=' + str(transfer['known_hosts']), transfer['user']+'@'+transfer['host']]
    header, row = _run(argv, b'@df /engine-recovery\n').splitlines()
    require(header.split() == b'Size Used Avail (root) %Capacity'.split())
    size, used, available, root, percent = row.split()
    require(all(field.isdigit() for field in [size, used, available, root])
            and re.fullmatch(rb'\d{1,3}%?', percent)
            and int(root) + int(used) in (int(size), int(size)-1)
            and 0 <= int(available) <= int(root) <= int(size) and int(size) > 0)
    return int(available)*1024


def _forecast(*, include_available=False):
    data = _run(['/bin/sh', OPS/'deploy/scripts/storage-preflight.sh', ENV, REPO, OPS,
                 '0', '0', 'docker-compose.prod.yml'], DEPLOYMENT_APPLICATION_TOPOLOGY='erp-only',
                DEPLOYMENT_STORAGE_STAGE='forecast', SABALAN_STORAGE_WATCH='1')
    check, local, backup = map(_parse, data.splitlines())
    require(check['format'] == 'sabalan-host-backup-retention-prerequisites/v1'
            and check['inspected'] is True and check['mutation'] is False and check['sshStarted'] is False
            and local['stage'] == 'forecast' and local['project'] == 'sabalanerp'
            and backup['project'] == 'sabalanerp-backup' and local['inventory']['protectedReferences'] > 0)
    for result in (local, backup):
        row, = result['capacity']
        require(result['mode'] == 'forecast' and result['ok'] is True and result['sufficient'] is True
                and row['shortfallBytes'] == 0)
        for key in ('availableBytes', 'requiredBytes'):
            require(type(row[key]) is int and 0 < row[key] == result[key] < 2**53)
        require(row['availableBytes'] > row['requiredBytes'])
    peak, = local['capacity']
    require(peak['reserveBytes'] == GIB and local['remoteRequiredBytes'] == backup['requiredBytes']
            and {'/var/lib/docker', PG, PG+'/pg_wal', RECOVERY+'/packages',
                 '/'+SNAPSHOTS.rsplit('/',1)[0], REPORTS.as_posix()} <= set(peak['roots']))
    required, checkpoint = _engine_peak(peak, backup['requiredBytes'])
    result = required, backup['requiredBytes'], _digest(data), checkpoint
    if include_available:
        return (*result, local['availableBytes'], backup['availableBytes'])
    return result


def _engine_peak(peak, remote):
    # A forecast models installing both application images. Engine replacement
    # never installs either. Only recognize the existing single-device rollback
    # peak, where the three equal charges also occur in every checkpoint phase.
    full = peak['requiredBytes']
    if peak.get('phase') != 'rollback':
        return full, 0
    allocations = peak.get('allocations', [])
    expected = ['encryptedCheckpoint', 'checkpointPayload', 'stagedDatabase',
                'postgresWorkingReserve', 'rollbackFileCopies', 'candidateArchivesAndSidecars',
                'candidateContent', 'candidateUnpackedLayers']
    if [a['purpose'] for a in allocations] != expected:
        return full, 0
    sizes = [a['bytes'] for a in allocations]
    require(all(type(n) is int and n >= 0 for n in sizes)
            and sum(sizes) + peak['reserveBytes'] == full)
    package, payload, _, _, _, archive, content, layers = sizes
    if package == payload and _reserve(package) == remote and archive == content == layers:
        return full - archive - content - layers, package
    return full, 0


def _packages():
    chain = _chain()
    archives = installed = 0
    for name in NAMES:
        for version in (OLD, NEW):
            path = _deb(PACKAGES, name, version)
            data = _read(path, 32*1024**2, False)
            require(_digest(data) == chain['archives'][path.name])
            size = _run(['/usr/bin/dpkg-deb', '--field', path, 'Installed-Size']).strip()
            require(size.isdigit() and int(size) > 0)
            installed += int(size)*1024
            archives += len(data)
    return archives, installed


def _space():
    # The supported layout is a single persistent filesystem plus /run.
    # Refuse split mounts instead of double-counting free bytes.
    device = Path('/').stat().st_dev
    paths = [REPO, REPORTS, REPO/'.deploy-state', ROOT, PACKAGES, Path(PG), Path(PG+'/pg_wal'),
             Path(RECOVERY), Path('/var/lib/docker'), Path('/var/lib/containerd'),
             Path('/etc/systemd/system'), Path('/usr/bin'), Path('/usr/lib'), Path('/usr/sbin'),
             Path('/var/lib/dpkg'), Path('/var/log'), Path('/tmp'), Path('/var/tmp')]
    require(all(p.resolve(strict=True) == p and p.is_dir() and p.stat().st_dev == device for p in paths))
    require(len({device, Path('/run').stat().st_dev, _REMOTE.stat().st_dev}) == 3)
    def free(path):
        fs = os.statvfs(path)
        require(fs.f_frsize > 0 and fs.f_bavail >= 0 and not fs.f_flag & os.ST_RDONLY)
        return fs.f_bavail * fs.f_frsize
    return min(map(free, paths)), free('/run'), free(_REMOTE)


def _views(live):
    expected = set()
    containers = {}
    if live:
        rows = _run(['/usr/bin/docker', '--host=unix:///var/run/docker.sock', 'ps', '--all', '--no-trunc',
                     '--format', '{{.ID}} {{.Label "com.docker.compose.project"}} '
                     '{{.Label "com.docker.compose.service"}} {{.State}}']).decode().splitlines()
        roles = dict.fromkeys(('backend', 'frontend', 'nginx'), 'running')
        roles.update(dict.fromkeys(('postgres', 'clamav', 'inquiry'), 'exited'))
        for row in rows:
            cid, project, role, state = row.split()
            require(re.fullmatch('[a-f0-9]{64}', cid) and project == 'sabalanerp'
                    and cid not in containers and roles.pop(role, None) == state)
            containers[cid] = role
            if state == 'running':
                expected.add('/var/lib/docker/rootfs/overlayfs/' + cid)
        require(not roles and len(expected) == 3)
    mounts = Path('/proc/self/mountinfo').read_text().splitlines()
    require(mounts)
    views = {}
    for line in mounts:
        fields = line.split()
        path = fields[4]
        if _under_root(path):
            require(path in expected and path not in views and fields[3] == '/'
                    and fields[-3:-1] == ['overlay', 'overlay'])
            views[path] = line
    require(views.keys() == expected)
    return views, containers


def _sources(live, guard, pinned):
    views, containers = _views(live)
    if live:
        inventory = overlay.discover_writable(guard=guard, container_ids=containers)
        require(pinned is None or inventory == pinned)
    else:
        inventory = pinned
        require(overlay._snapshot_pins(Path('/'), guard) == inventory['snapshots'])
    writable = {entry['number'] for entry in inventory['entries'].values()}
    files = _files(set(views), inventory['snapshots'])
    totals = archive_bytes(files, Path('/').stat().st_dev, writable)
    require(overlay._snapshot_pins(Path('/'), guard) == inventory['snapshots']
            and _views(live) == (views, containers))
    return totals, (views, containers), inventory


def _files(views, snapshots):
    pending = {}
    for number, (directory, fs) in snapshots.items():
        name = f'/{SNAPSHOTS}/{number}'
        pending[name] = directory
        pending[name+'/fs'] = fs

    def fail(error):
        raise error

    for name in ROOTS:
        root = Path('/') / name
        try:
            info = root.lstat()
        except FileNotFoundError:
            require(name not in ROOTS[:2])
            continue
        require(root.resolve(strict=True) == root)
        yield str(root), info
        if root.is_dir():
            for base, dirs, files, fd in os.fwalk(root, onerror=fail):
                if base in pending:
                    opened = os.fstat(fd)
                    require([opened.st_dev, opened.st_ino] == pending.pop(base))
                # Prune merged views in place. Their backing snapshots are charged below.
                for child in dirs.copy() if views else ():
                    path = os.path.join(base, child)
                    if path in views:
                        dirs.remove(child)
                        views.remove(path)
                for child in dirs + files:
                    yield os.path.join(base, child), os.stat(child, dir_fd=fd, follow_symlinks=False)
    require(not views and not pending)


def archive_bytes(entries, device, writable):
    """Bound logical and allocated space including sparse files and every hard link."""
    cold = bulk = 0
    for path, info in entries:
        require(info.st_dev == device)
        amount = max(info.st_size, info.st_blocks*512, 4096) + 4096
        # Match cold._render and bulk._sample. The snapshot directory and
        # work tree remain bulk even for an Active upper filesystem.
        if path.startswith('/'+SNAPSHOTS+'/'):
            number, _, child = path[len(SNAPSHOTS)+2:].partition('/')
            is_bulk = number not in writable or child.split('/', 1)[0] != 'fs'
        else:
            is_bulk = (path.startswith('/'+BLOBS+'/')
                       or path == '/'+VOLUMES+'/backingFsBlockDev'
                       or (path.startswith('/'+VOLUMES+'/') and '/_data/' in path+'/'))
        if is_bulk:
            bulk += amount
        else:
            cold += amount
    require(cold > 0 and bulk > 0)
    return cold, bulk
