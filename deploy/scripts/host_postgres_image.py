"""Validate and flatten one offline OCI layout without executing image code."""
import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile

from host_postgres import check_digest, require

MANIFEST = "sha256:f93ddcbeeaf7cd05cc2d764f6d29a3501fe820c6abe1997e31ce967f277ed984"
CONFIG = "sha256:15283455b75304c90f51bf16b42c272a25fb52807945dc24830ec88e63cd896d"


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def validate(root, manifest_id, config_id):
    def checked(path):
        require(path.resolve(strict=True) == path and path.is_file(), "unsafe layout path")
        return path

    def blob(descriptor):
        identity = descriptor["digest"]
        require(re.fullmatch("sha256:[0-9a-f]{64}", identity), "invalid digest")
        path = checked(root / "blobs/sha256" / identity[7:])
        require(path.stat().st_size == descriptor["size"], "size mismatch")
        check_digest(path, identity[7:])
        return path

    require(json.loads(checked(root / "oci-layout").read_bytes())["imageLayoutVersion"] == "1.0.0",
            "OCI layout version")
    index = json.loads(checked(root / "index.json").read_bytes())
    require(index["schemaVersion"] == 2 and len(index["manifests"]) == 1, "single image required")
    descriptor = index["manifests"][0]
    require(descriptor["digest"] == manifest_id and
            descriptor["annotations"]["org.opencontainers.image.ref.name"] == "pinned",
            "pinned manifest required")
    manifest = json.loads(blob(descriptor).read_bytes())
    require(manifest["schemaVersion"] == 2 and manifest["config"]["digest"] == config_id,
            "config mismatch")
    config = json.loads(blob(manifest["config"]).read_bytes())
    ids = config["rootfs"]["diff_ids"]
    require(config["os"] == "linux" and config["architecture"] == "amd64" and
            config["rootfs"]["type"] == "layers" and 0 < len(ids) == len(manifest["layers"]) <= 64,
            "platform or layers")
    total = 0
    for layer, diff in zip(manifest["layers"], ids):
        path = blob(layer)
        encoding = layer["mediaType"]
        require(encoding in ("application/vnd.oci.image.layer.v1.tar+gzip",
                             "application/vnd.oci.image.layer.v1.tar"), "layer format")
        with (gzip.open if encoding.endswith("+gzip") else open)(path, "rb") as src:
            h = hashlib.sha256()
            while chunk := src.read(1024 * 1024):
                total += len(chunk)
                require(total <= 2 << 30, "expansion limit")
                h.update(chunk)
        require(diff == "sha256:" + h.hexdigest(), "layer content/order")


def inventory(root):
    result = {}
    links = {}
    for path in sorted([root, *root.rglob("*")]):
        info = path.lstat()
        name = path.relative_to(root).as_posix()
        if stat.S_ISREG(info.st_mode):
            value = (digest(path), links.setdefault((info.st_dev, info.st_ino), name))
        elif stat.S_ISLNK(info.st_mode):
            value = os.readlink(path)
        else:
            require(stat.S_ISDIR(info.st_mode), "unexpected special file")
            value = None
        attrs = {}
        if hasattr(os, "listxattr"):
            attrs = {key: os.getxattr(path, key, follow_symlinks=False)
                     for key in os.listxattr(path, follow_symlinks=False)}
        result[name] = (info.st_mode, info.st_uid, info.st_gid, value, attrs)
    return result


def verify_root(entries):
    require(entries["."][:3] == (stat.S_IFDIR | 0o755, 0, 0), "invalid image root")


def build(oci, output):
    require(os.getuid() == 0 and output.name == "runtime.raw", "root and runtime.raw required")
    os.umask(0o077)
    for path in (oci, output.parent):
        require(path.resolve(strict=True) == path and path.is_dir() and ":" not in str(path),
                "absolute real directory required")
        for parent in (path, *path.parents):
            require(parent.stat().st_uid == 0 and not parent.stat().st_mode & 0o022,
                    "trusted ancestors required")
    require(not output.parent.stat().st_mode & 0o077 and not os.path.lexists(output),
            "private fresh destination required")
    validate(oci, MANIFEST, CONFIG)

    def run(*cmd):
        subprocess.run(cmd, check=True, env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"},
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)

    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        bundle = Path(tmp) / "bundle"
        image = Path(tmp) / "root.raw"
        restored = Path(tmp) / "readback"
        run("/usr/bin/umoci", "unpack", "--image", str(oci) + ":pinned", bundle)
        validate(oci, MANIFEST, CONFIG)
        root = bundle / "rootfs"
        for name in ("postgres", "pg_ctl", "pg_controldata", "psql"):
            binary = root / "usr/local/bin" / name
            require(binary.resolve(strict=True) == binary and binary.is_file() and
                    binary.stat().st_mode & 0o001, "missing PG executable")
        data = root / "var/lib/postgresql/data"
        require(data.resolve(strict=True) == data and data.is_dir() and not any(data.iterdir()),
                "empty PGDATA mountpoint required")
        # Only the synthetic bundle root inherits the private build umask.
        root.chmod(0o755)
        before = inventory(root)
        verify_root(before)
        run("/usr/bin/mksquashfs", root, image, "-noappend", "-no-progress", "-processors", "2")
        run("/usr/bin/unsquashfs", "-strict-errors", "-processors", "2", "-d", restored, image)
        after = inventory(restored)
        verify_root(after)
        require(before == after, "runtime filesystem readback differs")
        image.chmod(0o600)
        identity = digest(image)
        os.link(image, output)
    check_digest(output, identity)
    return identity


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("oci", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    print(build(args.oci, args.output))
