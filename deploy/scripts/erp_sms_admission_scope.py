"""Read the original protected scope from primary via administrative SSH before lease acquisition."""
import hashlib
import json
import re


def _sms_admission_scope(*, operator_commit, operation, manifest_raw, manifest_digest,
                         plan_raw, maintenance, binding, rollback, pin):
    """Project the static _compare_before_sms fields, excluding checkpoint_sha256.

    Borrow the selected qualified release.json and its workstation pin, the
    exact reviewed Maintenance bytes, _refresh_review(recheck_only=True)
    results and the original locked armed_hold observation. This comparison
    cannot establish provenance for an imported dictionary or a relay reply.
    """
    def require(ok):
        if not ok:
            raise ValueError('ERP_SMS_ADMISSION_SCOPE_HOLD')

    def unique(items):
        result = dict(items)
        require(len(items) == len(result))
        return result

    def canonical(value):
        return json.dumps(value, sort_keys=True, ensure_ascii=True,
                          separators=(',', ':'), allow_nan=False).encode('ascii')

    def document(raw, maximum, digest):
        require(type(raw) is bytes and 0 < len(raw) <= maximum
                and hashlib.sha256(raw).hexdigest() == digest)
        result = json.loads(raw.decode('utf-8'), object_pairs_hook=unique)
        require(type(result) is dict)
        return result

    try:
        sha = '[a-f0-9]{64}'
        commit = '[a-f0-9]{40}'
        image = 'sha256:' + sha
        require(re.fullmatch(commit, operator_commit)
                and re.fullmatch('deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release', operation)
                and re.fullmatch(sha, maintenance) and re.fullmatch(sha, manifest_digest))
        release = document(manifest_raw, 64 * 1024, manifest_digest)
        plan = document(plan_raw, 8 * 1024**2, maintenance)
        target = release['commit']
        require(release['format'] == 'sabalan-qualified-erp-artifacts/v1'
                and re.fullmatch(commit, target) and re.fullmatch(commit, release['tree'])
                and re.fullmatch(sha, release['sourceHash']) and re.fullmatch(sha, release['operations'])
                and plan['format'] == 'sabalan-maintenance-image-selection/v2'
                and plan['applicationCommit'] == target and plan['applicationTree'] == release['tree']
                and plan['applicationSourceHash'] == release['sourceHash']
                and plan['inquirySourceCommit'] is None and plan['uploadPolicy'] == 'no-malware-scan'
                and plan['target'] == dict(composeFile='docker-compose.prod.yml', qaPlanSha256=None))
        operations = plan['operations']
        require(operations['commit'] == operator_commit and re.fullmatch(commit, operations['tree'])
                and re.fullmatch(sha, operations['files']['deploy/scripts/deploy.sh'])
                and re.fullmatch(sha, operations['registryReceipt']['sha256']))
        # An application-only bundle can predate the selected operator.
        # A registry receipt frozen at build time pins the complete operations.
        if 'registryReceipt' in release:
            encoded = json.dumps(operations, ensure_ascii=False, allow_nan=False,
                                 separators=(',', ':')).encode('utf-8')
            require(canonical(operations['registryReceipt']) == canonical(release['registryReceipt'])
                    and hashlib.sha256(encoded).hexdigest() == release['operations'])

        # Match maintenanceImageBinding's content, excluding local archive paths.
        require(set(binding) == {'format', 'planSha256', 'contentSha256', 'content'}
                and binding['format'] == 'sabalan-maintenance-image-binding/v2'
                and binding['planSha256'] == maintenance)
        content = {key: plan[key] for key in ('applicationCommit', 'applicationTree',
                   'applicationSourceHash', 'inquirySourceCommit', 'imageStore', 'uploadPolicy', 'target')}
        require(set(plan) == set(content) | {'format', 'operations', 'images'}
                and set(plan['images']) == set(release['images']) == {'backend', 'frontend'})
        field = {'classic': 'config', 'containerd': 'index'}[plan['imageStore']]
        content['images'] = {}
        for role, selected in plan['images'].items():
            artifact = release['images'][role]
            require(set(selected) == {'image', 'archiveFile', 'archiveGraph', 'browser'}
                    and re.fullmatch(image, selected['image'])
                    and selected['image'] == artifact['archiveGraph'][field]
                    and canonical(selected['archiveGraph']) == canonical(artifact['archiveGraph'])
                    and canonical(selected['browser']) == canonical(artifact['browser']))
            content['images'][role] = {k: selected[k] for k in ('image', 'archiveGraph', 'browser')}
        control = plan['images']['backend']['image']
        browser = plan['images']['frontend']['browser']
        require(plan['images']['backend']['browser'] is None and re.fullmatch('erp_[a-f0-9]{32}', release['browserId'])
                and browser['id'] == browser['nativeBuildId'] == release['browserId']
                and control != plan['images']['frontend']['image']
                and canonical(binding['content']) == canonical(content)
                and hashlib.sha256(canonical(content)).hexdigest() == binding['contentSha256'])

        # Only the original armed observation has the physical container ID
        # and the hash of the receipt. Neither is the Worker commit or row hash.
        prior = pin['release']
        worker = pin['fleet']['backend']['container']
        previous = pin['fleet']['backend']['image']
        hold = prior['buyerSmsReviewSha256']
        rows = prior['heldBuyerSms']
        require(re.fullmatch('deploy-[a-zA-Z0-9_-]{1,43}', prior['operation'])
                and prior['operation'] != operation and re.fullmatch(sha, pin['activeSha256'])
                and re.fullmatch(sha, prior['erpEdge']['head']) and re.fullmatch(sha, worker)
                and re.fullmatch(image, previous) and previous != control
                and rollback == dict(backend=previous, frontend=pin['fleet']['frontend']['image'])
                and re.fullmatch(image, rollback['frontend']) and re.fullmatch(sha, hold)
                and set(rows) == {'count', 'sha256'} and type(rows['count']) is int
                and rows['count'] == 3 and re.fullmatch(sha, rows['sha256']))
        return dict(operator_commit=operator_commit, operation=operation, target=target,
                    plan_sha256=maintenance, control_image=control, worker=worker,
                    previous=previous, hold_sha256=hold)
    except Exception:
        raise RuntimeError('ERP_SMS_ADMISSION_SCOPE_HOLD') from None


def _read_armed_scope(operator_commit, operation, manifest_digest, registry_digest, maintenance, comparison):
    """Dedicated SSH process. Never borrow or interrupt an active release."""
    import fcntl
    import os
    import stat
    from erp_sms_admin_channel import _admin_session
    from erp_sms_installation import _reviewed_inputs, armed_hold
    from erp_sms_owner_sources import _check_sms_owner_sources
    from erp_sms_plan import _refresh_review
    from erp_release_operator import BASE, ROOT, require, reviewed
    from erp_native_release import observer
    from native_advisory import InheritedHost
    import native_postgres as pg

    admin = _admin_session(observer_check=True)
    require(re.fullmatch('deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release', operation)
            and re.fullmatch('[a-f0-9]{40}', operator_commit)
            and all(re.fullmatch('[a-f0-9]{64}', value)
                    for value in (manifest_digest, registry_digest, maintenance, comparison)))
    os.chdir(ROOT)
    host = observer()
    path = ROOT / '.deploy-state/deployment.lock'
    host.trusted(path)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    try:
        if fd != 9:
            # Never displace an inherited descriptor. This process is the
            # independent observer and must acquire its own nonblocking lock.
            try:
                os.fstat(9)
            except OSError as error:
                import errno
                require(error.errno == errno.EBADF)
            else:
                raise RuntimeError('ERP_SMS_SCOPE_FD_BUSY')
            os.dup2(fd, 9, inheritable=False)
    finally:
        if fd != 9:
            os.close(fd)
    try:
        fcntl.flock(9, fcntl.LOCK_EX | fcntl.LOCK_NB)
        lock = InheritedHost()
        held = lock.check()
        manifest = ROOT / '.deploy-state' / ('qualified-erp-' + manifest_digest) / 'release.json'
        selected = BASE / ('review-maintenance-' + maintenance + '.json')

        def snapshot():
            admin()
            require(lock.check() == held and not os.path.lexists(ROOT / 'reports/deploy/active-deployment-session.json'))
            host.trusted(BASE, True)
            pg.owned(BASE, stat.S_ISDIR, 0o700)
            host.trusted(manifest)
            reviewed(host, manifest, manifest_digest)
            plan, fleet = _reviewed_inputs(host, maintenance, comparison)
            require(plan['operations']['registryReceipt']['sha256'] == registry_digest)
            _check_sms_owner_sources(operations=plan['operations'], operator_commit=operator_commit)
            pin, _, _, digest, raw = armed_hold(host, lock, fleet['previousBackendImage'])
            copy = BASE / ('sms-hold-' + digest + '.json')
            host.trusted(copy)
            pg.owned(copy, stat.S_ISREG, 0o400)
            require(host.owner.read_state(copy)[1] == raw)
            identity = pg.verify()
            require(identity['database'] == 'sabalanerp' and identity['auth'] == 'scram'
                    and identity['systemIdentifier'] == pin['release']['system']
                    and identity['databaseOid'] == pin['release']['oid'])
            admin()
            require(lock.check() == held)
            return pin, selected.read_bytes(), manifest.read_bytes()

        first = snapshot()
        binding, rollback = _refresh_review(operator_commit=operator_commit, registry_digest=registry_digest,
                                            manifest_digest=manifest_digest, prior_plan=maintenance,
                                            prior_fleet=comparison, recheck_only=True)
        require(first == snapshot())
        pin, plan_raw, manifest_raw = first
        scope = _sms_admission_scope(operator_commit=operator_commit, operation=operation,
                                     manifest_raw=manifest_raw, manifest_digest=manifest_digest,
                                     plan_raw=plan_raw, maintenance=maintenance,
                                     binding=binding, rollback=rollback, pin=pin)
        admin()
        require(lock.check() == held)
        return scope
    finally:
        os.close(9)
