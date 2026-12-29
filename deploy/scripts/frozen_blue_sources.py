"""Offline source inventory only. No target, mutation, lease or receipt interface."""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
BLUE = "f0957f6366df809c5e1ef52571d3385f98a383c9"
CONTROL = "324d79aa4ced77f375260e4392da07d6e3e1810f"
TREE = "05d29139268a7ef3b2a718fb6d8804ec7a6eed5b"
PREFIX = "6af61eefc035a0e625ddffb53a005ea581082bcf47650582539d55fe974bdd60"


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def git(*args, data=b""):
    return subprocess.check_output(
        ["git", "--no-lazy-fetch", "--no-replace-objects", *args], cwd=ROOT, input=data
    )


def digest(lines):
    return sha256("\n".join(lines).encode("ascii")).hexdigest()


def sql_hashes():
    require(git("rev-parse", BLUE + ":backend/prisma/migrations").decode().strip() == TREE,
            "unexpected migration tree")
    entries = {}
    for line in git("ls-tree", "-r", TREE).decode("ascii").splitlines():
        meta, path = line.split("\t")
        if path == "migration_lock.toml":
            continue
        require(re.fullmatch(r"\d{14}_\w+/migration\.sql", path)
                and meta.startswith("100644 blob "), "unexpected migration path")
        entries[path.split("/")[0]] = meta.split()[2]
    require(len(entries) == 556, "incomplete migration set")
    stream = BytesIO(git("cat-file", "--batch", data="".join(
        oid + "\n" for oid in entries.values()).encode("ascii")))
    hashes = {}
    for name, oid in entries.items():
        actual, kind, size = stream.readline().decode("ascii").split()
        require(actual == oid and kind == "blob", "unexpected SQL object")
        raw = stream.read(int(size))
        require(len(raw) == int(size) and stream.read(1) == b"\n", "short SQL object")
        hashes[name] = sha256(raw).hexdigest()
    require(not stream.read(), "unexpected SQL tail")
    return hashes


def inventory():
    require(git("rev-parse", CONTROL + ":deploy/scripts/native_direct_release.py")
            .decode().strip() == "d808e45571e3a8c922e77265aa33021218e8b9e9",
            "missing private controller reference")
    hashes = sql_hashes()
    source = git("cat-file", "blob", BLUE + ":backend/src/services/protectedBridgeMigrations.ts").decode()
    names = dict(re.findall(r"^const (\w+) = '(\d{14}_\w+)';", source, re.M))

    def manifest(key, count):
        body = source.split("const " + key + " = {\n", 1)[1].split("} as const;", 1)[0]
        order = []
        for line in body.splitlines():
            if not line.strip() or line.lstrip().startswith('//'):
                continue
            match = re.fullmatch(r"  (?:'(\w+)'|\[(\w+)\]): \['([0-9a-f]{64})', \d+\],", line)
            require(match, "unexpected manifest format " + line)
            literal, variable, expected = match.groups()
            name = literal or names[variable]
            require(hashes[name] == expected, "SQL mismatch " + name)
            order.append(name)
        require(len(order) == count, "incorrect manifest length")
        return order

    current = manifest("currentRelease", 109)
    accounting = manifest("offlineAccountingRelease", 7)
    reader = names["readerName"]
    require(f"const readerHash = '{hashes[reader]}';" in source, "reader mismatch")
    protected = current + accounting + [reader]
    prefix = sorted(hashes)[:439]
    require(set(prefix + protected) == set(hashes), "overlap or missing SQL")
    require(digest(f"{n}:{hashes[n]}" for n in prefix) == PREFIX, "seed boundary mismatch")
    ends = json.loads(source.split("const protectedReleaseEpochEnds = Object.freeze(", 1)[1]
                      .split(");", 1)[0])
    require(len(ends) == 34 and sorted(set(ends)) == ends and ends[0] > 0 and ends[-1] == 109,
            "unexpected epoch boundaries")
    sets = {end: digest(hashes[n] for n in protected[:end]) for end in ends + [116, 117]}
    require(f"accountingReleaseDigest = '{sets[116]}'" in source, "accounting order mismatch")
    return {
        "kind": "offline-source-inventory", "releaseAdmission": False,
        "blue": BLUE, "controllerReferenceOnly": CONTROL, "migrationTree": TREE,
        "seedPrefixSha256": PREFIX, "prefixOrder": prefix,
        "currentOrder": current, "atomicAccountingOrder": accounting, "reader": reader,
        "cumulativeSourceHashesByProtectedCount": sets,
    }


if __name__ == "__main__":
    require(len(sys.argv) == 1, "no target or options accepted")
    print(json.dumps(inventory(), indent=2))
