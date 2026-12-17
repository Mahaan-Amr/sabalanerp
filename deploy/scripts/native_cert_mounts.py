"""Protected first installation of the native ingress read-only Certbot views."""
import hashlib
import json
import os
from pathlib import Path
import re
import stat

from docker_engine_controller import require
import native_certificates as certificates
from native_engine_masks import _absent, _sync
from native_engine_packages import _validate
import native_host_install as install
import native_provision as postgres

PREFIX = postgres.PREFIX + ["POSTGRES_PROVISION_STARTED", "POSTGRES_PROVISION_VERIFIED"]
UNITS = Path("/etc/systemd/system")
VIEWS = {
    "etc-letsencrypt.mount": ("certbot_conf", "/etc/letsencrypt",
                              "ade18b8ee4c2c783f59c7b0cab6674446314a559ac1ddb10c5e96c13b501e332"),
    "var-www-certbot.mount": ("certbot_www", "/var/www/certbot",
                              "9b7a9eafce97d76514890109043e73f10dddd42ed06bd7545d29a99cbc2f69f8"),
}


def validate_prefix(rows, operation):
    postgres.validate_packages(rows[:10], operation)
    _validate(rows[10:], PREFIX[10:], operation)
    require(rows[9]["sha256"] == rows[10]["sha256"] == rows[11]["sha256"]
            and re.fullmatch("[0-9a-f]{64}", rows[9]["sha256"]))


def provision(host, journal, supervisor):
    rows = install._guard(host, journal, supervisor)
    try:
        validate_prefix(rows, journal.operation)
        mask = install._mask_identity()

        def guard():
            require(install._guard(host, journal, supervisor) == rows)
            install._masked(mask)

        if postgres.reused(rows):
            guard()
            digest = verify()
            journal.record('CERT_MOUNTS_STARTED', sha256=digest)
            require(install._guard(host, journal, supervisor)[:-1] == rows)
            install._masked(mask)
            require(verify() == digest)
            journal.record('CERT_MOUNTS_VERIFIED', sha256=digest)
            return digest
        return _install(guard, journal, rows)
    except BaseException:
        journal.record("CONTROLLED_RECOVERY", unresolved=True)
        raise


def _source(volume):
    return Path("/var/lib/docker/volumes") / ("sabalanerp_" + volume) / "_data"


def _volumes():
    result = {}
    for volume, _, _ in VIEWS.values():
        name = "sabalanerp_" + volume
        data = install.review._read("/usr/bin/docker", "--host=unix:///var/run/docker.sock",
                                    "volume", "inspect", name)
        item, = json.loads(data)
        require(item.get("Name") == name and item["Driver"] == item["Scope"] == "local"
                and item["Mountpoint"] == str(_source(volume)) and item["Options"] in (None, {})
                and item["Labels"]["com.docker.compose.project"] == "sabalanerp"
                and item["Labels"]["com.docker.compose.volume"] == volume
                and item["CreatedAt"])
        info = _source(volume).lstat()
        result[name] = (item["CreatedAt"], info.st_dev, info.st_ino)
    return result


def _install(guard, journal, rows):
    guard()
    certificates.preflight(Path("/"), 9)
    volumes = _volumes()
    digest = _receipt(volumes)
    links = UNITS / "nginx.service.requires"
    certificates.directories(Path("/"), UNITS)
    _absent(links)
    files = {}
    for unit, (_, _, pin) in VIEWS.items():
        _absent(UNITS / unit)
        _absent(UNITS / (unit + ".d"))
        path = Path(__file__).resolve().parents[1] / "host-ingress" / unit
        require(stat.S_ISREG(path.lstat().st_mode))
        files[unit] = path.read_bytes()
        require(hashlib.sha256(files[unit]).hexdigest() == pin)
    _states(False, False)
    _mounts(False)
    guard()
    journal.record("CERT_MOUNTS_STARTED", sha256=digest)
    row = json.loads(journal.path.read_bytes().splitlines()[-1])
    require(row["phase"] == "CERT_MOUNTS_STARTED" and row["operation"] == journal.operation
            and row["sha256"] == digest)
    rows.append(row)
    guard()
    links.mkdir(mode=0o755)
    _sync(UNITS)
    for unit, data in files.items():
        guard()
        postgres._write(UNITS / unit, data, 0o644)
        guard()
        os.symlink(UNITS / unit, links / unit)
        _sync(links)
    guard()
    install.review._read("/usr/bin/systemctl", "daemon-reload")
    _installed()
    _states(True, False)
    certificates.preflight(Path("/"), 9)
    require(_receipt(_volumes()) == digest)
    _mounts(False)
    guard()
    install.review._read("/usr/bin/systemctl", "start", *VIEWS)
    guard()
    require(verify() == digest)
    guard()
    journal.record("CERT_MOUNTS_VERIFIED", sha256=digest)
    return digest


def _receipt(volumes):
    chain = _source("certbot_conf") / "live/sabalanerp.com/fullchain.pem"
    certificates.openssl("verify", "-purpose", "sslserver", "-CAfile",
                         "/etc/ssl/certs/ca-certificates.crt", "-no-CApath", "-no-CAstore",
                         "-untrusted", chain, chain)
    certificates.openssl("x509", "-in", chain, "-noout", "-checkend", "604800")
    fingerprint = certificates.openssl("dgst", "-sha256", "-binary", chain)
    require(len(fingerprint) == 32)
    return hashlib.sha256(json.dumps([volumes, VIEWS, fingerprint.hex()], sort_keys=True).encode()).hexdigest()


def _states(loaded, active):
    for unit in VIEWS:
        data = install.review._read("/usr/bin/systemctl", "show", "--all", "-p",
                                    "LoadState,ActiveState,FragmentPath,DropInPaths,NeedDaemonReload", unit)
        state = dict(line.split("=", 1) for line in data.decode().splitlines())
        require(state["LoadState"] == ("loaded" if loaded else "not-found")
                and state["ActiveState"] == ("active" if active else "inactive")
                and state["FragmentPath"] == (str(UNITS / unit) if loaded else "")
                and not state["DropInPaths"] and state["NeedDaemonReload"] == "no")


def _link_target(path):
    info = path.lstat()
    require(stat.S_ISLNK(info.st_mode) and info.st_uid == info.st_gid == 0 and info.st_nlink == 1)
    return os.readlink(path)


def _installed():
    links = UNITS / "nginx.service.requires"
    certificates.directories(Path("/"), links)
    require(set(os.listdir(links)) == set(VIEWS))
    for unit, (_, _, pin) in VIEWS.items():
        path = UNITS / unit
        postgres.pg.owned(path, stat.S_ISREG, 0o644)
        require(hashlib.sha256(path.read_bytes()).hexdigest() == pin
                and _link_target(links / unit) == str(path))


def _mountinfo():
    return Path("/proc/self/mountinfo").read_text().splitlines()


def _same_directory(source, destination):
    certificates.directories(Path("/"), destination)
    return os.path.samestat(source.lstat(), destination.lstat())


def _mounts(active):
    table = [line.split() for line in _mountinfo()]
    require(any(row[4] == '/' for row in table))
    for volume, target, _ in VIEWS.values():
        source = _source(volume)
        require(not any(row[4] == str(source) or row[4].startswith((target + "/", str(source) + "/")) for row in table))
        entries = [row for row in table if row[4] == target]
        require(len(entries) == int(active))
        if active:
            require({"ro", "nodev", "nosuid", "noexec"} <= set(entries[0][5].split(","))
                    and _same_directory(source, Path(target)))


def verify():
    """Return a fresh receipt for the protected caller under its existing guard."""
    _installed()
    _states(True, True)
    _mounts(True)
    certificates.check_sources(Path("/"), mounted=True)
    return _receipt(_volumes())
