"""Private comparison of retained API rebind bytes. No publication or admission."""

from copy import deepcopy
import json
import os
from pathlib import Path
import re

from erp_native_release import RELEASE, ROOT, observer
from erp_release_operator import require
from erp_sms_checkpoint import _same_json
from erp_sms_lease import _unique
from native_advisory import InheritedHost


def _rebind_bytes(*, lock, session, pin, container, surrounding, worker_identity, guard):
    """Borrow observe_worker's live guard and the same two private observers.

    container is the candidate Worker. Only surrounding(container) may supply
    the sealed, still-created API ID. Return canonical bytes for comparison
    with an independent decision, never a path or a publication capability.
    """
    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
                and os.geteuid() == os.getegid() == 0 and type(session) is dict and type(pin) is dict
                and all(callable(fn) for fn in (surrounding, worker_identity, guard)))
        owner, held = os.getpid(), lock.check()
        original, armed = deepcopy((session, pin))
        digest = r'[a-f0-9]{64}'
        require(original['phase'] == 'RELEASE_STARTED' and original['bootstrap'] is False
                and re.fullmatch(RELEASE, original['deploymentId'])
                and original['deploymentId'] == 'deploy-' + original['releaseId']
                and original['previousApplicationTopology'] == original['targetApplicationTopology'] == 'erp-only'
                and re.fullmatch(digest, original['leaseToken']) and re.fullmatch(digest, container)
                and re.fullmatch(digest, armed['activeSha256']))
        host = observer()
        fleet = armed['fleet']
        fixed = {'backend', 'frontend', 'frontend-green', 'nginx', 'erp-release-edge'}
        service, = set(fleet) - fixed
        previous = {row['container'] for row in fleet.values()}
        require(fixed <= set(fleet) and host.is_api(service) and len(previous) == 6
                and all(re.fullmatch(digest, cid) for cid in previous) and container not in previous
                and original['rollbackReleaseSet']['backend'] == fleet['backend']['image']
                and original['controlImage'] != fleet['backend']['image'])
        slot, image = fleet[service]['slot'], fleet[service]['image']
        require(re.fullmatch(digest, slot) and service == 'backend-api-' + slot[:48]
                and re.fullmatch('sha256:' + digest, image))

        def fixed_owner():
            require(os.getpid() == owner and lock.fd == 9 and lock.check() == held
                    and _same_json(session, original) and _same_json(pin, armed))

        def observe():
            fixed_owner()
            require(guard() is None)
            fixed_owner()
            namespace, active = worker_identity()
            api = surrounding(container)
            require(re.fullmatch('sabalan-rt-[a-f0-9]{48}', namespace)
                    and re.fullmatch(digest, active) and active != armed['activeSha256']
                    and re.fullmatch(digest, api) and api != container and api not in previous)
            fixed_owner()
            return namespace, active, api

        observed = observe()
        _, active, api = observed
        # api_grants uses only the active digest and the API projection.
        # Never pass the predecessor's container ID or alter its armed pin.
        projection = {service: dict(slot=slot, image=image, container=api)}
        (_, grant), = host.api_grants(dict(activeSha256=active, fleet=projection))
        raw = host.owner.encode(grant)
        require(type(raw) is bytes and 0 < len(raw) <= 16384 and raw.endswith(b'\n'))
        decoded = json.loads(raw.decode('ascii'), object_pairs_hook=_unique)
        require(decoded['container'] == api and host.owner.encode(decoded) == raw)
        # The runtime still has to check its actual hostname on consumption.
        host.owner.verify_api_rebind(decoded, active, slot, image, api[:12])
        require(observe() == observed and guard() is None)
        fixed_owner()
        return raw
    except Exception:
        raise RuntimeError('ERP_SMS_REBIND_BYTES_HOLD') from None
