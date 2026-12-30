"""Observe original or independently recreated, never-started rollback readers."""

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
                     session['phase'] in ('MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED')))
        parent, held, host = os.getpid(), lock.check(), observer()
        original, database, armed = deepcopy((session, identity, pin))
        initial, _, (worker_hash, api_hash) = deepcopy(baseline)
        start = _nanos(started)
        fleet = deepcopy(returned['fleet']) if returned is not None else armed['fleet']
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
    require(phase in ('MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED')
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
    """Call the sole enrollment owner only for the original never-started pair."""
    phase = session['phase']
    require(phase in ('MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED'))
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
