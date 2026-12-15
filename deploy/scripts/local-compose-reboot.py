"""Start the local Compose backend and classify interrupted development runs."""
from datetime import datetime
import hashlib
import json
import os
import re
import signal
import stat
import subprocess
import time


SCOPE = 'sabalan-local-compose/v1'
START_COMMAND = ['sh', '-c',
                 'node dist/scripts/recovery-database-preflight.js && npx prisma migrate deploy && exec node dist/index.js']
COMMAND_SHA = hashlib.sha256((json.dumps(START_COMMAND, separators=(',', ':')) + '\n').encode()).hexdigest()
BOOT_ID = re.compile(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}')
HOLDS = (
    'pending-restore.json', 'restart-inquiry', 'inquiry-stopped',
    'deployment-maintenance.json', 'deployment-checkpoint.json',
    'deployment-bootstrap-native.json', 'deployment-file-adoption-native.json',
    'deployment-online-worker-native.json', 'online',
)


def require(condition):
    if not condition:
        raise RuntimeError('LOCAL_COMPOSE_REBOOT_AUTHORITY_UNPROVEN')


def assert_normal(directory, read_state):
    # A crash can leave a staged publication next to the last NORMAL state.
    # Directory inventory also sees dangling symlinks and fails on I/O errors.
    require(not any(name in HOLDS or name.startswith((
        'pending-restore.json.', 'deployment-maintenance.json.', '.state-'
    )) for name in os.listdir(directory)))
    state, _raw = read_state(directory / 'state.json')
    require(state is not None and state.get('mode') == 'NORMAL' and 'operationId' not in state)
    updated = state.get('updatedAt')
    require(isinstance(updated, str) and datetime.fromisoformat(updated.replace('Z', '+00:00')).tzinfo is not None)


def lock_filesystem_id():
    # FD 9 is the control lock already opened and verified by the owner.
    filesystem_id = os.fstatvfs(9).f_fsid
    require(filesystem_id != 0)
    return format(filesystem_id, 'x')


def local_history(previous, directory, read_state, filesystem_id):
    require(directory is not None and read_state is not None and 'localLockFilesystemId' not in previous)
    history = directory / 'deployment-runtime-history'
    info = history.lstat()
    require(history.resolve(strict=True) == history and stat.S_ISDIR(info.st_mode)
            and info.st_uid == os.getuid() and not info.st_mode & 0o077)
    links = []
    seen = {previous['instanceId']}
    cursor = previous
    for _ in range(2):
        digest = cursor.get('previousSha256', '')
        require(re.fullmatch(r'[0-9a-f]{64}', digest))
        cursor, raw = read_state(history / (digest + '.json'))
        require(raw and hashlib.sha256(raw).hexdigest() == digest)
        guardian = cursor.get('guardian', {})
        instance = cursor.get('instanceId', '')
        require(cursor.get('phase') == 'QUIESCENT' and cursor.get('nativeReaped') is True
                and cursor.get('databaseQuiet') is True
                and re.fullmatch(r'[a-f0-9]{64}', cursor.get('activeClaimSha256', ''))
                and all(cursor.get(k) == previous[k] for k in (
                    'format', 'role', 'lock', 'connection', 'clusterIdentifier', 'initialDatabase', 'commandSha256'))
                and guardian.get('bootId') == previous['guardian']['bootId'] and guardian.get('pid') == 1
                and re.fullmatch(r'pid:\[[1-9][0-9]*\]', guardian.get('pidNamespace', ''))
                and re.fullmatch(r'[1-9][0-9]*', guardian.get('startTicks', ''))
                and re.fullmatch(r'[a-f0-9]{48}', instance) and instance not in seen
                and cursor.get('namespace') == 'sabalan-rt-' + instance
                and not {'onlineScope', 'onlineLocks', 'captureGate'}.intersection(cursor))
        links.append(digest)
        seen.add(instance)
        if 'localBootRecovery' in cursor or 'localLockFilesystemId' in cursor:
            require(cursor.get('localBootRecovery') == SCOPE and cursor.get('localLockFilesystemId') == filesystem_id)
            return links
    raise RuntimeError('LOCAL_COMPOSE_REBOOT_AUTHORITY_UNPROVEN')


def receipt(previous, raw, boot_id, lock, filesystem_id, directory=None, read_state=None):
    guardian = previous.get('guardian', {})
    database = previous.get('initialDatabase', {})
    instance = previous.get('instanceId', '')
    active_sha = hashlib.sha256(raw).hexdigest()
    unmarked = 'localBootRecovery' not in previous
    require((unmarked or previous.get('localBootRecovery') == SCOPE)
            and previous.get('phase') == 'ACTIVE' and previous.get('format') == 'sabalan-runtime-native/v1'
            and previous.get('role') == 'standalone' and previous.get('commandSha256') == COMMAND_SHA
            and not {'onlineScope', 'onlineLocks', 'captureGate'}.intersection(previous)
            and re.fullmatch(r'[0-9a-f]{48}', instance)
            and previous.get('namespace') == 'sabalan-rt-' + instance
            and previous.get('connection') == dict(host='postgres', port=5432, user='postgres')
            and database.get('name') == 'sabalanerp' and re.fullmatch(r'[1-9][0-9]*', database.get('oid', ''))
            and re.fullmatch(r'[1-9][0-9]*', previous.get('clusterIdentifier', ''))
            and BOOT_ID.fullmatch(boot_id) and BOOT_ID.fullmatch(guardian.get('bootId', ''))
            and guardian['bootId'] != boot_id
            and guardian.get('pid') == 1 and re.fullmatch(r'pid:\[[1-9][0-9]*\]', guardian.get('pidNamespace', ''))
            and re.fullmatch(r'[1-9][0-9]*', guardian.get('startTicks', '')))
    lock_record = previous.get('lock', {})
    require(lock_record.get('inode') == str(lock.st_ino)
            and re.fullmatch(r'[1-9][0-9]*', lock_record.get('device', '')))
    prior_filesystem = previous.get('localLockFilesystemId')
    if prior_filesystem is not None:
        require(prior_filesystem == filesystem_id)
    if unmarked or (lock_record['device'] != str(lock.st_dev) and prior_filesystem is None):
        # A legacy record only has a boot-relative device number. Bind the
        # host observation to the exact previous record and current lock.
        proof = f'{active_sha}:{boot_id}:{filesystem_id}:{lock.st_dev}:{lock.st_ino}'
        require(os.environ.get('LOCAL_NATIVE_BOOT_LEGACY_LOCK_PROOF') == proof)
    result = dict(format='sabalan-local-native-reboot/v1', phase='ABANDONED_ON_VM_REBOOT',
                  nativeReaped=False, externalEffectsCompleted=False, productionAdmission=False,
                  project='sabalanerp-local', activeSha256=active_sha, observedBootId=boot_id,
                  guardian=guardian, clusterIdentifier=previous['clusterIdentifier'], databaseOid=database['oid'])
    if unmarked:
        result['localHistorySha256'] = local_history(previous, directory, read_state, filesystem_id)
    if lock_record['device'] != str(lock.st_dev):
        result['observedLock'] = dict(device=str(lock.st_dev), inode=str(lock.st_ino),
                                      filesystemId=filesystem_id)
    return result


def assert_same_database(abandonment, observation):
    require(observation['system'] == abandonment['clusterIdentifier']
            and observation['sourceOid'] == abandonment['databaseOid']
            and observation['sessions'] == observation['allTagged'] == observation['prepared'] == 0)


def assert_idle_database(pg_env):
    # These are durable reasons to require explicit recovery even after the
    # kernel invalidates the old guardian and PostgreSQL has replayed WAL.
    sql = """SELECT current_setting('track_activities') = 'on' AND NOT pg_is_in_recovery()
    AND NOT EXISTS (
      SELECT FROM public._prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL
    ) AND NOT EXISTS (
      SELECT FROM public.recovery_operations WHERE status IN ('CREATING', 'VALIDATING', 'RESTORING')
    )"""
    result = subprocess.run(['psql', '-XqtA', '-v', 'ON_ERROR_STOP=1', '-c', sql],
                            env=dict(pg_env, PGDATABASE='sabalanerp'), stdin=subprocess.DEVNULL,
                            capture_output=True, timeout=10)
    require(result.returncode == 0 and result.stdout == b't\n')


def wait_for_postgres():
    # Docker Engine can restart containers independently of Compose's
    # depends_on checks. Wait before taking any native ownership locks.
    probe = ['pg_isready', '-q', '-h', 'postgres', '-p', '5432', '-U', 'postgres', '-d', 'postgres', '-t', '2']
    environment = {key: value for key, value in os.environ.items() if not key.startswith('PG')}
    waiting = False
    while True:
        try:
            status = subprocess.run(probe, env=environment, timeout=5).returncode
        except subprocess.TimeoutExpired:
            status = 2
        if status == 0:
            return
        require(status in (1, 2))
        if not waiting:
            print('Waiting for local PostgreSQL to accept connections.', flush=True)
            waiting = True
        time.sleep(2)


def stop_waiting(signum, _frame):
    raise SystemExit(128 + signum)


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, stop_waiting)
    signal.signal(signal.SIGINT, stop_waiting)
    wait_for_postgres()
    os.execvp('sh', ['sh', 'scripts/with-backend-control-ownership.sh', *START_COMMAND])
