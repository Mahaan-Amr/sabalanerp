"""Read-only exchange projection for NativeAdvisory._query on its original session."""

import re

import native_postgres as pg


def _exchange_pair_sql(*, pin, operation, session, journal):
    """Bind once to the owner's independently checked FILES_PROMOTED observation.

    The owner must bracket _restore_identity's files_promoted(journal[-1])
    with identical _restore_journal results. Keep this binding for the session.
    Project its result alongside the existing lock proof using activity alias a.
    Only advance previous after verifying the complete response and host binding.
    """
    from erp_native_release import RELEASE

    try:
        pg.check_identity(pin, pin)
        pid, birth, database, cluster = session
        staged, safety, catalog, _ = journal
        source = catalog['source']
        old = pin['databaseOid']
        new = catalog['database']['oid']
        before = dict(name='sabalanerp', oid=old, systemIdentifier=pin['systemIdentifier'])
        if not (pin['auth'] == 'scram' and pin['database'] == before['name']
                and database == 'postgres' and cluster == pin['systemIdentifier']
                and type(pid) is int and 0 < pid <= 2147483647
                and re.fullmatch(r'[0-9]+[.][0-9]{6}', birth)
                and re.fullmatch(RELEASE, operation)
                and re.fullmatch('sabalan_restore_[a-f0-9]{12}', staged)
                and re.fullmatch('sabalan_safety_[a-f0-9]{12}', safety)
                and re.fullmatch('[1-9][0-9]{0,9}', new)
                and old != new and max(int(old), int(new)) <= 4294967295
                and catalog['format'] == 'sabalan-protected-catalog-restore/v1'
                and catalog['operationId'] == 'rollback-' + operation
                and source['deploymentId'] == operation and source['database'] == before
                and catalog['database'] == dict(before, oid=new)):
            raise ValueError
    except Exception:
        raise ValueError('ERP_SMS_EXCHANGE_PAIR_UNPROVEN') from None

    owner = pin['operator']

    def projection(previous):
        if previous not in (None, 'before', 'after'):
            raise ValueError('ERP_SMS_EXCHANGE_DIRECTION_UNPROVEN')
        # First sample must be before. Once after is observed, before is fatal.
        return f"""COALESCE((
            SELECT CASE
              WHEN {previous != 'after'} AND src.datname='sabalanerp' AND dst.datname='{staged}'
                AND src.datconnlimit=-1 AND dst.datconnlimit=0
                AND NOT EXISTS (SELECT FROM pg_catalog.pg_database WHERE datname='{safety}')
                THEN 'before'
              WHEN {previous is not None} AND src.datname='{safety}' AND dst.datname='sabalanerp'
                AND src.datconnlimit=0 AND dst.datconnlimit=-1
                AND NOT EXISTS (SELECT FROM pg_catalog.pg_database WHERE datname='{staged}')
                THEN 'after'
            END
            FROM pg_catalog.pg_database src CROSS JOIN pg_catalog.pg_database dst
            JOIN pg_catalog.pg_roles r ON r.oid=dst.datdba
            WHERE src.oid={old}::oid AND dst.oid={new}::oid
              AND src.datallowconn AND dst.datallowconn AND NOT src.datistemplate AND NOT dst.datistemplate
              AND src.datdba=r.oid AND r.rolname=current_user AND r.rolsuper AND r.rolcanlogin
              AND session_user=current_user AND current_user='{owner}'
              AND a.pid=pg_backend_pid() AND a.pid={pid} AND extract(epoch FROM a.backend_start)={birth}::numeric
              AND a.datname='postgres' AND a.usename=current_user AND a.client_addr IS NULL
              AND a.application_name='sabalan-lock-{operation}'
              AND (pg_catalog.pg_control_system()).system_identifier::text='{cluster}'
        ), 'invalid')"""

    return projection
