"""Read the three compiled delivery modules as inert bytes. Never import them here."""
import hashlib
import json
import re
import sys
import tarfile


def require(ok):
    if not ok:
        raise ValueError('ERP_FIRST_MODULES_INVALID')


def delivery_modules(file, request):
    graph = request['graph']
    found = {}
    paths = {'app/dist/services/' + name + '.js': key for key, name in (
        ('notice', 'contractCancellationNotice'), ('policy', 'contractCancellationNoticePolicy'),
        ('submission', 'smsSubmission'))}
    parents = ('app', 'app/dist', 'app/dist/services')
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
            require(labels['io.sabalan.performance.source-commit'] == request['commit']
                    and labels['io.sabalan.performance.source-hash'] == request['source'])
            require(len(manifest['layers']) == len(graph['rootfsDiffIds']) <= 128)
            count = 0
            for layer in manifest['layers']:
                with tarfile.open(fileobj=blob(layer['digest']), mode='r|*') as data:
                    for member in data:
                        count += 1
                        require(count < 500000 and data.offset < 2 * 1024**3)
                        if member.name == '.' and member.isdir():
                            continue
                        name = member.name.removeprefix('./')
                        require(all(part not in ('', '.', '..') for part in name.split('/')))
                        if name in parents:
                            require(member.isdir())
                        parent, _, base = name.rpartition('/')
                        if parent in ('', *parents) and base.startswith('.wh.'):
                            hidden = (parent + '/' if parent else '') + base[4:]
                            require(base != '.wh..wh..opq' and hidden not in parents and hidden not in paths)
                        if name in paths:
                            key = paths[name]
                            require(key not in found and member.isfile() and 0 < member.size <= 128 * 1024)
                            found[key] = data.extractfile(member).read().decode('utf8')
    require(set(found) == set(paths.values()))
    return found


if __name__ == '__main__':
    print(json.dumps(delivery_modules(sys.argv[1], json.load(sys.stdin))))
