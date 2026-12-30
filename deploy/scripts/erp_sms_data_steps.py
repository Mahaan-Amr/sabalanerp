"""Fixed ERP data-step arguments only. No shell evaluation, launch or admission."""
from copy import deepcopy
import hashlib
import json
import math
import os
from pathlib import Path
import time

from erp_release_operator import ENV_FILE, require
from erp_sms_checkpoint import _same_json
from erp_sms_lease import _unique
from erp_sms_owner_sources import _SOURCES
from erp_sms_saved_plan import _sms_saved_plan


# LF bytes from mkdir through the final output argument, including the
# referral branch. The whole script must also match plan.operations.
_BEGIN = b'mkdir -p "${DEPLOYMENT_REPORT_DIR_HOST}"\naudit_name='
_END = b'  --output="/app/deployment-reports/${evidence_apply_name}"\n'
_BLOCK_SHA256 = '19fd01f63483f2b484744365f1aaf732e19c69c057f3c650c20ed2cafa8ce300'


def _ordinary_data_scope():
    # The native SMS path owns no simultaneous cutover. Reject a combined
    # request before maintenance rather than skipping any conditional step.
    lines = ENV_FILE.read_text().splitlines()
    for key in ('SHIPMENT_STATEMENT_CUTOVER_REQUIRED', 'DEPLOYMENT_SEPIDAR_OPENING_EVIDENCE_DIR',
                'DEPLOYMENT_CUSTOMER_ALLOCATION_EVIDENCE_DIR'):
        values = [line.partition('=')[2] for line in lines if line.startswith(key + '=')]
        allowed = ('', 'false') if key == 'SHIPMENT_STATEMENT_CUTOVER_REQUIRED' else ('',)
        require(len(values) <= 1 and all(v in allowed for v in values) and os.environ.get(key, '') in allowed)


def _data_steps(*, lock, session, operator_commit, deadline, mutation_deadline_ms):
    """Yield (argv, report basename, referral basename, remaining_seconds).

    Bind once to the owner's original window. Advance only after success.
    Call remaining_seconds() immediately before launch. The owner retains
    all execution guards and handles referral only after verified rollback.
    """
    owner, held = os.getpid(), lock.check()
    original = deepcopy(session)
    require(lock.fd == 9 and 'erp_sms_data_steps.py' in _SOURCES
            and original['phase'] == 'MIGRATIONS_APPLIED'
            and original['previousApplicationTopology'] == original['targetApplicationTopology'] == 'erp-only'
            and type(deadline) in (float, int) and math.isfinite(deadline)
            and type(mutation_deadline_ms) is int and mutation_deadline_ms % 1000 == 0)

    def remaining_seconds():
        require(os.getpid() == owner and lock.check() == held and _same_json(session, original))
        # Never extend the original window on clock changes or round up.
        wall = mutation_deadline_ms // 1000 - time.time_ns() // 1_000_000_000
        monotonic = deadline - time.monotonic()
        require(0 < wall <= 900 and 0 < monotonic <= 900)
        seconds = min(wall, math.floor(monotonic))
        require(seconds > 0)
        return seconds

    remaining_seconds()
    _ordinary_data_scope()
    raw = _sms_saved_plan(lock=lock, session=original, operator_commit=operator_commit,
                          phase='MIGRATIONS_APPLIED')
    plan = json.loads(raw, object_pairs_hook=_unique)
    source = Path(__file__).with_name('deploy.sh').read_bytes()
    require(hashlib.sha256(source).hexdigest() == plan['operations']['files']['deploy/scripts/deploy.sh']
            and source.count(_BEGIN) == source.count(_END) == 1)
    start = source.index(_BEGIN)
    end = source.index(_END, start) + len(_END)
    require(source[start-1:start] == b'\n' and hashlib.sha256(source[start:end]).hexdigest() == _BLOCK_SHA256)

    steps = _fixed_steps(original)

    def ordered():
        for argv, report, on_failure in steps:
            remaining_seconds()
            yield argv, report, on_failure, remaining_seconds

    return ordered()


def _fixed_steps(original):
    suffix = '-' + original['deploymentId'] + '.json'
    graph = 'contract-product-graph' + suffix
    onboarding = 'hr-onboarding-retirement' + suffix
    dry = 'contract-financial-evidence-dry-run' + suffix
    referral = 'contract-financial-evidence-referrals' + suffix
    applied = 'contract-financial-evidence-apply' + suffix
    output = '--output=/app/deployment-reports/'
    reconcile = 'dist/scripts/reconcile-contract-financial-evidence.js'
    return (
        (('node', 'dist/scripts/dry-run-contract-product-graph-migration.js', output + graph), graph, None),
        (('node', 'dist/scripts/audit-hr-onboarding-task-retirement.js', output + onboarding), onboarding, None),
        (('node', 'dist/scripts/migrate-all-contract-product-graphs.js', '--apply', '--deployment-checkpoint'), None, None),
        (('node', reconcile, '--deployment-checkpoint', output + dry), dry, referral),
        (('node', reconcile, '--apply', '--deployment-checkpoint', output + applied), applied, None),
    )
