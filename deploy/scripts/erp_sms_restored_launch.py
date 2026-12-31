"""Single-use launch continuation for a finalized, native rollback.

Never decides whether to restore, transition a lease, or open ingress.
"""
from copy import deepcopy
import json
import os
import re
import time

from erp_release_operator import require
from erp_sms_checkpoint import _same_json
from erp_sms_drain import _nanos
from erp_sms_lease import _unique
from erp_sms_restored_api import _restored_api
from erp_sms_restored_surroundings import _returned_row
from erp_sms_worker_launch import _HEALTH
from native_advisory import InheritedHost
from native_source import _docker


def _restored_launch(*, lock, session, pin, observed, baseline, worker, guard, closed, deadline, verify_runtime):
    parent, held = os.getpid(), lock.check()
    original, armed = deepcopy((session, pin))
    require(type(lock) is InheritedHost and lock.fd == 9 and original['phase'] == 'ROLLBACK_STARTED'
            and original['bootstrap'] is False and original['previousApplicationTopology'] ==
            original['targetApplicationTopology'] == 'erp-only')
    fleet = armed['fleet']
    api, = (role for role in fleet if role.startswith('backend-api-'))
    used = False

    def current():
        require(os.getpid() == parent and lock.check() == held and guard() is None
                and _same_json(session, original) and _same_json(pin, armed)
                and 8 < deadline - time.monotonic() <= 900)

    def start(role):
        current()
        cid = fleet[role]['container']
        require(re.fullmatch('[a-f0-9]{64}', cid))
        prior = baseline[0][role]
        returned = _returned_row(fleet[role], prior)
        require(prior[4] == role and (not returned or role in ('backend', api)))

        def inspect():
            current()
            raw = _docker('inspect', '--type=container', '--format', _HEALTH, cid)
            require(0 < len(raw) <= 4096)
            row = json.loads(raw, object_pairs_hook=_unique)
            require(len(row) == 19 and _same_json(row[:6], (returned or prior)[:6]))
            return row

        stopped = inspect()
        if returned:
            require(_same_json(stopped[:18], returned))
        elif role in pin.get('closedBrowsers',{}):
            require(role in ('frontend','frontend-green') and 'closedCandidate' in pin
                    and [cid,stopped[15],stopped[16]]==pin['closedBrowsers'][role]
                    and _same_json(stopped[6:15], ['exited', 0, 0, False, False, False, False, False, ''])
                    and type(stopped[17]) is int and stopped[17]==0 and _nanos(prior[15]) < _nanos(stopped[15]))
        else:
            require(_same_json(stopped[6:15], ['exited', 0, 0, False, False, False, False, False, ''])
                    and stopped[15] == prior[15] and stopped[17] == prior[17])
        current()
        lower = time.time_ns()
        require(returned is not None or _nanos(stopped[15]) < _nanos(stopped[16]) <= lower)
        require(_docker('container', 'start', cid) == (cid + '\n').encode('ascii'))
        lifetime = None
        while True:
            row = inspect()
            require(row[6] == 'running' and type(row[7]) is int and row[7] > 1
                    and _same_json(row[8:15], [0, False, True, False, False, False, ''])
                    and lower <= _nanos(row[15]) <= time.time_ns()
                    and row[16] in (stopped[16], '0001-01-01T00:00:00Z')
                    and type(row[17]) is int and row[17] == 0 and row[18] in ('starting', 'healthy')
                    and (lifetime is None or _same_json(lifetime, row[:18])))
            lifetime = row[:18]
            if row[18] == 'healthy':
                current()
                return lifetime
            time.sleep(1)

    def launch():
        nonlocal used
        require(not used)
        used = True
        current()
        closed()
        verify_runtime()
        closed()
        worker.accept_start(start('backend'))
        # Binding publishes one grant only after Worker health and SQL proof.
        container, pair = _restored_api(lock=lock, session=session, pin=pin, observed=observed,
            baseline=baseline, worker=worker, guard=guard, deadline=deadline, verify_runtime=verify_runtime)
        require(container == fleet[api]['container'])
        pair.accept_start(start(api))
        actors = pair()
        for role in ('frontend', 'frontend-green'):
            worker.accept_browser(role, start(role))
            require(pair() == actors)
        current()
        return pair

    return launch
