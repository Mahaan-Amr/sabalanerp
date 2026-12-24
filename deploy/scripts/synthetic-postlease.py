"""Single-use incident controller. The old owner always retains its original FD9."""
import hashlib
import importlib.util
import os
from pathlib import Path
import re
import select
import stat
import subprocess
import sys
import time
import ctypes

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from synthetic_maintenance import (Stage, archive, InheritedHost, ROOT, COORD, STATE, DOCKER, ENV,
                                   PACKAGES, REMOTE, require, read, sha, _write, SETS, PREFIX)
from native_provision import _sync

spec = importlib.util.spec_from_file_location('incident_owner', HERE / 'synthetic-prelease.py')
custody = importlib.util.module_from_spec(spec)
spec.loader.exec_module(custody)
owner, PID = custody.owner, custody.PID

S = Path('/srv/sabalanerp-qa/ui-64cb7491bd874964ab705bfaed0c321c/synthetic')
R, CHANNEL = S / 'reports', S / 'postplan-channel'
OP = 'deploy-20261224T132441Z-2d38b52d72d6e166-release'
SOURCE = '5e5adffb0a406775213dad3759c4809faa33f5dc'
BINDING = STATE / ('synthetic-' + OP + '.json')
GRANT = STATE / ('native-accounting-grant-' + OP + '.json')
CHECKPOINT = COORD / 'deployment-checkpoint.json'
SESSION, JOURNAL = R / 'active-deployment-session.json', R / 'active-deployment.jsonl'
ATTEMPT = STATE / ('seed-rollback-' + OP)
PACKAGE = '30c1cf4fb90e701f13b559213134d59f08d1f1f7a951d319860e41c680780226'
PINS = {
    R / 'synthetic-postplan/current-control-error.json': '346098d6e2f6bf59e0ffb8f91ddf95d1ba863ad9f236c8a6f2c6446936230b03',
    CHANNEL / 'launcher.stderr': '8ec18ca00259c14e1dae505f93b964bb53bf21b6f78c9419c48dfa1d36b96a9a',
    CHANNEL / 'exit.json': 'b4169e00188ec96c147800f1d3d545ba79dff8373007817658a948054e568349',
    CHANNEL / 'launch-process.json': 'abafc566ef74e3e7773b0f322da22d4d2d27a08939309f2e233b5d52c954a92c',
    R / 'launch-postplan.json': '7a3b3649853ba07e7d99782c212e90d4a34ce9a50a60d0ca63f069d898c7ddd8',
    R / 'synthetic-postplan/claim.json': '5bd0cfc4528d4dc1dc438c2d946ebc3679ce4c47d620354f0cdaeb544dc7c56e',
    R / 'synthetic-postplan/current-review.json': 'f319e800fad23d8b5d62375e473a70d8e85db5ba069266de561ac0d6736223dc',
    S / 'fd9/owner.json': 'b2f58da0eea70b77bd09fd8cbe2a82fa885e88045875bc2ce13f19559afb6914',
    S / 'fd9/stop-review/receipt.json': 'f4d8bf35d51f5c158155f09be755713cdaa5d239c6482dc84f029cc21789ac16',
    S / 'prelease-channel/stop-review/receipt.json': '5102ec57054fd3219d20879449683e9cd1b169963d9b08df614d4c7a64089d3a',
    R / 'synthetic-handoff/claim.json': '1a801414229b7aeeff10f955f809e86551dea470405c80318ca9e9f49df9ba2d',
    R / 'prefix-439.json': 'bc6184600b9af7d64321b05290e5b55dbe6ffaf4fc928bef6704778639003ea7',
    BINDING: '1078f892f99571a2c23dbb5ab1e105de8b42cd18ea62ece704bd5ae82d518c64',
    SESSION: '667894dd6c891a02f63d0d3758e5d5536211f281cec93dc2e8787b5a6595e790',
    JOURNAL: '73746068f1c180be78fe6dc21bc166563ebb92664b6470d13b340d4dbc12a8fe',
    COORD / 'deployment-maintenance.json': '86333a25c41970f6995bf3d62aa9897006cfd8ab0034515b0d65d8265289620b',
    CHECKPOINT: '12797d575ecc67f7cb309cb8f5baa881a928beafdd30d27bfed349b0b9bde882',
    GRANT: '4ac3bc1a6ffa930620e37ada0ea53f5899cf26b05b7299062f30cbe6691945e8',
}
encode, parse = archive._canonical, archive._parse


def pinned(path, pin):
    mode = stat.S_IMODE(archive._snapshot(path).st_mode)
    require(mode in (0o400, 0o600))
    raw = read(path, mode)
    require(sha(raw) == pin)
    return raw


def private(path, pin):
    require(path.is_relative_to(S) and path.is_absolute())
    data = read(path, 0o400)
    require(sha(data) == pin)
    return parse(data)


def now():
    return time.time_ns() // 1000000


def operator():
    files = ['synthetic-postlease.py', 'synthetic-postlease-target.mjs', 'synthetic-postlease-layer.py',
             'synthetic-maintenance-capacity.mjs', 'synthetic-maintenance-target.mjs', 'synthetic-layer.py',
             'synthetic-prelease.py', 'synthetic_maintenance.py', 'native_checkpoint.py', 'native_advisory.py',
             'native_provision.py', 'erp-edge-qa-runtime.mjs', 'erp-edge-qa-capacity.mjs', 'storage-preflight.mjs']
    return sha('\n'.join(name + ':' + sha(archive_file(HERE / name)) for name in files).encode())


def archive_file(path):
    info = archive._snapshot(path)
    require(info.st_uid == 0 and not info.st_mode & 0o022)
    return path.read_bytes()


def lease_mode(review):
    require(review['operation'] == OP and review['target'] == SOURCE and review['releaseAdmission'] is False
            and review['lease'] in ('expired', 'live') and review['operatorSha256'] == operator()
            and review['qaPlanSha256'] == os.environ['DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256']
            and re.fullmatch('[a-f0-9]{64}', review['nonce'])
            and type(review['issuedAt']) is int and 0 <= now() - review['issuedAt'] < 900000)
    return review['lease']


def verify_file(path, expected, check):
    before = archive._snapshot(path)
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        require(archive._identity(os.fstat(stream.fileno())) == archive._identity(before))
        while chunk := stream.read(1024**2):
            check()
            digest.update(chunk)
    require(digest.hexdigest() == expected and archive._identity(archive._snapshot(path)) == archive._identity(before))


def live_files(cp, check):
    verified = []
    stores = {'contracts', 'hr-hiring', 'accounting-contracts', 'dispatch-documents',
              'support-tickets', 'performance-exports', 'uploads'}
    for part in cp['manifest']['components']:
        name = part['path']
        if name == 'database/main.dump' or name.startswith('recovery-coordination/'):
            continue
        pieces = name.split('/')
        require(len(pieces) > 2 and pieces[0] == 'files' and pieces[1] in stores
                and all(seg not in ('', '.', '..') for seg in pieces) and name not in verified)
        store = 'uploads' if pieces[1] == 'uploads' else 'storage_' + pieces[1].replace('-', '_')
        path = PACKAGES.parents[2] / ('sabalanerp_backend_' + store) / '_data'
        file = path.joinpath(*pieces[2:])
        require(archive._snapshot(file).st_size == part['size'])
        verify_file(file, part['sha256'], check)
        verified.append(name)
    return len(verified)


def packages(cp, check):
    name = OP + '.sabrec'
    require(cp['checksum'] == PACKAGE and cp['id'] == OP and cp['releaseId'] == OP[7:]
            and cp['syntheticSeedDigest'] == PREFIX and cp['syntheticPrefixSha256'] == PINS[R / 'prefix-439.json']
            and 'accountingRowsSha256' not in cp and 'directCatalogReceiptSha256' not in cp)
    archive._verify(PACKAGES / name, REMOTE / OP[7:] / name, CHECKPOINT, check,
                    current=cp, synthetic_seed=PINS[BINDING])
    receipt = cp['inquiryRetirementArchive']
    require(receipt == cp['manifest']['inquiryRetirementArchive'] and receipt['deploymentId'] == OP
            and receipt['format'] == 'sabalan-retired-inquiry-archive/v1' and receipt['rollbackCheckpointSha256'] != PACKAGE)
    remote = REMOTE / 'inquiry-retirement'
    for path in [COORD / 'inquiry-retirement.json', remote / (OP + '.sqlite.encrypted.json')]:
        require(archive._snapshot(path).st_size <= 65536 and parse(path.read_bytes()) == receipt)
    verify_file(remote / (OP + '.sqlite.encrypted'), receipt['archiveSha256'], check)
    for path in [PACKAGES.parent / 'synthetic-inquiry' / OP / 'rollback.sabrec', remote / (OP + '.rollback.encrypted')]:
        verify_file(path, receipt['rollbackCheckpointSha256'], check)


def inspect(host, path, pin):
    global phase
    phase = 'history'
    host.check()
    require(not os.path.lexists(PACKAGES.parent / 'safety' / ('rollback-' + OP))
            and not os.path.lexists(COORD / 'sanitized-environment.json')
            and not os.path.lexists(R / 'active-deployment-session.json.seed-rollback'))
    require(not os.path.lexists(ATTEMPT) and not os.path.lexists(R / (OP + '.journal.jsonl'))
            and not os.path.lexists(COORD / 'pending-restore.json'))
    request = private(path, pin)
    require(request['format'] == 'sabalan-ui-rollback-inspection/v1' and set(request) == {
        'format', 'operation', 'target', 'image', 'controlInput', 'layer', 'rawBytes', 'qaPlanSha256',
        'physical', 'nonce', 'lease', 'operatorSha256', 'issuedAt', 'releaseAdmission'})
    for key in ('controlInput', 'layer', 'physical'):
        require(set(request[key]) == {'file', 'sha256'} and re.fullmatch('[a-f0-9]{64}', request[key]['sha256']))
    lease_mode(request)
    evidence = {file: pinned(file, expected) for file, expected in PINS.items()}
    session = parse(evidence[SESSION])
    journal = [parse(row) for row in evidence[JOURNAL].splitlines()]
    require(len(journal) == 13 and journal[-1]['phase'] == 'MUTATION_STARTED'
            and journal[-1]['hash'] == '62c6cdc6f5c5d3616fe511d008bd684ac155dc9427050d5a8b2730efe43d1517')
    phase = 'target'
    selector = {**ENV, **{k: os.environ[k] for k in ('DEPLOYMENT_QA_REHEARSAL_PLAN_FILE',
                'DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256', 'WSL_INTEROP') if k in os.environ}}
    with os.fdopen(os.memfd_create('private-observation'), 'rb') as output:
        fd = output.fileno()
        result = subprocess.run(['node', HERE / 'synthetic-postlease-target.mjs', path, pin], cwd=ROOT,
                                env=dict(selector, SABALAN_OBSERVATION_FD=str(fd)), pass_fds=(9, fd),
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=300)
        if result.returncode:
            if re.fullmatch(rb'ROLLBACK_OBSERVATION:(?:postlease-target|maintenance-capacity|maintenance-target|unknown):[0-9]{1,5}\n', result.stderr):
                phase = result.stderr.decode().strip()
            raise RuntimeError()
        output.seek(0)
        live = parse(output.read(64 * 1024**2))
    host.check()
    b, lease = live['binding'], live['lease']
    cp = lease['checkpoint']
    require(encode(b) == evidence[BINDING] and cp == parse(evidence[CHECKPOINT])['canonicalMetadata']
            and cp['sourceDatabase'] == dict(name=b['database'], oid=b['oid'], systemIdentifier=b['system'])
            and cp['rollbackReleaseSet'] == session['rollbackReleaseSet'] and cp['rollbackReleaseSet']['backend'] == b['previous']
            and session['phase'] == 'MUTATION_STARTED' and session['owner'] == 'synthetic-maintenance'
            and session['controlImage'] == b['image'] and session['targetCommit'] == b['target']
            and session['deploymentId'] == OP and session['releaseId'] == OP[7:] and not session['bootstrap']
            and sha(session['leaseToken'].encode()) == lease['tokenSha256'] and lease['lease'] == request['lease'])
    grant = parse(evidence[GRANT])
    require(grant['tokenSha256'] == lease['tokenSha256'] and grant['operation'] == OP
            and grant['checkpoint'] == PACKAGE and grant['binding'] == PINS[BINDING]
            and grant['format'] == SETS['current'][0] and grant['rows'] == PREFIX)
    phase = 'checkpoint'
    packages(cp, host.check)
    lease_mode(request)
    facts = dict(inspection=pin, evidence=list(PINS.values()), logs=live['logs'], binding=PINS[BINDING],
                 checkpoint=PACKAGE, lease=lease['lease'], payload=live['payload'], image=request['image'])
    return request, evidence, live, sha(encode(facts))


def authorize(path, pin, request, digest):
    approval = private(path, pin)
    require(set(approval) == {'format', 'operation', 'nonce', 'inspection', 'inspectionDigest', 'lease',
            'allowExpired', 'action', 'releaseAdmission', 'replay', 'preserveSafety', 'preserveMaintenance',
            'issuedAt', 'deadline'} and set(approval['inspection']) == {'file', 'sha256'})
    require(approval['format'] == 'sabalan-ui-rollback-authorization/v1'
            and approval['inspectionDigest'] == digest and approval['nonce'] == request['nonce']
            and approval['operation'] == OP and approval['lease'] == lease_mode(request)
            and approval['allowExpired'] is (request['lease'] == 'expired')
            and approval['action'] == 'ROLLBACK_ONCE_HOLD' and approval['releaseAdmission'] is False
            and approval['replay'] is False and approval['preserveSafety'] is True
            and approval['preserveMaintenance'] is True
            and type(approval['issuedAt']) is int and type(approval['deadline']) is int
            and request['issuedAt'] < approval['issuedAt'] <= now() < approval['deadline'] - 120000
            and approval['deadline'] - approval['issuedAt'] <= 1200000
            and now() - approval['issuedAt'] < 600000)
    return approval


class Rollback(Stage):
    def __init__(self, host, live):
        self.host, self.live = host, live
        self.binding, self.identity, self.binding_sha = live['binding'], BINDING, PINS[BINDING]
        self.operation, self.release, self.advisory = OP, OP[7:], None
        self.proc_socket = Path('/proc/62014/root/run/postgresql')
        self.socket = Path('/var/lib/docker/rootfs/overlayfs') / self.binding['postgres'] / 'run/postgresql'
        self.recheck_socket()

    def control_once(self, request, authority):
        global phase
        self.check()
        b = self.binding
        image_id = request['image']
        require(image_id != b['image'] and re.fullmatch('sha256:[a-f0-9]{64}', image_id))
        ticket = ATTEMPT / 'authority.json'
        ticket_pin = sha(encode(authority))
        require(read(ticket, 0o400) == encode(authority))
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
        env.update(APP_COMMIT=SOURCE, DEPLOYMENT_CONTROL_IMAGE=image_id,
                   SYNTHETIC_ROLLBACK_AUTHORIZATION=ticket_pin, SYNTHETIC_ROLLBACK_IMAGE=image_id,
                   SYNTHETIC_ROLLBACK_SOURCE=SOURCE, SYNTHETIC_ROLLBACK_PAYLOAD=self.live['payload'])
        require(not {'DEPLOYMENT_ACCOUNTING_GRANT_SHA256', 'DEPLOYMENT_LEASE_TOKEN',
                     'SYSTEM_RECOVERY_OPERATION_ID', 'SABALAN_DIRECT_TARGET'} & env.keys())
        cmd = DOCKER + ['run', '--rm', '--pull', 'never', '--network', 'none', '--read-only',
                        '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
                        '--tmpfs', '/tmp:rw,nodev,nosuid,mode=1777', '--entrypoint', '/bin/sh']
        for mount in self.live['mounts']:
            source, target = mount['source'], mount['target']
            require(not any(c in source + target for c in ',\r\n'))
            cmd.extend(['--mount', f"type={mount['type']},source={source},target={target}" +
                        (',readonly' if mount['ro'] or target == '/app/deployment-remote' else '')])
        cmd.extend(['--mount', f'type=bind,source={self.socket},target=/run/sabalan-postgres,readonly',
                    '--mount', f'type=bind,source={self.identity},target=/run/sabalan-synthetic-maintenance.json,readonly'])
        cmd.extend(['--mount', f'type=bind,source={ticket},target=/run/seed-rollback-authority.json,readonly'])
        for key, value in env.items():
            require(re.fullmatch('[A-Z][A-Z0-9_]*', key) and isinstance(value, str)
                    and not key.startswith(('DOCKER_', 'LD_', 'COMPOSE_')) and key not in ('PATH', 'NODE_OPTIONS', 'NODE_PATH'))
            cmd.extend(['--env', key])
        runner = '''set -eu
umask 077
lock=/app/recovery-coordination/deployment-runtime-control.lock
[ ! -L "$lock" ] && [ -f "$lock" ] && [ "$(stat -c %i "$lock")" = 158224 ] || exit 64
exec 9<"$lock"
flock --nonblock 9 || exit 75
export BACKEND_CONTROL_LOCK_FD=9 BACKEND_CONTROL_LOCK_FILE="$lock"
exec node "$@"'''
        cmd.extend([image_id, '-ec', runner, 'seed', '/app/dist/scripts/deployment-seed-rollback.js'])
        for file, pin in PINS.items():
            pinned(file, pin)
        self.check()
        phase = 'control'
        result = subprocess.run(cmd, cwd=ROOT, env={**ENV, **env}, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=1100)
        self.check()
        if result.returncode:
            allowed = {'ROLLBACK_' + key for key in ('IDENTITY', 'HISTORY', 'CHECKPOINT', 'COMPARE_AND_SWAP',
                       'VALIDATE', 'CLAMAV', 'STAGE', 'EXCHANGE', 'READBACK')}
            for line in result.stderr.decode(errors='ignore').splitlines():
                if line in allowed:
                    phase = line
            raise RuntimeError()
        phase = 'readback'
        result = parse(result.stdout.splitlines()[-1])
        require(result['phase'] == 'ROLLED_BACK' and result['maintenance'] is True and result['releaseAdmission'] is False
                and re.fullmatch('sabalan_safety_[a-f0-9]{12}', result['safetyDatabase'])
                and re.fullmatch('[1-9][0-9]*', result['restoredOid']) and result['restoredOid'] != b['oid'])
        sql = f"""BEGIN READ ONLY;
        SELECT current_database()='sabalanerp_qa_road_legacy' AND current_user='sabalan_qa_control'
          AND (pg_control_system()).system_identifier::text='{b["system"]}'
          AND EXISTS(SELECT FROM pg_database WHERE datname=current_database() AND oid={result["restoredOid"]} AND datconnlimit=-1)
          AND EXISTS(SELECT FROM pg_database WHERE datname='{result["safetyDatabase"]}' AND oid={b["oid"]} AND datconnlimit=0)
          AND (SELECT count(*)=439 AND bool_and(finished_at IS NOT NULL AND rolled_back_at IS NULL)
            AND encode(sha256(convert_to(string_agg(migration_name||':'||checksum,chr(10)
              ORDER BY migration_name COLLATE "C"),'UTF8')),'hex')='{PREFIX}' FROM public._prisma_migrations)
          AND (SELECT count(*)=1 AND bool_and(id='{OP}' AND phase='ROLLED_BACK'
            AND "activeKey" IS NULL AND "completedAt" IS NOT NULL AND "checkpointJson"->>'checksum'='{PACKAGE}')
            FROM public.deployment_operations);
        ROLLBACK;"""
        output = subprocess.run(DOCKER + ['exec','-i',b['postgres'],'psql','-XAtq','-v','ON_ERROR_STOP=1',
                                 '-U','sabalan_qa_control','-d',b['database']], env=ENV, cwd=ROOT, timeout=20,
                                input=sql.encode(), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True)
        require(output.stdout.strip() == b't')
        for file, pin in PINS.items():
            if file not in (SESSION, JOURNAL):
                pinned(file, pin)
        final_session = parse(read(SESSION, 0o600))
        require(final_session['phase'] == 'ROLLED_BACK' and final_session['deploymentId'] == OP
                and sha(final_session['leaseToken'].encode()) != authority['oldTokenHash'])
        raw = read(JOURNAL, 0o600)
        require(raw.startswith(read(ATTEMPT / JOURNAL.name, 0o400)))
        events = [parse(line) for line in raw.splitlines()]
        require(events[-1]['phase'] == 'ROLLED_BACK' and events[-1]['deploymentId'] == OP
                and events[-1]['details']['grant'] == ticket_pin)
        pending = COORD / 'pending-restore.json'
        require(archive._snapshot(pending).st_size <= 1024**2)
        restore = parse(pending.read_bytes())
        require(restore['phase'] == 'DATABASE_PROMOTED' and restore['operationId'] == 'rollback-' + OP
                and restore['checksum'] == PACKAGE and restore['safetyDatabase'] == result['safetyDatabase'])
        packages(self.live['lease']['checkpoint'], self.check)
        self.check()
        count = live_files(self.live['lease']['checkpoint'], self.check)
        return dict(result, verifiedFiles=count, journal=sha(raw), restore=sha(pending.read_bytes()), failedOid=b['oid'])


def rollback(host, path, pin):
    global phase
    ref = private(path, pin)['inspection']
    inspection = Path(ref['file'])
    require(inspection != path and ref['sha256'] != pin and re.fullmatch('[a-f0-9]{64}', ref['sha256']))
    request, evidence, live, digest = inspect(host, inspection, ref['sha256'])
    phase = 'authorization'
    approved = authorize(path, pin, request, digest)
    recovery = Rollback(host, live)
    phase = 'advisory'
    try:
        recovery.acquire()
        packages(live['lease']['checkpoint'], recovery.check)
        for file, expected in PINS.items():
            pinned(file, expected)
        require(request == private(inspection, ref['sha256']) and approved == authorize(path, pin, request, digest))
        recovery.check()
        require(not os.path.lexists(PACKAGES.parent / 'safety' / ('rollback-' + OP))
                and not os.path.lexists(COORD / 'pending-restore.json'))
        phase = 'claim'
        ATTEMPT.mkdir(mode=0o700)
        _sync(STATE)
        require(ATTEMPT.resolve(strict=True) == ATTEMPT and stat.S_IMODE(ATTEMPT.stat().st_mode) == 0o700)
        try:
            for file in [SESSION, JOURNAL, BINDING, GRANT, CHECKPOINT, COORD / 'deployment-maintenance.json']:
                _write(ATTEMPT / file.name, evidence[file], 0o400)
            _write(ATTEMPT / 'inspection.json', read(inspection, 0o400), 0o400)
            _write(ATTEMPT / 'authorization.json', read(path, 0o400), 0o400)
            require(sha(read(ATTEMPT / 'inspection.json', 0o400)) == ref['sha256']
                    and sha(read(ATTEMPT / 'authorization.json', 0o400)) == pin)
            pid, birth = recovery.lock_identity
            ticket = dict(format='sabalan-ui-seed-rollback-grant/v1', operation=OP, image=request['image'],
                          source=SOURCE, binding=PINS[BINDING], checkpoint=PACKAGE, releaseAdmission=False,
                          lease=request['lease'], pid=pid, birth=birth, authorization=pin, deadline=approved['deadline'],
                          oldTokenHash=live['lease']['tokenSha256'])
            _write(ATTEMPT / 'authority.json', encode(ticket), 0o400)
            _write(ATTEMPT / 'intent.json', encode(dict(inspectionDigest=digest, authorization=pin, operation=OP,
                   issuedAt=now(), action='ROLLBACK_ONCE_HOLD', authority=sha(encode(ticket)))), 0o400)
            result = recovery.control_once(request, ticket)
            _write(ATTEMPT / 'terminal.json', encode(result), 0o400)
            return result
        except Exception:
            _write(ATTEMPT / 'hold.json', encode(dict(phase=phase, stoppedAt=now(), retry=False, releaseAdmission=False)), 0o400)
            raise
    finally:
        recovery.close()


def run():
    global phase
    require(os.getgid() == os.getegid() == 0)
    require(len(sys.argv) == 4 and sys.argv[1] in ('inspect', 'rollback') and Path.cwd() == ROOT
            and os.getuid() == os.geteuid() == 0 and sys.flags.isolated and sys.dont_write_bytecode
            and re.fullmatch('[a-f0-9]{64}', sys.argv[3]) and not os.path.lexists('/proc/self/fd/9'))
    os.umask(0o077)
    phase = 'owner'
    handle = os.pidfd_open(PID)
    require(handle != 9)
    owner()
    phase = 'descriptor'
    # The kernel must authorize this exact duplication. No reopen, ptrace,
    # new flock, permission change, owner signal or fallback syscall.
    duplicate = ctypes.CDLL(None, use_errno=True).pidfd_getfd
    duplicate.argtypes = (ctypes.c_int, ctypes.c_int, ctypes.c_uint)
    duplicate.restype = ctypes.c_int
    fd = duplicate(handle, 9, 0)
    require(fd >= 3)
    owner(fd)
    if fd != 9:
        os.dup2(fd, 9, inheritable=False)
        os.close(fd)
    owner(9)
    require(not select.select([handle], [], [], 0)[0])
    host = InheritedHost()
    host.guard_parent(lambda: owner(9))
    path, pin = Path(sys.argv[2]), sys.argv[3]
    if sys.argv[1] == 'inspect':
        request, _, _, digest = inspect(host, path, pin)
        result = dict(inspectionDigest=digest, lease=request['lease'], phase='MUTATION_STARTED', completed=452,
                      releaseAdmission=False, independentRestoreVerified=False)
    else:
        result = rollback(host, path, pin)
    host.check()
    require(not select.select([handle], [], [], 0)[0])
    os.close(9)
    os.close(handle)
    print(encode(result).decode())


if __name__ == '__main__':
    phase = 'input'
    try:
        run()
    except Exception as exc:
        trace = exc.__traceback__
        line = 0
        while trace:
            if trace.tb_frame.f_code.co_filename == __file__:
                line = trace.tb_lineno
            trace = trace.tb_next
        sys.exit('SYNTHETIC_POSTLEASE_STOPPED:' + phase + ':' + str(line))
