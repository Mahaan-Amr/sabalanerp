"""Private one-shot grant publication for the authenticated, still-created API."""

from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import stat

from erp_native_release import RELEASE, ROOT, observer
from erp_release_operator import require
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_marker import _DIRECTORY
from erp_sms_drain import _FORMAT
from erp_sms_lease import _private, _unique
from native_advisory import InheritedHost
from native_source import _docker


_CREATED = _FORMAT[:-1] + """,{{json .Config.Image}},{{json .Config.Hostname}},
{{json (index .Config.Labels "io.sabalan.browser.build-id")}},
{{json .HostConfig.RestartPolicy.Name}},{{json .HostConfig.RestartPolicy.MaximumRetryCount}},
{{json .HostConfig.AutoRemove}},{{json .HostConfig.Privileged}},{{json .HostConfig.PublishAllPorts}},
{{json .HostConfig.NetworkMode}},{{json .HostConfig.PortBindings}},{{json .NetworkSettings.Ports}},
[null{{range .Mounts}},[{{json .Destination}},{{json .Type}},{{json .Source}},{{json .RW}}]{{end}}]
{{range .Config.Env}}{{$k := index (split . "=") 0}}
{{if or (eq $k "BACKEND_RUNTIME_ROLE") (eq $k "ERP_API_IMAGE")
(eq $k "ERP_API_BUILD_ID") (eq $k "ERP_API_WORKER_SHA256")}},{{json .}}{{end}}{{end}}]""".replace('\n', ' ')


def _bind_grant(*, lock, session, pin, container, expected, guard):
    """Call under observe_worker's live guard. Invoke the result once before API start."""
    def fixed():
        require(os.getpid() == owner and lock.fd == 9 and lock.check() == held
                and _same_json(session, original) and _same_json(pin, armed))

    def live():
        fixed()
        require(guard() is None)
        fixed()
        current, stamp = _private(host, active, 0o600, 1024**2)
        require(_same_json(current, original))
        claim_file = _DIRECTORY / 'deployment-runtime-native.json'
        host.trusted(claim_file)
        claim, raw = host.owner.read_state(claim_file)
        host.owner.verify_standalone(claim, host=host.PG_SOCKET)
        require(raw == host.owner.encode(claim) and hashlib.sha256(raw).hexdigest() == worker)
        return stamp

    def inspect():
        raw = _docker('inspect', '--type=container', '--format', _CREATED, container)
        require(0 < len(raw) <= 65536)
        row = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique)
        (cid, image, name, project, role, oneoff, status, pid, code, oom, running, restarting,
         paused, dead, error, birth, finish, restarts, configured, hostname, build, policy,
         retries, auto, privileged, publish, network, bindings, ports, mounts, *entries) = row
        require((cid, image, name, project, role, oneoff) ==
                (container, retained, '/sabalanerp-' + service + '-1', 'sabalanerp', service, 'False')
                and configured == retained and hostname == cid[:12] and status == 'created'
                and birth == finish == '0001-01-01T00:00:00Z' and error == '' and policy == 'no'
                and all(type(n) is int and n == 0 for n in (pid, code, restarts, retries))
                and all(flag is False for flag in (oom, running, restarting, paused, dead, auto, privileged, publish))
                and network in ('none', 'sabalanerp_app_network') and bindings in (None, {}) and ports in (None, {})
                and re.fullmatch('[a-z][a-z0-9_-]{7,95}', build)
                and hashlib.sha256(build.encode('ascii')).hexdigest() == slot)
        env = dict(item.split('=', 1) for item in entries)
        require(len(entries) == len(env) and env == dict(BACKEND_RUNTIME_ROLE='erp-api',
                ERP_API_IMAGE=retained, ERP_API_BUILD_ID=build, ERP_API_WORKER_SHA256=armed['activeSha256']))
        target = '/run/sabalan-api-grants'
        source = str(file.parent)
        require(mounts[0] is None)
        mount, = [item for item in mounts[1:] if item[0] == target or item[0].startswith(target + '/')
                  or item[2] == source or item[2].startswith(source + '/')]
        require(mount[:3] == [target, 'bind', source] and mount[3] is False)
        host.owner.verify_api_rebind(decision, worker, slot, retained, hostname)
        return row

    def directory():
        # Publication changes directory timestamps, but must not replace the bind source.
        host.trusted(file.parent, True)
        info = file.parent.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o077)
        return info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_gid

    def existing():
        # same-release-host.publish preserves an identical existing grant.
        try:
            file.lstat()
        except FileNotFoundError:
            return None
        return published()

    def published():
        host.trusted(file)
        before = file.lstat()
        require(stat.S_ISREG(before.st_mode) and before.st_uid == 0 and before.st_nlink == 1
                and stat.S_IMODE(before.st_mode) == 0o600 and before.st_size == len(expected))
        value, raw = host.owner.read_state(file)
        require(raw == expected and _same_json(value, decision))
        after = file.lstat()
        def stamp(info):
            return info.st_dev, info.st_ino, info.st_ctime_ns, info.st_mtime_ns, info.st_size
        require(stamp(before) == stamp(after))
        return stamp(after)

    try:
        digest = '[a-f0-9]{64}'
        require(type(lock) is InheritedHost and lock.fd == 9 and callable(guard)
                and Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0
                and type(session) is dict and type(pin) is dict and re.fullmatch(digest, container)
                and type(expected) is bytes and 0 < len(expected) <= 16384 and expected.endswith(b'\n'))
        owner, held = os.getpid(), lock.check()
        original, armed = deepcopy((session, pin))
        host = observer()
        active = ROOT / 'reports/deploy/active-deployment-session.json'
        fleet = armed['fleet']
        fixed_roles = {'backend', 'frontend', 'frontend-green', 'nginx', 'erp-release-edge'}
        service, = set(fleet) - fixed_roles
        slot, retained = fleet[service]['slot'], fleet[service]['image']
        worker = json.loads(expected.decode('ascii'), object_pairs_hook=_unique)['workerSha256']
        require(original['phase'] == 'RELEASE_STARTED' and original['bootstrap'] is False
                and re.fullmatch(RELEASE, original['deploymentId'])
                and original['deploymentId'] == 'deploy-' + original['releaseId']
                and original['previousApplicationTopology'] == original['targetApplicationTopology'] == 'erp-only'
                and re.fullmatch(digest, original['leaseToken']) and re.fullmatch(digest, armed['activeSha256'])
                and re.fullmatch(digest, worker) and worker != armed['activeSha256']
                and fixed_roles <= set(fleet) and host.is_api(service)
                and re.fullmatch('sha256:' + digest, retained)
                and original['rollbackReleaseSet']['backend'] == fleet['backend']['image']
                and original['controlImage'] != fleet['backend']['image']
                and container not in {item['container'] for item in fleet.values()})
        (file, decision), = host.api_grants(dict(activeSha256=worker,
            fleet={service: dict(slot=slot, image=retained, container=container)}))
        require(host.owner.encode(decision) == expected)
        session_pin = live()
        source_pin = directory()
        prior = existing()
        staged = inspect()
        require(live() == session_pin and directory() == source_pin and existing() == prior
                and directory() == source_pin)
        fixed()
        consumed = False

        def publish():
            nonlocal consumed
            try:
                require(not consumed)
                consumed = True
                require(live() == session_pin and directory() == source_pin)
                require(_same_json(inspect(), staged) and existing() == prior and directory() == source_pin)
                if prior is None:
                    # Use the runtime's canonical bytes. Never replace a racing
                    # writer. Ambiguous writes stay held for recovery.
                    temp = file.with_name('.runtime-' + secrets.token_hex(24))
                    host.owner.write_exclusive(temp, expected)
                    info = temp.lstat()
                    require(live() == session_pin and directory() == source_pin
                            and _same_json(inspect(), staged) and existing() is None
                            and host.owner.read_state(temp)[1] == expected
                            and os.path.samestat(info, temp.lstat()))
                    os.link(temp, file, follow_symlinks=False)
                    require(os.path.samestat(info, file.lstat()) and os.path.samestat(info, temp.lstat()))
                    temp.unlink()
                    host.sync(file.parent)
                    require(os.path.samestat(info, file.lstat()))
                stamp = published()
                require(prior is None or prior == stamp)
                require(_same_json(inspect(), staged) and live() == session_pin
                        and directory() == source_pin and published() == stamp and directory() == source_pin)
                fixed()
            except Exception:
                raise RuntimeError('ERP_SMS_GRANT_READBACK_HOLD') from None

        return publish
    except Exception:
        raise RuntimeError('ERP_SMS_GRANT_READBACK_HOLD') from None
