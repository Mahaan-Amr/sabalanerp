import asyncio
import socket
import ssl
import subprocess
import tempfile
import unittest
from pathlib import Path

from engine_fence import serve, arm, EdgeBinding


def listener():
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    sock.listen()
    return sock


class FenceTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.cert = self.root / "cert.pem"
        self.key = self.root / "key.pem"
        subprocess.run(["openssl", "req", "-x509", "-nodes", "-newkey", "ec",
                        "-pkeyopt", "ec_paramgen_curve:prime256v1", "-days", "1",
                        "-subj", "/CN=erp.test", "-addext",
                        "subjectAltName=DNS:erp.test,DNS:retired.test",
                        "-out", self.cert, "-keyout", self.key], check=True, capture_output=True)
        self.trust = ssl.create_default_context(cafile=str(self.cert))
        self.hosts = ("erp.test", "retired.test")
        arm(self.root, "op-17")

    async def test_writes_fenced_even_after_restart(self):
        for _ in range(2):
            sockets = listener(), listener()
            async with serve(self.root, sockets):
                for host in self.hosts:
                    for sock, tls in zip(sockets, (False, True)):
                        reader, writer = await asyncio.open_connection(
                            *sock.getsockname(), ssl=self.trust if tls else None,
                            server_hostname=host if tls else None)
                        writer.write(f"POST /api/order HTTP/1.1\r\nHost: {host}\r\nContent-Length: 1\r\n\r\nx".encode())
                        response = await asyncio.wait_for(reader.read(), 2)
                        writer.close()
                        await writer.wait_closed()
                        self.assertTrue(response.startswith(b"HTTP/1.1 503 "))
                        self.assertIn(b"\r\nX-Sabalan-Fence: op-17\r\n", response)
                        self.assertIn(b"\r\nCache-Control: no-store\r\n", response)

    async def test_no_rearm_or_partial_marker(self):
        with self.assertRaises(FileExistsError):
            arm(self.root, "next")
        (self.root / "operation").write_bytes(b"op-1")
        sockets = listener(), listener()
        for sock in sockets:
            self.addCleanup(sock.close)
        with self.assertRaises(ValueError):
            async with serve(self.root, sockets):
                self.fail("Accepted torn operation")

    async def test_header_injection_refused_before_creation(self):
        state = self.root / "other"
        state.mkdir()
        with self.assertRaises(ValueError):
            arm(state, "op\r\nX: forged")
        self.assertFalse((state / "operation").exists())

    def binding(self, sockets, operation="op-17", hosts=None):
        return EdgeBinding(hosts or self.hosts, operation, "127.0.0.1",
                           tuple(s.getsockname()[1] for s in sockets), self.trust)

    async def test_proof_pins_both_origins_and_listener_generation(self):
        for run in range(2):
            sockets = listener(), listener()
            async with serve(self.root, sockets):
                binding = self.binding(sockets)
                proof = await asyncio.to_thread(binding.check)
                self.assertEqual(len(set(proof)), 2)
                self.assertEqual(proof, await asyncio.to_thread(binding.check))
                if run:
                    self.assertNotEqual(proof[0][-1], previous[0][-1])
                previous = proof
                with self.assertRaises(ValueError):
                    await asyncio.to_thread(self.binding(sockets, "stale").check)
                with self.assertRaises(ssl.SSLCertVerificationError):
                    wrong = self.binding(sockets, hosts=("erp.test", "wrong.test"))
                    await asyncio.to_thread(wrong.check)

    async def test_cannot_mix_independent_http_and_https_instances(self):
        first = listener(), listener()
        second = listener(), listener()
        async with serve(self.root, first), serve(self.root, second):
            with self.assertRaises(ValueError):
                await asyncio.to_thread(self.binding((first[0], second[1])).check)

    async def test_activation_rejects_non_site_listeners(self):
        from engine_fence import site_listeners
        sockets = listener(), listener()
        for sock in sockets:
            self.addCleanup(sock.close)
        with self.assertRaises(ValueError):
            site_listeners(sockets)

    async def test_unresponsive_tls_peer_has_bounded_proof(self):
        sockets = listener(), listener()
        for sock in sockets:
            self.addCleanup(sock.close)
        with self.assertRaises(TimeoutError):
            await asyncio.to_thread(self.binding(sockets).check)
