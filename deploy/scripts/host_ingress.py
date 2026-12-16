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

    async def _observe(self, host, port, tls):
        reader, writer = await asyncio.open_connection(
            self.address, port, ssl=tls, server_hostname=host if tls else None, limit=2048)
        try:
            writer.write((f"GET /?maintenance_probe={secrets.token_hex(16)} HTTP/1.1\r\n"
                          f"Host: {host}\r\nConnection: close\r\nCache-Control: no-cache\r\n\r\n").encode())
            await writer.drain()
            data = await reader.readuntil(b"\r\n\r\n")
            lines = data.decode("ascii").split("\r\n")
            headers = {}
            for line in lines[1:-2]:
                name, value = line.split(": ", 1)
                if name.lower() in headers:
                    raise ValueError("Duplicate response header")
                headers[name.lower()] = value
            instance = headers.get("x-sabalan-instance", "")
            if (lines[0] != "HTTP/1.1 503 Service Temporarily Unavailable"
                    or headers.get("x-sabalan-fence") != self.operation
                    or headers.get("cache-control") != "no-store"
                    or not re.fullmatch("[0-9a-f]{32}", instance)):
                raise ValueError("Unproven native maintenance response")
            peer = writer.get_extra_info("ssl_object")
            return instance, hashlib.sha256(peer.getpeercert(True)).hexdigest() if tls else None
        finally:
            writer.close()
            await writer.wait_closed()
