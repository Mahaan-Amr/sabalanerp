"""Offline source comparison only. Publication and commit selection belong to the owner."""
import hashlib
import os
from pathlib import Path
import re
import subprocess


_ROOT = Path(__file__).resolve().parents[1]
_MIGRATIONS = 'backend/prisma/migrations/'
_PAPER = '20261227100000_paper_delivery_receipt'
_MEASUREMENT = '20261228131500_project_return_measurement_modes'
_SMS = '20261228170000_sms_tracking'
_LOADINGS = '20261230160000_multiple_loadings_per_admission'
# Reviewed history and the only three additions, from the 558 -> 561 release.
_LOADINGS_HASH = '26447b978b3bde7c18a32882d07b2ca9feb54a240e10c23c66e97cae028c1213'
_HISTORY = '10c11e96e950fe14640bbadd075ac51dfb1c261cf2bc2d4c01d74766df9b69d6'
_MEASUREMENT_HASH = '0fff1b8c2b4ce3cfdf2fec88d90d49c93cef4687dae5031859be65f7cc75950a'
_SMS_HASH = '67eb830d856e7bd55345c758eb631970d611086a93bbabe7d0663f47e5a49dfa'


def _check(ok):
    if not ok:
        raise ValueError('ERP_SMS_REVIEWED_SOURCES_HOLD')


def _reviewed_sms_sources(operator_commit, target):
    """Use the two published full IDs pinned by the workstation, before opening SSH."""
    try:
        for commit in (operator_commit, target):
            _check(type(commit) is str and re.fullmatch('[0-9a-f]{40}', commit))
        env = {k: v for k, v in os.environ.items() if not k.upper().startswith('GIT_')}
        env.update(GIT_NO_LAZY_FETCH='1', GIT_ALLOW_PROTOCOL='', GIT_TERMINAL_PROMPT='0',
                   GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull, LC_ALL='C')

        def show(*args):
            return subprocess.check_output(
                ['git', '--no-replace-objects', '--no-pager', 'show', '--no-ext-diff', '--no-textconv',
                 '--no-color', *args], cwd=_ROOT, env=env, stdin=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL, timeout=10)

        for commit in (operator_commit, target):
            _check(show('--no-patch', '--no-show-signature', '--format=%H', commit + '^{commit}', '--').splitlines()
                   == [commit.encode('ascii')])

        def source(commit, path):
            return show(commit + ':' + path, '--').decode('utf-8')

        checkpoint = source(operator_commit, 'deploy/scripts/erp_native_checkpoint.py')
        boundary = source(operator_commit, 'deploy/scripts/erp_sms_boundary.py')
        backend = source(target, 'backend/src/services/protectedSmsMigration.ts')
        authority = source(target, 'backend/src/services/nativeSmsAuthority.ts')

        def literal(text, key, value):
            prefix, suffix = ('const ', ';') if key[0].islower() else ('', '')
            lines = [line for line in text.splitlines()
                     if re.match(r'^\s*' + prefix + key + r'\s*=', line)]
            _check(lines == [prefix + key + " = '" + value + "'" + suffix])

        for native, app, name in (('PAPER', 'paper', _PAPER), ('MEASUREMENT', 'measurement', _MEASUREMENT),
                                  ('SMS', 'sms', _SMS), ('LOADINGS', 'loadings', _LOADINGS)):
            literal(checkpoint, native, name)
            literal(backend, app, name)
        _check(r"sha([measurementHash, sqlSha256, loadingsHash].join('\n'))" in backend
               and 'after: grouped ? loadingsAfter : combined ? measuredAfter : after' in backend
               and 'pending: grouped ? [measurement, sms, loadings]' in backend
               and 'reviewProtectedSmsSources(sources)' in authority
               and 'g.releaseSet !== releaseSet || g.before !== before || g.after !== after' in authority
               and r"release_set = _sha((MEASUREMENT_SHA256 + '\n' + SMS_SHA256 + '\n' + LOADINGS_SHA256).encode('ascii'))" in boundary
               and 'releaseSet=release_set, before=LEDGER_SHA256, after=LOADINGS_LEDGER_SHA256' in boundary)

        def git(*args, data=b''):
            return subprocess.check_output(['git', '--no-replace-objects', '--no-pager', *args],
                                           cwd=_ROOT, env=env, input=data, stderr=subprocess.DEVNULL, timeout=30)

        # One tree and one batch. Never spawn hundreds of processes inside
        # the live window or accept a symlink as a migration.
        entries = git('ls-tree', '-rz', target, '--', _MIGRATIONS).decode('ascii').split('\0')
        _check(entries.pop() == '')
        blobs = {}
        for entry in entries:
            mode, path = entry.split('\t')
            _check(re.fullmatch('100644 blob [a-f0-9]{40}', mode) and path.startswith(_MIGRATIONS))
            if path == _MIGRATIONS + 'migration_lock.toml':
                continue
            match = re.fullmatch('([0-9]{14}_[a-z0-9_]+)/migration[.]sql', path[len(_MIGRATIONS):])
            _check(match and match[1] not in blobs)
            blobs[match[1]] = mode.split()[2]
        names = sorted(blobs)
        _check(len(names) == 561 and names[-4:] == [_PAPER, _MEASUREMENT, _SMS, _LOADINGS])

        def sha(raw):
            return hashlib.sha256(raw).hexdigest()

        hashes = {}
        batch = git('cat-file', '--batch', data=''.join(blobs[name] + '\n' for name in names).encode('ascii'))
        offset = 0
        for name in names:
            end = batch.index(b'\n', offset)
            oid, kind, size = batch[offset:end].decode('ascii').split()
            _check(oid == blobs[name] and kind == 'blob' and size.isdigit())
            offset = end + 1 + int(size)
            _check(batch[offset:offset+1] == b'\n')
            hashes[name] = sha(batch[end+1:offset])
            offset += 1
        _check(offset == len(batch))
        _check(hashes[_MEASUREMENT] == _MEASUREMENT_HASH and hashes[_SMS] == _SMS_HASH
               and hashes[_LOADINGS] == _LOADINGS_HASH)
        literal(checkpoint, 'PAPER_SHA256', hashes[_PAPER])

        def ledger(sequence):
            return sha('\n'.join(name + ':' + hashes[name] for name in sequence).encode('ascii'))

        before = ledger(names[:-3])
        intermediate = ledger(names[:-2])
        sms_only = ledger(names[:-3] + [_SMS])
        after = ledger(names)
        _check(before == _HISTORY)
        for native, app, value in (
                ('LEDGER_SHA256', 'before', before),
                ('MEASUREMENT_SHA256', 'measurementHash', hashes[_MEASUREMENT]),
                ('SMS_SHA256', 'sqlSha256', hashes[_SMS]),
                ('SMS_LEDGER_SHA256', 'after', sms_only),
                ('MEASURED_SMS_LEDGER_SHA256', 'measuredAfter', ledger(names[:-1])),
                ('LOADINGS_SHA256', 'loadingsHash', hashes[_LOADINGS]),
                ('LOADINGS_LEDGER_SHA256', 'loadingsAfter', after)):
            literal(checkpoint, native, value)
            literal(backend, app, value)
        literal(backend, 'intermediate', intermediate)
        release_set = sha('\n'.join(hashes[name] for name in names[-3:]).encode('ascii'))
        return dict(before=before, after=after, releaseSet=release_set)
    except Exception:
        raise RuntimeError('ERP_SMS_REVIEWED_SOURCES_HOLD') from None
