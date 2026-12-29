"""Read the actual native 558 predecessor using only the pinned 560 image.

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
from erp_native_checkpoint import (check_serving_catalog, LEDGER_SHA256, MEASUREMENT,
                                   MEASURED_SMS_LEDGER_SHA256, SMS, SMS_SHA256)
from erp_sms_installation import armed_hold

DOCKER = ['/usr/bin/docker', '--host=unix:///var/run/docker.sock']
ENV = {'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}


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
    if result.returncode:
        match = re.fullmatch(rb'\{"ok":false,"code":"([A-Z_0-9]{2,76})"\}\n', result.stderr)
        if match and not result.stdout:
            sys.exit('NATIVE_SMS_PLAN_REJECTED ' + match[1].decode('ascii'))
    expected = dict(migration=SMS, sqlSha256=SMS_SHA256, before=LEDGER_SHA256, after=MEASURED_SMS_LEDGER_SHA256,
                    pending=[MEASUREMENT, SMS], productionAdmission=False, maintenanceRequired=True)
    require(result.returncode == 0 and not result.stderr
            and result.stdout == (json.dumps(expected, separators=(',', ':')) + '\n').encode())
    lock.check()
    return dict(candidate=target, before=558, after=560, pending=expected['pending'],
                productionAdmission=False, maintenanceRequired=True)


if __name__ == '__main__':
    os.umask(0o077)
    try:
        require(len(sys.argv) == 4 and sys.argv[1] == 'plan')
        print(json.dumps(inspect_plan(*sys.argv[2:])))
    except Exception:
        sys.exit('NATIVE_SMS_PLAN_UNPROVEN')
