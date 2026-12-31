"""Private SMS owner check at the verified remote checkpoint and mutation boundaries.

Call before spawning the migration, then after the child has exited. A
parallel observer would violate nativeSmsAuthority's exclusive client check.
The child's transaction, ledger locks and post-commit catalog verification
remain separate requirements. No grant or release admission is returned.
"""
import hashlib
import json
import os
import re
import stat

import native_postgres as pg
from native_advisory import InheritedHost
from native_lease import holder_sql
from erp_native_checkpoint import PAPER, PAPER_SHA256
from erp_native_release import ROOT, STATE, observer


def _require(ok):
    if not ok:
        raise ValueError('ERP_SMS_LEASE_UNPROVEN')


def _unique(pairs):
    result = dict(pairs)
    _require(len(result) == len(pairs))
    return result


def _private(host, file, mode, limit):
    host.trusted(file)
    pg.owned(file, stat.S_ISREG, mode)
    before = file.lstat()

    def pin(info):
        return (info.st_dev, info.st_ino, info.st_size, info.st_ctime_ns, info.st_mtime_ns)

    _require(0 < before.st_size <= limit)
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        _require(pin(os.fstat(fd)) == pin(before))
        raw = os.read(fd, limit + 1)
        _require(len(raw) == before.st_size and pin(os.fstat(fd)) == pin(file.lstat()) == pin(before))
    finally:
        os.close(fd)
    return json.loads(raw.decode('utf-8'), object_pairs_hook=_unique), (pin(before), hashlib.sha256(raw).digest())


def _sms_lease(*, lock, session, identity, advisory_pid):
    return _read_sms_lease(lock, session, identity, advisory_pid, phase='MUTATION_STARTED')


def _sms_remote_lease(*, lock, session, identity, advisory_pid):
    return _read_sms_lease(lock, session, identity, advisory_pid, phase='REMOTE_CHECKPOINT_VERIFIED')


def _read_sms_lease(lock, session, identity, advisory_pid, *, phase, admitted=False, return_report=None):
    return _checkpoint_lease(lock, session, identity, advisory_pid, phase=phase, admitted=admitted,
                             return_report=return_report)


def _cheque_predicate(session):
    qualification = session['customerChequeQualification']
    manifest = qualification['manifestSha256']
    _require(set(qualification) == {'receipt', 'lifecycle', 'manifestSha256'}
             and qualification['receipt'] is True and qualification['lifecycle'] is True
             and re.fullmatch('[a-f0-9]{64}', manifest))
    return f'''AND d."customerChequeAdmission" = jsonb_build_object(
        'format','sabalan-customer-cheque-admission/v1','deploymentId',d.id,'releaseId',d."releaseId",
        'buildCommit',d."targetCommit",'checkpointSha256',c->>'checksum',
        'receipt',true,'lifecycle',true,'manifestSha256','{manifest}'::text)'''


def _runtime_clients(actors):
    return _client_predicates(actors, closed=False)


def _client_predicates(actors, *, closed):
    # The caller binds both claim digests and namespaces before and after SQL.
    _require(type(actors) is tuple and len(actors) in (1, 2)
             and len({name for name, _ in actors}) == len(actors)
             and len({digest for _, digest in actors}) == len(actors))
    predicates = []
    for namespace, digest in actors:
        _require(re.fullmatch('sabalan-rt-[a-f0-9]{48}', namespace)
                 and re.fullmatch('[a-f0-9]{64}', digest))
        predicates.append(f"""(backend_type='client backend' AND datname=current_database()
               AND usename='sabalan_application_runtime' AND client_addr IS NULL
               AND application_name='{namespace}')""")
    if closed:
        _require(len(predicates) == 2)
        predicates[1] = "(" + predicates[1] + " AND state='idle' AND xact_start IS NULL)"
    clients = 'AND (' + ' OR '.join(predicates) + ') IS NOT TRUE'
    required = predicates[:1] if closed else predicates
    present = ' '.join('AND EXISTS (SELECT FROM pg_stat_activity WHERE ' + sql + ')' for sql in required)
    visibility = f"""AND current_setting('track_activities')='on'
      AND EXISTS (SELECT FROM pg_roles WHERE rolname=current_user AND
                  (rolsuper OR pg_has_role(current_user,'pg_read_all_stats','USAGE')))
      {present}
      AND (SELECT count(*) FROM pg_stat_activity WHERE backend_type='client backend')
           < current_setting('max_connections')::integer * 0.85"""
    return clients, visibility


def _maintenance_stamp(host, operation):
    from erp_sms_checkpoint_marker import _DIRECTORY
    file = _DIRECTORY / 'deployment-maintenance.json'
    try:
        file.lstat()
    except FileNotFoundError:
        return None
    marker, stamp = _private(host, file, 0o600, 8192)
    _require(marker['deploymentId'] == operation == 'deploy-' + marker['releaseId'])
    return stamp


def _confirm_closed_api(actors, marker):
    from native_source import _docker
    # This retained API rejects requests before Prisma when the marker is present.
    # Read its own mount and revalidate the same two claims around the HTTP probe.
    program = r"""
const fs=require('node:fs'), hash=b=>require('node:crypto').createHash('sha256').update(b).digest('hex');
const root='/app/recovery-coordination/', [worker,api,marker]=process.argv.slice(1);
const slot=hash(process.env.ERP_API_BUILD_ID);
function verify(){
 const read=name=>fs.readFileSync(root+name);
 const raw=read('erp-api/'+slot+'/deployment-runtime-native.json');
 const claim=JSON.parse(raw);
 if(hash(raw)!==api || claim.phase!=='ACTIVE' || claim.role!=='erp-api' || claim.workerSha256!==worker ||
    hash(read('deployment-runtime-native.json'))!==worker || hash(read('deployment-maintenance.json'))!==marker ||
    claim.buildId!==process.env.ERP_API_BUILD_ID || claim.commit!==process.env.APP_COMMIT ||
    claim.guardian.pidNamespace!==fs.readlinkSync('/proc/1/ns/pid') ||
    claim.guardian.startTicks!==fs.readFileSync('/proc/1/stat','utf8').split(') ').at(-1).split(' ')[19])throw Error();
}
(async()=>{
 verify();
 const r=await fetch('http://127.0.0.1:5000/api/ready',{redirect:'error',signal:AbortSignal.timeout(2000)});
 if(r.status!==503 || JSON.stringify(await r.json())!=='{"ready":false}')throw Error();
 verify();
 process.stdout.write('closed');
})().catch(()=>process.exitCode=1);
"""
    service = 'sabalanerp-backend-api-eef95fa19bdf392147f29ef40d825e292a10511308981c54-1'
    _require(_docker('exec', service, 'node', '-e', program, actors[0][1], actors[1][1], marker) == b'closed')


def _observed_clients(host, operation, actors):
    clients, visibility = _runtime_clients(actors)
    if len(actors) != 2:
        return clients, visibility, lambda: None
    stamp = _maintenance_stamp(host, operation)

    def verify():
        _require(_maintenance_stamp(host, operation) == stamp)

    if stamp is not None:
        _confirm_closed_api(actors, stamp[1].hex())
        verify()
        # The Worker must be visible. Any retained API connections must be
        # idle outside a transaction. All other clients are still rejected.
        clients, visibility = _client_predicates(actors, closed=True)
    return clients, visibility, verify


def _gate_report_pin(pin):
    _require(type(pin) is dict and set(pin)=={'checkpoint','started','paper','receipt','digest','size'}
             and type(pin['size']) is int and 0 < pin['size'] <= 8*1024**2
             and re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z',pin['started'])
             and (pin['receipt'] is None or re.fullmatch('[a-f0-9]{64}',pin['receipt']))
             and all(re.fullmatch('[a-f0-9]{64}',pin[k]) for k in ('checkpoint','paper','digest')))


def _check_lease_snapshot(read, facts, committed):
    # A report read already carries the checkpoint hash, its byte length
    # (checked in read), paper receipt, original start and protected receipt.
    # Compare both pins in the same SQL snapshot, including after a renewal.
    if committed is None:
        _require(read(0, 0) == (facts, b''))
    else:
        _gate_report_pin(committed)
        _require(all(committed[k] == facts[k] for k in ('checkpoint','started','paper','receipt'))
                 and facts['digest'] == facts['checkpoint']
                 and read(0, 0, True) == (committed, b''))


def _checkpoint_lease(lock, session, identity, advisory_pid, *, phase, admitted=False, worker=None, pair=None, return_report=None):
    """Only the live release owner can replace full quiet with a bound Worker."""
    try:
        _require(type(phase) is str and phase in ('SERVICES_DRAINED', 'LOCAL_CHECKPOINT_VERIFIED',
                                                  'REMOTE_CHECKPOINT_VERIFIED', 'MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED', 'GATES_PASSED'))
        _require((phase == 'GATES_PASSED') == (return_report is not None))
        if return_report is not None:
            _require(not admitted)
            _gate_report_pin(return_report)
        _require(type(lock) is InheritedHost and type(session) is dict and type(identity) is dict
                 and type(advisory_pid) is int and advisory_pid > 1)
        held = lock.check()
        host = observer()
        operation = session['deploymentId']
        target = session['targetCommit']
        previous = session['rollbackReleaseSet']['backend']
        _require(re.fullmatch(r'deploy-[A-Za-z0-9_-]{1,43}', operation)
                 and session['releaseId'] == operation[7:] and re.fullmatch('[a-f0-9]{40}', target)
                 and session['phase'] == phase and session['bootstrap'] is False
                 and type(session['owner']) is str and session['owner']
                 and re.fullmatch('[a-f0-9]{64}', session['leaseToken'])
                 and re.fullmatch('sha256:[a-f0-9]{64}', previous)
                 and re.fullmatch('sha256:[a-f0-9]{64}', session['controlImage'])
                 and previous != session['controlImage'])
        database = identity.copy()
        _require(database['database'] == 'sabalanerp' and database['auth'] == 'scram'
                 and database['operator'] == database['peerRole'] != 'sabalan_application_runtime'
                 and re.fullmatch('[a-z_][a-z0-9_]{0,62}', database['operator']))
        token = hashlib.sha256(session['leaseToken'].encode('ascii')).hexdigest()
        owner = hashlib.sha256(session['owner'].encode('utf-8')).hexdigest()
        active = ROOT / 'reports/deploy/active-deployment-session.json'
        advisory = STATE / ('edge-advisory-' + operation + '.json')

        clients = ''
        visibility = ''
        _require(worker is None or pair is None)
        observer_fn = worker if pair is None else pair
        if observer_fn is not None:
            _require(phase in ('RELEASE_STARTED','GATES_PASSED') and callable(observer_fn))
            actors = (worker(),) if pair is None else pair()
            _require(type(actors) is tuple and len(actors) == (1 if pair is None else 2))
            _runtime_clients(actors)
            clients, visibility = '__CLIENTS__', '__VISIBILITY__'

        def binding():
            if observer_fn is not None:
                _require(((worker(),) if pair is None else pair()) == actors)
            _require(lock.check() == held and identity == database)
            current, active_pin = _private(host, active, 0o600, 1024**2)
            receipt, receipt_pin = _private(host, advisory, 0o400, 4096)
            _require(current == session and type(receipt['holder']) is int
                     and receipt['holder'] == advisory_pid and type(receipt['session']) is list)
            os.kill(advisory_pid, 0)
            pin, uid, gid = pg.preflight()
            pg.check_identity(pin, database)
            condition = holder_sql(operation, pin, receipt['session'])
            pid = receipt['session'][0]
            server = pg.process(uid, gid)
            _require(pid > 1 and server[0] == database['pid'] and lock.check() == held)
            return active_pin, receipt_pin, server, condition, pid, receipt['session'][1]

        _require(lock.check() == held and pg.verify() == database)
        initial = binding()
        condition, pid, birth = initial[-3:]
        # Bind the actual committed decision to the very same checkpoint,
        # holder and quiet snapshot. Never project financial data to stdout.
        _require(type(admitted) is bool and (not admitted or phase == 'MIGRATIONS_APPLIED'))
        admission = ''
        if admitted or phase in ('RELEASE_STARTED','GATES_PASSED'):
            admission = _cheque_predicate(session)
        # All interpolated values are checked identifiers, integers or digests.
        # Read only one bounded chunk per query. Bind all chunks to the
        # exact PostgreSQL JSONB bytes and the same lease and advisory holder.
        # Bind the original protected receipt before the gate writer runs.
        # Only the paired runtime can compare a newly committed report.
        protected = ''
        if pair is not None or return_report is not None:
            protected = '''AND NOT (coalesce(d."reportJson",'{}'::jsonb) ? 'firstRoleCutoverAcl')'''
        query = f"""BEGIN READ ONLY;
          SET LOCAL search_path=pg_catalog;
          SET LOCAL lock_timeout='1s';
          SET LOCAL statement_timeout='5s';
          SELECT json_build_object('checkpoint',encode(sha256(convert_to(c::text,'UTF8')),'hex'),
            'receipt',encode(sha256(convert_to((d."reportJson"->'sepidarPartyEffectiveDates')::text,'UTF8')),'hex'),
            'checkpointBytes',octet_length(convert_to(c::text,'UTF8')),
            'size',octet_length(payload),
            'digest',encode(sha256(payload),'hex'),
            'chunk',encode(substring(payload FROM __OFFSET__ FOR __LIMIT__),'hex'),
            'started',to_char(d."startedAt",'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
            'paper',(SELECT encode(sha256(convert_to(logs,'UTF8')),'hex')
                       FROM public._prisma_migrations WHERE migration_name='{PAPER}'
                       AND applied_steps_count=1 AND rolled_back_at IS NULL
                       AND finished_at IS NOT NULL AND checksum='{PAPER_SHA256}'))
          FROM public.deployment_operations d
          CROSS JOIN LATERAL (SELECT d."checkpointJson" AS c) AS metadata
          CROSS JOIN LATERAL (SELECT convert_to((__DOCUMENT__)::text,'UTF8') AS payload) AS document
          WHERE ({condition}) {admission} {protected} AND current_setting('transaction_read_only')='on'
            AND EXISTS (SELECT FROM pg_stat_activity WHERE pid={pid} AND client_addr IS NULL)
            AND NOT EXISTS (SELECT FROM pg_prepared_xacts) {visibility}
            AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE pid NOT IN (pg_backend_pid(),{pid})
              AND backend_type IN ('client backend','logical replication worker','parallel worker','walsender') {clients})
            AND d.id='{operation}' AND d."releaseId"='{operation[7:]}' AND d."targetCommit"='{target}'
            AND d.phase='__LEASE_PHASE__' AND d."activeKey"='production' AND d."completedAt" IS NULL
            AND sha256(convert_to(d.owner,'UTF8'))=decode('{owner}','hex')
            AND sha256(convert_to(d."leaseToken",'UTF8'))=decode('{token}','hex')
            AND d."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') + interval '30 seconds'
            AND c->>'deploymentId'=d.id AND c->>'releaseId'=d."releaseId" AND c->>'targetCommit'=d."targetCommit"
            AND c->'sourceDatabase'=jsonb_build_object('name',current_database(),'oid','{database["databaseOid"]}'::text,
                'systemIdentifier',(pg_control_system()).system_identifier::text)
            AND c->'rollbackReleaseSet'->>'backend'='{previous}'
            AND c->>'captureMethod'='PROTECTED_MAINTENANCE_COMPLETE'
            AND c @> '{{"localVerified":true,"remoteVerified":true,"restoreVerified":true,
                "localRestoreVerified":true,"manifestReadable":true}}'::jsonb
            AND c->>'checksum' ~ '^[a-f0-9]{{64}}$' AND c->>'directCatalogReceiptSha256' ~ '^[a-f0-9]{{64}}$'
            AND jsonb_typeof(c->'remotePath')='string' AND length(c->>'remotePath')>0
            AND jsonb_typeof(c->'remoteFingerprint')='object'
            AND c->'remoteFingerprint'->'size'=c->'size' AND jsonb_typeof(c->'size')='number'
            AND (c->>'size')::numeric>0 AND jsonb_typeof(c->'remoteFingerprint'->'mtimeMs')='number'
            AND (c->'remoteFingerprint'->>'mtimeMs')::numeric>0
            AND c->'compatibility' @> '{{"local":{{"compatible":true}},"remote":{{"compatible":true}}}}'::jsonb
            AND NOT (c ?| ARRAY['smsInstallation','syntheticBinding','accountingRowsSha256']);
          ROLLBACK;"""
        failed = False
        def read(offset, size, report=False):
            _require(binding() == initial)
            _require(not report or pair is not None or return_report is not None)
            document = '''d."reportJson" - 'sepidarPartyEffectiveDates' ''' if report else 'c'
            sql = query.replace('__LEASE_PHASE__', phase).replace('__DOCUMENT__', document)
            if observer_fn is not None:
                allowed, required, verify_marker = _observed_clients(host, operation, actors)
                sql = sql.replace('__CLIENTS__', allowed).replace('__VISIBILITY__', required)
            sql = sql.replace('__OFFSET__', str(offset + 1)).replace('__LIMIT__', str(size))
            row = pg.bounded_query([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET,
                                    '-p', '5432', '-U', database['operator'], '-d',
                                    f"dbname=sabalanerp require_auth=scram-sha-256 passfile={pg.BASE}/pgpass",
                                    '-c', sql])
            if observer_fn is not None:
                verify_marker()
            checkpoint_bytes = row.pop('checkpointBytes')
            _require(type(checkpoint_bytes) is int and checkpoint_bytes == (facts['size'] if report else row['size']))
            _require(type(row) is dict and set(row) == {'checkpoint','size','chunk','started','paper','digest','receipt'}
                     and re.fullmatch('[a-f0-9]{64}', row['digest'])
                     and (row['receipt'] is None or re.fullmatch('[a-f0-9]{64}', row['receipt']))
                     and re.fullmatch('[a-f0-9]{64}', row['checkpoint'])
                     and re.fullmatch('[a-f0-9]{64}', row['paper'])
                     and type(row['size']) is int and 0 < row['size'] <= 64 * 1024**2
                     and binding() == initial)
            chunk = bytes.fromhex(row.pop('chunk'))
            _require(len(chunk) == min(size, row['size'] - offset))
            return row, chunk

        facts, first = read(0, 384 * 1024)
        raw = bytearray(first)
        while len(raw) < facts['size']:
            observed, chunk = read(len(raw), 384 * 1024)
            _require(observed == facts)
            raw.extend(chunk)
        _require(hashlib.sha256(raw).hexdigest() == facts['checkpoint'] == facts['digest'])
        checkpoint = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique)
        _require(checkpoint['directCatalogReceiptSha256'] == facts['paper'])

        committed = return_report.copy() if return_report is not None else None
        # The paired reader can follow only a transition and one heartbeat
        # per phase, in command order, under the same retained observations.
        cuts = iter(('GATES_PASSED', 'GATES_PASSED', 'TRAFFIC_OPENED', 'TRAFFIC_OPENED'))

        def recheck(report=None, phase_cut=None):
            nonlocal failed, committed, session, phase, initial
            _require(not failed)
            failed = True
            try:
                _require(return_report is None or (report is None and phase_cut is None))
                if phase_cut is not None:
                    from erp_sms_checkpoint import _same_json
                    current, stamp, _ = phase_cut
                    expected = next(cuts)
                    _require(pair is not None and report is None and committed is not None
                             and _same_json(current, dict(session, phase=expected)))
                    if phase != expected:
                        _require(stamp[0][0] == initial[0][0][0] and stamp[0][1] != initial[0][0][1])
                        session = current.copy()
                        phase = expected
                        initial = (stamp, *initial[1:])
                    _require(initial[0] == stamp)
                if report is not None:
                    _check_lease_snapshot(read, facts, committed)
                    from erp_sms_checkpoint import _same_json
                    _require(pair is not None and type(report) is dict and committed is None)
                    result, data = read(0, 384 * 1024, True)
                    _require(result['size'] <= 8 * 1024**2 and all(result[k] == facts[k]
                             for k in ('checkpoint', 'started', 'paper', 'receipt')))
                    content = bytearray(data)
                    while len(content) < result['size']:
                        observed, part = read(len(content), 384 * 1024, True)
                        _require(observed == result)
                        content.extend(part)
                    _require(hashlib.sha256(content).hexdigest() == result['digest']
                             and _same_json(json.loads(content.decode('utf-8'), object_pairs_hook=_unique), report))
                    committed = result
                _check_lease_snapshot(read, facts, committed)
                failed = False
                if report is not None:
                    return committed.copy()
            except Exception:
                raise ValueError('ERP_SMS_LEASE_UNPROVEN') from None

        recheck()
        return recheck, checkpoint, facts['started'], facts['paper'], pid, birth
    except Exception:
        raise ValueError('ERP_SMS_LEASE_UNPROVEN') from None
