"""Validate the original protected deployment session and host journal."""
import hashlib
import json
from pathlib import Path
import stat

from docker_engine_controller import require
import native_checkpoint as archive
import native_postgres as pg
from native_lease import LeaseSQL


ROOT = Path('/opt/sabalanerp')
ENV = ROOT / 'deploy/.env.prod'
REPORTS = ROOT / 'reports/deploy'
MARKER = Path('/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data/deployment-maintenance.json')
ACTIVE = {'active-deployment-session.json', 'active-deployment.jsonl'}


def _read(path, mode, limit):
    info = archive._snapshot(path)
    require(info.st_uid == 0 and stat.S_IMODE(info.st_mode) == mode and info.st_size <= limit)
    raw = path.read_bytes()
    require(archive._identity(archive._snapshot(path)) == archive._identity(info))
    return raw


def _session():
    session = archive._parse(_read(REPORTS / 'active-deployment-session.json', 0o600, 1048576))
    marker = archive._parse(_read(MARKER, 0o600, 65536))
    require(all(marker[key] == session[key] for key in ('deploymentId', 'releaseId')))
    verify_journal(_read(REPORTS / 'active-deployment.jsonl', 0o600, 8388608),
                   session['deploymentId'], session['phase'])
    return session


def verify_journal(raw, operation, phase):
    events = [('PREFLIGHT', 'deployment-prepared'), ('LEASE_ACQUIRED', 'database-lease-acquired'),
              ('MAINTENANCE_REQUESTED', 'phase-transition'), ('MAINTENANCE_REQUESTED', 'maintenance-activated')]
    for next_phase in ('TRAFFIC_BLOCKED', 'SERVICES_DRAINED', 'LOCAL_CHECKPOINT_VERIFIED',
                       'REMOTE_CHECKPOINT_VERIFIED'):
        if events[-1][0] == phase:
            break
        events.append((next_phase, 'phase-transition'))
    lines = raw.splitlines()
    require(raw.endswith(b'\n') and len(lines) == len(events) and phase == events[-1][0])
    previous = None
    for sequence, (line, event) in enumerate(zip(lines, events), 1):
        row = archive._parse(line)
        digest = row.pop('hash')
        unsigned = json.dumps(row, ensure_ascii=False, allow_nan=False, separators=(',', ':')).encode()
        require(row['sequence'] == sequence and row['deploymentId'] == operation
                and row['previousHash'] == previous and (row['phase'], row['event']) == event
                and hashlib.sha256(unsigned).hexdigest() == digest)
        previous = digest


def owned_reports(fleet):
    """Exclude exactly the active pair owned by this live advisory session."""
    reports = set(REPORTS.iterdir())
    session = _session()
    require(session['deploymentId'] == fleet.operation and session['phase'] == 'MAINTENANCE_REQUESTED'
            and session['releaseId'] == fleet.release and session['targetCommit'] == fleet.commit
            and session['bootstrap'] is False and 'purpose' not in session)
    _, holder, pin = fleet.binding
    lease = LeaseSQL(fleet.operation, session['leaseToken'], fleet.release, fleet.commit)
    sql = f"""
        SELECT json_build_object('owned', true) FROM public.deployment_operations
         WHERE id = '{fleet.operation}' AND "activeKey" = 'production' AND "completedAt" IS NULL
           AND "releaseId" = '{fleet.release}' AND "targetCommit" = '{fleet.commit}'
           AND phase = 'MAINTENANCE_REQUESTED' AND "checkpointJson" IS NULL
           AND sha256(convert_to("leaseToken", 'UTF8')) = decode('{lease._digest}', 'hex')
           AND "leaseExpiresAt" > clock_timestamp() AT TIME ZONE 'UTC' + interval '20 seconds'
           AND ({lease.holder(pin, holder)})
    """
    proof = pg.bounded_query([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET,
                              '-p', '5432', '-U', pin['operator'], '-d',
                              f"dbname={pin['database']} require_auth=scram-sha-256 passfile={pg.BASE}/pgpass",
                              '-c', sql])
    require(proof['owned'] is True and session == _session())
    names = {path.name for path in reports}
    require(ACTIVE <= names)
    return names - ACTIVE
