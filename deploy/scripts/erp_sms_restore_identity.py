"""Read-only native Paper rollback identity observations. No exchange authority."""

from copy import deepcopy
import os
from pathlib import Path
import re
import subprocess
import time

import native_postgres as pg
from native_advisory import InheritedHost
from erp_native_checkpoint import PAPER
from erp_native_release import RELEASE, ROOT, STATE, observer
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_marker import _DIRECTORY
from erp_sms_lease import _private, _require


def _restore_identity(*, lock, guard, holder, proof, identity, session, facts, file_pin, deadline):
    """Bind in _acquire_watched after rollback lease readback, before starting restore.

    Pass the live hold-edge Popen and its original _private result. Call the
    first reader with the owner's _private journal stamp at FILES_PROMOTED,
    then the returned reader at DATABASE_PROMOTED
    before finalization or any pin change. Neither reader renews or replaces
    the holder. Lease, stage contents and continued fencing remain owner checks.
    """
    error = 'ERP_SMS_RESTORE_IDENTITY_UNPROVEN'

    def absent(path):
        try:
            path.lstat()
        except FileNotFoundError:
            return
        raise RuntimeError(error)

    def live():
        _require(os.getpid() == parent and lock.check() == held and time.monotonic() < deadline
                 and holder.pid == child and holder.poll() is None and proof == original_proof
                 and identity == database and _same_json(session, rollback)
                 and tuple(facts) == original_facts)

    def binding():
        live()
        config, uid, gid = pg.preflight()
        pg.check_identity(config, database)
        server = pg.process(uid, gid)
        _require(server[0] == database['pid'] and _private(host, receipt, 0o400, 4096) == original_proof)
        host.trusted(_DIRECTORY, True)
        directory = _DIRECTORY.lstat()
        current, session_pin = _private(host, active, 0o600, 1024**2)
        marker, marker_pin = _private(host, _DIRECTORY / 'deployment-maintenance.json', 0o600, 8192)
        _require(_same_json(current, rollback) and marker['deploymentId'] == operation
                 and marker['releaseId'] == rollback['releaseId']
                 and _private(host, coordination, 0o600, 64 * 1024**2)[1] == file_pin)
        live()
        return config, server, directory.st_dev, directory.st_ino, session_pin, marker_pin

    try:
        _require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
                 and os.geteuid() == os.getegid() == 0 and type(holder) is subprocess.Popen
                 and type(deadline) is float and 0 < deadline - time.monotonic() <= 900)
        parent, held, child, host = os.getpid(), lock.check(), holder.pid, observer()
        database, rollback, original_proof, original_facts = deepcopy((identity, session, proof, tuple(facts)))
        operation = rollback['deploymentId']
        _require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + rollback['releaseId']
                 and rollback['phase'] == 'ROLLBACK_STARTED' and rollback['bootstrap'] is False
                 and rollback['previousApplicationTopology'] == rollback['targetApplicationTopology'] == 'erp-only'
                 and re.fullmatch('[a-f0-9]{64}', rollback['leaseToken'])
                 and holder.args[-3:] == ['hold-edge', operation, str(parent)] and guard() is None)
        receipt = STATE / ('edge-advisory-' + operation + '.json')
        active = ROOT / 'reports/deploy/active-deployment-session.json'
        coordination = _DIRECTORY / 'deployment-checkpoint.json'
        journal = _DIRECTORY / 'pending-restore.json'
        _, paper, pid, birth = original_facts
        cluster = database['systemIdentifier']
        operator = database['operator']
        _require(database['database'] == 'sabalanerp' and database['auth'] == 'scram'
                 and operator == database['peerRole'] != 'sabalan_application_runtime'
                 and re.fullmatch('[a-z_][a-z0-9_]{0,62}', operator)
                 and type(pid) is int and pid > 1 and re.fullmatch(r'[0-9]+\.[0-9]{6}', birth)
                 and re.fullmatch('[a-f0-9]{64}', paper)
                 and original_proof[0] == dict(holder=child, session=[pid, birth, 'postgres', cluster]))
        initial = binding()
        before = dict(name='sabalanerp', oid=database['databaseOid'], systemIdentifier=cluster)
        document, stamp = _private(host, coordination, 0o600, 64 * 1024**2)
        metadata = document['canonicalMetadata']
        checksum = metadata['checksum']
        _require(stamp == file_pin and metadata['sourceDatabase'] == before
                 and metadata['id'] == metadata['deploymentId'] == operation
                 and metadata['releaseId'] == rollback['releaseId']
                 and metadata['targetCommit'] == rollback['targetCommit']
                 and metadata['directCatalogReceiptSha256'] == paper and re.fullmatch('[a-f0-9]{64}', checksum)
                 and not {'smsInstallation', 'accountingRowsSha256', 'syntheticBinding'}.intersection(metadata))
        absent(journal)
        ready = _DIRECTORY / ('native-rollback-' + operation + '-ready.json')
        absent(ready)
        _require(guard() is None and binding() == initial)
        used = False
    except Exception:
        raise RuntimeError(error) from None

    def compare(observation, promoted):
        record, _ = observation
        staged, safety = record['stagedDatabase'], record['safetyDatabase']
        catalog = record['protectedCatalogRestore']
        after = catalog['database']
        _require(re.fullmatch('sabalan_restore_[a-f0-9]{12}', staged)
                 and re.fullmatch('sabalan_safety_[a-f0-9]{12}', safety)
                 and record['currentDatabase'] == before['name'] and record['packageType'] == 'COMPLETE'
                 and record['preservePackage'] is True and record['checksum'] == checksum
                 and record['operationId'] == 'rollback-' + operation
                 and record['phase'] == ('DATABASE_PROMOTED' if promoted else 'FILES_PROMOTED')
                 and re.fullmatch('[1-9][0-9]{0,9}', after['oid']) and after['oid'] != before['oid']
                 and after == dict(before, oid=after['oid'])
                 and catalog == dict(format='sabalan-protected-catalog-restore/v1',
                                     operationId=record['operationId'], checkpointSha256=checksum, database=after,
                                     source=dict(format='sabalan-protected-catalog-source/v1', deploymentId=operation,
                                                 database=before, migrationName=PAPER, receiptSha256=paper,
                                                 physicalColumns=None)))
        old, new, missing = (safety, 'sabalanerp', staged) if promoted else ('sabalanerp', staged, safety)
        # holder_sql requires a connection to the pinned application OID.
        # Observe both OIDs and the exact advisory backend together on postgres
        # without opening a connection to either database being exchanged.
        sql = f"""BEGIN READ ONLY;
          SET LOCAL search_path=pg_catalog;
          SET LOCAL lock_timeout='1s';
          SET LOCAL statement_timeout='5s';
          SELECT json_build_object('before',src.oid::text,'after',dst.oid::text,
                                   'pid',a.pid,'birth',extract(epoch FROM a.backend_start)::text,
                                   'quiet',NOT EXISTS (SELECT FROM pg_stat_activity WHERE datid IN (src.oid,dst.oid)
                                     AND backend_type IN ('client backend','logical replication worker','parallel worker','walsender')))
          FROM pg_database src CROSS JOIN pg_database dst
          JOIN pg_roles r ON r.oid=dst.datdba
          CROSS JOIN pg_stat_activity a JOIN pg_locks l ON l.pid=a.pid
          WHERE current_database()='postgres' AND session_user=current_user AND current_user='{operator}'
            AND r.rolname=current_user AND r.rolsuper AND r.rolcanlogin AND src.datdba=r.oid
            AND (pg_control_system()).system_identifier::text='{cluster}' AND NOT pg_is_in_recovery()
            AND current_setting('transaction_read_only')='on' AND inet_server_addr() IS NULL
            AND current_setting('listen_addresses')='' AND current_setting('data_directory')='{pg.GUEST}'
            AND current_setting('unix_socket_directories')='{pg.SOCKET}'
            AND current_setting('server_version_num')='150016'
            AND current_setting('hba_file')='/mnt/pg_hba.conf' AND current_setting('ident_file')='/mnt/pg_ident.conf'
            AND src.datname='{old}' AND dst.datname='{new}' AND src.datallowconn AND dst.datallowconn
            AND NOT src.datistemplate AND NOT dst.datistemplate
            AND src.datconnlimit={0 if promoted else -1} AND dst.datconnlimit={-1 if promoted else 0}
            AND NOT EXISTS (SELECT FROM pg_database WHERE datname='{missing}')
            AND NOT EXISTS (SELECT FROM pg_prepared_xacts)
            AND a.pid={pid} AND extract(epoch FROM a.backend_start)={birth}::numeric
            AND a.datname='postgres' AND a.usename=current_user AND a.client_addr IS NULL
            AND a.application_name='sabalan-lock-{operation}' AND l.database=a.datid
            AND l.locktype='advisory' AND l.granted AND l.mode='ExclusiveLock'
            AND l.classid=0 AND l.objid=741936425 AND l.objsubid=1;
          ROLLBACK;"""
        _require(binding() == initial and _private(host, journal, 0o600, 64 * 1024**2) == observation)
        # FILES_PROMOTED precedes the backend's final boundary query and
        # termination of its own clients. Wait only for that transient state.
        until = min(deadline, time.monotonic() + 8)
        while True:
            live()
            row = pg.bounded_query([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET,
                                    '-p', '5432', '-U', operator, '-d',
                                    f'dbname=postgres require_auth=scram-sha-256 passfile={pg.BASE}/pgpass',
                                    '-c', sql])
            quiet = row.pop('quiet')
            _require(row == dict(before=before['oid'], after=after['oid'], pid=pid, birth=birth)
                     and _private(host, journal, 0o600, 64 * 1024**2) == observation and binding() == initial)
            if quiet is True:
                break
            _require(not promoted and quiet is False and time.monotonic() < until)
            time.sleep(0.1)

    def files_promoted(journal_pin):
        nonlocal used
        try:
            _require(not used)
            used = True
            live()
            absent(ready)
            first = _private(host, journal, 0o600, 64 * 1024**2)
            _require(first[1] == journal_pin)
            compare(first, False)
            absent(ready)
            consumed = False
        except Exception:
            raise RuntimeError(error) from None

        def database_promoted():
            nonlocal consumed
            try:
                _require(not consumed)
                consumed = True
                live()
                second = _private(host, journal, 0o600, 64 * 1024**2)
                _require(first[1][0][0] == second[1][0][0] and first[1][0][1] != second[1][0][1]
                         and _same_json(second[0], dict(first[0], phase='DATABASE_PROMOTED')))
                compare(second, True)
            except Exception:
                raise RuntimeError(error) from None

        return database_promoted

    return files_promoted
