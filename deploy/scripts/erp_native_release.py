"""Read-only admission inputs for a native, same-application ERP ingress adoption."""
import importlib.util
import json
import os
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import native_postgres as pg
import native_postgres_transport as transport
from native_advisory import InheritedHost
from native_source import _docker
from docker_engine_controller import require

ROOT = Path('/opt/sabalanerp')
STATE = ROOT / '.deploy-state'


def direct_owner():
    spec = importlib.util.spec_from_file_location('recovery', HERE / 'same-release-host.py')
    recovery = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(recovery)
    recovery.units(True)
    recovery.verify_peer_names(set(os.listdir(ROOT / 'deploy/runtime-peer')), True)
    pin, directory, pid = recovery.observe(False)
    require(set(pin['fleet']) == {'backend', 'frontend', 'nginx'} and 'native' in pin['release'])
    authority = recovery.authority_file(STATE, pin)
    require(recovery.readiness(pin, recovery.owner.read_state(authority)[0], os.listdir(directory)) == 'ARMED')
    require(not (STATE / 'erp-blue-green').exists())
    return recovery, pin, directory, pid


def rollback_image(release, identity):
    operation = release['operation']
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
          AND "targetCommit"='{release['commit']}' AND "checkpointJson"->>'deploymentId'=id
          AND "checkpointJson"->>'releaseId'="releaseId"
          AND "checkpointJson"->>'targetCommit'="targetCommit"
          AND "checkpointJson"->'sourceDatabase'=jsonb_build_object('name',current_database(),
              'oid',(SELECT oid::text FROM pg_database WHERE datname=current_database()),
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
    host = InheritedHost()
    recovery, pin, directory, pid = direct_owner()
    require(re.fullmatch('[a-f0-9]{64}', expected_arm) and recovery.pin_digest(pin) == expected_arm)
    identity = pg.verify()
    graph = transport.render_graph(ROOT / 'deploy/.env.prod', identity, ROOT)
    digest = transport.verify_control_graph(pin['release']['operation'], graph, pin['fleet']['backend']['container'])
    transport.verify_runtime_login(identity, graph)
    image = rollback_image(pin['release'], identity)
    require(identity == pg.verify() and recovery.observe(False) == (pin, directory, pid))
    host.check()
    return dict(commit=pin['release']['commit'], arm=expected_arm, postgres=image,
                backend=pin['fleet']['backend']['image'], frontend=pin['fleet']['frontend']['image'],
                socketGid=identity['socketGid'], roleDigest=digest.decode().strip())


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 3 and sys.argv[1] == 'direct' and Path.cwd() == ROOT)
        proof = check_direct(sys.argv[2])
        print(json.dumps({k:v for k,v in proof.items() if k != 'roleDigest'}))
    except Exception:
        tb = sys.exc_info()[2]
        while tb.tb_next and tb.tb_next.tb_frame.f_code.co_name != 'require':
            tb = tb.tb_next
        sys.exit(f'NATIVE_EDGE_SOURCE_UNPROVEN {Path(tb.tb_frame.f_code.co_filename).name}:{tb.tb_lineno}')
