"""Read-only controller transport preflight. Never start, stop or promote anything."""
import importlib.util
import hashlib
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


FLEET = {
    'backend': {
        **{'/app/storage/' + folder: ('backend_storage_' + folder.replace('-', '_'), True)
           for folder in ('contracts', 'hr-hiring', 'accounting-contracts', 'dispatch-documents',
                          'support-tickets', 'performance-exports')},
        '/app/uploads': ('backend_uploads', True),
        '/app/storage/recovery': ('backend_recovery', True),
        '/app/recovery-coordination': ('recovery_coordination', True),
    },
    'frontend': {},
    'nginx': {
        '/app/recovery-coordination': ('recovery_coordination', False),
        '/var/www/certbot': ('certbot_www', True),
        '/etc/letsencrypt': ('certbot_conf', True),
    },
}


def verify_fleet_graph(services):
    # The ephemeral deployment client extends backend and inherits its named volumes.
    for role, targets in {**FLEET, 'deployment': FLEET['backend']}.items():
        seen = set()
        for mount in services[role].get('volumes', []):
            dest = mount['target']
            if mount['type'] == 'volume':
                require(dest in targets and dest not in seen
                        and targets[dest] == (mount['source'], not mount.get('read_only', False)))
                seen.add(dest)
            else:
                path = PurePosixPath(dest)
                require(all(not path.is_relative_to(t) and not PurePosixPath(t).is_relative_to(path)
                            for t in targets))
        require(seen == targets.keys())


def fleet_names():
    return {'sabalanerp_' + key for targets in FLEET.values() for key, _ in targets.values()}


def verify_backing(names, docker):
    root = Path(docker('info', '--format', '{{.DockerRootDir}}').decode().strip())
    require(root.is_absolute() and root.resolve(strict=True) == root)
    require(not any(root.is_relative_to(path) for path in
                    ('/var/lib/sabalan-postgres', '/etc/sabalan-postgres', owner.NATIVE_SOCKET)))
    paths = {name: root / 'volumes' / name / '_data' for name in names}
    rows = json.loads(docker('volume', 'inspect', *sorted(paths)))
    require(len(rows) == len(paths) and {row['Name'] for row in rows} == set(paths))
    # A host bind mount can alias PGDATA even with a plain local driver.
    mountpoints = [Path(line.split()[4].replace(r'\040', ' ')) for line in
                   Path('/proc/self/mountinfo').read_text().splitlines()]
    for row in rows:
        path = paths[row['Name']]
        require(row['Driver'] == 'local' and row['Options'] in (None, {})
                and row['Mountpoint'] == str(path) and path.resolve(strict=True) == path
                and path.is_dir() and not any(m.is_relative_to(root / 'volumes')
                                              and (m.is_relative_to(path) or path.is_relative_to(m))
                                              for m in mountpoints))
    return paths


def verify_live_volumes(services, docker):
    require(services.keys() == FLEET.keys())
    paths = verify_backing(fleet_names(), docker)
    for role, item in services.items():
        targets = FLEET[role]
        seen = set()
        pid = item['State']['Pid']
        require(pid > 1)
        for mount in item['Mounts']:
            dest = mount['Destination']
            if dest not in targets:
                path = PurePosixPath(dest)
                require(mount['Type'] == 'bind' and all(
                    not path.is_relative_to(t) and not PurePosixPath(t).is_relative_to(path)
                    for t in targets))
                continue
            key, rw = targets[dest]
            name = 'sabalanerp_' + key
            require(dest not in seen and mount['Type'] == 'volume' and mount['Name'] == name
                    and mount['Driver'] == 'local' and mount['RW'] is rw
                    and mount['Source'] == str(paths[name])
                    and Path(f'/proc/{pid}/root{dest}').samefile(paths[name]))
            seen.add(dest)
        require(seen == targets.keys())


def inspect_transport(graph, identity):
    socket = owner.NATIVE_SOCKET
    services = graph['services']
    require(identity['unit'] == 'sabalan-postgres.service' and identity['database'] == 'sabalanerp'
            and identity['auth'] == 'scram' and identity['peerRole'] == identity['operator'] != RUNTIME
            and identity['socketDirectory'] == socket and identity['socketGid'] > 0
            and graph['name'] == 'sabalanerp' and 'postgres' not in services
            and 'postgres_data' not in graph.get('volumes', {}))
    definitions = graph.get('volumes', {})
    for key, definition in definitions.items():
        require(isinstance(definition, dict) and definition.get('name') == 'sabalanerp_' + key
                and definition.get('driver', 'local') == 'local'
                and not definition.get('external') and not definition.get('driver_opts'))
    protected = tuple(PurePosixPath(path) for path in
                      ('/var/lib/sabalan-postgres', '/etc/sabalan-postgres', socket))
    credentials = set()
    for name, service in services.items():
        require(not service.get('volumes_from'))
        mounts = []
        for volume in service.get('volumes', []):
            source = volume.get('source')
            if socket in (volume.get('target'), source):
                mounts.append(volume)
            require(volume['type'] in ('bind', 'volume'))
            if volume['type'] == 'volume':
                require(source in definitions and not volume.get('volume', {}).get('subpath'))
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


OVERLAYS = {
    'docker-compose.native-postgres.yml': 'ad19d1f47b60bb537c092d08233ee116727455cdc2d635156c12a50ed1a4d8ae',
    'docker-compose.host-ingress.yml': 'd7ec94a6e23f4201ad6546458f1c27932226edfe400724787f5d5ed4a6cd8b90',
}


def pinned_overlays(root=Path('/etc/sabalan-runtime')):
    import stat
    paths = []
    require(root.resolve(strict=True) == root)
    for name, sha in OVERLAYS.items():
        path = root / name
        info = path.lstat()
        require(info.st_uid == info.st_gid == 0 and stat.S_ISREG(info.st_mode)
                and not info.st_mode & 0o022 and info.st_nlink == 1
                and hashlib.sha256(path.read_bytes()).hexdigest() == sha)
        paths.append(str(path))
    return paths


def render_graph(env_file, identity, repository):
    database, ingress = pinned_overlays()
    require(Path(env_file).is_absolute())
    result = subprocess.run(['/usr/bin/docker', 'compose', '-p', 'sabalanerp', '--env-file', env_file,
                             '-f', 'docker-compose.prod.yml', '-f', database, '-f', ingress, '--profile', 'deployment',
                             'config', '--format', 'json'], check=True, timeout=30, cwd=repository,
                            stdin=subprocess.DEVNULL, capture_output=True,
                            env={'PATH': '/usr/bin:/bin', 'SABALAN_POSTGRES_SOCKET_GID': str(identity['socketGid'])})
    graph = json.loads(result.stdout)
    inspect_transport(graph, identity)
    verify_fleet_graph(graph['services'])
    return graph


def verify_render(env_file):
    sys.path.insert(0, str(HERE))
    from native_postgres import verify
    identity = verify()
    render_graph(env_file, identity, HERE.parents[1])
    def docker(*args):
        return subprocess.run(['/usr/bin/docker', '--host=unix:///var/run/docker.sock', *args],
                              env={'PATH': '/usr/bin:/bin'}, check=True, timeout=12,
                              stdin=subprocess.DEVNULL, capture_output=True).stdout
    verify_backing(fleet_names(), docker)
    require(identity == verify())
    return dict(transport=TRANSPORT, systemIdentifier=identity['systemIdentifier'],
                databaseOid=identity['databaseOid'], releaseAdmitted=False)


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 2)
        print(json.dumps(verify_render(sys.argv[1])))
    except Exception:
        sys.exit('NATIVE_POSTGRES_TRANSPORT_UNPROVEN')
