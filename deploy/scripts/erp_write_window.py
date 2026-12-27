"""Passive, bounded PostgreSQL read. No release authority or row contents in output."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time


def require(ok):
    if not ok:
        raise ValueError('inconclusive')


def digest(data):
    return hashlib.sha256(data).hexdigest()


def cancellation_fields(left, right, head, link):
    """Match one opaque browser acknowledgement. Never return business values."""
    require(all(re.fullmatch('[1-9][0-9]{12}', x) for x in (left, right)) and int(left) < int(right))
    require(all(re.fullmatch('[a-f0-9]{64}', x) for x in (head, link)))
    return f"""'sample', (SELECT json_build_object('matches',count(*),'digest',
             CASE WHEN count(*)=1 THEN min(fingerprint) ELSE NULL END)
        FROM (SELECT encode(sha256(convert_to(jsonb_build_array('{head}',to_jsonb(c),
                 to_jsonb(n),to_jsonb(a))::text,'UTF8')),'hex') AS fingerprint
          FROM public.contract_cancellation_notices n
          JOIN public.sales_contracts c ON n."contractId"=c.id AND n."sourceContractId"=c.id
            AND n."customerId"=c."customerId" AND n."contractNumber"=c."contractNumber"
          JOIN public.contract_cancellation_notice_attempts a ON a."noticeId"=n.id
          WHERE n."createdAt" >= to_timestamp({left}/1000.0) AT TIME ZONE 'UTC'
            AND n."createdAt" < to_timestamp({right}/1000.0) AT TIME ZONE 'UTC'
            AND c.status='CANCELLED' AND c."partnerCaseId" IS NULL
            AND n.status='SENT' AND n."attemptCount"=1 AND n."eventKey" LIKE 'ordinary-cancel:%'
            AND a.status='SENT' AND a.sequence=1 AND a."providerMessageId" ~ '^[1-9][0-9]*$'
            AND a."createdAt">=n."createdAt" AND a."completedAt">=a."createdAt"
            AND NOT EXISTS (SELECT FROM public.contract_cancellation_notice_attempts other
              WHERE other."noticeId"=n.id AND other.id<>a.id)
            AND NOT EXISTS (SELECT FROM public.contract_cancellation_notices extra
              WHERE extra."contractId"=c.id AND extra.id<>n.id AND extra."createdAt">=n."createdAt")
            AND encode(sha256(convert_to(concat_ws('|','erp-cancellation-v1','{head}',c.id,
                 n.id,a.id,a."providerMessageId"),'UTF8')),'hex')='{link}'
          LIMIT 2) evidence)"""


def read_window():
    require(os.getuid() == 0 and sys.flags.isolated and sys.flags.dont_write_bytecode)
    require(len(sys.argv) in (5, 7))
    _, operator, arm, left, right, *event = sys.argv
    require(re.fullmatch('[a-f0-9]{40}', operator) and re.fullmatch('[a-f0-9]{64}', arm))
    require(all(re.fullmatch('[1-9][0-9]{12}', x) for x in (left, right)))
    now = time.time_ns() // 1000000
    require(now - 3600000 <= int(left) < int(right) < now)
    scripts = Path('/var/lib/sabalan-blue-green') / ('operator-' + operator) / 'deploy/scripts'
    require(scripts.resolve(strict=True) == scripts)
    for folder in (scripts.parents[2], scripts.parents[1], scripts.parent, scripts):
        require(folder.stat().st_uid == 0 and not folder.stat().st_mode & 0o022)
    def git(*args):
        return subprocess.check_output(['/usr/bin/git', '--no-replace-objects', *args],
            cwd=scripts.parents[1], env={'PATH':'/usr/bin:/bin', 'LC_ALL':'C'},
            stderr=subprocess.DEVNULL, timeout=10).decode().strip()
    require(git('rev-parse', 'HEAD') == operator and not git('status','--porcelain','--ignored'))
    sys.path.insert(0, str(scripts))
    import erp_native_release as native
    from native_host_packages import _lock
    pg = native.pg
    root = native.ROOT
    lock = _lock()
    require(not os.path.lexists(root / 'reports/deploy/active-deployment-session.json'))
    require(not os.path.lexists(native.STATE / 'system-recovery-backup-active.json'))
    host = native.observer()
    host.units(True)
    pin, folder, pid = host.observe(False)
    require(host.pin_digest(pin) == arm and 'privateGreen' not in pin['release'])
    authority = host.authority_file(native.STATE, pin)
    require(host.readiness(pin, host.owner.read_state(authority)[0], os.listdir(folder)) == 'ARMED')
    identity = pg.verify()
    require(identity['database'] == 'sabalanerp' and identity['auth'] == 'scram'
            and identity['peerRole'] == identity['operator'])
    fields = []
    for key, table in [('attendance', 'attendance_day_completions'), ('events', 'notification_events')]:
        fields.append(f"""'{key}', (SELECT json_build_object('count',count(*),
            'digest',encode(sha256(string_agg(h,''::bytea ORDER BY h)),'hex'))
          FROM (SELECT sha256(convert_to(to_jsonb(t)::text,'UTF8')) AS h
            FROM public.{table} t WHERE t."createdAt" >= to_timestamp({left}/1000.0) AT TIME ZONE 'UTC'
            AND t."createdAt" < to_timestamp({right}/1000.0) AT TIME ZONE 'UTC'
            LIMIT 10001) hashes)""")
    if event:
        edge = pin['release']['erpEdge']
        require(re.fullmatch('[a-f0-9]{64}', edge['head']))
        fields = [cancellation_fields(left, right, *event)]
    sql = f"""BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
      SET LOCAL search_path=pg_catalog;
      SET LOCAL timezone='UTC';
      SET LOCAL lock_timeout='200ms';
      SET LOCAL statement_timeout='3s';
      SELECT json_build_object('oid',d.oid::text,'system',(pg_control_system()).system_identifier::text,
        'observed',floor(extract(epoch from transaction_timestamp())*1000)::bigint,
        {','.join(fields)})
      FROM pg_database d WHERE d.datname=current_database() AND current_database()='sabalanerp'
      AND current_setting('transaction_read_only')='on' AND NOT pg_is_in_recovery()
      AND inet_server_addr() IS NULL;
      ROLLBACK;"""
    row = pg.bounded_query([pg.PSQL,'-XwqAt','-v','ON_ERROR_STOP=1','-h',pg.SOCKET,
                            '-p','5432','-U',identity['operator'],'-d',
                            f"dbname=sabalanerp require_auth=scram-sha-256 passfile={pg.BASE}/pgpass",
                            '-c',sql])
    oid, system = row.pop('oid'), row.pop('system')
    require(oid == pin['release']['oid'] == identity['databaseOid']
            and system == pin['release']['system'] == identity['systemIdentifier'])
    require(int(right) < row['observed'] <= int(left) + 3600000)
    require(pg.verify() == identity and host.observe(False) == (pin,folder,pid)
            and host.owner.read_state(authority)[0] == pin and _lock() == lock)
    if event:
        sample = row['sample']
        require(sample['matches'] == 1 and re.fullmatch('[a-f0-9]{64}', sample['digest']))
        return dict(sample, format='sabalan-cancellation-rows/v1', productionAdmission=False,
                    database=digest((system + ':' + oid).encode()), arm=arm, head=edge['head'],
                    greenHead=event[0], link=event[1], since=int(left), until=int(right), observed=row['observed'])
    require(all(0 <= row[k]['count'] <= 10000 for k in ('events','attendance')))
    return dict(row, format='sabalan-write-window/v1', productionAdmission=False, arm=arm,
                database=digest((system + ':' + oid).encode()), since=int(left), until=int(right))


if __name__ == '__main__':
    try:
        print(json.dumps(read_window(),sort_keys=True))
    except Exception:
        sys.exit('ERP_WRITE_WINDOW_INCONCLUSIVE')
