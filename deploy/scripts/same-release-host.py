#!/usr/bin/env python3
"""Root-only, socket-activated recovery of an explicitly armed ERP release."""
from datetime import datetime
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import secrets
import socket
import stat
import struct
import subprocess
import sys
import time

spec = importlib.util.spec_from_file_location('owner', Path(__file__).with_name('backend-runtime-owner.py'))
owner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(owner)
require = owner.require


REQUIRED_GATES = {
    'postgres-query-and-isolated-write','migration-history','shipment-statement-runtime-state',
    'contract-financial-evidence','retired-inquiry-archive','backend-readiness','frontend-health',
    'retired-inquiry-ingress','nginx-health','contracts-storage','hr-storage','accounting-storage',
    'dispatch-storage','support-storage','performance-export-storage','uploads-storage',
    'database-file-references','checkpoint-manifest','database-connection-capacity'
}


def verify_database(release, observed, interrupted):
    report = observed.get('report')
    require(isinstance(report, dict) and report.get('format') == 'sabalan-deployment-report'
            and report.get('version') == 2 and report.get('mode') == 'RELEASE'
            and report.get('applicationTopology') == 'erp-only')
    gates = report.get('gates')
    require(isinstance(gates, list) and len(gates) == len(REQUIRED_GATES)
            and all(isinstance(g, dict) and g.get('passed') is True and isinstance(g.get('name'), str)
                    for g in gates) and {g['name'] for g in gates} == REQUIRED_GATES)
    require(all(observed[k] == release[k] for k in ('commit', 'release', 'system', 'oid', 'operation'))
            and observed['idle'] is True and observed['deliveriesClear'] is True
            and (not interrupted or observed['quiet'] is True))


def identities(fleet, interrupted):
    result = {}
    for item in fleet:
        labels = item['Config']['Labels']
        name = labels['com.docker.compose.service']
        require(labels['com.docker.compose.project'] == 'sabalanerp' and name not in result
                and re.fullmatch('[a-f0-9]{64}', item['Id'])
                and re.fullmatch('sha256:[a-f0-9]{64}', item['Image'])
                and item['State']['Status'] == 'running')
        if not (interrupted and name == 'backend'):
            require(item['State']['Health']['Status'] == 'healthy')
        result[name] = dict(container=item['Id'], image=item['Image'])
    require(set(result) == {'backend', 'frontend', 'nginx', 'postgres'})
    return result


def require_normal(names, state):
    require(state['mode'] == 'NORMAL' and 'operationId' not in state and not any(
        name.startswith(('deployment-maintenance', '.state-', 'pending-restore', 'restart-inquiry',
                         'inquiry-stopped', 'online', 'deployment-online', 'continuous-wal'))
        for name in names))
    require(datetime.fromisoformat(state['updatedAt'].replace('Z', '+00:00')).tzinfo is not None)


SQL = """SELECT json_build_object(
 'system', (SELECT system_identifier::text FROM pg_control_system()),
 'oid', (SELECT oid::text FROM pg_database WHERE datname=current_database()),
 'operation', id, 'commit', "targetCommit", 'release', "releaseId",
 'idle', phase='COMPLETED' AND "completedAt" IS NOT NULL AND NOT pg_is_in_recovery()
   AND current_setting('track_activities')='on'
   AND NOT EXISTS (SELECT FROM public.deployment_operations WHERE "activeKey" IS NOT NULL)
   AND NOT EXISTS (SELECT FROM public._prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL)
   AND NOT EXISTS (SELECT FROM public.recovery_operations WHERE status IN ('CREATING','VALIDATING','RESTORING'))
   AND NOT EXISTS (SELECT FROM pg_prepared_xacts)
   AND NOT EXISTS (SELECT FROM pg_locks WHERE locktype='advisory' AND classid=0 AND objid=741936425)
   AND "reportJson"->>'mode'='RELEASE' AND "reportJson"->>'applicationTopology'='erp-only'
   AND "reportJson"->>'deploymentId'=id AND "reportJson"->>'releaseId'="releaseId"
   AND "reportJson"->>'targetCommit'="targetCommit",
 'report', json_build_object('format',"reportJson"->'format','version',"reportJson"->'version',
   'mode',"reportJson"->'mode','applicationTopology',"reportJson"->'applicationTopology',
   'gates',"reportJson"->'gates'),
 'quiet', NOT EXISTS (SELECT FROM pg_stat_activity WHERE pid<>pg_backend_pid()
   AND (backend_type='client backend' OR application_name LIKE 'sabalan-rt-%')),
 'deliveriesClear',
   NOT EXISTS (SELECT FROM public.notification_outbox WHERE status IN ('PROCESSING','UNKNOWN'))
   AND NOT EXISTS (SELECT FROM public.dispatch_delivery_code_deliveries WHERE status IN ('SENDING','UNKNOWN'))
   AND NOT EXISTS (SELECT FROM public.dispatch_buyer_sms_intents WHERE status IN ('SENDING','UNKNOWN'))
   AND NOT EXISTS (SELECT FROM public.contract_cancellation_notices WHERE status IN ('SENDING','UNKNOWN'))
   AND NOT EXISTS (SELECT FROM public.accounting_tax_outbox_messages WHERE status IN ('PROCESSING','UNKNOWN'))
   AND NOT EXISTS (SELECT FROM public.hr_candidate_sms_attempts
       WHERE "providerDeliveryState"='UNKNOWN' OR ("providerDeliveryState"='PENDING' AND "dispatchStartedAt" IS NOT NULL))
) FROM public.deployment_operations ORDER BY "startedAt" DESC LIMIT 1"""


def docker(*args):
    return subprocess.run(['docker', '--host=unix:///var/run/docker.sock', *args], check=True,
                          capture_output=True, timeout=12).stdout


def verify_guardian(pid, claim):
    birth = claim['guardian']
    require(birth['bootId'] == Path('/proc/sys/kernel/random/boot_id').read_text().strip()
            and birth['pidNamespace'] == os.readlink(f'/proc/{pid}/ns/pid')
            and birth['startTicks'] == Path(f'/proc/{pid}/stat').read_text().rsplit(') ', 1)[1].split()[19])


def observe(interrupted):
    root = Path('/opt/sabalanerp')
    state = root / '.deploy-state'
    require(not {'system-recovery-backup-active.json', 'erp-blue-green'}.intersection(os.listdir(state))
            and not {'active-deployment-session.json', 'active-deployment.jsonl'}.intersection(
                os.listdir(root / 'reports/deploy')))
    ids = docker('ps', '--no-trunc', '-q', '--filter', 'label=com.docker.compose.project=sabalanerp').decode().split()
    require(len(ids) == 4)
    fleet = json.loads(docker('inspect', '--type=container', *ids))
    identity = identities(fleet, interrupted)
    services = {item['Config']['Labels']['com.docker.compose.service']: item for item in fleet}
    backend = services['backend']
    mount, = [m for m in backend['Mounts'] if m['Destination'] == '/run/sabalan-runtime']
    require(mount['Type'] == 'bind' and mount['RW'] is False
            and mount['Source'] == str(root / 'deploy/runtime-peer'))
    env = dict(pair.split('=', 1) for pair in backend['Config']['Env'])
    require(env['NODE_ENV'] == 'production' and env['DEPLOYMENT_APPLICATION_TOPOLOGY'] == 'erp-only'
            and re.fullmatch('[0-9a-f]{40}', env['APP_COMMIT']) and env['DEPLOYMENT_RELEASE_ID']
            and not backend['HostConfig']['PidMode'] and not backend['HostConfig']['Privileged'])
    for name in ('backend', 'frontend'):
        require(services[name]['Config']['Labels']['io.sabalan.performance.source-commit'] == env['APP_COMMIT'])
    def coordination(name):
        mount, = [m for m in services[name]['Mounts'] if m['Destination'] == '/app/recovery-coordination']
        require(mount['Type'] == 'volume' and mount['RW'] == (name == 'backend'))
        return Path(mount['Source'])
    directory = coordination('backend')
    require(directory == coordination('nginx') and directory.resolve(strict=True) == directory)
    require_normal(os.listdir(directory), owner.read_state(directory / 'state.json')[0])
    for file, fmt in [('deployment-bootstrap-native.json', 'sabalan-bootstrap-native/v1'),
                      ('deployment-file-adoption-native.json', 'sabalan-protected-file-adoption-native/v1')]:
        boundary, _ = owner.read_state(directory / file)
        if boundary is not None:
            require(boundary['format'] == fmt and boundary['phase'] == 'QUIESCENT'
                    and boundary['nativeReaped'] is True and boundary['databaseQuiet'] is True)
    claim, raw = owner.read_state(directory / 'deployment-runtime-native.json')
    owner.verify_standalone(claim)
    require(owner.encode(claim) == raw)
    release = dict(commit=env['APP_COMMIT'], release=env['DEPLOYMENT_RELEASE_ID'],
                   system=claim['clusterIdentifier'], oid=claim['initialDatabase']['oid'])
    database = json.loads(docker('exec', services['postgres']['Id'], 'sh', '-ec',
        'exec psql -XqtA -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d sabalanerp -c "$1"', 'observer', SQL))
    release['operation'] = database['operation']
    verify_database(release, database, interrupted)
    pid = backend['State']['Pid']
    require(pid > 1)
    verify_fd9(directory, pid, claim)
    if not interrupted:
        verify_guardian(pid, claim)
    return dict(release=release, fleet=identity, activeSha256=hashlib.sha256(raw).hexdigest()), directory, pid


def sync(directory):
    fd = os.open(directory, os.O_DIRECTORY | os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def verify_authority(pin, armed, hold, pending):
    require(armed is None or armed == pin)
    if hold is None or hold == dict(activeSha256=pin['activeSha256']):
        require(armed == pin)
        return pin
    require(pending is not None and pending['successor'] == pin)
    anchor = pending['predecessor']
    require(hold == dict(activeSha256=anchor['activeSha256'])
            and anchor['fleet'] == pin['fleet'] and anchor['release'] == pin['release'])
    return anchor


def propose(pin, hold, request, record):
    require(request['activeSha256'] == pin['activeSha256'] == record['previousSha256']
            and record['instanceId'] == request['successorInstanceId'])
    reply = dict(request=request, hold=hold, pinSha256=hashlib.sha256(owner.encode(pin)).hexdigest())
    active = dict(record, productionInterruptionSha256=hashlib.sha256(owner.encode(reply)).hexdigest())
    return reply, dict(pin, activeSha256=hashlib.sha256(owner.encode(active)).hexdigest())


def publish(file, value):
    # Serialized by deployment.lock. Never replace an existing, divergent proof.
    raw = owner.encode(value)
    if owner.read_state(file)[1] is None:
        temporary = file.with_name('.runtime-' + secrets.token_hex(24))
        owner.write_exclusive(temporary, raw)
        os.rename(temporary, file)
    require(owner.read_state(file)[1] == raw)
    sync(file.parent)


def verify_fd9(directory, pid, claim):
    named = (directory / 'deployment-runtime-control.lock').lstat()
    inherited = Path(f'/proc/{pid}/fd/9').stat()
    require(stat.S_ISREG(named.st_mode) and named.st_uid == 0 and named.st_nlink == 1
            and not named.st_mode & 0o022 and (named.st_dev, named.st_ino) == (inherited.st_dev, inherited.st_ino)
            and claim['lock'] == dict(device=str(named.st_dev), inode=str(named.st_ino)))
    require(any(re.fullmatch(r'lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+[0-9a-f]+:[0-9a-f]+:'
                             + str(named.st_ino) + r'\s+0\s+EOF\s*', line)
                for line in Path(f'/proc/{pid}/fdinfo/9').read_text().splitlines()))


def verify_old_namespace(directory):
    # Same Docker container with a new PID 1 and private PID namespace.
    # Require the old namespace gone even for processes that closed FD9.
    old = owner.read_state(directory / 'deployment-runtime-native.json')[0]['guardian']
    if old['bootId'] == Path('/proc/sys/kernel/random/boot_id').read_text().strip():
        for entry in Path('/proc').iterdir():
            if entry.name.isdigit():
                try:
                    require(os.readlink(entry / 'ns/pid') != old['pidNamespace'])
                except FileNotFoundError:
                    require(not entry.exists())


def main():
    import fcntl
    require(os.getuid() == 0 and sys.argv[1:] in (['arm'], ['recover'], ['resume']))
    state = Path('/opt/sabalanerp/.deploy-state')
    require(state.resolve(strict=True) == state and state.stat().st_uid == 0 and not state.stat().st_mode & 0o022)
    endpoint = state.parent / 'deploy/runtime-peer/owner.sock'
    require(endpoint.resolve(strict=True) == endpoint and stat.S_ISSOCK(endpoint.lstat().st_mode)
            and endpoint.stat().st_uid == 0 and endpoint.stat().st_nlink == 1
            and stat.S_IMODE(endpoint.stat().st_mode) == 0o600
            and endpoint.parent.stat().st_uid == 0 and not endpoint.parent.stat().st_mode & 0o022)
    lock = os.open(state / 'deployment.lock', os.O_RDWR | os.O_NOFOLLOW)
    info = os.fstat(lock)
    require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
            and not info.st_mode & 0o022)
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    recovering = sys.argv[1] == 'recover'
    pin, directory, pid = observe(recovering)
    armed = state / ('runtime-' + pin['activeSha256'] + '.json')
    marker = directory / 'runtime-recovery-closed.json'
    if sys.argv[1] == 'arm':
        require(marker.name not in os.listdir(directory) and observe(False) == (pin, directory, pid))
        publish(armed, pin)
        return
    if recovering:
        peer = socket.socket(fileno=0)
        peer.settimeout(15)
        require(struct.unpack('3i', peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[:2] == (pid, 0))
        proposal = json.loads(peer.makefile('rb').readline(4096))
        request = proposal['request']
        require(request['activeSha256'] == pin['activeSha256'])
    hold, _ = owner.read_state(marker)
    pending = owner.read_state(state / ('runtime-pending-' + pin['activeSha256'] + '.json'))[0]
    anchor = verify_authority(pin, owner.read_state(armed)[0], hold, pending)
    require(re.fullmatch('[a-f0-9]{64}', anchor['activeSha256'])
            and owner.read_state(state / ('runtime-' + anchor['activeSha256'] + '.json'))[0] == anchor)
    if not recovering:
        require(hold is not None and pending == dict(predecessor=anchor, successor=pin))
        successor = pin
    else:
        record = proposal['record']
        owner.verify_standalone(record)
        verify_guardian(pid, record)
        verify_fd9(directory, pid, record)
        verify_old_namespace(directory)
        hold = dict(activeSha256=anchor['activeSha256'])
        reply, successor = propose(pin, hold, request, record)
        publish(marker, hold)
    raw = owner.encode(hold)
    require(owner.read_state(marker)[1] == raw)
    domain = dict(pair.split('=', 1) for pair in json.loads(docker(
        'inspect', pin['fleet']['nginx']['container']))[0]['Config']['Env'])['DOMAIN']
    require(re.fullmatch('[a-z0-9.-]+', domain))
    for path in ('/', '/api/ready'):
        require(subprocess.check_output(['curl', '-q', '--noproxy', '*', '-sS', '--max-time', '5',
            '--resolve', domain + ':443:127.0.0.1', '-o', '/dev/null', '-w', '%{http_code}',
            'https://' + domain + path]) == b'503')
    require(observe(recovering) == (pin, directory, pid))
    if recovering:
        print('RUNTIME_INTERRUPTED_VERIFY_EXTERNAL_DELIVERIES', pin['activeSha256'], file=sys.stderr, flush=True)
        # Keep the original hold across repeated interruptions. Only the exact
        # successor bytes can continue this chain, even if the host dies here.
        publish(state / ('runtime-pending-' + successor['activeSha256'] + '.json'),
                dict(predecessor=anchor, successor=successor))
        peer.sendall(owner.encode(reply))
        require(peer.recv(1) == b'1')
        require(observe(True) == (successor, directory, pid) and owner.read_state(marker)[1] == raw)
        peer.sendall(b'1')
        for _ in range(60):
            health = docker('inspect', '--format={{.State.Health.Status}}', pin['fleet']['backend']['container'])
            if health.strip() == b'healthy':
                break
            time.sleep(2)
    require(observe(False) == (successor, directory, pid))
    publish(state / ('runtime-' + successor['activeSha256'] + '.json'), successor)
    require(owner.read_state(marker)[1] == raw and observe(False) == (successor, directory, pid))
    marker.unlink()
    sync(directory)


if __name__ == '__main__':
    try:
        main()
    except Exception:
        sys.exit('CRITICAL RUNTIME_RECOVERY_BLOCKED')
