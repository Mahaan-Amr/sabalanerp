"""Identify the only native fleet eligible for a read-only storage forecast."""
import importlib.util
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import native_postgres as pg
from native_postgres_transport import TRANSPORT, render_graph, require

spec = importlib.util.spec_from_file_location('host', HERE / 'same-release-host.py')
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)


def observe(repository, env_file):
    root = Path('/opt/sabalanerp')
    require(repository == str(root) and env_file == str(root / 'deploy/.env.prod'))
    for path in [env_file, *host.NATIVE_COMPOSE.split(','), root / 'deploy/host-ingress/private.sh']:
        host.trusted(Path(path))
    approval = host.SCRIPTS / 'native-recovery.json'
    host.trusted(approval)
    require(approval.stat().st_mode & 0o7777 == 0o600 and approval.stat().st_gid == 0)
    enrollment = approval.read_bytes()
    require(host.owner.encode(host.ingress_evidence(enrollment)) == enrollment)

    identity = pg.verify()
    require(identity['dataDirectory'] == str(pg.DATA))
    graph = render_graph(env_file, identity, root)
    require(not graph['services']['nginx'].get('ports'))
    ids = host.docker('ps', '--no-trunc', '-q', '--filter',
                      'label=com.docker.compose.project=sabalanerp').decode().split()
    require(len(ids) == 3)
    fleet = json.loads(host.docker('inspect', '--type=container', *ids))
    roles = host.identities(fleet, False, native=True)
    require(set(ids) == {role['container'] for role in roles.values()})
    services = {item['Config']['Labels']['com.docker.compose.service']: item for item in fleet}
    # Includes the full business and recovery volume set before reading coordination state.
    host.verify_native_mounts(services)
    backend = services['backend']
    require(backend['HostConfig']['GroupAdd'] == [str(identity['socketGid'])])
    expected = graph['services']['backend']['environment']
    env = backend['Config']['Env']
    for key in ('DATABASE_URL', 'SABALAN_DATABASE_TRANSPORT'):
        require([entry for entry in env if entry.startswith(key + '=')] == [key + '=' + expected[key]])
    require(expected['SABALAN_DATABASE_TRANSPORT'] == TRANSPORT)
    mount, = [m for m in backend['Mounts'] if m['Destination'] == '/app/recovery-coordination']
    require(mount['Type'] == 'volume' and mount['Name'] == 'sabalanerp_recovery_coordination')
    claim, raw = host.owner.read_state(Path(mount['Source']) / 'deployment-runtime-native.json')
    host.owner.verify_standalone(claim, host=pg.SOCKET)
    require(host.owner.encode(claim) == raw and claim['clusterIdentifier'] == identity['systemIdentifier']
            and claim['initialDatabase']['oid'] == identity['databaseOid'])
    host.probe_ingress(False)
    require(identity == pg.verify())
    return pg.DATA, roles['backend']['container'], roles['frontend']['container']


if __name__ == '__main__':
    try:
        print(*observe(*sys.argv[1:]))
    except Exception:
        sys.exit('STORAGE_NATIVE_IDENTITY_UNPROVEN')
