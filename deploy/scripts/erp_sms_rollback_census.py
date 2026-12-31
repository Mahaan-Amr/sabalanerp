"""Verify rollback readers, including independently authorized candidate stops."""

from copy import deepcopy
import hashlib
import json
from pathlib import Path
import stat
import os
import re
import time

from erp_native_release import ROOT, observer
from erp_release_operator import require
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_marker import _DIRECTORY, _checkpoint_marker
from erp_sms_drain import _FORMAT, _nanos, _retired_postgres
from erp_sms_drain_readback import _stopped_fleet
from erp_sms_lease import _private
from native_advisory import InheritedHost
from native_source import _docker


def _late_reader_history(*, host, root, database, baseline, slot, actors):
    """Verify original ACTIVE -> archived QUIESCENT -> observed ACTIVE -> QUIESCENT.

    Neither a tag nor an EXITED container authenticates a terminal. The owner
    supplies both live observations from the original lease, never the files.
    No Engine mutation or authority to stop a process is provided here.
    """
    from erp_sms_restored_surroundings import _prior_active
    from erp_sms_lease import _runtime_clients
    require(type(actors) is tuple and len(actors) == 2 and re.fullmatch('[a-f0-9]{64}', slot))
    _runtime_clients(actors)
    require(len(baseline) == len(set(baseline)) == 2
            and all(re.fullmatch('[a-f0-9]{64}', d) for d in baseline)
            and not set(baseline).intersection(v for _, v in actors))
    seen_ns, seen_pid, terminal_digests = set(), set(), []

    def read(directory, filename, digest, role):
        host.trusted(directory, True)
        host.trusted(directory / filename)
        claim, raw = host.owner.assert_closed(directory, filename)
        require(claim and claim['phase'] == 'QUIESCENT' and claim['role'] == role
                and raw == host.owner.encode(claim) and claim['format'] == 'sabalan-runtime-native/v1'
                and claim['databaseQuiet'] is True and claim['nativeReaped'] is True
                and type(claim['stoppedBySignal']) is bool
                and type(claim['nativeStatus']) is int and claim['nativeStatus'] == 0)
        active = _prior_active(host.owner, claim, digest)
        guardian = active['guardian']
        require(type(guardian['pid']) is int and guardian['pid'] == 1
                and re.fullmatch(r'pid:\[[1-9][0-9]*\]', guardian['pidNamespace'])
                and guardian['pidNamespace'] not in seen_pid and active['namespace'] not in seen_ns
                and re.fullmatch('[a-f0-9]{48}', active['instanceId'])
                and active['namespace'] == 'sabalan-rt-' + active['instanceId']
                and active['clusterIdentifier'] == database['systemIdentifier']
                and _same_json(active['initialDatabase'],dict(name='sabalanerp',oid=database['databaseOid'])))
        seen_ns.add(active['namespace'])
        seen_pid.add(guardian['pidNamespace'])
        if role == 'standalone':
            host.owner.verify_standalone(active, host=host.PG_SOCKET)
        return active, hashlib.sha256(raw).hexdigest()

    require(database['database'] == 'sabalanerp')
    locations = ((root, 'standalone'), (root / 'erp-api' / slot, 'erp-api'))
    for i, (directory, role) in enumerate(locations):
        namespace, digest = actors[i]
        active, result = read(directory, 'deployment-runtime-native.json', digest, role)
        prior_sha = active['previousSha256']
        require(namespace == active['namespace'] and re.fullmatch('[a-f0-9]{64}', prior_sha))
        previous, archived = read(directory / 'deployment-runtime-history', prior_sha + '.json', baseline[i], role)
        require(prior_sha == archived and set(active['guardian']) == set(previous['guardian'])
                and active['guardian']['bootId'] == previous['guardian']['bootId'])
        expected = dict(previous, guardian=active['guardian'], namespace=namespace, instanceId=active['instanceId'],
                        previousSha256=archived)
        if i:
            require(previous['workerSha256'] == baseline[0]
                    and hashlib.sha256(previous['buildId'].encode('ascii')).hexdigest() == slot
                    and previous['guardian']['bootId'] == worker['guardian']['bootId']
                    and previous['connection'] == worker['connection']
                    and previous['commandSha256'] == worker['commandSha256'])
            expected['workerSha256'] = actors[0][1]
        else:
            worker = active
        require(_same_json(active, expected))
        terminal_digests.append(result)
    return tuple(terminal_digests)


def _stop_authorized_readers(*, snapshot, lease, approve, signal, guard, deadline):
    """Single use by the original FD9 owner. Each cut gets a fresh decision.

    Stop the bounded browser set and retained API together, then obtain a new
    Worker-only authorization over the closed API. Never retry a lost reply.
    """
    approvals = set()
    terminal = {}

    def sample():
        guard()
        require(0 < deadline - time.monotonic() <= 900)
        observed = snapshot()
        guard()
        return observed

    before = sample()
    require(before['readers'][0][3] > 1 and before['readers'][1][3] > 1)
    for count, step in ((2, 'api'), (1, 'worker')):
        require(_same_json(sample(),before) and before['step'] == step)
        check = lease(count)
        check()
        digest = hashlib.sha256(json.dumps(before, separators=(',', ':'), allow_nan=False).encode('ascii')).hexdigest()
        approval = approve(digest)
        expires = approval['expiresAt']
        require(type(expires) is int and time.time_ns()//1_000_000 + 30000 < expires
                and _same_json(approval,dict(format='sabalan-candidate-stop-approval/v1',stopSha256=digest,
                    expiresAt=expires,decisionSha256=approval['decisionSha256'],operationId=approval['operationId'])))
        pair = [approval['operationId'],approval['decisionSha256']]
        require(len(set(pair)) == 2 and all(re.fullmatch('[a-f0-9]{64}', item) and item not in approvals for item in pair))
        approvals.update(pair)
        jobs = [('browsers', i) for i in (1,0) if before['browsers'][i][3] > 1] if count == 2 else []
        jobs.append(('readers',count-1))
        for group, index in jobs:
            require(_same_json(sample(),before))
            check()
            require(_same_json(sample(),before))
            row = before[group][index]
            require(row[3] > 1 and re.fullmatch('[a-f0-9]{64}',row[0]) and row[0] not in terminal)
            seconds = min(deadline-time.monotonic(), expires/1000-time.time()) - 5
            require(seconds > 8)
            lower = time.time_ns()
            signal(row[0], seconds)
            observed = sample()
            stop = observed[group][index]
            require(stop[3] == 0 and lower <= _nanos(stop[2]) <= time.time_ns()
                    and _nanos(row[1]) < _nanos(stop[2]) and time.time_ns()//1_000_000 < expires)
            expected = deepcopy(before)
            expected[group][index][2:4] = [stop[2],0]
            if group == 'readers':
                expected['step'] = 'worker' if index else 'closed'
            require(_same_json(observed,expected))
            terminal[row[0]] = stop[2]
            before = observed
    lease(0)()
    require(before['step'] == 'closed' and _same_json(sample(),before))
    return terminal


def _stop_candidate(*, lock, session, pin, host, baseline, ids, actors, browsers, identity,
                    advisory_pid, metadata, facts, guard, approve, deadline, return_report=None):
    """Invoke only for the pair authenticated by the retained runtime lease."""
    import subprocess
    from erp_native_release import ROOT
    from erp_sms_lease import _checkpoint_lease, _unique
    require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
            and os.geteuid() == os.getegid() == 0 and type(deadline) is float
            and session['phase'] in ('RELEASE_STARTED','GATES_PASSED') and session['bootstrap'] is False
            and (session['phase']=='GATES_PASSED') == (return_report is not None)
            and baseline[2][0] == pin['activeSha256'] and len(actors) == len(ids) == 2)
    owner, held = os.getpid(), lock.check()
    service, = (s for s in pin['fleet'] if s.startswith('backend-api-'))
    slot = pin['fleet'][service]['slot']
    require(service == 'backend-api-' + slot[:48] and re.fullmatch('[a-f0-9]{64}',slot))
    names = ('frontend','frontend-green')
    require(tuple(browsers) == names[:len(browsers)])
    wanted = {role:item['container'] for role,item in pin['fleet'].items()}
    require(set(wanted) == {*names,service,'backend','nginx','erp-release-edge'}
            and not set(ids).intersection(wanted.values()))
    wanted['backend'],wanted[service] = ids
    retired = _retired_postgres(session['rollbackReleaseSet']['postgres'])
    expected = sorted([*wanted.values(),retired[0]])
    require(len(set(expected)) == 7 and all(re.fullmatch('[a-f0-9]{64}',x) for x in expected))
    projection = (_FORMAT[:-1] + ',{{json .HostConfig.RestartPolicy}},{{json .Config.Image}},'
                  '{{json .HostConfig.AutoRemove}},{{json (index .Config "StopSignal")}}]')
    lower = time.time_ns()
    def inspect(role):
        cid = wanted[role]
        raw = _docker('inspect','--type=container','--format',projection,cid)
        require(0 < len(raw) <= 8192)
        row = json.loads(raw, object_pairs_hook=_unique)
        prior = baseline[0][role]
        image = session['controlImage'] if role == 'backend' else prior[1]
        require(len(row)==22 and row[:6] == [cid,image,*prior[2:6]] and row[4]==role)
        if role in ('nginx','erp-release-edge'):
            require(_same_json(row[:18],prior[:18]))
            return
        require(row[20] is False and row[21] in (None,'','SIGTERM','TERM','15')
                and _same_json(row[18],dict(Name='unless-stopped' if role in names else 'no',MaximumRetryCount=0))
                and (role in names or row[19] == image)
                and type(row[17]) is int and type(row[7]) is int and 0 < _nanos(row[15]) < lower)
        if role in names and role not in browsers:
            require(_same_json(row[6:15],['exited',0,0,False,False,False,False,False,''])
                    and row[15] == prior[15] and row[17] == prior[17] and _nanos(row[16]) < lower)
        else:
            require(_nanos(row[15]) > _nanos(prior[15]) and row[17] == 0)
            if role in names:
                bound = json.loads(browsers[role],object_pairs_hook=_unique)
                require(bound[15] == row[15] and (row[6] != 'running' or _same_json(row[:18],bound)))
            if row[6]=='running':
                require(row[7]>1 and _same_json(row[8:15],[0,False,True,False,False,False,''])
                        and (role in names or row[16] == '0001-01-01T00:00:00Z'))
            else:
                require(_same_json(row[6:15],['exited',0,0,False,False,False,False,False,''])
                        and _nanos(row[16])>=lower)
        return [cid,row[15],row[16],row[7]]
    def current():
        require(owner==os.getpid() and held==lock.check() and 0<deadline-time.monotonic()<=900)
        guard()
        require(owner==os.getpid() and held==lock.check() and 0<deadline-time.monotonic()<=900)

    def reader(index):
        role = ('backend',service)[index]
        row = inspect(role)
        cid,_,_,pid = row
        directory = _DIRECTORY if not index else _DIRECTORY/'erp-api'/slot
        marker = directory/'deployment-runtime-native.json'
        host.trusted(marker)
        if pid:
            claim,raw = host.owner.read_state(marker)
            require(raw == host.owner.encode(claim) and hashlib.sha256(raw).hexdigest()==actors[index][1]
                    and claim['phase']=='ACTIVE' and cid in Path(f'/proc/{pid}/cgroup').read_text())
            host.verify_guardian(pid,claim)
            host.verify_fd9(directory,pid,claim)
        else:
            from erp_sms_restored_surroundings import _prior_active
            stopped, raw = host.owner.assert_closed(directory)
            require(stopped and stopped['nativeReaped'] is True and stopped['databaseQuiet'] is True
                    and type(stopped['nativeStatus']) is int and stopped['nativeStatus']==0
                    and type(stopped['stoppedBySignal']) is bool and raw==host.owner.encode(stopped))
            claim = _prior_active(host.owner, stopped, actors[index][1])
            host.verify_old_namespace(directory)
        require(claim['namespace']==actors[index][0] and claim['clusterIdentifier']==identity['systemIdentifier']
                and claim['initialDatabase']==dict(name='sabalanerp',oid=identity['databaseOid']))
        if index:
            require(claim['role']=='erp-api' and claim['workerSha256']==actors[0][1])
        else:
            host.owner.verify_standalone(claim,host=host.PG_SOCKET)
        return [*row,actors[index][1]]

    def snapshot():
        observed = _docker('ps','--all','--quiet','--no-trunc','--filter',
                           'label=com.docker.compose.project=sabalanerp').decode('ascii').splitlines()
        require(sorted(observed)==expected and _retired_postgres(session['rollbackReleaseSet']['postgres'])==retired)
        for role in ('nginx','erp-release-edge'):
            inspect(role)
        readers=[reader(0),reader(1)]
        require(not readers[1][3] or readers[0][3])
        step='api' if readers[1][3] else 'worker' if readers[0][3] else 'closed'
        return dict(format='sabalan-candidate-stop/v1',deploymentId=session['deploymentId'],
                    targetCommit=session['targetCommit'],phase=session['phase'],step=step,readers=readers,
                    browsers=[inspect(n) for n in names])

    def lease(count):
        def observed(i):
            require(held==lock.check() and owner==os.getpid() and time.monotonic()<deadline and reader(i)[3]>1)
            return actors[i]
        opts = dict(pair=lambda:(observed(0),observed(1))) if count==2 else dict(worker=lambda:observed(0)) if count else {}
        current()
        check, document, *recorded = _checkpoint_lease(lock, session, identity, advisory_pid,
                                                       phase=session['phase'], return_report=return_report, **opts)
        require(_same_json(document,metadata) and recorded==facts)
        return check

    def shutdown(cid,seconds):
        require(owner==os.getpid() and held==lock.check() and deadline-time.monotonic()>seconds)
        result = subprocess.run(['/usr/bin/docker','--host=unix:///var/run/docker.sock','stop','--timeout','-1',cid],
            cwd=ROOT,stdin=subprocess.DEVNULL,capture_output=True,timeout=seconds,
            env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
        require(result.returncode==0 and not result.stderr and result.stdout==(cid+'\n').encode('ascii'))

    stops = _stop_authorized_readers(snapshot=snapshot,lease=lease,approve=approve,guard=current,
                                     signal=shutdown,deadline=deadline)
    return {name:[wanted[name],json.loads(raw)[15],stops[wanted[name]]] for name,raw in browsers.items()}


def _late_candidate_census(*, host, session, pin, baseline, database, ids, actors, guard, quiet, browser_stops=None):
    """Read a closed candidate only after both live identities were verified.

    The signed return owner must independently authorize vacating these exact
    carriers. This reader never sends a signal, removes a grant or uses the
    created-carrier census as proof that these processes did not run.
    """
    from erp_sms_lease import _unique
    require(session['phase'] in ('RELEASE_STARTED','GATES_PASSED') and session['bootstrap'] is False
            and session['previousApplicationTopology'] == session['targetApplicationTopology'] == 'erp-only'
            and baseline[2][0] == pin['activeSha256'] and type(ids) is tuple and len(set(ids)) == len(ids) == 2
            and not set(ids).intersection(row['container'] for row in pin['fleet'].values())
            and all(re.fullmatch('[a-f0-9]{64}', cid) for cid in ids))
    role, = [name for name in pin['fleet'] if name.startswith('backend-api-')]
    slot = pin['fleet'][role]['slot']
    require(role == 'backend-api-' + slot[:48] and pin['fleet']['backend']['image']
            == session['rollbackReleaseSet']['backend'] != session['controlImage'])
    wanted = {name:row['container'] for name, row in pin['fleet'].items()}
    wanted.update(backend=ids[0])
    wanted[role] = ids[1]
    require(set(wanted) == {'backend',role,'frontend','frontend-green','nginx','erp-release-edge'})
    retired = _retired_postgres(session['rollbackReleaseSet']['postgres'])
    expected = sorted([*wanted.values(),retired[0]])
    require(len(set(expected)) == 7)
    projection = _FORMAT[:-1] + ',{{json .HostConfig.RestartPolicy}},{{json .Config.Image}}]'

    def claims():
        guard()
        host.owner.assert_api_fleet_closed(_DIRECTORY)
        digests = _late_reader_history(host=host,root=_DIRECTORY,database=database,
            baseline=baseline[2],slot=slot,actors=actors)
        quiet()
        guard()
        return digests

    def census():
        terminal = claims()
        observed = _docker('ps','--all','--quiet','--no-trunc','--filter',
                           'label=com.docker.compose.project=sabalanerp').decode('ascii').splitlines()
        require(sorted(observed) == expected and _retired_postgres(session['rollbackReleaseSet']['postgres']) == retired)
        readers = []
        for name, cid in wanted.items():
            raw = _docker('inspect','--type=container','--format',projection,cid)
            require(0 < len(raw) <= 8192)
            row = json.loads(raw,object_pairs_hook=_unique)
            old = baseline[0][name]
            require(len(row) == 20 and row[0] == cid and row[2:6] == old[2:6]
                    and row[3:6] == ['sabalanerp',name,'False'])
            if name in ('nginx','erp-release-edge'):
                require(_same_json(row[:18],old[:18]))
                continue
            require(_same_json(row[6:15],['exited',0,0,False,False,False,False,False,''])
                    and 0 < _nanos(row[15]) < _nanos(row[16]) <= time.time_ns())
            if name in ('frontend','frontend-green'):
                require(row[1] == old[1])
                if browser_stops and name in browser_stops:
                    require([cid,row[15],row[16]] == browser_stops[name] and _nanos(row[15]) > _nanos(old[15])
                            and type(row[17]) is int and row[17]==0)
                else:
                    require(row[15] == old[15] and _same_json(row[17],old[17]))
                continue
            image = session['controlImage'] if name == 'backend' else old[1]
            require(row[1] == row[19] == image and _nanos(row[15]) > _nanos(old[15])
                    and _same_json(row[17:19],[0,dict(Name='no',MaximumRetryCount=0)]))
            readers.append((cid,row[15],row[16]))
        require(claims() == terminal)
        return terminal, tuple(sorted(readers))

    before = census()

    def recheck():
        require(census() == before)
        return list(ids)

    return recheck, claims, before[0]


def _rollback_census(*, lock, guard, session, identity, pin, baseline, started, deadline, returned=None):
    """Borrow before_signal() and facts[0] from the original owner.

    Bind before _rollback_lease. Call the returned
    observation once after that lease's transition readback. The owner
    separately checks the journal, SQL quiet and public maintenance.
    """
    error = 'ERP_SMS_ROLLBACK_CENSUS_HOLD'

    def check():
        require(os.getpid() == parent and lock.check() == held and time.monotonic() < deadline
                and _same_json(session, original) and identity == database and pin == armed
                and guard() is None and lock.check() == held and time.monotonic() < deadline)

    def inventory():
        check()
        compare_inventory(expected)
        check()

    def compare_inventory(allowed):
        # _stopped_fleet pins all six observations, but its ps filter only
        # covers running containers. Reject extra created or exited readers too.
        ids = _docker('ps', '--all', '--quiet', '--no-trunc', '--filter',
                      'label=com.docker.compose.project=sabalanerp').decode('ascii').splitlines()
        require(sorted(ids) == allowed and _retired_postgres(postgres) == retired)
        for role, item in fleet.items():
            raw = _docker('inspect', '--type=container', '--format', _FORMAT, item['container'])
            require(0 < len(raw) <= 4096)
            row = json.loads(raw)
            prior = initial[role]
            if role in browser_stops:
                require(late and role in ('frontend','frontend-green') and len(row)==18
                        and _same_json(row[:6],prior[:6]) and row[0]==item['container']
                        and _same_json(row[6:15],['exited',0,0,False,False,False,False,False,''])
                        and [row[0],row[15],row[16]]==browser_stops[role]
                        and start < _nanos(row[15]) < _nanos(row[16]) <= time.time_ns()
                        and type(row[17]) is int and row[17]==0)
                continue
            if returned is not None and role in ('backend', api):
                from erp_sms_restored_surroundings import _returned_row
                created = _returned_row(item, prior)
                if created is not None:
                    require(_same_json(row, created))
                    continue
                require(role == 'backend' and row[16] == item['exitedAt']
                        and _same_json(row[6:15], ['exited',0,0,False,False,False,False,False,'']))
            require(len(row) == 18 and row[0] == item['container'] and row[1] == item['image']
                    and row[4] == role and _same_json(row[:6], prior[:6])
                    and row[15] == prior[15] and row[17] == prior[17])
            if role in ('nginx', 'erp-release-edge'):
                require(_same_json(row, prior[:18]))
            else:
                require(row[6] == 'exited' and row[10] is False and row[7] == row[8] == 0
                        and 0 < _nanos(row[15]) <= start <= _nanos(row[16]) <= time.time_ns())
        host.owner.assert_api_fleet_closed(_DIRECTORY)
        # The API's Worker reference alone cannot identify the drained API.
        if late is not None:
            actors, terminals = late
            require(_late_reader_history(host=host,root=_DIRECTORY,database=database,
                baseline=(worker_hash,api_hash),slot=slot,actors=tuple(map(tuple,actors))) == tuple(terminals))
            return
        for directory, digest in ((_DIRECTORY, worker_hash), (_DIRECTORY / 'erp-api' / slot, api_hash)):
            claim, raw = host.owner.assert_closed(directory)
            require(claim and claim['activeClaimSha256'] == digest and host.owner.encode(claim) == raw
                    and claim['initialDatabase']['oid'] == database['databaseOid']
                    and claim['clusterIdentifier'] == database['systemIdentifier']
                    and type(claim['nativeStatus']) is int and claim['nativeStatus'] == 0)
            if returned is not None:
                from erp_sms_restored_surroundings import _prior_active
                prior = _prior_active(host.owner, claim, digest)
                if directory == _DIRECTORY:
                    host.owner.verify_standalone(prior, host=host.PG_SOCKET)
                else:
                    require(prior['role'] == 'erp-api' and prior['workerSha256'] == worker_hash)

    def returned_state():
        from erp_sms_checkpoint_marker import _TARGET, _VOLUME
        stamp = _private(host, _DIRECTORY / 'deployment-maintenance.json', 0o600, 8192)[1]
        rows = []
        for role in ('backend', api):
            item = fleet[role]
            projection = _FORMAT[:-1] + ',{{json .Mounts}},{{json .HostConfig.RestartPolicy}},{{json .Config.Image}}]'
            raw = _docker('inspect', '--type=container', '--format', projection, item['container'])
            require(0 < len(raw) <= 65536)
            row = json.loads(raw)
            created = 'returnedRow' in item
            allowed = ('no',) if created else ('no', 'unless-stopped')
            require(len(row) == 21 and (created or role == 'backend') and row[20] == item['image']
                    and any(_same_json(row[19], {'Name':name, 'MaximumRetryCount':0}) for name in allowed))
            if created:
                require(_same_json(row[:18], item['returnedRow']))
            else:
                require(row[0] == item['container'] and row[16] == item['exitedAt'] and row[6] == 'exited')
            main, = [mount for mount in row[18] if mount['Destination'] == _TARGET or mount.get('Name') == _VOLUME]
            require(main['Type'] == 'volume' and main['Destination'] == _TARGET and main['Name'] == _VOLUME
                    and main['Source'] == str(_DIRECTORY) and main['RW'] is (role == 'backend')
                    and not any((mount['Destination'] + '/').startswith('/run/sabalan-biometric-registry/')
                                for mount in row[18]))
            rows.append(raw)
        return stamp, rows

    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and callable(guard)
                and type(deadline) is float and 0 < deadline - time.monotonic() <= 900
                and (session['phase'] == 'MUTATION_STARTED' if returned is None else
                     session['phase'] in ('MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED', 'GATES_PASSED')))
        parent, held, host = os.getpid(), lock.check(), observer()
        original, database, armed = deepcopy((session, identity, pin))
        initial, _, (worker_hash, api_hash) = deepcopy(baseline)
        start = _nanos(started)
        require('closedCandidate' not in armed)
        late = deepcopy(returned.get('closedCandidate')) if returned is not None else None
        browser_stops = deepcopy(returned.get('closedBrowsers',{})) if returned is not None else {}
        require(not browser_stops or (late and set(browser_stops) <= {'frontend','frontend-green'}))
        fleet = deepcopy(returned['fleet']) if returned is not None else armed['fleet']
        if session['phase']=='GATES_PASSED':
            require(late and set(browser_stops)=={'frontend','frontend-green'})
        if late is not None:
            require(session['phase'] in ('RELEASE_STARTED','GATES_PASSED')
                    and sum('returnedRow' in r for r in fleet.values()) == 2)
        fixed = {'backend', 'frontend', 'frontend-green', 'nginx', 'erp-release-edge'}
        api, = set(fleet) - fixed
        slot = fleet[api]['slot']
        require(fixed <= set(fleet) == set(initial) and re.fullmatch('[a-f0-9]{64}', slot)
                and api == 'backend-api-' + slot[:48] and worker_hash == armed['activeSha256']
                and worker_hash != api_hash and re.fullmatch('[a-f0-9]{64}', api_hash))
        check()
        if returned is None:
            marker = _checkpoint_marker(lock=lock, session=session, pin=pin, phase='MUTATION_STARTED')
            stopped = _stopped_fleet(lock=lock, blocked=session, identity=identity, pin=pin,
                                     started=started, phase='MUTATION_STARTED')
        else:
            pinned = returned_state()

            def stopped():
                require(returned_state() == pinned)
                compare_inventory(expected)

            def marker():
                stopped()
                host.probe_ingress(True)
        postgres = original['rollbackReleaseSet']['postgres']
        retired = _retired_postgres(postgres)
        expected = sorted([retired[0], *(item['container'] for item in fleet.values())])
        require(len(set(expected)) == 7)
        inventory()
        marker()
        stopped()
        check()
        used = False
    except Exception:
        raise RuntimeError(error) from None

    def readback():
        nonlocal used
        try:
            require(not used)
            used = True
            check()
            # The old marker callback also pins the old session inode. Only
            # reuse the fleet witness, which pins the marker independently.
            active = ROOT / 'reports/deploy/active-deployment-session.json'
            current, stamp = _private(host, active, 0o600, 1024**2)
            require(_same_json(current, dict(original, phase='ROLLBACK_STARTED')))
            stopped()
            inventory()
            host.probe_ingress(True)
            stopped()
            require(_private(host, active, 0o600, 1024**2)[1] == stamp)
            check()

            def closed():
                # No access to the application DB while its pin is changing.
                # The exchange owner checks SQL and the original holder.
                require(os.getpid() == parent and lock.check() == held and time.monotonic() < deadline)
                stopped()
                ids = _docker('ps', '--all', '--quiet', '--no-trunc', '--filter',
                              'label=com.docker.compose.project=sabalanerp').decode('ascii').splitlines()
                require(sorted(ids) == expected and _retired_postgres(postgres) == retired)
                host.probe_ingress(True)
                stopped()
                require(_private(host, active, 0o600, 1024**2)[1] == stamp
                        and lock.check() == held and time.monotonic() < deadline)

            marker_path = _DIRECTORY / 'deployment-maintenance.json'
            marker_stamp = _private(host, marker_path, 0o600, 8192)[1]

            def during_exchange(cid):
                # The caller independently authenticates the live control child
                # before and after this census. Never use the changing DB here.
                require(re.fullmatch('[a-f0-9]{64}', cid) and cid not in expected)
                require(os.getpid() == parent and lock.check() == held and time.monotonic() < deadline)
                compare_inventory(sorted([*expected, cid]))
                if returned is not None:
                    require(returned_state() == pinned)
                host.probe_ingress(True)
                require(_private(host, marker_path, 0o600, 8192)[1] == marker_stamp
                        and _private(host, active, 0o600, 1024**2)[1] == stamp
                        and lock.check() == held and time.monotonic() < deadline)

            closed()
            return closed, during_exchange
        except Exception:
            raise RuntimeError(error) from None

    def verify():
        inventory()
        marker()
        stopped()
        check()

    readback.verify = verify
    return readback


def _returned_carriers(session, pin, reply, suffix, staged, inventory, reference):
    """Bind the owner-only result to the exact appended journal and original images."""
    phase = session['phase']
    require(phase in ('MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED', 'GATES_PASSED')
            and len(suffix) == 4 and all(event['phase'] == phase for event in suffix)
            and [event['event'] for event in suffix] == [
                'biometric-enrolled-return-prepared', 'biometric-enrolled-reader-created',
                'biometric-enrolled-reader-created', 'biometric-enrolled-return-completed'])
    prepared, worker, api, completed = suffix
    decision = prepared['details']['decisionSha256']
    common = dict(inventorySha256=inventory, recoveryReference=reference, decisionSha256=decision)
    require(all(re.fullmatch('[a-f0-9]{64}', value) for value in (*common.values(), completed['hash']))
            and _same_json(prepared['details'], dict(common, stagedIds=staged)))
    items = reply['carriers']
    require(type(items) is list and len(items) == 2 and _same_json(reply, dict(
        format='sabalan-enrolled-rollback-carriers/v1', deploymentId=session['deploymentId'],
        releaseId=session['releaseId'], targetCommit=session['targetCommit'], phase=phase,
        inventorySha256=inventory, recoveryReference=reference, journalAnchor=completed['hash'], carriers=items)))
    runtime = deepcopy(pin)
    fleet = runtime['fleet']
    service, = (name for name in fleet if name.startswith('backend-api-'))
    require(service == 'backend-api-' + fleet[service]['slot'][:48]
            and fleet['backend']['image'] == session['rollbackReleaseSet']['backend'] != session['controlImage'])
    used = {value['container'] for value in fleet.values()}
    require(len(staged) == len(set(staged)) == 2 and not used.intersection(staged))
    used.update(staged)
    created = []
    zero = '0001-01-01T00:00:00Z'
    for role, event, item in zip(('backend', service), (worker, api), items, strict=True):
        prior, cid = fleet[role], item['id']
        require(re.fullmatch('[a-f0-9]{64}', cid) and cid not in used
                and re.fullmatch('sha256:[a-f0-9]{64}', prior['image']))
        data = dict(service=role, originalId=prior['container'], id=cid, image=prior['image'])
        row = [cid, prior['image'], '/sabalanerp-' + role + '-1', 'sabalanerp', role, 'False', 'created',
               0, 0, False, False, False, False, False, '', zero, zero, 0]
        require(_same_json(event['details'], data) and _same_json(item, dict(data, row=row)))
        prior.update(container=cid, returnedRow=row, originalId=data['originalId'])
        created.append(cid)
        used.add(cid)
    require(_same_json(completed['details'], dict(common, createdIds=created)))
    return runtime


def _return_enrolled(*, session, pin, history, pair, seal, initialized, dispatch, quiet, guard):
    """Submit only the independently observed, fully inactive pair for return."""
    phase = session['phase']
    require(phase in ('MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED', 'GATES_PASSED'))
    guard()
    quiet()
    staged = pair()
    require(type(staged) is list and len(set(staged)) == len(staged) == 2
            and all(re.fullmatch('[a-f0-9]{64}', value) for value in staged))
    inventory, reference, operation, accept = history.enrolled(phase)
    pinned = seal()
    require(pinned == initialized)
    (pointer, _), (prepared, _) = pinned
    require(_same_json(pointer, dict(generation=1, recoveryReference=reference))
            and prepared['operationId'] == operation and prepared['reference'] == reference)

    def verify():
        require(seal() == pinned)

    guard()
    require(pair() == staged)
    quiet()
    verify()
    result = dispatch()
    verify()
    quiet()
    guard()
    suffix, check = accept()
    runtime = _returned_carriers(session, pin, result, suffix, staged, inventory, reference)
    check(phase)
    return runtime, verify, check


def _early_files(host, session):
    """Pin only an uninitialized installation. No file removal or retry."""
    from erp_release_operator import ENV_FILE
    import native_checkpoint as archive
    reports = ROOT / 'reports/deploy'
    host.trusted(reports, True)
    names = os.listdir(reports)
    require(not any(name.startswith(('protected-configuration.current.json','biometric-registry.prepared.json'))
                    for name in names) and not os.path.lexists(ROOT / '.deploy-state/biometric-configuration.json'))
    parent = Path('/var/lib/sabalanerp')
    host.trusted(parent, True)
    host.trusted(ENV_FILE)
    env = host.file_digest(ENV_FILE)
    settings = ENV_FILE.read_text().splitlines()
    backup, = [line.partition('=')[2] for line in settings if line.startswith('DEPLOYMENT_BACKUP_HOST=')]
    require(re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9.-]*', backup) and host.file_digest(ENV_FILE) == env
            and [line for line in settings if line.startswith('DEPLOYMENT_REMOTE_MOUNT_HOST=')]
            == ['DEPLOYMENT_REMOTE_MOUNT_HOST=' + str(archive._REMOTE)])
    del settings
    mount = archive._mount(backup, archive._REMOTE)
    remote = archive._REMOTE.lstat()
    require(stat.S_ISDIR(remote.st_mode) and stat.S_IMODE(remote.st_mode) == 0o700 and remote.st_uid == 997
            and archive._REMOTE.resolve(strict=True) == archive._REMOTE)

    def empty(path, independent=False):
        try:
            info = path.lstat()
        except FileNotFoundError:
            return None
        require(stat.S_ISDIR(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o700 and
                info.st_uid == (997 if independent else 0) and (info.st_dev == remote.st_dev) == independent
                and path.resolve(strict=True) == path and not os.listdir(path)
                and archive._identity(path.lstat()) == archive._identity(info))
        if independent:
            require(archive._mount(backup, path) == mount)
        return archive._identity(info)

    roots = (empty(reports/'biometric-registry'), empty(parent/'biometric-checkpoints'),
             empty(archive._REMOTE/'biometric-registry',True))
    registry = empty(parent/'biometric-registry')
    stem = 'reader-stage-'+session['deploymentId']+'-'
    steps = (0,1,'created-0',2,3,'created-1')
    stages = sorted(name for name in names if name.startswith(stem))
    require(2 <= len(stages) <= len(steps) and stages == sorted(stem+str(step)+'.json' for step in steps[:len(stages)]))
    records = []
    for step in steps[:len(stages)]:
        row, stamp = _private(host,reports/(stem+str(step)+'.json'),0o400,4096)
        require(stamp[1] == hashlib.sha256(json.dumps(row,separators=(',',':')).encode()+b'\n').digest())
        records.append((row,stamp))
    require(archive._mount(backup,archive._REMOTE) == mount and host.file_digest(ENV_FILE) == env)
    return registry, (records,roots,env,mount,remote.st_dev,remote.st_ino)


def _early_facts(session, pin, baseline, inventory, files):
    """Read the exact API-first prefix, including any gap or original exited peer."""
    from erp_sms_pre_stage_history import _hash
    records = files[0]
    worker, api = inventory['carriers']
    fleet = pin['fleet']
    previous = {item['container'] for item in fleet.values()}
    require(len(previous) == len(fleet) == 6 and worker['service'] == 'backend'
            and api['service'] == 'backend-api-'+fleet[api['service']]['slot'][:48])
    expected = previous - {worker['id'],api['id']}
    retired = _retired_postgres(session['rollbackReleaseSet']['postgres'])[0]
    expected.add(retired)
    require(len(expected) == 5)
    reference, decision = records[0][0]['workerReference'], records[0][0]['decision']
    require(all(re.fullmatch('[a-f0-9]{64}',x) for x in (reference,decision)))
    facts = []
    for i, old in enumerate((api,worker)):
        service, image, original = old['service'],old['image'],old['id']
        require(fleet[service]['container'] == original and fleet[service]['image'] == image)
        first = baseline[0][service]
        require(first[:2] == [original,image] and first[4] == service
                and old['lifetimeSha256'] == _hash([first[15],first[17]]))
        observed = original
        part = records[3*i:3*i+3]
        for offset, (record, _) in enumerate(part):
            step = 2*i+offset if offset<2 else 'created-'+str(i)
            if offset == 2:
                observed = record['id']
                require(re.fullmatch('[a-f0-9]{64}',observed) and observed not in previous)
            require(_same_json(record,dict(deploymentId=session['deploymentId'],inventory=_hash(inventory),
                workerReference=reference,decision=decision,step=step,service=service,id=observed)))
        if len(part) == 2:
            continue
        require(observed not in expected)
        expected.add(observed)
        raw = _docker('inspect','--type=container','--format',_FORMAT,observed)
        require(0 < len(raw) <= 4096)
        row = json.loads(raw)
        created = len(part) == 3
        require(len(row) == 18)
        if created:
            zero = '0001-01-01T00:00:00Z'
            require(_same_json(row,[observed,*first[1:6],'created',0,0,False,False,False,False,False,'',zero,zero,0]))
        else:
            require(service == 'backend' and _nanos(first[15]) < _nanos(row[16]) <= time.time_ns()
                    and _same_json(row,[*first[:6],'exited',0,0,False,False,False,False,False,'',first[15],row[16],first[17]]))
        facts.append([service,observed,created,row[16]])
    actual = _docker('ps','--all','--quiet','--no-trunc','--filter',
                     'label=com.docker.compose.project=sabalanerp').decode('ascii').splitlines()
    require(sorted(actual) == sorted(expected))
    return sorted(facts), reference


def _early_carriers(session,pin,reply,suffix,inventory,facts,reference):
    from erp_sms_pre_stage_history import _hash
    prior = suffix[0]['details']['prior']
    carriers = reply['carriers']
    require(session['phase'] == 'MUTATION_STARTED' and prior['reference'] == reference
            and _same_json(sorted(prior['facts']),facts) and type(carriers) is list
            and 1 <= len(carriers) == len(suffix)-1 <= 2
            and _same_json(reply,dict(format='sabalan-early-rollback-carriers/v1',
                deploymentId=session['deploymentId'],releaseId=session['releaseId'],targetCommit=session['targetCommit'],
                phase=session['phase'],inventorySha256=_hash(inventory),workerReference=reference,
                journalAnchor=suffix[-1]['hash'],carriers=carriers)))
    runtime = deepcopy(pin)
    fleet = runtime['fleet']
    worker, api = inventory['carriers']
    require(worker['service'] == 'backend' and worker['image'] == session['rollbackReleaseSet']['backend']
            != session['controlImage'] and api['service'] == 'backend-api-'+fleet[api['service']]['slot'][:48])
    used = {info['container'] for info in fleet.values()} | {item[1] for item in facts}
    for old in (worker,api):
        service = old['service']
        require(fleet[service]['container'] == old['id'] and fleet[service]['image'] == old['image'])
    if len(carriers) == 1:
        require(facts[0][:3] == ['backend',worker['id'],False])
        fleet['backend']['exitedAt'] = facts[0][3]
    zero = '0001-01-01T00:00:00Z'
    for old,entry,event in zip(inventory['carriers'][-len(carriers):],carriers,suffix[1:],strict=True):
        role, cid, image = old['service'],entry['id'],old['image']
        row = [cid,image,'/sabalanerp-'+role+'-1','sabalanerp',role,'False','created',
               0,0,False,False,False,False,False,'',zero,zero,0]
        details = event['details']
        require(re.fullmatch('[a-f0-9]{64}',cid) and cid not in used
                and (details['service'],details['previousId'],details['id']) == (role,old['id'],cid)
                and _same_json(entry,dict(service=role,id=cid,originalId=old['id'],image=image,row=row)))
        fleet[role].update(container=cid,returnedRow=row,originalId=old['id'])
        used.add(cid)
    return runtime


def _return_early(*, session,pin,host,history,renew,dispatch,quiet,guard,witness,baseline):
    require(session['phase'] == 'MUTATION_STARTED')
    guard()
    witness()
    quiet()
    registry, files = _early_files(host,session)

    def before():
        guard()
        witness()
        quiet()
        require(_early_files(host,session) == (registry,files))

    def refresh():
        before()
        require(renew() is True)
        before()
        return True

    inventory, accept = history.early(refresh)
    before()
    facts, reference = _early_facts(session,pin,baseline,inventory,files)
    before()
    require(_early_facts(session,pin,baseline,inventory,files) == (facts,reference))
    guard()
    quiet()
    reply = dispatch()

    def absent():
        require(_early_files(host,session) == (None,files))

    guard()
    quiet()
    absent()
    suffix, check = accept()
    runtime = _early_carriers(session,pin,reply,suffix,inventory,facts,reference)
    check(session['phase'])
    absent()
    return runtime, absent, check
