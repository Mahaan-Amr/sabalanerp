"""Observe the six original carriers under FD9. No stop or release authority."""
from copy import deepcopy
import hashlib
from ipaddress import IPv4Interface
import json
import os
from pathlib import Path
import re
import time

from erp_native_release import RELEASE, ROOT, STATE, observer
from erp_release_operator import require
from erp_sms_acquired_readback import _verify_early_lease
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_marker import _DIRECTORY
from erp_sms_drain import _FORMAT, _held, _nanos
from erp_sms_lease import _private, _unique
from erp_sms_maintenance_marker import _active_marker
from native_advisory import InheritedHost
from native_source import _docker


def _stop_inventory(*, lock, operation, identity, pin):
    """Bind the first armed_hold pin before prepare. Call the returned reader
    under the same owner after block_traffic, immediately before the first
    signal. The returned baseline stays private to this owner.
    """
    def guard():
        require(os.getpid() == owner and lock.check() == held and _same_json(pin, armed) and _same_json(identity, database))

    def inspect(*args):
        raw = _docker(*args)
        require(0 < len(raw) <= 1024**2)
        return json.loads(raw, object_pairs_hook=_unique)

    def snapshot():
        guard()
        ids = _docker('ps', '--no-trunc', '-q', '--filter',
                      'label=com.docker.compose.project=sabalanerp').decode('ascii').split()
        require(sorted(ids) == sorted(item['container'] for item in fleet.values()))
        observed = {}
        networks = {}
        for name, members in ((app, set(fleet)), (ingress, gateways)):
            net_id, internal, endpoints = inspect('network', 'inspect', '--format',
                '[{{json .Id}},{{json .Internal}},{{json .Containers}}]', name)
            require(re.fullmatch(digest, net_id) and (name != ingress or internal is True)
                    and set(endpoints) == {fleet[role]['container'] for role in members})
            networks[name] = net_id, internal, endpoints
        require(networks[app][0] != networks[ingress][0])
        for role, item in sorted(fleet.items()):
            row = inspect('inspect', '--type=container', '--format', projection, item['container'])
            (cid, image, name, project, service, oneoff, status, pid, code, oom, running, restarting,
             paused, dead, error, birth, finish, restarts, health, build, commit, links) = row
            require((cid, image, name, project, service, oneoff) ==
                    (item['container'], item['image'], '/sabalanerp-' + role + '-1', 'sabalanerp', role, 'False')
                    and status == 'running' and running is True and type(pid) is int and pid > 1
                    and health == 'healthy' and error == '' and type(restarts) is int and restarts >= 0
                    and all(flag is False for flag in (oom, restarting, paused, dead))
                    and 0 < _nanos(birth) <= time.time_ns())
            require(set(links) == ({app, ingress} if role in gateways else {app}))
            for network, link in links.items():
                net_id, _, endpoints = networks[network]
                endpoint = endpoints[cid]
                require(link['NetworkID'] == net_id and re.fullmatch(digest, link['EndpointID'])
                        and link['EndpointID'] == endpoint['EndpointID'] and endpoint['Name'] == name[1:]
                        and link['IPAddress'] == str(IPv4Interface(endpoint['IPv4Address']).ip))
            if role == api:
                require(api in links[app]['Aliases'] and re.fullmatch('[a-z][a-z0-9_-]{7,95}', build)
                        and hashlib.sha256(build.encode('ascii')).hexdigest() == slot)
            observed[role] = row

        edge_ip = observed['erp-release-edge'][-1][app]['IPAddress']
        claims = []
        for role, directory in (('backend', _DIRECTORY), (api, _DIRECTORY / 'erp-api' / slot)):
            host.trusted(directory, True)
            file = directory / 'deployment-runtime-native.json'
            host.trusted(file)
            claim, raw = host.owner.read_state(file)
            require(raw == host.owner.encode(claim) and claim['phase'] == 'ACTIVE'
                    and claim['format'] == 'sabalan-runtime-native/v1' and claim['guardian']['pid'] == 1
                    and claim['clusterIdentifier'] == database['systemIdentifier']
                    and claim['initialDatabase'] == dict(name='sabalanerp', oid=database['databaseOid'])
                    and claim['connection'] == dict(host=host.PG_SOCKET, port=5432, user='sabalan_application_runtime'))
            claim_hash = hashlib.sha256(raw).hexdigest()
            if role == 'backend':
                host.owner.verify_standalone(claim, host=host.PG_SOCKET)
                require(claim_hash == armed['activeSha256'] and observed[role][-2] == release['commit'])
            else:
                require(claim['role'] == 'erp-api' and claim['workerSha256'] == armed['activeSha256']
                        and claim['edgeAddress'] == edge_ip and re.fullmatch('[a-f0-9]{40}', claim['commit'])
                        and claim['buildId'] == observed[api][-3] == observed['frontend-green'][-3]
                        and claim['commit'] == observed[api][-2] == observed['frontend-green'][-2])
            pid = observed[role][7]
            if role == api:
                require(fleet[role]['container'] in Path(f'/proc/{pid}/cgroup').read_text())
            host.verify_guardian(pid, claim)
            host.verify_fd9(directory, pid, claim)
            claims.append(claim_hash)
        guard()
        live = _docker('ps', '--no-trunc', '-q', '--filter',
                       'label=com.docker.compose.project=sabalanerp').decode('ascii').split()
        require(sorted(live) == sorted(ids))
        guard()
        return observed, networks, claims

    def available():
        # Check the immutable images on both sides of Maintenance entry.
        # A running task alone does not establish local rollback availability.
        guard()
        actual = _docker('image', 'inspect', '--format', '{{.Id}}', *images).decode('ascii').splitlines()
        require(actual == images)
        guard()

    def hold():
        guard()
        source = dict(oid=database['databaseOid'], systemIdentifier=database['systemIdentifier'])
        require(_held(host, release, operation, fleet['backend']['image'], source) == release['buyerSmsReviewSha256'])

    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
                and os.geteuid() == os.getegid() == 0 and re.fullmatch(RELEASE, operation))
        owner, held = os.getpid(), lock.check()
        armed, database = deepcopy((pin, identity))
        fleet, release = armed['fleet'], armed['release']
        digest = '[a-f0-9]{64}'
        app, ingress = 'sabalanerp_app_network', 'sabalanerp_erp_edge_ingress'
        gateways = {'nginx', 'erp-release-edge'}
        fixed = gateways | {'backend', 'frontend', 'frontend-green'}
        api, = set(fleet) - fixed
        slot = fleet[api]['slot']
        require(fixed <= set(fleet) and re.fullmatch(digest, slot) and api == 'backend-api-' + slot[:48]
                and re.fullmatch(digest, release['erpEdge']['head'])
                and release['native']['postgres'] == {k: v for k, v in database.items() if k != 'pid'})
        for item in fleet.values():
            require(re.fullmatch(digest, item['container']) and re.fullmatch('sha256:' + digest, item['image']))
        services = sorted(fleet)
        ids = [fleet[role]['container'] for role in services]
        require(len(set(ids)) == len(ids))
        # Separate services may legitimately share an immutable image.
        images = sorted({item['image'] for item in fleet.values()})
        # Project only immutable labels, lifecycle and endpoints, never Config.Env.
        projection = (_FORMAT[:-1] + ',{{json .State.Health.Status}},'
                      '{{json (index .Config.Labels "io.sabalan.browser.build-id")}},'
                      '{{json (index .Config.Labels "io.sabalan.performance.source-commit")}},'
                      '{{json .NetworkSettings.Networks}}]')
        host = observer()
        hold()
        baseline = snapshot()
        available()
        require(snapshot() == baseline)
        used = False
    except Exception:
        raise RuntimeError('ERP_SMS_STOP_INVENTORY_HOLD') from None

    def recheck(*, blocked, advisory_pid):
        nonlocal used
        try:
            require(not used)
            used = True
            guard()
            require(blocked['phase'] == 'TRAFFIC_BLOCKED' and blocked['deploymentId'] == operation
                    and blocked['releaseId'] == operation[7:] and type(advisory_pid) is int and advisory_pid > 1
                    and all(blocked['rollbackReleaseSet'][role] == fleet[role]['image']
                            for role in ('frontend', 'backend', 'nginx')))
            marker = _DIRECTORY / 'deployment-maintenance.json'
            receipt = STATE / ('edge-advisory-' + operation + '.json')
            active = ROOT / 'reports/deploy/active-deployment-session.json'

            def files():
                guard()
                session, session_pin = _private(host, active, 0o600, 1024**2)
                require(_same_json(session, blocked))
                return (session_pin,
                        _private(host, marker, 0o600, 8192)[1],
                        _private(host, receipt, 0o400, 4096)[1])

            before = files()
            _active_marker(lock=lock, session=blocked, pin=armed, advisory_pid=advisory_pid)
            hold()
            _verify_early_lease(lock, current=blocked, database=database,
                                advisory_pid=advisory_pid, phase='TRAFFIC_BLOCKED')
            require(snapshot() == baseline and files() == before)
            available()
            require(snapshot() == baseline and files() == before)
            guard()
            # The inventory and independent drain check can take time.
            # Re-observe the same six carriers after the execution heartbeat,
            # without replaying the shorter maintenance-entry journal.
            consumed = False
            original = deepcopy(blocked)

            def before_signal():
                nonlocal consumed
                require(not consumed)
                consumed = True
                guard()
                require(_same_json(blocked, original) and files() == before)
                hold()
                available()
                require(snapshot() == baseline)
                _verify_early_lease(lock, current=blocked, database=database,
                                    advisory_pid=advisory_pid, phase='TRAFFIC_BLOCKED')
                require(files() == before and snapshot() == baseline and files() == before)
                guard()
                return baseline

            return before_signal
        except Exception:
            raise RuntimeError('ERP_SMS_STOP_INVENTORY_HOLD') from None

    return recheck
