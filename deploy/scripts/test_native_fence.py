import os
import signal
import socket
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import native_fence
from docker_engine_controller import Blocked


class Activation(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.host = Mock()
        self.host.policy = Path(tmp.name) / "policy.inc"
        self.host.admitted = Path(tmp.name) / "admitted"
        self.host.policy.write_bytes(b"normal")
        self.host.admitted.touch()
        self.host.workers.return_value = {11}
        self.enterContext(patch.object(native_fence, "_Host", return_value=self.host))
        self.owner = Mock()

    def test_reload_failure_keeps_admission_revoked_and_persistent_fence(self):
        self.host.reload.side_effect = OSError("master unavailable")
        with self.assertRaises(OSError):
            native_fence.activate(self.owner, "op-42", {})
        self.assertFalse(self.host.admitted.exists())
        self.assertIn(b"X-Sabalan-Fence op-42 always;", self.host.policy.read_bytes())

    def test_partial_worker_turnover_times_out_closed(self):
        self.host.reload.side_effect = lambda: setattr(self.host.workers, "return_value", {11, 12})
        with self.assertRaises(TimeoutError):
            native_fence.activate(self.owner, "op-42", {}, timeout=.05)
        self.assertFalse(self.host.admitted.exists())

    def test_replacement_before_reload_can_still_hold_an_old_websocket(self):
        # 11 exited after the census. Its replacement 12 serves the old policy
        # while 13 already answers the new-policy probes.
        self.host.reload.side_effect = lambda: setattr(self.host.workers, "return_value", {12, 13})
        self.host.generation_loaded.return_value = False
        def probe():
            nonce = self.host.policy.read_text().split("X-Sabalan-Instance ")[1].split()[0]
            return (("first", "cert", nonce), ("second", "cert", nonce))
        self.host.probe.side_effect = probe
        with self.assertRaises(TimeoutError):
            native_fence.activate(self.owner, "op-42", {}, timeout=.05)
        self.assertFalse(self.host.admitted.exists())

    def test_only_installed_generation_and_original_certificate_survive_monitoring(self):
        def probe():
            nonce = self.host.policy.read_text().split("X-Sabalan-Instance ")[1].split()[0]
            return (("first", "cert", nonce), ("second", "cert", nonce))
        self.host.probe.side_effect = probe
        self.host.reload.side_effect = lambda: setattr(self.host.workers, "return_value", {12})
        check = native_fence.activate(self.owner, "op-42", {})
        self.assertEqual(check(), probe())
        self.host.probe.side_effect = lambda: (("first", "other", probe()[0][-1]), probe()[1])
        with self.assertRaises(Blocked):
            check()

    def test_same_operation_from_another_generation_cannot_complete_drain(self):
        self.host.reload.side_effect = lambda: setattr(self.host.workers, "return_value", {12})
        self.host.probe.return_value = (("first", "cert", "stale"), ("second", "cert", "stale"))
        with self.assertRaises(Blocked):
            native_fence.activate(self.owner, "op-42", {})

    def test_owner_lost_while_checking_new_config_stops_before_signal(self):
        def lose_owner(_):
            self.owner.check.side_effect = Blocked("lease lost")
        self.host.verify.side_effect = lose_owner
        with self.assertRaisesRegex(Blocked, "lease lost"):
            native_fence.activate(self.owner, "op-42", {})
        self.assertFalse(self.host.admitted.exists())
        self.host.reload.assert_not_called()


@unittest.skipUnless(sys.platform == "linux" and os.getenv("NGINX_BIN"), "isolated Noble fixture")
class NativeDrain(unittest.TestCase):
    def test_inflight_request_keeps_gate_closed_after_new_generation_serves(self):
        from test_host_ingress import HostIngress, NativeBinding
        fixture = HostIngress()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        root = fixture.root
        policy = root / "policy.inc"
        policy.write_text(f"location = / {{ return 200; }} location / {{ proxy_pass http://unix:{root}/backend.sock:; }}\n")
        (root / "admitted").touch()
        backend = self.enterContext(socket.socket(socket.AF_UNIX))
        backend.bind(str(root / "backend.sock"))
        (root / "backend.sock").chmod(0o666)
        backend.listen()
        backend.settimeout(4)
        fixture.start(f"include {policy};")
        replaced = threading.Event()
        resume = threading.Event()
        pid = int((root / "nginx.pid").read_text())

        class Local(native_fence._Host):
            admitted = root / "admitted"
            binary = Path(os.environ["NGINX_BIN"])
            command = [binary, "-p", root, "-e", "stderr", "-c", "test.conf"]

            def __init__(self, enrollment, operation):
                self.policy = policy
                self.probe = NativeBinding(fixture.hosts, operation, "127.0.0.1",
                                           fixture.ports, fixture.trust).check
                self.prepare()

            def master_pid(self):
                return pid

            def reload(self):
                # Lose the sole worker between the final census and SIGHUP.
                # nginx respawns it from the previous in-memory configuration.
                old, = self.workers()
                os.kill(old, signal.SIGTERM)
                for _ in range(100):
                    current = self.workers()
                    if current and old not in current:
                        replaced.set()
                        if not resume.wait(6):
                            raise TimeoutError("no request on replacement")
                        return super().reload()
                    threading.Event().wait(.02)
                raise TimeoutError("no replacement worker")

            def authenticate(self, installed):
                pass

        self.enterContext(patch.object(native_fence, "_Host", Local))
        with ThreadPoolExecutor(1) as pool:
            result = pool.submit(native_fence.activate, Mock(), "test-op", {}, timeout=5)
            self.assertTrue(replaced.wait(4))
            pending = self.enterContext(socket.create_connection(("127.0.0.1", fixture.ports[0]), 3))
            pending.sendall(b"GET /hold HTTP/1.1\r\nHost: sabalanerp.com\r\n\r\n")
            upstream = self.enterContext(backend.accept()[0])
            self.assertIn(b"GET /", upstream.recv(4096))
            resume.set()
            try:
                for _ in range(50):
                    if result.done():
                        result.result()
                        self.fail("admitted before drain")
                    try:
                        NativeBinding(fixture.hosts, "test-op", "127.0.0.1",
                                      fixture.ports, fixture.trust).check()
                        break
                    except ValueError:
                        threading.Event().wait(.05)
                else:
                    self.fail("no maintenance response")
                self.assertFalse(result.done())
            finally:
                upstream.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n")
                upstream.close()
            self.assertIn(b"200 OK", pending.recv(4096))
            check = result.result()
            self.assertEqual(len(check()), 2)
            (root / "admitted").touch()
            with self.assertRaises(Blocked):
                check()


class Enrollment(unittest.TestCase):
    def test_incomplete_or_unreviewed_enrollment_rejected_before_host_access(self):
        for evidence in ({}, {"format": "sabalan-native-recovery/v1", "policySha256": "0"*64}):
            with self.assertRaises(Blocked):
                native_fence.activate(Mock(), "op", evidence)
