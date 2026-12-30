"""Private continuation of the original release owner. No traffic switch."""

from copy import deepcopy
import hashlib
import json
import os
import re
import time

from erp_release_operator import require
from erp_native_release import observer
from erp_sms_api_observation import _API, _check_api_mounts
from erp_sms_checkpoint import _same_json
from erp_sms_drain import _nanos
from erp_sms_lease import _unique
from native_advisory import InheritedHost
from native_source import _docker


def _launch_api(*, lock, session, pin, worker, guard, performance, deadline):
    """Consume _launch_worker's tuple once and bind both the pair and browser starter."""
    try:
        candidate, live, publish_rebind = worker
        require(type(lock) is InheritedHost and lock.fd == 9 and callable(guard)
                and callable(performance) and callable(live) and callable(publish_rebind)
                and re.fullmatch('[a-f0-9]{64}', candidate)
                and session['phase'] == 'RELEASE_STARTED' and session['bootstrap'] is False
                and session['previousApplicationTopology'] == session['targetApplicationTopology'] == 'erp-only'
                and 0 < deadline - time.monotonic() <= 900)
        owner, held = os.getpid(), lock.check()
        original, armed = deepcopy((session, pin))
        fleet = armed['fleet']
        fixed = {'backend', 'frontend', 'frontend-green', 'nginx', 'erp-release-edge'}
        service, = set(fleet) - fixed
        slot, image = fleet[service]['slot'], fleet[service]['image']
        previous = {item['container'] for item in fleet.values()}
        require(fixed <= set(fleet) and len(previous) == 6 and candidate not in previous
                and re.fullmatch('[a-f0-9]{64}', slot) and service == 'backend-api-' + slot[:48]
                and re.fullmatch('sha256:[a-f0-9]{64}', image)
                and original['rollbackReleaseSet']['backend'] == fleet['backend']['image']
                and original['controlImage'] != fleet['backend']['image'])

        def check():
            require(os.getpid() == owner and lock.fd == 9 and lock.check() == held
                    and time.monotonic() < deadline and _same_json(session, original)
                    and _same_json(pin, armed))

        check()
        require(guard() is None)
        measured = deepcopy(performance())

        def current():
            check()
            require(guard() is None and _same_json(performance(), measured))
            check()

        current()
        require(live() is None)
        current()
        # The existing one-shot publisher verifies the closed API, Worker
        # claim and exact grant readback before disclosing the staged ID.
        api, observe_api = publish_rebind()
        require(re.fullmatch('[a-f0-9]{64}', api) and api not in previous | {candidate}
                and callable(observe_api))

        host = observer()
        (grant, _), = host.api_grants(dict(activeSha256=armed['activeSha256'],
            fleet={service: dict(slot=slot, image=image, container=api)}))

        def inspect(created):
            current()
            require(deadline - time.monotonic() > 8)
            fmt = _API[:-1] + ',{{json .HostConfig.NetworkMode}}]'
            raw = _docker('inspect', '--type=container', '--format', fmt, api)
            require(0 < len(raw) <= 65536)
            (cid, actual, name, project, role, oneoff, status, pid, code, oom,
             running, restarting, paused, dead, error, birth, finish, restarts,
             health, configured, hostname, cmd, commit, build, policy, retries,
             privileged, pid_mode, init, auto, publish, bindings, ports, networks,
             mounts, *entries, mode) = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique)
            require((cid, actual, name, project, role, oneoff) ==
                    (api, image, '/sabalanerp-' + service + '-1', 'sabalanerp', service, 'False')
                    and configured == image and hostname == api[:12] and error == ''
                    and hashlib.sha256(build.encode('ascii')).hexdigest() == slot
                    and cmd == ['sh', 'scripts/with-backend-control-ownership.sh', 'sh', 'scripts/start-backend.sh']
                    and policy == 'no' and not pid_mode and not init and bindings in (None, {})
                    and all(v is None for v in (ports or {}).values())
                    and mode == 'sabalanerp_app_network' and set(networks) == {mode}
                    and service in networks[mode]['Aliases']
                    and all(x is False for x in (oom, restarting, paused, dead, privileged, auto, publish))
                    and all(type(n) is int and n == 0 for n in (code, restarts, retries))
                    and type(pid) is int and finish == '0001-01-01T00:00:00Z')
            env = dict(item.split('=', 1) for item in entries)
            require(len(env) == len(entries) and env['BACKEND_RUNTIME_ROLE'] == 'erp-api'
                    and env['ERP_API_IMAGE'] == image and env['ERP_API_BUILD_ID'] == build
                    and env['ERP_API_WORKER_SHA256'] == armed['activeSha256']
                    and env['APP_COMMIT'] == commit and env['SABALAN_DATABASE_TRANSPORT'] == 'native-postgres-v1'
                    and env['BIOMETRIC_WORKSTATION_REGISTRY_DIR'] == '/run/sabalan-biometric-registry')
            _check_api_mounts(host, slot, grant.parent, mounts)
            if created:
                require(status == 'created' and running is False and pid == 0 and birth == finish)
            else:
                require(status == 'running' and running is True and pid > 1
                        and 0 < _nanos(birth) <= time.time_ns() and health in ('starting', 'healthy'))
            check()
            return (pid, birth), health

        inspect(True)
        require(live() is None)
        current()
        require(deadline - time.monotonic() > 8)
        require(_docker('container', 'start', api) == (api + '\n').encode('ascii'))

        # live() requires a created API. Only the owner guard and performance
        # pins span startup. Never replay publication, start or observe_api.
        lifetime, health = inspect(False)
        while health == 'starting':
            time.sleep(1)
            observed, health = inspect(False)
            require(observed == lifetime)
        current()
        from erp_sms_browser_launch import _browser_starter
        observe_browsers, start_browsers = _browser_starter(
            lock=lock, session=session, pin=pin, guard=guard, performance=performance, deadline=deadline)
        require(observe_browsers() == {})
        live_pair = observe_api(observe_browsers)
        require(callable(live_pair))
        current()
        return api, live_pair, start_browsers
    except Exception:
        raise RuntimeError('ERP_SMS_API_LAUNCH_HOLD') from None
