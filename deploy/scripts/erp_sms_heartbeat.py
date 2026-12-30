"""Private native checkpoint heartbeat for the original FD9 owner only."""

from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess

from erp_native_release import observer, release_lock
from erp_release_operator import ROOT, ENV_FILE, require
from erp_sms_checkpoint_control import _drained_command
from erp_sms_checkpoint_owner import _render_checkpoint
from erp_sms_checkpoint_retention import _sms_checkpoint_retention
from erp_sms_lease import _private, _unique
from erp_sms_owner_sources import _SOURCES, _source_guard
from native_advisory import InheritedHost
from native_source import _docker
import native_postgres_transport as transport


def _sms_heartbeat(*, lock, session, identity, pin, advisory_pid, plan_raw, operator_commit, before_retention=False, after_retention=False):
    """Bind before _owned_checkpoint. Never call in its child or during quiet checks."""
    require(type(before_retention) is bool and type(lock) is InheritedHost and Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0
            and 'erp_sms_heartbeat.py' in _SOURCES and type(advisory_pid) is int and advisory_pid > 1)
    owner = os.getpid()
    held = lock.check()
    sources = _source_guard(plan_raw=plan_raw, operator_commit=operator_commit, lock=lock, session=session)
    host = observer()
    operation = session['deploymentId']
    reports = ROOT / 'reports/deploy'
    active = reports / 'active-deployment-session.json'
    journal = reports / 'active-deployment.jsonl'
    phase = session['phase']
    release = phase == 'RELEASE_STARTED'
    mutation = phase in ('MUTATION_STARTED', 'MIGRATIONS_APPLIED')
    require(phase in ('SERVICES_DRAINED', 'REMOTE_CHECKPOINT_VERIFIED', 'MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED')
            and (not before_retention or phase == 'SERVICES_DRAINED') and not session.get('firstRoleCutover')
            and pin['fleet']['backend']['image'] == session['rollbackReleaseSet']['backend'])
    require(type(after_retention) is bool and (after_retention if mutation or release else
            (not after_retention or phase == 'REMOTE_CHECKPOINT_VERIFIED')))
    stage = 'AFTER_CHECKPOINT' if after_retention else 'BEFORE_CHECKPOINT'
    original, session_pin = _private(host, active, 0o600, 1024**2)
    require(original == session)
    failed = False

    def guard():
        require(os.getpid() == owner and lock.check() == held and session == original)
        require(_private(host, active, 0o600, 1024**2) == (original, session_pin))
        # During capture the database is intentionally not quiet.
        # At release entry no application may be running. Use the existing
        # exact holder + checkpoint + SQL quiet probe, never the child exemption.
        release_lock('check-edge-rollback' if release else
                     'check-mutation-heartbeat' if mutation else 'check-edge-drain',
                     operation, advisory_pid, session_file=active)
        require(lock.check() == held)

    def journal_bytes():
        host.trusted(journal)
        before = journal.lstat()
        require(stat.S_IMODE(before.st_mode) == 0o600 and 0 < before.st_size <= 8 * 1024**2)
        with os.fdopen(os.open(journal, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
            raw = stream.read(before.st_size + 1)
            for info in (os.fstat(stream.fileno()), journal.lstat()):
                require(os.path.samestat(before, info) and before.st_size == info.st_size == len(raw)
                        and before.st_ctime_ns == info.st_ctime_ns and before.st_mtime_ns == info.st_mtime_ns)
        require(raw.endswith(b'\n'))
        return before, raw

    def heartbeat():
        nonlocal failed
        env = {}
        try:
            require(not failed)
            failed = True
            guard()
            sources()
            graph = transport.render_graph(ENV_FILE, identity, ROOT)
            roles = transport.verify_control_graph(operation, graph)
            require(transport.verify_original_roles(identity, graph, pin['release']['operation']) == roles)
            image, = json.loads(_docker('image', 'inspect', session['controlImage']))
            retention = {} if before_retention else _sms_checkpoint_retention(lock=lock, session=session, stage=stage)
            args, env = _drained_command(session=session, identity=identity, graph=graph, image_inspect=image,
                                         action='heartbeat', after_retention=after_retention,
                                         retention_sha256=retention.get('DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256'))
            require(all(env[key] == value for key, value in retention.items()))
            _render_checkpoint(args, env, graph, identity)
            guard()
            prior, prefix = journal_bytes()
            previous = json.loads(prefix.rstrip(b'\n').rsplit(b'\n', 1)[-1], object_pairs_hook=_unique)
            require(previous['deploymentId'] == operation and previous['phase'] == phase)
            # The control response includes the raw lease token. Never capture or log it.
            started = datetime.now(timezone.utc)
            result = subprocess.run(args, cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
            require(result.returncode == 0)
            guard()
            sources()
            if not before_retention:
                require(_sms_checkpoint_retention(lock=lock, session=session, stage=stage) == retention)
            current, raw = journal_bytes()
            require(os.path.samestat(prior, current) and raw.startswith(prefix))
            added = raw[len(prefix):]
            require(added.count(b'\n') == 1)
            event = json.loads(added, object_pairs_hook=_unique)
            digest = event.pop('hash')
            require(hashlib.sha256(json.dumps(event, separators=(',', ':'), ensure_ascii=False,
                                              allow_nan=False).encode()).hexdigest() == digest)
            require(event['deploymentId'] == operation and event['phase'] == phase
                    and event['event'] == 'lease-heartbeat' and event['previousHash'] == previous['hash']
                    and event['sequence'] == previous['sequence'] + 1)
            stamp = event['details']['leaseExpiresAt']
            require(re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z', stamp))
            expires = datetime.strptime(stamp, '%Y-%m-%dT%H:%M:%S.%fZ').replace(tzinfo=timezone.utc)
            now = datetime.now(timezone.utc)
            require(started - timedelta(milliseconds=1) <= expires - timedelta(milliseconds=1200000) <= now
                    and expires > now + timedelta(seconds=30) and lock.check() == held)
            failed = False
            return True
        except Exception:
            raise RuntimeError('ERP_SMS_HEARTBEAT_HOLD') from None
        finally:
            env.clear()

    return heartbeat
