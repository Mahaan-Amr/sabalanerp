"""Local object handoff for a reviewed frontend child. No release admission or ref updates."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile


ROOT = Path('/opt/sabalanerp')
BASE = Path('/var/lib/sabalan-blue-green')
MAX_PACK = 16 * 1024 * 1024
ENV = dict(PATH='/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL='C', HOME='/root', GIT_ALLOW_PROTOCOL='',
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
                                  timeout=180, **kwargs).stdout
        finally:
            lock.check()

    def git(repo, *args, stdout=subprocess.PIPE, **kwargs):
        limit = ('/usr/bin/prlimit', f'--fsize={MAX_PACK}:{MAX_PACK}', '--') if args[0] == 'pack-objects' else ()
        return run(repo, *limit, '/usr/bin/git', '--no-replace-objects', '-c', 'core.fsmonitor=false',
                   '-c', 'core.hooksPath=/dev/null', *args, stdout=stdout, **kwargs)

    def clean(repo, expected):
        common = repo / '.git'
        if repo == source:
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

    def verify_tree(repo, commit):
        root = git(repo, 'rev-parse', commit + '^{tree}').strip()
        objects = {root: b'tree'}
        entries = git(repo, 'ls-tree', '-r', '-t', '-z', commit).split(b'\0')
        require(entries.pop() == b'')
        for entry in entries:
            mode, kind, oid = entry.split(b'\t', 1)[0].split()
            if mode == b'160000':
                require(kind == b'commit')
                continue
            require(kind in (b'tree', b'blob') and objects.setdefault(oid, kind) == kind)
        types = git(repo, 'cat-file', '--batch-check=%(objecttype)',
                    input=b'\n'.join(objects) + b'\n')
        require(types.splitlines() == list(objects.values()))

    def inspect(repo):
        verify_tree(repo, green)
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
    def refs():
        return tuple(git(repo, 'show-ref', '--head') for repo in (ROOT, source))

    before = refs()
    verify_tree(ROOT, blue)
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
    require(refs() == before)
    return dict(servingCommit=blue, candidateCommit=green, candidateTree=tree, productionAdmission=False)


def storage_check(lock):
    env = dict(ENV, DEPLOYMENT_APPLICATION_TOPOLOGY='erp-only',
               DEPLOYMENT_STORAGE_STAGE='native-backup')

    def capture(*args, data=None):
        lock.check()
        try:
            return subprocess.run(args, cwd=ROOT, env=env, input=data, stdout=subprocess.PIPE,
                                  check=True, pass_fds=(9,), timeout=180).stdout
        finally:
            lock.check()

    receipt = capture('/bin/sh', 'deploy/scripts/storage-preflight.sh', ROOT / 'deploy/.env.prod',
                      ROOT, ROOT, '0', '0', 'docker-compose.prod.yml')
    budget = json.loads(capture('python3', '-IB', 'deploy/scripts/erp_release_budget.py',
                                '--readbacks', '1', '--retained-read-bytes', '0', data=receipt))
    margin = budget['headroom_bytes']['production']
    return budget['decision'] == 'within-plan' and type(margin) is int and margin > 4 * MAX_PACK


def main():
    require(Path.cwd() == ROOT and os.geteuid() == 0 and sys.flags.isolated
            and sys.dont_write_bytecode and sys.argv[0] == '-' and len(sys.argv) == 5)
    os.fstat(9)
    blue, green, tree, second = sys.argv[1:]
    require(all(re.fullmatch('[a-f0-9]{40}', value) for value in sys.argv[1:]))

    def read_git(*args):
        return subprocess.run(['/usr/bin/git', '--no-replace-objects', '-c', 'core.fsmonitor=false',
                               '-c', 'core.hooksPath=/dev/null', *args], cwd=ROOT, env=ENV,
                              stdout=subprocess.PIPE, check=True, pass_fds=(9,), timeout=180).stdout

    require(read_git('rev-parse', 'HEAD').strip() == blue.encode())
    require(not read_git('status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'))
    # Pin the local Python import directory before loading Blue's lock verifier.
    scripts = ROOT / 'deploy/scripts'
    require(scripts.resolve(strict=True) == scripts)
    manifest = read_git('ls-tree', '-z', blue + ':deploy/scripts').split(b'\0')
    files = {}
    for entry in manifest[:-1]:
        meta, name = entry.split(b'\t', 1)
        mode, kind, oid = meta.split()
        if name.endswith(b'.py'):
            require(kind == b'blob' and mode in (b'100644', b'100755'))
            files[scripts / os.fsdecode(name)] = oid
    require(set(scripts.glob('*.py')) == set(files) and scripts / 'erp_native_release.py' in files)
    for path, oid in files.items():
        require(path.is_file() and not path.is_symlink())
        data = path.read_bytes()
        require(hashlib.sha1(f'blob {len(data)}\0'.encode() + data).hexdigest().encode() == oid)
    sys.pycache_prefix = '/dev/null'
    sys.path.append(str(scripts))
    import erp_native_release
    require(Path(erp_native_release.__file__) == scripts / 'erp_native_release.py')
    lock = erp_native_release.InheritedHost()
    lock.check()
    host = erp_native_release.observer()
    decision = dict(servingCommit=blue, candidateCommit=green, candidateTree=tree, parents=[blue, second])
    result = import_candidate_objects(host, lock, decision, storage_check=lambda: storage_check(lock))
    lock.check()
    print(json.dumps(result))


if __name__ == '__main__':
    main()
