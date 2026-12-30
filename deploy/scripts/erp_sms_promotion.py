"""Read the two ordinary ERP promotion states. Qualification stays with the owner."""
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
from native_source import _docker

from erp_native_release import RELEASE, ROOT, STATE, observer
from erp_sms_lease import _private
from native_advisory import InheritedHost
import native_postgres as pg


def _promotion_guard(*, lock, identity, pin, deployment, plan):
    """Use the owner's live armed pin before role pinning. Recheck once under
    the same FD9 after role and remote checkpoint verification, before mutation.
    Prepare the same ordinary cheque qualification as the protected shell.
    Actual admission remains a separate post-migration operation.
    """
    def require(ok):
        if not ok:
            raise ValueError('ERP_SMS_PROMOTION_HOLD')

    def guard():
        require(os.getpid() == pid and lock.check() == held and identity == database and pin == armed)

    def roles(operation):
        require(re.fullmatch('[a-zA-Z0-9_-]{1,50}', operation))
        path = STATE / ('database-roles-' + operation + '.sha256')
        host.trusted(path)
        pg.owned(path, stat.S_ISREG, 0o400)
        require(path.stat().st_size == 65)
        digest = path.read_bytes()
        require(re.fullmatch(rb'[a-f0-9]{64}\n', digest))
        return digest

    def serving():
        guard()
        worker = armed['fleet']['backend']
        require(re.fullmatch('[a-f0-9]{64}', worker['container']))
        item, = json.loads(_docker('inspect', '--type=container', worker['container']))
        require(item['Id'] == worker['container'] and item['Image'] == worker['image']
                and item['State']['Running'] is True and item['Name'] == '/sabalanerp-backend-1')
        for key, value in previous.items():
            require([line for line in item['Config']['Env'] if line.startswith(key + '=')] == [key + '=' + value])
        claim, raw = host.owner.read_state(runtime)
        require(raw == host.owner.encode(claim) and hashlib.sha256(raw).hexdigest() == armed['activeSha256'])
        host.owner.verify_standalone(claim, host=host.PG_SOCKET)
        require(claim['clusterIdentifier'] == release['system']
                and claim['initialDatabase']['oid'] == release['oid'])
        guard()

    def _promotion_state(database, query, *args):
        # Keep the enrolled reader intact. It independently checks the exact
        # SQL bytes from the same pinned deploy.sh before invoking psql.
        guard()
        require(query in ('allocation', 'cheque') and pg.verify() == database)
        here = Path(__file__).parent
        program = (here / 'deploy.sh').read_bytes()
        marker = b'read_promotion_state ' + query.encode('ascii') + b' '
        require(program.count(marker) == 1)
        payload = program.split(marker)[1].split(b"<<'SQL'\n", 1)[1].split(b'\nSQL\n', 1)[0] + b'\n'
        result = subprocess.run(['/usr/bin/python3', '-ISB', '-X', 'pycache_prefix=/dev/null', here / 'erp_native_release.py', 'read', query, *args],
                                input=payload, cwd=ROOT, pass_fds=(9,), capture_output=True, timeout=30,
                                env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C', 'HOME': '/root'})
        require(result.returncode == 0 and not result.stderr and pg.verify() == database)
        guard()
        return result.stdout

    def states():
        guard()
        allocation = _promotion_state(database, 'allocation')
        require(allocation in (b'CLOSED\n', b'ABSENT\n'))
        guard()
        cheque = _promotion_state(database, 'cheque', observed, '', 'false')
        require(cheque in (b'CLOSED\n', b'SCHEMA_ABSENT\n', b'LIFECYCLE\n', b'RECEIPT\n'))
        guard()
        return allocation, cheque

    try:
        require(type(lock) is InheritedHost and type(identity) is dict and type(pin) is dict
                and Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0)
        pid, held = os.getpid(), lock.check()
        database, armed = deepcopy((identity, pin))
        release = armed['release']
        require(database['database'] == 'sabalanerp' and database['auth'] == 'scram'
                and database['operator'] == database['peerRole'] != 'sabalan_application_runtime'
                and database['systemIdentifier'] == release['system'] and database['databaseOid'] == release['oid']
                and release['native']['postgres'] == {k: v for k, v in database.items() if k != 'pid'}
                and re.fullmatch('[a-f0-9]{40}', release['commit'])
                and release['operation'] == 'deploy-' + release['release'])
        previous = dict(PERFORMANCE_RELEASE_COMMIT=release['commit'], DEPLOYMENT_RELEASE_ID=release['release'])
        observed = json.dumps(previous, separators=(',', ':'))
        host = observer()
        runtime = Path('/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data/deployment-runtime-native.json')
        active = ROOT / 'reports/deploy/active-deployment-session.json'
        serving()
        original_roles = roles(release['operation'])
        initial = states()
        require(re.fullmatch(RELEASE, deployment) and deployment != release['operation'])
        qualification = _cheque_qualification(deployment, plan, armed, observed, initial[1], guard)
        serving()
        used = False
    except Exception:
        raise RuntimeError('ERP_SMS_PROMOTION_HOLD') from None

    def recheck(session):
        nonlocal used
        try:
            require(not used)
            used = True
            guard()
            current, file_pin = _private(host, active, 0o600, 1024**2)
            require(current == session and current['deploymentId'] == deployment
                    and current['targetCommit'] == plan['applicationCommit']
                    and current['controlImage'] == plan['images']['backend']['image']
                    and current['customerChequeQualification'] == json.loads(qualification)
                    and current['rollbackReleaseSet']['frontend'] == armed['fleet']['frontend']['image'])
            operation = current['deploymentId']
            require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + current['releaseId']
                    and operation != release['operation'] and current['phase'] == 'REMOTE_CHECKPOINT_VERIFIED'
                    and current['bootstrap'] is False and 'firstRoleCutover' not in current
                    and current['previousApplicationTopology'] == current['targetApplicationTopology'] == 'erp-only'
                    and current['rollbackReleaseSet']['backend'] == armed['fleet']['backend']['image']
                    and all(current['rollbackPerformanceEnvironment'][k] == v for k, v in previous.items()))
            require(roles(operation) == original_roles == roles(release['operation']))
            require(states() == initial)
            require(_private(host, active, 0o600, 1024**2)[1] == file_pin
                    and roles(operation) == original_roles == roles(release['operation']))
            guard()
        except Exception:
            raise RuntimeError('ERP_SMS_PROMOTION_HOLD') from None

    return qualification, recheck


def _cheque_qualification(operation, plan, armed, previous, scope, guard):
    """Both the retained 558 and the new 560 image have protected cheque sources."""
    from erp_release_operator import require
    here = Path(__file__).parent
    shell = (here / 'deploy.sh').read_bytes()
    migration = '20261206100000_customer_cheque_runtime_admission'
    marker = b'cheque_image_capability="$(timeout 45 docker run --rm --pull never --network none --read-only --entrypoint node "$1" '
    require(shell.count(marker) == 1 and scope in (b'CLOSED\n', b'LIFECYCLE\n', b'RECEIPT\n'))
    probe, suffix = shell.split(marker)[1].split(b"--input-type=module -e '", 1)[1].split(
        b"""' "$2" "${cheque_migration}")" || return 1""", 1)
    require(probe.startswith(b'\n    import { readFileSync, statSync }') and suffix.startswith(b'\n'))
    env = dict(PATH='/usr/bin:/bin', LC_ALL='C', HOME='/root')

    def capability(image, commit):
        guard()
        require(re.fullmatch('sha256:[a-f0-9]{64}', image) and re.fullmatch('[a-f0-9]{40}', commit))
        files = ['backend/prisma/migrations/' + migration + '/migration.sql',
                 'backend/src/services/customerChequeDeployment.ts']
        source = subprocess.run(['/usr/bin/git', 'ls-tree', '-r', '--name-only', commit, '--', *files],
                                cwd=here.parents[1], env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=15)
        require(source.returncode == 0 and not source.stderr and source.stdout.decode().splitlines() == files)
        guard()
        child = subprocess.run(['/usr/bin/docker', '--host=unix:///var/run/docker.sock', 'run', '--rm',
                                '--pull', 'never', '--network', 'none', '--read-only', '--entrypoint', 'node',
                                image, '--input-type=module', '-e', probe.decode(), commit, migration],
                               cwd=ROOT, env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=45)
        guard()
        require(child.returncode == 0 and not child.stderr and re.fullmatch(rb'[a-f0-9]{64}', child.stdout))
        return child.stdout.decode('ascii')

    candidate, prior = plan['images'], armed['fleet']
    catalog = capability(candidate['backend']['image'], plan['applicationCommit'])
    capability(prior['backend']['image'], armed['release']['commit'])
    for prefix, images in (('DEPLOYMENT_', candidate), ('DEPLOYMENT_PREVIOUS_', prior)):
        env[prefix + 'INQUIRY_IMAGE'] = ''
        for role in ('backend', 'frontend'):
            env[prefix + role.upper() + '_IMAGE'] = images[role]['image']
    env.update(DEPLOYMENT_ID=operation, DEPLOYMENT_RELEASE_ID=operation[7:],
               DEPLOYMENT_TARGET_COMMIT=plan['applicationCommit'], DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY='erp-only',
               DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY='erp-only',
               DEPLOYMENT_PREVIOUS_PERFORMANCE_ENVIRONMENT=previous)
    guard()
    child = subprocess.run(['/usr/bin/node', here / 'customer-cheque-release.mjs', 'prepare-admission',
                            'ordinary', scope.decode('ascii').strip(), catalog], env=env, cwd=ROOT,
                           stdin=subprocess.DEVNULL, capture_output=True, timeout=20)
    guard()
    require(child.returncode == 0 and not child.stderr and 0 < len(child.stdout) < 1024)
    value = json.loads(child.stdout)
    require(set(value) == {'receipt', 'lifecycle', 'manifestSha256'} and value['receipt'] is True
            and value['lifecycle'] is True and re.fullmatch('[a-f0-9]{64}', value['manifestSha256']))
    return child.stdout.decode('ascii')
