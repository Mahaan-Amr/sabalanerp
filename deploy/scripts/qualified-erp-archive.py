"""Package a BuildKit OCI export and qualify the exact Docker-loadable bytes."""

import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import sys
import tarfile

sys.dont_write_bytecode = True
index_type = 'application/vnd.oci.image.index.v1+json'
manifest_type = 'application/vnd.oci.image.manifest.v1+json'


def blob(digest):
    assert re.fullmatch(r'sha256:[a-f0-9]{64}', digest)
    return 'blobs/sha256/' + digest[7:]


def archive_json(archive, name):
    entry = archive.getmember(name)
    assert entry.isfile() and 0 < entry.size <= 1024 ** 2
    return json.load(archive.extractfile(entry))


def reference(role, browser_id):
    assert role in ('backend', 'frontend')
    assert re.fullmatch(r'erp_[a-f0-9]{32}', browser_id)
    return f'docker.io/library/sabalanerp-{role}:qualified-{browser_id}'


def named_index(digest, size, role, browser_id):
    ref = reference(role, browser_id)
    return {'mediaType': index_type, 'digest': digest, 'size': size, 'annotations': {
        'io.containerd.image.name': ref, 'org.opencontainers.image.ref.name': ref.split(':')[-1],
    }}


def docker_manifest(manifest, role, browser_id):
    return [{'Config': blob(manifest['config']['digest']), 'RepoTags': [reference(role, browser_id)],
             'Layers': [blob(row['digest']) for row in manifest['layers']]}]


def encoded(value):
    return json.dumps(value, separators=(',', ':')).encode()


def package_archive(raw, destination, role, browser_id):
    with tarfile.open(raw, 'r:') as source:
        [platform] = archive_json(source, 'index.json')['manifests']
        if platform['mediaType'] == index_type:
            [platform] = archive_json(source, blob(platform['digest']))['manifests']
        assert platform['mediaType'] == manifest_type
        manifest_name = blob(platform['digest'])
        manifest = archive_json(source, manifest_name)
        config_name = blob(manifest['config']['digest'])
        config = archive_json(source, config_name)
        assert config['os'] == 'linux' and config['architecture'] == 'amd64'
        platform = {**{key: platform[key] for key in ('mediaType', 'digest', 'size')},
                    'platform': {'os': 'linux', 'architecture': 'amd64'}}
        index = encoded({'schemaVersion': 2, 'mediaType': index_type, 'manifests': [platform]})
        identity = 'sha256:' + hashlib.sha256(index).hexdigest()
        named = named_index(identity, len(index), role, browser_id)
        members = {manifest_name, config_name}
        members.update(blob(row['digest']) for row in manifest['layers'])
        fd = os.open(destination, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o400)
        with os.fdopen(fd, 'wb') as file:
            with tarfile.open(fileobj=file, mode='w', format=tarfile.USTAR_FORMAT) as output:
                def add(name, data, size):
                    entry = tarfile.TarInfo(name)
                    entry.size, entry.mode = size, 0o400
                    output.addfile(entry, data)
                metadata = {'oci-layout': encoded({'imageLayoutVersion': '1.0.0'}),
                            'index.json': encoded({'schemaVersion': 2, 'mediaType': index_type, 'manifests': [named]}),
                            'manifest.json': encoded(docker_manifest(manifest, role, browser_id)), blob(identity): index}
                for name, data in metadata.items():
                    add(name, io.BytesIO(data), len(data))
                for name in sorted(members):
                    entry = source.getmember(name)
                    assert entry.isfile()
                    with source.extractfile(entry) as data:
                        add(name, data, entry.size)
            file.flush()
            os.fsync(file.fileno())
        return identity


def qualify(archive, image, role, browser_id, layer_sizes=None):
    spec = importlib.util.spec_from_file_location('maintenance_image_archive',
        Path(__file__).with_name('maintenance-image-archive.py'))
    observer = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(observer)
    before = Path(archive).stat()
    observed = observer.observe(archive, image, role, measure_expanded=True, layer_sizes=layer_sizes)
    graph = observed['graph']
    result = {'archiveGraph': graph, 'browser': observed['browser'],
              'uncompressedBytes': graph.pop('uncompressedBytes')}
    with tarfile.open(archive, 'r:') as outer:
        manifest = archive_json(outer, blob(graph['platform']))
        if layer_sizes is not None:
            for row, layer in zip(layer_sizes, manifest['layers'], strict=True):
                assert outer.getmember(blob(layer['digest'])).size == layer['size']
                row.update(digest=layer['digest'], compressed=layer['size'])
        [descriptor] = archive_json(outer, 'index.json')['manifests']
        assert descriptor == named_index(descriptor['digest'], descriptor['size'], role, browser_id)
        assert descriptor['digest'] == image
        [platform] = archive_json(outer, blob(image))['manifests']
        assert platform['digest'] == graph['platform']
        assert archive_json(outer, 'manifest.json') == docker_manifest(manifest, role, browser_id)
        allowed = {'index.json', 'oci-layout', 'manifest.json', blob(image),
                   blob(graph['platform']), blob(graph['config'])}
        allowed.update(blob(row['digest']) for row in manifest['layers'])
        assert set(outer.getnames()) == allowed
        result['labels'] = archive_json(outer, blob(graph['config']))['config']['Labels']
    if role == 'backend':
        identity = 'opt/recovery-postgres-root/identity.json'
        result['recoveryPostgres'] = json.loads(observer.read_final_files(archive, graph, {identity})[identity])['imageId']
    after = Path(archive).stat()
    pin = lambda row: (row.st_dev, row.st_ino, row.st_size, row.st_mtime_ns, row.st_ctime_ns)
    assert pin(before) == pin(after), 'QUALIFIED_ARCHIVE_CHANGED'
    return result


if __name__ == '__main__':
    action, *args = sys.argv[1:]
    assert len(args) == 4
    if action == 'package':
        print(package_archive(*args))
    elif action == 'measure-install':
        layers = []
        print(json.dumps(dict(observed=qualify(*args, layer_sizes=layers), layers=layers)))
    elif action == 'qualified':
        print(json.dumps(qualify(*args)))
    else:
        raise ValueError('QUALIFIED_ARCHIVE_ACTION_INVALID')
