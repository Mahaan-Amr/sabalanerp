"""Offline maintenance policy renderer and observer for Noble Nginx."""
import asyncio
import hashlib
import re
import secrets

from engine_fence import EdgeBinding, validate


def render_fence(operation):
    validate(operation)
    return f"""add_header X-Sabalan-Fence {operation} always;
add_header X-Sabalan-Instance {secrets.token_hex(16)} always;
add_header Cache-Control no-store always;
return 503;
"""


class NativeBinding(EdgeBinding):
    """Observe a policy generation, not a process or container identity."""

    async def _request(self, host, port, tls, path, *, readiness=False):
        reader, writer = await asyncio.open_connection(
            self.address, port, ssl=tls, server_hostname=host if tls else None, limit=8192 if readiness else 2048)
        try:
            writer.write((f"GET {path} HTTP/1.1\r\n"
                          f"Host: {host}\r\nConnection: close\r\nCache-Control: no-cache\r\n\r\n").encode())
            await writer.drain()
            data = await reader.readuntil(b"\r\n\r\n")
            lines = data.decode("ascii").split("\r\n")
            headers = {}
            for line in lines[1:-2]:
                name, value = line.split(": ", 1)
                if readiness and name.lower() == "content-type":
                    continue
                if name.lower() in headers:
                    raise ValueError("Duplicate response header")
                headers[name.lower()] = value
            peer = writer.get_extra_info("ssl_object")
            digest = hashlib.sha256(peer.getpeercert(True)).hexdigest() if tls else None
            return lines[0], headers, digest
        finally:
            writer.transport.abort()

    async def _observe(self, host, port, tls):
        status, headers, digest = await self._request(
            host, port, tls, f"/?maintenance_probe={secrets.token_hex(16)}")
        instance = headers.get("x-sabalan-instance", "")
        if (status != "HTTP/1.1 503 Service Temporarily Unavailable"
                or headers.get("x-sabalan-fence") != self.operation
                or headers.get("cache-control") != "no-store"
                or not re.fullmatch("[0-9a-f]{32}", instance)):
            raise ValueError("Unproven native maintenance response")
        return instance, digest

    async def readiness(self):
        rows = []
        http, https = self.ports
        for host, code in zip(self.hosts, (200, 410)):
            status, headers, _ = await self._request(host, http, None, "/", readiness=True)
            if (not status.startswith("HTTP/1.1 301 ")
                    or headers.get("location") != f"https://{host}/"):
                raise ValueError("Unexpected public redirect")
            status, _, digest = await self._request(host, https, self.trust, "/healthz", readiness=True)
            if not status.startswith(f"HTTP/1.1 {code} "):
                raise ValueError("Unexpected public health")
            rows.append([host, self.address, 301, code, digest])
        return {"readiness": rows}
