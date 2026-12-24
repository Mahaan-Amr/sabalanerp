"""Independent observation of a held UI incident. No execution or terminal path."""
import ctypes
import importlib.util
import os
from pathlib import Path
import re
import select
import stat
import subprocess
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
spec = importlib.util.spec_from_file_location('incident', HERE / 'synthetic-postlease.py')
prior = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = prior
spec.loader.exec_module(prior)
from incident import (ROOT, OP, R, S, COORD, BINDING, GRANT, CHECKPOINT, SESSION, JOURNAL, ATTEMPT,
                      PINS, PACKAGES, PACKAGE, SOURCE, ENV, PID, owner, InheritedHost, require,
                      pinned, read, encode, parse, sha, now, packages, archive, archive_file)

AUDIT = S / 'custody-observations'
REPORT = R / 'inspect-f7c81dbc'
PENDING = COORD / 'pending-restore.json'
PAYLOAD = PACKAGES.parent / 'work' / ('restore-rollback-' + OP + '-OgQ0hJ') / 'payload'
HOLD = ATTEMPT / 'hold.json'
AUTHORITY = ATTEMPT / 'authority.json'
INTENT = ATTEMPT / 'intent.json'
MARKER = COORD / 'deployment-maintenance.json'
INSPECTION = '8f6e7081f091061e25c6d4353333cb0646c8a35a004846ec7438464132e3e0b0'
AUTHORIZATION = 'e7b6fd1358b18cb71a3fec9a98232401a8eb872d4cb894941949fd52b99639ae'
INSPECTED = '4b2ec449963287cebf8a4499548f4ce5dab050b72b659c69e147abef6c83d01f'
ARCHIVES = (SESSION, JOURNAL, BINDING, GRANT, CHECKPOINT, MARKER)
CURRENT = {**PINS, **{ATTEMPT / p.name: PINS[p] for p in ARCHIVES},
           **{folder / 'inspection.json': INSPECTION for folder in (REPORT, ATTEMPT)},
           **{folder / 'authorization.json': AUTHORIZATION for folder in (REPORT, ATTEMPT)},
           SESSION: '7140c22890a35d62bfb71006164d277bc4d559d3f2efa7393d6a6156ceb41f25',
           JOURNAL: 'b9e5327ac7d0d34fbcf25cbee89fbab9a9835308a9586879665bc8d2b6044111',
           HOLD: '0b07bf850c722f88d1c4adc6a2c4235f533e7b88d4792f95c5e6f6075d1a57e5',
           PENDING: 'e76c699f68c9e2b9394bf7be8ade27646c54aa505a3210226a8e37d4fd0ca45e',
           INTENT: 'bda853cc81500b0a77cb1e8f591f4fdd12a885306c1d0d40de8e43da99ad81d3',
           AUTHORITY: '7e9d361fb83202231f76a533bbca015c10776e3670775df6a93bc50034d849a6'}
PARTS = {
    'database/main.dump': (2513320, '86f2d647f371f0255b5c3eaa7e969f067d14cdb515d1968f3ed6ad6a798fb84b'),
    'database/protected-role-acls.json': (612782, 'be1b3088b82e000a256e6a667187196beedac4df7374b106d7974e2f76395298'),
    'recovery-coordination/deployment-synthetic-seed.json': (1091, 'd7aed1641edd35c7e23d44c3803df11ba205b893a394f5b5ad843c5711e09eac'),
    'recovery-coordination/inquiry-retirement.json': (481, '2a6864d37eba8d8de08922580b5523c491f61c2a46ef14b6bbe3dbd8bf2ae87b'),
}
EVIDENCE = sha(encode(dict(pins={str(p): h for p, h in CURRENT.items()}, parts=PARTS, package=PACKAGE)))
files = ['synthetic-custody.py', 'synthetic-custody-target.mjs', 'synthetic-postlease.py',
         'synthetic-postlease-target.mjs', 'synthetic-postlease-layer.py', 'synthetic-maintenance-target.mjs',
         'synthetic-prelease.py', 'synthetic_maintenance.py', 'native_checkpoint.py', 'native_advisory.py',
         'erp-edge-qa-runtime.mjs', 'protected-erp-target.mjs', 'synthetic-layer.py']


def operator():
    return sha('\n'.join(name + ':' + sha(archive_file(HERE / name)) for name in files).encode())


def private(path, pin):
    require(path.parent == AUDIT and re.fullmatch('[a-z0-9-]+[.]json', path.name))
    data = read(path, 0o400)
    require(sha(data) == pin)
    return parse(data)


def inventory(root):
    require(root.resolve(strict=True) == root and stat.S_ISDIR(root.lstat().st_mode))
    values = {}
    for entry in root.iterdir():
        info = entry.lstat()
        if stat.S_ISDIR(info.st_mode):
            values.update({entry.name + '/' + name: item for name, item in inventory(entry).items()})
        else:
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= 16 * 1024**2)
            values[entry.name] = (info.st_size, sha(entry.read_bytes()))
    return values


def checkpoint(cp, binding):
    require(cp['sourceDatabase'] == dict(name=binding['database'], systemIdentifier=binding['system'], oid='16384')
            and cp['targetCommit'] == binding['target'] and cp['syntheticBinding'] == PINS[BINDING])
    manifest = cp['manifest']
    parts = manifest['components']
    require(len(parts) == 4 and {row['path']: (row['size'], row['sha256']) for row in parts} == PARTS)
    actual = inventory(PAYLOAD)
    require('manifest.json' in actual and parse((PAYLOAD / 'manifest.json').read_bytes()) == manifest)
    del actual['manifest.json']
    require(actual == PARTS)
    require((PAYLOAD / 'database/main.dump').read_bytes().startswith(b'PGDMP'))
    role = parse((PAYLOAD / 'database/protected-role-acls.json').read_bytes())
    proof = parse(pinned(R / 'prefix-439.json', PINS[R / 'prefix-439.json']))
    acl = parse(pinned(R / 'prefix-acl.json', proof['aclSha256']))
    require(role == acl['snapshot'] and role['sourceDatabase'] == binding['database'] and role['version'] == 1)
    require(parse((PAYLOAD / 'recovery-coordination/deployment-synthetic-seed.json').read_bytes()) ==
            dict(binding=binding, seedDigest=prior.PREFIX))
    require(parse((PAYLOAD / 'recovery-coordination/inquiry-retirement.json').read_bytes()) ==
            cp['inquiryRetirementArchive'] == parse((COORD / 'inquiry-retirement.json').read_bytes()))
    # Empty business stores are evidence too. Never reinterpret the database ACL as an application file.
    safety = PACKAGES.parent / 'safety' / ('rollback-' + OP)
    stores = {'contracts', 'hr-hiring', 'accounting-contracts', 'dispatch-documents',
              'support-tickets', 'performance-exports', 'uploads'}
    require({p.name for p in safety.iterdir()} == stores)
    for store in stores:
        name = 'uploads' if store == 'uploads' else 'storage_' + store.replace('-', '_')
        require(not inventory(PACKAGES.parents[2] / ('sabalanerp_backend_' + name) / '_data'))
        require(not inventory(safety / store))


def incident():
    require(not os.path.lexists(ATTEMPT / 'terminal.json') and not os.path.lexists(R / (OP + '.journal.jsonl')))
    raw = {path: pinned(path, pin) for path, pin in CURRENT.items()}
    for path in CURRENT:
        if path.parent == ATTEMPT:
            require(stat.S_IMODE(path.stat().st_mode) == 0o400)
    hold, ticket, intent = map(lambda path: parse(raw[path]), (HOLD, AUTHORITY, INTENT))
    request, approval = [parse(raw[REPORT / name]) for name in ('inspection.json','authorization.json')]
    require(hold == dict(phase='readback', retry=False, releaseAdmission=False, stoppedAt=hold['stoppedAt']))
    require(intent['inspectionDigest'] == approval['inspectionDigest'] == INSPECTED
            and intent['authority'] == CURRENT[AUTHORITY] and intent['authorization'] == AUTHORIZATION
            and intent['operation'] == OP and intent['action'] == approval['action'] == 'ROLLBACK_ONCE_HOLD'
            and approval['inspection']['sha256'] == INSPECTION and approval['nonce'] == request['nonce']
            and approval['allowExpired'] is True and approval['releaseAdmission'] is False
            and approval['issuedAt'] <= intent['issuedAt'] < hold['stoppedAt'] <= now())
    require(ticket['format'] == 'sabalan-ui-seed-rollback-grant/v1' and ticket['operation'] == OP
            and ticket['source'] == SOURCE and ticket['binding'] == PINS[BINDING] and ticket['checkpoint'] == PACKAGE
            and ticket['authorization'] == AUTHORIZATION and ticket['deadline'] == approval['deadline']
            and ticket['image'] == request['image'] and ticket['lease'] == approval['lease'] == request['lease'] == 'expired'
            and ticket['releaseAdmission'] is False and now() > ticket['deadline'])
    old = parse(raw[ATTEMPT / SESSION.name])
    final = parse(raw[SESSION])
    token = sha(final['leaseToken'].encode())
    require(old['phase'] == 'MUTATION_STARTED' and old['deploymentId'] == OP and old['releaseId'] == OP[7:]
            and token != ticket['oldTokenHash'] == sha(old['leaseToken'].encode())
            and final == dict(old, phase='ROLLED_BACK', leaseToken=final['leaseToken']))
    require(raw[JOURNAL].startswith(raw[ATTEMPT / JOURNAL.name]))
    events = [parse(line) for line in raw[JOURNAL].splitlines()]
    require(len(events) == 20 and events[-1]['hash'] == 'e857722548cfab2526d75fbfffe571e1e76265396306ca28c458876214c40e02')
    for index, event in enumerate(events):
        require(event['deploymentId'] == OP and event['sequence'] == index+1
                and event['previousHash'] == (events[index-1]['hash'] if index else None))
    require([row['event'] for row in events[13:]] == ['synthetic-rollback-intent', 'synthetic-rollback-acquired',
            'staging-20','staging-50','staging-70','staging-90','isolated-rollback-held'])
    require(all(row['details'] == dict(authorization=AUTHORIZATION, grant=CURRENT[AUTHORITY]) for row in events[13:]))
    restore = parse(raw[PENDING])
    cp = parse(raw[CHECKPOINT])['canonicalMetadata']
    binding = parse(raw[BINDING])
    require(restore['phase'] == 'DATABASE_PROMOTED' and restore['operationId'] == 'rollback-'+OP
            and restore['currentDatabase'] == binding['database'] and restore['checksum'] == PACKAGE
            and restore['packageType'] == 'COMPLETE' and restore['preservePackage'] is True
            and restore['packageStoragePath'] == cp['localPath'] and restore['inquiryRetirementArchive'] == cp['inquiryRetirementArchive']
            and restore['safetyFilesRoot'] == '/app/storage/recovery/safety/rollback-'+OP
            and re.fullmatch('sabalan_safety_[a-f0-9]{12}',restore['safetyDatabase']))
    require(parse(raw[MARKER])['deploymentId'] == OP and parse(raw[GRANT])['tokenSha256'] == ticket['oldTokenHash'])
    checkpoint(cp, binding)
    return dict(binding=binding, token=token, checkpoint=cp, safety=restore['safetyDatabase'], deadline=ticket['deadline'])


OBS = 'sabalan-ui-custody-observation/v1'
REQUEST = 'sabalan-ui-custody-request/v1'
DECISION = 'sabalan-ui-custody-decision/v1'
VERDICT = 'sabalan-ui-custody-verdict/v1'


def fresh(doc, expected, extra):
    require(set(doc) == {'format', 'operation', 'nonce', 'issuedAt', 'deadline', 'operatorSha256', 'evidenceSha256',
                         'releaseAdmission', 'shutdownAuthorized'} | extra)
    require(doc['format'] == expected and doc['operation'] == OP and doc['operatorSha256'] == operator()
            and doc['evidenceSha256'] == EVIDENCE and re.fullmatch('[a-f0-9]{64}', doc['nonce'])
            and doc['releaseAdmission'] is False and doc['shutdownAuthorized'] is False
            and type(doc['issuedAt']) is int and type(doc['deadline']) is int
            and doc['issuedAt'] <= now() < doc['deadline'] <= doc['issuedAt'] + 300000)


def sample(host):
    global phase
    phase = 'history'
    host.check()
    evidence = incident()
    phase = 'target'
    selector = {**ENV, **{k: os.environ[k] for k in ('DEPLOYMENT_QA_REHEARSAL_PLAN_FILE',
                'DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256', 'WSL_INTEROP') if k in os.environ}}
    child = subprocess.run(['node', HERE / 'synthetic-custody-target.mjs'], cwd=ROOT, env=selector,
                           pass_fds=(9,), input=encode(evidence), stdout=subprocess.PIPE,
                           stderr=subprocess.PIPE, timeout=180)
    if child.returncode:
        if re.fullmatch(rb'CUSTODY_TARGET:[0-9]{1,5}\n', child.stderr):
            phase = child.stderr.decode().strip()
        raise RuntimeError()
    host.check()
    live = parse(child.stdout)
    request = parse(pinned(REPORT / 'inspection.json', INSPECTION))
    facts = dict(inspection=INSPECTION, evidence=list(PINS.values()), logs=live['logs'], binding=PINS[BINDING],
                 checkpoint=PACKAGE, lease='expired', payload=live['payload'], image=request['image'])
    require(sha(encode(facts)) == INSPECTED and re.fullmatch('[a-f0-9]{64}', live['digest']))
    phase = 'packages'
    packages(evidence['checkpoint'], host.check)
    phase = 'custody'
    require(incident() == evidence and abs(now() - live['time']) < 60000)
    host.check()
    return live['digest'], live['time']


def observation(request, pin, state, at):
    return dict(format=OBS, operation=OP, nonce=request['nonce'], observedAt=at, stateSha256=state,
                evidenceSha256=EVIDENCE, requestSha256=pin, operatorSha256=request['operatorSha256'],
                releaseAdmission=False)


def reference(ref):
    require(set(ref) == {'file','sha256'} and re.fullmatch('[a-f0-9]{64}', ref['sha256']))
    return private(Path(ref['file']), ref['sha256'])


def reconcile(host, decision, pin):
    global phase
    phase = 'decision'
    fields = {'first', 'second', 'action', 'stateSha256'}
    fresh(decision, DECISION, fields)
    require(decision['action'] == 'RECONCILE_HELD_CUSTODY_ONLY')
    state = decision['stateSha256']
    require(re.fullmatch('[a-f0-9]{64}', state))
    stamps, nonces, pins = [], {decision['nonce']}, []
    for key in ('first','second'):
        pair = decision[key]
        require(set(pair) == {'request', 'observation'})
        request = reference(pair['request'])
        row = reference(pair['observation'])
        fresh(request, REQUEST, set())
        require(request['nonce'] not in nonces)
        nonces.add(request['nonce'])
        at = row['observedAt']
        require(type(at) is int and request['issuedAt'] <= at < min(request['deadline'], decision['issuedAt']))
        require(row == observation(request, pair['request']['sha256'], state, at))
        require(read(Path(pair['observation']['file']), 0o400) == encode(row) + b'\n')
        stamps.append(at)
        pins.append(pair['observation']['sha256'])
    require(stamps[1]-stamps[0] >= 10000 and pins[0] != pins[1])
    live, observed = sample(host)
    phase = 'compare'
    fresh(decision, DECISION, fields)
    for key in ('first','second'):
        for ref in decision[key].values():
            reference(ref)
    require(live == state and observed >= decision['issuedAt'] and observed < decision['deadline']
            and observed-stamps[0] <= 300000 and observed-stamps[1] <= 120000)
    return dict(format=VERDICT, operation=OP, observedAt=observed, firstSha256=pins[0], secondSha256=pins[1],
                decisionSha256=pin, stateSha256=live, evidenceSha256=EVIDENCE, operatorSha256=operator(),
                quiescent=True, holdPreserved=True, terminalPresent=False, releaseAdmission=False, shutdownAuthorized=False)


def run():
    global phase
    require(os.getgid() == os.getegid() == 0)
    require(len(sys.argv) == 4 and sys.argv[1] in ('observe', 'reconcile') and Path.cwd() == ROOT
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
    doc = private(path, pin)
    if sys.argv[1] == 'observe':
        fresh(doc, REQUEST, set())
        state, at = sample(host)
        fresh(doc, REQUEST, set())
        require(doc['issuedAt'] <= at < doc['deadline'])
        result = observation(doc, pin, state, at)
    else:
        result = reconcile(host, doc, pin)
    require(private(path, pin) == doc)
    host.check()
    require(not select.select([handle], [], [], 0)[0])
    os.close(9)
    os.close(handle)
    sys.stdout.buffer.write(encode(result) + b'\n')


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
        sys.exit('SYNTHETIC_CUSTODY_STOPPED:' + phase + ':' + str(line))
