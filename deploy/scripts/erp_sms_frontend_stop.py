"""Private frontend drain after verified installation reader closure. No CLI or retries."""
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import time
from datetime import datetime, timezone

from erp_native_release import ROOT, observer
from erp_release_operator import require
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_marker import _DIRECTORY, _checkpoint_marker
from erp_sms_drain import _FORMAT, _nanos
from erp_sms_drain_readback import _drain_readback
from erp_sms_drained_lease import _quiet_lease
from erp_sms_lease import _private, _unique
from native_advisory import InheritedHost
from native_source import _docker
from native_provision import _write


def _frontend_stop_readback(*, lock, blocked, identity, pin, advisory_pid, baseline):
    """Borrow the original _stop_inventory snapshot directly from its owner.
    Bind after API and Worker closure. The returned one-shot observation
    requires both exits under the same blocked session and original lease.
    """
    def guard():
        require(os.getpid() == owner and lock.check() == held and _same_json(blocked, session)
                and _same_json(identity, database) and _same_json(pin, armed))

    def observe(exited):
        guard()
        running = gateways | (frontends - exited)
        live = _docker('ps', '--no-trunc', '-q', '--filter',
                       'label=com.docker.compose.project=sabalanerp').decode('ascii').split()
        require(sorted(live) == sorted(fleet[role]['container'] for role in running))
        result = []
        for role in sorted(fleet):
            item = fleet[role]
            raw = _docker('inspect', '--type=container', '--format', _FORMAT, item['container'])
            require(0 < len(raw) <= 4096)
            row = json.loads(raw)
            (cid, image, name, project, service, oneoff, status, pid, code, oom, active,
             restarting, paused, dead, error, birth, finish, restarts) = row
            require((cid, image, name, project, service, oneoff) ==
                    (item['container'], item['image'], '/sabalanerp-' + role + '-1', 'sabalanerp', role, 'False')
                    and type(pid) is int and type(code) is int and type(restarts) is int and restarts >= 0
                    and all(flag is False for flag in (oom, restarting, paused, dead)) and error == '')
            prior = initial[role]
            require(row[:6] == prior[:6] and birth == prior[15] and restarts == prior[17]
                    and 0 < _nanos(birth) <= start)
            if role in running:
                require(status == 'running' and active is True and pid > 1 and _same_json(row, prior[:18]))
            else:
                require(status == 'exited' and active is False and pid == code == 0
                        and start <= _nanos(finish) <= time.time_ns())
                if role in frontends:
                    require(_nanos(finish) >= lower)
            if role not in frontends:
                result.append(raw)

        host.owner.assert_api_fleet_closed(_DIRECTORY)
        for directory, role, digest in ((_DIRECTORY, 'standalone', worker_hash),
                                        (_DIRECTORY / 'erp-api' / slot, 'erp-api', api_hash)):
            claim, raw = host.owner.assert_closed(directory)
            require(claim and claim['role'] == role and claim['activeClaimSha256'] == digest
                    and type(claim['nativeStatus']) is int and claim['nativeStatus'] == 0
                    and type(claim['stoppedBySignal']) is bool and raw == host.owner.encode(claim))
            original = dict(claim, phase='ACTIVE')
            for field in ('activeClaimSha256', 'nativeReaped', 'databaseQuiet', 'nativeStatus', 'stoppedBySignal'):
                del original[field]
            require(hashlib.sha256(host.owner.encode(original)).hexdigest() == digest)
            if role == 'erp-api':
                require(claim['workerSha256'] == worker_hash
                        and hashlib.sha256(claim['buildId'].encode('ascii')).hexdigest() == slot)
            result.append(raw)
        guard()
        return result

    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
                and os.geteuid() == os.getegid() == 0 and blocked['phase'] == 'TRAFFIC_BLOCKED')
        owner, held = os.getpid(), lock.check()
        session, database, armed = deepcopy((blocked, identity, pin))
        initial, _, (worker_hash, api_hash) = deepcopy(baseline)
        frontends = {'frontend', 'frontend-green'}
        gateways = {'nginx', 'erp-release-edge'}
        fleet = armed['fleet']
        fixed = frontends | gateways | {'backend'}
        api, = set(fleet) - fixed
        slot = fleet[api]['slot']
        require(fixed <= set(fleet) == set(initial) and re.fullmatch('[a-f0-9]{64}', slot)
                and api == 'backend-api-' + slot[:48] and worker_hash == armed['activeSha256']
                and session['rollbackReleaseSet']['frontend'] == fleet['frontend']['image'])
        for item in fleet.values():
            require(re.fullmatch('[a-f0-9]{64}', item['container']) and re.fullmatch('sha256:[a-f0-9]{64}', item['image']))
        host = observer()
        quiet, started = _quiet_lease(lock=lock, session=session, identity=database,
                                      advisory_pid=advisory_pid, phase='TRAFFIC_BLOCKED')
        start = _nanos(started)
        marker = _checkpoint_marker(lock=lock, session=session, pin=armed, phase='TRAFFIC_BLOCKED')
        before = observe(set())
        quiet()
        require(observe(set()) == before)
        lower = time.time_ns()
        used = False
    except Exception:
        raise RuntimeError('ERP_SMS_FRONTEND_OBSERVATION_HOLD') from None

    def after():
        nonlocal used
        try:
            require(not used)
            used = True
            guard()
            quiet()
            require(observe(frontends) == before)
            stable = _drain_readback(lock=lock, blocked=session, identity=database, pin=armed, started=started)
            marker()
            quiet()
            stable()
            require(observe(frontends) == before)
        except Exception:
            raise RuntimeError('ERP_SMS_FRONTEND_OBSERVATION_HOLD') from None

    def check_prefix(exited):
        require(not used and exited <= frontends)
        marker()
        quiet()
        require(observe(exited) == before)
        guard()

    return check_prefix, after


def _close_installation_readers(*, lock, blocked, identity, pin, advisory_pid, baseline,
                                operator_commit, maintenance, approval, guard):
    """Continue only across the live installation owner's authenticated append."""
    from erp_sms_checkpoint_owner import _configuration_cut
    from erp_sms_saved_plan import _sms_saved_plan

    guard()
    raw = _sms_saved_plan(lock=lock, session=blocked, operator_commit=operator_commit, phase='TRAFFIC_BLOCKED')
    check_prefix, after = _frontend_stop_readback(lock=lock, blocked=blocked, identity=identity, pin=pin,
                                                  advisory_pid=advisory_pid, baseline=baseline)
    host = observer()
    reports = ROOT / 'reports/deploy'
    journal = reports / 'active-deployment.jsonl'
    operation = blocked['deploymentId']
    intent = reports / ('biometric-reader-drain-' + operation + '.json')
    owner, held = os.getpid(), lock.check()
    original = _private(host, intent, 0o400, 65536)
    stop_file = reports / ('frontend-drain-' + operation + '.json')
    require(not os.path.lexists(stop_file))

    def history():
        require(os.getpid() == owner and lock.check() == held)
        host.trusted(journal)
        info = journal.lstat()
        require(stat.S_IMODE(info.st_mode) == 0o600 and 0 < info.st_size <= 8 * 1024**2)
        with os.fdopen(os.open(journal, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
            data = stream.read(info.st_size + 1)
            for current in (os.fstat(stream.fileno()), journal.lstat()):
                require(os.path.samestat(info, current) and current.st_size == len(data) == info.st_size
                        and current.st_ctime_ns == info.st_ctime_ns and current.st_mtime_ns == info.st_mtime_ns)
        require(data.endswith(b'\n') and _private(host, intent, 0o400, 65536) == original)
        return info, data

    inode, prefix = history()
    last = json.loads(prefix.rstrip(b'\n').rsplit(b'\n', 1)[-1], object_pairs_hook=_unique)
    require(last['event'] == 'lease-heartbeat' and last['phase'] == 'TRAFFIC_BLOCKED')
    guard()
    _configuration_cut(lock=lock, session=blocked, plan_raw=raw, maintenance=maintenance,
                       mode='legacy', action='installation-drained', approval=approval)
    guard()
    current, closed = history()
    require(os.path.samestat(inode, current) and closed.startswith(prefix))
    appended = closed[len(prefix):]
    require(appended.count(b'\n') == 1)
    event = json.loads(appended, object_pairs_hook=_unique)
    unsigned, separator, tail = appended[:-1].rpartition(b',"hash":')
    require(separator and re.fullmatch(rb'"[a-f0-9]{64}"}', tail)
            and hashlib.sha256(unsigned + b'}').hexdigest() == event['hash'])
    require(event['event'] == 'biometric-readers-drained' and event['deploymentId'] == operation
            and event['phase'] == 'TRAFFIC_BLOCKED' and event['sequence'] == last['sequence'] + 1
            and event['previousHash'] == last['hash'] == event['details']['heartbeat']
            and event['details']['inventorySha256'] == original[0]['inventorySha256']
            and event['details']['rollbackInventory'] == original[0]['rollbackInventory'])

    def unchanged():
        guard()
        record, data = history()
        require(os.path.samestat(record, inode) and data.startswith(closed))
        guard()

    # The biometric owner certifies reader closure only. The original
    # Maintenance session owns the frontend stop and retains its exact IDs.
    from erp_sms_owner_sources import _source_guard
    sources = _source_guard(plan_raw=raw, operator_commit=operator_commit, lock=lock, session=blocked)
    order = ('frontend', 'frontend-green')
    initial = baseline[0]
    jobs = [dict(service=name, container=initial[name][0], image=initial[name][1],
                 startedAt=initial[name][15], restartCount=initial[name][17]) for name in order]
    deadline = datetime.strptime(last['details']['leaseExpiresAt'], '%Y-%m-%dT%H:%M:%S.%fZ')
    until = deadline.replace(tzinfo=timezone.utc).timestamp() - 30
    record = dict(deploymentId=operation, targetCommit=blocked['targetCommit'], maintenanceSha256=maintenance,
                  readerClosure=event['hash'], readerIntent=original[1][1].hex(), frontends=jobs)
    encoded = (json.dumps(record, separators=(',', ':')) + '\n').encode()
    unchanged()
    sources()
    check_prefix(set())
    require(time.time() < until)
    _write(stop_file, encoded, 0o400)
    saved, stable = _private(host, stop_file, 0o400, 16384)
    require(_same_json(saved, record) and stable[1] == hashlib.sha256(encoded).digest())

    # Share only the immutable cut already checked by the drain owner.
    # The peer must read its own journal and compare stage authority separately.
    prefix_digest = hashlib.sha256(closed).hexdigest()

    def retained():
        unchanged()
        sources()
        require(_private(host, stop_file, 0o400, 16384) == (saved, stable))
        return dict(deploymentId=operation, prefixBytes=len(closed), prefixSha256=prefix_digest,
                    inventorySha256=event['details']['inventorySha256'], closure=event['hash'])

    attempted = False

    def stop_once():
        # A partial intent or lost Engine response is a hold. Never retry
        # by service name, restart a container, or escalate to SIGKILL.
        exited = set()
        for job in jobs:
            check_prefix(exited)
            retained()
            require(history()[1] == closed)
            cid = job['container']
            facts = json.loads(_docker('inspect', '--type=container', '--format',
                '[{{json .Id}},{{json .State.StartedAt}},{{json .HostConfig.AutoRemove}},'
                '{{json .HostConfig.RestartPolicy.Name}},{{json (index .Config "StopSignal")}}]', cid))
            require(facts[:2] == [cid, job['startedAt']] and facts[2] is False
                    and facts[3] == 'unless-stopped' and facts[4] in (None, '', 'SIGTERM', 'TERM', '15'))
            left = min(300, until - time.time())
            require(left > 0)
            response = subprocess.run(['/usr/bin/docker', '--host=unix:///var/run/docker.sock',
                                       'stop', '--timeout', '-1', cid], cwd=ROOT, stdin=subprocess.DEVNULL,
                                      capture_output=True, timeout=left, env=dict(PATH='/usr/bin:/bin', LC_ALL='C'))
            require(response.returncode == 0 and not response.stderr and response.stdout == (cid + '\n').encode())
            exited.add(job['service'])
            retained()
            check_prefix(exited)
        after()
        retained()

    def stop():
        nonlocal attempted
        require(not attempted)
        attempted = True
        try:
            stop_once()
        except Exception:
            # Lost daemon replies are ambiguous. Reuse the original fleet,
            # journal and live lease, never replay a stop or enter checkpoint.
            try:
                retained()
                require(history()[1] == closed and time.time() < until)
                live = _docker('ps', '--no-trunc', '-q', '--filter',
                               'label=com.docker.compose.project=sabalanerp').decode('ascii').split()
                exited = {j['service'] for j in jobs if j['container'] not in live}
                require(exited in (set(), {order[0]}, set(order)))
                check_prefix(exited)
                retained()
                check_prefix(exited)
                require(history()[1] == closed and time.time() < until)
            except Exception:
                raise RuntimeError('ERP_SMS_FRONTEND_RECOVERY_HOLD') from None
            raise RuntimeError(f'ERP_SMS_FRONTEND_STOP_HOLD_{len(exited)}_EXITED') from None

    return stop, retained
