"""Private argument construction only. No process, file access or admission."""
import re

import native_postgres_transport as transport


def _require(ok):
    if not ok:
        raise ValueError('ERP_SMS_CONTROL_UNPROVEN')


def _sms_control(*, session, identity, deployment_environment, image_inspect,
                 grant_sha256, drain_sha256, hold_sha256, paths):
    """Use only the owner's verified session, native deployment render, image
    inspect and independent file pins. The returned environment is private.
    The owner must bind and recheck all three sources and the existing
    coordination volume under the live lease. This function cannot do so.
    """
    try:
        operation = session['deploymentId']
        release = session['releaseId']
        target = session['targetCommit']
        image = session['controlImage']
        previous = session['rollbackReleaseSet']['backend']
        selection = session['maintenanceImages']['content']
        token = session['leaseToken']
        _require(session['phase'] == 'MUTATION_STARTED' and session['bootstrap'] is False
                 and session['previousApplicationTopology'] == session['targetApplicationTopology'] == 'erp-only'
                 and operation == 'deploy-' + release and re.fullmatch(r'[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release', release)
                 and re.fullmatch('[a-f0-9]{40}', target) and selection['applicationCommit'] == target
                 and selection['target'] == {'composeFile': 'docker-compose.prod.yml', 'qaPlanSha256': None}
                 and selection['inquirySourceCommit'] is None and selection['images']['backend']['image'] == image
                 and image != previous and all(re.fullmatch('sha256:[a-f0-9]{64}', v) for v in (image, previous))
                 and all(type(v) is str and re.fullmatch('[a-f0-9]{64}', v)
                         for v in (token, grant_sha256, drain_sha256, hold_sha256))
                 and len({grant_sha256, drain_sha256, hold_sha256}) == 3)
        config = image_inspect['Config']
        _require(image_inspect['Id'] == image and config['WorkingDir'] == '/app' and not config.get('Volumes')
                 and config['Labels']['io.sabalan.performance.source-commit'] == target
                 and not any(line.startswith(('DEPLOYMENT_', 'SABALAN_', 'DATABASE_URL=', 'BACKEND_',
                                              'RECOVERY_COORDINATION_DIR=', 'NODE_OPTIONS=', 'PGOPTIONS=',
                                              'SYSTEM_RECOVERY_OPERATION_ID=', 'ERP_API_')) for line in config['Env']))

        gid = identity['socketGid']
        _require(type(gid) is int and gid > 0 and identity['database'] == 'sabalanerp'
                 and identity['auth'] == 'scram' and identity['operator'] == identity['peerRole'] != transport.RUNTIME
                 and identity['socketDirectory'] == '/run/sabalan-postgres'
                 and deployment_environment['BACKEND_RUNTIME_ROLE'] == 'control'
                 and deployment_environment['SABALAN_DATABASE_TRANSPORT'] == transport.TRANSPORT
                 and deployment_environment['DEPLOYMENT_CHECKPOINT_RUNTIME_USER'] == transport.RUNTIME)
        url = deployment_environment['DATABASE_URL']
        uri, _, _ = transport.owner.database_transport(url, transport.TRANSPORT)
        _require(uri.username == identity['operator'] and not any(c in url for c in '\r\n\0'))
        url, count = re.subn(r'([?&]connection_limit=)[1-9][0-9]*(?=&|$)', r'\g<1>2', url)
        _, params, _ = transport.owner.database_transport(url, transport.TRANSPORT)
        _require(count == 1 and [v for k, v in params if k == 'connection_limit'] == ['2'])

        env = dict(NODE_ENV='production', DATABASE_URL=url, BACKEND_RUNTIME_ROLE='control',
                   BACKEND_DB_CONNECTION_LIMIT='2', SABALAN_DATABASE_TRANSPORT=transport.TRANSPORT,
                   DEPLOYMENT_CHECKPOINT_RUNTIME_USER=transport.RUNTIME, SABALAN_DIRECT_TARGET=target,
                   DEPLOYMENT_MODE='release', DEPLOYMENT_ID=operation, DEPLOYMENT_RELEASE_ID=release,
                   DEPLOYMENT_TARGET_COMMIT=target, APP_COMMIT=target, DEPLOYMENT_LEASE_TOKEN=token,
                   DEPLOYMENT_CONTROL_IMAGE=image, DEPLOYMENT_PREVIOUS_BACKEND_IMAGE=previous,
                   DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY='erp-only',
                   DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY='erp-only', DEPLOYMENT_SMS_GRANT_SHA256=grant_sha256)
        argv = ['/usr/bin/docker', '--host=unix:///var/run/docker.sock', 'run', '--rm',
                '--name', 'sabalan-sms-' + operation,
                '--pull=never', '--network=none', '--read-only', '--no-healthcheck',
                '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=128',
                '--group-add', str(gid), '--log-driver=none', '--entrypoint', 'sh',
                '--mount', 'type=bind,source=/run/sabalan-postgres,target=/run/sabalan-postgres,readonly',
                # Bind the existing volume directory. Never auto-create an
                # empty volume or acquire a different runtime ownership lock.
                '--mount', 'type=bind,source=/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data,'
                           'target=/app/recovery-coordination']
        # Use the same paths held open by verified_sms_inputs throughout
        # the child lifetime. No path is selected by a grant or by Docker.
        for role, suffix, name in (('grant', operation, 'sabalan-native-sms'),
                                   ('drain', operation, 'sabalan-native-sms-drain'),
                                   ('hold', hold_sha256, 'sabalan-buyer-sms-hold')):
            source = f'/var/lib/sabalan-blue-green/sms-{role}-{suffix}.json'
            _require(str(paths[role]) == source)
            argv.extend(['--mount', f'type=bind,source={source},target=/run/{name}.json,readonly'])
        for key in env:
            argv.extend(['--env', key])
        argv.extend([image, 'scripts/with-backend-control-ownership.sh', 'node',
                     'dist/scripts/deployment-owned-migrations.js', '--apply-native-sms-tracking'])
        return argv, {'PATH': '/usr/bin:/bin', 'LC_ALL': 'C', **env}
    except Exception:
        raise ValueError('ERP_SMS_CONTROL_UNPROVEN') from None
