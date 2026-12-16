"""Read-only controller transport preflight. Never start, stop or promote anything."""
import importlib.util
import json
from pathlib import Path, PurePosixPath
import posixpath
import subprocess
import sys
from urllib.parse import unquote

HERE = Path(__file__).resolve().parent
RUNTIME = 'sabalan_application_runtime'
TRANSPORT = 'native-postgres-v1'
spec = importlib.util.spec_from_file_location('owner', HERE / 'backend-runtime-owner.py')
owner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(owner)


def require(ok):
    if not ok:
        raise RuntimeError('NATIVE_POSTGRES_TRANSPORT_UNPROVEN')


def inspect_transport(graph, identity):
    socket = owner.NATIVE_SOCKET
    services = graph['services']
    require(identity['unit'] == 'sabalan-postgres.service' and identity['database'] == 'sabalanerp'
            and identity['auth'] == 'scram' and identity['peerRole'] == identity['operator'] != RUNTIME
            and identity['socketDirectory'] == socket and identity['socketGid'] > 0
            and graph['name'] == 'sabalanerp' and 'postgres' not in services
            and 'postgres_data' not in graph.get('volumes', {}))
    protected = tuple(PurePosixPath(path) for path in
                      ('/var/lib/sabalan-postgres', '/etc/sabalan-postgres', socket))
    credentials = set()
    for name, service in services.items():
        mounts = []
        for volume in service.get('volumes', []):
            source = volume.get('source')
            if socket in (volume.get('target'), source):
                mounts.append(volume)
            if volume['type'] == 'bind':
                require(posixpath.isabs(source))
                resolved = PurePosixPath(posixpath.realpath(source))
                if source == socket:
                    require(resolved == PurePosixPath(socket))
                else:
                    for path in (PurePosixPath(posixpath.normpath(source)), resolved):
                        require(all(not path.is_relative_to(root) and not root.is_relative_to(path)
                                    for root in protected))
        require('postgres' not in service.get('depends_on', {}))
        if name not in ('backend', 'deployment'):
            require(not mounts)
            continue
        require(len(mounts) == 1 and mounts[0]['type'] == 'bind'
                and mounts[0]['source'] == mounts[0]['target'] == socket
                and mounts[0].get('read_only') is True
                and not mounts[0].get('bind', {}).get('create_host_path')
                and service['group_add'] == [str(identity['socketGid'])])
        env = service['environment']
        require(env['SABALAN_DATABASE_TRANSPORT'] == TRANSPORT)
        uri, _, _ = owner.database_transport(env['DATABASE_URL'], TRANSPORT)
        if name == 'backend':
            require(env.get('BACKEND_RUNTIME_ROLE', 'standalone') == 'standalone' and uri.username == RUNTIME)
        else:
            require(env.get('BACKEND_RUNTIME_ROLE') == 'control' and uri.username == identity['operator']
                    and env['DEPLOYMENT_CHECKPOINT_RUNTIME_USER'] == RUNTIME)
        credentials.add(unquote(uri.password))
    require(len(credentials) == 2)


def render_graph(env_file, identity, repository):
    require(Path(env_file).is_absolute())
    result = subprocess.run(['/usr/bin/docker', 'compose', '-p', 'sabalanerp', '--env-file', env_file,
                             '-f', 'docker-compose.prod.yml', '-f', 'docker-compose.native-postgres.yml',
                             '-f', 'docker-compose.host-ingress.yml', '--profile', 'deployment',
                             'config', '--format', 'json'], check=True, timeout=30, cwd=repository,
                            stdin=subprocess.DEVNULL, capture_output=True,
                            env={'PATH': '/usr/bin:/bin', 'SABALAN_POSTGRES_SOCKET_GID': str(identity['socketGid'])})
    graph = json.loads(result.stdout)
    inspect_transport(graph, identity)
    return graph


def verify_render(env_file):
    sys.path.insert(0, str(HERE))
    from native_postgres import verify
    identity = verify()
    render_graph(env_file, identity, HERE.parents[1])
    require(identity == verify())
    return dict(transport=TRANSPORT, systemIdentifier=identity['systemIdentifier'],
                databaseOid=identity['databaseOid'], releaseAdmitted=False)


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 2)
        print(json.dumps(verify_render(sys.argv[1])))
    except Exception:
        sys.exit('NATIVE_POSTGRES_TRANSPORT_UNPROVEN')
