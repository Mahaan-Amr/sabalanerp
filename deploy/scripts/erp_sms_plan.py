"""Read the actual native 558 predecessor using only the pinned 561 image.

Run under the deployment lock after both capacity forecasts. This child has
no lease, grant, delivery settings, writable volume or network connection.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import stat
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
import native_postgres as pg
import native_postgres_transport as transport
from native_advisory import InheritedHost
from erp_release_operator import BASE, HASH, ROOT, require, reviewed
from erp_native_release import observer
from erp_native_checkpoint import (check_serving_catalog, LEDGER_SHA256, MEASUREMENT, LOADINGS,
                                   LOADINGS_LEDGER_SHA256, SMS, SMS_SHA256)
from erp_sms_installation import armed_hold

DOCKER = ['/usr/bin/docker', '--host=unix:///var/run/docker.sock']
ENV = {'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}


def _check_enrolled_observer():
    """Run the deployed observer's own check under FD9, never the candidate's enrollment."""
    require(Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0)
    lock = InheritedHost()
    held = lock.check()
    host = observer()
    policy = host.edge_policy()
    require(host.rotating(policy) and not host.restored_edge(policy))
    require(re.fullmatch('[a-f0-9]{40}', policy['observer']))
    stage = BASE / policy['observer']

    def bound():
        require(lock.check() == held and host.edge_policy() == policy)
        for key, digest in (('operations', 'observerTreeSha256'), ('mounted', 'mountedSha256'),
                            ('observer', 'observerSha256')):
            require(re.fullmatch('[a-f0-9]{40}', policy[key]) and re.fullmatch(HASH, policy[digest])
                    and host.private_observer_tree(BASE / policy[key]) == policy[digest])
        require(lock.check() == held)

    bound()
    result = subprocess.run(['/usr/bin/python3', '-ISB', '-X', 'pycache_prefix=/dev/null', stage / 'deploy/scripts/erp_native_release.py', 'check'],
                            cwd=ROOT, pass_fds=(9,), capture_output=True, timeout=60, env=ENV)
    require(result.returncode == 0 and not result.stdout
            and result.stderr == b'RUNTIME_BUYER_SMS_HELD_FOR_RECONCILIATION 3\n')
    bound()


def _refresh_review(*, operator_commit, registry_digest, manifest_digest, prior_plan, prior_fleet, recheck_only=False):
    """Refresh content pins only, under the authenticated pre-drain owner."""
    lock = InheritedHost()
    held = lock.check()
    host = observer()
    require(os.geteuid() == os.getegid() == 0 and Path.cwd() == ROOT
            and re.fullmatch('[a-f0-9]{40}', operator_commit)
            and all(re.fullmatch(HASH, h) for h in (registry_digest, manifest_digest, prior_plan, prior_fleet)))
    operator = BASE / ('operator-' + operator_commit)
    scripts = operator / 'deploy/scripts'
    require(Path(__file__) == scripts / 'erp_sms_plan.py')
    receipt = BASE / ('registry-' + registry_digest) / 'host-pack-receipt.json'

    def inputs():
        host.trusted(BASE, True)
        pg.owned(BASE, stat.S_ISDIR, 0o700)
        require(lock.check() == held and not os.path.lexists(ROOT / 'reports/deploy/active-deployment-session.json'))
        plan = reviewed(host, BASE / ('review-maintenance-' + prior_plan + '.json'), prior_plan, maximum=8 * 1024**2)
        fleet = reviewed(host, BASE / ('review-fleet-' + prior_fleet + '.json'), prior_fleet)
        require(fleet['maintenanceSha256'] == prior_plan and fleet['fleet']['candidate'] == plan['applicationCommit'])
        active = armed_hold(host, lock, fleet['previousBackendImage'])
        require(lock.check() == held)
        return plan, fleet, active

    plan, fleet, active = inputs()
    armed = active[0]
    # Forward only the three comparison fields, never any raw incident evidence.
    observation = dict(activeSha256=armed['activeSha256'], release=dict(erpEdge=dict(head=armed['release']['erpEdge']['head'])),
                       fleet=dict(backend=dict(image=armed['fleet']['backend']['image'])))
    args = dict(applicationCommit=plan['applicationCommit'], manifestSha256=manifest_digest,
                registryReceipt=dict(file=str(receipt), sha256=registry_digest), operatorCommit=operator_commit,
                priorPlan=prior_plan, priorFleet=prior_fleet, armed=observation)
    program = """import { _storeSmsMaintenancePlan } from './erp-sms-maintenance-plan.mjs';
import fs from 'node:fs';
const review = await _storeSmsMaintenancePlan(JSON.parse(fs.readFileSync(0,'utf8')));
console.log(JSON.stringify([review.planSha256, review.fleetSha256, review.releaseAdmission]));"""
    require(type(recheck_only) is bool)
    if recheck_only:
        program = """import { _recheckSmsMaintenancePlan } from './erp-sms-maintenance-plan.mjs';
import fs from 'node:fs';
const result = await _recheckSmsMaintenancePlan(JSON.parse(fs.readFileSync(0,'utf8')));
process.stdout.write(JSON.stringify(result));"""
    proc = subprocess.run(['/usr/bin/node', '--input-type=module', '-e', program], cwd=scripts,
                          env={**ENV, 'GIT_OPTIONAL_LOCKS':'0', 'GIT_NO_REPLACE_OBJECTS':'1',
                               'GIT_NO_LAZY_FETCH':'1', 'GIT_ALLOW_PROTOCOL':'', 'GIT_TERMINAL_PROMPT':'0'},
                          input=json.dumps(args).encode(), pass_fds=(9,), capture_output=True, timeout=360)
    if recheck_only:
        require(proc.returncode == 0 and not proc.stderr and 0 < len(proc.stdout) <= 65535)
        result = json.loads(proc.stdout)
        binding, rollback = result['binding'], result['rollback']
        require(rollback['backend'] == fleet['previousBackendImage']
                and re.fullmatch('sha256:' + HASH, rollback['frontend']))
        require(binding['planSha256'] == prior_plan and binding['content']['applicationCommit'] == plan['applicationCommit']
                and inputs() == (plan, fleet, active) and lock.check() == held)
        return binding, rollback
    if proc.returncode or proc.stderr:
        # Keep assertion values and all raw child streams inside the owner.
        sites = re.findall(rb'/([a-z0-9-]+[.]mjs:[0-9]+:[0-9]+)\)?(?:\n|$)', proc.stderr)
        raise RuntimeError('ERP_REVIEW_HOLD ' + str(proc.returncode) + ' ' + ','.join(
            value.decode('ascii') for value in sites[:6]))
    require(len(proc.stdout) <= 256)
    maintenance, comparison, admission = json.loads(proc.stdout)
    require(admission is False and all(re.fullmatch(HASH, h) for h in (maintenance, comparison)))
    selected = reviewed(host, BASE / ('review-maintenance-' + maintenance + '.json'), maintenance, maximum=8 * 1024**2)
    readers = reviewed(host, BASE / ('review-fleet-' + comparison + '.json'), comparison)
    require(dict(selected, operations=plan['operations']) == plan
            and readers == dict(fleet, maintenanceSha256=maintenance))
    from erp_sms_owner_sources import _check_sms_owner_sources
    _check_sms_owner_sources(operations=selected['operations'], operator_commit=operator_commit)
    require(inputs() == (plan, fleet, active) and lock.check() == held)
    return maintenance, comparison


def inspect_plan(maintenance, comparison):
    require(os.geteuid() == os.getegid() == 0 and Path.cwd() == ROOT
            and re.fullmatch(HASH, maintenance) and re.fullmatch(HASH, comparison))
    lock = InheritedHost()
    host = observer()

    certificate = Path('/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data/deployment-protected-catalog-restore.json')

    def inputs():
        lock.check()
        host.trusted(BASE, True)
        pg.owned(BASE, stat.S_ISDIR, 0o700)
        require(not os.path.lexists(ROOT / 'reports/deploy/active-deployment-session.json'))
        plan = reviewed(host, BASE / ('review-maintenance-' + maintenance + '.json'),
                        maintenance, maximum=8 * 1024**2)
        fleet = reviewed(host, BASE / ('review-fleet-' + comparison + '.json'), comparison)
        target = plan['applicationCommit']
        image = plan['images']['backend']['image']
        previous = fleet['previousBackendImage']
        require(plan['format'] == 'sabalan-maintenance-image-selection/v2'
                and plan['target'] == dict(composeFile='docker-compose.prod.yml', qaPlanSha256=None)
                and plan['inquirySourceCommit'] is None and re.fullmatch('[a-f0-9]{40}', target)
                and fleet['format'] == 'sabalan-backend-sms-comparison/v1'
                and fleet['maintenanceSha256'] == maintenance and fleet['fleet']['candidate'] == target
                and image != previous and all(re.fullmatch('sha256:' + HASH, i) for i in (image, previous)))
        meta, = json.loads(subprocess.run(DOCKER + ['image', 'inspect', image], check=True,
                                          capture_output=True, timeout=10, env=ENV).stdout)
        config = meta['Config']
        require(meta['Id'] == image and config['WorkingDir'] == '/app' and not config.get('Volumes')
                and config['Labels']['io.sabalan.performance.source-commit'] == target
                and not any(line.startswith(('DEPLOYMENT_', 'SABALAN_', 'DATABASE_URL=', 'BACKEND_', 'NODE_OPTIONS='))
                            for line in config['Env']))
        original = armed_hold(host, lock, previous)
        pin = original[0]
        identity = pg.verify()
        require(identity['database'] == 'sabalanerp' and identity['auth'] == 'scram'
                and identity['systemIdentifier'] == pin['release']['system']
                and identity['databaseOid'] == pin['release']['oid'])
        check_serving_catalog(identity)
        # The retained Paper receipt predates the witnessed same-build
        # database exchange. Bind only its authenticated restore certificate.
        proof = host.restored_lineage()
        stage = BASE / ('incident-' + host.RESTORE_ID) / 'DATABASE_PROMOTED-restore.json'
        host.trusted(certificate)
        pg.owned(certificate, stat.S_ISREG, 0o600)
        info = certificate.lstat()
        require(info.st_nlink == 1 and 0 < info.st_size <= 1024**2)
        raw = certificate.read_bytes()
        original_stage = stage.read_bytes()
        require(hashlib.sha256(original_stage).hexdigest() == proof['promotedSha256']
                and json.loads(raw) == json.loads(original_stage)['protectedCatalogRestore']
                and proof['after'] == dict(name=identity['database'], oid=identity['databaseOid'],
                                           systemIdentifier=identity['systemIdentifier']))
        restore = (info.st_dev, info.st_ino, info.st_ctime_ns, hashlib.sha256(raw).digest())
        graph = transport.render_graph(ROOT / 'deploy/.env.prod', identity, ROOT)
        roles = transport.verify_control_graph(pin['release']['operation'], graph, pin['fleet']['backend']['container'])
        require(re.fullmatch(rb'[a-f0-9]{64}\n', roles))
        url = graph['services']['deployment']['environment']['DATABASE_URL']
        url, n = re.subn(r'([?&]connection_limit=)[1-9][0-9]*(?=&|$)', r'\g<1>2', url)
        require(n == 1)
        lock.check()
        return target, image, identity, url, roles, original, restore

    before = inputs()
    target, image, identity, url = before[:4]
    release = time.strftime('%Y%m%dT%H%M%SZ', time.gmtime()) + '-' + secrets.token_hex(8) + '-release'
    env = dict(NODE_ENV='production', DATABASE_URL=url, BACKEND_RUNTIME_ROLE='control',
               SABALAN_DATABASE_TRANSPORT='native-postgres-v1', SABALAN_DIRECT_TARGET=target,
               DEPLOYMENT_CHECKPOINT_RUNTIME_USER=transport.RUNTIME,
               DEPLOYMENT_MODE='release', DEPLOYMENT_ID='deploy-' + release, DEPLOYMENT_RELEASE_ID=release,
               DEPLOYMENT_TARGET_COMMIT=target, APP_COMMIT=target, DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY='erp-only',
               DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY='erp-only', PGOPTIONS='-c default_transaction_read_only=on')
    cmd = DOCKER + ['run', '--rm', '--pull=never', '--network=none', '--read-only', '--no-healthcheck',
                    '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=128',
                    '--group-add', str(identity['socketGid']), '--log-driver=none',
                    '--mount', 'type=bind,source=/run/sabalan-postgres,target=/run/sabalan-postgres,readonly',
                    '--mount', f'type=bind,source={certificate},target=/app/recovery-coordination/{certificate.name},readonly',
                    '--entrypoint', 'node']
    for key in env:
        cmd.extend(['--env', key])
    cmd.extend([image, 'dist/scripts/deployment-owned-migrations.js', '--verify-native-sms-plan'])
    lock.check()
    result = subprocess.run(cmd, env={**ENV, **env}, stdin=subprocess.DEVNULL, capture_output=True, timeout=100)
    require(before == inputs())
    prediction = validate_native_plan(result, target)
    lock.check()
    return prediction


def validate_native_plan(result, target):
    """Accept only an exact read-only prediction from the pinned candidate."""
    if result.returncode:
        match = re.fullmatch(rb'\{"ok":false,"code":"([A-Z_0-9]{2,76})"\}\n', result.stderr)
        if match and not result.stdout:
            sys.exit('NATIVE_SMS_PLAN_REJECTED ' + match[1].decode('ascii'))
    expected = dict(migration=SMS, sqlSha256=SMS_SHA256, before=LEDGER_SHA256, after=LOADINGS_LEDGER_SHA256,
                    pending=[MEASUREMENT, SMS, LOADINGS], productionAdmission=False, maintenanceRequired=True)
    require(result.returncode == 0 and not result.stderr
            and result.stdout == (json.dumps(expected, separators=(',', ':')) + '\n').encode())
    return dict(candidate=target, before=558, after=561, pending=expected['pending'],
                productionAdmission=False, maintenanceRequired=True)


if __name__ == '__main__':
    os.umask(0o077)
    try:
        if sys.argv[1:] == ['check-enrolled-observer']:
            _check_enrolled_observer()
        else:
            require(len(sys.argv) == 4 and sys.argv[1] == 'plan')
            print(json.dumps(inspect_plan(*sys.argv[2:])))
    except Exception:
        sys.exit('NATIVE_SMS_PLAN_UNPROVEN')
