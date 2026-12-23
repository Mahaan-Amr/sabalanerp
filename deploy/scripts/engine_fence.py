"""Independent maintenance-only listener. No forwarding, disarm or port takeover."""
import asyncio
import os
import re
import secrets
import ssl
from contextlib import AsyncExitStack, asynccontextmanager


def validate(operation):
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", operation):
        raise ValueError("Invalid fence operation")


def arm(root, operation):
    """Called under protected ownership in a private persistent directory."""
    validate(operation)
    with (root / "operation").open("xb", buffering=0) as marker:
        if marker.write(operation.encode() + b"\n") != len(operation) + 1:
            raise OSError("Incomplete fence marker")
        os.fsync(marker.fileno())
    if os.name == "posix":
        fd = os.open(root, os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def reply(operation, instance):
    return ("HTTP/1.1 503 Service Unavailable\r\n"
            f"X-Sabalan-Fence: {operation}\r\nX-Sabalan-Instance: {instance}\r\n"
            "Cache-Control: no-store\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").encode()


@asynccontextmanager
async def serve(root, sockets):
    plain, secure = sockets
    with (root / "operation").open("rb") as marker:
        record = marker.read(130)
    if not record.endswith(b"\n"):
        raise ValueError("Incomplete fence marker")
    operation = record[:-1].decode("ascii")
    validate(operation)
    response = reply(operation, secrets.token_hex(16))
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(root / "cert.pem", root / "key.pem", password=b"")

    async def reject(reader, writer):
        try:
            async with asyncio.timeout(3):
                await reader.readuntil(b"\r\n\r\n")
                writer.write(response)
                await writer.drain()
        except (OSError, EOFError, asyncio.LimitOverrunError):
            pass
        finally:
            writer.close()

    async with AsyncExitStack() as stack:
        for sock, context in ((plain, None), (secure, tls)):
            server = await asyncio.start_server(
                reject, sock=sock, ssl=context, limit=16384,
                ssl_handshake_timeout=3 if context else None,
                ssl_shutdown_timeout=2 if context else None)
            await stack.enter_async_context(server)
        yield


class EdgeBinding:
    """Supervisor callback for one prequalified dedicated IP and two TLS names."""
    def __init__(self, hosts, operation, address, ports=(80, 443), trust=None):
        from ipaddress import ip_address
        validate(operation)
        if (len(hosts) != 2 or len(set(hosts)) != 2 or
                not all(re.fullmatch(r"[a-z0-9-]+(?:\.[a-z0-9-]+)+", h) for h in hosts)):
            raise ValueError("Expected distinct origins")
        self.hosts = tuple(hosts)
        self.operation = operation
        self.address = str(ip_address(address))
        self.ports = tuple(ports)
        self.trust = trust or ssl.create_default_context()

    def check(self):
        return asyncio.run(self._check())

    async def _check(self):
        if not self.trust.check_hostname or self.trust.verify_mode != ssl.CERT_REQUIRED:
            raise ValueError("Certificate verification required")
        return await asyncio.wait_for(self._round(), 4)

    async def _round(self):
        http, https = self.ports
        generation = None
        result = []
        for host in self.hosts:
            for port, tls in ((https, self.trust), (http, None)):
                instance, fingerprint = await self._observe(host, port, tls)
                if generation is not None and generation != instance:
                    raise ValueError("Different fence instances")
                generation = instance
                if tls:
                    result.append((host, self.operation, self.address, self.ports, fingerprint, instance))
        return tuple(result)

    async def _observe(self, host, port, tls):
        from hashlib import sha256
        reader, writer = await asyncio.open_connection(
            self.address, port, ssl=tls, server_hostname=host if tls else None, limit=1024)
        try:
            writer.write((f"GET /?maintenance_probe={secrets.token_hex(16)} HTTP/1.1\r\n"
                          f"Host: {host}\r\nConnection: close\r\nCache-Control: no-cache\r\n\r\n").encode())
            await writer.drain()
            data = await reader.readuntil(b"\r\n\r\n")
            match = re.search(rb"X-Sabalan-Instance: ([a-f0-9]{32})\r\n", data)
            if not match or data != reply(self.operation, match[1].decode()):
                raise ValueError("Unproven maintenance response")
            peer = writer.get_extra_info("ssl_object")
            return match[1].decode(), sha256(peer.getpeercert(True)).hexdigest() if tls else None
        finally:
            writer.transport.abort()


def site_listeners(sockets):
    import socket
    from ipaddress import ip_address
    plain, secure = sorted(sockets, key=lambda s: s.getsockname()[1])
    address = plain.getsockname()[0]
    if (plain.getsockname() != (address, 80) or secure.getsockname() != (address, 443)
            or ip_address(address).is_unspecified or ip_address(address).is_loopback
            or not all(s.family == socket.AF_INET and s.type == socket.SOCK_STREAM
                       and s.getsockopt(socket.SOL_SOCKET, socket.SO_ACCEPTCONN)
                       for s in (plain, secure))):
        raise ValueError("Expected dedicated IPv4 listeners")
    return plain, secure


async def activated():
    import socket
    from pathlib import Path
    if os.getenv("LISTEN_PID") != str(os.getpid()) or os.getenv("LISTEN_FDS") != "2":
        raise RuntimeError("Requires systemd activation")
    root = Path(os.environ["CREDENTIALS_DIRECTORY"])
    with socket.socket(fileno=3) as first, socket.socket(fileno=4) as second:
        async with serve(root, site_listeners((first, second))):
            await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(activated())
