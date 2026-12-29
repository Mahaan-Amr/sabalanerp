"""Read the browser output of a digest-pinned Sabalan OCI archive without running it."""
import hashlib
import json
from pathlib import Path
import re
import sys
import tarfile


def require(ok):
    if not ok:
        raise ValueError('ERP_FIRST_ARCHIVE_INVALID')


def extract(file, root, request):
    graph = request['graph']
    # Only ordinary compiler outputs enter an empty, operator-owned scratch
    # directory. Never extract archive paths, links or device nodes wholesale.
    root = Path(root)
    require(not root.is_symlink() and root.is_dir() and not list(root.iterdir()))
    with open(file, 'rb') as stream:
        require(hashlib.file_digest(stream, 'sha256').hexdigest() == graph['archiveSha256'])
        stream.seek(0)
        with tarfile.open(fileobj=stream, mode='r:') as archive:
            entries = {}
            for entry in archive:
                require(entry.name not in entries and len(entries) < 4096)
                entries[entry.name] = entry

            def blob(digest):
                require(re.fullmatch('sha256:[0-9a-f]{64}', digest))
                item = entries['blobs/sha256/' + digest[7:]]
                require(item.isfile() and item.size <= 512 * 1024**2)
                data = archive.extractfile(item)
                require(hashlib.file_digest(data, 'sha256').hexdigest() == digest[7:])
                data.seek(0)
                return data

            index = json.load(blob(graph['index']))
            target, = index['manifests']
            require(target['digest'] == graph['platform']
                    and target['platform'] == {'os': 'linux', 'architecture': 'amd64'})
            manifest = json.load(blob(graph['platform']))
            require(manifest['config']['digest'] == graph['config'])
            config = json.load(blob(graph['config']))
            require(config['rootfs']['diff_ids'] == graph['rootfsDiffIds'])
            labels = config['config']['Labels']
            require(labels['io.sabalan.browser.build-id'] == request['browser']
                    and labels['io.sabalan.performance.source-commit'] == request['commit']
                    and labels['io.sabalan.performance.source-hash'] == request['source'])
            require(len(manifest['layers']) == len(graph['rootfsDiffIds']) <= 128)
            total = count = files = 0
            for layer in manifest['layers']:
                require(layer['mediaType'].endswith('tar+gzip'))
                with tarfile.open(fileobj=blob(layer['digest']), mode='r|gz') as contents:
                    for member in contents:
                        count += 1
                        require(count < 500000 and contents.offset < 2 * 1024**3)
                        name = member.name.removeprefix('./')
                        require(not name.startswith('/') and all(p not in ('', '.', '..') for p in name.split('/')))
                        require(name not in ('.wh.app', '.wh..wh..opq', 'app/.wh..next-build', 'app/.wh..wh..opq'))
                        if name in ('app', 'app/.next-build'):
                            require(member.isdir())
                        if not name.startswith('app/.next-build/'):
                            continue
                        sub = name[len('app/.next-build/'):]
                        parts = sub.split('/')
                        require(not any(p.startswith('.wh.') for p in parts))
                        if sub in ('server', 'static'):
                            require(member.isdir())
                        if not (sub.startswith('static/') or sub in (
                                'BUILD_ID', 'browser-build-identity.json', 'required-server-files.json',
                                'routes-manifest.json', 'server/server-reference-manifest.json')):
                            continue
                        require(len(parts) <= 17 and all(re.fullmatch(r'[a-zA-Z0-9_@().\[\]$+,=-]+', p)
                                                       and p not in ('.', '..') for p in parts))
                        if member.isdir():
                            continue
                        files += 1
                        total += member.size
                        require(member.isfile() and member.size <= 32 * 1024**2
                                and total <= 264 * 1024**2 and files <= 20005)
                        target = root.joinpath(*parts)
                        target.parent.mkdir(parents=True, exist_ok=True)
                        with target.open('xb') as f:
                            f.write(contents.extractfile(member).read())


if __name__ == '__main__':
    extract(sys.argv[1], sys.argv[2], json.load(sys.stdin))
