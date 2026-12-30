"""Observe the retained release boundary. No gate decision or phase transition."""

from copy import deepcopy
import json
import os
from pathlib import Path
import re
import subprocess
import time

from erp_native_release import RELEASE, observer
from erp_release_operator import BASE, ENV_FILE, ROOT, require
from erp_sms_checkpoint import _same_json
from erp_sms_drain import _FORMAT, _nanos
from erp_sms_lease import _private, _unique
from erp_sms_release_edge import _READ
from native_advisory import InheritedHost
from native_source import _docker
import native_postgres_transport as transport


def _release_gates(*, lock, session, identity, pin, candidate, api, live_pair, performance, deadline):
    """Call after start_browsers. Success covers observations only, never deployment-gates.js."""
    def check():
        require(os.getpid() == owner and lock.fd == 9 and lock.check() == held
                and time.monotonic() < deadline and _same_json(session, original)
                and _same_json(identity, database) and _same_json(pin, armed))

    def boundary():
        # Includes the active pair, browser lifetimes, maintenance marker,
        # both public 503s, advisory holder, checkpoint and current SQL lease.
        check()
        require(live_pair() is None and _same_json(performance(), measured))
        check()

    def observe():
        check()
        current, session_pin = _private(host, active, 0o600, 1024**2)
        require(_same_json(current, original))
        hold, receipt_pin = _private(host, receipt, 0o400, 65536)
        cut = hold['transport']
        carriers = cut['carriers']
        require(hold['format'] == 'sabalan-incident-transport-hold/v1'
                and hold['operation'] == operation and hold['head'] == head
                and hold['originalEdge'] == fleet['erp-release-edge']['container']
                and hold['businessOutcome'] == 'UNKNOWN' and hold['retirementAllowed'] is False
                and type(hold['holds']) is list and len(hold['holds']) == 5
                and cut['quiet'] is True and cut['worker'] == fleet['backend']['container']
                and cut['finished'] == carriers[2][3])
        running = _docker('ps', '--quiet', '--no-trunc', '--filter',
                          'label=com.docker.compose.project=sabalanerp').decode('ascii').splitlines()
        require(sorted(running) == sorted(ids.values()))
        builds, rows = {}, {}
        for role, prior in zip(roles, carriers, strict=True):
            check()
            item = fleet[role]
            require(len(prior) == 5 and prior[:2] == [item['container'], item['image']])
            raw = _docker('inspect', '--type=container', '--format', projection, ids[role])
            require(0 < len(raw) <= 4096)
            row = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique)
            (cid, image, name, project, service, oneoff, status, pid, code, oom,
             running_now, restarting, paused, dead, error, birth, finish, count, health, build) = row
            expected = original['controlImage'] if role == 'backend' else item['image']
            require((cid, image, name, project, service, oneoff) ==
                    (ids[role], expected, '/sabalanerp-' + role + '-1', 'sabalanerp', role, 'False')
                    and status == 'running' and running_now is True and health == 'healthy'
                    and type(pid) is int and pid > 1 and type(code) is int and code == 0
                    and type(count) is int and count >= 0 and error == ''
                    and all(flag is False for flag in (oom, restarting, paused, dead))
                    and 0 < _nanos(birth) <= time.time_ns())
            if role in ('nginx', 'erp-release-edge'):
                require(_same_json(row[:2] + row[15:18], prior))
                if role == 'erp-release-edge':
                    root = Path('/proc') / str(pid)
                    require(pid == cut['pid'] and os.readlink(root / 'ns/net')
                            == cut['net'] != os.readlink('/proc/self/ns/net'))
                    states = {line.split()[3] for table in ('tcp', 'tcp6')
                              for line in (root / 'net' / table).read_bytes().splitlines()[1:] if line.strip()}
                    require(b'0A' in states and states <= {b'0A', b'06'})
            else:
                require(count == 0 and _nanos(prior[3]) < _nanos(birth))
                if role in ('frontend', 'frontend-green'):
                    require(type(build) is str and build)
                    builds[role] = dict(image=image, build=build)
            rows[role] = raw
        check()
        # The old Worker image is the legacy binding, never the running candidate.
        facts = dict(target=original['targetCommit'], head=head, service=service_api,
                     holds=hold['holds'], blue=builds['frontend'], green=builds['frontend-green'],
                     worker=fleet['backend']['image'], api=fleet[service_api]['image'],
                     edge=fleet['erp-release-edge']['image'])
        return session_pin, receipt_pin, rows, facts

    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and callable(live_pair)
                and callable(performance) and Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0
                and 0 < deadline - time.monotonic() <= 900)
        owner, held = os.getpid(), lock.check()
        original, database, armed = deepcopy((session, identity, pin))
        operation, fleet = original['deploymentId'], armed['fleet']
        require(original['phase'] in ('RELEASE_STARTED', 'GATES_PASSED', 'TRAFFIC_OPENED') and original['bootstrap'] is False
                and original['previousApplicationTopology'] == original['targetApplicationTopology'] == 'erp-only'
                and re.fullmatch(RELEASE, operation) and operation == 'deploy-' + original['releaseId']
                and original['rollbackReleaseSet']['backend'] == fleet['backend']['image']
                and original['controlImage'] != fleet['backend']['image'])
        head = armed['release']['erpEdge']['head']
        fixed = ('nginx', 'erp-release-edge', 'backend', 'frontend', 'frontend-green')
        service_api, = set(fleet) - set(fixed)
        roles = (*fixed, service_api)
        previous = {fleet[role]['container'] for role in roles}
        require(re.fullmatch('backend-api-[a-f0-9]{48}', service_api)
                and len(previous) == 6 and candidate != api and previous.isdisjoint((candidate, api))
                and all(re.fullmatch('[a-f0-9]{64}', value) for value in (*previous, candidate, api, head)))
        ids = {role: fleet[role]['container'] for role in roles}
        ids.update({'backend': candidate, service_api: api})
        host = observer()
        active = ROOT / 'reports/deploy/active-deployment-session.json'
        receipt = BASE / ('transport-hold-' + operation + '.json')
        projection = (_FORMAT[:-1] + ',{{if .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}},'
                      '{{json (index .Config.Labels "io.sabalan.browser.build-id")}}]')
        check()
        measured = deepcopy(performance())
        boundary()
        before = observe()
        graph = transport.render_graph(ENV_FILE, database, ROOT)
        check()
        require(transport.verify_control_graph(operation, graph, candidate)
                == transport.verify_original_roles(database, graph, armed['release']['operation']))
        del graph
        boundary()
        # Reuse the fixed generation-two reader, including the five exact
        # retained socket intents. The stopped-only _release_edge cannot run here.
        remaining = min(90, deadline - time.monotonic())
        require(remaining > 0)
        result = subprocess.run(['/usr/bin/node', '--input-type=module', '-e', _READ],
                                cwd=Path(__file__).parent, env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'},
                                input=json.dumps(before[-1], allow_nan=False).encode(), pass_fds=(9,),
                                timeout=remaining, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        require(result.returncode == 0 and observe() == before)
        boundary()
    except Exception:
        raise RuntimeError('ERP_SMS_RELEASE_OBSERVATION_HOLD') from None
