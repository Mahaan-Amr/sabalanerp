"""Primary SSH peer's second observation of a partial two-reader replacement."""
from contextlib import contextmanager
from copy import deepcopy
import hashlib
import json
import os
import re
import select
import signal
import socket
import stat
import time

from erp_native_release import ROOT, observer
from erp_release_operator import require
from erp_sms_drain import _FORMAT, _nanos, _retired_postgres
from erp_sms_lease import _private, _unique
from erp_sms_admin_channel import _admin_session
from erp_sms_source_peer import _peer, _socket_pin
from native_source import _docker


_PROJECT = 'label=com.docker.compose.project=sabalanerp'
_HEX = '[0-9a-f]{64}'
_FIXED = {'frontend', 'frontend-green', 'nginx', 'erp-release-edge'}
_STATE = _FORMAT.replace('{{json .State.Error}}', '{{json (eq .State.Error "")}}')
_DETAIL = (
    ',{{json .Config.Image}},{{json .HostConfig.RestartPolicy.Name}},'
    '{{json .HostConfig.RestartPolicy.MaximumRetryCount}},{{json .HostConfig.AutoRemove}},'
    '{{json .HostConfig.PublishAllPorts}},{{json .HostConfig.NetworkMode}},'
    '{{if .HostConfig.PortBindings}}true{{else}}false{{end}},'
    '{{if .NetworkSettings.Ports}}true{{else}}false{{end}},'
    '{{json .HostConfig.Privileged}},{{json .HostConfig.PidMode}},{{json .HostConfig.Init}},'
    '{{if .HostConfig.CapAdd}}true{{else}}false{{end}},'
    '{{json (index .Config.Labels "io.sabalan.performance.source-commit")}},'
    '{{json (index .Config.Labels "io.sabalan.browser.build-id")}}'
    '{{range .Mounts}}{{if eq .Destination "/run/sabalan-biometric-registry"}}'
    ',{{if and (eq .Type "bind") (eq .Source "/var/lib/sabalanerp/biometric-registry") '
    '(not .RW) (eq .Propagation "rprivate")}}"bind"{{else}}"invalid"{{end}}{{end}}{{end}}'
)


def _digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()


_RECOVERED_API = ('54af2b78e0ab4edb2b6c35d831ea25127316a88b17818d10bbb383b4f2361f8c',
                  'c9c95abaccb69c72e67a8932f8687083283422f9e00b0d0ec0ac02d713e3bc80')
_RECOVERED_WORKER = '02f6ee323039ae92ba04d24ce4566d616518e524e9471edcc81dc98b8573a707'


# One immutable Docker environment survives each independently signed rebind.
_RETAINED_PAIRS = {
    _RECOVERED_API[1]: _RECOVERED_WORKER,
    'ca4a61d898ccb0d6beb0c25ff47aa70b73b08bcf9d753cfe47559d037b2181b4': '8c2ae1d3e8f7a53eb31844ac4e911b9e42e63837d49c1fb6b46c4d63f2b53171',
    'c46f31403f9f797c143005143faf5b06206260a3dd177d8bf60923fdfeff2983': '25aedd46e6bb51936760664321daeb76b1a3c6fb62208dbd054f89c85e16693e',
    '7ddc214657a87af628d34f5463fe57479ce5bdf88d883eb2158fda0733b50285': '5b32c65b718c162f4e038db64dcb80917aa6642ff6fbfa860c0e5087f1fc25db',
    '1269c6d9f8874926c7d9df0cc5b6c56ecc12aed96cff7b7e708accdb26504f80': 'c080603c891e6ca2b7e139b3e0bc2202722ccb52ccc791cc653d8b05c4cc6a3b',
    '3a007442a427b9d8f3b0301cc08fbe070140138165ab2f6970c7f16a9e75c8eb': '65113a49ab0681d2437ab0b2f7f8dd2978608c3a780f7d585ed39616b93bb042',
    '2cd7e56069b74bd163061454922b87aa036ecbfe7e85f9b23633da5ace6f74fa': 'd9fc2f7cb1ba5adfb0cb63703e6c9bd27725deef7b7807af164fa2d63026db4a',
}


def configured_retained_worker(container, active_claim, worker):
    if container == _RECOVERED_API[0] and active_claim in _RETAINED_PAIRS:
        require(worker == _RETAINED_PAIRS[active_claim])
        return '57b9b17193fc38626e1cb9e892663189b6f11e5f9394ff127b225c438a405e7e'
    return worker


def _projection(build, worker):
    # Only emit fixed comparison tokens. Both interpolated values are checked
    # against restricted alphabets before entering the Docker Go template.
    require(re.fullmatch('[a-z][a-z0-9_-]{7,95}', build) and re.fullmatch(_HEX, worker))
    template = _STATE[:-1] + _DETAIL + '{{range .Config.Env}}'
    for key, value, token in (
            ('ERP_API_BUILD_ID=', build, 'build'),
            ('ERP_API_WORKER_SHA256=', worker, 'worker'),
            ('BIOMETRIC_WORKSTATION_REGISTRY_DIR=', '/run/sabalan-biometric-registry', 'registry')):
        n = str(len(key))
        template += ('{{if ge (len .) ' + n + '}}{{if eq (slice . 0 ' + n + ') "' + key + '"}}'
                     ',{{if eq . "' + key + value + '"}}"' + token + '"{{else}}"invalid"{{end}}{{end}}{{end}}')
    return template + '{{end}}]'


@contextmanager
def _reader_connection():
    """One protected observation in the dedicated primary SSH peer."""
    owner = os.getpid()
    deadline = time.monotonic() + 90

    def remaining():
        left = deadline - time.monotonic()
        require(left > 0)
        return left

    def expired(*_):
        raise TimeoutError('ERP_READER_CENSUS_HOLD')

    # Interrupt blocked Docker reads too. Never replace another owner's timer.
    require(os.getresuid() == os.getresgid() == (0, 0, 0)
            and signal.getitimer(signal.ITIMER_REAL) == (0, 0)
            and signal.SIGALRM not in signal.pthread_sigmask(signal.SIG_BLOCK, set()))
    previous = signal.signal(signal.SIGALRM, expired)
    try:
        signal.setitimer(signal.ITIMER_REAL, remaining())
        endpoint = _socket_pin(reader=True)
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as stream:
            stream.settimeout(remaining())
            stream.connect('/var/lib/sabalan-blue-green/reader-observation.sock')
            peer = _peer(stream, reader=True)
            fd = os.pidfd_open(peer[0])
            try:
                process = select.poll()
                process.register(fd, select.POLLIN)
                pending = select.poll()
                pending.register(stream, select.POLLIN | select.POLLRDHUP)

                def guard():
                    require(os.getpid() == owner and os.getresuid() == os.getresgid() == (0, 0, 0)
                            and not process.poll(0) and _socket_pin(reader=True) == endpoint
                            and _peer(stream, reader=True) == peer and not process.poll(0))
                    stream.settimeout(remaining())

                def quiet():
                    guard()
                    require(not pending.poll(0))

                quiet()
                stream.sendall(b'OBSERVE\n')
                reply = b''
                while len(reply) < 6:
                    guard()
                    chunk = stream.recv(6 - len(reply))
                    require(chunk)
                    reply += chunk
                    require(b'READY\n'.startswith(reply))
                def receive(size):
                    data = bytearray()
                    while len(data) < size:
                        guard()
                        piece = stream.recv(size - len(data))
                        require(piece)
                        data.extend(piece)
                    return bytes(data)

                size = int.from_bytes(receive(2), 'big')
                require(0 < size <= 4096)
                frame = json.loads(receive(size).decode('ascii'), object_pairs_hook=_unique)
                require(set(frame) == {'cut', 'factsSha256', 'activeSha256', 'release', 'fleet'}
                        and re.fullmatch(_HEX, frame['factsSha256']))
                quiet()
                yield quiet, frame
                quiet()
                stream.sendall(b'DONE\n')
                guard()
                require(stream.recv(1) == b'')
                # The server retains its socket and FD9 until our write EOF.
                guard()
                stream.shutdown(socket.SHUT_WR)
                remaining()
            finally:
                os.close(fd)
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous)


def _inventory(cut):
    # Compare against the exact closed prefix retained in memory by the
    # original owner, not a reconstruction from the surviving readers.
    journal = ROOT / 'reports/deploy/active-deployment.jsonl'
    observer().trusted(journal)
    info = journal.lstat()
    size = cut['prefixBytes']
    require(type(size) is int and 0 < size <= info.st_size <= 8 * 1024**2
            and stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == 0
            and stat.S_IMODE(info.st_mode) == 0o600)
    with os.fdopen(os.open(journal, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
        raw = stream.read(size)
        for current in (os.fstat(stream.fileno()), journal.lstat()):
            require(os.path.samestat(info, current) and current.st_size == info.st_size
                    and current.st_ctime_ns == info.st_ctime_ns and current.st_mtime_ns == info.st_mtime_ns)
    require(len(raw) == size and raw.endswith(b'\n') and hashlib.sha256(raw).hexdigest() == cut['prefixSha256'])
    rows = [json.loads(line.decode('utf-8'), object_pairs_hook=_unique) for line in raw[:-1].split(b'\n')]
    entry, = [row for row in rows if row['event'] == 'biometric-reader-inventory']
    last = rows[-1]
    require(last['event'] == 'biometric-readers-drained' and last['hash'] == cut['closure']
            and entry['deploymentId'] == last['deploymentId'] == cut['deploymentId']
            and entry['phase'] == last['phase'] == 'TRAFFIC_BLOCKED'
            and entry['details']['inventorySha256'] == last['details']['inventorySha256'] == cut['inventorySha256']
            and entry['details']['rollbackInventory'] == last['details']['rollbackInventory'])
    return entry['details']['inventory']


def _reader_census(operation, target):
    """Private comparison only. No externally supplied pin or reader IDs."""
    try:
        admin = _admin_session()
        with _reader_connection() as (check_peer, frame):
            admin()
            cut = frame.pop('cut')
            facts = frame.pop('factsSha256')
            inventory = _inventory(cut)
            require(inventory['deploymentId'] == operation and inventory['targetCommit'] == target)
            result = _observe(check_peer, frame, inventory, cut['inventorySha256'])
            measured = [[role, cid, status == 'created', finished]
                        for role, cid, _, status, _, finished, _ in result['readers']]
            require(_digest(measured) == facts and _digest(_inventory(cut)) == cut['inventorySha256'])
            check_peer()
            admin()
        admin()
        return dict(deploymentId=operation, targetCommit=target, inventorySha256=cut['inventorySha256'],
                    factsSha256=facts, missing=list(result['missing']), hold=True)
    except Exception:
        raise RuntimeError('ERP_READER_CENSUS_HOLD') from None


def _observe(check_peer, pin, inventory, inventory_sha256):
    try:
        armed, recorded = deepcopy((pin, inventory))
        host = observer()
        active = ROOT / 'reports/deploy/active-deployment-session.json'
        session, stamp = _private(host, active, 0o600, 1024**2)
        require(session['phase'] == 'MUTATION_STARTED' and session['bootstrap'] is False
                and session['previousApplicationTopology'] == session['targetApplicationTopology'] == 'erp-only'
                and recorded['format'] == 'sabalan-biometric-reader-inventory/v1'
                and _digest(recorded) == inventory_sha256
                and all(session[k] == recorded[k] for k in ('deploymentId', 'releaseId', 'targetCommit'))
                and recorded['maintenanceSha256'] == session['maintenanceImages']['planSha256']
                and recorded['previousBackend'] == session['rollbackReleaseSet']['backend']
                and recorded['candidateBackend'] == session['controlImage'] != recorded['previousBackend']
                and recorded['priorWorker'] == armed['activeSha256'])
        fleet = armed['fleet']
        api, = set(fleet) - _FIXED - {'backend'}
        slot = fleet[api]['slot']
        require(re.fullmatch(_HEX, slot) and api == 'backend-api-' + slot[:48]
                and set(fleet) == _FIXED | {'backend', api})
        previous = {item['container'] for item in fleet.values()}
        require(len(previous) == 6 and all(re.fullmatch(_HEX, cid) for cid in previous)
                and all(re.fullmatch('sha256:' + _HEX, item['image']) for item in fleet.values()))
        worker, reader = recorded['carriers']
        require(worker['service'] == 'backend' and reader['service'] == api
                and worker['activeClaimSha256'] == recorded['priorWorker']
                and worker['image'] == recorded['previousBackend'])
        readers = {'backend': worker, api: reader}
        for role, old in readers.items():
            require(old['id'] == fleet[role]['container'] and old['image'] == fleet[role]['image'])
        entry, = [item for item in recorded['readers'] if item['service'] == api]
        build = entry['buildId']
        require(entry['image'] == reader['image'] and hashlib.sha256(build.encode('ascii')).hexdigest() == slot)
        projection = _projection(build, recorded['priorWorker'])
        original = _projection(build, configured_retained_worker(
            reader['id'], reader['activeClaimSha256'], recorded['priorWorker']))

        def guard():
            check_peer()
            require(pin == armed and _digest(inventory) == inventory_sha256
                    and _private(host, active, 0o600, 1024**2)[1] == stamp)
            check_peer()

        def docker(*args):
            guard()
            raw = _docker(*args)
            guard()
            require(0 < len(raw) <= 1024**2)
            return raw

        def listing():
            # Include stopped, created, unlabelled and one-off containers.
            names = {}
            for line in docker('ps', '--all', '--no-trunc', '--format', '{{.ID}} {{.Names}}').decode('ascii').splitlines():
                cid, name = line.split(' ')
                require(re.fullmatch(_HEX, cid) and cid not in names and name)
                names[cid] = name
            project = sorted(docker('ps', '-aq', '--no-trunc', '--filter', _PROJECT).decode('ascii').splitlines())
            require(len(project) in (6, 7) and len(set(project)) == len(project) and set(project) <= names.keys())
            guard()
            require(_retired_postgres(session['rollbackReleaseSet']['postgres']) == retired
                    and retired[0] in project and names[retired[0]] == 'sabalanerp-postgres-1')
            guard()
            project.remove(retired[0])
            require(all(cid in project for cid, name in names.items()
                        if cid in previous or name.startswith('sabalanerp-backend-')))
            return names, project

        def observe():
            names, project = listing()
            unchanged = {fleet[r]['container']: r for r in _FIXED}
            found = {}
            states = []
            for cid in project:
                fixed = unchanged.pop(cid, None)
                raw = docker('inspect', '--type=container', '--format', _STATE if fixed else (original if cid == reader['id'] else projection), cid)
                require(len(raw) <= 4096)
                (actual, image, name, label, role, oneoff, status, pid, code, oom, running, restarting,
                 paused, dead, clean, birth, finish, restarts, *extra) = json.loads(raw)
                require(actual == cid and label == 'sabalanerp' and oneoff == 'False'
                        and name == '/' + names[cid] == '/sabalanerp-' + role + '-1'
                        and image == fleet[role]['image'] and clean is True
                        and all(flag is False for flag in (oom, restarting, paused, dead))
                        and all(type(n) is int for n in (pid, code, restarts)) and restarts >= 0)
                states.append(raw)
                if fixed in ('nginx', 'erp-release-edge'):
                    require(role == fixed and running is True and status == 'running' and pid > 1)
                    continue
                require(running is False and pid == code == 0)
                if fixed:
                    require(role == fixed and status == 'exited' and _nanos(birth) < _nanos(finish))
                    continue
                require(role in readers and role not in found)
                old = readers[role]
                (configured, policy, retry, auto, publish, network, bindings, ports, privileged,
                 pid_mode, init, caps, commit, build_label, *tokens) = extra
                require(configured == image and auto is publish is privileged is caps is False
                        and not pid_mode and (init is None or init is False) and bindings is False)
                expected = ['build', 'worker'] if role == api else []
                if role == api:
                    require(build_label == build)
                else:
                    require(commit == armed['release']['commit'] and re.fullmatch('[a-f0-9]{40}', commit))
                if cid == old['id']:
                    require(status == 'exited' and _nanos(birth) < _nanos(finish)
                            and _digest([birth, restarts]) == old['lifetimeSha256'])
                else:
                    require(cid not in previous and old['id'] not in names and status == 'created'
                            and birth == finish == '0001-01-01T00:00:00Z' and restarts == 0
                            and policy == 'no' and retry == 0 and ports is False
                            and network in ('none', 'sabalanerp_app_network'))
                    expected.extend(('bind', 'registry'))
                require(sorted(tokens) == sorted(expected))
                found[role] = (role, cid, image, status, birth, finish, restarts)
            require(not unchanged and listing() == (names, project))
            missing = sorted(readers.keys() - found.keys())
            require((len(missing) == 1 and readers[missing[0]]['id'] not in names)
                    or (not missing and sorted(row[3] for row in found.values()) in
                        (['created', 'exited'], ['created', 'created'])))
            return names, project, states, tuple(sorted(found.values())), tuple(missing)

        guard()
        retired = _retired_postgres(session['rollbackReleaseSet']['postgres'])
        guard()
        first = observe()
        require(observe() == first)
        guard()
        return dict(deploymentId=session['deploymentId'], inventorySha256=inventory_sha256,
                    readers=first[3], missing=first[4])
    except Exception:
        raise RuntimeError('ERP_READER_CENSUS_HOLD') from None
