"""Private native preparation under the original lock, never an admission CLI."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

from erp_native_release import RELEASE, observer, rollback_image
from erp_release_operator import BASE, ENV_FILE, ROOT, require
from erp_sms_checkpoint_control import _drained_command
from erp_sms_checkpoint_owner import _configuration_cut, _render_checkpoint
from erp_sms_installation import _pin_sms_roles, _reviewed_inputs, armed_hold
from erp_sms_lease import _unique
from erp_sms_owner_sources import _check_sms_owner_sources
from erp_sms_plan import _check_enrolled_observer, _refresh_review, inspect_plan
from erp_sms_prepared_readback import _prepared_readback
from erp_sms_saved_plan import _sms_saved_plan
from erp_sms_stop_inventory import _stop_inventory
from native_advisory import InheritedHost
import native_postgres as pg
import native_postgres_transport as transport
from native_provision import _write
from native_source import _docker


def _previous(pin, identity):
    worker = pin['fleet']['backend']
    inspected = _docker('inspect', '--type=container', worker['container'])
    item, = json.loads(inspected)
    require(item['Id'] == worker['container'] and item['State']['Running'] is True
            and item['Image'] == worker['image'] and item['Name'] == '/sabalanerp-backend-1')
    capture = Path(__file__).parents[2] / 'scripts/performance-deployment-environment.mjs'
    proc = subprocess.run(['/usr/bin/node', capture, 'capture'], input=inspected, cwd=ROOT, capture_output=True,
                          timeout=15, env=dict(PATH='/usr/bin:/bin', LC_ALL='C'))
    require(proc.returncode == 0 and not proc.stderr and 0 < len(proc.stdout) <= 16384)
    previous = json.loads(proc.stdout, object_pairs_hook=_unique)
    require(previous['PERFORMANCE_RELEASE_COMMIT'] == pin['release']['commit']
            and previous['DEPLOYMENT_RELEASE_ID'] == pin['release']['release']
            and previous['DEPLOYMENT_APPLICATION_TOPOLOGY'] == 'erp-only')
    images = {role: pin['fleet'][role]['image'] for role in ('backend', 'frontend', 'nginx')}
    for role in ('backend', 'frontend'):
        require(images[role] == previous['PERFORMANCE_RELEASE_' + role.upper() + '_IMAGE'])
    images['postgres'] = rollback_image(pin['release'], identity)
    return previous, images


def _prepare_sms_release(*, lock, operation, maintenance, comparison, operator_commit, registry_digest,
                         manifest_digest, installation_approval):
    """Only after storage, independent owner, rollback and installation preflight.
    Retain FD9 throughout. Never retry a partial binding, role pin or session.
    """
    require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
            and os.geteuid() == os.getegid() == 0 and re.fullmatch(RELEASE, operation)
            and all(re.fullmatch('[a-f0-9]{64}', h) for h in (maintenance, comparison, registry_digest, manifest_digest)))
    host, held, pid = observer(), lock.check(), os.getpid()
    reports = ROOT / 'reports/deploy'
    name = 'maintenance-images-' + operation + '.json'
    record = reports / name
    coordinated = Path('/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data') / name
    plan, fleet = _reviewed_inputs(host, maintenance, comparison)
    raw = (BASE / ('review-maintenance-' + maintenance + '.json')).read_bytes()
    require(hashlib.sha256(raw).hexdigest() == maintenance and plan['uploadPolicy'] == 'no-malware-scan')
    files = (ENV_FILE, ROOT / 'docker-compose.prod.yml')
    digests = [host.file_digest(p) for p in files]

    def check():
        require(pid == os.getpid() and lock.check() == held and digests == [host.file_digest(p) for p in files])
        _check_sms_owner_sources(operations=plan['operations'], operator_commit=operator_commit)
        require(_reviewed_inputs(host, maintenance, comparison) == (plan, fleet))

    def idle():
        check()
        host.trusted(reports, True)
        host.trusted(coordinated.parent, True)
        for file in (reports / 'active-deployment-session.json', reports / 'active-deployment.jsonl',
                     reports / (operation + '.journal.jsonl'), coordinated, record):
            require(not os.path.lexists(file))

    idle()
    _check_enrolled_observer()
    prediction = inspect_plan(maintenance, comparison)
    require(prediction['candidate'] == plan['applicationCommit'] and prediction['before'] == 558
            and prediction['after'] == 560 and prediction['productionAdmission'] is False)
    first = armed_hold(host, lock, fleet['previousBackendImage'])[0]
    database = pg.verify()
    before_stop = _stop_inventory(lock=lock, operation=operation, identity=database, pin=first)
    previous, rollback = _previous(first, database)
    from erp_sms_drain import _retired_postgres
    retired = _retired_postgres(rollback['postgres'])

    def check_retired():
        require(lock.check() == held and _retired_postgres(rollback['postgres']) == retired)
    project = _docker('ps', '-aq', '--no-trunc', '--filter',
                      'label=com.docker.compose.project=sabalanerp').decode('ascii').splitlines()
    expected_ids = [item['container'] for item in first['fleet'].values()] + [retired[0]]
    require(len(set(expected_ids)) == 7 and sorted(project) == sorted(expected_ids))
    check_retired()

    owner, = [line.partition('=')[2] for line in ENV_FILE.read_text().splitlines()
              if line.startswith('DEPLOYMENT_OWNER=')]
    require(owner and owner == owner.strip())
    expected = dict(deploymentId=operation, releaseId=operation[7:], targetCommit=plan['applicationCommit'],
                    phase='PREFLIGHT', owner=owner, controlImage=plan['images']['backend']['image'],
                    previousApplicationTopology='erp-only', targetApplicationTopology='erp-only',
                    bootstrap=False, clamavOperation='repair', rollbackReleaseSet=rollback,
                    rollbackPerformanceEnvironment=previous)
    config = dict(lock=lock, session=expected, plan_raw=raw, maintenance=maintenance, mode='legacy')
    _configuration_cut(**config, action='status')
    _configuration_cut(**config, action='installation-preflight', approval=installation_approval)
    idle()
    binding, pair = _refresh_review(operator_commit=operator_commit, registry_digest=registry_digest,
                                    manifest_digest=manifest_digest, prior_plan=maintenance,
                                    prior_fleet=comparison, recheck_only=True)
    require(pair == {role: rollback[role] for role in ('backend', 'frontend')})
    idle()
    graph = transport.render_graph(ENV_FILE, database, ROOT)
    pin, identity, qualification, recheck = _pin_sms_roles(
        lock=lock, operation=operation, maintenance=maintenance, comparison=comparison,
        operator_commit=operator_commit, graph=graph, backend=first['fleet']['backend']['container'])
    require(pin == first and identity == database)
    expected.update(maintenanceImages=binding, customerChequeQualification=json.loads(qualification))
    image, = json.loads(_docker('image', 'inspect', expected['controlImage']))
    argv, env = _drained_command(session=expected, identity=identity, graph=graph, image_inspect=image, action='prepare')
    try:
        _render_checkpoint(argv, env, graph, identity)
        require(transport.verify_control_graph(operation, graph, pin['fleet']['backend']['container'])
                == transport.verify_original_roles(identity, graph, pin['release']['operation']))
        require(_previous(pin, identity) == (previous, rollback)
                and armed_hold(host, lock, fleet['previousBackendImage'])[0] == pin)
        _configuration_cut(**config, action='status')
        idle()
        check_retired()
        saved = dict(format='sabalan-maintenance-image-record/v1', binding=binding,
                     planRawBase64=base64.b64encode(raw).decode('ascii'))
        _write(record, (json.dumps(saved, separators=(',', ':'), ensure_ascii=False) + '\n').encode(), 0o400)
        check()
        # stdout includes the fresh lease token. Use only the private files.
        child = subprocess.run(argv, cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
        require(child.returncode == 0)
    finally:
        env.clear()
    check()
    session = _prepared_readback(lock=lock, expected=expected)
    require(_sms_saved_plan(lock=lock, session=session, operator_commit=operator_commit, phase='PREFLIGHT') == raw)
    check()
    check_retired()
    return session, identity, pin, recheck, before_stop, check_retired
