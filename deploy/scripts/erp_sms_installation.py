"""Private preparation of the existing buyer incident receipt for native Maintenance.

Run under the inherited deployment lock before draining the armed fleet. No
grant, delivery, service control or deployment transition is authorized here.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from erp_release_operator import BASE, HASH, ROOT, STATE, observe, require, reviewed
from erp_native_checkpoint import check_serving_catalog
from erp_native_release import observer
from native_advisory import InheritedHost
from native_provision import _write
import native_postgres as pg


def hold_copy(host, receipt_digest, expected):
    """Reuse only an intact, single-link copy, never chmod the active receipt."""
    require(re.fullmatch(HASH, receipt_digest) and 0 < len(expected) <= 16384
            and hashlib.sha256(expected).hexdigest() == receipt_digest)
    target = BASE / ('sms-hold-' + receipt_digest + '.json')
    if not os.path.lexists(target):
        _write(target, expected, 0o400)
    host.trusted(target)
    pg.owned(target, stat.S_ISREG, 0o400)
    require(host.owner.read_state(target)[1] == expected)
    return target


def armed_hold(host, lock, expected_worker):
    """The host observer authenticates the live DB hold against the original review."""
    pin, directory, pid, status = observe(host, lock)
    release = pin['release']
    require(status == 'ARMED' and 'erpEdge' in release and 'native' in release
            and pin['fleet']['backend']['image'] == expected_worker
            and re.fullmatch(r'deploy-[a-zA-Z0-9_-]{1,43}', release['operation']))
    source = host.sms_path(STATE, release)
    if 'accountingReturn' in release:
        operation = release['accountingReturn']
        require(re.fullmatch(r'deploy-[a-zA-Z0-9_-]{1,43}', operation))
        source = STATE / ('buyer-sms-hold-' + operation + '.json')
    host.trusted(source)
    receipt, raw = host.owner.read_state(source)
    digest = release['buyerSmsReviewSha256']
    require(hashlib.sha256(raw).hexdigest() == digest
            and receipt['format'] == 'sabalan-buyer-sms-hold/v1'
            and receipt['operation'] == 'deploy-' + receipt['release']
            and re.fullmatch(r'[a-zA-Z0-9_-]{1,43}', receipt['release'])
            and receipt['backendImage'] == expected_worker
            and receipt['system'] == release['system'] and receipt['oid'] == release['oid']
            and receipt['unknownExcludedFromWorkerAndDirectSend'] is True
            and receipt['preserveForReconciliation'] is True
            and receipt['heldBuyerSms'] == release['heldBuyerSms']
            and receipt['heldBuyerSms']['count'] == 3
            and re.fullmatch(HASH, receipt['heldBuyerSms']['sha256']))
    lock.check()
    return pin, directory, pid, digest, raw


def _reviewed_inputs(host, maintenance, comparison):
    plan = reviewed(host, BASE / ('review-maintenance-' + maintenance + '.json'),
                    maintenance, maximum=8 * 1024**2)
    fleet = reviewed(host, BASE / ('review-fleet-' + comparison + '.json'), comparison)
    require(plan['format'] == 'sabalan-maintenance-image-selection/v2'
            and plan['target'] == dict(composeFile='docker-compose.prod.yml', qaPlanSha256=None)
            and plan['inquirySourceCommit'] is None
            and fleet['format'] == 'sabalan-backend-sms-comparison/v1'
            and fleet['maintenanceSha256'] == maintenance
            and fleet['fleet']['candidate'] == plan['applicationCommit']
            and re.fullmatch('[a-f0-9]{40}', plan['applicationCommit'])
            and re.fullmatch('sha256:' + HASH, fleet['previousBackendImage'])
            and fleet['previousBackendImage'] != plan['images']['backend']['image'])
    return plan, fleet


def _pin_sms_roles(*, lock, operation, maintenance, comparison, operator_commit, graph, backend):
    """Pin the original roles before bootstrap, while the mixed fleet is armed.

    Only the original release owner supplies the exact protected Compose render.
    Never use a direct-only recovery pin or overwrite a prior operation.
    """
    import native_postgres_transport as transport
    from erp_native_release import RELEASE
    from erp_sms_owner_sources import _check_sms_owner_sources

    require(os.geteuid() == os.getegid() == 0 and Path.cwd() == ROOT
            and sys.path[0] == str(HERE) and re.fullmatch('[a-f0-9]{40}', operator_commit)
            and type(lock) is InheritedHost and re.fullmatch(RELEASE, operation)
            and all(re.fullmatch(HASH, h) for h in (maintenance, comparison, backend))
            and sys.flags.isolated and sys.dont_write_bytecode)
    held = lock.check()
    host = observer()

    def inputs():
        require(lock.check() == held and not os.path.lexists(ROOT / 'reports/deploy/active-deployment-session.json'))
        host.trusted(BASE, True)
        pg.owned(BASE, stat.S_ISDIR, 0o700)
        selected, fleet = _reviewed_inputs(host, maintenance, comparison)
        _check_sms_owner_sources(operations=selected['operations'], operator_commit=operator_commit)
        observation = armed_hold(host, lock, fleet['previousBackendImage'])
        pin, _, _, digest, raw = observation
        require(pin['fleet']['backend']['container'] == backend and pin['release']['operation'] != operation)
        copy = BASE / ('sms-hold-' + digest + '.json')
        host.trusted(copy)
        pg.owned(copy, stat.S_ISREG, 0o400)
        require(host.owner.read_state(copy)[1] == raw)
        identity = pg.verify()
        require(identity['database'] == 'sabalanerp' and identity['auth'] == 'scram'
                and identity['systemIdentifier'] == pin['release']['system']
                and identity['databaseOid'] == pin['release']['oid'])
        check_serving_catalog(identity)
        roles = transport.verify_control_graph(pin['release']['operation'], graph, backend)
        require(re.fullmatch(rb'[a-f0-9]{64}\n', roles) and lock.check() == held)
        return observation, identity, roles

    from erp_sms_promotion import _promotion_guard
    before = inputs()
    observation, identity, roles = before
    plan, _ = _reviewed_inputs(host, maintenance, comparison)
    _check_sms_owner_sources(operations=plan['operations'], operator_commit=operator_commit)
    qualification, recheck = _promotion_guard(lock=lock, identity=identity, pin=observation[0],
                                               deployment=operation, plan=plan)
    transport.verify_runtime_login(identity, graph)
    require(inputs() == before and lock.check() == held)
    _write(STATE / ('database-roles-' + operation + '.sha256'), roles, 0o400)
    require(transport.verify_original_roles(identity, graph, operation) == roles and lock.check() == held)
    return observation[0], identity, qualification, recheck


def prepare_hold(maintenance, comparison):
    require(os.geteuid() == os.getegid() == 0 and Path.cwd() == ROOT
            and re.fullmatch(HASH, maintenance) and re.fullmatch(HASH, comparison))
    lock = InheritedHost()
    host = observer()
    host.trusted(BASE, True)
    pg.owned(BASE, stat.S_ISDIR, 0o700)

    def inputs():
        lock.check()
        plan, fleet = _reviewed_inputs(host, maintenance, comparison)
        return plan['applicationCommit'], fleet['previousBackendImage']

    candidate, worker = inputs()
    observation = armed_hold(host, lock, worker)
    pin, _, _, receipt_digest, raw = observation
    identity = pg.verify()
    require(identity['database'] == 'sabalanerp' and identity['auth'] == 'scram'
            and identity['systemIdentifier'] == pin['release']['system']
            and identity['databaseOid'] == pin['release']['oid'])
    check_serving_catalog(identity)
    require(inputs() == (candidate, worker))
    target = hold_copy(host, receipt_digest, raw)
    require(armed_hold(host, lock, worker) == observation and identity == pg.verify()
            and inputs() == (candidate, worker))
    pg.owned(target, stat.S_ISREG, 0o400)
    require(host.owner.read_state(target)[1] == raw)
    lock.check()
    # Do not publish the receipt, deployment identifiers, or row digest.
    return dict(candidate=candidate, held=3, readOnlyCopyVerified=True, productionAdmission=False)


if __name__ == '__main__':
    os.umask(0o077)
    try:
        require(len(sys.argv) == 4 and sys.argv[1] == 'check')
        print(json.dumps(prepare_hold(*sys.argv[2:])))
    except Exception:
        sys.exit('NATIVE_SMS_HOLD_PREPARATION_UNPROVEN')
