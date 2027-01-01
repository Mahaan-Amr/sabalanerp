"""Protected admission and lease ownership for a native, same-application ERP ingress adoption."""
import importlib.util
import select
import stat
import hashlib
import json
import os
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import native_advisory
import native_postgres as pg
import native_postgres_transport as transport
from native_advisory import InheritedHost
from native_source import _docker
from docker_engine_controller import require

ROOT = Path('/opt/sabalanerp')
STATE = ROOT / '.deploy-state'
DIRECT_PAIR = {
    'same-release-host.py': 'cb535b63fa27623b59adec6502321e154d0118bba0073fab4301b2283478a9de',
    'native_postgres.py': 'e0eb82917cbfe49bdb1f5ec50c8e982f9a05b6f79134c3782e0ff285fc0d883d',
}


def paired_direct(recovery):
    """Recognize only the complete reviewed host pair, never a mixed observer."""
    installed = recovery.installed()
    if installed['same-release-host.py'] != DIRECT_PAIR['same-release-host.py']:
        return False
    require(all(installed[k] == v for k, v in DIRECT_PAIR.items()))
    require(recovery.file_digest(HERE / 'native_postgres.py') == DIRECT_PAIR['native_postgres.py'])
    require(hashlib.sha256(recovery.SQL.encode()).hexdigest() ==
            '2722dcbdcdd13d90bf21b72ac0ea227d03eb0e7dcdab0d020ed3889fbe9620ec')
    return True


def observer():
    spec = importlib.util.spec_from_file_location('recovery', HERE / 'same-release-host.py')
    recovery = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(recovery)
    return recovery


def direct_owner():
    recovery = observer()
    require(paired_direct(recovery))
    recovery.units(True)
    recovery.verify_peer_names(set(os.listdir(ROOT / 'deploy/runtime-peer')), True)
    pin, directory, pid = recovery.observe(False)
    require(set(pin['fleet']) == {'backend', 'frontend', 'nginx'} and 'native' in pin['release'])
    authority = recovery.authority_file(STATE, pin)
    require(recovery.readiness(pin, recovery.owner.read_state(authority)[0], os.listdir(directory)) == 'ARMED')
    require(not (STATE / 'erp-blue-green').exists())
    return recovery, pin, directory, pid


def rollback_image(release, identity):
    # The edge never exchanges databases. An exchanged OID requires separate
    # Maintenance lineage proof, even if a checkpoint matches the new name.
    enrolled, _, _ = pg.preflight()
    live = pg.verify()
    pg.check_identity(enrolled, live)
    require(identity == enrolled or identity == live)
    require(identity['database'] == 'sabalanerp')
    from erp_native_checkpoint import catalog_origin
    operation = release['operation']
    origin = '(SELECT oid::text FROM pg_database WHERE datname=current_database())'
    if operation == 'deploy-20261228T153353Z-f7aa9e9013212de8-release':
        origin = catalog_origin(identity)
    require(re.fullmatch(r'deploy-[a-zA-Z0-9_-]{1,43}', operation))
    require(re.fullmatch(r'[0-9a-f]{40}', release['commit']))
    require(identity['systemIdentifier'] == release['system'] and identity['databaseOid'] == release['oid'])
    sql = f"""BEGIN READ ONLY;
        SET LOCAL search_path=pg_catalog;
        SET LOCAL statement_timeout='5s';
        SELECT json_build_object('image',"checkpointJson"->'rollbackReleaseSet'->>'postgres',
            'bytes',pg_database_size(current_database()))
        FROM public.deployment_operations
        WHERE id='{operation}' AND phase='COMPLETED' AND "completedAt" IS NOT NULL AND "activeKey" IS NULL
          AND current_database()='sabalanerp' AND NOT pg_is_in_recovery()
          AND (pg_control_system()).system_identifier::text='{identity['systemIdentifier']}'
          AND EXISTS (SELECT FROM pg_database WHERE datname=current_database() AND oid={identity['databaseOid']})
          AND "targetCommit"='{release['commit']}' AND "checkpointJson"->>'deploymentId'=id
          AND "checkpointJson"->>'releaseId'="releaseId"
          AND "checkpointJson"->>'targetCommit'="targetCommit"
          AND "checkpointJson"->'sourceDatabase'=jsonb_build_object('name',current_database(),
              'oid',{origin},
              'systemIdentifier',(pg_control_system()).system_identifier::text)
          AND "checkpointJson" @> '{{"localVerified":true,"remoteVerified":true,"restoreVerified":true,"manifestReadable":true}}'::jsonb
          AND NOT EXISTS (SELECT FROM public.deployment_operations WHERE "activeKey" IS NOT NULL);
        ROLLBACK;"""
    result = pg.bounded_query([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET, '-p', '5432',
                               '-U', identity['operator'], '-d',
                               f"dbname=sabalanerp require_auth=scram-sha-256 passfile={pg.BASE}/pgpass",
                               '-c', sql])
    image = result['image']
    require(re.fullmatch(r'sha256:[a-f0-9]{64}', image))
    require(_docker('image', 'inspect', '--format', '{{.Id}}', image).decode().strip() == image)
    retired, = json.loads(_docker('inspect', '--type=container', 'sabalanerp-postgres-1'))
    require(retired['Image'] == image and retired['State']['Status'] == 'exited'
            and retired['Config']['Labels']['com.docker.compose.project'] == 'sabalanerp'
            and retired['Config']['Labels']['com.docker.compose.service'] == 'postgres')
    stat = os.statvfs(pg.DATA)
    require(result['bytes'] > 0 and stat.f_bavail * stat.f_frsize >= result['bytes'] * 5 // 4 + 536870912)
    return image


def check_direct(expected_arm):
    from erp_native_checkpoint import check_serving_catalog
    host = InheritedHost()
    recovery, pin, directory, pid = direct_owner()
    require(re.fullmatch('[a-f0-9]{64}', expected_arm) and recovery.pin_digest(pin) == expected_arm)
    identity = pg.verify()
    check_serving_catalog(identity)
    graph = transport.render_graph(ROOT / 'deploy/.env.prod', identity, ROOT)
    digest = transport.verify_control_graph(pin['release']['operation'], graph, pin['fleet']['backend']['container'])
    transport.verify_runtime_login(identity, graph)
    image = rollback_image(pin['release'], identity)
    require(identity == pg.verify() and recovery.observe(False) == (pin, directory, pid))
    host.check()
    return dict(commit=pin['release']['commit'], arm=expected_arm, postgres=image,
                backend=pin['fleet']['backend']['image'], frontend=pin['fleet']['frontend']['image'],
                socketGid=identity['socketGid'], roleDigest=digest.decode().strip())


BASE = Path('/var/lib/sabalan-blue-green')
RELEASE = r'deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release'


def enrollment(mode, bootstrap):
    host = InheritedHost()
    recovery = observer()
    recovery.units(True)
    recovery.verify_peer_names(set(os.listdir(ROOT / 'deploy/runtime-peer')), True)
    # Never overwrite the approvals of an archived edge. For a live preview
    # derive the epoch from the installed policy, never a caller-selected path.
    if mode == 'preview':
        bootstrap = recovery.edge_policy()['bootstrap']
    require(re.fullmatch('[a-f0-9]{64}', bootstrap))
    epoch = BASE / ('qualification-' + bootstrap)
    recovery.trusted(epoch, True)
    approvals = epoch
    if mode == 'preview' and not os.path.lexists(epoch / 'approved-handoff.json'):
        # Already enrolled historical edges used the original global pins.
        approvals = BASE
    file = approvals / 'approved-handoff.json'
    recovery.trusted(file)
    pg.owned(file, stat.S_ISREG, 0o400)
    plan = json.loads(file.read_bytes())
    policy = plan['policy']
    sha = policy['operations']
    require(re.fullmatch('[a-f0-9]{40}', sha))
    stage = BASE / sha
    operator = BASE / ('operator-' + sha)
    require(recovery.private_observer_tree(stage) == policy['observerTreeSha256'])
    if mode == 'preview' and HERE.parents[1] != stage:
        # A reviewed observer update can follow adoption. Keep the mounted
        # edge tree pinned separately and verify both trees on every use.
        rotating = recovery.rotating(recovery.edge_policy())
        successor = approvals / ('approved-rotation.json' if rotating else 'approved-observer.json')
        recovery.trusted(successor)
        pg.owned(successor, stat.S_ISREG, 0o400)
        receipt = json.loads(successor.read_bytes())
        require(receipt['edge'] == sha and re.fullmatch('[a-f0-9]{40}', receipt['operations']))
        if rotating and HERE.parents[1] != BASE / receipt['operations']:
            # This one reader-only successor keeps the existing edge and original approval.
            enrolled = recovery.edge_policy()
            require(recovery.file_digest(successor) == 'a0c9994ce62c5a53c34a756123b64fd39011a589011b98a9034d3df5c5324572')
            require(enrolled['mounted'] == receipt['operations']
                    and enrolled['mountedSha256'] == receipt['observerTreeSha256']
                    and recovery.private_observer_tree(BASE / receipt['operations']) == receipt['observerTreeSha256'])
            updated = approvals / 'approved-reader-ea704bd48011229b.json'
            recovery.trusted(updated)
            pg.owned(updated, stat.S_ISREG, 0o400)
            receipt = json.loads(updated.read_bytes())
            if HERE.parents[1] != BASE / receipt['operations']:
                require(recovery.file_digest(updated) == 'd2133ba57b5c968e2d6c24390322e0f5a599592721cbfa41b0b5edc31abb7903')
                require(recovery.private_observer_tree(BASE / receipt['operations']) == receipt['observerTreeSha256'])
                updated = approvals / 'approved-reader-bd4a7801ce22f0e3.json'
                recovery.trusted(updated)
                pg.owned(updated, stat.S_ISREG, 0o400)
                receipt = json.loads(updated.read_bytes())
            if HERE.parents[1] != BASE / receipt['operations']:
                require(recovery.file_digest(updated) == '590b8fb485fd43ea5f4b4221da8a46c510fdb1d6e40834d9080f92c28edfa5c9')
                require(recovery.private_observer_tree(BASE / receipt['operations']) == receipt['observerTreeSha256'])
                updated = approvals / 'approved-reader-fc9a0a1debadac86.json'
                recovery.trusted(updated)
                pg.owned(updated, stat.S_ISREG, 0o400)
                receipt = json.loads(updated.read_bytes())
            if HERE.parents[1] != BASE / receipt['operations']:
                require(recovery.file_digest(updated) == '05dffc2e4b6422e5740502e45bc9cd54eec6ab8ee1940fe85cc8778e93b3930d')
                require(recovery.private_observer_tree(BASE / receipt['operations']) == receipt['observerTreeSha256'])
                updated = approvals / 'approved-reader-4d902c8cf1305a41.json'
                recovery.trusted(updated)
                pg.owned(updated, stat.S_ISREG, 0o400)
                receipt = json.loads(updated.read_bytes())
            if HERE.parents[1] != BASE / receipt['operations']:
                require(recovery.file_digest(updated) == '53d323bbeb392e47fdf2dd1f6e7ac2d36d4cd2520d47b2807111ba01a1dc1cc4')
                require(recovery.private_observer_tree(BASE / receipt['operations']) == receipt['observerTreeSha256'])
                updated = approvals / 'approved-reader-317163c9197d17b2.json'
                recovery.trusted(updated)
                pg.owned(updated, stat.S_ISREG, 0o400)
                receipt = json.loads(updated.read_bytes())
            if HERE.parents[1] != BASE / receipt['operations']:
                require(recovery.file_digest(updated) == '4e806c5982b1bc927447a3b2a17aa89a7b7f26e3ebd00764a38d41d13e9366b6')
                require(recovery.private_observer_tree(BASE / receipt['operations']) == receipt['observerTreeSha256'])
                updated = approvals / 'approved-reader-47fa17c1b8c54ba9.json'
                recovery.trusted(updated)
                pg.owned(updated, stat.S_ISREG, 0o400)
                receipt = json.loads(updated.read_bytes())
            if HERE.parents[1] != BASE / receipt['operations']:
                require(recovery.file_digest(updated) == '24dff20771c7b3887f41c9bf1dfb4dc901cbe28b8783f0fbc4f8c8d6605c6c0f')
                require(recovery.private_observer_tree(BASE / receipt['operations']) == receipt['observerTreeSha256'])
                updated = approvals / 'approved-reader-d139480a77c299a1.json'
                recovery.trusted(updated)
                pg.owned(updated, stat.S_ISREG, 0o400)
                receipt = json.loads(updated.read_bytes())
            if HERE.parents[1] != BASE / receipt['operations']:
                require(recovery.file_digest(updated) == '32060fa157f82168277e9cb12ff6fab75a58a0eac8b1381a012054f8816aeac4')
                require(recovery.private_observer_tree(BASE / receipt['operations']) == receipt['observerTreeSha256'])
                updated = approvals / 'approved-reader-97df0e26fe8a89d4.json'
                recovery.trusted(updated)
                pg.owned(updated, stat.S_ISREG, 0o400)
                receipt = json.loads(updated.read_bytes())
            if HERE.parents[1] != BASE / receipt['operations']:
                require(recovery.file_digest(updated) == '70dae68a3637318d25f7f271b3f95dcd78b58a89a7a12d0edd8d685757138c50')
                require(recovery.private_observer_tree(BASE / receipt['operations']) == receipt['observerTreeSha256'])
                updated = approvals / 'approved-reader-1142f1e51ce511e9.json'
                recovery.trusted(updated)
                pg.owned(updated, stat.S_ISREG, 0o400)
                receipt = json.loads(updated.read_bytes())
            if HERE.parents[1] != BASE / receipt['operations']:
                require(recovery.file_digest(updated) == '8672cd490c3daebd7f8939d97487207ff59da2b9d3ed43c173c2506f124c0a31')
                require(recovery.private_observer_tree(BASE / receipt['operations']) == receipt['observerTreeSha256'])
                updated = approvals / 'approved-reader-0fd87ae287ecd8e9.json'
                recovery.trusted(updated)
                pg.owned(updated, stat.S_ISREG, 0o400)
                receipt = json.loads(updated.read_bytes())
            if HERE.parents[1] != BASE / receipt['operations']:
                require(recovery.file_digest(updated) == '19dd2bfe979e06425d8390e5b8863d9a9fbc97c61ce28e4f0e32ef23d1f2b1ce')
                require(recovery.private_observer_tree(BASE / receipt['operations']) == receipt['observerTreeSha256'])
                updated = approvals / 'approved-reader-191cda32c41d2dc5.json'
                recovery.trusted(updated)
                pg.owned(updated, stat.S_ISREG, 0o400)
                receipt = json.loads(updated.read_bytes())
            if HERE.parents[1] != BASE / receipt['operations']:
                require(recovery.file_digest(updated) == '44ac57d4e609b24ecd44c07a09ce66161f9de37a2956a3087adc49ce8429e40c')
                require(recovery.private_observer_tree(BASE / receipt['operations']) == receipt['observerTreeSha256'])
                updated = approvals / 'approved-reader-514d71217cdc32e3.json'
                recovery.trusted(updated)
                pg.owned(updated, stat.S_ISREG, 0o400)
                receipt = json.loads(updated.read_bytes())
            if HERE.parents[1] != BASE / receipt['operations']:
                require(recovery.file_digest(updated) == 'e6dccca00aaefcdd87a9641427217e38445738c138c007a6a3abd3390b7c4235')
                require(recovery.private_observer_tree(BASE / receipt['operations']) == receipt['observerTreeSha256'])
                updated = approvals / 'approved-reader-6fde8136fa61a280.json'
                recovery.trusted(updated)
                pg.owned(updated, stat.S_ISREG, 0o400)
                receipt = json.loads(updated.read_bytes())
            if HERE.parents[1] != BASE / receipt['operations']:
                require(recovery.file_digest(updated) == 'ee891113fcb7ea5d4361b1a80380904a81841f8c6aea26634d93a64d66b79a36')
                require(recovery.private_observer_tree(BASE / receipt['operations']) == receipt['observerTreeSha256'])
                updated = approvals / 'approved-reader-6436688f369b331a.json'
                recovery.trusted(updated)
                pg.owned(updated, stat.S_ISREG, 0o400)
                receipt = json.loads(updated.read_bytes())
            require(receipt == dict(edge=sha, operations=enrolled['observer'],
                                    observerTreeSha256=enrolled['observerSha256']))
            require(all(recovery.installed()[name] == recovery.file_digest(HERE / name)
                        for name in ('same-release-host.py', 'native_postgres.py')))
        require(HERE.parents[1] == BASE / receipt['operations'])
        require(recovery.private_observer_tree(HERE.parents[1]) == receipt['observerTreeSha256'])
        require(paired_direct(recovery) or
                recovery.installed()['same-release-host.py'] == recovery.file_digest(HERE / 'same-release-host.py'))
    else:
        require(HERE.parents[1] in (operator, stage))
        for name in ('erp_native_release.py','same-release-host.py','erp-protected-routing-owner.mjs'):
            require((HERE / name).read_bytes() == (stage / 'deploy/scripts' / name).read_bytes())
    require(policy['bootstrap'] == bootstrap)
    for name in ('bootstrap','promote'):
        proof = epoch / plan[name]
        require(proof.name == plan[name] and recovery.file_digest(proof) == policy[name])
    if mode == 'preview':
        enrolled = recovery.edge_policy()
        if recovery.rotating(enrolled):
            require(HERE.parents[1] != stage and policy['format'] == 'sabalan-erp-edge-recovery/v1')
            require(all(enrolled[key] == policy[key] for key in ('operations','observerTreeSha256','bootstrap','promote')))
            require(enrolled['observer'] == receipt['operations']
                    and enrolled['observerSha256'] == receipt['observerTreeSha256'])
        else:
            require(enrolled == policy)
        pin, directory, _ = recovery.observe(False)
        require('erpEdge' in pin['release'] and recovery.owner.read_state(recovery.authority_file(STATE,pin))[0] == pin)
        require(recovery.readiness(pin,pin,os.listdir(directory)) == 'ARMED')
    else:
        require(recovery.edge_policy() is None)
        require(re.fullmatch('[a-f0-9]{64}',plan['active']))
        anchor = recovery.owner.read_state(STATE / ('runtime-' + plan['active'] + '.json'))[0]
        require(recovery.pin_digest(anchor) == plan['arm'] and anchor['release']['host'] == recovery.installed())
        if mode in ('prepare','publish'):
            session = ROOT / 'reports/deploy/active-deployment-session.json'
            recovery.trusted(session)
            release_lock('check-edge-gates', json.loads(session.read_bytes())['deploymentId'],
                         os.environ['SABALAN_EDGE_ADVISORY_PID'], session)
        else:
            require(mode == 'verify' and HERE.parents[1] == operator)
            verified = check_direct(plan['arm'])
            print(verified['postgres'], verified['socketGid'], sha, verified['commit'], verified['backend'], verified['frontend'])
    host.check()


def pin_roles(operation, backend):
    from native_provision import _write
    require(re.fullmatch(RELEASE,operation))
    host = InheritedHost()
    recovery, pin, directory, pid = direct_owner()
    require(pin['fleet']['backend']['container'] == backend)
    digest = transport.verify_control_graph(pin['release']['operation'], json.load(sys.stdin), backend)
    require(re.fullmatch(rb'[a-f0-9]{64}\n', digest))
    require(recovery.observe(False) == (pin, directory, pid))
    host.check()
    _write(STATE / ('database-roles-' + operation + '.sha256'), digest, 0o400)


def release_lock(action, operation, process, session_file=None):
    """Keep the original host and PostgreSQL lock owners bound across edge children."""
    import subprocess
    import native_postgres as pg
    from native_lease import holder_sql
    from native_provision import _write
    require(re.fullmatch(RELEASE, operation))
    host = native_advisory.InheritedHost()
    receipt = host.path.parent / ('edge-advisory-' + operation + '.json')
    pid = int(process)
    require(pid > 1)
    if action == 'hold-edge':
        require(os.getppid() == pid)
        parent = os.pidfd_open(pid)
        try:
            require(os.getppid() == pid)
            with native_advisory.NativeAdvisory(host, operation) as guard:
                session = guard.check()
                require(os.getppid() == pid)
                proof = dict(holder=os.getpid(), session=session)
                _write(receipt, json.dumps(proof).encode(), 0o400)
                while not select.select([parent], [], [], 5)[0]:
                    require(os.getppid() == pid and guard.check() == session)
        finally:
            os.close(parent)
        return
    admission = action == 'check-mutation-heartbeat'
    if admission:
        # Private renewals while the original controlled child may still
        # own its SQL connection. Never use this probe as a quiet check.
        require(session_file == ROOT / 'reports/deploy/active-deployment-session.json')
    else:
        require(action in ('check-edge', 'check-edge-gates', 'check-edge-rollback', 'check-edge-drain', 'check-edge-quiet'))
    pg.owned(receipt, stat.S_ISREG, 0o400)
    proof = json.loads(receipt.read_bytes())
    require(proof['holder'] == pid)
    pin, uid, gid = pg.preflight()
    server = pg.process(uid, gid)
    condition = holder_sql(operation, pin, proof['session'])
    if action != 'check-edge':
        transport.pinned_overlays()
        session = json.loads(session_file.read_bytes()) if session_file else json.load(sys.stdin)
        phase = session['phase']
        allowed = {'check-mutation-heartbeat': ('MUTATION_STARTED','MIGRATIONS_APPLIED'),
                   'check-edge-drain': ('TRAFFIC_BLOCKED','SERVICES_DRAINED','REMOTE_CHECKPOINT_VERIFIED'),
                   'check-edge-quiet': ('TRAFFIC_BLOCKED','SERVICES_DRAINED'),
                   'check-edge-gates': ('GATES_PASSED',),
                   'check-edge-rollback': ('MUTATION_STARTED','MIGRATIONS_APPLIED','RELEASE_STARTED',
                                           'GATES_PASSED','ROLLBACK_STARTED')}
        require(phase in allowed[action])
        release = operation.removeprefix('deploy-')
        require(session['deploymentId'] == operation and session['releaseId'] == release
                and session['phase'] == phase
                and re.fullmatch('[a-f0-9]{64}', session['leaseToken']))
        digest = hashlib.sha256(session['leaseToken'].encode('ascii')).hexdigest()
        condition += f""" AND EXISTS (SELECT FROM public.deployment_operations
            WHERE id='{operation}' AND "releaseId"='{release}' AND phase='{phase}'
              AND "activeKey"='production' AND "completedAt" IS NULL
              AND sha256(convert_to("leaseToken",'UTF8'))=decode('{digest}','hex')
              AND "leaseExpiresAt" > clock_timestamp() AT TIME ZONE 'UTC' + interval '30 seconds')"""
        if admission or action == 'check-edge-rollback' or phase in ('REMOTE_CHECKPOINT_VERIFIED','GATES_PASSED'):
            condition += f""" AND EXISTS (SELECT FROM public.deployment_operations
                WHERE id='{operation}' AND "checkpointJson"->>'deploymentId'=id
                  AND "checkpointJson"->>'releaseId'="releaseId"
                  AND "checkpointJson"->>'targetCommit'="targetCommit"
                  AND "checkpointJson" @> '{{"localVerified":true,"remoteVerified":true,"restoreVerified":true,"manifestReadable":true}}'::jsonb)"""
    if action in ('check-edge-quiet','check-edge-rollback'):
        # Unix socket clients have no IP. Exclude only this probe and the
        # exact advisory holder, and reject other writers or prepared work.
        condition += f""" AND NOT EXISTS (SELECT FROM pg_prepared_xacts)
            AND NOT EXISTS (SELECT FROM pg_stat_activity
                WHERE pid NOT IN (pg_backend_pid(), {proof['session'][0]})
                  AND backend_type IN ('client backend','logical replication worker','parallel worker','walsender'))
            AND (SELECT 100.0 * count(*) / current_setting('max_connections')::int
                 FROM pg_stat_activity) < 85"""
    sql = 'BEGIN READ ONLY; SELECT (' + condition + '); ROLLBACK;'

    result = subprocess.run([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET, '-p', '5432',
                             '-U', pin['operator'], '-d',
                             f"dbname={pin['database']} require_auth=scram-sha-256 passfile={pg.BASE}/pgpass"],
                            input=sql.encode('ascii'), capture_output=True, timeout=8, env=pg.ENV)
    require(result.returncode == 0 and result.stdout == b't\n' and pg.process(uid, gid) == server)
    if action == 'check-edge-quiet':
        space = os.statvfs(pg.DATA)
        size = pg.bounded_query([pg.PSQL,'-XwqAt','-v','ON_ERROR_STOP=1','-h',pg.SOCKET,'-p','5432',
            '-U',pin['operator'],'-d',f"dbname=sabalanerp require_auth=scram-sha-256 passfile={pg.BASE}/pgpass",
            '-c',"SELECT json_build_object('bytes',pg_database_size(current_database()))"])['bytes']
        require(size > 0 and space.f_bavail * space.f_frsize >= size * 5 // 4 + 536870912)
    os.kill(pid, 0)
    host.check()



def read_promotion_state(query, *args):
    """Run only the release controller's fixed read-only admission queries."""
    import subprocess
    host = InheritedHost()
    fields = {'allocation': (), 'cheque': ('observed', 'deployment_id', 'check_publication'),
              'admission': ('deployment_id', 'release_id', 'build_commit', 'expected')}[query]
    source = (HERE / 'deploy.sh').read_bytes()
    marker = b'read_promotion_state ' + query.encode('ascii') + b' '
    require(source.count(marker) == 1)
    expected = source.split(marker)[1].split(b"<<'SQL'\n",1)[1].split(b'\nSQL\n',1)[0] + b'\n'
    require(len(fields) == len(args) and sys.stdin.buffer.read(len(expected)+1) == expected)
    identity = pg.verify()
    cmd = [pg.PSQL,'-XwqAt','-v','ON_ERROR_STOP=1','-h',pg.SOCKET,'-p','5432',
           '-U',identity['operator'],'-d',f"dbname=sabalanerp require_auth=scram-sha-256 passfile={pg.BASE}/pgpass"]
    for key, value in zip(fields,args,strict=True):
        cmd.extend(['-v',key+'='+value])
    result = subprocess.run(cmd,input=expected,capture_output=True,timeout=12,env=pg.ENV)
    require(result.returncode == 0 and pg.verify() == identity)
    host.check()
    sys.stdout.buffer.write(result.stdout)


if __name__ == '__main__':
    try:
        require(Path.cwd() == ROOT)
        if sys.argv[1] in ('synthetic-stage','synthetic-runtime'):
            # No production fallback. A separately reviewed QA generation,
            # existing deployment FD9 and both storage checks are mandatory.
            from synthetic_maintenance import Stage
            require(len(sys.argv) == 4)
            owner = InheritedHost()
            stage = Stage(owner, sys.argv[2], sys.argv[3], runtime=sys.argv[1]=='synthetic-runtime')
            try:
                stage.acquire()
                outcome = stage.run()
            finally:
                stage.close()
            print(json.dumps(outcome))
        elif sys.argv[1] == 'direct':
            proof = check_direct(sys.argv[2])
            print(json.dumps({k:v for k,v in proof.items() if k != 'roleDigest'}))
        elif sys.argv[1:] == ['check']:
            # Observe the armed edge while borrowing the preview caller's FD9.
            enrollment('preview', '-')
        elif sys.argv[1] == 'enrollment':
            require(sys.argv[2] in ('verify','prepare','publish'))
            enrollment(*sys.argv[2:])
        elif sys.argv[1] == 'read':
            read_promotion_state(*sys.argv[2:])
        elif sys.argv[1] == 'pin':
            pin_roles(*sys.argv[2:])
        else:
            release_lock(*sys.argv[1:])
    except Exception:
        tb = sys.exc_info()[2]
        while tb.tb_next and tb.tb_next.tb_frame.f_code.co_name != 'require':
            tb = tb.tb_next
        sys.exit(f'NATIVE_EDGE_SOURCE_UNPROVEN {Path(tb.tb_frame.f_code.co_filename).name}:{tb.tb_lineno}')
