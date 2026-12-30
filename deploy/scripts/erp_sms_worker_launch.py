"""Private continuation of the release owner's single-use Worker stage."""

from copy import deepcopy
import json
import os
import re
import time

from erp_release_operator import require
from erp_sms_checkpoint import _same_json
from erp_sms_drain import _FORMAT, _nanos
from native_advisory import InheritedHost
from native_source import _docker


_HEALTH = _FORMAT[:-1] + ',{{if .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}}]'


def _launch_worker(*, lock, session, stage_worker, guard, performance, deadline):
    """Consume the original stage once. Leave API publication to its owner."""
    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and callable(stage_worker)
                and callable(guard) and callable(performance)
                and session['phase'] == 'RELEASE_STARTED' and session['bootstrap'] is False
                and session['previousApplicationTopology'] == session['targetApplicationTopology'] == 'erp-only'
                and re.fullmatch('sha256:[0-9a-f]{64}', session['controlImage'])
                and session['controlImage'] != session['rollbackReleaseSet']['backend']
                and 0 < deadline - time.monotonic() <= 900)
        owner, held, original = os.getpid(), lock.check(), deepcopy(session)

        def check():
            require(os.getpid() == owner and lock.fd == 9 and lock.check() == held
                    and time.monotonic() < deadline and _same_json(original, session))

        check()
        require(guard() is None)
        pinned = deepcopy(performance())

        def current():
            check()
            require(guard() is None and _same_json(performance(), pinned))
            check()

        current()
        # The owner consumes attempted before replacement. Never accept a
        # detached ID or retry a start whose outcome could be ambiguous.
        candidate, (before_start, after_start) = stage_worker()
        require(type(candidate) is str and re.fullmatch('[0-9a-f]{64}', candidate)
                and callable(before_start) and callable(after_start))
        current()
        require(before_start() is None)
        current()
        require(deadline - time.monotonic() > 8)
        require(_docker('container', 'start', candidate) == (candidate + '\n').encode('ascii'))

        # Only health may still be starting. Pin this process lifetime until
        # the owner's one-shot claim, lease and fleet observation can run.
        lifetime = None
        while True:
            current()
            require(deadline - time.monotonic() > 8)
            raw = _docker('inspect', '--type=container', '--format', _HEALTH, candidate)
            require(0 < len(raw) <= 4096)
            (cid, image, name, project, service, oneoff, status, pid, code, oom,
             running, restarting, paused, dead, error, birth, finish, restarts, health) = json.loads(raw)
            require((cid, image, name, project, service, oneoff, status) ==
                    (candidate, original['controlImage'], '/sabalanerp-backend-1',
                     'sabalanerp', 'backend', 'False', 'running')
                    and type(pid) is int and pid > 1 and type(code) is int and code == 0
                    and running is True and all(x is False for x in (oom, restarting, paused, dead))
                    and error == '' and type(restarts) is int and restarts == 0
                    and 0 < _nanos(birth) <= time.time_ns() and finish == '0001-01-01T00:00:00Z'
                    and health in ('starting', 'healthy'))
            if lifetime is None:
                lifetime = pid, birth
            require(lifetime == (pid, birth))
            check()
            if health == 'healthy':
                break
            time.sleep(1)

        current()
        # after_start owns _observe_candidate_worker and binds the live pair.
        live, publish_rebind = after_start()
        require(callable(live) and callable(publish_rebind))
        current()
        return candidate, live, publish_rebind
    except Exception:
        raise RuntimeError('ERP_SMS_WORKER_LAUNCH_HOLD') from None
