"""Read-only native serving fleet observations under the Engine controller's lease."""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
from urllib.parse import unquote

from docker_engine_controller import Blocked, require
import native_postgres as pg
from native_engine_masks import _units
from native_lease import holder_sql
from native_source_fence import DIRECTORY, legacy, owner, recovery


def verify_fleet(pin, commit, rows):
    """Match the entire daemon inventory to the independently armed recovery pin."""
    try:
        require(recovery.identities(rows, False, native=True) == pin['fleet'])
        services = {row['Config']['Labels']['com.docker.compose.service']: row for row in rows}
        backend = services['backend']
        release = pin['release']
        env = dict(pair.split('=', 1) for pair in backend['Config']['Env'])
        require(re.fullmatch('[a-f0-9]{40}', commit) and commit == release['commit'] == env['APP_COMMIT']
                and release['release'] and release['release'] == env['DEPLOYMENT_RELEASE_ID']
                and env['NODE_ENV'] == 'production' and env['DEPLOYMENT_APPLICATION_TOPOLOGY'] == 'erp-only'
                and not env.get('DEPLOYMENT_LEASE_TOKEN')
                and not any(k.startswith(('LOCAL_NATIVE_', 'BACKEND_ONLINE_')) for k in env))
        for name in ('backend', 'frontend'):
            require(services[name]['Config']['Labels']['io.sabalan.performance.source-commit'] == commit)
        kind = legacy.classify_container(backend, pin['fleet']['backend']['image'])['kind']
        require(kind == 'NATIVE_WRAPPER_NOT_REQUIRED')
        require(len({row['Id'] for row in rows}) == 3)
        networks = set()
        for row in rows:
            config, state = row['HostConfig'], row['State']
            require(not config['PidMode'] and not config.get('Devices') and not config.get('CapAdd')
                    and config['RestartPolicy'] == dict(Name='unless-stopped', MaximumRetryCount=0)
                    and state['Running'] is True and state['Pid'] > 1
                    and state['Paused'] is state['Restarting'] is state['OOMKilled'] is False)
            networks.add(row['NetworkSettings']['Networks']['sabalanerp_app_network']['NetworkID'])
        require(len(networks) == 1 and re.fullmatch('[a-f0-9]{64}', networks.pop()))
        return services
    except Exception:
        raise Blocked('Native serving identity unproven') from None


GATES = ('29.2.1-runtime-and-immutable-release', 'no-foreign-workloads',
         'native-serving-and-recovery', 'pg-and-control-plane-independent')
STATE = Path('/opt/sabalanerp/.deploy-state')
RETAINED = {'postgres', 'clamav', 'inquiry'}


def verify_engine(info, versions, ids, tasks):
    require(info['ServerVersion'] == versions['Client']['Version'] == versions['Server']['Version'] == '29.2.1'
            and re.fullmatch('[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', info.get('ID', ''))
            and info['Driver'] == 'overlayfs' and info['DockerRootDir'] == '/var/lib/docker'
            and info['Swarm']['LocalNodeState'] == 'inactive'
            and info['Containers'] == len(ids) == len(set(ids)) == 6
            and info['ContainersRunning'] == len(tasks) == len(set(tasks)) == 3
            and set(tasks) < set(ids))
    return info['ID']


def verify_retained(rows):
    services = {}
    for row in rows:
        labels, state = row['Config']['Labels'], row['State']
        role = labels['com.docker.compose.service']
        require(labels['com.docker.compose.project'] == 'sabalanerp' and role not in services
                and re.fullmatch('[a-f0-9]{64}', row['Id'])
                and re.fullmatch('sha256:[a-f0-9]{64}', row['Image'])
                and row['HostConfig']['Privileged'] is False and not row['HostConfig']['PidMode']
                and state['Status'] == 'exited' and state['Pid'] == 0
                and state['Running'] is state['Paused'] is state['Restarting'] is False
                and row['HostConfig']['RestartPolicy'] == dict(Name='unless-stopped', MaximumRetryCount=0))
        services[role] = row
    require(services.keys() == RETAINED)
    return services


def _read(*args):
    return subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True, check=True,
                          env=pg.ENV, timeout=12).stdout.decode().split()


def _host():
    # The controller must survive stopping both Engine units. Refuse a
    # containerized observer, a different mount namespace or a shared cgroup.
    require(all(Path('/proc/self/ns', ns).samefile(Path('/proc/1/ns', ns))
                for ns in ('pid', 'mnt', 'net')))
    require(not re.search(r'docker|containerd|kubepods', Path('/proc/self/cgroup').read_text()))
    _units(False)
    snapshot = {}
    for unit, binary in [('docker', 'dockerd'), ('containerd', 'containerd')]:
        pid, = _read('/usr/bin/systemctl', 'show', '-p', 'MainPID', '--value', unit + '.service')
        process = legacy.proc_identity(int(pid))
        require(process['exe'] == '/usr/bin/' + binary)
        snapshot[unit] = process
    for name in ('/etc/docker/daemon.json', '/etc/containerd/config.toml',
                 '/etc/default/docker', '/etc/default/containerd'):
        path = Path(name)
        if os.path.lexists(path):
            recovery.trusted(path)
            snapshot[name] = hashlib.sha256(path.read_bytes()).hexdigest()
    return snapshot


def _inventory(pin, commit):
    ids = recovery.docker('ps', '-aq', '--no-trunc').decode().split()
    require(len(ids) == 6 and all(re.fullmatch('[a-f0-9]{64}', cid) for cid in ids))
    rows = json.loads(recovery.docker('inspect', '--type=container', *ids))
    require(sorted(ids) == sorted(row['Id'] for row in rows))
    live = verify_fleet(pin, commit, [row for row in rows if row['State']['Running']])
    retained = verify_retained([row for row in rows if not row['State']['Running']])
    namespaces = set(_read('/usr/bin/ctr', 'namespaces', 'list', '-q'))
    require('moby' in namespaces and namespaces <= {'moby', 'plugins.moby'})
    tasks = []
    for namespace in namespaces:
        prefix = ('/usr/bin/ctr', '-n', namespace)
        expected = sorted(row['Id'] for row in live.values()) if namespace == 'moby' else []
        current = _read(*prefix, 'tasks', 'list', '-q')
        tasks.extend(current)
        require(sorted(current) == expected
                and sorted(_read(*prefix, 'containers', 'list', '-q')) == expected)
    require(not recovery.docker('plugin', 'ls', '-q').strip())
    info = json.loads(recovery.docker('info', '--format', '{{json .}}'))
    versions = json.loads(recovery.docker('version', '--format', '{{json .}}'))
    engine = verify_engine(info, versions, ids, tasks)
    all_rows = live | retained
    containers = {role: (row['Id'], row['Image']) for role, row in all_rows.items()}
    snapshot = {role: [row['RestartCount'], row['State']['StartedAt'], row['State']['FinishedAt'],
                       row['State']['Pid'], row['Mounts'], row['HostConfig']['RestartPolicy'],
                       row['NetworkSettings']['Networks']] for role, row in all_rows.items()}
    return engine, containers, (snapshot, _host()), live


def _armed(fleet):
    from native_engine_session import owned_reports
    operation = fleet.operation
    recovery.trusted(STATE, True)
    recovery.trusted(DIRECTORY, True)
    names = set(os.listdir(STATE))
    journal = STATE / 'engine.active'
    recovery.trusted(journal)
    with journal.open('rb') as stream:
        first = json.loads(stream.readline(2048))
        require(first['operation'] == operation and first['phase'] == 'BEGIN')
    recovery.require_host_idle(names - {'engine.active'}, owned_reports(fleet))
    for intent in STATE.glob('legacy-backend-drain-*.signal-intent.json'):
        result, _ = legacy.private(intent.with_name(intent.name.replace('.signal-intent.', '.signal-result.')), 0o400)
        request, _ = legacy.private(intent, 0o400)
        require(result['passResult'] is True and result['interrupted'] is False
                and request['planSha256'] == result['planSha256']
                and request['deploymentId'] == result['deploymentId'])
    owner.assert_no_online_fleet(DIRECTORY)
    names = set(os.listdir(DIRECTORY))
    recovery.require_normal(names - {'inquiry-stopped'}, owner.read_state(DIRECTORY / 'state.json')[0])
    claim, raw = owner.read_state(DIRECTORY / 'deployment-runtime-native.json')
    owner.verify_standalone(claim, host=pg.SOCKET)
    require(owner.encode(claim) == raw)
    active = hashlib.sha256(raw).hexdigest()
    pin, data = owner.read_state(STATE / f'runtime-{active}.json')
    require(pin and owner.encode(pin) == data and pin['activeSha256'] == active
            and recovery.readiness(pin, pin, names) == 'ARMED'
            and pin['release']['system'] == claim['clusterIdentifier']
            and pin['release']['oid'] == claim['initialDatabase']['oid'])
    return pin, claim


def _serving(pin, claim, services, enrollment, postgres):
    release = pin['release']
    recovery.verify_native_mounts(services)
    recovery.units(True)
    require(recovery.installed() == release['host'])
    _, raw = owner.read_state(recovery.SCRIPTS / 'native-recovery.json')
    require(raw == owner.encode(enrollment))
    live = recovery.ingress_evidence(raw)
    require(recovery.native_pin(release, raw, live, postgres) == release['native'])
    backend = services['backend']
    pid = backend['State']['Pid']
    env = dict(pair.split('=', 1) for pair in backend['Config']['Env'])
    source, _, host = owner.database_transport(env['DATABASE_URL'], env['SABALAN_DATABASE_TRANSPORT'])
    require(host == pg.SOCKET and unquote(source.username) == claim['connection']['user']
            and backend['HostConfig']['GroupAdd'] == [str(postgres['socketGid'])])
    root = Path(f'/proc/{pid}/root')
    peer = STATE.parent / 'deploy/runtime-peer'
    recovery.trusted(peer, True)
    recovery.verify_peer_names(set(os.listdir(peer)), True)
    endpoint = peer / 'owner.sock'
    info = endpoint.lstat()
    mount, = [m for m in backend['Mounts'] if m['Destination'] == '/run/sabalan-runtime']
    require(mount['Type'] == 'bind' and mount['RW'] is False and mount['Source'] == str(peer)
            and stat.S_ISSOCK(info.st_mode) and info.st_uid == 0 and stat.S_IMODE(info.st_mode) == 0o600
            and (root / 'run/sabalan-runtime/owner.sock').samefile(endpoint)
            and hashlib.sha256((root / 'app/scripts/backend-runtime-owner.py').read_bytes()).hexdigest()
            == release['host']['backend-runtime-owner.py'])
    recovery.verify_fd9(DIRECTORY, pid, claim)
    recovery.verify_guardian(pid, claim)
    recovery.probe_ingress(False)


def _database(binding, operation, release, commit, serving, *, checkpoint_sha256=None):
    # Recovery's idle observer intentionally excludes any active lease. Here an
    # already supervised owner may follow verified same-build backup aborts.
    # Keep the serving report bound to the completed release, as in same-release-host.
    _, session, pin = binding
    holder = holder_sql(operation, pin, session)
    require(re.fullmatch('[a-zA-Z0-9_-]{1,160}', release) and re.fullmatch('[a-f0-9]{40}', commit)
            and pin['auth'] == 'scram' and pin['database'] == 'sabalanerp')
    phase = """l.phase = 'MAINTENANCE_REQUESTED' AND l."checkpointJson" IS NULL"""
    if checkpoint_sha256 is not None:
        require(re.fullmatch('[a-f0-9]{64}', checkpoint_sha256))
        phase = f"""l.phase = 'REMOTE_CHECKPOINT_VERIFIED'
          AND sha256(convert_to(l."checkpointJson"::text, 'UTF8')) = decode('{checkpoint_sha256}', 'hex')"""
    statement = f"""
        SELECT json_build_object('operation', s.id, 'release', s."releaseId", 'commit', s."targetCommit",
                                 'report', s."reportJson",
                                 'migrationLedger', (
                                    SELECT encode(sha256(convert_to(
                                        jsonb_agg(to_jsonb(m) ORDER BY m.id)::text, 'UTF8')), 'hex')
                                    FROM public._prisma_migrations m HAVING count(*) > 0))
        FROM public.deployment_operations s, public.deployment_operations l
        WHERE {holder}
          AND l.id = '{operation}' AND l."activeKey" = 'production' AND l."completedAt" IS NULL
          AND {phase} AND l."leaseExpiresAt" > clock_timestamp() + interval '20 seconds'
          AND l."releaseId" = '{release}' AND l."targetCommit" = '{commit}'
          AND s.phase = 'COMPLETED' AND s."completedAt" < l."startedAt"
          AND s."targetCommit" = l."targetCommit" AND s."reportJson"->>'deploymentId' = s.id
          AND s."reportJson"->>'targetCommit' = s."targetCommit"
          AND s."reportJson"->>'releaseId' = s."releaseId"
          AND NOT EXISTS (SELECT FROM public.deployment_operations other
                          WHERE other.id NOT IN (s.id,l.id) AND other."startedAt" >= s."startedAt"
                            AND (other.phase = 'ABORTED' AND other."activeKey" IS NULL
                                 AND other."startedAt" > s."completedAt"
                                 AND other."completedAt" >= other."startedAt"
                                 AND other."completedAt" < l."startedAt"
                                 AND other."targetCommit" = s."targetCommit"
                                 AND other."reportJson" IS NULL
                                 AND other."checkpointJson"->>'deploymentId' = other.id
                                 AND other."checkpointJson"->>'releaseId' = other."releaseId"
                                 AND other."checkpointJson"->>'targetCommit' = other."targetCommit"
                                 AND other."checkpointJson" @> '{{"localVerified":true,"remoteVerified":true,"restoreVerified":true,"manifestReadable":true}}'::jsonb
                                ) IS NOT TRUE)
          AND NOT EXISTS (SELECT FROM public._prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL)
          AND NOT EXISTS (SELECT FROM public.recovery_operations WHERE status IN ('CREATING','VALIDATING','RESTORING'))
          AND NOT EXISTS (SELECT FROM pg_prepared_xacts)
    """
    observed = pg.bounded_query([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET, '-p', '5432',
                                 '-U', pin['operator'], '-d',
                                 f"dbname=sabalanerp require_auth=scram-sha-256 passfile={pg.BASE.as_posix()}/pgpass",
                                 '-c', statement])
    report = observed['report']
    require(re.fullmatch('[a-f0-9]{64}', observed['migrationLedger'])
            and all(observed[k] == serving[k] for k in ('operation', 'release', 'commit'))
            and report['format'] == 'sabalan-deployment-report' and report['version'] == 2
            and report['mode'] == 'RELEASE' and report['applicationTopology'] == 'erp-only'
            and len(report['gates']) == len(recovery.REQUIRED_GATES)
            and {gate['name'] for gate in report['gates'] if gate['passed'] is True} == recovery.REQUIRED_GATES)
    return hashlib.sha256(owner.encode(observed)).hexdigest()


class NativeEngineFleet:
    """Capture the original binding before the supervisor takes over the advisory socket."""
    def __init__(self, advisory, operation, release, commit, enrollment):
        from native_advisory import NativeAdvisory
        require(type(advisory) is NativeAdvisory and advisory._host.path == STATE / 'deployment.lock')
        self.binding = advisory.binding(operation)
        self.operation, self.release, self.commit = operation, release, commit
        self.enrollment = enrollment.copy()
        self.index = 0

    def evidence(self, operation, gate):
        try:
            index = self.index
            observing = object()
            self.index = observing
            require(type(index) is int and 0 <= index < len(GATES)
                    and operation == self.operation and gate == GATES[index])
            pin, claim = _armed(self)
            engine, containers, snapshot, services = _inventory(pin, self.commit)
            if gate == GATES[0]:
                self.pin, self.engine_id, self.containers, self.snapshot = pin, engine, containers, snapshot
            require((pin, engine, containers, snapshot) ==
                    (self.pin, self.engine_id, self.containers, self.snapshot))
            report = None
            if gate in GATES[2:]:
                postgres = pg.verify()
                pg.check_identity(self.binding[2], postgres)
                if gate == GATES[2]:
                    _serving(pin, claim, services, self.enrollment, postgres)
                    self.postgres = postgres
                require(postgres == self.postgres)
                report = _database(self.binding, operation, self.release, self.commit, pin['release'])
                if gate == GATES[2]:
                    self.report = report
                require(report == self.report and _armed(self) == (pin, claim))
            result = hashlib.sha256(owner.encode([operation, gate, self.binding, self.release, engine,
                                                  containers, snapshot, pin, report])).hexdigest()
            require(self.index is observing)
            self.index = index + 1
            return result
        except Exception:
            self.index = None
            raise Blocked('Native Engine fleet evidence unproven') from None
