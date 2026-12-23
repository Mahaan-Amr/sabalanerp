"""One-time provisioning on independently authenticated Ubuntu hosts."""
import argparse
import base64
import hashlib
from ipaddress import IPv4Address
import os
from pathlib import Path
import stat
import subprocess


HOME = Path('/etc/sabalan-observer')
RELEASE = Path('/etc/os-release')
STAGE = Path(__file__).absolute().parent


def require(condition):
    if not condition:
        raise ValueError('Observer installation prerequisite failed')


def trusted(path, directory=False):
    for entry in (*path.parents, path):
        info = entry.lstat()
        require(info.st_uid == info.st_gid == 0 and not info.st_mode & 0o022)
        require(stat.S_ISDIR(info.st_mode) if entry != path or directory else
                stat.S_ISREG(info.st_mode))


def key(value):
    kind, blob = value.split(' ')
    data = base64.b64decode(blob, validate=True)
    require(kind == 'ssh-ed25519' and len(data) == 51 and
            data.startswith(b'\0\0\0\x0bssh-ed25519\0\0\0 ') and
            base64.b64encode(data).decode() == blob)
    return value


def address(value):
    ip = IPv4Address(value)
    require(ip.is_global and not ip.is_multicast and str(ip) == value)
    return value


def write(name, data, mode):
    path = HOME / name
    with path.open('xb') as stream:
        stream.write(data)
    path.chmod(mode)


def client(args):
    host = address(args.observer_ip)
    identity = key(args.host_key)
    HOME.mkdir(mode=0o700)
    write('known_hosts', f'{host} {identity}\n'.encode(), 0o600)
    subprocess.run(['/usr/bin/ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', '',
                    '-f', str(HOME / 'key')], env={}, check=True)
    print(key((HOME / 'key.pub').read_text('ascii').strip()))


# sshd runs the account shell with -c and the forced command. Never
# evaluate the original request or expose an interactive shell.
RUN = b"""#!/bin/sh
[ "$#" = 2 ] && [ "$1" = -c ] && [ "$2" = /etc/sabalan-observer/run ] || exit 1
exec /usr/bin/env -i SSH_ORIGINAL_COMMAND="${SSH_ORIGINAL_COMMAND:?}" /usr/bin/python3 -IBS -c '
import sys, runpy
sys.path.append("/etc/sabalan-observer")
runpy.run_module("native_observer", run_name="__main__")
'
"""


def server(args):
    source = address(args.production_ip)
    ingress = address(args.ingress_ip)
    identity = key(args.public_key)
    for database in ('passwd', 'group'):
        lookup = subprocess.run(['/usr/bin/getent', database, 'observe'],
                                env={}, stdout=subprocess.DEVNULL)
        require(lookup.returncode == 2)
    effective = subprocess.run(
        ['/usr/sbin/sshd', '-T', '-C', f'user=observe,host={source},addr={source}'],
        check=True, env={}, stdout=subprocess.PIPE, text=True)
    policy = {line.strip() for line in effective.stdout.splitlines()}
    require({'usepam yes', 'pubkeyauthentication yes', 'strictmodes yes',
             'permituserenvironment no', 'authorizedkeyscommand none',
             'trustedusercakeys none', 'forcecommand none'} <= policy)
    require(bool(policy & {'authorizedkeysfile .ssh/authorized_keys',
                           'authorizedkeysfile .ssh/authorized_keys .ssh/authorized_keys2'}))
    artifacts = {}
    expected = []
    for name in ('native_observer.py', 'host_ingress.py', 'engine_fence.py'):
        path = STAGE / name
        trusted(path)
        artifacts[name] = path.read_bytes()
        expected.append(name + '=' + hashlib.sha256(artifacts[name]).hexdigest())
    require(sorted(args.sha256) == sorted(expected))

    HOME.mkdir(mode=0o700)
    for name, data in artifacts.items():
        write(name, data, 0o644)
    write('address', (ingress + '\n').encode(), 0o644)
    write('run', RUN, 0o755)
    (HOME / '.ssh').mkdir()
    (HOME / '.ssh').chmod(0o755)
    line = f'restrict,from="{source}",command="/etc/sabalan-observer/run" {identity}\n'
    write('.ssh/authorized_keys', line.encode(), 0o644)
    HOME.chmod(0o755)
    subprocess.run(['/usr/sbin/useradd', '--system', '--user-group', '--no-create-home',
                    '--home-dir', str(HOME), '--shell', str(HOME / 'run'),
                    '--password', '!', 'observe'], check=True, env={'PATH': '/usr/sbin:/usr/bin'})


def main(argv=None):
    parser = argparse.ArgumentParser()
    roles = parser.add_subparsers(required=True, dest='role')
    local = roles.add_parser('client')
    local.add_argument('--observer-ip', required=True)
    local.add_argument('--host-key', required=True)
    remote = roles.add_parser('server')
    remote.add_argument('--production-ip', required=True)
    remote.add_argument('--ingress-ip', required=True)
    remote.add_argument('--public-key', required=True)
    remote.add_argument('--sha256', required=True, action='append')
    args = parser.parse_args(argv)
    require(os.geteuid() == 0)
    trusted(Path(__file__).absolute())
    trusted(HOME.parent, directory=True)
    release = RELEASE.read_text().splitlines()
    version = "24.04" if args.role == "client" else "22.04"
    require("ID=ubuntu" in release and f'VERSION_ID="{version}"' in release)
    (client if args.role == "client" else server)(args)


if __name__ == '__main__':
    main()
