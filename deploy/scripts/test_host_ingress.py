import os
import socket
import ssl
import tempfile
import time
from http.client import HTTPResponse

import subprocess
import unittest
from pathlib import Path

import yaml

from host_ingress import NativeBinding, render_fence


class PrivateIngress(unittest.TestCase):
    def test_listener_drift_emits_no_private_config(self):
        template = Path("deploy/nginx/conf.d/erp-only.conf.template").read_text()
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "changed"
            for replacement in ("listen 443 ssl default_server;", "listen [::]:443 ssl;",
                                "listen 443 ssl; listen 8080;", "listen 443 ssl;\n listen\n 8443;",
                                "listen 443 ssl;\n listen 80;", ""):
                path.write_text(template.replace("listen 443 ssl;", replacement, 1))
                with self.subTest(replacement=replacement):
                    result = subprocess.run(["sh", "deploy/host-ingress/private.sh", path], capture_output=True)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertEqual(result.stdout, b"")

    def test_only_socket_for_tls_and_no_published_ports(self):
        class Overlay(yaml.SafeLoader):
            pass

        Overlay.add_constructor("!reset", lambda parser, node: ("reset", parser.construct_sequence(node)))
        service = yaml.load(Path("docker-compose.host-ingress.yml").read_text(), Loader=Overlay)["services"]["nginx"]
        self.assertEqual(service["ports"], ("reset", []))
        self.assertIn("/run/sabalan-ingress:/run/sabalan-ingress", service["volumes"])
        private = subprocess.check_output(
            ["sh", "deploy/host-ingress/private.sh", "deploy/nginx/conf.d/erp-only.conf.template"],
            text=True)
        self.assertEqual([line.strip() for line in private.splitlines() if line.strip().startswith("listen ")],
                         ["listen 127.0.0.1:80;"] * 2 + ["listen unix:/run/sabalan-ingress/upstream.sock ssl;"] * 2)
        self.assertIn("set_real_ip_from unix:;", private)
        self.assertEqual(private.count("proxy_set_header X-Forwarded-For $remote_addr;"), 3)
        self.assertIn("return 410;", private)
        self.assertIn("proxy_set_header Upgrade $http_upgrade;", private)
        self.assertIn("include /etc/nginx/maintenance-check.conf;", private)

class HostIngress(unittest.TestCase):
    hosts = ("sabalanerp.com", "inquiry.sabalanerp.com")

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.root.chmod(0o755)
        self.cert = self.root / "fullchain.pem"
        subprocess.run(["openssl", "req", "-x509", "-nodes", "-newkey", "ec",
                        "-pkeyopt", "ec_paramgen_curve:prime256v1", "-days", "1",
                        "-subj", "/CN=sabalanerp.com", "-addext",
                        "subjectAltName=DNS:sabalanerp.com,DNS:inquiry.sabalanerp.com",
                        "-out", self.cert, "-keyout", self.root / "privkey.pem"],
                       check=True, capture_output=True)
        self.trust = ssl.create_default_context(cafile=str(self.cert))
        self.ports = []
        for _ in range(2):
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                self.ports.append(sock.getsockname()[1])

    def start(self, policy, private=""):
        config = Path("deploy/host-ingress/edge.conf").read_text() + private
        config = config.replace("include /etc/sabalan-ingress/policy.inc;", policy)
        for path in ("/etc/letsencrypt/live/sabalanerp.com", "/run/sabalan-ingress",
                     "/run/sabalan-policy", "/etc/ssl/certs"):
            config = config.replace(path, str(self.root))
        (self.root / "ca-certificates.crt").write_bytes(self.cert.read_bytes())
        for port, target in zip((80, 443), self.ports):
            config = config.replace(f"listen {port}", f"listen 127.0.0.1:{target}")
        prefix = "pid nginx.pid; error_log stderr crit; events {} http { access_log off;\n"
        for kind in ("client_body", "proxy", "fastcgi", "uwsgi", "scgi"):
            prefix += f"{kind}_temp_path {kind};\n"
        (self.root / "test.conf").write_text(prefix + config + "}")
        proc = subprocess.Popen([os.environ.get("NGINX_BIN", "nginx"), "-p", self.root,
                                 "-e", "stderr", "-c", "test.conf", "-g", "daemon off;"])
        self.addCleanup(proc.wait, 4)
        self.addCleanup(proc.terminate)
        for _ in range(100):
            self.assertIsNone(proc.poll())
            try:
                with socket.create_connection(("127.0.0.1", self.ports[0]), 1):
                    return
            except ConnectionRefusedError:
                time.sleep(.02)
        self.fail("Listener unavailable")

    def status(self, host, tls, method="POST", path="/api/write"):
        with socket.create_connection(("127.0.0.1", self.ports[int(tls)]), 2) as raw:
            with self.trust.wrap_socket(raw, server_hostname=host) if tls else raw as conn:
                conn.sendall(f"{method} {path} HTTP/1.1\r\nHost: {host}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".encode())
                with HTTPResponse(conn) as response:
                    response.begin()
                    return response.status

    def test_native_fence_without_docker(self):
        self.start(render_fence("op-17"))
        for host in self.hosts:
            for tls in (False, True):
                self.assertEqual(self.status(host, tls), 503)
        def observe(op):
            return NativeBinding(self.hosts, op, "127.0.0.1", self.ports, self.trust).check()
        self.assertEqual(len(observe("op-17")), 2)
        with self.assertRaises(ValueError):
            observe("different")

    def test_normal_requires_admission_and_a_healthy_private_socket(self):
        self.start(Path("deploy/host-ingress/normal.inc").read_text())
        permit = self.root / "admitted"
        for host in self.hosts:
            self.assertEqual(self.status(host, False), 503)
            self.assertEqual(self.status(host, True), 503)
        permit.touch()
        for host in self.hosts:
            self.assertEqual(self.status(host, False, "GET"), 301)
            self.assertEqual(self.status(host, True), 503)
        permit.unlink()
        self.assertEqual(self.status(self.hosts[0], False), 503)

    def test_normal_routes_over_authenticated_socket(self):
        private = subprocess.check_output(
            ["sh", "deploy/host-ingress/private.sh", "deploy/nginx/conf.d/erp-only.conf.template"],
            text=True)
        for tag, host in zip(("${DOMAIN}", "${INQUIRY_DOMAIN}"), self.hosts):
            private = private.replace(tag, host)
        # Adapt only container-specific dependencies to the Noble fixture.
        private = private.replace("http2 on;", "").replace("listen 127.0.0.1:80;", "listen unix:" + str(self.root / "health.sock") + ";")
        private = private.replace("include /etc/nginx/maintenance-check.conf;", "")
        private = private.replace("backend:5000", "127.0.0.1:1").replace("frontend:3000", "127.0.0.1:1")
        self.start(Path("deploy/host-ingress/normal.inc").read_text(), private)
        (self.root / "admitted").touch()
        self.assertEqual(self.status(self.hosts[0], True, "GET", "/healthz"), 200)
        self.assertEqual(self.status(self.hosts[1], True, "GET", "/"), 410)
        self.assertEqual(self.status(self.hosts[1], True), 410)
