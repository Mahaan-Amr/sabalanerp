"""Original checkpoint and one-shot preparation. No DDL or publication authority."""
import json
import subprocess
import time

from erp_native_release import observer
from erp_release_operator import ENV_FILE, ROOT, require
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_control import _drained_command
from erp_sms_checkpoint_marker import _checkpoint_marker
from erp_sms_checkpoint_owner import _configuration_cut, _owned_preparation, _render_checkpoint, _retain_checkpoint
from erp_sms_checkpoint_retention import _sms_checkpoint_retention
from erp_sms_heartbeat import _sms_heartbeat
from erp_sms_lease import _private, _read_sms_lease
from erp_sms_owner_sources import _check_sms_before_mutation
from erp_sms_phase_readback import _sms_phase_readback
from erp_sms_saved_plan import _sms_saved_plan
from native_checkpoint import _paths
from native_source import _docker
import native_postgres_transport as transport


def _finish_checkpoint(*, config, identity, pin, advisory_pid, operator_commit, retained, unchanged):
    lock, initial = config['lock'], config['session']
    unchanged()
    require(initial['phase'] == 'SERVICES_DRAINED')
    host = observer()
    operation = initial['deploymentId']
    coordination = _paths(operation, initial['releaseId'])[2]
    document, file_pin = _private(host, coordination, 0o600, 64 * 1024**2)
    metadata = document['canonicalMetadata']
    require(_same_json(metadata['rollbackReleaseSet'], initial['rollbackReleaseSet']))
    common = dict(lock=lock, identity=identity, pin=pin, advisory_pid=advisory_pid, operator_commit=operator_commit)

    def bind(current):
        phase = current['phase']
        unchanged()
        require(_same_json(current, dict(initial, phase=phase)))
        marker = _checkpoint_marker(lock=lock, session=current, pin=pin, phase=phase)
        guard, checkpoint, *facts = _read_sms_lease(lock, current, identity, advisory_pid, phase=phase)
        require(_same_json(checkpoint, metadata))

        def verify():
            unchanged()
            require(_sms_saved_plan(lock=lock, session=current, operator_commit=operator_commit,
                                    phase=phase) == config['plan_raw'])
            require(_private(host, coordination, 0o600, 64 * 1024**2)[1] == file_pin)
            if phase == 'MUTATION_STARTED':
                require(_sms_checkpoint_retention(lock=lock, session=current, stage='AFTER_CHECKPOINT') == after)
            else:
                require(_sms_checkpoint_retention(lock=lock, session=current) == retained)
            marker()
            guard()

        verify()
        return verify, facts

    def execute(current, action, receipt, verify, heartbeat=None):
        graph = transport.render_graph(ENV_FILE, identity, ROOT)
        roles = transport.verify_control_graph(operation, graph)
        require(transport.verify_original_roles(identity, graph, pin['release']['operation']) == roles)
        image, = json.loads(_docker('image', 'inspect', current['controlImage']))
        args, env = _drained_command(session=current, identity=identity, graph=graph, image_inspect=image,
                                     action=action, after_retention=action == 'begin-installation',
                                     retention_sha256=receipt['DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256'])
        try:
            require(all(env[key] == value for key, value in receipt.items()))
            _render_checkpoint(args, env, graph, identity)
            verify()
            if action == 'apply':
                require(receipt == _sms_checkpoint_retention(lock=lock, session=current, stage='AFTER_CHECKPOINT'))
                _owned_preparation(args, env, heartbeat, host=False, discard=True)
            else:
                # The control output contains the lease token.
                require(action in ('transition', 'heartbeat', 'begin-installation'))
                result = subprocess.run(args, cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
                require(result.returncode == 0)
        finally:
            env.clear()
        unchanged()

    current = initial
    verify, original = bind(initial)
    for target in ('LOCAL_CHECKPOINT_VERIFIED', 'REMOTE_CHECKPOINT_VERIFIED'):
        readback = _sms_phase_readback(lock=lock, session=current)
        execute(current, 'transition', retained, verify)
        current = dict(current, phase=target)
        verify, facts = bind(current)
        require(facts == original)
        execute(current, 'heartbeat', retained, verify)
        require(_same_json(current, readback()))
        verify()

    heartbeat = _sms_heartbeat(**common, session=current, plan_raw=config['plan_raw'])
    require(heartbeat() is True)
    after = _retain_checkpoint(lock=lock, session=current, identity=identity, pin=pin,
                               heartbeat=heartbeat, verify=verify)
    bound = _sms_heartbeat(**common, session=current, plan_raw=config['plan_raw'], after_retention=True)
    require(bound() is True)
    execute(current, 'apply', after, verify, bound)
    verify()
    require(bound() is True)
    _check_sms_before_mutation(**common, session=current, deadline=time.monotonic() + 900)
    _configuration_cut(**dict(config, session=current), action='verify')
    require(after == _sms_checkpoint_retention(lock=lock, session=current, stage='AFTER_CHECKPOINT'))
    verify()
    entered = False

    def begin(approval, deadline):
        nonlocal entered
        require(not entered and config['mode'] == 'legacy')
        entered = True
        from erp_sms_dispatch_guard import _public_maintenance
        held = lock.check()

        def guarded():
            verify()
            require(time.monotonic() < deadline and lock.check() == held and
                    after == _sms_checkpoint_retention(lock=lock, session=current, stage='AFTER_CHECKPOINT'))

        def prepare():
            guarded()
            _public_maintenance(lock, held)
            _configuration_cut(**dict(config, session=current), action='installation-prepare', approval=approval)
            guarded()

        guarded()
        require(bound() is True)
        _check_sms_before_mutation(**common, session=current, deadline=deadline)
        readback = _sms_phase_readback(lock=lock, session=current, prepare_installation=prepare)
        execute(current, 'begin-installation', after, guarded)
        target = dict(current, phase='MUTATION_STARTED')
        recheck, facts = bind(target)
        require(facts == original and time.monotonic() < deadline)
        renew = _sms_heartbeat(**common, session=target, plan_raw=config['plan_raw'], after_retention=True)
        require(renew() is True and _same_json(target, readback()))
        recheck()
        require(time.monotonic() < deadline)
        return target

    return current, begin
