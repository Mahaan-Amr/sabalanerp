"""Read-only, pre-install checks for the native ingress Certbot views."""
import os
from pathlib import Path
import re
import stat
import subprocess
import sys


def require(condition):
    if not condition:
        raise ValueError('Certificate preflight failed')


def directories(root, path):
    current = root
    for part in path.relative_to(root).parts:
        current /= part
        info = current.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == info.st_gid == 0
                and not info.st_mode & 0o022)


def check_sources(root, *, mounted=False):
    volumes = root / 'var/lib/docker/volumes'
    conf = volumes / 'sabalanerp_certbot_conf/_data'
    directories(root, conf)
    directories(root, volumes / 'sabalanerp_certbot_www/_data')
    directories(root, root / 'etc')
    directories(root, root / 'var')
    if os.path.lexists(root / 'var/www'):
        directories(root, root / 'var/www')
    if not mounted:
        require(not os.path.lexists(root / 'etc/letsencrypt')
                and not os.path.lexists(root / 'var/www/certbot'))

    live = conf / 'live/sabalanerp.com'
    archive = conf / 'archive/sabalanerp.com'
    directories(root, live)
    directories(root, archive)
    chain_link = live / 'fullchain.pem'
    key_link = live / 'privkey.pem'
    for link in (chain_link, key_link):
        info = link.lstat()
        require(stat.S_ISLNK(info.st_mode) and info.st_uid == info.st_gid == 0)
    match = re.fullmatch(r'\.\./\.\./archive/sabalanerp\.com/fullchain([1-9][0-9]*)\.pem',
                         os.readlink(chain_link))
    require(match)
    version = match[1]
    require(os.readlink(key_link) == f'../../archive/sabalanerp.com/privkey{version}.pem')
    chain = archive / f'fullchain{version}.pem'
    key = archive / f'privkey{version}.pem'
    for file in (chain, key):
        info = file.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_uid == info.st_gid == 0
                and info.st_nlink == 1 and not info.st_mode & 0o022)
    require(stat.S_IMODE(key.lstat().st_mode) == 0o600)

    # Treat the leaf as a local anchor solely to check dates and identity.
    # Independent chain trust remains an operator prerequisite.
    sans = openssl('x509', '-in', chain, '-noout', '-ext', 'subjectAltName')
    names = {entry.strip() for entry in sans.decode('ascii').split('\n', 1)[-1].split(',')}
    for host in ('sabalanerp.com', 'inquiry.sabalanerp.com'):
        require('DNS:' + host in names)
        openssl('verify', '-partial_chain', '-trusted', chain, '-verify_hostname', host, chain)
    public = openssl('x509', '-in', chain, '-noout', '-pubkey')
    require(public and public == openssl('pkey', '-in', key, '-passin', 'pass:', '-pubout'))


def openssl(*args):
    result = subprocess.run(['/usr/bin/openssl', *args], env={}, timeout=10,
                            stdin=subprocess.DEVNULL, capture_output=True)
    require(result.returncode == 0)
    return result.stdout


def preflight(root, fd):
    require(os.geteuid() == 0)
    lock = root / 'opt/sabalanerp/.deploy-state/deployment.lock'

    def ownership():
        directories(root, lock.parent)
        info = lock.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
                and not info.st_mode & 0o022 and os.path.samestat(info, os.fstat(fd)))
        require(any(re.fullmatch(
            r'lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+[0-9a-f]+:[0-9a-f]+:'
            + str(info.st_ino) + r'\s+0\s+EOF\s*', line)
            for line in Path(f'/proc/self/fdinfo/{fd}').read_text().splitlines()))

    ownership()
    check_sources(root)
    ownership()


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 1)
        preflight(Path('/'), 9)
    except Exception:
        sys.exit('Certificate preflight failed')
    print('Certificate source preflight passed')
