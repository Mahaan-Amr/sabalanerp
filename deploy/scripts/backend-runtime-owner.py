#!/usr/bin/env python3
"""Retain native control ownership through descendant AND PostgreSQL completion.

No expiry, process-name lookup, SQL cancellation, forced termination or reset.
An interrupted production owner needs independent host admission before
application construction. A normal code rollback never restores an earlier database here.
"""
import base64
import ctypes
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import secrets
import select
import signal
import stat
import subprocess
import sys
import time
from urllib.parse import parse_qsl, unquote, urlencode, urlsplit, urlunsplit

sys.dont_write_bytecode = True


def require(value):
    if not value:
        raise RuntimeError('RUNTIME_NATIVE_AUTHORITY_UNPROVEN')


def encode(value):
    return (json.dumps(value, sort_keys=True, separators=(',', ':')) + '\n').encode()


def read_state(file):
    try:
        fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return None, None
    try:
        before = os.fstat(fd)
        require(stat.S_ISREG(before.st_mode) and before.st_uid == os.getuid() and before.st_nlink == 1
                and not before.st_mode & 0o077 and 0 < before.st_size <= 16384)
        raw = os.read(fd, 16385)
        after, named = os.fstat(fd), os.lstat(file)
        require(len(raw) <= 16384 and
                (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns) ==
                (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns)
                and (before.st_dev, before.st_ino) == (named.st_dev, named.st_ino))
        value = json.loads(raw)
        require(isinstance(value, dict))
        return value, raw
    finally:
        os.close(fd)


def write_exclusive(file, raw):
    fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        written = 0
        while written < len(raw):
            count = os.write(fd, raw[written:])
            require(count > 0)
            written += count
        os.fsync(fd)
    finally:
        os.close(fd)


def assert_private_handoff(command, scope, previous, raw, database_oid):
    """FD12 is already exclusive. Compare the original owner's terminal bytes
    before replacing the global fence. QUIESCENT alone includes abnormal exits."""
    if command[:2] != ['/usr/local/bin/node', '/app/dist/privateRuntimeEntry.js']:
        return
    require(len(command) == 5 and command[2] == scope['purpose'] == 'jobs')
    if raw is None:
        require(previous is None and command[4] == 'first')
        return
    require(hashlib.sha256(raw).hexdigest() == command[4]
            and previous['initialDatabase']['oid'] == database_oid
            and previous['phase'] == 'QUIESCENT' and previous['nativeReaped'] is True
            and previous['databaseQuiet'] is True and previous['stoppedBySignal'] is False
            and type(previous['nativeStatus']) is int and previous['nativeStatus'] == 0)
    old = previous['onlineScope']['scope']
    require(old['runtimeId'] != scope['runtimeId'] and old['purpose'] == 'jobs'
            and all(old[key] == scope[key] for key in ['database', 'worker', 'admission']))


def assert_closed(directory, filename='deployment-runtime-native.json'):
    previous, raw = read_state(directory / filename)
    if raw is None:
        return None, None
    require(isinstance(previous, dict))
    require(previous.get('format') == 'sabalan-runtime-native/v1' and previous.get('phase') == 'QUIESCENT'
            and previous.get('nativeReaped') is True and previous.get('databaseQuiet') is True
            and re.fullmatch(r'[a-f0-9]{48}', previous.get('instanceId', ''))
            and previous.get('namespace') == 'sabalan-rt-' + previous['instanceId']
            and re.fullmatch(r'[1-9][0-9]*', previous.get('clusterIdentifier', '')))
    birth = previous['guardian']
    require(isinstance(birth['pid'], int) and birth['pid'] > 0
            and re.fullmatch(r'[1-9][0-9]*', birth['startTicks']))
    if (birth['bootId'] == Path('/proc/sys/kernel/random/boot_id').read_text().strip()
            and birth['pidNamespace'] == os.readlink('/proc/self/ns/pid')):
        try:
            fields = Path('/proc/' + str(birth['pid']) + '/stat').read_text().rsplit(') ', 1)[1].split()
        except FileNotFoundError:
            fields = None
        require(fields is None or fields[19] != birth['startTicks'] or fields[0] == 'Z')
    return previous, raw


SECOND_REBOOT_ACTIVE_SHA = 'b820bfa60ec642b87c17a34fcbc527021164708a33df1227d7e19c39c4f8be8a'
LOCAL_20261116_ACTIVE_SHA = '2cfea161077b52a2313177be2e2ce0ee9cb15682b7dd2d83c0df6539e30898a9'
LOCAL_20261117_ACTIVE_SHA = '334255f21ce1dc1eed916c26e47cc70c535cb81654552b760743e0e1cec997fd'
MACOS_20261118_ACTIVE_SHA = 'bf714032489da8a47d2a0b741ed4236bcdd09d2aedbac193c836b4d5ae7dcd0a'


def local_reboot_policy(active_sha):
    # Each incident has its own reviewed policy and append-only proof/receipt.
    if active_sha == MACOS_20261118_ACTIVE_SHA:
        helper_name = 'local-native-reboot-macos-20261118.py'
        proof_name = 'deployment-runtime-recovery-host-proof-macos-20261118.json'
        receipt_name = 'deployment-runtime-abandonment-macos-20261118.json'
    elif active_sha == LOCAL_20261117_ACTIVE_SHA:
        helper_name = 'local-native-reboot-20261117.py'
        proof_name = 'deployment-runtime-recovery-host-proof-20261117.json'
        receipt_name = 'deployment-runtime-abandonment-20261117.json'
    elif active_sha == SECOND_REBOOT_ACTIVE_SHA:
        helper_name = 'local-native-reboot-440.py'
        proof_name = 'deployment-runtime-recovery-host-proof-440-retry.json'
        receipt_name = 'deployment-runtime-abandonment-440.json'
    else:
        helper_name = 'local-native-reboot.py'
        proof_name = 'deployment-runtime-recovery-host-proof.json'
        receipt_name = 'deployment-runtime-abandonment.json'
    helper = Path(__file__).resolve(strict=True).parent / helper_name
    spec = importlib.util.spec_from_file_location('sabalan_local_reboot', helper)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    require(active_sha == module.INCIDENT['activeSha256'])
    return module, proof_name, receipt_name


def assert_local_reboot_environment():
    require(os.environ.get('NODE_ENV') == 'development'
            and os.environ.get('COMPOSE_PROJECT_NAME') == 'sabalanerp-local'
            and os.environ.get('BACKEND_RUNTIME_ROLE', 'standalone') == 'standalone'
            and not any(key.startswith('BACKEND_ONLINE_') for key in os.environ))
    require(os.environ.get('SMS_IR_ENVIRONMENT') == 'sandbox'
            and not any(os.environ.get(key) for key in [
                'SMS_IR_API_KEY', 'WEB_PUSH_VAPID_PRIVATE_KEY', 'TAXPAYER_DELIVERY_BROKER_ENDPOINT', 'TAXPAYER_BROKER_URL',
                'TAXPAYER_BROKER_TOKEN', 'TAXPAYER_API_KEY', 'ACCOUNTING_RECONCILIATION_URL']))
    require(os.environ.get('PUBLIC_APP_URL', '').startswith('http://localhost:')
            and os.environ.get('FRONTEND_URL', '').startswith('http://localhost:'))
    source = urlsplit(os.environ.get('DATABASE_URL', ''))
    require(source.hostname == 'postgres' and unquote(source.path[1:]) == 'sabalanerp')
    return source


def local_compose_reboot_policy(directory, role, loaded):
    if (loaded is not None or role != 'standalone' or os.getpid() != 1
            or directory != Path('/app/recovery-coordination')
            or os.environ.get('LOCAL_NATIVE_BOOT_RECOVERY') != '1'):
        return None
    try:
        source = assert_local_reboot_environment()
    except RuntimeError:
        return None
    if (source.port not in (None, 5432) or source.username != 'postgres'
            or os.environ.get('DEPLOYMENT_LEASE_TOKEN')
            or os.environ.get('INQUIRY_LOCAL_RESTORED') == '1'):
        return None
    # This file is mounted by the standard development Compose service.
    helper = Path('/app/local-docker/reboot.py')
    spec = importlib.util.spec_from_file_location('sabalan_local_compose_reboot', helper)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module if sys.argv[1:] == module.START_COMMAND else None


def observe_previous_local_reboot(directory, active):
    previous = active.get('previousSha256', '')
    require(re.fullmatch(r'[a-f0-9]{64}', previous)
            and previous == LOCAL_20261116_ACTIVE_SHA)
    archived = directory / 'deployment-runtime-history' / (previous + '.json')
    archived_raw = read_state(archived)[1]
    receipt, receipt_raw = read_state(directory / 'deployment-runtime-abandonment-20261116.json')
    proof_raw = read_state(directory / 'deployment-runtime-recovery-host-proof-20261116-retry.json')[1]
    require(archived_raw is not None and receipt_raw is not None and proof_raw is not None)
    require(hashlib.sha256(archived_raw).hexdigest() == previous
            and hashlib.sha256(receipt_raw).hexdigest() == active.get('localAbandonmentSha256')
            and receipt.get('activeSha256') == previous
            and receipt.get('phase') == 'ABANDONED_ON_VM_REBOOT'
            and receipt.get('hostProofSha256') == hashlib.sha256(proof_raw).hexdigest())
    return dict(previousActiveSha256=previous, previousReceiptSha256=hashlib.sha256(receipt_raw).hexdigest())


def assert_local_reboot_abandonment(directory, previous, previous_raw):
    """Permit only a host-attested local reboot incident before a new owner.

    The original ACTIVE bytes stay in history. This is not used by --assert-closed
    or online admission and does not claim the old workers completed.
    """
    assert_local_reboot_environment()
    active_sha = hashlib.sha256(previous_raw).hexdigest()
    module, proof_name, receipt_name = local_reboot_policy(active_sha)
    proof, proof_raw = read_state(directory / proof_name)
    require(proof_raw is not None and hashlib.sha256(proof_raw).hexdigest() ==
            os.environ.get('LOCAL_NATIVE_REBOOT_HOST_PROOF_SHA256'))
    image_id = proof.get('candidateImageId')
    require(re.fullmatch(r'sha256:[a-f0-9]{64}', image_id)
            and image_id == os.environ.get('LOCAL_NATIVE_REBOOT_IMAGE_ID'))
    archived = directory / 'deployment-runtime-history' / (hashlib.sha256(previous_raw).hexdigest() + '.json')
    require(read_state(archived)[1] == previous_raw)
    receipt, receipt_raw = read_state(directory / receipt_name)
    require(receipt_raw is not None)
    boot = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
    history = []
    for path in sorted(directory.glob('deployment-runtime-native.preserved-*.json')):
        raw = read_state(path)[1]
        require(raw is not None)
        history.append(dict(name=path.name, sha256=hashlib.sha256(raw).hexdigest()))
    incidents = []
    for pattern in ['local-forced-recovery-incident-*.json', 'local-reboot-incident-*.json']:
        for path in sorted(directory.glob(pattern)):
            raw = read_state(path)[1]
            require(raw is not None)
            incidents.append(dict(name=path.name, sha256=hashlib.sha256(raw).hexdigest()))
    incidents.sort(key=lambda item: item['name'])
    prior_receipt = read_state(directory / 'deployment-runtime-abandonment.json')[1]
    prior_proof = read_state(directory / 'deployment-runtime-recovery-host-proof.json')[1]
    failed_proof = read_state(directory / 'deployment-runtime-recovery-host-proof-440.json')[1]
    observed = dict(project='sabalanerp-local', nodeEnv='development', role='standalone',
                    imageId=image_id, bootId=boot, systemIdentifier=receipt.get('clusterIdentifier'),
                    databaseOid=receipt.get('databaseOid'), oldSessions=0, allTaggedSessions=0,
                    prepared=0, publicIngress=False, externalCredentials=False,
                    historicalActive=history, historicalIncidentEvidence=incidents,
                    hostProof=proof, hostProofSha256=hashlib.sha256(proof_raw).hexdigest(),
                    priorReceiptSha256=hashlib.sha256(prior_receipt).hexdigest() if prior_receipt else None,
                    priorHostProofSha256=hashlib.sha256(prior_proof).hexdigest() if prior_proof else None,
                    failedHostProofSha256=hashlib.sha256(failed_proof).hexdigest() if failed_proof else None)
    if active_sha == LOCAL_20261117_ACTIVE_SHA:
        observed.update(observe_previous_local_reboot(directory, previous))
    require(module.valid_receipt(previous, active_sha, receipt, observed))
    return receipt


def acquire_local_reboot_advisory(pg_env):
    advisory_env = dict(pg_env)
    advisory_env['PGOPTIONS'] = '-c statement_timeout=5000 -c lock_timeout=250'
    advisory = subprocess.Popen(['psql', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1'],
                                env=advisory_env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, text=True)
    advisory.stdin.write("SELECT 'SABALAN_LOCAL_REBOOT_LOCKED' FROM pg_advisory_lock(436, 20261112);\n")
    advisory.stdin.flush()
    ready = False
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline and advisory.poll() is None:
        readable, _, _ = select.select([advisory.stdout], [], [], max(0, deadline - time.monotonic()))
        if readable and advisory.stdout.readline().strip() == 'SABALAN_LOCAL_REBOOT_LOCKED':
            ready = True
            break
    if not ready or advisory.poll() is not None:
        advisory.kill()
        advisory.wait(timeout=5)
        require(False)
    return advisory


def reconcile_local_reboot(directory, incoming_proof=None):
    """One-shot opt-in incident command under the existing FD9 control lock.

    The operator first checkpoints local data and verifies the existing Compose
    service's image and loopback ingress on the host. This command never starts
    application code and refuses an already published incident receipt.
    """
    active, raw = read_state(directory / 'deployment-runtime-native.json')
    require(raw is not None and isinstance(active, dict) and active.get('phase') == 'ACTIVE')
    active_sha = hashlib.sha256(raw).hexdigest()
    module, proof_name, receipt_name = local_reboot_policy(active_sha)
    require(os.environ.get('LOCAL_NATIVE_REBOOT_EXPECTED_ACTIVE_SHA256') == active_sha
            and os.environ.get('LOCAL_NATIVE_REBOOT_EXPECTED_OLD_BOOT_ID') == active['guardian']['bootId']
            and read_state(directory / receipt_name)[1] is None)
    proof, proof_raw = read_state(directory / proof_name)
    if active_sha in (LOCAL_20261117_ACTIVE_SHA, MACOS_20261118_ACTIVE_SHA):
        require(incoming_proof is not None and 0 < len(incoming_proof) <= 16384
                and proof_raw in (None, incoming_proof))
        source = assert_local_reboot_environment()
        proof_raw = incoming_proof
        proof = json.loads(proof_raw)
        require(isinstance(proof, dict))
    else:
        require(incoming_proof is None)
        source = urlsplit(os.environ.get('DATABASE_URL', ''))
        require(source.hostname == 'postgres' and unquote(source.path[1:]) == 'sabalanerp')
    require(proof_raw is not None and hashlib.sha256(proof_raw).hexdigest() ==
            os.environ.get('LOCAL_NATIVE_REBOOT_HOST_PROOF_SHA256'))
    require(proof.get('candidateImageId') == os.environ.get('LOCAL_NATIVE_REBOOT_IMAGE_ID'))
    pg_env = {key: value for key, value in os.environ.items() if not key.startswith('PG')}
    pg_env.update(PGHOST='postgres', PGPORT=str(source.port or 5432), PGDATABASE='postgres',
                  PGUSER=unquote(source.username or ''), PGPASSWORD=unquote(source.password or ''),
                  PGAPPNAME='sabalan-local-reboot-observer', PGCONNECT_TIMEOUT='5',
                  PGOPTIONS='-c statement_timeout=5000 -c lock_timeout=250 -c default_transaction_read_only=on')
    advisory = acquire_local_reboot_advisory(pg_env)
    namespace = active['namespace'].replace("'", "''")
    sql = """SELECT json_build_object('system',c.system_identifier::text,
      'visible',r.rolsuper OR pg_has_role(current_user,'pg_read_all_stats','USAGE'),
      'sourceOid',(SELECT oid::text FROM pg_database WHERE datname='sabalanerp'),
      'oldSessions',(SELECT count(*) FROM pg_stat_activity WHERE application_name='""" + namespace + """'),
      'allTaggedSessions',(SELECT count(*) FROM pg_stat_activity WHERE application_name LIKE 'sabalan-rt-%'),
      'advisoryHeld',(SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND classid=436
                         AND objid=20261112 AND objsubid=2 AND granted),
      'prepared',(SELECT count(*) FROM pg_prepared_xacts))
      FROM pg_control_system() c CROSS JOIN pg_roles r WHERE r.rolname=current_user"""
    observed_sql = subprocess.run(['psql', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-c', sql],
                                  env=pg_env, stdin=subprocess.DEVNULL, capture_output=True, timeout=10)
    require(observed_sql.returncode == 0 and len(observed_sql.stdout) < 16384)
    sql_state = json.loads(observed_sql.stdout)
    require(sql_state['visible'] is True and sql_state['advisoryHeld'] == 1 and advisory.poll() is None)
    history = []
    for path in sorted(directory.glob('deployment-runtime-native.preserved-*.json')):
        old_raw = read_state(path)[1]
        require(old_raw is not None)
        history.append(dict(name=path.name, sha256=hashlib.sha256(old_raw).hexdigest()))
    incidents = []
    for pattern in ['local-forced-recovery-incident-*.json', 'local-reboot-incident-*.json']:
        for path in sorted(directory.glob(pattern)):
            old_raw = read_state(path)[1]
            require(old_raw is not None)
            incidents.append(dict(name=path.name, sha256=hashlib.sha256(old_raw).hexdigest()))
    incidents.sort(key=lambda item: item['name'])
    prior_receipt = read_state(directory / 'deployment-runtime-abandonment.json')[1]
    prior_proof = read_state(directory / 'deployment-runtime-recovery-host-proof.json')[1]
    failed_proof = read_state(directory / 'deployment-runtime-recovery-host-proof-440.json')[1]
    observed = dict(project=os.environ.get('COMPOSE_PROJECT_NAME'), nodeEnv=os.environ.get('NODE_ENV'),
                    role=os.environ.get('BACKEND_RUNTIME_ROLE', 'standalone'),
                    imageId=proof.get('candidateImageId'),
                    bootId=Path('/proc/sys/kernel/random/boot_id').read_text().strip(),
                    systemIdentifier=sql_state['system'], databaseOid=sql_state['sourceOid'],
                    oldSessions=sql_state['oldSessions'], allTaggedSessions=sql_state['allTaggedSessions'],
                    prepared=sql_state['prepared'], publicIngress=False,
                    externalCredentials=not (os.environ.get('SMS_IR_ENVIRONMENT') == 'sandbox'
                      and not any(os.environ.get(key) for key in [
                        'SMS_IR_API_KEY', 'WEB_PUSH_VAPID_PRIVATE_KEY', 'TAXPAYER_DELIVERY_BROKER_ENDPOINT', 'TAXPAYER_BROKER_URL',
                        'TAXPAYER_BROKER_TOKEN', 'TAXPAYER_API_KEY', 'ACCOUNTING_RECONCILIATION_URL'])),
                    historicalActive=history,
                    historicalIncidentEvidence=incidents, hostProof=proof,
                    hostProofSha256=hashlib.sha256(proof_raw).hexdigest(),
                    priorReceiptSha256=hashlib.sha256(prior_receipt).hexdigest() if prior_receipt else None,
                    priorHostProofSha256=hashlib.sha256(prior_proof).hexdigest() if prior_proof else None,
                    failedHostProofSha256=hashlib.sha256(failed_proof).hexdigest() if failed_proof else None)
    if active_sha == LOCAL_20261117_ACTIVE_SHA:
        observed.update(observe_previous_local_reboot(directory, active))
    receipt = module.reconcile(active, active_sha, observed)
    # These checks tie the local-only scope to the actual runtime environment.
    require(os.environ.get('PUBLIC_APP_URL', '').startswith('http://localhost:')
            and os.environ.get('FRONTEND_URL', '').startswith('http://localhost:'))
    require(advisory.poll() is None)
    archived_directory = directory / 'deployment-runtime-history'
    archived_directory.mkdir(mode=0o700, exist_ok=True)
    history_stat = archived_directory.lstat()
    require(archived_directory.resolve(strict=True) == archived_directory and stat.S_ISDIR(history_stat.st_mode)
            and history_stat.st_uid == os.getuid() and not history_stat.st_mode & 0o077)
    archived = archived_directory / (active_sha + '.json')
    try:
        write_exclusive(archived, raw)
    except FileExistsError:
        require(read_state(archived)[1] == raw)
    archive_fd = os.open(archived_directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(archive_fd)
    finally:
        os.close(archive_fd)
    require(read_state(directory / 'deployment-runtime-native.json')[1] == raw)
    if active_sha in (LOCAL_20261117_ACTIVE_SHA, MACOS_20261118_ACTIVE_SHA):
        if active_sha == LOCAL_20261117_ACTIVE_SHA:
            require(observe_previous_local_reboot(directory, active) == {
                'previousActiveSha256': observed['previousActiveSha256'],
                'previousReceiptSha256': observed['previousReceiptSha256']})
        require(advisory.poll() is None)
        if read_state(directory / proof_name)[1] is None:
            write_exclusive(directory / proof_name, proof_raw)
        proof_directory_fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fsync(proof_directory_fd)
        finally:
            os.close(proof_directory_fd)
    require(read_state(directory / proof_name)[1] == proof_raw)
    if active_sha == SECOND_REBOOT_ACTIVE_SHA:
        require(hashlib.sha256(read_state(directory / 'deployment-runtime-abandonment.json')[1]).hexdigest()
                == module.PRIOR_RECEIPT_SHA)
        require(hashlib.sha256(read_state(directory / 'deployment-runtime-recovery-host-proof.json')[1]).hexdigest()
                == module.PRIOR_PROOF_SHA)
        require(hashlib.sha256(read_state(directory / 'deployment-runtime-recovery-host-proof-440.json')[1]).hexdigest()
                == module.FAILED_PROOF_SHA)
    require(advisory.poll() is None)
    write_exclusive(directory / receipt_name, encode(receipt))
    directory_fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(directory_fd)
    finally:
        os.close(directory_fd)
    require(advisory.poll() is None)
    advisory.stdin.close()
    require(advisory.wait(timeout=5) == 0)


def assert_no_online_fleet(directory):
    # Legacy/protected commands require complete host-controller retirement.
    # Even QUIESCENT metadata is not fresh SQL/image/grant-revocation proof.
    require(read_state(directory / 'deployment-online-worker-native.json')[1] is None)
    online = directory / 'online'
    try:
        value = online.lstat()
    except FileNotFoundError:
        return
    require(online.resolve(strict=True) == online and stat.S_ISDIR(value.st_mode)
            and value.st_uid == os.getuid() and not value.st_mode & 0o022)
    require(set(os.listdir(online)) <= {'native', 'work'})
    for name in ['native', 'work']:
        child = online / name
        try:
            value = child.lstat()
        except FileNotFoundError:
            continue
        require(child.resolve(strict=True) == child and stat.S_ISDIR(value.st_mode)
                and value.st_uid == os.getuid() and not value.st_mode & 0o022)
        with os.scandir(child) as entries:
            require(next(entries, None) is None)


def online_scope():
    if not any(key in os.environ for key in ['BACKEND_ONLINE_SCOPE_FILE', 'BACKEND_ONLINE_SCOPE_SHA256']):
        return None
    helper = Path(__file__).resolve(strict=True).parent / 'online-runtime-scope.py'
    spec = importlib.util.spec_from_file_location('sabalan_online_scope', helper)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.load_scope(os.environ)


def assert_online_locks(loaded):
    scope = loaded['scope']
    require(os.environ.get('BACKEND_ONLINE_INTERLOCK_FD') == '11')
    facts = {}
    for name, descriptor, access in [('interlock', 11, 'READ'), ('worker', 12, 'WRITE')]:
        expected = scope[name]
        if expected is None:
            require(name == 'worker' and 'BACKEND_ONLINE_WORKER_FD' not in os.environ)
            continue
        if name == 'worker':
            require(os.environ.get('BACKEND_ONLINE_WORKER_FD') == '12')
        inherited, named = os.fstat(descriptor), os.lstat(expected['file'])
        require((inherited.st_dev, inherited.st_ino) == (named.st_dev, named.st_ino)
                and str(named.st_dev) == expected['device'] and str(named.st_ino) == expected['inode']
                and named.st_uid == expected['ownerUid'] and stat.S_ISREG(named.st_mode)
                and named.st_nlink == 1 and named.st_size == 0 and not named.st_mode & 0o022)
        require(any(re.fullmatch(r'lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+' + access + r'\s+\S+\s+[0-9a-f]+:[0-9a-f]+:'
                                + str(named.st_ino) + r'\s+0\s+EOF\s*', line)
                    for line in Path('/proc/self/fdinfo/' + str(descriptor)).read_text().splitlines()))
        facts[name] = dict(**expected, descriptor=descriptor)
    return facts


def assert_control_lock(directory):
    require(os.environ.get('BACKEND_CONTROL_LOCK_FD') == '9')
    require(directory.is_absolute() and directory.resolve(strict=True) == directory)
    parent = directory.lstat()
    require(stat.S_ISDIR(parent.st_mode) and parent.st_uid == os.getuid() and not parent.st_mode & 0o022)
    lock = directory / 'deployment-runtime-control.lock'
    inherited, named = os.fstat(9), lock.lstat()
    require(os.environ.get('BACKEND_CONTROL_LOCK_FILE') == str(lock) and lock.resolve(strict=True) == lock
            and stat.S_ISREG(named.st_mode) and named.st_nlink == 1 and named.st_uid == os.getuid()
            and not named.st_mode & 0o022 and (inherited.st_dev, inherited.st_ino) == (named.st_dev, named.st_ino))
    require(any(re.fullmatch(r'lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+[0-9a-f]+:[0-9a-f]+:'
                            + str(named.st_ino) + r'\s+0\s+EOF\s*', line)
                for line in Path('/proc/self/fdinfo/9').read_text().splitlines()))
    return named


def assert_capture_gate():
    keys = ['BACKEND_CAPTURE_GATE_FD', 'BACKEND_CAPTURE_GATE_FILE',
            'BACKEND_CAPTURE_GATE_DEVICE', 'BACKEND_CAPTURE_GATE_INODE']
    if not any(key in os.environ for key in keys):
        return None
    require(all(os.environ.get(key) for key in keys)
            and os.environ.get('BACKEND_RUNTIME_ROLE') == 'control'
            and os.environ['BACKEND_CAPTURE_GATE_FD'] == '10')
    file = Path(os.environ['BACKEND_CAPTURE_GATE_FILE'])
    require(file.is_absolute() and file.name == 'deployment-write-admission.lock'
            and file.resolve(strict=True) == file)
    parent, named, inherited = file.parent.lstat(), file.lstat(), os.fstat(10)
    require(stat.S_ISDIR(parent.st_mode) and parent.st_uid == os.getuid() and not parent.st_mode & 0o022
            and stat.S_ISREG(named.st_mode) and named.st_uid == os.getuid() and not named.st_mode & 0o022
            and named.st_nlink == 1 and named.st_size == 0
            and (named.st_dev, named.st_ino) == (inherited.st_dev, inherited.st_ino)
            and str(named.st_dev) == os.environ['BACKEND_CAPTURE_GATE_DEVICE']
            and str(named.st_ino) == os.environ['BACKEND_CAPTURE_GATE_INODE'])
    require(any(re.fullmatch(r'lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+[0-9a-f]+:[0-9a-f]+:'
                            + str(named.st_ino) + r'\s+0\s+EOF\s*', line)
                for line in Path('/proc/self/fdinfo/10').read_text().splitlines()))
    return dict(file=str(file), device=str(named.st_dev), inode=str(named.st_ino), descriptor=10)


def runtime_observation_sql(database, namespace, restricted_serving):
    # PostgreSQL 15 exposes application names across roles. Query details and
    # transaction timestamps remain private. Verify the named observer row
    # before using the view to count tagged connections.
    visibility = """(
          current_user = 'sabalan_application_runtime' AND session_user = current_user
          AND current_setting('server_version_num')::integer BETWEEN 150000 AND 159999
          AND current_setting('track_activities') = 'on'
          AND EXISTS (
            SELECT 1 FROM pg_catalog.pg_stat_activity
            WHERE pid = pg_backend_pid()
              AND usename = current_user
              AND application_name = 'sabalan-native-runtime-observer'
          )
        )""" if restricted_serving else (
        "r.rolsuper OR pg_has_role(current_user,'pg_read_all_stats','USAGE')"
    )
    require(re.fullmatch(r'sabalan-rt-[0-9a-f]{48}', namespace))
    database_literal = database.replace("'", "''")
    return f"""SELECT json_build_object('system',c.system_identifier::text,
      'visible', {visibility},
      'sourceOid',(SELECT oid::text FROM pg_catalog.pg_database WHERE datname='{database_literal}'),
      'sessions',(SELECT count(*) FROM pg_catalog.pg_stat_activity WHERE application_name='{namespace}'),
      'allTagged',(SELECT count(*) FROM pg_catalog.pg_stat_activity WHERE application_name LIKE 'sabalan-rt-%'),
      'prepared',(SELECT count(*) FROM pg_catalog.pg_prepared_xacts))
      FROM pg_catalog.pg_control_system() c CROSS JOIN pg_catalog.pg_roles r WHERE r.rolname=current_user"""


NATIVE_SOCKET = '/run/sabalan-postgres'


def database_transport(uri, transport):
    source = urlsplit(uri)
    query = parse_qsl(source.query, keep_blank_values=True)
    require(source.scheme in ['postgres', 'postgresql'] and source.hostname and len(source.path) > 1
            and source.username and not source.fragment
            and all(key in ['host', 'schema', 'connection_limit', 'pool_timeout', 'application_name'] for key, _ in query))
    for key, maximum in [('connection_limit', 128), ('pool_timeout', 120)]:
        values = [value for name, value in query if name == key]
        require(len(values) == 1 and re.fullmatch(r'[1-9][0-9]*', values[0]) and int(values[0]) <= maximum)
    require(len([value for name, value in query if name == 'application_name']) <= 1)

    hosts = [value for key, value in query if key == 'host']
    if transport is None:
        require(not hosts)
        return source, query, source.hostname
    require(transport == 'native-postgres-v1' and hosts == [NATIVE_SOCKET]
            and source.hostname == 'localhost' and source.port == 5432
            and source.path == '/sabalanerp' and source.password
            and [value for key, value in query if key == 'schema'] == ['public'])
    return source, query, NATIVE_SOCKET


def verify_standalone(claim, host='postgres'):
    require(host in ('postgres', NATIVE_SOCKET))
    birth = claim['guardian']
    require(claim['format'] == 'sabalan-runtime-native/v1' and claim['role'] == 'standalone'
            and claim['phase'] == 'ACTIVE' and not {'onlineScope', 'onlineLocks', 'captureGate'}.intersection(claim)
            and claim['commandSha256'] == hashlib.sha256(encode(['sh', 'scripts/start-backend.sh'])).hexdigest()
            and claim['connection'] == dict(host=host, port=5432, user='sabalan_application_runtime')
            and claim['initialDatabase']['name'] == 'sabalanerp'
            and re.fullmatch('[a-f0-9]{48}', claim['instanceId'])
            and claim['namespace'] == 'sabalan-rt-' + claim['instanceId']
            and birth['pid'] == 1 and re.fullmatch('[1-9][0-9]*', birth['startTicks'])
            and re.fullmatch(r'pid:\[[1-9][0-9]*\]', birth['pidNamespace'])
            and re.fullmatch('[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}', birth['bootId']))


NATIVE_RUNTIME_FILE = 'deployment-runtime-native.json'


def publish_native_boundary(temporary, directory, directory_fd):
    # One atomic publication point for the existing ACTIVE and QUIESCENT
    # records. Keep their exact bytes and durability order for older readers.
    os.replace(temporary, directory / NATIVE_RUNTIME_FILE)
    os.fsync(directory_fd)


def observe_sms_worker_boundary(directory, events, expected_claim_sha256, *, pinned_active=None):
    """Protected reader, called separately from the writer under the owner lease.

    Pin the first result while the guardian is independently verified. Supply
    that result again after retirement, before a successor replaces the file.
    Never export the native record, process IDs, or the input event stream.
    """
    require(directory.is_absolute() and directory.resolve(strict=True) == directory)
    parent = directory.lstat()
    require(stat.S_ISDIR(parent.st_mode) and parent.st_uid == os.getuid() and not parent.st_mode & 0o022)
    file = directory / NATIVE_RUNTIME_FILE
    lock = directory / 'deployment-runtime-control.lock'
    named = lock.lstat()
    require(stat.S_ISREG(named.st_mode) and named.st_nlink == 1 and named.st_uid == os.getuid()
            and not named.st_mode & 0o022)
    if pinned_active is None:
        _, raw = read_state(file)
        observed = sms_worker_observation(raw, events)
    else:
        closed, raw = assert_closed(directory, NATIVE_RUNTIME_FILE)
        require(closed is not None and closed['activeClaimSha256'] == expected_claim_sha256)
        # QUIESCENT replaces ACTIVE. Reverse only the wrapper's terminal
        # update and require byte identity with the earlier live claim.
        original = dict(closed, phase='ACTIVE')
        for key in ('nativeReaped', 'databaseQuiet', 'nativeStatus', 'stoppedBySignal', 'activeClaimSha256'):
            del original[key]
        active_raw = encode(original)
        observed = sms_worker_observation(active_raw, events, raw)
        require(pinned_active == sms_worker_observation(active_raw, events[:1]))
    require(observed['claimSha256'] == expected_claim_sha256
            and observed['controlLock'] == dict(device=str(named.st_dev), inode=str(named.st_ino))
            and read_state(file)[1] == raw and os.path.samestat(named, lock.lstat()))
    return observed


def sms_worker_observation(active_raw, events, terminal_raw=None):
    """Offline projection for the protected observer. No command or admission.

    Supply the exact saved ACTIVE bytes and the complete ordered worker-state
    stream for that process. For retirement also supply the native bytes read
    through assert_closed. The caller separately verifies provenance and FD9.
    """
    require(type(active_raw) is bytes and 0 < len(active_raw) <= 16384)
    active = json.loads(active_raw)
    require(encode(active) == active_raw)
    verify_standalone(active, NATIVE_SOCKET)
    claim = hashlib.sha256(active_raw).hexdigest()
    database = dict(system=active['clusterIdentifier'], sourceOid=active['initialDatabase']['oid'])
    require(all(re.fullmatch('[1-9][0-9]*', value) for value in database.values()))
    lock = active['lock']
    require(set(lock) == {'device', 'inode'} and re.fullmatch('[0-9]+', lock['device'])
            and re.fullmatch('[1-9][0-9]*', lock['inode']))
    phases = ['listening'] if terminal_raw is None else ['listening', 'drained']
    require(type(events) is list and len(events) == len(phases))
    for event, phase in zip(events, phases):
        # stopAndDrain does not clear applicationWorkers in index.ts.
        require(event['kind'] == 'backend_worker_state' and event['phase'] == phase
                and event['runtimeRole'] == 'standalone' and event['schedulerStarted'] is True
                and event['workerClaimSha256'] == claim and event['controlLock'] == lock
                and type(event['pid']) is int and event['pid'] == events[0]['pid'] > 0
                and re.fullmatch('[a-f0-9]{40}', event['commit']) and event['commit'] == events[0]['commit']
                and re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z', event['at'])
                and event['at'] >= events[0]['at'])
    result = dict(format='sabalan-sms-native-observation/v1', claimSha256=claim,
                  database=database, controlLock=lock, commit=events[0]['commit'],
                  processSha256=hashlib.sha256(encode(events)).hexdigest(), terminalSha256=None)
    if terminal_raw is not None:
        require(type(terminal_raw) is bytes and 0 < len(terminal_raw) <= 16384)
        # SIGTERM forwarded by the wrapper is normal. Require successful child
        # completion AND the wrapper's waitpid and SQL barriers on this claim.
        stopped = json.loads(terminal_raw)['stoppedBySignal']
        expected = dict(active, phase='QUIESCENT', activeClaimSha256=claim, nativeStatus=0,
                        stoppedBySignal=stopped, nativeReaped=True, databaseQuiet=True)
        require(type(stopped) is bool and terminal_raw == encode(expected))
        result['terminalSha256'] = hashlib.sha256(terminal_raw).hexdigest()
    return result


def verify_api_rebind(grant, active, slot, image, hostname):
    require(isinstance(grant, dict) and re.fullmatch('[a-f0-9]{12}', hostname)
            and re.fullmatch('[a-f0-9]{64}', grant.get('container', ''))
            and grant['container'][:12] == hostname
            and grant == dict(format='sabalan-api-rebind/v1', workerSha256=active, image=image,
                              service='backend-api-' + slot[:48], container=grant['container']))


def api_grant(slot, raw):
    import socket
    directory = Path('/run/sabalan-api-grants')
    require(directory.resolve(strict=True) == directory and os.path.ismount(directory)
            and os.statvfs(directory).f_flag & os.ST_RDONLY and directory.stat().st_uid == 0
            and not directory.stat().st_mode & 0o077)
    active = hashlib.sha256(raw).hexdigest()
    if active != os.environ['ERP_API_WORKER_SHA256']:
        grant, _ = read_state(directory / (active + '.json'))
        verify_api_rebind(grant, active, slot, os.environ['ERP_API_IMAGE'], socket.gethostname())
    return active


def verify_api_rehearsal(environment, uri):
    require('SABALAN_DATABASE_TRANSPORT' not in environment
            and re.fullmatch('[a-f0-9]{64}', environment['ERP_API_QA_SHA256'])
            and environment['SMS_IR_API_URL'] == 'http://127.0.0.1:9'
            and re.fullmatch('qa-disabled-[A-Za-z0-9]{32,}', environment['SMS_IR_API_KEY']))
    source, _, host = database_transport(uri, None)
    require(host == 'postgres' and source.path == '/sabalanerp_qa_road_legacy' and source.port == 5432)


def verify_erp_api_worker(raw, expected_sha, observation, rehearsal_user=None):
    require(raw and hashlib.sha256(raw).hexdigest() == expected_sha)
    claim = json.loads(raw)
    if rehearsal_user:
        require(claim['format'] == 'sabalan-runtime-native/v1' and claim['role'] == 'standalone'
                and claim['phase'] == 'ACTIVE' and claim['initialDatabase']['name'] == 'sabalanerp_qa_road_legacy'
                and claim['connection'] == dict(host='postgres', port=5432, user=rehearsal_user)
                and claim['namespace'] == 'sabalan-rt-' + claim['instanceId']
                and claim['commandSha256'] == hashlib.sha256(encode(['sh', 'scripts/start-backend.sh'])).hexdigest())
    else:
        verify_standalone(claim, NATIVE_SOCKET)
    require(claim['clusterIdentifier'] == observation['system']
            and claim['initialDatabase']['oid'] == observation['sourceOid']
            and observation['prepared'] == 0 and observation['sessions'] > 0)


def assert_api_fleet_closed(coordination):
    fleet = coordination / 'erp-api'
    if not os.path.lexists(fleet):
        return
    require(fleet.resolve(strict=True) == fleet and stat.S_ISDIR(fleet.lstat().st_mode))
    for slot in fleet.iterdir():
        require(re.fullmatch('[a-f0-9]{64}', slot.name) and slot.resolve(strict=True) == slot)
        assert_closed(slot)


def production_interruption(raw, successor, observation, host='postgres'):
    previous = json.loads(raw)
    reboot = previous['guardian']['bootId'] != successor['guardian']['bootId']
    require(raw == encode(previous) and successor['previousSha256'] == hashlib.sha256(raw).hexdigest()
            and previous['instanceId'] != successor['instanceId']
            and (reboot or previous['guardian']['pidNamespace'] != successor['guardian']['pidNamespace']))
    for claim in (previous, successor):
        verify_standalone(claim, host)
        require(claim['initialDatabase'] == dict(name='sabalanerp', oid=observation['sourceOid'])
                and claim['clusterIdentifier'] == observation['system'] and claim['lock'] == successor['lock'])
    require(observation['visible'] is True and re.fullmatch('[1-9][0-9]*', observation['sourceOid'])
            and observation['sessions'] == observation['allTagged'] == observation['prepared'] == 0)
    return dict(format='sabalan-runtime-interruption/v1', activeSha256=hashlib.sha256(raw).hexdigest(),
                cause='HOST_REBOOT' if reboot else 'CONTAINER_RESTART',
                nativeReaped=False, externalEffectsCompleted=False,
                successorInstanceId=successor['instanceId'])


def production_guard(directory, previous):
    require(directory == Path('/app/recovery-coordination') and os.getpid() == 1
            and sys.argv[1:] == ['sh', 'scripts/start-backend.sh']
            and not os.environ.get('DEPLOYMENT_LEASE_TOKEN')
            and not any(k.startswith(('LOCAL_NATIVE_', 'BACKEND_ONLINE_')) for k in os.environ)
            and os.environ.get('DEPLOYMENT_APPLICATION_TOPOLOGY') == 'erp-only'
            and previous['guardian']['pid'] == 1)
    peer = Path('/run/sabalan-runtime')
    require(peer.resolve(strict=True) == peer and os.path.ismount(peer)
            and os.statvfs(peer).f_flag & os.ST_RDONLY and peer.stat().st_uid == 0
            and not peer.stat().st_mode & 0o022)


def production_admission(directory, request, record):
    import socket
    import struct
    require(stat.S_ISSOCK(Path('/run/sabalan-runtime/owner.sock').lstat().st_mode))
    channel = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    channel.settimeout(60)
    channel.connect('/run/sabalan-runtime/owner.sock')
    require(struct.unpack('3i', channel.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[:2] == (0, 0))
    channel.sendall(encode(dict(request=request, record=record)))
    answer = json.loads(channel.makefile('rb').readline(4096))
    require(answer['request'] == request and re.fullmatch('[a-f0-9]{64}', answer['pinSha256'])
            and re.fullmatch('[a-f0-9]{64}', answer['hold']['activeSha256'])
            and read_state(directory / 'runtime-recovery-closed.json')[0] == answer['hold'])
    return channel, encode(answer)


def acknowledge_publication(channel):
    # ACTIVE and the host intent are durable, but no child has started.
    # A failed exchange may retry through a fresh FD9 owner.
    with channel:
        try:
            channel.sendall(b'1')
            return channel.recv(1) == b'1'
        except OSError:
            return False


def refuse_production_interruption(raw):
    # Neither a changed kernel boot nor matching container settings attest
    # to the serving release or quarantine unresolved external deliveries.
    # Preserve ACTIVE exactly and emit a correlation key without claim data.
    alert = dict(event='RUNTIME_INTERRUPTION_BLOCKED', severity='critical',
                 activeSha256=hashlib.sha256(raw).hexdigest(),
                 externalHoldsVerified=False, productionAdmission=False,
                 action='RECONCILE_EXTERNAL_DELIVERIES_AND_VERIFY_RELEASE')
    print(json.dumps(alert, sort_keys=True), file=sys.stderr, flush=True)
    raise RuntimeError('RUNTIME_NATIVE_AUTHORITY_UNPROVEN')


def verify_api_restart(previous, successor, quiet):
    # PID 1 holds the same exclusive slot inode. Its previous PID namespace
    # must be gone and its entire tagged database workload must have drained.
    require(previous['role'] == successor['role'] == 'erp-api' and previous['phase'] == 'ACTIVE'
            and previous['format'] == successor['format'] == 'sabalan-runtime-native/v1'
            and previous['guardian']['pid'] == successor['guardian']['pid'] == 1
            and previous['guardian']['bootId'] == successor['guardian']['bootId']
            and previous['guardian']['pidNamespace'] != successor['guardian']['pidNamespace']
            and re.fullmatch('[a-f0-9]{48}', previous['instanceId'])
            and previous['namespace'] == 'sabalan-rt-' + previous['instanceId']
            and previous['namespace'] != successor['namespace']
            and quiet['sessions'] == quiet['prepared'] == 0
            and quiet['system'] == previous['clusterIdentifier']
            and quiet['sourceOid'] == successor['initialDatabase']['oid']
            and all(previous[key] == successor[key] for key in (
                'lock','clusterIdentifier','initialDatabase','workerSha256','commit','buildId',
                'edgeAddress','connection','commandSha256')))


def assert_no_sms_maintenance_context():
    # Even an empty pin or a dangling link is a leaked control context.
    # Inspect names only. A lookup error other than absence must block startup.
    require(not any(key.startswith('DEPLOYMENT_SMS_') for key in os.environ))
    for file in ('/run/sabalan-native-sms.json', '/run/sabalan-native-sms-drain.json',
                 '/run/sabalan-buyer-sms-hold.json', '/run/sabalan-sms-installation.json'):
        try:
            os.lstat(file)
        except FileNotFoundError:
            continue
        require(False)


def run():
    require(sys.platform == 'linux' and len(sys.argv) > 1)
    role = os.environ.get('BACKEND_RUNTIME_ROLE', 'standalone')
    if role != 'control':
        assert_no_sms_maintenance_context()
    coordination = Path(os.environ.get('RECOVERY_COORDINATION_DIR', '/app/recovery-coordination'))
    loaded = online_scope()
    directory = Path(loaded['scope']['nativeDirectory']) if loaded else coordination
    api = os.environ.get('BACKEND_RUNTIME_ROLE') == 'erp-api'
    if api:
        build = os.environ['ERP_API_BUILD_ID']
        rehearsal = 'ERP_API_QA_SHA256' in os.environ
        if rehearsal:
            verify_api_rehearsal(os.environ, os.environ['DATABASE_URL'])
        require(not loaded and coordination == Path('/app/recovery-coordination')
                and os.environ['NODE_ENV'] == 'production' and os.getpid() == 1
                and (rehearsal or os.environ.get('SABALAN_DATABASE_TRANSPORT') == 'native-postgres-v1')
                and re.fullmatch('[a-z][a-z0-9_-]{7,95}', build)
                and sys.argv[1:] == ['sh', 'scripts/start-backend.sh']
                and re.fullmatch('[a-f0-9]{40}', os.environ['APP_COMMIT'])
                and Path('/app/.allocation-build-commit').read_text().strip() == os.environ['APP_COMMIT'])
        directory = coordination / 'erp-api' / hashlib.sha256(build.encode('ascii')).hexdigest()
        require(os.statvfs(coordination).f_flag & os.ST_RDONLY and not os.statvfs(directory).f_flag & os.ST_RDONLY)
    else:
        assert_api_fleet_closed(coordination)
    named = assert_control_lock(directory)
    online_locks = assert_online_locks(loaded) if loaded else None
    if loaded is None:
        assert_no_online_fleet(coordination)
    if sys.argv[1:] == ['--assert-closed']:
        require(loaded is None)
        assert_closed(directory)
        return 0
    if sys.argv[1:] in (['--reconcile-local-reboot'], ['--reconcile-local-reboot-20261117'], ['--reconcile-local-reboot-macos-20261118']):
        require(loaded is None and os.environ.get('BACKEND_RUNTIME_ROLE', 'standalone') == 'standalone')
        proof = None
        if sys.argv[1] == '--reconcile-local-reboot-20261117':
            encoded = os.environ.get('LOCAL_NATIVE_REBOOT_20261117_HOST_PROOF_BASE64', '')
            require(0 < len(encoded) <= 21848)
            proof = base64.b64decode(encoded, validate=True)
        elif sys.argv[1] == '--reconcile-local-reboot-macos-20261118':
            require(os.environ.get('LOCAL_NATIVE_REBOOT_EXPECTED_ACTIVE_SHA256') == MACOS_20261118_ACTIVE_SHA)
            encoded = os.environ.get('LOCAL_NATIVE_MACOS_20261118_HOST_PROOF_BASE64', '')
            require(0 < len(encoded) <= 21848)
            proof = base64.b64decode(encoded, validate=True)
        reconcile_local_reboot(directory, proof)
        return 0
    require(role in (['serving', 'control'] if loaded else ['standalone', 'control', 'erp-api']))
    if loaded and role == 'control' and loaded['scope']['worker']:
        assert_no_sms_maintenance_context()
    capture_gate = assert_capture_gate()
    admission = None
    admission_descriptors = dict(private=9, interlock=11, worker=12, gate=10)
    if loaded:
        require((capture_gate is not None) == (loaded['scope']['purpose'] == 'capture'))
        if capture_gate:
            require(all(capture_gate[key] == loaded['scope']['gate'][key] for key in ['file', 'device', 'inode']))
        if loaded['scope']['format'] == 'sabalan-online-runtime-scope/v2':
            helper = Path(__file__).resolve(strict=True).parent / 'online-capture-admission.py'
            spec = importlib.util.spec_from_file_location('sabalan_capture_admission', helper)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            admission = module.CaptureAdmission(loaded)
            if loaded['scope']['purpose'] == 'capture':
                admission.assert_capture(admission_descriptors)
            elif loaded['scope']['purpose'] == 'jobs':
                require(admission.state()[0]['phase'] == 'OPEN')
            else:
                admission.state()
    file = directory / NATIVE_RUNTIME_FILE
    local_boot = local_compose_reboot_policy(directory, role, loaded)
    local_lock_filesystem = local_boot.lock_filesystem_id() if local_boot is not None else None
    interrupted = False
    boot_abandonment = None
    local_abandonment = None
    try:
        previous, previous_raw = assert_closed(directory)
    except RuntimeError:
        # Control and online commands always require native completion.
        require(loaded is None and role in ('standalone', 'erp-api'))
        previous, previous_raw = read_state(directory / 'deployment-runtime-native.json')
        require(previous_raw is not None and previous.get('phase') == 'ACTIVE')
        if api:
            require(not rehearsal and previous.get('role') == 'erp-api'
                    and re.fullmatch('sabalan-rt-[a-f0-9]{48}', previous['namespace']))
        elif os.environ.get('NODE_ENV') == 'production':
            try:
                production_guard(directory, previous)
            except Exception:
                refuse_production_interruption(previous_raw)
            interrupted = True
        elif local_boot is not None and not os.environ.get('LOCAL_NATIVE_REBOOT_HOST_PROOF_SHA256'):
            local_boot.assert_normal(directory, read_state)
            boot_id = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
            boot_abandonment = local_boot.receipt(previous, previous_raw, boot_id, named, local_lock_filesystem,
                                                  directory, read_state)
        else:
            local_abandonment = assert_local_reboot_abandonment(directory, previous, previous_raw)
    extra_boundaries = []
    worker_file = coordination / 'deployment-online-worker-native.json'
    if loaded:
        require(previous is None and set(os.listdir(directory)) == {'deployment-runtime-control.lock'})
        # A dead legacy owner must not be bypassed by starting an online pool.
        legacy, legacy_raw = assert_closed(coordination)
        extra_boundaries.append((coordination / 'deployment-runtime-native.json', legacy, legacy_raw))
        bootstrap_file = coordination / 'deployment-bootstrap-native.json'
        bootstrap, bootstrap_raw = read_state(bootstrap_file)
        # New online adoption requires host-controller retirement of an old
        # bootstrap boundary, rather than trusting metadata it cannot freshly
        # observe. Presence is distinct from the JSON value stored in a file.
        require(bootstrap_raw is None)
        extra_boundaries.append((bootstrap_file, None, bootstrap_raw))
        if loaded['scope']['worker']:
            worker_previous, worker_raw = assert_closed(coordination, worker_file.name)
            extra_boundaries.append((worker_file, worker_previous, worker_raw))

    require(ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0) == 0)  # PR_SET_CHILD_SUBREAPER
    source, query, host = database_transport(os.environ['DATABASE_URL'], os.environ.get('SABALAN_DATABASE_TRANSPORT'))
    if host == NATIVE_SOCKET:
        require(loaded is None and role in ('standalone', 'control', 'erp-api')
                and (unquote(source.username) == 'sabalan_application_runtime') == (role in ('standalone', 'erp-api')))
    instance_id = hashlib.sha256(loaded['scope']['runtimeId'].encode('ascii')).hexdigest()[:48] if loaded else secrets.token_hex(24)
    namespace = 'sabalan-rt-' + instance_id  # 59 bytes, below PostgreSQL's 63-byte limit.
    child_env = dict(os.environ)
    # Native recovery tools inherit the same namespace even when constructing
    # host/dbname arguments instead of passing the Prisma URI. Do not allow a
    # pre-existing PGOPTIONS/PGSERVICE to silently replace connection identity.
    for key in list(child_env):
        if key.startswith('PG'):
            del child_env[key]
    child_env['PGAPPNAME'] = namespace
    child_env['DATABASE_URL'] = urlunsplit((source.scheme, source.netloc, source.path,
        urlencode([(key, value) for key, value in query if key != 'application_name'] + [('application_name', namespace)]), ''))
    # Observe the entire cluster. System Recovery deliberately renames databases;
    # namespace-scoped work must remain visible through that rename, including
    # commands still executing against the former database after client death.
    pg_env = {key: value for key, value in os.environ.items() if not key.startswith('PG')}
    pg_env.update(PGHOST=host, PGPORT=str(source.port or 5432), PGDATABASE='postgres',
                  PGUSER=unquote(source.username or ''), PGPASSWORD=unquote(source.password or ''),
                  PGAPPNAME='sabalan-native-runtime-observer', PGCONNECT_TIMEOUT='5',
                  PGOPTIONS='-c statement_timeout=5000 -c lock_timeout=250 -c default_transaction_read_only=on')
    requested_database = unquote(source.path[1:])
    restricted_serving = (role in ('standalone', 'erp-api') and loaded is None
                          and unquote(source.username) == 'sabalan_application_runtime')

    def observation(target_namespace=namespace):
        sql = runtime_observation_sql(requested_database, target_namespace, restricted_serving)
        value = subprocess.run(['psql', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-c', sql],
                               env=pg_env, stdin=subprocess.DEVNULL, capture_output=True, timeout=10)
        require(value.returncode == 0 and len(value.stdout) < 16384)
        result = json.loads(value.stdout)
        require(result['visible'] is True and re.fullmatch(r'[1-9][0-9]*', result['system'])
                and isinstance(result['sessions'], int) and result['sessions'] >= 0
                and isinstance(result['allTagged'], int) and result['allTagged'] >= 0
                and isinstance(result['prepared'], int) and result['prepared'] >= 0)
        return result

    local_reboot_advisory = None
    if boot_abandonment is not None or (local_abandonment is not None and local_abandonment['activeSha256']
                                        in (LOCAL_20261117_ACTIVE_SHA, MACOS_20261118_ACTIVE_SHA)):
        local_reboot_advisory = acquire_local_reboot_advisory(pg_env)
    initial = observation()
    if api:
        worker_file = coordination / 'deployment-runtime-native.json'
        worker, worker_raw = read_state(worker_file)
        active_worker = api_grant(directory.name, worker_raw)
        verify_erp_api_worker(worker_raw, active_worker, observation(worker['namespace']),
                              unquote(source.username) if rehearsal else None)
        child_env['ERP_API_WORKER_SHA256'] = active_worker
        require(worker['guardian']['bootId'] == Path('/proc/sys/kernel/random/boot_id').read_text().strip())
        # No worker descriptor is ever acquired or passed into the API.
        worker_lock = coordination / 'deployment-runtime-control.lock'
        lock_stat = worker_lock.lstat()
        require(stat.S_ISREG(lock_stat.st_mode) and lock_stat.st_nlink == 1
                and worker['lock'] == dict(device=str(lock_stat.st_dev), inode=str(lock_stat.st_ino)))
        import fcntl
        import socket
        def worker_alive():
            # A replacement guardian can reacquire FD9 before our poll. It
            # cannot listen on the worker port until all old tagged SQL drains.
            with socket.create_connection(('backend', 5000), timeout=1):
                pass
            with worker_lock.open('rb') as guard:
                try:
                    fcntl.flock(guard, fcntl.LOCK_SH | fcntl.LOCK_NB)
                except BlockingIOError:
                    return read_state(worker_file)[1] == worker_raw
                return False
        require(worker_alive())
    # The protected preflight deliberately repairs an interrupted database
    # rename before the application pool opens. The current name may briefly
    # be absent; native ownership and observation remain bound to this cluster.
    require(initial['sessions'] == 0 and initial['prepared'] == 0)
    if boot_abandonment is not None:
        local_boot.assert_same_database(boot_abandonment, initial)
        local_boot.assert_idle_database(pg_env)
    if local_abandonment is not None:
        require(initial['system'] == previous['clusterIdentifier']
                and initial['sourceOid'] == previous['initialDatabase']['oid']
                and initial['allTagged'] == 0)
        old_work = observation(previous['namespace'])
        require(old_work['system'] == initial['system'] and old_work['sessions'] == 0
                and old_work['allTagged'] == 0 and old_work['prepared'] == 0)
    if loaded:
        require(initial['system'] == loaded['scope']['database']['systemIdentifier']
                and requested_database == loaded['scope']['database']['name'] and initial['sourceOid'] is not None)
        if loaded['scope']['worker']:
            assert_private_handoff(sys.argv[1:], loaded['scope'], worker_previous, worker_raw, initial['sourceOid'])
        require(online_scope() == loaded)
    previous_boundaries = ([previous] if previous is not None else []) + [value for _file, value, _raw in extra_boundaries if value is not None]
    for prior in previous_boundaries:
        require(prior.get('clusterIdentifier') == initial['system'])
        # The persisted native closure is necessary, never a substitute for a
        # fresh SQL observation before reusing control after a prior runtime.
        old_work = observation(prior['namespace'])
        require(old_work['system'] == initial['system']
                and old_work['sessions'] == 0 and old_work['prepared'] == 0)
    directory_fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    previous_sha = hashlib.sha256(previous_raw).hexdigest() if previous_raw else None
    if local_abandonment is not None:
        _policy, proof_name, receipt_name = local_reboot_policy(previous_sha)
        require(read_state(directory / receipt_name)[0] == local_abandonment
                and read_state(directory / 'deployment-runtime-history' / (previous_sha + '.json'))[1] == previous_raw
                and hashlib.sha256(read_state(directory / proof_name)[1]).hexdigest()
                == local_abandonment['hostProofSha256'])
    if previous_raw:
        history = directory / 'deployment-runtime-history'
        try:
            history.mkdir(mode=0o700)
        except FileExistsError:
            pass
        value = history.lstat()
        require(history.resolve(strict=True) == history and stat.S_ISDIR(value.st_mode)
                and value.st_uid == os.getuid() and not value.st_mode & 0o077)
        archived = history / (previous_sha + '.json')
        try:
            write_exclusive(archived, previous_raw)
        except FileExistsError:
            require(read_state(archived)[1] == previous_raw)
        archive_fd = os.open(history, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fsync(archive_fd)
        finally:
            os.close(archive_fd)
    record = dict(format='sabalan-runtime-native/v1', phase='ACTIVE', role=role, instanceId=instance_id,
                  namespace=namespace, clusterIdentifier=initial['system'],
                  initialDatabase=dict(name=requested_database, oid=initial['sourceOid']),
                  connection=dict(host=host, port=source.port or 5432, user=unquote(source.username)),
                  guardian=dict(pid=os.getpid(), bootId=Path('/proc/sys/kernel/random/boot_id').read_text().strip(),
                    pidNamespace=os.readlink('/proc/self/ns/pid'),
                    startTicks=Path('/proc/self/stat').read_text().rsplit(') ', 1)[1].split()[19]),
                  lock=dict(device=str(named.st_dev), inode=str(named.st_ino)), previousSha256=previous_sha,
                  commandSha256=hashlib.sha256(encode(sys.argv[1:])).hexdigest())
    if api:
        record.update(buildId=build, workerSha256=active_worker,
                      edgeAddress=os.environ['ERP_API_EDGE_IPV4'], commit=os.environ['APP_COMMIT'])
        if previous and previous['phase'] == 'ACTIVE':
            verify_api_restart(previous, record, observation(previous['namespace']))
            require(worker_alive() and read_state(file)[1] == previous_raw
                    and assert_control_lock(directory).st_ino == named.st_ino)
    if local_abandonment is not None:
        record['localAbandonmentSha256'] = hashlib.sha256(
            read_state(directory / receipt_name)[1]).hexdigest()
    if interrupted:
        try:
            request = production_interruption(previous_raw, record, observation(previous['namespace']), host)
            supervisor, receipt_raw = production_admission(directory, request, record)
            assert_no_online_fleet(directory)
            require(assert_control_lock(directory).st_ino == named.st_ino
                    and read_state(file)[1] == previous_raw
                    and production_interruption(previous_raw, record, observation(previous['namespace']), host) == request)
            receipt = directory / ('runtime-interruption-' + previous_sha + '-' + instance_id + '.json')
            write_exclusive(receipt, receipt_raw)
            os.fsync(directory_fd)
            record['productionInterruptionSha256'] = hashlib.sha256(receipt_raw).hexdigest()
        except Exception:
            refuse_production_interruption(previous_raw)
    if local_boot is not None:
        record['localBootRecovery'] = local_boot.SCOPE
        record['localLockFilesystemId'] = local_lock_filesystem
    if boot_abandonment is not None:
        # Write the receipt only after the exact ACTIVE bytes are durable in
        # history. Retrying the same boot must observe exactly the same bytes.
        local_boot.assert_normal(directory, read_state)
        local_boot.assert_same_database(boot_abandonment, observation(previous['namespace']))
        local_boot.assert_idle_database(pg_env)
        current_lock = assert_control_lock(directory)
        require((current_lock.st_dev, current_lock.st_ino) == (named.st_dev, named.st_ino))
        require(boot_abandonment == local_boot.receipt(previous, previous_raw, boot_id, current_lock,
                                                       local_boot.lock_filesystem_id(), directory, read_state))
        require(read_state(file)[1] == previous_raw and local_reboot_advisory.poll() is None)
        receipt_raw = encode(boot_abandonment)
        receipt = directory / ('deployment-runtime-abandoned-' + previous_sha + '-' + boot_abandonment['observedBootId'] + '.json')
        try:
            write_exclusive(receipt, receipt_raw)
        except FileExistsError:
            require(read_state(receipt)[1] == receipt_raw)
        os.fsync(directory_fd)
        record['localAbandonmentSha256'] = hashlib.sha256(receipt_raw).hexdigest()
    if loaded:
        record['onlineScope'] = loaded
        record['onlineLocks'] = online_locks
    active = encode(record)
    if capture_gate is not None:
        record['captureGate'] = capture_gate
        active = encode(record)
    if role != 'control' or (loaded and loaded['scope']['worker']):
        assert_no_sms_maintenance_context()
    temporary = directory / ('deployment-runtime-native.' + instance_id + '.tmp')
    write_exclusive(temporary, active)
    # From the first attempted ACTIVE publication onward every uncertainty is a
    # retained native hold, even if a directory sync or later logging fails.
    try:
        require(read_state(file)[1] == previous_raw)
        for boundary_file, _value, boundary_raw in extra_boundaries:
            require(read_state(boundary_file)[1] == boundary_raw)
        worker_temporary = coordination / ('deployment-online-worker-native.' + instance_id + '.tmp')
        if loaded and loaded['scope']['worker']:
            write_exclusive(worker_temporary, active)
            os.replace(worker_temporary, worker_file)
            coordination_fd = os.open(coordination, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                os.fsync(coordination_fd)
            finally:
                os.close(coordination_fd)
        require(local_reboot_advisory is None or local_reboot_advisory.poll() is None)
        publish_native_boundary(temporary, directory, directory_fd)
        if local_reboot_advisory is not None:
            require(local_reboot_advisory.poll() is None)
            local_reboot_advisory.stdin.close()
            require(local_reboot_advisory.wait(timeout=5) == 0)
        if interrupted and not acknowledge_publication(supervisor):
            print('RUNTIME_PUBLICATION_PENDING', file=sys.stderr, flush=True)
            return 75
        if boot_abandonment is not None:
            print('LOCAL_COMPOSE_BACKEND_RECOVERED_AFTER_VM_REBOOT', flush=True)
        active_stat = file.lstat()
        cancelled = False
        worker_lost = False
        stopping = False

        def cancel(_number, _frame):
            nonlocal cancelled, stopping
            stopping = cancelled = True

        for number in [signal.SIGTERM, signal.SIGINT, signal.SIGHUP, signal.SIGPIPE]:
            signal.signal(number, cancel)
        child_env.update(BACKEND_NATIVE_POSTGRES_APPLICATION_NAME=namespace,
                         BACKEND_NATIVE_AUTHORITY_FILE=str(file),
                         BACKEND_NATIVE_CLAIM_SHA256=hashlib.sha256(active).hexdigest())
        descriptors = [9] + ([10] if capture_gate else []) + ([11] if loaded else []) + ([12] if loaded and loaded['scope']['worker'] else [])
        if api:
            require(worker_alive())
            next_check = time.monotonic() + 1
        child = subprocess.Popen(sys.argv[1:], env=child_env, pass_fds=tuple(descriptors))
        root_pid, root_status, signalled = child.pid, None, set()
        while True:
            try:
                pid, status = os.waitpid(-1, os.WNOHANG)
            except ChildProcessError:
                break
            if pid:
                if pid == root_pid:
                    root_status = os.waitstatus_to_exitcode(status)
                    child.returncode = root_status
                continue
            if api and not cancelled and time.monotonic() >= next_check:
                try:
                    cancelled = not worker_alive()
                except Exception:
                    cancelled = True
                worker_lost = cancelled
                next_check = time.monotonic() + 1
            if cancelled:
                for raw in Path('/proc/self/task/' + str(os.getpid()) + '/children').read_text().split():
                    owned = int(raw)
                    if owned in signalled:
                        continue
                    # The child is still unreaped: its PID cannot be reused.
                    seen, status = os.waitpid(owned, os.WNOHANG)
                    if seen:
                        if seen == root_pid:
                            root_status = os.waitstatus_to_exitcode(status)
                            child.returncode = root_status
                    else:
                        try:
                            os.kill(owned, signal.SIGTERM)
                        except ProcessLookupError:
                            pass
                        signalled.add(owned)
            time.sleep(0.01)
        require(root_status is not None)
        while True:
            current = observation()
            require(current['system'] == initial['system'])
            if current['sessions'] == 0 and current['prepared'] == 0:
                break
            time.sleep(0.05)
        require(read_state(file)[1] == active)
        final_control = assert_control_lock(directory)
        require((final_control.st_dev, final_control.st_ino) == (named.st_dev, named.st_ino))
        for boundary_file, _value, boundary_raw in extra_boundaries:
            require(read_state(boundary_file)[1] == (active if boundary_file == worker_file and loaded['scope']['worker'] else boundary_raw))
        require(assert_capture_gate() == capture_gate)
        if loaded:
            require(online_scope() == loaded and assert_online_locks(loaded) == online_locks)
        current_stat = file.lstat()
        require((current_stat.st_dev, current_stat.st_ino) == (active_stat.st_dev, active_stat.st_ino))
        if interrupted and 'runtime-recovery-closed.json' in os.listdir(directory):
            # Preserve the pending ACTIVE identity through a failed startup.
            print('RUNTIME_PUBLICATION_PENDING', file=sys.stderr, flush=True)
            return 75
        record.update(phase='QUIESCENT', nativeReaped=True, databaseQuiet=True, nativeStatus=root_status,
                      stoppedBySignal=cancelled, activeClaimSha256=hashlib.sha256(active).hexdigest())
        write_exclusive(temporary, encode(record))
        publish_native_boundary(temporary, directory, directory_fd)
        if loaded and loaded['scope']['worker']:
            write_exclusive(worker_temporary, encode(record))
            os.replace(worker_temporary, worker_file)
            coordination_fd = os.open(coordination, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                os.fsync(coordination_fd)
            finally:
                os.close(coordination_fd)
        if admission and loaded['scope']['purpose'] == 'capture' and root_status == 0 and not cancelled:
            admission.finish(admission_descriptors, encode(record))
        if api and worker_lost and root_status == 0 and not rehearsal:
            # Remain QUIESCENT and visible to the authenticated host observer.
            # Only restart this same container under its pinned worker or the
            # exact grant mounted read-only by the original operator.
            while not stopping:
                try:
                    candidate, raw = read_state(worker_file)
                    verify_standalone(candidate, NATIVE_SOCKET)
                    api_grant(directory.name, raw)
                    with socket.create_connection(('backend', 5000), timeout=1):
                        break
                except Exception:
                    time.sleep(1)
        return root_status if 0 <= root_status <= 125 else 125
    except BaseException:
        try:
            os.write(2, b'RUNTIME_NATIVE_COMPLETION_UNPROVEN\n')
        finally:
            # Do not release FD9 on unproven completion or forward another
            # signal into guessed work. The durable ACTIVE record also stays.
            for number in [signal.SIGTERM, signal.SIGINT, signal.SIGHUP, signal.SIGPIPE]:
                signal.signal(number, lambda _number, _frame: None)
            while True:
                signal.pause()
    finally:
        os.close(directory_fd)


if __name__ == '__main__':
    try:
        sys.exit(run())
    except Exception:
        print('RUNTIME_NATIVE_AUTHORITY_UNPROVEN', file=sys.stderr)
        sys.exit(75)
