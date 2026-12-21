#!/usr/bin/env python3
"""Supervised protected native edge refresh, paired application release and traffic return."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys


def require(ok):
    if not ok:
        raise ValueError('ERP_RELEASE_UNPROVEN')


def successor_receipt(approved, observed, digest):
    """Carry forward explicit incident approval only for the identical worker, DB and held rows."""
    require(re.fullmatch('[a-f0-9]{64}', digest) and observed['heldBuyerSms'] == dict(count=3, sha256=digest))
    require(observed['operation'] == 'deploy-' + observed['release'])
    successor = dict(observed, format='sabalan-buyer-sms-hold/v1',
                     unknownExcludedFromWorkerAndDirectSend=True, preserveForReconciliation=True)
    require(dict(approved, operation=observed['operation'], release=observed['release']) == successor)
    return successor


def next_action(action, heads, initial, expected):
    """Only the reviewed transition and its direct return belong to this operation."""
    require(heads and heads[0] == initial and len(heads) <= 3)
    if action == 'observe':
        require(len(heads) >= 2 and heads[-1] == expected)
    elif action == 'return':
        require(len(heads) >= 2 and heads[1] == expected)
        if len(heads) == 2:
            return 'rollback'
    else:
        require(action == 'release' and expected is None)
        if len(heads) == 1:
            return 'promote'
    return 'observe-rollback' if len(heads) == 3 else 'observe'


def successor_policy(prior, plan, mounted):
    commit = plan['operations']
    require(prior['format'] == 'sabalan-erp-edge-recovery/v1' and mounted in (prior['operations'], commit))
    return dict(prior, format='sabalan-erp-edge-recovery/v2', observer=commit, observerSha256=plan['treeSha256'],
                mounted=mounted, mountedSha256=plan['treeSha256'] if mounted == commit else prior['observerTreeSha256'],
                qualifications={commit: plan['qualification']} if mounted == commit else {})


HERE = Path(__file__).resolve().parent
CHECKOUT = HERE.parents[1]
ROOT = Path('/opt/sabalanerp')
BASE = Path('/var/lib/sabalan-blue-green')
STATE = ROOT / '.deploy-state'
EDGE = STATE / 'erp-blue-green'
ENV_FILE = ROOT / 'deploy/.env.prod'
RUNTIME = Path('/etc/sabalan-runtime')
HASH = '[a-f0-9]{64}'
ENV = dict(PATH='/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL='C', HOME='/root')


def reviewed(host, path, digest):
    import native_postgres as pg
    require(re.fullmatch(HASH, digest) and path.is_absolute())
    pg.owned(path, stat.S_ISREG, 0o400)
    require(path.stat().st_size <= 65536 and host.file_digest(path) == digest)
    return json.loads(path.read_bytes())


def exclusive(host, path, data):
    from native_provision import _write
    if not os.path.lexists(path):
        _write(path, data, 0o400)
    host.trusted(path)
    require(stat.S_IMODE(path.stat().st_mode) == 0o400 and path.read_bytes() == data)


def install(host, prior, policy, stage, archive):
    """Replace only the explicitly reviewed observer files, retaining each predecessor byte."""
    files = {name: (stage / name).read_bytes() for name in ('native_postgres_transport.py', 'same-release-host.py')}
    files['erp-edge.json'] = host.owner.encode(policy)
    for name, digest in prior['release']['host'].items():
        target = RUNTIME / name
        current = host.file_digest(target)
        if name not in files:
            require(current == digest)
            continue
        require(current in (digest, hashlib.sha256(files[name]).hexdigest()))
        if current == digest:
            exclusive(host, archive / name, target.read_bytes())
        require(host.file_digest(archive / name) == digest)
    require(files.keys() <= prior['release']['host'].keys())
    approval = dict(edge=policy['operations'], operations=policy['observer'],
                    observerTreeSha256=policy['observerSha256'])
    exclusive(host, BASE / 'approved-rotation.json', host.owner.encode(approval))
    for name, data in files.items():
        target = RUNTIME / name
        if data != target.read_bytes():
            tmp = target.with_name('.rotation-' + hashlib.sha256(data).hexdigest())
            exclusive(host, tmp, data)
            os.replace(tmp, target)
            host.sync(RUNTIME)
        require(host.file_digest(target) == hashlib.sha256(data).hexdigest())
    require(host.edge_policy() == policy)
    spec = importlib.util.spec_from_file_location('installed', RUNTIME / 'same-release-host.py')
    installed = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(installed)
    return installed


def observe(host, lock):
    lock.check()
    host.units(True)
    peer = ROOT / 'deploy/runtime-peer'
    host.trusted(peer, True)
    host.verify_peer_names(set(os.listdir(peer)), True)
    endpoint = (peer / 'owner.sock').lstat()
    require(stat.S_ISSOCK(endpoint.st_mode) and endpoint.st_uid == 0 and endpoint.st_nlink == 1
            and stat.S_IMODE(endpoint.st_mode) == 0o600)
    pin, directory, pid = host.observe(False)
    file = host.authority_file(STATE, pin)
    status = host.readiness(pin, host.owner.read_state(file)[0], os.listdir(directory))
    return pin, directory, pid, status


def arm(host, lock, expected_head, *, verify_only=False, previous=None):
    pin, directory, pid, status = observe(host, lock)
    require(pin['release']['erpEdge']['head'] == expected_head)
    if previous is not None:
        require(pin['release'] == previous['release'] and set(pin['fleet']) == set(previous['fleet']))
        for role, row in previous['fleet'].items():
            require(pin['fleet'][role]['image'] == row['image'])
    if status != 'ARMED':
        require(not verify_only and status == 'READY_UNARMED')
        require(observe(host, lock) == (pin, directory, pid, status))
        lock.check()
        host.publish(host.authority_file(STATE, pin), pin)
        require(observe(host, lock) == (pin, directory, pid, 'ARMED'))
    print('ARMED', host.pin_digest(pin), 'head', expected_head, 'operation', pin['release']['operation'], flush=True)
    return pin


def preserve_holds(host, lock, prior, held_sha, mounted):
    old = prior['release']
    receipt = STATE / ('buyer-sms-hold-' + old['operation'] + '.json')
    approved, raw = host.owner.read_state(receipt)
    require(hashlib.sha256(raw).hexdigest() == old['buyerSmsReviewSha256'])
    first = host.collect(False, listening=True)
    require(first == host.collect(False, listening=True))
    pin, directory, _, observed = first
    host.readiness(pin, None, os.listdir(directory))
    require(observed and pin['release']['erpEdge']['adoption'] == old['erpEdge']['adoption'])
    require(pin['release'].get('retirement') == old.get('retirement'))
    for role, row in prior['fleet'].items():
        require(pin['fleet'][role]['image'] == row['image'])
    require((observed['operation'] == old['operation']) == (mounted == host.edge_policy()['operations']))
    successor = successor_receipt(approved, observed, held_sha)
    lock.check()
    host.publish(STATE / ('buyer-sms-hold-' + observed['operation'] + '.json'), successor)


def heads(host, plan, build):
    records = sorted((EDGE / 'publications').glob('published-*.json'))
    hashes = [host.file_digest(path) for path in records]
    start = hashes.index(plan['head'])
    initial = json.loads(records[start].read_bytes())['registry']['current']['erp']
    require(initial != build and len(records) <= start + 3)
    for index in range(start + 1, len(records)):
        row = json.loads(records[index].read_bytes())
        require(row['previousPublicationSha256'] == hashes[index-1])
        require(row['registry']['current']['erp'] == (build if index == start+1 else initial))
    return hashes[start:]


def checked_source(commit, decision):
    def git(repo, *args):
        return subprocess.check_output(['/usr/bin/git', '--no-replace-objects', *args], cwd=repo,
                                       env=ENV, timeout=30, text=True).strip()
    require(CHECKOUT == BASE / ('operator-' + commit))
    require(git(CHECKOUT, 'rev-parse', 'HEAD') == commit)
    require(not git(CHECKOUT, 'status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'))
    require(not git(CHECKOUT, 'ls-tree', commit, '--', 'apps/sabalan-inquiry'))
    for repo in (ROOT, CHECKOUT):
        require(git(repo, 'rev-parse', commit + '^{tree}') == decision['candidateTree'])
    route = json.loads(subprocess.check_output(['/usr/bin/node', HERE / 'erp-blue-green-candidate.mjs',
                       ROOT, decision['servingCommit'], commit, decision['backendCommit']], env=ENV, timeout=40))
    require(route['route'] == 'versioned-api-qualification')
    require(all(route[k] == decision['api'][k] for k in ('operationsTree', 'backendTree')))


def run(lock, *command, **kwargs):
    lock.check()
    result = subprocess.run(command, cwd=ROOT, pass_fds=(9,), **kwargs)
    lock.check()
    return result


def publish(lock, operation, qualification, plan, expected):
    request = dict(operation=operation, repository=str(ROOT), envFile=str(ENV_FILE),
                   expectedPublicationSha256=expected, qualificationFile=str(qualification),
                   qualificationSha256=plan['qualification'], artifactManifestFile=str(qualification)+'.artifact',
                   artifactManifestSha256=plan['manifest'])
    code = """import {publishProtectedErpRouting} from './erp-protected-routing-owner.mjs';
        const record = await publishProtectedErpRouting(JSON.parse(process.argv[1]));
        console.log(record.publicationSha256);"""
    lock.check()
    result = subprocess.run(['/usr/bin/node', '--input-type=module', '-e', code, json.dumps(request)],
                            cwd=HERE, env=ENV, pass_fds=(9,), stdout=subprocess.PIPE, text=True)
    lock.check()
    return result.stdout.strip() if result.returncode == 0 else None


def route(host, lock, action, expected, plan, qualification, artifact, decision, stage):
    build = artifact['browserId']
    history = heads(host, plan, build)
    operation = next_action(action, history, plan['head'], expected)
    if operation == 'promote':
        print('PREPARE_API', plan['operations'], flush=True)
        try:
            result = run(lock, '/usr/bin/node', stage / 'erp-blue-green-preview.mjs', 'prepare-api', ROOT,
                         ENV_FILE, str(qualification)+'.artifact', plan['manifest'], decision['slotService'],
                         env=ENV, stdout=subprocess.PIPE, check=True)
            preview = json.loads(result.stdout)
            require(preview['api'] == decision['api'] and preview['candidateCommit'] == plan['operations']
                    and preview['publicationSha256'] == plan['head'] and preview['slot']['buildId'] == build)
        finally:
            # Even an interrupted launch can leave a qualified private browser.
            arm(host, lock, plan['head'])
    print('ROUTING', operation, flush=True)
    before = history[1] if operation == 'observe-rollback' else history[-1]
    result = publish(lock, operation, qualification, plan, before)
    current = heads(host, plan, build)
    if operation in ('promote', 'rollback'):
        require(len(current) > len(history))
        # Never replay a switch after response loss. Confirm its exact successor
        # through the protected owner, including a possible automatic return.
        if result is None:
            confirmation = next_action('observe', current, plan['head'], current[-1])
            before = current[1] if confirmation == 'observe-rollback' else current[-1]
            result = publish(lock, confirmation, qualification, plan, before)
    else:
        require(current == history)
    require(result == current[-1])
    pin = arm(host, lock, result, verify_only=action == 'observe')
    state = 'RETURNED' if len(current) == 3 else 'PROMOTED'
    print(state, result, 'worker', pin['fleet']['backend']['container'], 'held', 3, flush=True)
    require(action != 'release' or state == 'PROMOTED')


def supervise(action, digest, expected):
    import fcntl
    import erp_edge_refresh as refresh
    from native_advisory import InheritedHost
    host = refresh.release.observer()
    host.trusted(STATE, True)
    host.trusted(STATE / 'deployment.lock')
    fd = os.open(STATE / 'deployment.lock', os.O_RDWR | os.O_NOFOLLOW)
    fcntl.flock(fd, fcntl.LOCK_NB | fcntl.LOCK_EX)
    if fd != 9:
        os.dup2(fd, 9)
        os.close(fd)
    lock = InheritedHost()
    request = reviewed(host, BASE / ('release-' + digest + '.json'), digest)
    require(set(request) == {'format', 'refresh', 'maintenancePlanFile', 'heldSha256'}
            and request['format'] == 'sabalan-erp-release/v1')
    review = request['refresh']
    plan = reviewed(host, BASE / ('refresh-' + review + '.json'), review)
    commit = plan['operations']
    require(re.fullmatch('[a-f0-9]{40}', commit))
    stage = BASE / commit / 'deploy/scripts'
    require(host.private_observer_tree(BASE / commit) == plan['treeSha256'])
    for name in ('same-release-host.py', 'native_postgres_transport.py', 'erp_native_release.py',
                 'erp-native-recovery.mjs', 'erp-blue-green-preview.mjs', 'erp-protected-routing-owner.mjs'):
        require(host.file_digest(stage / name) == host.file_digest(HERE / name))
    qualification = EDGE / 'qualifications' / (commit + '.json')
    decision = reviewed(host, qualification, plan['qualification'])
    artifact = reviewed(host, Path(str(qualification) + '.artifact'), plan['manifest'])
    require(decision['candidateCommit'] == artifact['commit'] == commit)
    require(decision['artifactManifestSha256'] == plan['manifest'] and decision['slotService'] in host.BROWSER_SERVICES)
    for name in ('erp-edge-refresh.mjs', 'erp_preview_capacity.py', 'erp-frontend-observation.cjs',
                 'erp-api-carrier.mjs', 'erp-preview-carriers.mjs'):
        require(host.file_digest(stage / name) == host.file_digest(HERE / name))
    checked_source(commit, decision)
    run(lock, '/usr/bin/node', CHECKOUT / 'scripts/deployment-storage.mjs', '--engine-idle', ROOT,
        env=ENV, check=True)
    archive = BASE / ('operation-' + digest)
    anchor = archive / 'prior.json'
    refresh_exit = None
    if not os.path.lexists(anchor):
        require(action == 'release')
        require(refresh.review(review)[0] == plan)
        # Resolve the staged dependency graph before taking the maintenance boundary.
        subprocess.run(['/usr/bin/node', '--input-type=module', '-e',
                        "await import('./erp-blue-green-preview.mjs');await import('./erp-edge-refresh.mjs');"],
                       env=ENV, cwd=stage, check=True, timeout=30)
        subprocess.run(['/usr/bin/python3', '-IB', '-c',
                        "import sys;sys.path.insert(0,sys.argv[1]);import erp_native_release as r;r.observer()",
                        stage], env=ENV, cwd=stage, check=True, timeout=30)
        maintenance = Path(request['maintenancePlanFile'])
        require(maintenance.is_absolute() and host.file_digest(maintenance) == plan['maintenancePlan'])
        prior, _, _, status = observe(host, lock)
        require(status == 'ARMED' and host.pin_digest(prior) == plan['arm'])
        require(prior['release']['heldBuyerSms'] == dict(count=3, sha256=request['heldSha256']))
        policy = host.edge_policy()
        require(policy['format'] == 'sabalan-erp-edge-recovery/v1')
        archive.mkdir(mode=0o700, exist_ok=True)
        host.trusted(archive, True)
        host.sync(BASE)
        exclusive(host, archive / 'erp-edge.json', (RUNTIME / 'erp-edge.json').read_bytes())
        exclusive(host, anchor, host.owner.encode(prior))
        print('PROTECTED_REFRESH', commit, flush=True)
        result = run(lock, '/bin/sh', HERE / 'deploy.sh', '--refresh-erp-edge', '--review-sha256', review,
                     '--maintenance-images', ENV_FILE, maintenance, plan['maintenancePlan'],
                     env=dict(ENV, DEPLOYMENT_REPO_ROOT=str(ROOT)))
        refresh_exit = result.returncode
        print('REFRESH_EXIT', refresh_exit, flush=True)
    prior = reviewed(host, anchor, plan['arm'])
    original = reviewed(host, archive / 'erp-edge.json', prior['release']['host']['erp-edge.json'])
    history = heads(host, plan, artifact['browserId'])
    if action != 'rearm':
        next_action(action, history, plan['head'], expected)
    host.check_recovery_state(STATE, ROOT / 'reports/deploy')
    edge_id = host.docker('ps', '--no-trunc', '-q', '--filter', 'label=com.docker.compose.project=sabalanerp',
                          '--filter', 'label=com.docker.compose.service=erp-release-edge').decode().strip()
    require(re.fullmatch(HASH, edge_id))
    row, = json.loads(host.docker('inspect', '--type=container', edge_id))
    mount, = [m for m in row['Mounts'] if m['Destination'] == '/opt/sabalan-edge']
    mounted = Path(mount['Source']).parents[1].name
    require(mount['Source'] == str(BASE / mounted / 'deploy/scripts') and mount['RW'] is False)
    policy = successor_policy(original, plan, mounted)
    if mounted != commit:
        require(history == [plan['head']] and action in ('release', 'rearm'))
        # A failed refresh can restore the original mount. Keep the old bundle.
        require(host.edge_policy() == original)
        arm(host, lock, plan['head'], previous=prior)
        print('PREDECESSOR_RETAINED', flush=True)
        require(action == 'rearm')
        return
    if action in ('release', 'rearm'):
        host = install(host, prior, policy, stage, archive)
        preserve_holds(host, lock, prior, request['heldSha256'], mounted)
    require(host.edge_policy() == policy)
    arm(host, lock, history[-1], verify_only=action == 'observe' or (action == 'return' and len(history) == 2))
    require(refresh_exit in (None, 0))
    if action != 'rearm':
        checked_source(commit, decision)
        route(host, lock, action, expected, plan, qualification, artifact, decision, stage)
    lock.check()


def main():
    require(os.getuid() == os.getgid() == 0)
    os.umask(0o077)
    worker = sys.argv[1:2] == ['check']
    action, digest, *args = sys.argv[2 if worker else 1:]
    require(re.fullmatch(HASH, digest) and action in ('release', 'observe', 'return', 'rearm'))
    require(len(args) == (1 if action in ('return', 'observe') else 0))
    expected = args[0] if args else None
    require(not args or re.fullmatch(HASH, expected))
    unit = 'sabalan-erp-' + digest + '.service'
    if not worker:
        # Keep the entire process group and private logs on the host. A client
        # can monitor the unit independently of its originating SSH session.
        print(unit, flush=True)
        return subprocess.run(['/usr/bin/systemd-run', '--unit=' + unit, '--collect', '--service-type=exec',
                               '--property=Restart=no', '--property=UMask=0077', '--property=KillMode=control-group',
                               '--working-directory=' + str(ROOT), '/usr/bin/python3', '-IB', Path(__file__).resolve(),
                               'check', action, digest, *args], env=ENV).returncode
    require(Path.cwd() == ROOT and os.getppid() == 1
            and Path('/proc/self/cgroup').read_text().strip() == '0::/system.slice/' + unit)
    os.environ.clear()
    os.environ.update(ENV)
    sys.path.insert(0, str(HERE))
    # Keep raw gate diagnostics away from the service journal.
    import erp_native_release
    host = erp_native_release.observer()
    host.trusted(BASE, True)
    log = BASE / ('operator-' + digest + '-' + os.urandom(8).hex() + '.log')
    print('PRIVATE_LOG', log.name, flush=True)
    with log.open('xb') as stream:
        os.dup2(stream.fileno(), 1)
        os.dup2(stream.fileno(), 2)
    supervise(action, digest, expected)
    print('COMPLETE', action, flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
