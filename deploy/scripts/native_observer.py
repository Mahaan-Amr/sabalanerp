"""Read-only forced command on a separate observer host. No caller-supplied target."""
import asyncio
from ipaddress import IPv4Address
import json
import os
from pathlib import Path
import re

from host_ingress import NativeBinding


def observe(operation):
    if not re.fullmatch(r'[a-zA-Z0-9_-]{1,50}', operation):
        raise ValueError('Expected only the operation ID')
    address = IPv4Address(Path('/etc/sabalan-observer/address').read_text('ascii').strip())
    if not address.is_global or address.is_multicast:
        raise ValueError('Expected public ingress IPv4 address')
    binding = NativeBinding(('sabalanerp.com', 'inquiry.sabalanerp.com'), operation, address)
    if operation == 'readiness':
        return asyncio.run(asyncio.wait_for(binding.readiness(), 8))
    return binding.check()


if __name__ == '__main__':
    operation = os.environ['SSH_ORIGINAL_COMMAND']
    os.environ.clear()
    print(json.dumps(observe(operation), separators=(',', ':')))
