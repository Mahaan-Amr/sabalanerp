"""Private native Maintenance arguments only. No lease, admission or process."""
import json
import re
import time

import native_postgres_transport as transport


def _require(ok):
    if not ok:
        raise ValueError('ERP_SMS_CHECKPOINT_CONTROL_UNPROVEN')


def _sms_checkpoint_control(*, session, identity, graph, image_inspect, retention_sha256):
    return _drained_command(session=session, identity=identity, graph=graph, image_inspect=image_inspect,
                            action='checkpoint', retention_sha256=retention_sha256)


def _drained_command(*, session, identity, graph, image_inspect, action, retention_sha256=None, after_retention=False,
                     mutation_deadline_ms=None, data_step=None, return_report=None):
    """Render only the original phase-specific Maintenance commands.

    The owner must keep the same production project, overlays, mounts, image,
    role pin, receipt and drained lease guarded across Compose resolution and
    use. Never log the returned environment or merge it with ambient variables.
    """
    try:
        phase = session['phase']
        drained = 'SERVICES_DRAINED'
        remote = 'REMOTE_CHECKPOINT_VERIFIED'
        transitions = {drained: 'LOCAL_CHECKPOINT_VERIFIED', 'LOCAL_CHECKPOINT_VERIFIED': remote}
        early = {'LEASE_ACQUIRED': 'MAINTENANCE_REQUESTED', 'MAINTENANCE_REQUESTED': 'TRAFFIC_BLOCKED'}
        serving = phase in (*early, 'TRAFFIC_BLOCKED')
        cancel_request = action == 'abort-requested'
        unchanged = cancel_request or action in ('previous-gates', 'previous-off', 'previous-reclose', 'finish-aborted')
        if unchanged:
            _require(phase == ('MAINTENANCE_REQUESTED' if cancel_request else 'TRAFFIC_BLOCKED')
                     and not after_retention and retention_sha256 is None
                     and not {'purpose', 'firstRoleCutover', 'firstRoleRuntime', 'preservedClamav'}.intersection(session)
                     and not session['rollbackReleaseSet'].get('clamav')
                     and session['maintenanceImages']['content']['uploadPolicy'] == 'no-malware-scan')
        closing = phase == 'TRAFFIC_BLOCKED' and action == 'finish-drain'
        preparing = action == 'prepare'
        acquiring = action == 'acquire'
        admission = action == 'admit-customer-cheques'
        data = action == 'migration-data'
        if data:
            from erp_sms_data_steps import _fixed_steps
            steps = _fixed_steps(session)
            _require(type(data_step) is int and 0 <= data_step < len(steps))
        else:
            _require(data_step is None)
        migrated = phase == 'MIGRATIONS_APPLIED'
        starting = action == 'begin-release'
        released = phase == 'RELEASE_STARTED'
        measuring = action == 'performance-identity'
        gates = action == 'release-gates'
        if measuring or gates:
            _require(released)
        passing = action == 'finish-gates'
        passed = phase == 'GATES_PASSED'
        _require((passed and action=='begin-rollback-558') == (return_report is not None))
        if return_report is not None:
            from erp_sms_lease import _gate_report_pin
            _gate_report_pin(return_report)
        opening = action == 'begin-traffic'
        opened = phase == 'TRAFFIC_OPENED'
        # These private selectors render only the exact terminal branches of
        # deploy.sh. Neither result strings nor shell commands come from a file.
        outcomes = {
            'finish-success': 'COMPLETED',
            'finish-notice-failure': 'COMPLETED_WITH_NOTIFICATION_FAILURE',
            'finish-recovery': 'RECOVERY_REQUIRED',
        }
        notice = action in ('notify-success', 'notify-recovery')
        if opening or opened:
            _require(after_retention is True and retention_sha256 is not None
                     and re.fullmatch('[a-f0-9]{64}', session['leaseToken'])
                     and session['maintenanceImages']['content']['uploadPolicy'] == 'no-malware-scan'
                     and not session['rollbackReleaseSet'].get('clamav') and 'preservedClamav' not in session
                     and not {'purpose', 'firstRoleCutover', 'firstRoleRuntime'}.intersection(session)
                     and ((passed and opening) or (opened and
                          (action in ('heartbeat', 'maintenance-off', 'reclose-traffic') or notice or action in outcomes))))
        elif passing or passed:
            _require(after_retention is True and retention_sha256 is not None
                     and re.fullmatch('[a-f0-9]{64}', session['leaseToken'])
                     and ((released and passing) or (passed and action in ('heartbeat','begin-rollback-558'))))
        elif starting or released:
            _require(after_retention is True and retention_sha256 is not None
                     and re.fullmatch('[a-f0-9]{64}', session['leaseToken'])
                     and ((starting and migrated) or (released and (measuring or gates or action in ('heartbeat', 'begin-rollback-558')))))
        mutating = phase == 'MUTATION_STARTED'
        begin = action == 'begin-installation'
        finish = action == 'finish-migrations'
        if admission or data:
            qualification = session['customerChequeQualification']
            now_ms = time.time_ns() // 1_000_000
            _require(migrated and type(mutation_deadline_ms) is int
                     and 2 <= mutation_deadline_ms - now_ms <= 900_000
                     and set(qualification) == {'receipt', 'lifecycle', 'manifestSha256'}
                     and qualification['receipt'] is True and qualification['lifecycle'] is True
                     and re.fullmatch('[a-f0-9]{64}', qualification['manifestSha256']))
        else:
            _require(mutation_deadline_ms is None)
        restore = {'rollback-558': 'deployment-rollback', 'finalize-558': 'deployment-finalize-recovery'}.get(action)
        rollback = action == 'begin-rollback-558'
        rollback_gates = action == 'rollback-gates'
        rollback_outcomes = {
            'finish-rollback-recovery': 'RECOVERY_REQUIRED',
            'finish-rollback': 'ROLLED_BACK',
            'finish-rollback-notice-failure': 'COMPLETED_WITH_NOTIFICATION_FAILURE',
        }
        returning = action in ('rollback-off', 'rollback-reclose', 'notify-rollback', *rollback_outcomes)
        if restore or rollback or rollback_gates or returning:
            _require((mutating or migrated or released or passed if rollback else phase == 'ROLLBACK_STARTED')
                     and after_retention is True and retention_sha256 is not None
                     and re.fullmatch('[a-f0-9]{64}', session['leaseToken'])
                     and not {'purpose', 'firstRoleCutover', 'firstRoleRuntime', 'preservedClamav'}.intersection(session)
                     and not session['rollbackReleaseSet'].get('clamav')
                     and session['maintenanceImages']['content']['uploadPolicy'] == 'no-malware-scan')
        elif begin or finish or mutating:
            _require(after_retention is True and retention_sha256 is not None
                     and re.fullmatch('[a-f0-9]{64}', session['leaseToken'])
                     and ((begin and phase == remote) or (mutating and (finish or action == 'heartbeat'))))
        elif released or passed or opened:
            _require(measuring or gates or passing or opening or opened or action == 'heartbeat')
        elif migrated:
            _require((admission or data or starting or action == 'heartbeat') and after_retention is True
                     and re.fullmatch('[a-f0-9]{64}', session['leaseToken']))
        elif preparing:
            _require(phase == 'PREFLIGHT' and 'leaseToken' not in session and retention_sha256 is None)
        elif serving:
            _require(retention_sha256 is None and re.fullmatch('[a-f0-9]{64}', session['leaseToken']))
            _require(unchanged or closing or (action == 'maintenance-on' and phase == 'MAINTENANCE_REQUESTED')
                     or (action == 'transition' and phase in early)
                     or (action == 'heartbeat' and phase in early.values()))
        elif acquiring:
            _require(phase == 'PREFLIGHT' and retention_sha256 is None
                     and re.fullmatch('[a-f0-9]{64}', session['leaseToken']))
        else:
            _require(phase in (*transitions, remote) and action in
                     ('checkpoint', 'heartbeat', 'export-holds', 'transition', 'apply'))
            _require(re.fullmatch('[a-f0-9]{64}', session['leaseToken']))
        stage = 'BEFORE_CHECKPOINT'
        _require(type(after_retention) is bool)
        if after_retention:
            _require((restore or rollback_gates or returning or begin or mutating or migrated or released or passed or opened or (action == 'heartbeat' and phase == remote))
                     and retention_sha256 is not None)
            stage = 'AFTER_CHECKPOINT'
        outcome = outcomes.get(action)
        recovery = action in ('finish-recovery', 'notify-recovery')
        if unchanged:
            if cancel_request or action == 'finish-aborted':
                phase, action = 'ABORTED', 'finish'
            elif action != 'previous-gates':
                action = 'maintenance-on' if action == 'previous-reclose' else 'maintenance-off'
        elif returning:
            notice = action == 'notify-rollback'
            outcome = rollback_outcomes.get(action)
            if outcome:
                phase, action = outcome, 'finish'
            elif not notice:
                action = 'maintenance-on' if action == 'rollback-reclose' else 'maintenance-off'
        elif rollback:
            phase, action = 'ROLLBACK_STARTED', 'transition'
        elif opening:
            phase, action = 'TRAFFIC_OPENED', 'transition'
        elif opened and outcome:
            phase, action = outcome, 'finish'
        elif opened and action == 'reclose-traffic':
            action = 'maintenance-on'
        elif opened and recovery:
            phase = 'RECOVERY_REQUIRED'
        elif passing:
            phase, action = 'GATES_PASSED', 'transition'
        elif starting:
            phase, action = 'RELEASE_STARTED', 'transition'
        elif begin or finish:
            # Never extend the ordinary checkpoint transition table into DDL.
            phase, action = ('MUTATION_STARTED' if begin else 'MIGRATIONS_APPLIED'), 'transition'
        elif closing:
            # Only the post-stop owner uses this path. Ordinary serving
            # transitions must still reject TRAFFIC_BLOCKED as their source.
            phase, action = drained, 'transition'
        elif serving:
            if action == 'transition':
                phase = early[phase]
        elif action == 'checkpoint':
            _require(phase == drained and retention_sha256 is not None)
        elif action == 'transition':
            _require(retention_sha256 is not None)
            phase = transitions[phase]
        elif action == 'apply':
            _require(phase == remote and retention_sha256 is not None)
            stage = 'AFTER_CHECKPOINT'
        elif action == 'export-holds':
            stage = {drained: 'BEFORE_CHECKPOINT', remote: 'AFTER_CHECKPOINT'}[phase]
        else:
            _require(preparing or acquiring or phase == drained or retention_sha256 is not None)
        if action == 'export-holds':
            _require(retention_sha256 is None)
        if retention_sha256 is not None:
            _require(re.fullmatch('[a-f0-9]{64}', retention_sha256))
        operation = session['deploymentId']
        release = session['releaseId']
        target = session['targetCommit']
        image = session['controlImage']
        binding = session['maintenanceImages']
        plan = binding['content']
        previous = session['rollbackReleaseSet']
        _require(session['bootstrap'] is False
                 and session['previousApplicationTopology'] == session['targetApplicationTopology'] == 'erp-only'
                 and operation == 'deploy-' + release and re.fullmatch(r'[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release', release)
                 and type(session['owner']) is str and session['owner']
                 and binding['format'] == 'sabalan-maintenance-image-binding/v2'
                 and re.fullmatch('[a-f0-9]{64}', binding['planSha256'])
                 and re.fullmatch('[a-f0-9]{40}', target) and plan['applicationCommit'] == target
                 and plan['target'] == dict(composeFile='docker-compose.prod.yml', qaPlanSha256=None)
                 and plan['inquirySourceCommit'] is None and not previous.get('inquiry')
                 and image == plan['images']['backend']['image'] == image_inspect['Id']
                 and image != previous['backend'] and re.fullmatch('sha256:[a-f0-9]{64}', image))
        config = image_inspect['Config']
        _require(config['WorkingDir'] == '/app' and not config.get('Volumes')
                 and config['Labels']['io.sabalan.performance.source-commit'] == target
                 and not any(line.startswith(('DEPLOYMENT_', 'SABALAN_', 'DATABASE_URL=', 'BACKEND_',
                                              'RECOVERY_COORDINATION_DIR=', 'NODE_OPTIONS=', 'PGOPTIONS=',
                                              'SYSTEM_RECOVERY_OPERATION_ID=', 'ERP_API_')) for line in config['Env']))

        services = graph['services']
        transport.verify_fleet_graph(services)
        service = services['deployment']
        environment = service['environment']
        gid = identity['socketGid']
        _require(graph['name'] == 'sabalanerp' and 'postgres' not in services
                 and type(gid) is int and gid > 0 and service['group_add'] == [str(gid)]
                 and identity['database'] == 'sabalanerp' and identity['auth'] == 'scram'
                 and identity['peerRole'] == identity['operator'] != transport.RUNTIME
                 and identity['socketDirectory'] == '/run/sabalan-postgres'
                 and environment['SABALAN_DATABASE_TRANSPORT'] == transport.TRANSPORT
                 and environment['BACKEND_RUNTIME_ROLE'] == 'control'
                 and environment['DEPLOYMENT_CHECKPOINT_RUNTIME_USER'] == transport.RUNTIME
                 and environment['RECOVERY_COORDINATION_DIR'] == '/app/recovery-coordination'
                 and environment['DEPLOYMENT_LOCAL_ROLLBACK_KEY_FILE'] == '/run/deployment-secrets/local-rollback-key'
                 and environment['DEPLOYMENT_REMOTE_RECOVERY_PUBLIC_KEY_FILE'] == '/run/deployment-secrets/remote-recovery-public.pem'
                 and environment['DEPLOYMENT_REMOTE_MOUNT'] == '/app/deployment-remote'
                 and environment['DEPLOYMENT_REPORT_DIR'] == '/app/deployment-reports'
                 and not any(k.startswith(('DEPLOYMENT_SMS_', 'ERP_API_'))
                             or k in ('NODE_OPTIONS', 'PGOPTIONS', 'SYSTEM_RECOVERY_OPERATION_ID')
                             for k in environment))
        uri, _, _ = transport.owner.database_transport(environment['DATABASE_URL'], transport.TRANSPORT)
        _require(uri.username == identity['operator'])
        for path, readonly in (('/run/sabalan-postgres', True), ('/run/deployment-secrets', True),
                               ('/app/deployment-remote', False), ('/app/deployment-reports', False)):
            mount, = [v for v in service['volumes'] if v['target'] == path]
            _require(mount['type'] == 'bind' and mount.get('read_only', False) is readonly)
            if path == '/app/deployment-remote':
                _require(mount['source'] == '/mnt/sabalanerp-independent-recovery')
            if path == '/app/deployment-reports':
                _require(mount['source'] == '/opt/sabalanerp/reports/deploy')
            if path == '/run/sabalan-postgres':
                _require(mount['source'] == path and not mount.get('bind', {}).get('create_host_path'))

        env = dict(BACKEND_RUNTIME_ROLE='control', APP_COMMIT=target, SABALAN_DIRECT_TARGET=target,
                   DEPLOYMENT_MODE='release', DEPLOYMENT_ID=operation, DEPLOYMENT_RELEASE_ID=release,
                   DEPLOYMENT_TARGET_COMMIT=target, DEPLOYMENT_PHASE=phase,
                   DEPLOYMENT_OWNER=session['owner'],
                   DEPLOYMENT_LEASE_MS='1200000', DEPLOYMENT_CONTROL_IMAGE=image, DEPLOYMENT_BACKEND_IMAGE=image,
                   DEPLOYMENT_INITIAL_SCHEMA_BOOTSTRAP='false', DEPLOYMENT_CLAMAV_REPAIR='false',
                   DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY='erp-only', DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY='erp-only',
                   INQUIRY_RECOVERY_MODE='erp-only', INQUIRY_ALREADY_DRAINED='true',
                   DEPLOYMENT_MAINTENANCE_IMAGE_BINDING_HEX=json.dumps(
                       binding, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode().hex())
        if preparing:
            # Only deployment-control creates the lease token. Never synthesize one.
            for field, key in (('rollbackPerformanceEnvironment', 'DEPLOYMENT_PREVIOUS_PERFORMANCE_ENVIRONMENT'),
                               ('customerChequeQualification', 'DEPLOYMENT_CUSTOMER_CHEQUE_QUALIFICATION')):
                env[key] = json.dumps(session[field], separators=(',', ':'), allow_nan=False)
        else:
            env['DEPLOYMENT_LEASE_TOKEN'] = session['leaseToken']
            if acquiring:
                env['DEPLOYMENT_RECOVERY_PREFLIGHT_PASSED'] = 'false'
        if retention_sha256 is not None:
            env['DEPLOYMENT_REMOTE_RETENTION_RECEIPT'] = (
                f'/app/deployment-reports/remote-retention-{operation}-{stage}.json')
            env['DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256'] = retention_sha256
        if notice or outcome:
            _require(opened or returning)
            result = 'RECOVERY_REQUIRED' if recovery or outcome == 'RECOVERY_REQUIRED' else (
                'ROLLED_BACK' if returning else 'COMPLETED')
            env['DEPLOYMENT_RESULT'] = result
            env['DEPLOYMENT_ORIGINAL_RESULT'] = result if outcome == 'COMPLETED_WITH_NOTIFICATION_FAILURE' else ''
        if admission:
            env['DEPLOYMENT_CUSTOMER_CHEQUE_MUTATION_DEADLINE_MS'] = str(mutation_deadline_ms)
        if gates or rollback_gates or action == 'previous-gates':
            env.update(DEPLOYMENT_GATE_MODE='PREVIOUS_UNCHANGED' if unchanged else 'ROLLBACK' if rollback_gates else 'RELEASE',
                       DEPLOYMENT_ALLOW_MISSING_PERFORMANCE_EXPORT_TABLE='false')
        if 'preservedClamav' in session:
            scanner = json.dumps(session['preservedClamav'], separators=(',', ':'), ensure_ascii=False,
                                 allow_nan=False).encode()
            _require(0 < len(scanner) <= 16384)
            env['DEPLOYMENT_PRESERVED_CLAMAV_BINDING_HEX'] = scanner.hex()
        for role in ('backend', 'frontend', 'nginx', 'postgres', 'clamav'):
            if role == 'clamav' and not previous.get(role):
                continue
            _require(re.fullmatch('sha256:[a-f0-9]{64}', previous[role]))
            env['DEPLOYMENT_PREVIOUS_' + role.upper() + '_IMAGE'] = previous[role]
        _require(not any(c in session['owner'] for c in '\0\r\n'))
        argv = ['/usr/bin/docker', '--host=unix:///var/run/docker.sock', 'compose', '-p', 'sabalanerp',
                '--env-file', '/opt/sabalanerp/deploy/.env.prod', '-f', '/opt/sabalanerp/docker-compose.prod.yml',
                '-f', '/etc/sabalan-runtime/docker-compose.native-postgres.yml',
                '-f', '/etc/sabalan-runtime/docker-compose.host-ingress.yml', '--profile', 'deployment',
                'run', '-T', '--rm']
        if action in ('export-holds', 'apply'):
            # Suppress Compose progress and interpolation warnings for the
            # retention protocol only. The resolved graph must still match.
            argv[2:3] = ['--log-level=error', 'compose', '--progress', 'quiet']
        if action == 'checkpoint':
            argv.extend(['--name', 'sabalan-checkpoint-' + operation])
        elif restore:
            argv.extend(['--name', 'sabalan-restore-' + operation])
        argv.extend(['--no-deps', '--pull=never'])
        if action == 'checkpoint' or admission or restore:
            argv.extend(['--entrypoint', 'sh'])
        argv.extend(['--label', 'io.sabalan.deployment.id=' + operation])
        for key in env:
            argv.extend(['-e', key])
        argv.append('deployment')
        if restore:
            argv.extend(['scripts/with-backend-control-ownership.sh', 'node', 'dist/scripts/' + restore + '.js'])
        elif action == 'checkpoint':
            argv.extend(['scripts/with-backend-control-ownership.sh', 'node', 'dist/scripts/deployment-checkpoint.js'])
        elif notice:
            argv.extend(['node', 'dist/scripts/deployment-notify.js'])
        elif gates or rollback_gates or action == 'previous-gates':
            argv.extend(['node', 'dist/scripts/deployment-gates.js'])
        elif measuring:
            argv.extend(['node', 'dist/scripts/deployment-performance-identity.js',
                         '/app/deployment-reports/performance-database-' + operation + '.json'])
        elif data:
            argv.extend(steps[data_step][0])
        elif admission:
            argv.extend(['scripts/with-backend-control-ownership.sh', 'node', 'dist/scripts/deployment-control.js', action])
        elif action in ('prepare', 'acquire', 'transition', 'heartbeat', 'maintenance-on') or (
                (opened or returning or unchanged) and action in ('maintenance-off', 'finish')):
            argv.extend(['node', 'dist/scripts/deployment-control.js', action])
        else:
            argv.extend(['node', 'dist/scripts/deployment-retention-local.js', action, stage])
        return argv, dict(PATH='/usr/bin:/bin', LC_ALL='C', SABALAN_POSTGRES_SOCKET_GID=str(gid),
                          BACKEND_DB_CONNECTION_LIMIT='2', DATABASE_APPLICATION_NAME='sabalanerp-deployment',
                          DEPLOYMENT_APPLICATION_TOPOLOGY='erp-only', **env)
    except Exception:
        raise ValueError('ERP_SMS_CHECKPOINT_CONTROL_UNPROVEN') from None
