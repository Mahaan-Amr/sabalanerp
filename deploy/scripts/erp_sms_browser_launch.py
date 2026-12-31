"""Original owner's ordered restart of the two retained browser containers."""

from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import time

from erp_native_release import RELEASE, ROOT, observer
from erp_release_operator import BASE, require
from erp_sms_checkpoint import _same_json
from erp_sms_drain import _FORMAT, _nanos
from erp_sms_lease import _private, _unique
from native_advisory import InheritedHost
from native_source import _docker


def _browser_starter(*, lock, session, pin, guard, performance, deadline):
    """Bind before the first launch. The pair census reads only committed lifetimes."""
    order = ('frontend', 'frontend-green')
    projection = _FORMAT[:-1] + """,{{if .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}},
{{json .HostConfig.AutoRemove}},{{json .HostConfig.RestartPolicy.Name}},
{{json (index .Config.Labels "io.sabalan.browser.build-id")}},{{json .HostConfig.NetworkMode}}]""".replace('\n', '')

    def check():
        require(os.getpid() == owner and lock.fd == 9 and lock.check() == held
                and time.monotonic() < deadline and _same_json(session, original) and _same_json(pin, armed))

    def history():
        host.trusted(journal)
        info = journal.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and stat.S_IMODE(info.st_mode) == 0o600
                and 0 < info.st_size <= 8 * 1024**2)
        with os.fdopen(os.open(journal, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
            raw = stream.read(info.st_size + 1)
            for item in (os.fstat(stream.fileno()), journal.lstat()):
                require(os.path.samestat(info, item) and item.st_size == len(raw) == info.st_size
                        and item.st_ctime_ns == info.st_ctime_ns and item.st_mtime_ns == info.st_mtime_ns)
        require(raw.endswith(b'\n'))
        prior = previous = closure = None
        for seq, line in enumerate(raw[:-1].split(b'\n'), 1):
            row = json.loads(line.decode('utf-8'), object_pairs_hook=_unique)
            unsigned, sep, tail = line.rpartition(b',"hash":')
            require(sep and re.fullmatch(rb'"[a-f0-9]{64}"}', tail)
                    and hashlib.sha256(unsigned + b'}').hexdigest() == row['hash']
                    and row['deploymentId'] == operation and type(row['sequence']) is int
                    and row['sequence'] == seq and row['previousHash'] == previous)
            if row['event'] == 'biometric-readers-drained':
                require(closure is None and row['phase'] == 'TRAFFIC_BLOCKED' and prior is not None
                        and prior['event'] == 'lease-heartbeat' and prior['phase'] == 'TRAFFIC_BLOCKED'
                        and row['details']['heartbeat'] == previous
                        and row['details']['inventorySha256'] == intent['inventorySha256']
                        and row['details']['rollbackInventory'] == intent['rollbackInventory'])
                closure = row['hash']
            previous, prior = row['hash'], row
        require(closure and prior['phase'] == 'RELEASE_STARTED' and prior['event'] == 'lease-heartbeat')
        return closure, (info.st_dev, info.st_ino, info.st_size, info.st_ctime_ns, info.st_mtime_ns)

    def evidence():
        return tuple(_private(host, path, mode, limit) for path, mode, limit in files)

    def local_evidence():
        check()
        require(_same_json(performance(), measured) and evidence() == saved)
        info = journal.lstat()
        require((info.st_dev, info.st_ino, info.st_size, info.st_ctime_ns, info.st_mtime_ns) == journal_pin)
        check()

    def current():
        check()
        require(guard() is None)
        local_evidence()

    def inspect(role, running):
        cid, image, old_birth, old_finish, old_count = stopped[role]
        check()
        require(deadline - time.monotonic() > 8)
        data = _docker('inspect', '--type=container', '--format', projection, cid)
        require(0 < len(data) <= 4096)
        row = json.loads(data)
        (actual, source, name, project, service, oneoff, status, pid, code, oom, active,
         restarting, paused, dead, error, birth, finish, count, health, auto, policy, build, network) = row
        require((actual, source, name, project, service, oneoff) ==
                (cid, image, '/sabalanerp-' + role + '-1', 'sabalanerp', role, 'False')
                and all(flag is False for flag in (oom, restarting, paused, dead, auto))
                and type(pid) is int and type(code) is int and code == 0 and type(count) is int
                and error == '' and policy == 'unless-stopped' and network == 'sabalanerp_app_network')
        if not running:
            require(status == 'exited' and active is False and pid == 0
                    and (birth, finish, count) == (old_birth, old_finish, old_count))
        else:
            require(status == 'running' and active is True and pid > 1 and count == 0
                    and lower[role] <= _nanos(birth) <= time.time_ns()
                    and finish in (old_finish, '0001-01-01T00:00:00Z') and health in ('starting', 'healthy'))
        check()
        return row[:18], health, build

    def snapshot(role):
        row, health, build = inspect(role, True)
        require(health == 'healthy' and build == builds[role])
        raw = _docker('inspect', '--type=container', '--format', _FORMAT, stopped[role][0])
        require(0 < len(raw) <= 4096 and _same_json(json.loads(raw), row))
        check()
        return raw

    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and callable(guard) and callable(performance)
                and Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0
                and 0 < deadline - time.monotonic() <= 900)
        owner, held = os.getpid(), lock.check()
        original, armed = deepcopy((session, pin))
        operation, fleet = original['deploymentId'], armed['fleet']
        require(original['phase'] == 'RELEASE_STARTED' and original['bootstrap'] is False
                and original['previousApplicationTopology'] == original['targetApplicationTopology'] == 'erp-only'
                and re.fullmatch(RELEASE, operation) and operation == 'deploy-' + original['releaseId']
                and len(fleet) == len({v['container'] for v in fleet.values()}) == 6
                and original['rollbackReleaseSet']['frontend'] == fleet['frontend']['image'])
        check()
        require(guard() is None)
        measured = deepcopy(performance())
        host = observer()
        reports = ROOT / 'reports/deploy'
        journal = reports / 'active-deployment.jsonl'
        files = ((reports / 'active-deployment-session.json', 0o600, 1024**2),
                 (reports / ('biometric-reader-drain-' + operation + '.json'), 0o400, 65536),
                 (reports / ('frontend-drain-' + operation + '.json'), 0o400, 16384),
                 (BASE / ('transport-hold-' + operation + '.json'), 0o400, 65536))
        saved = evidence()
        (active, _), (intent, intent_pin), (record, stamp), (hold, _) = saved
        closure, journal_pin = history()
        carriers = hold['transport']['carriers']
        require(_same_json(active, original) and hold['format'] == 'sabalan-incident-transport-hold/v1'
                and hold['operation'] == operation and hold['head'] == armed['release']['erpEdge']['head']
                and hold['originalEdge'] == fleet['erp-release-edge']['container']
                and hold['businessOutcome'] == 'UNKNOWN' and hold['retirementAllowed'] is False
                and hold['transport']['quiet'] is True and len(carriers) == 6
                and type(hold['holds']) is list and len(hold['holds']) == 5)
        stopped, jobs = {}, []
        for index, role in enumerate(order, 3):
            cid, image, birth, finish, count = carriers[index]
            require(re.fullmatch('[a-f0-9]{64}', cid) and re.fullmatch('sha256:[a-f0-9]{64}', image)
                    and (cid, image) == (fleet[role]['container'], fleet[role]['image'])
                    and type(count) is int and count >= 0 and 0 < _nanos(birth) < _nanos(finish) <= time.time_ns())
            stopped[role] = (cid, image, birth, finish, count)
            jobs.append(dict(service=role, container=cid, image=image, startedAt=birth, restartCount=count))
        expected = dict(deploymentId=operation, targetCommit=original['targetCommit'],
                        maintenanceSha256=original['maintenanceImages']['planSha256'],
                        readerClosure=closure, readerIntent=intent_pin[1].hex(), frontends=jobs)
        encoded = (json.dumps(expected, separators=(',', ':')) + '\n').encode()
        require(_same_json(record, expected) and stamp[1] == hashlib.sha256(encoded).digest())
        current()
        builds = {role: inspect(role, False)[2] for role in order}
        require(all(type(value) is str and value for value in builds.values())
                and builds[order[0]] != builds[order[1]])
        current()
        committed, lower = {}, {}
        attempted = failed = False
    except Exception:
        raise RuntimeError('ERP_SMS_BROWSER_BIND_HOLD') from None

    def observe_browsers(phase_cut=None):
        nonlocal failed, saved, journal_pin
        try:
            require(not failed and tuple(committed) == order[:len(committed)])
            if phase_cut is not None:
                passed, stamp, observed_journal = phase_cut
                require(attempted and tuple(committed) == order
                        and passed['phase'] in ('GATES_PASSED', 'TRAFFIC_OPENED')
                        and _same_json(passed, dict(original, phase=passed['phase']))
                        and observed_journal[:2] == journal_pin[:2] and observed_journal[2] > journal_pin[2])
                latest = evidence()
                require(_same_json(latest[0][0], passed) and latest[0][1] == stamp and latest[1:] == saved[1:])
                saved, journal_pin = latest, observed_journal
            # The paired SQL observer brackets this read-only census.
            # The start owner still calls current() around every action.
            local_evidence()
            observed = {role: snapshot(role) for role in committed}
            require(observed == committed)
            local_evidence()
            return observed
        except Exception:
            failed = True
            raise RuntimeError('ERP_SMS_BROWSER_OBSERVATION_HOLD') from None

    def start_browsers(live_pair):
        nonlocal attempted, failed
        try:
            require(not attempted and not failed and callable(live_pair))
            attempted = True
            for role in order:
                current()
                require(live_pair() is None and not failed)
                require(inspect(role, False)[2] == builds[role])
                current()
                cid = stopped[role][0]
                require(deadline - time.monotonic() > 8)
                lower[role] = time.time_ns()
                require(_docker('container', 'start', cid) == (cid + '\n').encode('ascii'))
                lifetime = None
                while True:
                    current()
                    row, health, build = inspect(role, True)
                    if lifetime is None:
                        lifetime = row
                    require(_same_json(lifetime, row) and build == builds[role])
                    if health == 'healthy':
                        break
                    time.sleep(1)
                raw = snapshot(role)
                require(_same_json(json.loads(raw), lifetime) and not failed)
                committed[role] = raw
                require(live_pair() is None and not failed)
                current()
        except Exception:
            failed = True
            raise RuntimeError('ERP_SMS_BROWSER_START_HOLD') from None

    return observe_browsers, start_browsers
