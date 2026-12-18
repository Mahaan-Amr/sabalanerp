"""Borrow the drained Engine owner for one coordinated checkpoint. No CLI."""
import hashlib
import subprocess

from docker_engine_controller import require
import native_checkpoint as archive
from native_engine_checkpoint import NativeEngineCheckpoint
from native_engine_drain import NativeEngineDrain
import native_postgres_transport as transport
from native_engine_session import ROOT, ENV, REPORTS, _read, _session

PATH = '/usr/bin:/bin'


def _receipt(path):
    return hashlib.sha256(_read(path, 0o400, 8388608)).hexdigest()


def _compose(f):
    graph = transport.render_graph(ENV, f.postgres, ROOT)
    transport.verify_control_graph(f.pin['release']['operation'], graph)
    deployment = graph['services']['deployment']
    for target, source in [('/app/deployment-reports', REPORTS), ('/app/deployment-remote', archive._REMOTE)]:
        volume, = [v for v in deployment['volumes'] if v['target'] == target]
        require(volume['type'] == 'bind' and volume['source'] == str(source) and not volume.get('read_only'))
    database, ingress = transport.pinned_overlays()
    return ['/usr/bin/docker', 'compose', '-p', 'sabalanerp', '--env-file', str(ENV),
            '-f', 'docker-compose.prod.yml', '-f', str(database), '-f', str(ingress),
            '--profile', 'deployment']


class NativeEngineProducer:
    def __init__(self, drain):
        require(type(drain) is NativeEngineDrain)
        self.drain = drain
        self.used = False

    def __call__(self, *, operation, guard):
        gate = guard.__self__
        require(not self.used and type(gate) is NativeEngineCheckpoint and guard == gate._watch
                and gate.capture is self and gate.drain is self.drain and self.drain.step == 3
                and type(gate.step) is object and not gate.reverse and not gate.prefix)
        self.used = True
        f = self.drain.original
        require(operation == f.operation and gate.lease._advisory._host.fd == 9)
        guard(full=True)
        session = _session()
        images = {role: image for role, (_, image) in f.containers.items() if role != 'inquiry'}
        token = session['leaseToken']
        require(session['deploymentId'] == operation and session['releaseId'] == f.release
                and session['targetCommit'] == f.commit and session['bootstrap'] is False
                and 'purpose' not in session and session['phase'] == 'MAINTENANCE_REQUESTED'
                and session['controlImage'] == images['backend'] and session['rollbackReleaseSet'] == images
                and session['previousApplicationTopology'] == session['targetApplicationTopology'] == 'erp-only'
                and hashlib.sha256(token.encode('ascii')).hexdigest() == gate.lease._sql._digest)
        env = dict(PATH=PATH, DEPLOYMENT_BACKEND_IMAGE=images['backend'],
                   SABALAN_POSTGRES_SOCKET_GID=str(f.postgres['socketGid']),
                   DATABASE_APPLICATION_NAME='sabalanerp-deployment', BACKEND_DB_CONNECTION_LIMIT='2',
                   DEPLOYMENT_ID=operation, DEPLOYMENT_LEASE_TOKEN=token,
                   DEPLOYMENT_RELEASE_ID=f.release, DEPLOYMENT_TARGET_COMMIT=f.commit,
                   DEPLOYMENT_CONTROL_IMAGE=images['backend'], INQUIRY_ALREADY_DRAINED='true',
                   DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY='erp-only',
                   DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY='erp-only')
        env.update({f'DEPLOYMENT_PREVIOUS_{key.upper()}_IMAGE': value for key, value in images.items()})

        def run(argv, host=False):
            guard(full=True)
            require(_session() == session and archive._mount(gate.backup, archive._REMOTE) == gate.mount)
            child = subprocess.Popen(argv, cwd=ROOT, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                     stderr=subprocess.DEVNULL, close_fds=True, pass_fds=(9,) if host else (),
                                     env={'PATH': PATH} if host else env.copy())
            # Compose may still be attached to a live writer after loss. Never
            # signal or abandon it. The supervisor latches loss independently.
            try:
                while True:
                    try:
                        status = child.wait(timeout=3)
                        break
                    except subprocess.TimeoutExpired:
                        guard()
            except BaseException:
                child.wait()
                raise
            require(status == 0)
            guard(full=True)

        def backend(script, *args):
            cmd = _compose(f) + ['run', '-T', '--rm', '--no-deps', '--pull=never',
                                 '--label', 'io.sabalan.deployment.id=' + operation]
            for key in env:
                if key.startswith(('DEPLOYMENT_', 'INQUIRY_')):
                    cmd.extend(['-e', key])
            run(cmd + ['deployment', 'node', 'dist/scripts/' + script + '.js', *args])

        def phase(name):
            env['DEPLOYMENT_PHASE'] = name
            backend('deployment-control', 'transition')
            session['phase'] = name
            require(_session() == session)

        def retention(stage):
            backend('deployment-retention-local', 'export-holds', stage)
            receipt = REPORTS / f'remote-retention-{operation}-{stage}.json'
            holds = REPORTS / f'retention-holds-{operation}-{stage}.json'
            run(['/usr/bin/node', str(ROOT / 'deploy/scripts/backup-retention-host.mjs'), str(ENV),
                 operation, stage, str(receipt), str(holds)], host=True)
            env['DEPLOYMENT_REMOTE_RETENTION_RECEIPT'] = '/app/deployment-reports/' + receipt.name
            env['DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256'] = _receipt(receipt)

        phase('TRAFFIC_BLOCKED')
        phase('SERVICES_DRAINED')
        retention('BEFORE_CHECKPOINT')
        backend('deployment-checkpoint')
        phase('LOCAL_CHECKPOINT_VERIFIED')
        phase('REMOTE_CHECKPOINT_VERIFIED')
        retention('AFTER_CHECKPOINT')
        self.retention = env['DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256']
        backend('deployment-retention-local', 'apply', 'AFTER_CHECKPOINT')
        require(_session() == session)
        return True
