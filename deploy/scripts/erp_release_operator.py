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
import time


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
    if action == 'retire':
        require(len(heads) == 2 and heads[-1] == expected)
        return 'retire-slot'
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


def successor_policy(prior, plan, mounted, active=None, *, serving=None):
    commit = plan['operations']
    candidate = plan.get('candidate', commit)
    if 'candidate' in plan:
        require(plan['format']=='sabalan-erp-edge-refresh-review/v2' and candidate!=commit
                and re.fullmatch('[a-f0-9]{40}',candidate))
    if prior['format'] == 'sabalan-erp-edge-recovery/v2':
        require(mounted == prior['mounted'] and prior['mountedSha256'] == prior['observerSha256'] == plan['treeSha256'])
        if 'candidate' in plan:
            require(commit == prior['observer'] == mounted and active is not None
                    and serving in active and serving in prior['qualifications'])
        require(candidate not in prior['qualifications'])
        retained = {k:v for k,v in prior['qualifications'].items() if active is None or k in active}
        require(len(retained) < 3)
        return dict(prior, qualifications={**retained, candidate:plan['qualification']})
    require(prior['format'] == 'sabalan-erp-edge-recovery/v1' and mounted in (prior['operations'], commit))
    return dict(prior, format='sabalan-erp-edge-recovery/v2', observer=commit, observerSha256=plan['treeSha256'],
                mounted=mounted, mountedSha256=plan['treeSha256'] if mounted == commit else prior['observerTreeSha256'],
                qualifications={candidate: plan['qualification']} if mounted == commit else {})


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


def reviewed(host, path, digest, *, maximum=65536):
    import native_postgres as pg
    require(re.fullmatch(HASH, digest) and path.is_absolute())
    pg.owned(path, stat.S_ISREG, 0o400)
    require(0 < path.stat().st_size <= maximum and host.file_digest(path) == digest)
    return json.loads(path.read_bytes())


def exclusive(host, path, data):
    from native_provision import _write
    if not os.path.lexists(path):
        _write(path, data, 0o400)
    host.trusted(path)
    require(stat.S_IMODE(path.stat().st_mode) == 0o400 and path.read_bytes() == data)


def active_commits(host, policy, prior):
    images = {row['image'] for row in prior['fleet'].values()}
    return {commit for commit, digest in policy.get('qualifications', {}).items()
            if reviewed(host, EDGE / 'qualifications' / (commit + '.json'), digest)['greenImage'] in images}


def rotation_policy(host, policy, plan, mounted, prior, source_route, decision):
    require(source_route in ('paired-ui-qualification', 'same-runtime-first-pair'))
    active = active_commits(host, policy, prior)
    serving = decision['servingCommit']
    if 'candidate' in plan:
        # Reconstruct the same predecessor on resume/return from the sealed
        # pre-promotion fleet, never from the newly published head.
        require(source_route == 'paired-ui-qualification' and serving in active)
        file = EDGE / 'qualifications' / (serving + '.json')
        previous = reviewed(host, file, policy['qualifications'][serving])
        artifact = reviewed(host, Path(str(file) + '.artifact'), previous['artifactManifestSha256'])
        build = artifact['browserId']
        require(re.fullmatch('[a-z][a-z0-9_-]{7,95}', build) and artifact['commit'] == serving
                and artifact['tree'] == previous['candidateTree'] and artifact['sourceHash'] == previous['candidateSourceHash'])
        # erpApiSlot prefixes the full digest; the host fleet stores it bare.
        slot = hashlib.sha256(build.encode('ascii')).hexdigest()
        api = prior['fleet']['backend-api-' + slot[:48]]
        image = previous['api']['image']
        require(api['slot'] == slot and api['image'] == image)
        publication, = (path for path in (EDGE / 'publications').glob('published-*.json')
                        if host.file_digest(path) == plan['head'])
        raw = publication.read_bytes()
        require(hashlib.sha256(raw).hexdigest() == plan['head'])
        registry = json.loads(raw)['registry']
        browser, = (row for row in registry['builds'] if row['id'] == build)
        binding, = (row for row in registry['apiBindings'] if row['buildId'] == build)
        require(registry['current']['erp'] == build and browser['slotId'] == previous['slotId']
                and browser['image'] == previous['greenImage']
                and binding == dict(buildId=build, browserManifestSha256=browser['manifestSha256'],
                                    slotId='backend_api_' + slot, image=image,
                                    manifestSha256=hashlib.sha256((image + ':' + serving).encode('ascii')).hexdigest()))
        require(previous['candidateCommit'] == serving and previous['greenImage'] == decision['blueImage']
                and prior['fleet'][previous['slotService']]['image'] == previous['greenImage']
                and all(previous[k] == decision[k] for k in ('backendCommit','backendImage','postgresImage','edgeImage'))
                and all(previous['api'][k] == decision['api'][k] for k in ('backendTree','operationsTree')))
    return successor_policy(policy, plan, mounted, active, serving=serving)


def rotation_approval(host, policy):
    approval = dict(edge=policy['operations'], operations=policy['observer'],
                    observerTreeSha256=policy['observerSha256'])
    require(re.fullmatch(HASH, policy['bootstrap']))
    epoch = BASE / ('qualification-' + policy['bootstrap'])
    host.trusted(epoch, True)
    handoff = epoch / 'approved-handoff.json'
    host.trusted(handoff)
    require(stat.S_IMODE(handoff.stat().st_mode) == 0o400 and handoff.stat().st_size <= 65536)
    enrolled = json.loads(handoff.read_bytes())['policy']
    require(all(enrolled[key] == policy[key] for key in ('operations','observerTreeSha256','bootstrap','promote')))
    path = epoch / 'approved-rotation.json'
    data = host.owner.encode(approval)
    if os.path.lexists(path):
        host.trusted(path)
        require(stat.S_IMODE(path.stat().st_mode) == 0o400 and path.read_bytes() == data)
    return path, data


def install(host, prior, policy, stage, archive):
    """Replace only the explicitly reviewed observer files, retaining each predecessor byte."""
    import erp_native_release as release
    files = {name: (stage / name).read_bytes() for name in ('native_postgres.py', 'native_postgres_transport.py', 'same-release-host.py')}
    if prior['release']['host']['same-release-host.py'] == release.DIRECT_PAIR['same-release-host.py']:
        require(release.paired_direct(host))
        require(host.file_digest(stage / 'native_postgres_transport.py') == prior['release']['host']['native_postgres_transport.py'])
        # This generation already has a v2-capable host. Rotate only the edge
        # policy, leaving the direct observer and its SQL reader in custody.
        files = {}
    else:
        # A rotation can replace an enrolled module, never enroll a new
        # runtime file or manufacture its missing predecessor for rollback.
        require('erp_sms_return.py' in prior['release']['host'])
        files['erp_sms_return.py'] = (stage / 'erp_sms_return.py').read_bytes()
        require(hashlib.sha256(files['erp_sms_return.py']).hexdigest() == host.file_digest(HERE / 'erp_sms_return.py'))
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
    exclusive(host, *rotation_approval(host, policy))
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
    require(installed.SQL == host.SQL)
    return installed


def return_anchor(pin, history):
    require(len(history)==2 and pin['release']['erpEdge']['head']==history[1])
    release=pin['release']
    return dict(pin,release=dict(release,erpEdge=dict(release['erpEdge'],head=history[0])))


def observe(host, lock, returning=None):
    lock.check()
    host.units(True)
    peer = ROOT / 'deploy/runtime-peer'
    host.trusted(peer, True)
    host.verify_peer_names(set(os.listdir(peer)), True)
    endpoint = (peer / 'owner.sock').lstat()
    require(stat.S_ISSOCK(endpoint.st_mode) and endpoint.st_uid == 0 and endpoint.st_nlink == 1
            and stat.S_IMODE(endpoint.st_mode) == 0o600)
    pin, directory, pid = host.observe(False, returning=returning)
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
    receipt = host.sms_path(STATE, old)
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


def transition_heads(rows, build):
    start, initial, _ = rows[0]
    require(initial != build and len(rows) <= 4)
    history = [start]
    for index, (digest, serving, retirement) in enumerate(rows[1:],1):
        if retirement:
            require(index == 2 and serving == build)
            history[-1] = digest
        else:
            require(len(history) < 3 and serving == (build if len(history) == 1 else initial))
            history.append(digest)
    return history


def heads(host, plan, build):
    records = sorted((EDGE / 'publications').glob('published-*.json'))
    hashes = [host.file_digest(path) for path in records]
    start = hashes.index(plan['head'])
    rows = []
    for index in range(start,len(records)):
        row = json.loads(records[index].read_bytes())
        if index > start:
            require(row['previousPublicationSha256'] == hashes[index-1])
        rows.append((hashes[index],row['registry']['current']['erp'],
                     row['format']=='sabalan-browser-publication/erp-retirement-v1'))
    return transition_heads(rows, build)


def checked_source(operations, decision, candidate=None):
    def git(repo, *args):
        return subprocess.check_output(['/usr/bin/git', '--no-replace-objects', *args], cwd=repo,
                                       env=ENV, timeout=30, text=True).strip()
    commit = candidate if candidate is not None else operations
    require(re.fullmatch('[a-f0-9]{40}',commit) and decision['candidateCommit']==commit)
    require(CHECKOUT == BASE / ('operator-' + operations))
    require(git(CHECKOUT, 'rev-parse', 'HEAD') == operations)
    require(not git(CHECKOUT, 'ls-tree', operations, '--', 'apps/sabalan-inquiry'))
    if candidate is not None:
        application = BASE / ('operator-' + candidate)
        require(candidate!=operations and git(application,'rev-parse','HEAD')==candidate)
        require(not git(application,'status','--porcelain','--ignored'))
        require(git(application,'rev-parse','HEAD^{tree}')==decision['candidateTree'])
    require(not git(CHECKOUT, 'status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'))
    require(not git(CHECKOUT, 'ls-tree', commit, '--', 'apps/sabalan-inquiry'))
    for repo in (ROOT, CHECKOUT):
        require(git(repo, 'rev-parse', commit + '^{tree}') == decision['candidateTree'])
    route = json.loads(subprocess.check_output(['/usr/bin/node', HERE / 'erp-blue-green-candidate.mjs',
                       ROOT, decision['servingCommit'], commit, decision['backendCommit']], env=ENV, timeout=40))
    if route['route'] != 'versioned-api-qualification':
        script = "import {inspectPairedUiCandidate as inspect} from './erp-blue-green-candidate.mjs';" \
                 "console.log(JSON.stringify(inspect(...process.argv.slice(1))))"
        route = json.loads(subprocess.check_output(['/usr/bin/node','--input-type=module','-e',script,ROOT,
                           decision['servingCommit'],commit], cwd=HERE, env=ENV, timeout=40))
        if route['route'] != 'paired-ui-qualification':
            print('DEFERRED_PROTECTED_MAINTENANCE_REQUIRED', flush=True)
            raise ValueError('ERP_NATIVE_APPLICATION_MAINTENANCE_UNPROVEN')
    require(all(route[k] == decision['api'][k] for k in ('operationsTree', 'backendTree')))
    if candidate is not None:
        require(route['route']=='paired-ui-qualification' or
                (route['route']=='versioned-api-qualification' and route.get('reason')=='same-runtime-first-pair'))
    if route.get('reason') == 'same-runtime-first-pair':
        return 'same-runtime-first-pair'
    return route['route']


def run(lock, *command, **kwargs):
    lock.check()
    result = subprocess.run(command, cwd=ROOT, pass_fds=(9,), **kwargs)
    lock.check()
    return result


def checked_modules(host, operations, tree_sha256, *, readiness=False):
    require(re.fullmatch('[a-f0-9]{40}', operations) and re.fullmatch(HASH, tree_sha256))
    stage = BASE / operations / 'deploy/scripts'
    require(host.private_observer_tree(BASE / operations) == tree_sha256)
    if readiness:
        require(host.file_digest(stage / 'erp-api-readiness.mjs') == host.file_digest(HERE / 'erp-api-readiness.mjs'))
    for name in ('same-release-host.py', 'native_postgres.py', 'native_postgres_transport.py', 'erp_native_release.py',
                 'erp-native-recovery.mjs', 'erp-blue-green-candidate.mjs', 'erp-blue-green-preview.mjs', 'erp-protected-routing-owner.mjs',
                 'erp-fleet-review.mjs', 'erp-schema-compatibility.mjs', 'erp-data-qualification.mjs', 'prebuilt-release-plan.mjs',
                 'browser-release-proxy.mjs', 'common-release-edge.mjs', 'socket-release-proxy.mjs',
                 'erp-edge-retirement-channel.mjs', 'erp-edge-native-qualification.mjs',
                 'erp-edge-refresh.mjs', 'erp-frontend-slots.mjs', 'erp_native_checkpoint.py', 'erp_sms_return.py',
                 'erp_preview_capacity.py', 'erp-frontend-observation.cjs',
                 'erp-api-carrier.mjs', 'erp-preview-carriers.mjs'):
        require(host.file_digest(stage / name) == host.file_digest(HERE / name))
    return stage


def observe_api_storage(host, lock, request, report, digest, manifest):
    """Consume only the live forecast stream inside this locked observation."""
    commit = request['operations']
    require(CHECKOUT == BASE / ('operator-' + commit))
    host.trusted(CHECKOUT, True)
    images = report['images']
    selected = [images['api'], images['green']]
    for role, image in zip(('backend', 'frontend'), selected):
        graph = manifest['images'][role]['archiveGraph']
        require(re.fullmatch('sha256:' + HASH, image) and image in (graph['config'], graph['index']))

    def identity():
        def git(*args):
            return subprocess.check_output(['/usr/bin/git', '--no-optional-locks', '--no-replace-objects', *args],
                                           cwd=CHECKOUT, env=dict(ENV, GIT_ALLOW_PROTOCOL='', GIT_NO_LAZY_FETCH='1'),
                                           timeout=30).decode().strip()
        require(git('rev-parse', 'HEAD') == commit and not git('status', '--porcelain', '--ignored'))
        require(host.docker('image', 'inspect', '--format', '{{.Id}}', *selected).decode().splitlines() == selected)
        env_pin = host.file_digest(ENV_FILE)
        settings = ENV_FILE.read_text().splitlines()

        def setting(key):
            value, = [line.split('=', 1)[1] for line in settings if line.startswith(key + '=')]
            require(value and value == value.strip())
            return value
        known = Path(setting('DEPLOYMENT_BACKUP_KNOWN_HOSTS_FILE'))
        require(known.is_absolute())
        # Host keys and the SSHFS target are checked by the forecast itself.
        # Compare identity inputs on both sides without logging private settings.
        return (host.file_digest(Path('/etc/machine-id')), env_pin, setting('DEPLOYMENT_BACKUP_HOST'),
                setting('DEPLOYMENT_REMOTE_MOUNT_HOST'), host.file_digest(known))

    before = identity()
    started = time.time_ns()
    # native-backup uses mode=plan, which appends a local audit record. Use
    # the storage watcher's forecast path only, never --manage or --apply.
    sample = run(lock, '/bin/sh', HERE / 'storage-preflight.sh', ENV_FILE, ROOT, CHECKOUT,
                 '0', '0', 'docker-compose.prod.yml', images['api'], images['green'], '',
                 env=dict(ENV, DEPLOYMENT_APPLICATION_TOPOLOGY='erp-only',
                          DEPLOYMENT_STORAGE_STAGE='forecast', SABALAN_STORAGE_WATCH='1'),
                 stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=180)
    ended = time.time_ns()
    require(ended >= started and identity() == before)
    if sample.returncode != 0:
        # Leave capacity unknown. Failed or partial output is never evidence.
        return
    checked = run(lock, '/usr/bin/node', HERE / 'storage-preflight.mjs', '--watch',
                  input=sample.stdout, env=ENV, stdout=subprocess.PIPE, timeout=30)
    if checked.returncode not in (0, 2):
        return
    budget = json.loads(checked.stdout)
    event = budget['event']
    require(event in ('STORAGE_FORECAST_OK', 'STORAGE_NEXT_RELEASE_CAPACITY', 'STORAGE_BELOW_FREE_SPACE_FLOOR')
            and (checked.returncode == 0) == (event == 'STORAGE_FORECAST_OK'))
    # The forecast sizes transfers from the serving images. Candidate image
    # IDs protect the observed inventory but do not change that calculation.
    report['storageObservation'] = dict(
        scope='serving-checkpoint-and-serving-image-forecast', requestSha256=digest, arm=request['arm'],
        startedAtMs=started // 1000000, endedAtMs=ended // 1000000,
        candidate=request['candidate'], manifest=request['manifest'], publicationSha256=report['publicationSha256'],
        workerSha256=report['workerSha256'], apiImage=images['api'], frontendImage=images['green'],
        event=event, production=budget['production'], backup=budget['backup'], headroom=budget['headroom'])
    for key in ('unknown', 'blockers'):
        report[key].remove('backup-host-capacity-unobserved')
    report['observations'].append('two-host-serving-storage-forecast')
    failed = []
    if budget['backup']['shortfallBytes']:
        failed.append('backup-checkpoint-forecast-shortfall')
    if any(row['shortfallBytes'] for row in budget['production']):
        failed.append('production-serving-forecast-shortfall')
    if budget['headroom']['toFloorBytes']:
        failed.append('production-root-below-storage-floor')
    report['rejected'].extend(failed)
    report['blockers'].extend(failed)


def private_api_review(host, lock, digest, *, readiness=False):
    """Compare the installed artifact and armed fleet without staging or routing."""
    prefix = 'api-readiness-' if readiness else 'api-review-'
    request_file = BASE / (prefix + digest + '.json')
    request = reviewed(host, request_file, digest)
    fields = {'format', 'operations', 'treeSha256', 'candidate', 'manifest', 'arm'}
    if readiness:
        require(set(request) == fields and request['format'] == 'sabalan-api-readiness-request/v1')
    else:
        require(set(request) == fields | {'approvalSha256'} and re.fullmatch(HASH, request['approvalSha256'])
                and request['format'] == 'sabalan-private-api-review-request/v1')
    candidate = request['candidate']
    require(re.fullmatch('[a-f0-9]{40}', candidate)
            and all(re.fullmatch(HASH, request[k]) for k in ('manifest', 'arm')))
    stage = checked_modules(host, request['operations'], request['treeSha256'], readiness=readiness)
    artifact = BASE / ('api-artifact-' + request['manifest'] + '.json')
    manifest = reviewed(host, artifact, request['manifest'])
    require(manifest['format'] == 'sabalan-qualified-erp-artifacts/v1' and manifest['commit'] == candidate)
    if readiness:
        prior = observe(host, lock)
        pin, _, _, status = prior
        require(status == 'ARMED' and host.pin_digest(pin) == request['arm'])
        result = run(lock, '/usr/bin/node', stage / 'erp-blue-green-preview.mjs', 'api-readiness',
                     ROOT, ENV_FILE, artifact, request['manifest'], env=ENV, check=True,
                     stdout=subprocess.PIPE, timeout=180)
        report = json.loads(result.stdout)
        require(report['format'] == 'sabalan-api-readiness/v1' and report['candidate'] == candidate
                and report['artifactManifestSha256'] == request['manifest']
                and report['publicationSha256'] == pin['release']['erpEdge']['head']
                and report['workerSha256'] == pin['activeSha256']
                and report['route'] in ('blocked', 'protected-maintenance')
                and report['blockers'] and all(report[key] is False for key in
                    ('releaseAdmission', 'productionAdmission', 'onlineMutation')))
        if report['route'] == 'blocked':
            require(observe(host, lock) == prior)
            observe_api_storage(host, lock, request, report, digest, manifest)
        require(reviewed(host, request_file, digest) == request and reviewed(host, artifact, request['manifest']) == manifest
                and checked_modules(host, request['operations'], request['treeSha256'], readiness=True) == stage
                and observe(host, lock) == prior)
        lock.check()
        print('PUBLIC_API_BLOCKED', json.dumps(report, sort_keys=True), flush=True)
        return
    directory = RUNTIME / 'erp-api-reviews'
    host.trusted(directory, True)
    approval_file = directory / (candidate + '.json')
    approval = reviewed(host, approval_file, request['approvalSha256'], maximum=4096)
    require(re.fullmatch(HASH, approval['reviewSha256']) and approval == dict(
        format='sabalan-independent-api-approval/v1', candidate=candidate, qaPlanSha256=None,
        artifactManifestSha256=request['manifest'], reviewSha256=approval['reviewSha256'],
        decision='approve-private-qualification'))
    prior = observe(host, lock)
    pin, _, _, status = prior
    require(status == 'ARMED' and host.pin_digest(pin) == request['arm'])
    result = run(lock, '/usr/bin/node', stage / 'erp-blue-green-preview.mjs', 'review-api',
                 ROOT, ENV_FILE, artifact, request['manifest'], env=ENV, check=True,
                 stdout=subprocess.PIPE, timeout=180)
    report = json.loads(result.stdout)
    require(report == dict(format='sabalan-private-api-source-review/v1', candidate=candidate,
                           releaseAdmission=False, productionAdmission=False, onlineMutation=False,
                           publicationSha256=pin['release']['erpEdge']['head'], workerSha256=pin['activeSha256'],
                           approvalSha256=request['approvalSha256'], reviewSha256=approval['reviewSha256']))
    require(reviewed(host, request_file, digest) == request
            and reviewed(host, approval_file, request['approvalSha256'], maximum=4096) == approval
            and reviewed(host, artifact, request['manifest']) == manifest
            and checked_modules(host, request['operations'], request['treeSha256']) == stage
            and observe(host, lock) == prior)
    lock.check()
    print('PRIVATE_API_REVIEW_ONLY', json.dumps(report, sort_keys=True), flush=True)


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


def verify_return(host, lock, expected, artifact, history):
    # A committed promotion may have failed before enrolling its new head.
    # The protected publisher proves the exact source and destination again.
    returning = dict(head=expected,build=artifact['browserId'])
    pin, _, _, status = observe(host, lock, returning)
    anchor_pin = return_anchor(pin, history)
    if status != 'ARMED':
        require(status == 'READY_UNARMED')
        require(host.owner.read_state(host.authority_file(STATE, anchor_pin))[0] == anchor_pin)


def monitor_promotion(host, lock, plan, qualification, artifact, decision, stage, current, receipt, *, fresh):
    """A repeated release must prove health again but cannot initiate an automatic return."""
    promoted = current[1]
    require(receipt == promoted or (fresh and receipt is None))
    pin = None
    for sample in range(4):
        if sample:
            time.sleep(10)
        lock.check()
        require(heads(host, plan, artifact['browserId']) == current)
        # Reconcile a lost acknowledgement immediately, without replaying
        # promotion. A failed protected observation follows the same return
        # path as a later unhealthy sample. Local exceptions stop the owner.
        if sample or receipt is None:
            result = publish(lock, 'observe', qualification, plan, promoted)
            if result is None and fresh:
                lock.check()
                host.check_recovery_state(STATE, ROOT / 'reports/deploy')
                require(heads(host, plan, artifact['browserId']) == current)
                verify_return(host, lock, promoted, artifact, current)
                checked_source(plan['operations'], decision, plan.get('candidate'))
                route(host, lock, 'return', promoted, plan, qualification, artifact, decision, stage)
                raise ValueError('ERP_RELEASE_HEALTH_RETURNED')
            require(result == promoted)
        if sample:
            require(arm(host, lock, promoted, verify_only=True) == pin)
            print('HEALTH_VERIFIED', sample, promoted, flush=True)
        else:
            pin = arm(host, lock, promoted, verify_only=not fresh)
    return pin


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
            require(preview['api'] == decision['api'] and preview['candidateCommit'] == decision['candidateCommit']
                    and preview['publicationSha256'] == plan['head'] and preview['slot']['buildId'] == build)
        finally:
            # Even an interrupted launch can leave a qualified private browser.
            arm(host, lock, plan['head'])
    print('ROUTING', operation, flush=True)
    before = history[1] if operation == 'observe-rollback' else history[-1]
    result = publish(lock, operation, qualification, plan, before)
    current = heads(host, plan, build)
    if operation == 'retire-slot':
        require(len(current) == 2 and result == current[-1])
        arm(host, lock, result)
        print('ROTATION_READY', result, flush=True)
        return
    if operation in ('promote', 'rollback'):
        require(len(current) > len(history))
        # Never replay a switch after response loss. Confirm its exact successor
        # through the protected owner, including a possible automatic return.
        if result is None and not (operation == 'promote' and len(current) == 2):
            confirmation = next_action('observe', current, plan['head'], current[-1])
            before = current[1] if confirmation == 'observe-rollback' else current[-1]
            result = publish(lock, confirmation, qualification, plan, before)
    else:
        require(current == history)
    if action == 'release' and len(current) == 2:
        pin = monitor_promotion(host, lock, plan, qualification, artifact, decision, stage, current, result,
                                fresh=operation == 'promote')
        result = current[-1]
    else:
        require(result == current[-1])
        pin = arm(host, lock, result, verify_only=action == 'observe')
    state = 'RETURNED' if len(current) == 3 else 'PROMOTED'
    print(state, result, 'worker', pin['fleet']['backend']['container'], 'held', 3, flush=True)
    require(action != 'release' or state == 'PROMOTED')


def adopt(host, lock, digest):
    """Same-image Maintenance only. No preview, promotion or retry on an uncertain exit."""
    import erp_native_release as release
    from erp_native_checkpoint import check_serving_catalog
    request = reviewed(host, BASE / ('adopt-' + digest + '.json'), digest)
    require(set(request) == {'format', 'bootstrap', 'handoff', 'maintenancePlanFile',
                             'maintenancePlan', 'heldSha256'}
            and request['format'] == 'sabalan-erp-adopt/v1')
    bootstrap = request['bootstrap']
    require(re.fullmatch(HASH, bootstrap))
    epoch = BASE / ('qualification-' + bootstrap)
    host.trusted(epoch, True)
    handoff = reviewed(host, epoch / 'approved-handoff.json', request['handoff'])
    policy = handoff['policy']
    require(set(policy) == {'format', 'operations', 'observerTreeSha256', 'bootstrap', 'promote'}
            and policy['format'] == 'sabalan-erp-edge-recovery/v1'
            and policy['bootstrap'] == bootstrap and handoff['bootstrap'] == 'bootstrap.json')
    commit = policy['operations']
    require(re.fullmatch('[a-f0-9]{40}', commit) and CHECKOUT == BASE / ('operator-' + commit))
    stage = BASE / commit
    require(host.private_observer_tree(stage) == policy['observerTreeSha256'])
    for path in stage.rglob('*'):
        if path.is_file():
            require(host.file_digest(path) == host.file_digest(CHECKOUT / path.relative_to(stage)))
    proof = epoch / 'bootstrap.json'
    decision = reviewed(host, proof, bootstrap)
    candidate = decision['candidateCommit']
    require(re.fullmatch('[a-f0-9]{40}', candidate) and handoff['promote'] == candidate + '.json')
    promotion = epoch / handoff['promote']
    require(reviewed(host, promotion, policy['promote']) == dict(decision, operation='promote'))
    subprocess.run(['/usr/bin/node', '--input-type=module', '-e',
                    'import {verifyErpNativeQualification as verify} from "./erp-edge-native-qualification.mjs";'
                    'for(const [file,sha256,operation] of JSON.parse(process.argv[1]))'
                    'verify({file,sha256,operation,repository:"/opt/sabalanerp"});',
                    json.dumps([[str(proof), bootstrap, 'bootstrap'],
                                [str(promotion), policy['promote'], 'promote']])],
                   cwd=stage / 'deploy/scripts', env=ENV, check=True, timeout=60)
    maintenance = Path(request['maintenancePlanFile'])
    host.trusted(maintenance)
    # The Maintenance selector carries the full operations file map. Match
    # its 8 MiB bound only for this attestation, keeping review files small.
    plan = reviewed(host, maintenance, request['maintenancePlan'], maximum=8 * 1024**2)
    require(plan['operations']['commit'] == commit and plan['inquirySourceCommit'] is None)
    require(not os.path.lexists(EDGE) and host.edge_policy() is None)
    direct = release.check_direct(handoff['arm'])
    require(plan['applicationCommit'] == direct['commit'] == decision['servingCommit'] == decision['backendCommit'])
    require(plan['images']['backend']['image'] == direct['backend'] == decision['backendImage'])
    require(plan['images']['frontend']['image'] == direct['frontend'] == decision['blueImage'])
    require(direct['postgres'] == decision['postgresImage'])
    prior, _, _, status = observe(host, lock)
    old = prior['release']
    require(status == 'ARMED' and host.pin_digest(prior) == handoff['arm']
            and prior['activeSha256'] == handoff['active']
            and old['heldBuyerSms'] == dict(count=3, sha256=request['heldSha256']))
    # Keep the installed native observer and its SQL allowlist paired.
    spec = importlib.util.spec_from_file_location('installed', RUNTIME / 'same-release-host.py')
    installed = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(installed)
    require(installed.SQL == host.SQL and release.paired_direct(host))
    require(observe(installed, lock)[0] == prior)
    receipt = STATE / ('buyer-sms-hold-' + old['operation'] + '.json')
    approved, raw = host.owner.read_state(receipt)
    require(hashlib.sha256(raw).hexdigest() == old['buyerSmsReviewSha256'])
    archive = BASE / ('adoption-' + digest)
    archive.mkdir(mode=0o700)
    host.sync(BASE)
    exclusive(host, archive / 'prior.json', host.owner.encode(prior))
    run(lock, '/bin/sh', HERE / 'deploy.sh', '--adopt-erp-edge', proof, bootstrap,
        '--maintenance-images', ENV_FILE, maintenance, request['maintenancePlan'],
        env=dict(ENV, DEPLOYMENT_REPO_ROOT=str(ROOT)), check=True)
    host.trusted(EDGE, True)
    record = EDGE / 'adopted.json'
    host.trusted(record)
    adoption = json.loads(record.read_bytes())
    head = adoption['publicationSha256']
    require(adoption['qualificationSha'] == bootstrap and adoption['commit'] == old['commit']
            and adoption['deploymentId'] != old['operation']
            and head == host.file_digest(EDGE / 'publications/published-00000001.json'))
    require(host.installed() == old['host'] and host.edge_policy() is None)
    check_serving_catalog(release.pg.verify())
    lock.check()
    exclusive(host, RUNTIME / 'erp-edge.json', host.owner.encode(policy))
    first = installed.collect(False, listening=True)
    require(first == installed.collect(False, listening=True) == host.collect(False, listening=True))
    pin, directory, _, observed = first
    installed.readiness(pin, None, os.listdir(directory))
    current = pin['release']
    require(current['operation'] == adoption['deploymentId'] and current['erpEdge']['head'] == head
            and current['erpEdge']['adoption'] == host.file_digest(record)
            and current.get('retirement') == old.get('retirement'))
    require(set(pin['fleet']) == set(prior['fleet']) | {'erp-release-edge'})
    require(pin['fleet']['erp-release-edge']['image'] == decision['edgeImage'])
    for name, row in prior['fleet'].items():
        require(pin['fleet'][name]['image'] == row['image'])
    successor = successor_receipt(approved, observed, request['heldSha256'])
    lock.check()
    installed.publish(STATE / ('buyer-sms-hold-' + current['operation'] + '.json'), successor)
    armed = arm(installed, lock, head)
    require(arm(host, lock, head, verify_only=True) == armed)
    exclusive(host, archive / 'armed.json', host.owner.encode(armed))


def first_private(host, lock, action, digest):
    """One direct UI-only observation, never publish or promote. Close is replay-safe."""
    import erp_native_release as release
    request = reviewed(host, BASE / ('first-' + digest + '.json'), digest)
    require(set(request) == {'format', 'operations', 'observerTreeSha256', 'arm', 'active',
                             'artifact', 'candidate', 'image', 'heldSha256', 'expires', 'pairReceipt'}
            and request['format'] == 'sabalan-first-private/v1'
            and all(re.fullmatch(HASH, request[k]) for k in
                    ('observerTreeSha256', 'arm', 'active', 'artifact', 'heldSha256', 'pairReceipt'))
            and all(re.fullmatch('[a-f0-9]{40}', request[k]) for k in ('operations', 'candidate'))
            and re.fullmatch('sha256:' + HASH, request['image']))
    commit = request['operations']
    stage = BASE / commit
    require(CHECKOUT == BASE / ('operator-' + commit))
    host.trusted(CHECKOUT, True)

    def git(*args):
        return subprocess.check_output(['/usr/bin/git', '--no-replace-objects', *args],
                                       cwd=CHECKOUT, env=ENV, timeout=30).decode().strip()
    require(git('rev-parse', 'HEAD') == commit and not git('status', '--porcelain', '--ignored'))
    require(git('ls-files', '--stage', 'apps/sabalan-inquiry') == '')
    require(host.private_observer_tree(stage) == request['observerTreeSha256'])
    for file in stage.rglob('*'):
        if file.is_file():
            require(host.file_digest(file) == host.file_digest(CHECKOUT / file.relative_to(stage)))
    observer = Path('deploy/scripts/erp-private-green-recovery.mjs')
    host.trusted(stage / observer)
    artifact = request['artifact']
    manifest = STATE / ('private-frontend-' + artifact) / 'preview.json'
    host.trusted(manifest)
    data = reviewed(host, manifest, artifact)
    require(data['format'] == 'sabalan-erp-private-frontend/v1'
            and data['commit'] == request['candidate']
            and data['images']['frontend']['archiveGraph']['index'] == request['image'])
    from erp_native_checkpoint import LEDGER_SHA256
    pair = reviewed(host, BASE / ('first-input-' + request['pairReceipt'] + '.json'), request['pairReceipt'])
    history = pair['privateHistoryResult']
    blue, green, returned = history['defaultBuilds']
    require(pair['format'] == 'sabalan-first-pair-input/v1' and pair['productionAdmission'] is False
            and pair['privateRouting'] == 'verified' and pair['arm'] == request['arm']
            and pair['ledger'] == LEDGER_SHA256 and pair['expected'] == data['servingCommit']
            and pair['candidate'] == data['commit'] and pair['green'] == request['image']
            and pair['blue'] == data['servingFrontend'] and pair['backend'] == data['servingBackend']
            and history['format'] == 'sabalan-private-routing-history/v1'
            and history['productionAdmission'] is False and blue == returned != green
            and green == data['browserId'] and len(history['heads']) == len(set(history['heads'])) == 3
            and all(re.fullmatch(HASH, h) for h in history['heads']))
    active = BASE / 'first-active.json'
    policy = RUNTIME / 'private-green.json'
    archive = BASE / ('first-run-' + digest)
    saved = STATE / ('first-closed-' + digest)
    require(not os.path.lexists(RUNTIME / 'erp-edge.json') and release.paired_direct(host))
    # Every journal/policy move below must be atomic, including on interruption.
    require(RUNTIME.stat().st_dev == BASE.stat().st_dev == STATE.stat().st_dev)
    spec = importlib.util.spec_from_file_location('installed', RUNTIME / 'same-release-host.py')
    installed = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(installed)
    require(installed.SQL == host.SQL)
    evidence = dict(format='sabalan-private-green-recovery/v1', operations=commit,
                    observerTreeSha256=request['observerTreeSha256'], artifactSha256=artifact,
                    servingCommit=data['servingCommit'])
    encode = host.owner.encode

    def invoke(mode):
        result = run(lock, '/usr/bin/node', HERE / 'erp-blue-green-preview.mjs', mode, ROOT,
                     ENV_FILE, manifest, artifact, digest, stdout=subprocess.PIPE,
                     env=ENV, check=True, timeout=300)
        row = json.loads(result.stdout)
        require(row['releaseAdmission'] is False)
        return row

    def direct():
        require(not os.path.lexists(EDGE) and not os.path.lexists(policy))
        checked = release.check_direct(request['arm'])
        require(checked['commit'] == data['servingCommit'] and checked['backend'] == data['servingBackend']
                and checked['frontend'] == data['servingFrontend'] and checked['postgres'] == data['recoveryPostgres'])
        prior, directory, pid, status = observe(host, lock)
        require(status == 'ARMED' and host.pin_digest(prior) == request['arm']
                and prior['activeSha256'] == request['active']
                and prior['release']['heldBuyerSms'] == dict(count=3, sha256=request['heldSha256'])
                and installed.observe(False) == (prior, directory, pid))
        return prior

    def owned():
        lock.check()
        host.trusted(active)
        require(active.read_bytes() == encode(dict(review=digest)))

    def close():
        owned()
        host.trusted(archive, True)
        require(not os.path.lexists(archive / 'complete.json'))
        prior = reviewed(host, archive / 'prior.json', request['arm'])
        require(prior['activeSha256'] == request['active'])
        if os.path.lexists(policy):
            host.trusted(policy)
            require(policy.read_bytes() == encode(evidence))
        if os.path.lexists(EDGE):
            host.trusted(EDGE, True)
            require(not os.path.lexists(saved) and set(os.listdir(EDGE)) <= {'preview-carriers'})
            folder = EDGE / 'preview-carriers'
            if os.path.lexists(folder):
                host.trusted(folder, True)
                # A partial is never authority. Preserve it in this run's
                # archive before the normal owner checks and birth readback.
                for part in folder.glob('*.partial'):
                    host.trusted(part)
                    require(re.fullmatch(r'(?:frontend-green\.json|[a-f0-9]{64}\.(?:artifact|birth\.json))\.partial',
                                         part.name) and part.stat().st_size <= 65536)
                    target = archive / part.name
                    require(not os.path.lexists(target) and not os.path.lexists(part.with_suffix('')))
                    os.rename(part, target)
                    host.sync(archive)
                    host.sync(folder)
                owner = folder / 'frontend-green.json'
                if os.path.lexists(owner):
                    host.trusted(owner)
                    intent = json.loads(owner.read_bytes())
                    require(intent['spec']['pin'] == artifact and intent['spec']['image'] == request['image'])
                    require(invoke('private-close')['closed'] == intent['nonce'])
                files = set(os.listdir(folder))
                if files:
                    nonces = {name.split('.')[0] for name in files}
                    require(len(nonces) == 1)
                    nonce, = nonces
                    require(re.fullmatch(HASH, nonce) and files <= {nonce + suffix for suffix in
                            ('.artifact', '.birth.json', '.closed.json')})
                    for name in files:
                        host.trusted(folder / name)
                    require(host.file_digest(folder / (nonce + '.artifact')) == artifact)
                    if len(files) > 1:
                        require(json.loads((folder / (nonce + '.closed.json')).read_bytes())['spec']['pin'] == artifact)
            remaining = run(lock, '/usr/bin/docker', '--host=unix:///var/run/docker.sock', 'ps', '-aq',
                            '--filter', 'label=com.docker.compose.project=sabalanerp',
                            '--filter', 'label=com.docker.compose.service=frontend-green',
                            stdout=subprocess.PIPE, timeout=20, check=True, env=ENV)
            require(not remaining.stdout.strip())
            os.rename(EDGE, saved)
            host.sync(STATE)
        if os.path.lexists(policy):
            require(os.path.lexists(saved) and policy.read_bytes() == encode(evidence))
            retired = archive / 'retired-policy.json'
            require(not os.path.lexists(retired))
            os.rename(policy, retired)
            host.sync(archive)
            host.sync(RUNTIME)
        require(direct() == prior)
        owned()
        exclusive(host, archive / 'closed.json', encode(prior))
        require(not os.path.lexists(archive / 'owner.json'))
        os.rename(active, archive / 'owner.json')
        host.sync(archive)
        host.sync(BASE)

    if action == 'private-close':
        return close()
    require(action == 'private-pair' and type(request['expires']) is int
            and time.time() < request['expires'] <= time.time() + 1800)
    require(not os.path.lexists(active) and not os.path.lexists(saved) and not os.path.lexists(archive))
    # Reserve both hosts in plan mode before adding even the temporary
    # read-only carrier. No cleanup or release admission follows this receipt.
    receipts = run(lock, '/bin/sh', HERE / 'storage-preflight.sh', ENV_FILE, ROOT, CHECKOUT,
                   '0', '0', 'docker-compose.prod.yml', stdout=subprocess.PIPE, timeout=180, check=True,
                   env=dict(ENV, DEPLOYMENT_APPLICATION_TOPOLOGY='erp-only',
                            DEPLOYMENT_STORAGE_STAGE='native-backup'))
    budget = run(lock, '/usr/bin/python3', '-IB', HERE / 'erp_release_budget.py',
                 '--readbacks', '1', '--retained-read-bytes', '0', input=receipts.stdout,
                 stdout=subprocess.PIPE, check=True, timeout=30, env=ENV)
    require(json.loads(budget.stdout)['decision'] == 'within-plan')
    prior = direct()
    archive.mkdir(mode=0o700)
    host.sync(BASE)
    exclusive(host, archive / 'prior.json', encode(prior))
    pending = archive / 'opening.json'
    exclusive(host, pending, encode(dict(review=digest)))
    require(not os.path.lexists(active))
    os.rename(pending, active)
    host.sync(BASE)
    host.sync(archive)
    try:
        owned()
        require(time.time() < request['expires'])
        exclusive(host, archive / 'capacity.json', budget.stdout)
        preview = invoke('private-first')
        observed = preview['recovery']
        require(observed['artifactSha256'] == artifact and observed['image'] == request['image']
                and observed['commit'] == request['candidate'] and preview['publicationSha256'] is None)
        exclusive(host, archive / 'preview.json', encode(preview))
        require(not os.path.lexists(policy) and host.private_observer_tree(stage) == request['observerTreeSha256'])
        owned()
        require(time.time() < request['expires'])
        pending_policy = archive / 'pending-policy.json'
        exclusive(host, pending_policy, encode(evidence))
        require(not os.path.lexists(policy))
        os.rename(pending_policy, policy)
        host.sync(archive)
        host.sync(RUNTIME)
        expected = dict(prior, release=dict(prior['release'], privateGreen=observed,
                        host={**prior['release']['host'], 'private-green.json': host.file_digest(policy)}))
        pin, directory, pid, status = observe(host, lock)
        require(pin == expected and status == 'READY_UNARMED'
                and installed.observe(False) == (pin, directory, pid))
        file = host.authority_file(STATE, pin)
        require(file == installed.authority_file(STATE, pin) and file != host.authority_file(STATE, prior))
        owned()
        require(time.time() < request['expires'])
        installed.publish(file, pin)
        require(observe(host, lock) == (pin, directory, pid, 'ARMED')
                and installed.observe(False) == (pin, directory, pid))
        exclusive(host, archive / 'armed.json', encode(pin))
    finally:
        close()
    require(time.time() < request['expires'])
    exclusive(host, archive / 'complete.json', encode(dict(
        format='sabalan-first-private-completed/v1', arm=request['arm'], artifact=artifact,
        preview=host.file_digest(archive / 'preview.json'), privateArm=host.pin_digest(pin),
        returned=host.file_digest(archive / 'closed.json'), productionAdmission=False)))


def _return_before_stage(bind_rollback):
    # This never returns success to the launcher. Only the original checkpoint
    # owner can provide both one-shot continuations under the same holder.
    try:
        recover = bind_rollback()
    except Exception:
        raise SystemExit(75) from None
    try:
        publish_restored = recover()
        phase, _, _ = publish_restored()
        require(phase == 'ROLLED_BACK')
    except Exception:
        raise SystemExit(76) from None
    raise SystemExit(77) from None


def _supervise_sms(operator_commit, operation, target, manifest_digest, registry_digest,
                   maintenance, comparison, installation_approval):
    """Private systemd entry, called only by the reviewed workstation bootstrap."""
    import fcntl
    from erp_native_release import RELEASE, observer
    from erp_sms_acquire import _acquire_sms_release
    from erp_sms_installation import _reviewed_inputs
    from erp_sms_owner_sources import _check_sms_owner_sources
    from erp_sms_source_peer import _systemd_owner
    from native_advisory import InheritedHost

    require(sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode
            and sys.pycache_prefix == '/dev/null' and sys.argv == ['-c','check']
            and Path.cwd() == ROOT and os.getppid() == 1 and os.geteuid() == os.getegid() == 0
            and re.fullmatch('[a-f0-9]{40}', operator_commit) and CHECKOUT == BASE / ('operator-' + operator_commit)
            and re.fullmatch(RELEASE, operation) and re.fullmatch('[a-f0-9]{40}', target)
            and all(re.fullmatch(HASH, h) for h in (manifest_digest, registry_digest, maintenance,
                                                    comparison, installation_approval)))
    scope = (operator_commit, operation, target, manifest_digest, registry_digest,
             maintenance, comparison, installation_approval)
    unit = 'sabalan-erp-' + hashlib.sha256(json.dumps(scope, separators=(',', ':')).encode('ascii')).hexdigest() + '.service'
    require(Path('/proc/self/cgroup').read_bytes() == ('0::/system.slice/' + unit + '\n').encode('ascii'))
    os.umask(0o077)
    os.environ.clear()
    os.environ.update(ENV)
    host = observer()
    path = STATE / 'deployment.lock'
    host.trusted(path)
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC)
    if fd != 9:
        try:
            try:
                os.fstat(9)
            except OSError as error:
                import errno
                require(error.errno == errno.EBADF)
            else:
                raise RuntimeError('ERP_SMS_OWNER_FD_BUSY')
            os.dup2(fd, 9, inheritable=False)
        finally:
            os.close(fd)
    try:
        fcntl.flock(9, fcntl.LOCK_NB | fcntl.LOCK_EX)
        lock = InheritedHost()
        owner = _systemd_owner(os.getpid())
        plan, fleet = _reviewed_inputs(host, maintenance, comparison)
        require(plan['applicationCommit'] == target and plan['operations']['registryReceipt']['sha256'] == registry_digest)
        files = plan['operations']['files']

        def reviewed_inputs():
            lock.check()
            require(_systemd_owner(os.getpid()) == owner
                    and _reviewed_inputs(host, maintenance, comparison) == (plan, fleet))
            _check_sms_owner_sources(operations=plan['operations'], operator_commit=operator_commit)
            for name, digest in files.items():
                if not name.startswith(('deploy/', 'scripts/', 'backend/scripts/')):
                    continue
                require(re.fullmatch(r'[A-Za-z0-9_.@-]+(?:/[A-Za-z0-9_.@-]+)*', name)
                        and not {'.', '..'}.intersection(name.split('/')) and re.fullmatch(HASH, digest))
                item = CHECKOUT / name
                host.trusted(item)
                info = item.lstat()
                require(item.resolve(strict=True) == item and stat.S_ISREG(info.st_mode)
                        and info.st_uid == 0 and not info.st_mode & 0o022 and host.file_digest(item) == digest)
            lock.check()

        reviewed_inputs()
        # Native maintenance must forecast both hosts. Never request cleanup
        # or count hypothetical reclamation against the live reserve.
        command = ['/bin/sh', HERE / 'storage-preflight.sh', ENV_FILE, ROOT, CHECKOUT,
                   '0', '0', 'docker-compose.prod.yml', plan['images']['backend']['image'],
                   plan['images']['frontend']['image'], '']
        result = subprocess.run(command, cwd=ROOT, pass_fds=(9,), check=True, timeout=300,
            stdin=subprocess.DEVNULL, capture_output=True,
            env=dict(ENV, DEPLOYMENT_APPLICATION_TOPOLOGY='erp-only', DEPLOYMENT_STORAGE_STAGE='native-erp-checkpoint'))
        prerequisites, local, independent = map(json.loads, result.stdout.splitlines())
        require(prerequisites == dict(format='sabalan-host-backup-retention-prerequisites/v1',
                                      inspected=True, sshStarted=False, mutation=False))
        require(local['mode'] == 'plan' and local['stage'] == 'maintenance' and local['project'] == 'sabalanerp'
                and local['sufficient'] is True and independent['mode'] == 'forecast'
                and independent['sufficient'] is True and independent['requiredBytes'] == local['remoteRequiredBytes'])
        reviewed_inputs()
        with _acquire_sms_release(lock=lock, operation=operation, maintenance=maintenance,
                comparison=comparison, operator_commit=operator_commit, registry_digest=registry_digest,
                manifest_digest=manifest_digest, installation_approval=installation_approval) as release:
            acquired, _, _, _, _, guard, block_traffic = release
            require(acquired['targetCommit'] == target and acquired['deploymentId'] == operation)
            guard()
            blocked, drain_readers = block_traffic()
            require(blocked['phase'] == 'TRAFFIC_BLOCKED')
            stop_and_checkpoint = drain_readers()
            remote, window, begin_installation = stop_and_checkpoint()
            require(remote['phase'] == 'REMOTE_CHECKPOINT_VERIFIED' and time.monotonic() < window[0])
            current, migrate_and_retain, bind_rollback = begin_installation()
            require(current['phase'] == 'MUTATION_STARTED')
            try:
                _, _, _, advance_release = migrate_and_retain()
                passed, _, _, publish = advance_release()
                require(passed['phase'] == 'GATES_PASSED' and time.monotonic() < window[0])
            except Exception:
                _return_before_stage(bind_rollback)
            # Never enter the rollback branch after a publication attempt.
            publish()
            guard()
        require(_systemd_owner(os.getpid()) == owner)
    except BaseException as failure:
        # Keep the unit streams closed. Only code locations are diagnostic,
        # never messages, frame values, process arguments or source lines.
        try:
            require(lock.check() and _systemd_owner(os.getpid()) == owner)
            trace, seen = [], set()
            error = failure
            while error is not None and id(error) not in seen and len(seen) < 12:
                seen.add(id(error))
                frame = error.__traceback__
                while frame is not None and len(trace) < 64:
                    file = Path(frame.tb_frame.f_code.co_filename)
                    if file.parent == HERE and re.fullmatch(r'[a-z0-9_-]+[.]py', file.name):
                        trace.append([file.name, frame.tb_lineno])
                    frame = frame.tb_next
                error = error.__cause__ or error.__context__
            exclusive(host, BASE / ('hold-' + operation + '.json'),
                      host.owner.encode(dict(operator=operator_commit, operation=operation, trace=trace)))
        except Exception:
            pass  # Preserve the original failure and its terminal code.
        raise
    finally:
        os.close(9)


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
    if action in ('review-api', 'api-readiness'):
        return private_api_review(host, lock, digest, readiness=action == 'api-readiness')
    if action in ('private-pair', 'private-close'):
        return first_private(host, lock, action, digest)
    if action == 'adopt':
        return adopt(host, lock, digest)
    request = reviewed(host, BASE / ('release-' + digest + '.json'), digest)
    fields = {'format', 'refresh', 'maintenancePlanFile', 'heldSha256'}
    if request['format'] == 'sabalan-erp-release/v2':
        require(set(request) == fields | {'automaticReturn'}
                and request['automaticReturn'] == 'protected-observe-3x10s/v1')
    else:
        require(action != 'release' and set(request) == fields
                and request['format'] == 'sabalan-erp-release/v1')
    review = request['refresh']
    plan = reviewed(host, BASE / ('refresh-' + review + '.json'), review)
    commit = plan['operations']
    stage = checked_modules(host, commit, plan['treeSha256'])
    candidate = plan.get('candidate', commit)
    require(re.fullmatch('[a-f0-9]{40}',candidate))
    require(('candidate' in plan)==(plan['format']=='sabalan-erp-edge-refresh-review/v2'))
    qualification = EDGE / 'qualifications' / (candidate + '.json')
    decision = reviewed(host, qualification, plan['qualification'])
    artifact = reviewed(host, Path(str(qualification) + '.artifact'), plan['manifest'])
    require(decision['candidateCommit'] == artifact['commit'] == candidate)
    require(decision['artifactManifestSha256'] == plan['manifest'] and decision['slotService'] in host.BROWSER_SERVICES)
    source_route = checked_source(commit, decision, plan.get('candidate'))
    run(lock, '/usr/bin/node', CHECKOUT / 'scripts/deployment-storage.mjs', '--engine-idle', ROOT,
        env=ENV, check=True)
    archive = BASE / ('operation-' + digest)
    anchor = archive / 'prior.json'
    refresh_exit = None
    if not os.path.lexists(anchor):
        require(action == 'release')
        policy = host.edge_policy()
        split_rotation = 'candidate' in plan and host.rotating(policy)
        if 'candidate' in plan:
            require(source_route == ('paired-ui-qualification' if split_rotation else 'same-runtime-first-pair'))
        require(refresh.review(review, rotation=policy if split_rotation else None)[0] == plan)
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
        require(host.edge_policy() == policy)
        if host.rotating(policy):
            successor = rotation_policy(host, policy, plan, policy['mounted'], prior, source_route, decision)
        else:
            require(policy['format'] == 'sabalan-erp-edge-recovery/v1' and
                    source_route in ('versioned-api-qualification', 'same-runtime-first-pair'))
            successor = successor_policy(policy, plan, commit)
        rotation_approval(host, successor)
        archive.mkdir(mode=0o700, exist_ok=True)
        host.trusted(archive, True)
        host.sync(BASE)
        exclusive(host, archive / 'erp-edge.json', (RUNTIME / 'erp-edge.json').read_bytes())
        exclusive(host, anchor, host.owner.encode(prior))
        if not host.rotating(policy):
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
    followup = host.rotating(original)
    if followup:
        stage = BASE / original['observer'] / 'deploy/scripts'
        require(host.private_observer_tree(stage.parents[1]) == plan['treeSha256'])
        require(host.file_digest(stage / 'erp_sms_return.py') == host.file_digest(HERE / 'erp_sms_return.py'))
        policy = rotation_policy(host, original, plan, mounted, prior, source_route, decision)
    else:
        require('candidate' not in plan or source_route == 'same-runtime-first-pair')
        policy = successor_policy(original, plan, mounted)
    if not followup and mounted != commit:
        require(history == [plan['head']] and action in ('release', 'rearm'))
        # A failed refresh can restore the original mount. Keep the old bundle.
        require(host.edge_policy() == original)
        arm(host, lock, plan['head'], previous=prior)
        print('PREDECESSOR_RETAINED', flush=True)
        require(action == 'rearm')
        return
    if action in ('release', 'rearm'):
        host = install(host, prior, policy, stage, archive)
        if not followup:
            preserve_holds(host, lock, prior, request['heldSha256'], mounted)
    require(host.edge_policy() == policy)
    if action == 'retire':
        latest = max((EDGE/'publications').glob('published-*.json'))
        require(host.file_digest(latest) == expected)
        if json.loads(latest.read_bytes())['format'] != 'sabalan-browser-publication/erp-retirement-v1':
            arm(host, lock, expected, verify_only=True)
    elif action != 'return' or len(history) == 3:
        arm(host, lock, history[-1], verify_only=action == 'observe')
    else:
        verify_return(host, lock, expected, artifact, history)
    require(refresh_exit in (None, 0))
    if action != 'rearm':
        require(checked_source(commit, decision, plan.get('candidate')) == source_route)
        route(host, lock, action, expected, plan, qualification, artifact, decision, stage)
    lock.check()


def main():
    require(os.getuid() == os.getgid() == 0)
    os.umask(0o077)
    worker = sys.argv[1:2] == ['check']
    action, digest, *args = sys.argv[2 if worker else 1:]
    require(re.fullmatch(HASH, digest) and action in ('api-readiness', 'review-api', 'private-pair', 'private-close', 'adopt', 'release', 'observe', 'return', 'rearm', 'retire'))
    require(len(args) == (1 if action in ('return', 'observe', 'retire') else 0))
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
