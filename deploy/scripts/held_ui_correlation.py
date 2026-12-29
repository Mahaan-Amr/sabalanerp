"""Read-only WSL side of the held 64cb Windows sharing challenge."""
import errno
import hashlib
import os
from pathlib import Path
import re
import runpy
import stat
import sys
import time

S = Path('/srv/sabalanerp-qa/ui-64cb7491bd874964ab705bfaed0c321c/synthetic')
CLAIM = S/'generation-transfer-once'
IN = S/'vault-review'
FILE = Path('/mnt/c/Users/PC/sabalanerp-qa-64cb7491bd874964ab705bfaed0c321c/data.ext4')
SAMPLE = 'c7385a9476a947cba8b7483b72ff6845aef1aebfa51c97b3b19f3b32ad45dbe2'
RAW = '23d9dd9970c9e947eec8fb981b5ca457e72ee1f6f9bdafd77baf723018a71e2b'
CUSTODY = '1e85b0d9c10b3bee2a5d70e9c94b23cd89fc1529ce4ac6bc68b8423cc08e3881'
LEGACY = 'f46324c0fea05c2e815c17057c36db5f6044d95da35e26ecaa318c3a40c12953'
WINDOWS = '7e0ec6f8439495440542db49357f32dc1663cbae8c652a1805e33aad33ac9399'
TRANSFER = 'bc7dfbd11c0d2cc97147ca7f159b6907331ccca1d8e681c0de1babd5025ebb46'
IDENTITY = dict(ntfsVolume='158262914271363137', ntfsParent='5910974510957159',
                ntfsFile='4503599627403880', wslDevice='158', wslParent='5910974510957161',
                wslFile='4503599627403882', sample=SAMPLE, rawSha256=RAW, rawBytes=11811160064)


def check(ok):
    if not ok:
        raise ValueError('64cb joint identity')


def sha(data):
    return hashlib.sha256(data).hexdigest()


def absent(vault, completed=False):
    check(re.fullmatch('[a-f0-9]{32}', vault))
    directory = FILE.parent.parent/('sabalan-preservation-'+vault)
    check(directory.resolve(strict=True) == directory)
    names = {p.name.casefold() for p in directory.iterdir()}
    for part in ('intent', 'result'):
        check('reclaim-64cb-'+part+'.json' not in names)
        check(('reclaim-64cb-v2-'+part+'.json' in names) == completed)


def verify_open(f, full):
    st = os.fstat(f.fileno())
    check(stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and st.st_size == 11811160064)
    check(st.st_dev == 158 and st.st_ino == 4503599627403882 and st.st_mtime_ns == 1798122381359926400)
    check(os.path.samestat(FILE.lstat(), st) and FILE.resolve(strict=True) == FILE)
    check(sha(f.read(65536)) == SAMPLE)
    if full:
        f.seek(0)
        check(hashlib.file_digest(f, 'sha256').hexdigest() == RAW)
        check(os.fstat(f.fileno()).st_mtime_ns == st.st_mtime_ns and os.path.samestat(FILE.lstat(), st))


def probe(phase, nonce, pin):
    check(sys.flags.isolated and sys.dont_write_bytecode and os.getuid() == os.getgid() == 0)
    check(Path.cwd() == S and os.environ.get('WSL_DISTRO_NAME') == 'sabalanerp-qa')
    check([(Path('/proc/self/ns')/k).stat().st_ino for k in ('mnt','net','pid')] ==
          [4026532848,4026531833,4026532850])
    check(sha(Path('/proc/sys/kernel/random/boot_id').read_bytes()) ==
          'c89c6f577a9106f0c8eb6abb752de6f5d901c2fa47ddcb9cbefbeb09552feb40')
    check(phase in ('before','denied','after','final','sealed') and re.fullmatch('[a-f0-9]{64}', nonce))
    source = S/'held_ui_transfer.py'
    check(source.resolve() == source and source.stat().st_uid == 0 and stat.S_IMODE(source.stat().st_mode) == 0o400)
    check(sha(source.read_bytes()) == TRANSFER)
    t = runpy.run_path(str(source))
    obj = t['obj']
    permit = obj(CLAIM/'permit-v2.json', pin)
    check(permit['format'] == 'held-ui-disposition-permit/v2' and permit['custody'] == CUSTODY)
    check(permit['at'] <= time.time_ns()//1000000 < permit['deadline'])
    check(permit['identity'] == IDENTITY and permit['legacyPermit'] == LEGACY and permit['legacyWindows'] == WINDOWS)
    check(permit['probe'] == sha(Path(__file__).read_bytes()))
    grant = obj(IN/'permit-v2.json', permit['authorization'])
    check(grant['identity'] == IDENTITY and grant['windows'] == permit['windows'] and grant['custody'] == CUSTODY)
    review = obj(IN/'recovery-v2.json', permit['recoveryReviewSha256'])
    check(review['observedAt'] == grant['readbackVerifiedAt'] and 0 <= t['now']()-review['observedAt'] < 900000)
    check(review['archiveSha256'] == permit['archiveSha256'] and review['readback'] == permit['readback'])
    check(review['keyPin'] == permit['keyPin'] and review['rawSha256'] == RAW)
    check(obj(CLAIM/'permit.json', LEGACY)['custody'] == obj(IN/'windows-v1.json', WINDOWS)['custody'] == CUSTODY)
    custody = obj(CLAIM/'custody.json', CUSTODY)
    ready = obj(CLAIM/'ready.json', custody['readySha256'])
    receive = obj(IN/'receive.json', ready['authorization'])
    check(t['vault'](receive['vault'])['id'] == permit['vaultId'])
    t['inventory'](receive['offlineEvidenceSha256'])
    check(not os.path.lexists(CLAIM/'hold.json') and not os.path.lexists(CLAIM/'start.json'))
    for record in (ready, obj(t['OUT']/'transfer-ready.json', t['READY'])):
        proc = Path('/proc',str(record['pid']))
        check((proc/'stat').read_text().rsplit(')',1)[1].split()[19] == record['birth'])
        check(sha((proc/'cmdline').read_bytes()) == record['commandSha256'])
        check((proc/'syscall').read_text().split()[0] == '34')
        fd = str(record['generationFd'])
        t['locked'](proc/'fd'/fd, proc/'fdinfo'/fd)
    absent(permit['vaultId'])
    check(not any(p.read_text().strip() == str(FILE) for p in Path('/sys/class/block').glob('loop*/loop/backing_file')))
    for p in Path('/proc').glob('[0-9]*'):
        try:
            name = (p/'comm').read_text().strip()
            check(name not in ('dockerd','containerd') and not name.startswith('containerd-shim'))
            check(not any(row.split()[2] == '7:2' for row in (p/'mountinfo').read_text().splitlines()))
        except (FileNotFoundError, ProcessLookupError):
            check(not p.exists())
    parent = FILE.parent.lstat()
    check(stat.S_ISDIR(parent.st_mode) and parent.st_dev == 158 and parent.st_ino == 5910974510957161)
    denied = phase in ('denied','final','sealed')
    try:
        f = FILE.open('rb', buffering=0)
    except PermissionError as exc:
        check(denied and exc.errno == errno.EACCES)
    else:
        with f:
            check(not denied)
            verify_open(f, False)
    print('|'.join((phase,nonce,pin,'13' if denied else SAMPLE)), flush=True)


if __name__ == '__main__':
    try:
        check(len(sys.argv) == 4)
        probe(*sys.argv[1:])
    except Exception as exc:
        sys.exit('HELD_UI_CORRELATION_REFUSED:'+type(exc).__name__)
