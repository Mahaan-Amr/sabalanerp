"""Verify the complete uncompressed COPY layer. Never extract paths onto the host."""
import hashlib
import io
import json
import sys
import tarfile


def require(condition):
    if not condition:
        raise ValueError("synthetic layer mismatch")


def verify(raw, rows, runtime=None):
    directories = {"app", "app/dist", "app/dist/scripts", "app/dist/services"}
    expected = {"app/" + row["file"]: row for row in rows}
    if runtime is None:
        require(len(expected) == len(rows) == 10 and len(raw) == 320000)
    else:
        require(len(expected) == len(rows) == 12 and len(raw) == runtime and 320000 < runtime <= 1048576)
        require("app/dist/scripts/deployment-synthetic-acl.js" in expected)
        require("app/dist/services/protectedDatabaseRoleRecovery.js" in expected)
    seen = set()
    total = 0
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as layer:
        for member in layer:
            name = member.name
            require(name not in seen and not member.linkname and not member.issparse())
            seen.add(name)
            if member.isdir():
                require(name in directories and member.size == 0)
                continue
            require(member.type in (tarfile.REGTYPE, tarfile.AREGTYPE) and name in expected)
            row = expected.pop(name)
            require(member.size == row["bytes"] and not member.mode & 0o7000)
            data = layer.extractfile(member).read()
            require(len(data) == member.size and hashlib.sha256(data).hexdigest() == row["sha256"])
            total += member.size
        require(not expected and total == (308543 if runtime is None else sum(r["bytes"] for r in rows)))
        require(len(raw) - layer.offset >= 1024 and not any(raw[layer.offset:]))
    return {"layerBytes": len(raw), "payloadBytes": total, "files": len(rows)}


if __name__ == "__main__":
    print(json.dumps(verify(sys.stdin.buffer.read(1048577), json.loads(sys.argv[1]), *map(int, sys.argv[2:]))))
