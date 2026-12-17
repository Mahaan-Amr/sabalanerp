"""Prepare nginx and transfer public sockets under a durable maintenance policy."""
import hashlib
import os
from pathlib import Path
import re
import stat
import subprocess

from docker_engine_controller import require
from native_engine_masks import _absent, _sync
from native_engine_packages import ENV, _trusted, _validate
import native_cert_mounts as mounts
import native_host_install as packages
import native_ingress_stage as staging


def install(host, journal, supervisor):
    """Call once immediately after CERT_MOUNTS_VERIFIED with nginx still masked.

    Preserve /etc/.sabalan-ingress-install for recovery on success or failure.
    stock.conf contains the original main bytes, privately held as 0600. The
    original root:root mode was 0644. The verified receipt hashes only the
    fenced nginx -T dump and cannot authorize startup, enrollment or admission.
    """
    rows = packages._guard(host, journal, supervisor)
    try:
        mounts.validate_prefix(rows[:-2], journal.operation)
        _validate(rows[-2:], ['CERT_MOUNTS_STARTED', 'CERT_MOUNTS_VERIFIED'], journal.operation)
        _install(host, journal, supervisor, rows)
    except BaseException:
        journal.record('CONTROLLED_RECOVERY', unresolved=True)
        raise


ROOT = Path('/')
STOCK = '48c6a4ec1e1fd28ccf968490f07e34a1d7f755793b2108a3ed8670b1ee2a0aa2'
BIN = '9272e18d294fa4ed4d6124765d59a1b08f1f4171d46c86be9cff6f2daafa6073'
UNIT = '6c759c229d4dacf65c1f98c1733646f8b979d3e75e13a98bfbcfe26f8a2f793c'


def _read(path, digest, mode=0o600):
    info = _trusted(path)
    require(info.st_gid == 0 and stat.S_IMODE(info.st_mode) == mode)
    data = path.read_bytes()
    require(hashlib.sha256(data).hexdigest() == digest)
    return data


def _install(host, journal, supervisor, rows):
    etc = ROOT / 'etc'
    work = etc / '.sabalan-ingress-install'
    stage = work / 'stage'
    backup = work / 'stock.conf'
    main = etc / 'nginx/nginx.conf'
    edge = etc / 'sabalan-ingress'
    binary = ROOT / 'usr/sbin/nginx'
    mask = packages._mask_identity()
    digest = rows[-1]['sha256']
    require(rows[-2]['sha256'] == digest == mounts.verify())

    def guard():
        require(os.geteuid() == os.getegid() == 0)
        packages._parents()
        packages._masked(mask)
        _absent(ROOT / 'run/sabalan-policy')
        _read(binary, BIN, 0o755)
        _read(ROOT / 'usr/lib/systemd/system/nginx.service', UNIT, 0o644)
        require(packages._guard(host, journal, supervisor) == rows)

    guard()
    _absent(work)
    _absent(edge)
    _absent(ROOT / 'run/nginx.pid')
    stock = _read(main, STOCK, 0o644)
    journal.record('INGRESS_CONFIG_STARTED', sha256=digest)
    current = packages._guard(host, journal, supervisor)
    require(current[:-1] == rows and current[-1]['phase'] == 'INGRESS_CONFIG_STARTED'
            and current[-1]['operation'] == journal.operation and current[-1]['sha256'] == digest)
    rows = current
    guard()
    work.mkdir(mode=0o700)
    _sync(etc)
    pins = staging.stage(stage, journal.operation)
    guard()
    fd = os.open(backup, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(fd, 'wb', buffering=0) as stream:
        require(stream.write(stock) == len(stock))
        os.fsync(fd)
    _sync(work)
    _read(backup, STOCK)

    files = (main, edge / 'edge.conf', edge / 'policy.inc')
    expected = b''
    for path in files:
        data = _read(stage / path.name, pins[path.name])
        if path.name == 'policy.inc':
            require(re.fullmatch(
                rb'add_header X-Sabalan-Fence ' + re.escape(journal.operation.encode('ascii')) +
                rb' always;\nadd_header X-Sabalan-Instance [0-9a-f]{32} always;\n'
                rb'add_header Cache-Control no-store always;\nreturn 503;\n', data))
        name = path.relative_to(ROOT).as_posix()
        expected += f'# configuration file /{name}:\n'.encode() + data + b'\n'
    guard()
    (stage / main.name).rename(work / main.name)
    _sync(stage)
    _sync(work)
    require(mounts.verify() == digest)
    guard()
    _absent(edge)
    stage.rename(edge)
    _sync(etc)
    _sync(work)
    guard()
    _read(main, STOCK, 0o644)
    (work / main.name).replace(main)
    _sync(main.parent)
    _sync(work)

    def verify():
        require(mounts.verify() == digest)
        guard()
        _read(backup, STOCK)
        info = edge.lstat()
        require(info.st_uid == info.st_gid == 0 and info.st_mode == stat.S_IFDIR | 0o700
                and set(edge.iterdir()) == set(files[1:]))
        for path in files:
            _read(path, pins[path.name])

    verify()
    _absent(ROOT / 'run/nginx.pid')
    try:
        result = subprocess.run([binary, '-T', '-e', 'stderr'], env=ENV, timeout=15,
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        # TimeoutExpired carries partial stdout. Keep it out of recovery errors.
        result = None
    require(result is not None and result.returncode == 0 and result.stdout == expected)
    verify()
    journal.record('INGRESS_CONFIG_VERIFIED', sha256=hashlib.sha256(expected).hexdigest())


def observer_addresses():
    """Only the fixed observer key and one public address shared by both names."""
    import socket
    from ipaddress import IPv4Address

    peer, = Path('/etc/sabalan-observer/known_hosts').read_text('ascii').splitlines()
    observer = IPv4Address(peer.split()[0])
    address, = {item[4][0] for name in ('sabalanerp.com', 'inquiry.sabalanerp.com')
                for item in socket.getaddrinfo(name, 443, type=socket.SOCK_STREAM)}
    public = IPv4Address(address)
    require(public != observer and all(x.is_global and not x.is_multicast for x in (public, observer)))
    return str(public), str(observer)


def take_ports(target, journal, stopped, pins, addresses):
    """Start only the persistent 503 policy. Admission remains absent."""
    import json
    from types import SimpleNamespace
    from host_ingress import NativeBinding
    import native_boundary
    from native_lease import NativeLease
    from native_source import _docker
    from native_source_fence import recovery, manual_stop, live_ingress

    require(type(target.renew) is NativeLease and target.owner[2] == journal.operation)
    target.check()
    rows = [json.loads(line) for line in journal.path.read_bytes().splitlines()]
    require(rows[-1]['phase'] == 'SOURCE_RETIRED' and rows[-1]['control'] == stopped()
            and all(row['operation'] == journal.operation for row in rows))
    expected, = [r['sha256'] for r in rows if r['phase'] == 'INGRESS_CONFIG_VERIFIED']
    cert, = [r['sha256'] for r in rows if r['phase'] == 'CERT_MOUNTS_VERIFIED']
    binary, unit = Path('/usr/sbin/nginx'), Path('/usr/lib/systemd/system/nginx.service')
    require(mounts.verify() == cert and addresses == observer_addresses())
    cid, image = pins['nginx']
    born = live_ingress(cid, image)
    old, = json.loads(_docker('inspect', '--type=container', cid))
    require(old['Config']['StopSignal'] == 'SIGQUIT' and old['HostConfig']['PortBindings'] ==
            {p + '/tcp': [dict(HostIp='0.0.0.0', HostPort=p)] for p in ('80', '443')})
    address, observer = addresses
    local = NativeBinding(('sabalanerp.com', 'inquiry.sabalanerp.com'),
                          journal.operation, '127.0.0.1').check
    probes = SimpleNamespace(operation=journal.operation, local=local, address=address, observer=observer)

    def verify_files():
        _absent(Path('/run/sabalan-policy/admitted'))
        _read(binary, BIN, 0o755)
        _read(unit, UNIT, 0o644)
        dump = subprocess.run([binary, '-T', '-e', 'stderr'], check=True, capture_output=True,
                              stdin=subprocess.DEVNULL, env=ENV, timeout=5)
        require(hashlib.sha256(dump.stdout).hexdigest() == expected)

    def service(*args):
        subprocess.run(['/usr/bin/systemctl', *args, 'nginx.service'], check=True, env=ENV,
                       timeout=8, stdin=subprocess.DEVNULL, capture_output=True)

    verify_files()
    packages._masked(packages._mask_identity())
    target.check()
    journal.record('INGRESS_TRANSFER_INTENT', sha256=expected, predecessor=born)
    service('unmask')
    service('enable')
    target.check()
    verify_files()
    require(live_ingress(cid, image) == born)

    def closed():
        require(stopped() == rows[-1]['control'] and not _docker('ps', '--no-trunc', '-q'))
        row, = json.loads(_docker('inspect', '--type=container', cid))
        require(row['Image'] == image and row['Id'] == cid and row['State']['ExitCode'] == 0
                and row['State']['Status'] == 'exited' and not row['State']['OOMKilled']
                and row['State']['StartedAt'] == old['State']['StartedAt'])
        manual_stop(row)
        verify_files()
        return recovery.verify_nginx_master(binary, unit), local()

    with target.lock:
        target.check()
        result = subprocess.run(['/usr/bin/docker', '--host=unix:///var/run/docker.sock',
                                 'stop', '--time=-1', cid], env=ENV, timeout=12,
                                stdin=subprocess.DEVNULL, capture_output=True)
        require(result.returncode == 0 and result.stdout == (cid + '\n').encode())
        require(not _docker('ps', '--no-trunc', '-q'))
        service('start')
        captured = closed()
        target.fence = closed, captured
        target.check()
    observed, hosts = native_boundary._Boundary.verify_fence(probes)
    require(observed == captured[1] and hosts == (observer, address)
            and all(row[4] == native_boundary._leaf_digest() for row in observed))
    target.check()
    journal.record('INGRESS_TRANSFER_VERIFIED', sha256=expected, pid=captured[0])
    return captured
