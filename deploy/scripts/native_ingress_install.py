"""Private, one-way nginx preparation. No service activation or admission."""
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
