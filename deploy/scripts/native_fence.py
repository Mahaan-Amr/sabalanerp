"""One-way native maintenance under the protected controller's active lease."""
import hashlib
import importlib.util
import os
import signal
import subprocess
import tempfile
import time
from pathlib import Path

from docker_engine_controller import require
from host_ingress import NativeBinding, render_fence


def _birth(pid):
    # starttime is field 22, after the possibly space-containing comm.
    return Path(f"/proc/{pid}/stat").read_bytes().rsplit(b") ", 1)[1].split()[19]


class _Host:
    binary = Path("/usr/sbin/nginx")
    command = [binary]
    admitted = Path("/run/sabalan-policy/admitted")
    policy = Path("/etc/sabalan-ingress/policy.inc")
    unit = Path("/usr/lib/systemd/system/nginx.service")

    def __init__(self, enrollment, operation):
        require(enrollment.get("format") == "sabalan-native-recovery/v1"
                and enrollment.get("policySha256") ==
                "8ebeea0c40ffc691094c39c1861734ba216aedd2bfe40884095a944e4f58927d")
        spec = importlib.util.spec_from_file_location(
            "recovery", Path(__file__).with_name("same-release-host.py"))
        self.recovery = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.recovery)
        self.enrollment = dict(enrollment)
        self.probe = NativeBinding(("sabalanerp.com", "inquiry.sabalanerp.com"),
                                   operation, "127.0.0.1").check
        self.prepare()
        require(hashlib.sha256(self.normal).hexdigest() == self.enrollment["policySha256"])
        require(hashlib.sha256(self.config).hexdigest() == self.enrollment["nginxConfigSha256"])

    def master_pid(self):
        properties = "MainPID,ActiveState,SubState,FragmentPath,DropInPaths,NeedDaemonReload,UnitFileState"
        lines = self.recovery.systemctl("show", "--all", "--property=" + properties, "nginx.service")
        service = dict(line.split("=", 1) for line in lines.splitlines())
        pid = int(service.pop("MainPID"))
        require(pid > 1 and service == dict(ActiveState="active", SubState="running",
                FragmentPath=str(self.unit), DropInPaths="", NeedDaemonReload="no", UnitFileState="enabled"))
        master = Path(f"/proc/{pid}")
        require((master / "exe").samefile(self.binary))
        lines = []
        for table in ("tcp", "tcp6"):
            lines.extend((Path("/proc/net") / table).read_text().splitlines()[1:])
        self.recovery.verify_listeners(lines, {os.readlink(fd) for fd in (master / "fd").iterdir()})
        return pid

    def authenticate(self, installed):
        digest = self.recovery.file_digest
        if not installed:
            self.recovery.trusted(self.admitted)
        self.recovery.trusted(self.policy)
        require(digest(self.binary) == self.enrollment["nginxBinarySha256"])
        require(digest(self.unit) == self.enrollment["nginxUnitSha256"])
        require(digest(self.recovery.POSTGRES_PIN) == self.enrollment["postgresPinSha256"])

    def dump(self):
        return subprocess.run([*self.command, "-T"], check=True, capture_output=True, timeout=8).stdout

    def prepare(self):
        self.authenticate(False)
        self.pid = self.master_pid()
        self.birth = _birth(self.pid)
        self.normal = self.policy.read_bytes()
        self.config = self.dump()
        marker = f"# configuration file {self.policy}:\n".encode()
        require(self.config.count(marker) == 1 and marker + self.normal in self.config)
        self.offset = self.config.index(marker) + len(marker)

    def verify(self, installed):
        self.authenticate(True)
        require(not os.path.lexists(self.admitted) and self.policy.read_bytes() == installed)
        require(self.master_pid() == self.pid and _birth(self.pid) == self.birth)
        require(self.dump() == self.config[:self.offset] + installed +
                self.config[self.offset + len(self.normal):])

    def workers(self):
        require(_birth(self.pid) == self.birth)
        children = Path(f"/proc/{self.pid}/task/{self.pid}/children")
        # Count every child, including workers marked "shutting down". Linux
        # can skip entries when siblings exit during a children read.
        pids = set(map(int, children.read_text().split()))
        for pid in getattr(self, "original", ()):
            try:
                Path(f"/proc/{pid}").stat()
                pids.add(pid)
            except FileNotFoundError:
                pass
        if not hasattr(self, "original"):
            self.original = pids.copy()
        return pids

    def reload(self):
        fd = os.pidfd_open(self.pid)
        try:
            require(_birth(self.pid) == self.birth)
            signal.pidfd_send_signal(fd, signal.SIGHUP)
        finally:
            os.close(fd)


def _sync(directory):
    if os.name == "posix":
        fd = os.open(directory, os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def activate(supervisor, operation, enrollment, *, timeout=120):
    """Return a monitor to pair with independent external checks.

    The caller supplies the live controller supervisor and authenticated native
    enrollment. Any failure is terminal for this attempt. Never restore admission.
    """
    policy = render_fence(operation).encode("ascii")
    supervisor.check()
    host = _Host(enrollment, operation)
    old = host.workers()
    require(old)
    supervisor.check()
    host.admitted.unlink()
    _sync(host.admitted.parent)
    with tempfile.NamedTemporaryFile(dir=host.policy.parent, delete=False) as staged:
        require(staged.write(policy) == len(policy))
        staged.flush()
        os.fsync(staged.fileno())
    supervisor.check()
    os.replace(staged.name, host.policy)
    _sync(host.policy.parent)
    host.verify(policy)
    supervisor.check()
    require(host.workers() == old)
    host.reload()
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        workers = host.workers()
        if workers and workers.isdisjoint(old):
            break
        time.sleep(.1)
        supervisor.check()
    else:
        raise TimeoutError("Native ingress drain unproven")

    def observe():
        host.verify(policy)
        require(host.workers() == workers)
        result = host.probe()
        require(len(result) == 2 and all(
            f"X-Sabalan-Instance {row[-1]} always;".encode() in policy for row in result))
        return result

    expected = observe()
    supervisor.check()

    def check():
        require(observe() == expected)
        return expected

    return check
