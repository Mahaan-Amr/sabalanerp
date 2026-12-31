"""Observe the original Worker and API lifetimes under closed ingress."""

from copy import deepcopy
from ipaddress import IPv4Interface
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import time

from erp_native_release import RELEASE, ROOT, observer
from erp_release_operator import BASE, require
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_marker import _DIRECTORY
from erp_sms_drain import _FORMAT, _nanos, _retired_postgres
from erp_sms_lease import _private, _unique
from erp_sms_release_edge import _READ
from native_advisory import InheritedHost
from native_source import _docker


def _returned_row(item, original):
    """Preserve the held lifetime separately from the fresh created reader."""
    if 'returnedRow' not in item:
        require('originalId' not in item and original[:2] == [item['container'], item['image']])
        return None
    row = item['returnedRow']
    zero = '0001-01-01T00:00:00Z'
    require(item['originalId'] == original[0] != item['container'] and original[1] == item['image']
            and _same_json(row, [item['container'], *original[1:6], 'created', 0, 0,
                                  False, False, False, False, False, '', zero, zero, 0]))
    return row


def _bind_start(reader):
    """Require the healthy start's exact lifetime before accepting any claim."""
    lifetime = None

    def accept_start(row):
        nonlocal lifetime
        require(lifetime is None and len(row) == 18)
        lifetime = deepcopy(row)

    def verify_start(row):
        require(lifetime is not None and _same_json(row[:18], lifetime))

    reader.accept_start = accept_start
    return verify_start


def _later_guardian(current, previous):
    # Linux can reuse the inode of a dead PID namespace. Compare process
    # birth ticks on the same boot, in addition to the live /proc checks.
    return (current['bootId'] == previous['bootId']
            and all(type(g['startTicks']) is str and re.fullmatch('[1-9][0-9]{0,19}', g['startTicks'])
                    and re.fullmatch(r'pid:\[[1-9][0-9]*\]', g['pidNamespace']) for g in (current, previous))
            and int(current['startTicks']) > int(previous['startTicks']))


def _prior_active(owner, terminal, digest):
    require(terminal['activeClaimSha256'] == digest)
    prior = dict(terminal, phase='ACTIVE')
    for key in ('activeClaimSha256', 'nativeReaped', 'databaseQuiet', 'nativeStatus', 'stoppedBySignal'):
        del prior[key]
    require(hashlib.sha256(owner.encode(prior)).hexdigest() == digest)
    return prior


def _pre_restore_claims(pin, baseline):
    """Keep the installed API environment pinned to the original Worker.

    A signed return recreates legacy containers. The *last* active claims
    may belong to the drained candidate immediately before this restore.
    """
    worker, api = baseline[2]
    require(worker == pin['activeSha256'])
    if 'closedCandidate' not in pin:
        return worker, api
    actors, terminals = pin['closedCandidate']
    from erp_sms_lease import _runtime_clients
    _runtime_clients(tuple(map(tuple,actors)))
    require(len(actors) == len(terminals) == 2 and all(re.fullmatch('[a-f0-9]{64}', v) for v in terminals)
            and len({worker,api,*terminals,actors[0][1],actors[1][1]}) == 6)
    return actors[0][1],actors[1][1]


def _restored_surroundings(*, lock, session, pin, baseline, closed, guard, deadline):
    """Bind immediately before the original Worker start, after finalize.

    baseline is before_signal() and closed is the original rollback census.
    guard must remain live with the Worker running, including source pins and
    public maintenance. The returned reader reports (pid, startedAt, health).
    Claim, SQL and acceptance are separate owner checks.
    """
    error = 'ERP_SMS_RESTORED_SURROUNDINGS_HOLD'
    app, ingress = 'sabalanerp_app_network', 'sabalanerp_erp_edge_ingress'
    gateways = ('nginx', 'erp-release-edge')
    fixed = (*gateways, 'backend', 'frontend', 'frontend-green')
    projection = (_FORMAT[:-1] + ',{{if .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}},'
                  '{{json (index .Config.Labels "io.sabalan.browser.build-id")}},'
                  '{{json (index .Config.Labels "io.sabalan.performance.source-commit")}},'
                  '{{json .NetworkSettings.Networks}}]')

    def check():
        require(os.getpid() == parent and lock.check() == held and time.monotonic() < deadline
                and _same_json(session, original) and _same_json(pin, armed))

    def files(pair=False):
        check()
        current, session_pin = _private(host, ROOT / 'reports/deploy/active-deployment-session.json', 0o600, 1024**2)
        marker, marker_pin = _private(host, _DIRECTORY / 'deployment-maintenance.json', 0o600, 8192)
        hold, receipt_pin = _private(host, BASE / ('transport-hold-' + operation + '.json'), 0o400, 65536)
        require(_same_json(current, original) and marker['deploymentId'] == operation
                and marker['releaseId'] == original['releaseId'])
        if pair:
            # The pair reader checks the API successor and its archived
            # terminal claim. The other three file pins and hold stay fixed.
            return session_pin, marker_pin, receipt_pin, hold
        terminal, raw = host.owner.assert_closed(_DIRECTORY / 'erp-api' / fleet[api]['slot'])
        require(terminal and terminal['activeClaimSha256'] == api_hash and terminal['role'] == 'erp-api'
                and terminal['initialDatabase']['oid'] == armed['release']['oid']
                and raw == host.owner.encode(terminal) and terminal['workerSha256'] == worker_hash)
        if 'closedCandidate' in armed:
            require(hashlib.sha256(raw).hexdigest() == armed['closedCandidate'][1][1])
        return session_pin, marker_pin, receipt_pin, hold, raw

    def inspect(*args):
        check()
        raw = _docker(*args)
        require(0 < len(raw) <= 65536)
        return json.loads(raw.decode('utf-8'), object_pairs_hook=_unique)

    def sample(running, pair=False):
        require(files(pair) == (pinned[:4] if pair else pinned))
        ids = _docker('ps', '--all', '--quiet', '--no-trunc', '--filter',
                      'label=com.docker.compose.project=sabalanerp').decode('ascii').splitlines()
        require(sorted(ids) == expected and _retired_postgres(postgres) == retired)
        attached = set(gateways)
        if running:
            attached.add('backend')
        if pair:
            require(running)
            attached.add(api)
            attached.update(browsers)
        links = {}
        for name, members in ((app, attached), (ingress, gateways)):
            net, internal, endpoints = inspect('network', 'inspect', '--format',
                '[{{json .Id}},{{json .Internal}},{{json .Containers}}]', name)
            prior_net, prior_internal, prior_endpoints = networks[name]
            require(net == prior_net and internal is prior_internal
                    and set(endpoints) == {fleet[role]['container'] for role in members})
            for role in gateways:
                cid = fleet[role]['container']
                require(_same_json(endpoints[cid], prior_endpoints[cid]))
            links[name] = endpoints

        others = {}
        for role, carrier in zip(roles, hold['transport']['carriers'], strict=True):
            item = fleet[role]
            row = inspect('inspect', '--type=container', '--format', projection, item['container'])
            prior = initial[role]
            returned = _returned_row(item, prior)
            require(len(row) == len(prior) == 22 and _same_json(row[:6], (returned or prior)[:6])
                    and row[:2] == [item['container'], item['image']] and row[4] == role
                    and _same_json(row[19:21], prior[19:21]))
            active = (running and role == 'backend') or (pair and (role == api or role in browsers))
            if returned:
                require(role in ('backend', api) and carrier[:3] == [*prior[:2], prior[15]]
                        and carrier[4] == prior[17] and _nanos(prior[15]) < _nanos(carrier[3]) < time.time_ns())
            if role in armed.get('closedBrowsers',{}):
                cid, started_again, stopped_again = armed['closedBrowsers'][role]
                require('closedCandidate' in armed and role in ('frontend','frontend-green')
                        and cid==row[0] and carrier[:3]==[*prior[:2],prior[15]] and carrier[4]==prior[17]
                        and _nanos(prior[15]) < _nanos(carrier[3]) < _nanos(started_again)
                        < _nanos(stopped_again) < time.time_ns())
                # Bind this lifetime separately, preserving the historical hold.
                carrier = [cid,prior[1],started_again,stopped_again,0]
            if not active:
                if returned:
                    require(_same_json(row[:18], returned))
                    if role == 'backend':
                        worker = row
                    else:
                        others[role] = row
                    continue
                require(_same_json(row[:2] + row[15:18], carrier))
                if role in gateways:
                    require(_same_json(row, prior))
                    if role == 'erp-release-edge':
                        root = Path('/proc') / str(row[7])
                        require(os.readlink(root / 'ns/net') == hold['transport']['net'] != os.readlink('/proc/self/ns/net'))
                        states = {line.split()[3] for table in ('tcp', 'tcp6')
                                  for line in (root / 'net' / table).read_bytes().splitlines()[1:] if line.strip()}
                        require(b'0A' in states and states <= {b'0A', b'06'})
                else:
                    require(_same_json(row[6:15], ['exited', 0, 0, False, False, False, False, False, '']))
            if role == 'backend':
                worker = row
            else:
                others[role] = row
            if active:
                require(type(row[7]) is int and row[7] > 1 and row[6] == 'running'
                        and _same_json(row[8:15], [0, False, True, False, False, False, ''])
                        and type(row[17]) is int and row[17] == 0 and row[18] in ('starting', 'healthy')
                        and _nanos(carrier[3]) < lower <= _nanos(row[15]) <= time.time_ns()
                        and row[16] in (carrier[3], '0001-01-01T00:00:00Z') and set(row[21]) == {app})
                link = row[21][app]
                endpoint = links[app][row[0]]
                require(link['NetworkID'] == networks[app][0] and re.fullmatch('[a-f0-9]{64}', link['EndpointID'])
                        and link['EndpointID'] == endpoint['EndpointID'] and endpoint['Name'] == row[2][1:]
                        and link['IPAddress'] == str(IPv4Interface(endpoint['IPv4Address']).ip))
        require(files(pair) == (pinned[:4] if pair else pinned))
        return others, worker

    def mapping():
        check()
        require(guard() is None)
        check()
        result = subprocess.run(['/usr/bin/node', '--input-type=module', '-e', _READ],
            cwd=Path(__file__).parent, env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'},
            input=json.dumps(facts, allow_nan=False).encode(), pass_fds=(9,),
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=min(90, deadline - time.monotonic()))
        require(result.returncode == 0)
        host.probe_ingress(True)
        check()
        require(guard() is None)
        check()

    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
                and os.geteuid() == os.getegid() == 0 and type(deadline) is float
                and 0 < deadline - time.monotonic() <= 900)
        parent, held, host = os.getpid(), lock.check(), observer()
        original, armed = deepcopy((session, pin))
        initial, networks, _ = deepcopy(baseline)
        worker_hash, api_hash = _pre_restore_claims(armed, baseline)
        operation = original['deploymentId']
        fleet = armed['fleet']
        api, = set(fleet) - set(fixed)
        roles = (*fixed, api)
        require(original['phase'] == 'ROLLBACK_STARTED' and original['bootstrap'] is False
                and re.fullmatch(RELEASE, operation) and operation == 'deploy-' + original['releaseId']
                and original['previousApplicationTopology'] == original['targetApplicationTopology'] == 'erp-only'
                and set(roles) == set(fleet) == set(initial) and re.fullmatch('[a-f0-9]{64}', fleet[api]['slot'])
                and api == 'backend-api-' + fleet[api]['slot'][:48]
                and fleet['backend']['image'] == original['rollbackReleaseSet']['backend'])
        require(closed() is None)
        postgres = original['rollbackReleaseSet']['postgres']
        retired = _retired_postgres(postgres)
        expected = sorted([retired[0], *(item['container'] for item in fleet.values())])
        require(len(set(expected)) == 7 and all(re.fullmatch('[a-f0-9]{64}', cid) for cid in expected))
        pinned = files()
        hold = pinned[3]
        head = armed['release']['erpEdge']['head']
        require(hold['format'] == 'sabalan-incident-transport-hold/v1' and hold['operation'] == operation
                and hold['head'] == head and hold['originalEdge'] == fleet['erp-release-edge']['container']
                and hold['businessOutcome'] == 'UNKNOWN' and hold['retirementAllowed'] is False
                and hold['transport']['worker'] == initial['backend'][0]
                and hold['transport']['quiet'] is True and type(hold['holds']) is list and len(hold['holds']) == 5
                and hold['transport']['pid'] == initial['erp-release-edge'][7]
                and hold['transport']['finished'] == hold['transport']['carriers'][2][3])
        others, stopped = sample(False)
        facts = dict(target=original['targetCommit'], head=head, service=api, holds=hold['holds'],
                     blue=dict(image=others['frontend'][1], build=others['frontend'][19]),
                     green=dict(image=others['frontend-green'][1], build=others['frontend-green'][19]),
                     worker=stopped[1], api=others[api][1], edge=others['erp-release-edge'][1])
        mapping()
        require(_same_json(list(sample(False)), [others, stopped]) and closed() is None)
        check()
        lower = time.time_ns()
        browsers = {}
        api_lifetime = None
        lifetime, healthy, failed = None, False, False
    except Exception:
        raise RuntimeError(error) from None

    def observe(pair=False):
        nonlocal lifetime, healthy, failed, api_lifetime
        try:
            require(not failed and (healthy if pair else api_lifetime is None))
            check()
            require(guard() is None)
            for second in (False, True):
                if second:
                    mapping()
                surrounding, worker = sample(True, pair)
                expected_others = others
                if pair:
                    for role, lifetime_row in browsers.items():
                        browser = surrounding.pop(role)
                        require(browser[18] == 'healthy' and _same_json(browser[:18], lifetime_row))
                    live_api = surrounding.pop(api)
                    require(live_api[18] == 'healthy' and
                            (api_lifetime is None or _same_json(live_api, api_lifetime)))
                    api_lifetime = live_api
                    expected_others = {k: v for k, v in others.items() if k != api and k not in browsers}
                current = worker[:18] + worker[19:]
                require(_same_json(surrounding, expected_others) and (lifetime is None or _same_json(current, lifetime))
                        and (not healthy or worker[18] == 'healthy'))
                lifetime, healthy = current, worker[18] == 'healthy'
            check()
            require(guard() is None and files(pair) == (pinned[:4] if pair else pinned))
            check()
            return worker[7], worker[15], worker[18]
        except Exception:
            failed = True
            raise RuntimeError(error) from None

    def accept_browser(role, row):
        require(not failed and api_lifetime is not None and len(browsers) < 2
                and role == ('frontend', 'frontend-green')[len(browsers)]
                and row[:2] == others[role][:2])
        browsers[role] = deepcopy(row)

    def stopped_transport():
        check()
        require(lifetime is None and not browsers and closed() is None)
        mapping()
        require(_same_json(list(sample(False)), [others, stopped]) and closed() is None)
        return pinned[2]

    observe.stopped_transport = stopped_transport
    observe.accept_browser = accept_browser
    return observe
