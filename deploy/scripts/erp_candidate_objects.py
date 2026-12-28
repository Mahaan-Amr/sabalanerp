"""Local object handoff for a reviewed frontend child. No release admission or ref updates."""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile


ROOT = Path('/opt/sabalanerp')
BASE = Path('/var/lib/sabalan-blue-green')
MAX_PACK = 16 * 1024 * 1024
ENV = dict(PATH='/usr/bin:/bin', LC_ALL='C', HOME='/root', GIT_ALLOW_PROTOCOL='',
           GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL='/dev/null', GIT_NO_LAZY_FETCH='1',
           GIT_OPTIONAL_LOCKS='0', GIT_TERMINAL_PROMPT='0')


def require(ok):
    if not ok:
        raise ValueError('ERP_CANDIDATE_HANDOFF_UNPROVEN')


def import_candidate_objects(host, lock, decision, *, storage_check):
    """Caller supplies the digest-reviewed decision, inherited FD9 and both-host preflight."""
    lock.check()
    blue, green, tree = (decision[key] for key in ('servingCommit', 'candidateCommit', 'candidateTree'))
    require(all(re.fullmatch('[a-f0-9]{40}', value) for value in (blue, green, tree)))
    parents = decision['parents']
    require(isinstance(parents, list) and 1 <= len(parents) <= 2 and parents[0] == blue
            and len(set(parents)) == len(parents)
            and all(re.fullmatch('[a-f0-9]{40}', value) for value in parents))
    source = BASE / ('operator-' + green)
    inspector = 'deploy/scripts/erp-blue-green-candidate.mjs'

    def run(repo, *args, **kwargs):
        lock.check()
        try:
            return subprocess.run(args, cwd=repo, env=ENV, pass_fds=(9,), check=True,
                                  timeout=90, **kwargs).stdout
        finally:
            lock.check()

    def git(repo, *args, stdout=subprocess.PIPE, **kwargs):
        limit = ('/usr/bin/prlimit', f'--fsize={MAX_PACK}:{MAX_PACK}', '--') if args[0] == 'pack-objects' else ()
        return run(repo, *limit, '/usr/bin/git', '--no-replace-objects', '-c', 'core.fsmonitor=false',
                   '-c', 'core.hooksPath=/dev/null', *args, stdout=stdout, **kwargs)

    def clean(repo, expected):
        common = repo / '.git'
        if repo == source and not common.is_dir():
            host.trusted(common)
            common = BASE / ('operator-' + blue) / '.git'
            worktree = common / 'worktrees' / source.name
            host.trusted(worktree / 'commondir')
            host.trusted(worktree / 'gitdir')
            require((source / '.git').read_bytes() == f'gitdir: {worktree}\n'.encode())
            require((worktree / 'commondir').read_bytes() == b'../..\n')
            require((worktree / 'gitdir').read_bytes() == f'{source}/.git\n'.encode())
        host.trusted(common / 'objects', True)
        for name in ('objects/info/alternates', 'info/grafts', 'shallow'):
            require(not os.path.lexists(common / name))
        require(git(repo, 'rev-parse', 'HEAD').strip() == expected.encode())
        require(not git(repo, 'status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'))

    def inspect(repo):
        require(git(repo, 'rev-list', '--parents', '-1', green).split() == [green.encode(), *(p.encode() for p in parents)])
        require(git(repo, 'rev-parse', green + '^{tree}').strip() == tree.encode())
        # Execute the immutable inspector blob, never code from the destination checkout.
        code = git(source, 'cat-file', 'blob', green + ':' + inspector)
        require(code == git(ROOT, 'cat-file', 'blob', blue + ':' + inspector))
        code += b'\nconsole.log(JSON.stringify(inspectBlueGreenCandidate(...process.argv.slice(2))));'
        result = json.loads(run(source, '/usr/bin/node', '--input-type=module', '-', repo, blue, green,
                                input=code, stdout=subprocess.PIPE))
        require(result == dict(servingCommit=blue, candidateCommit=green, route='blue-green-qualification',
                               reason='frontend-only-source-change'))

    clean(ROOT, blue)
    clean(source, green)
    inspect(source)
    require(storage_check() is True)
    clean(ROOT, blue)
    clean(source, green)

    def complete():
        kind = git(ROOT, 'cat-file', '--batch-check=%(objecttype)', input=(green + '\n').encode()).strip()
        if kind == (green + ' missing').encode():
            return False
        require(kind == b'commit')
        objects = git(ROOT, 'rev-list', '--objects', '--no-object-names', '--missing=print', green, '^' + blue)
        return b'?' not in objects

    if not complete():
        # Bound the temporary file during generation as well as before importing.
        with tempfile.TemporaryFile(dir=BASE) as pack:
            git(source, 'pack-objects', '--stdout', '--revs', '--no-reuse-delta', '--no-reuse-object',
                input=f'{green}\n^{blue}\n'.encode(), stdout=pack)
            require(0 < pack.tell() <= MAX_PACK)
            pack.seek(0)
            git(ROOT, 'index-pack', '--stdin', '--strict', stdin=pack)
        require(complete())
    inspect(ROOT)
    clean(ROOT, blue)
    clean(source, green)
    return dict(servingCommit=blue, candidateCommit=green, candidateTree=tree, productionAdmission=False)
