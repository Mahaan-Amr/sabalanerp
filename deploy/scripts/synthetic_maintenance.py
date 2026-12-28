"""Private Maintenance implementation. Invoked only by the FD9 owner, never by the edge."""
import hashlib
import json
import os
from pathlib import Path
import re
import select
import stat
import sys
import subprocess
import tempfile

import native_checkpoint as archive
from native_advisory import InheritedHost
from native_provision import _write
from docker_engine_controller import require

HERE = Path(__file__).resolve().parent
ROOT = Path('/opt/sabalanerp')
STATE = ROOT / '.deploy-state'
VOLUMES = Path('/var/lib/docker/volumes')
COORD = VOLUMES / 'sabalanerp_recovery_coordination/_data'
PACKAGES = VOLUMES / 'sabalanerp_backend_recovery/_data/packages'
REMOTE = Path('/srv/sabalanerp-qa/remote')
DOCKER = ['docker', '--host', 'unix:///var/run/docker.sock']
ENV = {'PATH': '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', 'LC_ALL': 'C'}
PREFIX = '6af61eefc035a0e625ddffb53a005ea581082bcf47650582539d55fe974bdd60'
PAPER_BLUE = 'c7cc8358d2a742f1d1623508d14060eabdbc0585'
DAY = '20261227090000_attendance_day_completion'
PAPER = '20261227100000_paper_delivery_receipt'
BEFORE = {'current':439, 'accounting':548, 'reader':555, 'day':556, 'paper':557}
SETS = {
    'current': ('sabalan-synthetic-current-grant/v1', '7f954e2ab03186cf9274b1032e4406b83e25b33700e5c6ef69070b638f28b137', 548),
    'accounting': ('sabalan-native-accounting-grant/v1', 'f24570908e300567f1f8483ab95e7ecbc58049bdb7e0e8a98c4bf5f07fa31040', 555),
    'reader': ('sabalan-native-reader-grant/v1', '34c90df54747ea75225774c571792e1ebbe7aba27506de9feb96aaf07b761370', 556),
    'day': ('sabalan-native-attendance-day-grant/v1', 'abfd4afec886658bb5f087b317be1e157170140909e9cc005b7698f3db8e419e', 557),
    'paper': ('sabalan-native-paper-receipt-grant/v1', '1e7d8668b3c91d453817f782f470dae7960f56664b0a68ee1f5edbc5b671ad6a', 558),
}


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def read(path, mode):
    info = archive._snapshot(path)
    require(info.st_uid == 0 and stat.S_IMODE(info.st_mode) == mode and 0 < info.st_size <= 64 * 1024**2)
    raw = path.read_bytes()
    require(archive._identity(archive._snapshot(path)) == archive._identity(info))
    return raw


def observed(script, command, **options):
    # Both Python and the outer owner apply the same pinned, finite vocabulary.
    rules = archive._parse((HERE / 'synthetic-diagnostics.json').read_bytes())
    rule = rules[script]
    allowed = set(rules['common']) | set(rule['codes']) | set(rule.get('lines', {}))
    code = 'CONTROL_CHILD_EXIT'
    try:
        result = subprocess.run(command, stderr=subprocess.PIPE, **options)
        if result.returncode == 0:
            return result
        try:
            last = result.stderr.splitlines()[-1]
            if script in ('retention-host', 'retention-local'):
                if last == rule['codes'][0].encode('ascii'):
                    code = rule['codes'][0]
            else:
                envelope = archive._parse(last)
                if envelope.get('ok') is False:
                    value = envelope.get('code')
                    line = envelope.get('line')
                    if script == 'synthetic-acl' and isinstance(line, str) and re.fullmatch('[1-9][0-9]{0,3}', line):
                        print('SYNTHETIC_LOCATION:deployment-synthetic-acl.js:' + line, file=sys.stderr)
                    code = value if isinstance(value, str) and value in allowed else 'CONTROL_CODE_UNLISTED'
        except (ValueError, TypeError, IndexError, AttributeError, RuntimeError):
            pass
    except subprocess.TimeoutExpired:
        code = 'CONTROL_CHILD_TIMEOUT'
    except OSError:
        pass
    require(code in allowed)
    print('SYNTHETIC_DIAG:' + script + ':' + code, file=sys.stderr)
    raise RuntimeError('SYNTHETIC_CONTROL_FAILED')


class Stage:
    def __init__(self, host, review, pin, runtime=False):
        require(type(host) is InheritedHost and re.fullmatch('[a-f0-9]{64}', pin))
        self.host, self.review, self.pin = host, review, pin
        self.selector = {**ENV, **{key: os.environ[key] for key in
                         ('DEPLOYMENT_QA_REHEARSAL_PLAN_FILE', 'DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256')}}
        if 'WSL_INTEROP' in os.environ:
            self.selector['WSL_INTEROP'] = os.environ['WSL_INTEROP']
        if runtime:
            digest = os.environ['SABALAN_QA_ACL_BUILD_SHA256']
            require(re.fullmatch('[a-f0-9]{64}', digest))
            self.selector['SABALAN_QA_ACL_BUILD_SHA256'] = digest
            spec = read(Path(review), 0o400)
            require(sha(spec) == pin)
            raw = read(Path(archive._parse(spec)['buildFile']), 0o400)
            require(sha(raw) == digest)
            self.build = archive._parse(raw)
        self.live = self.observe('identity')
        self.binding = self.live['binding']
        self.stage = self.binding['stage']
        require(runtime == (self.stage == 'runtime'))
        self.paper_blue = self.binding['blue'] == PAPER_BLUE
        require(self.paper_blue or self.stage not in ('day','paper'))
        if self.paper_blue and runtime:
            require(self.build['target'] == self.binding['target'] and self.build['image'] == self.binding['image']
                    and self.build['prefix'] == self.binding['prefixPin'] and self.live['count'] == 558)
        self.operation = self.binding['operation']
        self.release = self.operation.removeprefix('deploy-')
        self.directory = Path(self.live['dir'])
        self.identity = STATE / ('synthetic-' + self.operation + '.json')
        self.grant = STATE / ('native-accounting-grant-' + self.operation + '.json')
        require(re.fullmatch('[a-f0-9]{64}', self.binding['postgres']))
        self.proc_socket = Path('/proc') / str(self.live['postgresPid']) / 'root/run/postgresql'
        self.socket = Path('/var/lib/docker/rootfs/overlayfs') / self.binding['postgres'] / 'run/postgresql'
        self.recheck_socket()
        self.token = None
        self.retention = {}
        self.advisory = None
        self.grant_sha = None
        self.lock_identity = None
        if runtime:
            for suffix in ('-inspect.json','-verify.json','-apply.json','-seal.json','-restore.json',
                           '-verify-restore.json','-original-roles.json','-expected-roles.json',
                           '-terminal-readback.json','.session.json','.blue-plan.json'):
                require(not os.path.lexists(self.directory / (self.operation + suffix)))
        for path in [self.identity, self.grant, self.directory / 'active-deployment-session.json',
                     self.directory / 'active-deployment.jsonl', COORD / 'deployment-maintenance.json',
                     self.directory / (self.operation + '.journal.jsonl')]:
            require(not os.path.lexists(path))
        raw = archive._canonical(self.binding)
        self.binding_sha = sha(raw)
        _write(self.identity, raw, 0o400)

    def observe(self, mode):
        self.host.check()
        with tempfile.TemporaryFile(dir=STATE) as result:
            fd = result.fileno()
            require(fd > 2 and fd != 9)
            subprocess.run(['node', HERE / 'synthetic-maintenance-target.mjs', self.review, self.pin, mode],
                           cwd=ROOT, env=dict(self.selector, SABALAN_OBSERVATION_FD=str(fd)), check=True,
                           pass_fds=(9, fd), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, timeout=180)
            result.seek(0)
            data = archive._parse(result.read(64 * 1024**2))
        self.host.check()
        if mode != 'identity':
            require(all(data[key] == self.live[key] for key in ('binding', 'dir', 'postgresPid', 'socket', 'socketDirectory')))
        return data

    def recheck_socket(self):
        require(self.socket.resolve(strict=True) == self.socket)
        for directory in (self.proc_socket, self.socket):
            for name, kind, key in (('', stat.S_ISDIR, 'socketDirectory'), ('.s.PGSQL.5432', stat.S_ISSOCK, 'socket')):
                info = (directory / name).lstat()
                require(kind(info.st_mode) and [str(info.st_dev), str(info.st_ino)] == self.live[key])

    def check(self):
        self.host.check()
        self.recheck_socket()
        require(self.advisory is not None and self.advisory.poll() is None)
        require(sha(read(self.identity, 0o400)) == self.binding_sha)

    def acquire(self):
        self.host.check()
        require(self.advisory is None)
        cmd = DOCKER + ['exec', '-i', '-e', 'PGAPPNAME=sabalan-lock-' + self.operation,
                        self.binding['postgres'], 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1',
                        '-U', 'sabalan_qa_control', '-d', 'postgres']
        self.advisory = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                         stderr=subprocess.DEVNULL, env=ENV, cwd=ROOT)
        self.advisory.stdin.write(
            b"SELECT pg_backend_pid(),extract(epoch FROM backend_start)::numeric(24,6)::text,"
            b"(pg_control_system()).system_identifier::text FROM pg_stat_activity WHERE pid=pg_backend_pid() "
            b"AND inet_server_addr() IS NULL AND session_user=current_user AND pg_try_advisory_lock(741936425::bigint);\n")
        self.advisory.stdin.flush()
        require(select.select([self.advisory.stdout], [], [], 10)[0])
        pid, birth, system = self.advisory.stdout.readline().decode('ascii').strip().split('|')
        require(system == self.binding['system'] and re.fullmatch(r'\d+\.\d{6}', birth))
        self.lock_identity = (int(pid), birth)
        self.check()

    def close(self):
        if self.advisory is not None:
            self.advisory.stdin.close()
            require(self.advisory.wait(timeout=15) == 0)
            self.advisory.stdout.close()
        self.host.check()

    def checkpoint(self, mode):
        self.check()
        lease = self.observe(mode)['lease']
        expected = 'REMOTE_CHECKPOINT_VERIFIED' if mode == 'checkpoint' else 'MUTATION_STARTED'
        session = archive._parse(read(self.directory / 'active-deployment-session.json', 0o600))
        marker = archive._parse(read(COORD / 'deployment-maintenance.json', 0o600))
        b, cp = self.binding, lease['checkpoint']
        require(session['phase'] == expected and not session['bootstrap']
                and session['deploymentId'] == marker['deploymentId'] == cp['deploymentId'] == self.operation
                and session['releaseId'] == marker['releaseId'] == lease['release'] == cp['releaseId'] == self.release
                and session['leaseToken'] == self.token and lease['tokenSha256'] == sha(self.token.encode('ascii'))
                and session['targetCommit'] == lease['target'] == cp['targetCommit'] == b['target']
                and session['controlImage'] == b['image'] and session['rollbackReleaseSet'] == cp['rollbackReleaseSet']
                and cp['rollbackReleaseSet']['backend'] == b['previous']
                and cp['sourceDatabase'] == dict(name=b['database'], oid=b['oid'], systemIdentifier=b['system'])
                and cp['syntheticBinding'] == self.binding_sha and (lease['pid'], lease['birth']) == self.lock_identity)
        retirement = cp['inquiryRetirementArchive']
        require(retirement == cp['manifest']['inquiryRetirementArchive']
                and retirement['format'] == 'sabalan-retired-inquiry-archive/v1'
                and all(re.fullmatch('[a-f0-9]{64}', retirement[key]) for key in
                        ('archiveSha256','plaintextSqliteSha256','rollbackCheckpointSha256'))
                and retirement['rollbackCheckpointSha256'] != cp['checksum'])
        if self.stage == 'current':
            require(retirement['deploymentId'] == self.operation)
            require(cp['syntheticPrefixSha256'] == b['prefixPin'] and cp['syntheticSeedDigest'] == PREFIX)
        path = self.operation + '.sabrec'
        if mode == 'checkpoint':
            archive._verify(PACKAGES / path, REMOTE / self.release / path, COORD / 'deployment-checkpoint.json',
                            self.check, current=cp, synthetic_seed=self.binding_sha if self.stage == 'current' else None)
        self.check()
        return cp

    def bind_accounting_command(self, checked, plan):
        # Same immutable grant and native SQL lock as Maintenance. The sealed
        # Postgres-only generation proves delivery isolation without a fake worker.
        cp = self.checkpoint('grant')
        require(cp == checked and plan['stage'] == self.stage and plan['releaseAdmission'] is False)
        b = self.binding
        fmt, release_set, count = SETS[self.stage]
        require(plan['after'] == count)
        if self.stage == 'current':
            require('accountingRowsSha256' not in cp and 'directCatalogReceiptSha256' not in cp)
            rows = PREFIX
        elif self.stage == 'accounting':
            rows = cp['accountingRowsSha256']
            require(plan['accountingRowsSha256'] == rows and 'directCatalogReceiptSha256' not in cp)
        else:
            rows = cp['directCatalogReceiptSha256']
            require('accountingRowsSha256' not in cp)
        require(re.fullmatch('[a-f0-9]{64}', rows))
        pid, birth = self.lock_identity
        ticket = archive._canonical(dict(format=fmt, operation=self.operation, target=b['target'],
            tokenSha256=sha(self.token.encode('ascii')), system=b['system'], oid=b['oid'], pid=pid, birth=birth,
            image=b['image'], previous=b['previous'], delivery=b['delivery'], checkpoint=cp['checksum'],
            rows=rows, releaseSet=release_set, binding=self.binding_sha, database=b['database']))
        self.check()
        _write(self.grant, ticket, 0o400)
        require(read(self.grant, 0o400) == ticket)
        self.check()
        self.grant_sha = sha(ticket)

    def control(self, script, *args, phase=None):
        self.check()
        b = self.binding
        require(script in ('control','retention-local','checkpoint',
                           'synthetic-acl' if self.stage == 'runtime' else 'synthetic-migrations'))
        if self.stage == 'runtime':
            self.observe('check')
        env = dict(self.live['environment'])
        require(env['BACKEND_RUNTIME_ROLE'] == 'control' and env['SABALAN_BACKUP_TARGET'] == 'qa'
                and env['SABALAN_QA_PLAN_SHA256'] == b['plan'] and env['NODE_ENV'] == 'production'
                and env['DEPLOYMENT_CHECKPOINT_RUNTIME_USER'] == 'sabalan_application_runtime')
        env.update(APP_COMMIT=b['target'], DEPLOYMENT_MODE='release', DEPLOYMENT_OWNER='synthetic-maintenance',
                   DEPLOYMENT_CONTROL_IMAGE=b['image'], DEPLOYMENT_ID=self.operation,
                   DEPLOYMENT_TARGET_COMMIT=b['target'], DEPLOYMENT_RELEASE_ID=self.release,
                   DEPLOYMENT_PREVIOUS_BACKEND_IMAGE=b['previous'], DEPLOYMENT_LEASE_MS='1200000',
                   DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY='erp-only', DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY='erp-only',
                   SABALAN_DATABASE_TRANSPORT='native-postgres-v1', SABALAN_SYNTHETIC_MAINTENANCE_SHA256=self.binding_sha)
        for key in ('FRONTEND', 'POSTGRES', 'NGINX', 'CLAMAV'):
            image = self.live['settings'].get(key)
            if key == 'CLAMAV' and not image:
                continue
            require(re.fullmatch('sha256:[a-f0-9]{64}', image))
            env['DEPLOYMENT_PREVIOUS_' + key + '_IMAGE'] = image
        if self.stage == 'runtime' and self.paper_blue:
            require('SABALAN_DIRECT_TARGET' not in env and 'DEPLOYMENT_ACCOUNTING_GRANT_SHA256' not in env)
        if self.stage in ('reader','day','paper'):
            env['SABALAN_DIRECT_TARGET'] = b['target']
        if self.token:
            env['DEPLOYMENT_LEASE_TOKEN'] = self.token
        if phase:
            env['DEPLOYMENT_PHASE'] = phase
        env.update(self.retention)
        cmd = DOCKER + ['run', '--rm', '--pull', 'never', '--network', 'none', '--read-only',
                        '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
                        '--tmpfs', '/tmp:rw,nodev,nosuid,mode=1777', '--entrypoint', '/bin/sh']
        for mount in self.live['mounts']:
            source, target = mount['source'], mount['target']
            require(not any(c in source + target for c in ',\r\n'))
            cmd.extend(['--mount', f"type={mount['type']},source={source},target={target}" +
                        (',readonly' if mount['ro'] else '')])
        cmd.extend(['--mount', f'type=bind,source={self.socket},target=/run/sabalan-postgres,readonly',
                    '--mount', f'type=bind,source={self.identity},target=/run/sabalan-synthetic-maintenance.json,readonly'])
        if script == 'synthetic-acl':
            require(sha(read(self.decision_dir / 'approval.json', 0o400)) == self.decision_pin)
            env['SABALAN_QA_ACL_APPROVAL'] = self.decision_pin
            cmd.extend(['--mount', f'type=bind,source={self.decision_dir},target=/run/sabalan-qa-acl,readonly'])
        if script == 'synthetic-migrations' and args in (('--apply',), ('--seal',)):
            require(self.grant_sha and sha(read(self.grant, 0o400)) == self.grant_sha)
            env['DEPLOYMENT_ACCOUNTING_GRANT_SHA256'] = self.grant_sha
            cmd.extend(['--mount', f'type=bind,source={self.grant},target=/run/sabalan-native-accounting.json,readonly'])
        for key, value in env.items():
            require(re.fullmatch('[A-Z][A-Z0-9_]*', key) and isinstance(value, str)
                    and not key.startswith(('DOCKER_', 'LD_', 'COMPOSE_')) and key not in ('PATH', 'NODE_OPTIONS', 'NODE_PATH'))
            cmd.extend(['--env', key])
        runner = '''set -eu
umask 077
lock=/app/recovery-coordination/deployment-runtime-control.lock
[ ! -L "$lock" ] && { [ ! -e "$lock" ] || [ -f "$lock" ]; } || exit 64
exec 9>>"$lock"
flock --nonblock 9 || exit 75
export BACKEND_CONTROL_LOCK_FD=9 BACKEND_CONTROL_LOCK_FILE="$lock"
exec node "$@"'''
        cmd.extend([b['image'], '-ec', runner, 'synthetic', '/app/dist/scripts/deployment-' + script + '.js', *args])
        self.check()
        # Do not expose the active session, checkpoint contents or service secrets in logs.
        result = observed(script, cmd, cwd=ROOT, env={**ENV, **env}, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, timeout=1000)
        self.check()
        return result.stdout

    def frozen_plan(self):
        self.check()
        snapshot = self.observe('check')
        pending = []
        if self.paper_blue and self.stage == 'runtime':
            require(snapshot['count'] == 558)
        elif self.paper_blue:
            require(snapshot['count'] == SETS[self.stage][2])
            pending = {'reader':[DAY,PAPER], 'day':[PAPER], 'paper':[]}[self.stage]
        if self.paper_blue and self.stage == 'reader':
            # Blue requires a completed day receipt. The pinned control instead
            # verifies all 556 rows and both pending SQL files at this boundary.
            output = self.control('synthetic-migrations', '--verify-plan').splitlines()[-1]
        else:
            output = self.blue_plan()
        require(archive._parse(output) == {'protectedMigrationPlanVerified': True, 'pending': pending})
        _write(self.directory / (self.operation + '.blue-plan.json'), output, 0o400)
        self.check()

    def blue_plan(self):
        # The installed Blue image verifies its own sources without the
        # private selector, DDL grant, network egress or a writable mount.
        self.check()
        settings = self.live['environment']
        env = {k: settings[k] for k in ('NODE_ENV', 'BACKEND_RUNTIME_ROLE', 'DEPLOYMENT_CHECKPOINT_RUNTIME_USER',
                                        'SMS_IR_API_URL', 'SMS_IR_API_KEY')}
        env.update(DATABASE_URL=self.live['blueUrl'], PGOPTIONS='-c default_transaction_read_only=on')
        cmd = DOCKER + ['run', '--rm', '--pull', 'never', '--network', self.live['blueNetwork'],
                        '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--entrypoint', 'node']
        for k in env:
            cmd.extend(['--env', k])
        cmd.extend([self.binding['previous'], '/app/dist/scripts/deployment-owned-migrations.js', '--verify-plan'])
        result = observed('owned-migrations', cmd, env={**ENV, **env}, cwd=ROOT, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, timeout=180)
        return result.stdout.splitlines()[-1] if self.stage == 'runtime' or self.paper_blue else result.stdout

    def retention_gate(self, step):
        require(step in ('BEFORE_CHECKPOINT', 'AFTER_CHECKPOINT'))
        self.control('retention-local', 'export-holds', step)
        receipt = self.directory / f'remote-retention-{self.operation}-{step}.json'
        holds = self.directory / f'retention-holds-{self.operation}-{step}.json'
        require(not os.path.lexists(receipt) and sha(read(Path(self.live['envFile']), 0o400)) == self.live['envPin'])
        observed('retention-host', ['node', HERE / 'backup-retention-host.mjs', self.live['envFile'], self.operation,
                 step, receipt, holds], cwd=ROOT, env=self.selector, pass_fds=(9,),
                 stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, timeout=300)
        self.check()
        self.retention = dict(DEPLOYMENT_REMOTE_RETENTION_RECEIPT='/app/deployment-reports/' + receipt.name,
                              DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256=sha(read(receipt, 0o400)))
        if step == 'AFTER_CHECKPOINT':
            self.control('retention-local', 'apply', step)

    def advance(self, phase):
        self.control('control', 'transition', phase=phase)

    def decision(self, choices, detail):
        # The FD9 owner delivers an independently reviewed digest via a private pipe.
        import time
        print(json.dumps(dict(waiting=choices, operation=self.operation, detail=detail,
                              releaseAdmission=False)), flush=True)
        deadline = time.monotonic() + 900
        while time.monotonic() < deadline:
            self.check()
            if select.select([0], [], [], 30)[0]:
                line = os.read(0, 100).decode('ascii')
                require(re.fullmatch(r'(inspect|apply|seal|restore) [0-9a-f]{64}\n', line))
                mode, pin = line.strip().split()
                require(mode in choices)
                folder = self.directory / (self.operation + '-' + mode)
                info = folder.lstat()
                require(folder.resolve(strict=True) == folder and stat.S_ISDIR(info.st_mode)
                        and not info.st_uid and stat.S_IMODE(info.st_mode) == 0o700)
                raw = read(folder / 'approval.json', 0o400)
                require(sha(raw) == pin)
                approval = archive._parse(raw)
                require(approval['mode'] == mode and approval['operation'] == self.operation
                        and approval['binding'] == self.binding_sha
                        and (approval['advisoryPid'], approval['advisoryBirth']) == self.lock_identity
                        and all(approval[key] == self.build[key] for key in ('generation','freeze','engine')))
                self.decision_dir, self.decision_pin = folder, pin
                self.control('control', 'heartbeat')
                return mode
            self.control('control', 'heartbeat')
        require(False)

    def runtime_acl(self, cp):
        def command(name):
            self.observe('check')
            raw = self.control('synthetic-acl', name).splitlines()[-1] + b'\n'
            result = archive._parse(raw)
            require(result['approval'] == self.decision_pin and result['mode'] == name
                    and result['operation'] == self.operation and result['releaseAdmission'] is False
                    and result['adoption'] is False)
            _write(self.directory / (self.operation + '-' + name + '.json'), raw, 0o400)
            return result
        require(self.stage == 'runtime' and cp['independentRestoreVerified'] is False)
        [before] = [c['sha256'] for c in cp['manifest']['components']
                    if c['path'] == 'database/protected-role-acls.json']
        self.decision(['inspect'], dict(binding=self.binding_sha, delivery=self.binding['delivery'],
                      advisoryPid=self.lock_identity[0], advisoryBirth=self.lock_identity[1],
                      metadata=sha(archive._canonical(cp)), checksum=cp['checksum'], before=before))
        preview = command('inspect')
        self.decision(['apply'], preview)
        verified = command('verify')
        require(all(verified[k] == preview[k] for k in ('history','delta','before','expected')))
        require(self.checkpoint('checkpoint') == cp)
        self.control('control','heartbeat')
        self.advance('MUTATION_STARTED')
        require(self.checkpoint('grant') == cp)
        applied = command('apply')
        require(applied['readback'] is True)
        choice = self.decision(['seal','restore'], applied)
        require(self.checkpoint('grant') == cp)
        if choice == 'seal':
            self.frozen_plan()
        if choice == 'restore':
            command('verify-restore')
            self.advance('ROLLBACK_STARTED')
        final = command(choice)
        require(final['readback'] is True and not os.path.lexists(COORD / 'deployment-maintenance.json')
                and not os.path.lexists(self.directory / 'active-deployment-session.json'))
        terminal = self.observe('sealed' if choice == 'seal' else 'restored')['terminal']
        require(terminal['checkpoint'] == cp['checksum'] and terminal['proof']['syntheticRuntime'] == applied['receipt'])
        if choice == 'restore':
            require(terminal['proof']['syntheticRuntimeRestore'] == final['receipt'])
        final['phase'] = terminal['phase']
        _write(self.directory / (self.operation + '-terminal-readback.json'), archive._canonical(final), 0o400)
        return final

    def run(self):
        if self.stage != 'runtime':
            output = self.control('synthetic-migrations', '--plan')
            plan = archive._parse(output.splitlines()[-1] if self.paper_blue else output)
            require(plan['before'] == BEFORE[self.stage] and plan['after'] == SETS[self.stage][2])
            require(plan['stage'] == self.stage and plan['releaseAdmission'] is False)
        self.observe('check')
        for name in ('active-deployment-session.json', 'active-deployment.jsonl'):
            require(not os.path.lexists(self.directory / name))
        self.control('control', 'prepare')
        session = archive._parse(read(self.directory / 'active-deployment-session.json', 0o600))
        require(session['deploymentId'] == self.operation and session['phase'] == 'PREFLIGHT')
        self.token = session['leaseToken']
        require(re.fullmatch('[a-f0-9]{64}', self.token))
        self.control('control', 'acquire')
        self.advance('MAINTENANCE_REQUESTED')
        self.control('control', 'maintenance-on')
        self.observe('check')
        self.advance('TRAFFIC_BLOCKED')
        self.advance('SERVICES_DRAINED')
        self.retention_gate('BEFORE_CHECKPOINT')
        self.control('control', 'heartbeat')
        self.control('checkpoint')
        self.advance('LOCAL_CHECKPOINT_VERIFIED')
        self.advance('REMOTE_CHECKPOINT_VERIFIED')
        self.control('control', 'heartbeat')
        self.retention_gate('AFTER_CHECKPOINT')
        self.control('control', 'heartbeat')
        checked = self.checkpoint('checkpoint')
        if self.stage == 'runtime':
            return self.runtime_acl(checked)
        self.control('control', 'heartbeat')
        self.advance('MUTATION_STARTED')
        self.bind_accounting_command(checked, plan)
        self.control('synthetic-migrations', '--apply')
        self.control('control', 'heartbeat')
        self.control('synthetic-migrations', '--readback')
        if self.stage in ('reader','day','paper'):
            self.frozen_plan()
        self.advance('MIGRATIONS_APPLIED')
        self.observe('check')
        sealed = archive._parse(self.control('synthetic-migrations', '--seal').splitlines()[-1])
        require(sealed['phase'] == 'SYNTHETIC_MIGRATIONS_VERIFIED' and sealed['stage'] == self.stage
                and sealed['verifiedCount'] == SETS[self.stage][2] and sealed['releaseAdmission'] is False)
        result = self.observe('check')
        if self.paper_blue:
            require(result['count'] == SETS[self.stage][2] and result['sealed'] is True)
        require(not os.path.lexists(COORD / 'deployment-maintenance.json')
                and not os.path.lexists(self.directory / 'active-deployment-session.json'))
        return sealed
