"""Read-only admission checks following a protected Engine start, in either direction."""
import hashlib
import json

from docker_engine_controller import Blocked, require
import native_checkpoint as archive
from native_engine_checkpoint import GATES, NativeEngineCheckpoint
import native_engine_fleet as fleet
from native_engine_packages import OLD, NEW
import native_postgres_transport as transport
import native_source


def verify_stopped_release(site, version):
    """Compare the stopped fleet and serving database under the original runtime lock."""
    site._guard()
    drain, original = site.drain, site.original
    masks, service = drain.masks, drain.service
    require(version in (NEW, OLD) and drain.original is original
            and masks.journal.operation == original.operation
            and masks.version == (OLD if version == NEW else None)
            and drain.step == (3 if version == NEW else 5)
            and not masks.created and masks._start_fd is None
            and masks.prefix[-1]['phase'] == ('PACKAGES_FORWARD_VERIFIED' if version == NEW
                else 'restore-compatible-cold-state-and-configuration'))
    rows = masks._guard()
    require(rows == masks.prefix and service.stopped is None
            and service.engine_id == original.engine_id and service.containers == original.containers
            and service._fleet(version) == service.original == drain.stopped)
    serving = original.pin['release']
    root = fleet.STATE.parent
    graph = transport.render_graph(root / 'deploy/.env.prod', original.postgres, root)
    inspected = json.loads(native_source._docker('inspect', '--type=container', *service.ids))
    services = {}
    for item in inspected:
        labels = item['Config']['Labels']
        role = labels['com.docker.compose.service']
        require(role not in services and labels['com.docker.compose.project'] == 'sabalanerp'
                and (item['Id'], item['Image']) == original.containers[role]
                and item['Mounts'] == original.snapshot[0][role][4])
        services[role] = item
    require(len(services) == 6 and services.keys() == original.containers.keys())
    backend = services['backend']
    pairs = backend['Config']['Env']
    env = dict(pair.split('=', 1) for pair in pairs)
    require(len(env) == len(pairs) and env['APP_COMMIT'] == original.commit == serving['commit']
            and env['DEPLOYMENT_RELEASE_ID'] == serving['release']
            and backend['HostConfig']['GroupAdd'] == [str(original.postgres['socketGid'])])
    transport.verify_original_roles(original.postgres, graph, serving['operation'], running=backend)
    site._guard()
    gate = site.checkpoint
    step = 3 if version == NEW else 4
    require(type(gate) is NativeEngineCheckpoint and gate.drain is drain and gate.fleet is original
            and gate.lease is site.lease and gate.step == step and rows[:len(gate.prefix)] == gate.prefix)
    phase = GATES[step-1]
    recorded = rows[len(gate.prefix)]
    evidence = archive._canonical([gate.prefix, phase, gate.row, gate.witness])
    require(recorded['phase'] == phase and recorded['sha256'] == gate.digest == hashlib.sha256(evidence).hexdigest())
    checkpoint = hashlib.sha256(gate.row.encode()).hexdigest()
    require(fleet._database(original.binding, original.operation, original.release, original.commit,
                            serving, checkpoint_sha256=checkpoint) == original.report)
    require(service._fleet(version) == drain.stopped and masks._guard() == rows)
    site._guard()


def unchanged_release(site, version):
    try:
        verify_stopped_release(site, version)
    except Exception:
        raise Blocked('Stopped release unproven') from None
    # The ordinary backend needs the drain's exclusive FD9 and may start workers.
    # A deployment control container cannot stand in for the original backend.
    # Require a guarded ownership handoff, live guardian and mount checks and a
    # fresh complete gate report before admitting either direction. The serving
    # report only proves continuity of the previous release.
    raise Blocked('Protected worker handoff and live release gates unavailable')
