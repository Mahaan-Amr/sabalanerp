"""Identify the only native fleet eligible for protected storage observations."""
import importlib.util
import json
import os
import stat
import re
import subprocess
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import native_postgres as pg
from native_postgres_transport import TRANSPORT, render_graph, require

spec = importlib.util.spec_from_file_location('host', HERE / 'same-release-host.py')
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)


def retention_evidence(pin, registered, raw, names, live):
    require(host.readiness(pin, registered, names) == 'ARMED' and host.owner.encode(pin) == raw)
    release, fleet = pin['release'], pin['fleet']
    require(release.get('native'))
    database = release['native']['postgres']
    require(database['systemIdentifier'] == release['system'] and database['databaseOid'] == release['oid']
            and database['dataDirectory'] == str(pg.DATA)
            and live == (pg.DATA, fleet['backend']['container'], fleet['frontend']['container']))
    return (host.pin_digest(pin), *(fleet[name]['image'] for name in ('backend', 'frontend', 'nginx')))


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


def rollback_images(images):
    roles = ('backend', 'frontend', 'nginx', 'postgres', 'clamav', 'inquiry')
    require(isinstance(images, dict) and set(roles[:4]) <= images.keys() <= set(roles)
            and all(isinstance(value, str) and re.fullmatch('sha256:[a-f0-9]{64}', value)
                    for value in images.values()))
    return tuple(images[name] for name in roles if name in images)


def completed_rollback(release):
    operation = release['operation']
    require(re.fullmatch(r'deploy-[A-Za-z0-9_-]{1,120}', operation)
            and re.fullmatch('[a-f0-9]{40}', release['commit']))
    identity = pg.verify()
    require(identity['systemIdentifier'] == release['system'] and identity['databaseOid'] == release['oid'])
    sql = f"""BEGIN READ ONLY;
        SELECT "checkpointJson"->'rollbackReleaseSet'
          FROM public.deployment_operations
         WHERE id='{operation}' AND phase='COMPLETED' AND "completedAt" IS NOT NULL AND "activeKey" IS NULL
           AND "targetCommit"='{release['commit']}' AND "checkpointJson"->>'deploymentId'=id
           AND "checkpointJson"->>'releaseId'="releaseId"
           AND "checkpointJson"->>'targetCommit'="targetCommit"
           AND "checkpointJson" @> '{{"localVerified":true,"remoteVerified":true,"restoreVerified":true,"manifestReadable":true}}'::jsonb;
        ROLLBACK;"""
    result = subprocess.run([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET, '-p', '5432',
                             '-U', identity['operator'], '-d',
                             f"dbname={identity['database']} require_auth=scram-sha-256 passfile={pg.BASE}/pgpass"],
                            input=sql.encode('ascii'), check=True, capture_output=True, timeout=8, env=pg.ENV)
    require(pg.verify() == identity)
    return rollback_images(json.loads(result.stdout))


def retention(retiring=False):
    from native_host_packages import _lock
    lock = _lock()
    root = Path('/opt/sabalanerp')
    state = root / '.deploy-state'
    peer = root / 'deploy/runtime-peer'
    host.trusted(state / 'deployment.lock')
    host.trusted(peer, True)
    host.verify_peer_names(set(os.listdir(peer)), True)
    endpoint = (peer / 'owner.sock').lstat()
    require(stat.S_ISSOCK(endpoint.st_mode) and endpoint.st_uid == 0 and endpoint.st_nlink == 1
            and stat.S_IMODE(endpoint.st_mode) == 0o600)
    host.units(True)
    live = observe(str(root), str(root / 'deploy/.env.prod'))
    pin, directory, pid = host.observe(False)
    armed = state / ('runtime-' + pin['activeSha256'] + '.json')
    pg.owned(armed, stat.S_ISREG, 0o600)
    registered, raw = host.owner.read_state(armed)
    evidence = retention_evidence(pin, registered, raw, os.listdir(directory), live)
    if retiring:
        evidence += completed_rollback(pin['release'])
    require(host.observe(False) == (pin, directory, pid))
    host.units(True)
    require(host.owner.read_state(armed)[1] == raw and _lock() == lock)
    return evidence


if __name__ == '__main__':
    if sys.argv[1:] in (['--retention'], ['--retirement']):
        try:
            print(*retention(sys.argv[1] == '--retirement'))
        except Exception:
            sys.exit('STORAGE_NATIVE_AUTHORITY_UNPROVEN')
        sys.exit(0)
    try:
        print(*observe(*sys.argv[1:]))
    except Exception:
        sys.exit('STORAGE_NATIVE_IDENTITY_UNPROVEN')
