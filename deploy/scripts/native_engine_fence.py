"""Read-only proof of the native fence that nginx would load on restart."""
import hashlib
import json
from pathlib import Path
import re
import subprocess

import native_cert_mounts as mounts
from native_engine_packages import ENV

from docker_engine_controller import require
from native_engine_admission import _read
from native_ingress_install import BIN, UNIT


_UNITS = {'nginx.service': '/usr/lib/systemd/system/nginx.service',
          **{name: str(mounts.UNITS / name) for name in mounts.VIEWS}}


def _boot():
    wants = mounts.UNITS / 'multi-user.target.wants'
    mounts.certificates.directories(Path('/'), wants)
    require(mounts._link_target(wants / 'nginx.service') == _UNITS['nginx.service'])
    mounts._installed()
    mounts._mounts(True)  # No volume inspect while the Engine is unavailable.
    fields = ('Id,Requires,After,PartOf,BindsTo,Conflicts,Requisite,StopPropagatedFrom,'
              'DropInPaths,NeedDaemonReload,ActiveState,FragmentPath')
    data = subprocess.run(['/usr/bin/systemctl', 'show', '--all', '-p', fields, *_UNITS],
                          env=ENV, check=True, stdin=subprocess.DEVNULL,
                          capture_output=True, timeout=3).stdout.decode('ascii')
    proof = {}
    for block in data.strip().split('\n\n'):
        state = dict(line.split('=', 1) for line in block.splitlines())
        require(set(state) == set(fields.split(',')) and len(block.splitlines()) == len(state))
        name = state['Id']
        require(name in _UNITS and name not in proof and state['FragmentPath'] == _UNITS[name]
                and state['ActiveState'] == 'active' and state['NeedDaemonReload'] == 'no'
                and not any(state[k] for k in ('PartOf', 'BindsTo', 'Requisite',
                                               'StopPropagatedFrom', 'DropInPaths')))
        required = set(state['Requires'].split())
        if name == 'nginx.service':
            require(set(mounts.VIEWS) <= required <= {*mounts.VIEWS, 'sysinit.target', 'system.slice', '-.mount'}
                    and set(mounts.VIEWS) <= set(state['After'].split())
                    and state['Conflicts'] == 'shutdown.target')
        else:
            require(required <= {'-.mount', 'system.slice'} and state['Conflicts'] == 'umount.target')
        proof[name] = sorted(required)
    require(proof.keys() == _UNITS.keys())
    return proof


def _storage():
    # Qualify only a single persistent host root with ephemeral /run. Reject
    # bind overlays that hide different boot-time config, links or TLS sources.
    table = [line.split() for line in mounts._mountinfo()]
    root, = [r for r in table if r[4] == '/']
    run, = [r for r in table if r[4] == '/run']
    require(root[3] == '/' and root[-3] in ('ext4', 'xfs') and root[-2].startswith('/dev/')
            and run[-3] == 'tmpfs' and run[3] == '/')
    for row in table:
        path = row[4]
        require(path in ('/', '/etc/letsencrypt', '/var/www/certbot')
                or not re.match(r'^/(etc|usr)(/|$)', path)
                and path not in ('/var', '/var/lib', '/var/lib/docker', '/var/lib/docker/volumes',
                                 '/var/www', '/run/sabalan-policy', '/run/sabalan-policy/admitted')
                and not path.startswith('/var/lib/docker/volumes/sabalanerp_certbot_'))
    return root, run


def durable_fence(operation, enrollment, instance):
    require(enrollment['nginxBinarySha256'] == BIN and enrollment['nginxUnitSha256'] == UNIT)
    policy = _read(Path('/etc/sabalan-ingress/policy.inc'))
    expected = (f'add_header X-Sabalan-Fence {operation} always;\n'
                f'add_header X-Sabalan-Instance {instance} always;\n'
                'add_header Cache-Control no-store always;\nreturn 503;\n')
    require(re.fullmatch(re.escape(expected.encode('ascii')) +
                         rb'error_log /etc/sabalan-ingress/fence-[a-z0-9_]+\.log emerg;\n', policy))
    pins = {'/etc/nginx/nginx.conf': '46767d7fbf10bb1d277c043ccc3d5874aa8585c2c360798e83b35e2b27f4bee9',
            '/etc/sabalan-ingress/edge.conf': 'f1963138b559f22b58d17ec48c27c5192c26f57cf30828158a829799c839f394'}
    for path, digest in pins.items():
        require(hashlib.sha256(_read(Path(path))).hexdigest() == digest)
    proof = [policy.decode('ascii'), pins, _storage(), _boot()]
    return hashlib.sha256(json.dumps(proof, sort_keys=True).encode()).hexdigest()
