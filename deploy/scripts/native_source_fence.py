"""Read-only ERP source observations while the protected caller holds deployment.lock."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import stat
import subprocess

from docker_engine_controller import require
from native_source import DockerSource, _docker


def verify_fleet(pins, rows):
    """Fingerprint restarts even when the previous container status was restored."""
    require(set(pins) == {'backend', 'frontend', 'nginx', 'postgres', 'clamav', 'inquiry'})
    result = {}
    for row in rows:
        labels = row['Config']['Labels']
        name = labels['com.docker.compose.service']
        live = name in ('postgres', 'nginx')
        state = row['State']
        require(name in pins and name not in result and labels['com.docker.compose.project'] == 'sabalanerp'
                and (row['Id'], row['Image']) == pins[name]
                and re.fullmatch('[a-f0-9]{64}', row['Id'])
                and re.fullmatch('sha256:[a-f0-9]{64}', row['Image'])
                and state['Running'] is live and state['Paused'] is state['Restarting'] is False
                and state['Status'] == ('running' if live else 'exited')
                and (state['Pid'] > 1 if live else state['Pid'] == 0)
                and row['HostConfig']['RestartPolicy'] == dict(Name='unless-stopped', MaximumRetryCount=0))
        result[name] = (pins[name], row['RestartCount'], state['Pid'], state['StartedAt'], state['FinishedAt'])
    require(result.keys() == pins.keys())
    return result


def verify_maintenance(value, operation, release):
    require(isinstance(value, dict) and set(value) == {'deploymentId', 'releaseId', 'message', 'activatedAt'}
            and value['deploymentId'] == operation and value['releaseId'] == release
            and isinstance(value['message'], str)
            and re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z', value['activatedAt']))


def _load(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


recovery = _load('same-release-host')
legacy = _load('legacy-backend-signal')
owner = recovery.owner
DIRECTORY = Path('/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data')
LOCK = DIRECTORY / 'deployment-runtime-control.lock'


def runtime_lock():
    import fcntl
    file = os.fdopen(os.open(LOCK, os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK), 'r+b')
    try:
        fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return file
    except BaseException:
        file.close()
        raise


def _control(file):
    fd = file.fileno()
    named, inherited = LOCK.lstat(), os.fstat(fd)
    require(LOCK.resolve(strict=True) == LOCK and stat.S_ISREG(named.st_mode)
            and named.st_uid == 0 and named.st_nlink == 1 and not named.st_mode & 0o022
            and (named.st_dev, named.st_ino) == (inherited.st_dev, inherited.st_ino))
    require(re.search(r'^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+' + str(os.getpid())
                      + r'\s+[0-9a-f]+:[0-9a-f]+:' + str(named.st_ino) + r'\s+0\s+EOF\s*$',
                      Path(f'/proc/self/fdinfo/{fd}').read_text(), re.M))
    return named.st_dev, named.st_ino


class SourceFence:
    """Hold the cooperating runtime lock across close and private overlap only."""
    def __init__(self, supervisor, containers):
        self.supervisor = supervisor
        self.source = supervisor.renew
        self.pins = {name: tuple(pin) for name, pin in containers.items()}
        self.used = self.active = False

    def __enter__(self):
        require(not self.used and type(self.source) is DockerSource)
        self.used = True
        self.file = runtime_lock()
        try:
            self.lock = self.file.__enter__()
            self.active = True
            self.boundary = None
            lease = self.source._lease
            self.boundary = self.fenced(self.source._owner, lease._release, lease._commit)
            return self
        except BaseException:
            self.__exit__(None, None, None)
            raise

    def __exit__(self, *exc):
        self.active = False
        self.file.__exit__(*exc)

    def fenced(self, original, release, commit):
        with self.supervisor.lock:
            require(self.active)
            self.active = False
            source = self.source
            lease = source._lease
            require(self.supervisor.renew is source and not source._lost
                    and self.supervisor.thread.is_alive() and not self.supervisor.stop.is_set()
                    and self.supervisor.owner == original == source._owner
                    and source._host.check() == original[0]
                    and (original[2], release, commit) == (lease._operation, lease._release, lease._commit)
                    and all(self.pins[k] == v for k, v in source._containers.items()))
            sample = observe(self.lock, self.pins, source)
            require(self.boundary is None or sample == self.boundary)
            self.active = True
            return sample


def probe():
    for domain in ('sabalanerp.com', 'inquiry.sabalanerp.com'):
        for path in ('/', '/api/ready'):
            require(subprocess.check_output([
                '/usr/bin/curl', '-q', '--noproxy', '*', '-sS', '--max-time', '2',
                '--resolve', domain + ':443:127.0.0.1', '-o', '/dev/null', '-w', '%{http_code}',
                'https://' + domain + path], timeout=3, env={'PATH': '/usr/bin:/bin'},
                stderr=subprocess.DEVNULL) == b'503')


# Deployed 362ee2fe ERP-only configuration, after authorized domain substitution.
NGINX = {
    'maintenance-check.conf': 'dd6e54d2c9be32924419f904ba9dccccc35adfde7ff6ad32eea2111826ae553b',
    'conf.d/default.conf': 'be65978aa4b3612511e8f13a05ba5ecf2397d71b7559e95fb1878c42d7028102',
    'nginx.conf': '620e69040955ee04cc28b379364aee81ad99fbe6e89d637f18cf1d28b174cefb',
}


def verify_nginx(root):
    require([p.name for p in (root / 'conf.d').glob('*.conf')] == ['default.conf'])
    for name, expected in NGINX.items():
        path = root / name
        info = path.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_size < 1024**2
                and hashlib.sha256(path.read_bytes()).hexdigest() == expected)


def live_ingress(container, image):
    """Pin the serving marker reader before the protected owner closes traffic."""
    require(re.fullmatch('[0-9a-f]{64}', container) and re.fullmatch('sha256:[0-9a-f]{64}', image))
    row, = json.loads(_docker('inspect', '--type=container', container))
    labels, state = row['Config']['Labels'], row['State']
    require(row['Id'] == container and row['Image'] == image
            and labels['com.docker.compose.project'] == 'sabalanerp'
            and labels['com.docker.compose.service'] == 'nginx'
            and state['Running'] and state['Pid'] > 1 and not state['Restarting'] and not state['Paused'])
    mount, = [m for m in row['Mounts'] if m['Destination'] == '/app/recovery-coordination']
    require(mount['Type'] == 'volume' and mount['RW'] is False and mount['Source'] == str(DIRECTORY))
    root = Path('/proc') / str(state['Pid']) / 'root'
    require((root / 'app/recovery-coordination').samefile(DIRECTORY))
    verify_nginx(root / 'etc/nginx')
    return hashlib.sha256(owner.encode([container, image, state['StartedAt'], state['Pid'],
                                        row['RestartCount'], NGINX])).hexdigest()


def receipts(source, control):
    owner.assert_no_online_fleet(DIRECTORY)
    names = set(os.listdir(DIRECTORY))
    marker = 'deployment-maintenance.json'
    require('runtime-recovery-closed.json' not in names)
    recovery.require_normal(names - {marker, 'inquiry-stopped'}, owner.read_state(DIRECTORY / 'state.json')[0])
    value, raw = owner.read_state(DIRECTORY / marker)
    verify_maintenance(value, source._lease._operation, source._lease._release)
    evidence = [hashlib.sha256(raw).hexdigest()]
    claim, raw = owner.assert_closed(DIRECTORY)
    pin = source._pin
    require(claim is not None and owner.encode(claim) == raw
            and claim.get('lock') == dict(device=str(control[0]), inode=str(control[1]))
            and claim['clusterIdentifier'] == pin['systemIdentifier']
            and claim['initialDatabase'] == dict(name=pin['database'], oid=pin['databaseOid']))
    evidence.append(hashlib.sha256(raw).hexdigest())
    for name, fmt in [('deployment-bootstrap-native.json', 'sabalan-bootstrap-native/v1'),
                      ('deployment-file-adoption-native.json', 'sabalan-protected-file-adoption-native/v1')]:
        boundary, raw = owner.read_state(DIRECTORY / name)
        if boundary is not None:
            require(boundary.get('format') == fmt and boundary['phase'] == 'QUIESCENT'
                    and boundary['nativeReaped'] is True and boundary['databaseQuiet'] is True)
            evidence.append(hashlib.sha256(raw).hexdigest())
    return evidence


def stop_exact(cid, timeout):
    """Use the daemon acknowledgement, then require the caller's independent stop proof."""
    require(re.fullmatch('[a-f0-9]{64}', cid) and timeout in (20, 110))
    # Preserve the already inspected image stop signal. Only the client times
    # out. Docker must never escalate the graceful stop to a forced kill.
    status = subprocess.check_output([
        '/usr/bin/curl', '-q', '--noproxy', '*', '--silent', '--show-error',
        '--unix-socket', '/var/run/docker.sock', '--request', 'POST',
        '--output', '/dev/null', '--write-out', '%{http_code}',
        f'http://localhost/v1.44/containers/{cid}/stop?t=-1'],
        env={'PATH': '/usr/bin:/bin'}, stdin=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL, timeout=timeout)
    require(status == b'204')


def manual_stop(row):
    state, sha = legacy.private(Path('/var/lib/docker/containers') / row['Id'] / 'config.v2.json',
                                0o600, 16 * 1024**2)
    require(state['ID'] == row['Id'] and state['Image'] == row['Image'] and state['Created'] == row['Created']
            and state['RestartCount'] == row['RestartCount'] and state['HasBeenManuallyStopped'] is True
            and state['State']['StartedAt'] == row['State']['StartedAt']
            and state['State']['Running'] is False and state['State']['Pid'] == 0)
    return sha


def only_edge_and_database(pins):
    require(sorted(_docker('ps', '--no-trunc', '-q').decode('ascii').split())
            == sorted(pins[name][0] for name in ('nginx', 'postgres')))


def _native_plan(source, backend):
    # Only the native-wrapper branch of --assert-resolved can enter this copy.
    lease = source._lease
    path = source._host.path.parent / ('legacy-backend-drain-' + lease._operation + '.json')
    require(not os.path.lexists(path.with_suffix('.signal-intent.json')))
    result, result_sha = legacy.private(path.with_suffix('.signal-result.json'), 0o400)
    require(result['format'] == legacy.FORMAT and result['deploymentId'] == lease._operation
            and result['releaseId'] == lease._release and result['action'] == 'NOT_REQUIRED'
            and result['passResult'] is True and result['interrupted'] is False
            and result['signalDelivered'] is False and result['dockerContAttempted'] is False)
    plan, sha = legacy.private(path, 0o400)
    require(result.get('planSha256') == sha)
    legacy.require_effect_receipt(plan)
    container = plan['snapshot']['container']
    require(plan['format'] == legacy.FORMAT and plan['deploymentId'] == lease._operation
            and plan['releaseId'] == lease._release and container['kind'] == 'NATIVE_WRAPPER_NOT_REQUIRED'
            and container['image'] == backend['Image'] and container['containerId'] == backend['Id']
            and container['startedAt'] == backend['State']['StartedAt']
            and backend['Config']['Cmd'] == legacy.NATIVE_COMMAND)
    return sha, result_sha


def observe(file, pins, source):
    control = _control(file)
    evidence = receipts(source, control)
    only_edge_and_database(pins)
    rows = json.loads(_docker('inspect', '--type=container', *(cid for cid, image in pins.values())))
    fleet = verify_fleet(pins, rows)
    services = {row['Config']['Labels']['com.docker.compose.service']: row for row in rows}
    backend, nginx = services['backend'], services['nginx']
    for row in (backend, nginx):
        mount, = [m for m in row['Mounts'] if m['Destination'] == '/app/recovery-coordination']
        require(mount['Type'] == 'volume' and mount['RW'] == (row is backend)
                and mount['Source'] == str(DIRECTORY))
    for row, expected in [(backend, dict(source._serving, NODE_ENV='production',
                                        DEPLOYMENT_APPLICATION_TOPOLOGY='erp-only')),
                          (nginx, dict(DOMAIN='sabalanerp.com', INQUIRY_DOMAIN='inquiry.sabalanerp.com'))]:
        for key, value in expected.items():
            require([v for v in row['Config']['Env'] if v.partition('=')[0] == key] == [key + '=' + value])
    stopped = [manual_stop(services[k]) for k in ('backend', 'frontend', 'clamav', 'inquiry')]
    plan = _native_plan(source, backend)
    root = Path('/proc') / str(nginx['State']['Pid']) / 'root'
    require((root / 'app/recovery-coordination').samefile(DIRECTORY))
    verify_nginx(root / 'etc/nginx')
    probe()
    require(evidence == receipts(source, control) and control == _control(file))
    lease = source._lease
    return hashlib.sha256(owner.encode([source._owner, lease._release, lease._commit,
                                       fleet, stopped, plan, control, evidence, NGINX])).hexdigest()


def isolate_database(fence, target, lease, monitor, closure):
    """Retain the original advisory session until the new release passes its gates."""
    from native_lease import NativeLease
    from native_source_close import _condition, _sample
    require(type(fence) is SourceFence and fence.active and type(lease) is NativeLease)
    source = fence.source
    original = fence.supervisor
    operation = source._owner[2]
    require(original.renew is source and original.owner == source._owner
            and lease._operation == operation == closure._journal.operation
            and lease._advisory._host is source._host and target.owner[1] == lease._advisory.check()
            and vars(lease._sql) == vars(source._lease))
    pins = fence.pins
    cid, image = pins['postgres']
    data = Path('/var/lib/docker/volumes/sabalanerp_postgres_data/_data')
    control = data / 'global/pg_control'

    def database():
        row, = json.loads(_docker('inspect', '--type=container', cid))
        mount, = row['Mounts']
        require(row['Id'] == cid and row['Image'] == image and row['Config']['StopSignal'] == 'SIGINT'
                and row['HostConfig']['RestartPolicy'] == dict(Name='unless-stopped', MaximumRetryCount=0)
                and mount['Type'] == 'volume' and mount['Name'] == 'sabalanerp_postgres_data'
                and mount['Source'] == str(data) and mount['Destination'] == '/var/lib/postgresql/data'
                and data.resolve(strict=True) == data and control.resolve(strict=True) == control)
        return row

    row = database()
    birth = row['State']['StartedAt'], row['RestartCount']
    require(row['State']['Running'] and row['State']['Status'] == 'running')
    marker = receipts(source, _control(fence.lock))
    ingress = live_ingress(*pins['nginx'])
    stopped = {k: manual_stop(json.loads(_docker('inspect', '--type=container', pins[k][0]))[0])
               for k in ('backend', 'frontend', 'clamav', 'inquiry')}
    require(source._query('SELECT ' + _condition(source, closure._receipts[1], True) + ';') == b't\n')
    closure._check()
    target.check()

    def writers():
        require(source._host.check() == original.owner[0])
        return verify_writers()

    def verify_writers():
        require(fence.active and receipts(source, _control(fence.lock)) == marker)
        for k, expected in stopped.items():
            current, = json.loads(_docker('inspect', '--type=container', pins[k][0]))
            require(manual_stop(current) == expected)
        return marker

    def protected():
        writers()
        require(live_ingress(*pins['nginx']) == ingress)
        probe()
        return ingress

    def clean_stop():
        current = database()
        state = current['State']
        require((state['StartedAt'], current['RestartCount']) == birth and not state['Running']
                and state['Status'] == 'exited' and state['ExitCode'] == 0 and not state['OOMKilled']
                and not state['Error'] and not os.path.lexists(data / 'postmaster.pid'))
        manual_stop(current)
        info = control.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_size == 8192 and info.st_nlink == 1)
        raw = control.read_bytes()
        require(int.from_bytes(raw[:8], 'little') == int(source._pin['systemIdentifier'])
                and int.from_bytes(raw[8:12], 'little') == 1300
                and int.from_bytes(raw[16:20], 'little') == 1)
        return hashlib.sha256(raw).hexdigest()

    network = 'sabalanerp_app_network'
    aliases = ['sabalanerp-postgres-1', 'postgres']
    network_id = row['NetworkSettings']['Networks'][network]['NetworkID']
    require(re.fullmatch('[a-f0-9]{64}', network_id))

    def attached(item):
        links = item['NetworkSettings']['Networks']
        require(set(links) == {network} and links[network]['NetworkID'] == network_id
                and links[network]['Aliases'] == aliases and not links[network]['IPAMConfig']
                and not links[network]['DriverOpts'] and not item['HostConfig']['PortBindings'])

    attached(row)
    target.renew = lease
    target.fence = protected, ingress
    target.check()
    original.check()
    closure._active = False
    for old in (monitor, original):
        old.transferred = True
        old.stop.set()
    _docker('network', 'disconnect', network_id, cid)
    digest = hashlib.sha256(owner.encode([cid, image, birth, network_id, aliases, source._owner])).hexdigest()
    final = None

    def isolated():
        # Both the supervisor fence and foreground handoff use this probe.
        # Keep renewal and the strict peer snapshot together even after ingress
        # transfer, when application checks also sample the isolated source.
        with target.lock:
            return observe_isolated()

    def observe_isolated():
        if final is not None:
            require(clean_stop() == final)
            return digest
        # The original backend can be gone now. Bind every observation to
        # the same disconnected database, host lock and original holder.
        inspect_source()
        require(source._query(source._renewal) == b'1\n')
        _sample(source, closure._receipts[1], True, inspect=inspect_source)
        return digest

    def inspect_source():
        verify_disconnected()
        require(source._host.check() == original.owner[0])

    def verify_disconnected():
        current = database()
        state = current['State']
        require((state['StartedAt'], current['RestartCount']) == birth and state['Running']
                and state['Pid'] == row['State']['Pid'] and not current['NetworkSettings']['Networks'])

    def maintenance_proof():
        # Read only. No renewal or change of ownership after shell loss.
        require(final is None)
        verify_disconnected()
        verify_writers()
        require(source._query('SELECT ' + _condition(source, closure._receipts[1], True) + ';') == b't\n')
        return digest

    def before_apps():
        require(isolated() == digest)
        writers()
        return digest

    def retire():
        nonlocal final
        with target.lock:
            target.check()
            require(final is None and isolated() == digest)
            closure._journal.record('SOURCE_STOP_INTENT', sha256=digest)
            stop_exact(cid, 20)
            final = clean_stop()
            target.check()
            closure._journal.record('SOURCE_STOP_VERIFIED', sha256=final)

    def restore_source():
        from native_source_close import _change_sql
        require(final is None and isolated() == digest)
        require(not os.path.lexists(Path('/run/sabalan-policy/admitted')))
        _docker('network', 'connect', '--alias', aliases[0], '--alias', aliases[1], network_id, cid)
        attached(database())
        require(source._query(_change_sql(source, closure._receipts[1], True)) == b't\n')
        require(source._query('SELECT ' + _condition(source, closure._receipts[1], False) + ';') == b't\n')
        require(source._query(source._renewal) == b'1\n')

    return before_apps, isolated, retire, restore_source, maintenance_proof
