"""Read-only, single-host cold inspection. No mount, recovery, extraction or guest execution."""
import ctypes as c
from ctypes import wintypes as w
import hashlib
import json
import re
from pathlib import Path
import struct
import sys
import uuid
import winreg

BASE = Path(r'D:\WSL\sabalanerp-qa-2404')
FILE = BASE/'ext4.vhdx'
SIZE = 73099378688
STAMP = 639338229668911591
REG = r'Software\Microsoft\Windows\CurrentVersion\Lxss'
GUID = '{cbd0dbac-8ee7-4174-b9fd-b074c5374279}'
M = 1 << 20


def require(ok, stage):
    if not ok:
        raise ValueError(stage)


def registration():
    matches = []
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, REG) as keys:
        for i in range(winreg.QueryInfoKey(keys)[0]):
            name = winreg.EnumKey(keys, i)
            with winreg.OpenKey(keys, name) as key:
                values = dict(winreg.EnumValue(key, j)[:2] for j in range(winreg.QueryInfoKey(key)[1]))
            base = values.get('BasePath', '').removeprefix('\\\\?\\')
            if values.get('DistributionName', '').lower() == 'sabalanerp-qa' or Path(base) == BASE:
                require(name == GUID and base == str(BASE) and values['DistributionName'] == 'sabalanerp-qa'
                        and values['VhdFileName'] == FILE.name and values['Version'] == 2
                        and values['Flavor'] == 'ubuntu' and values['OsVersion'] == '24.04', 'registration')
                matches.append(name)
    require(matches == [GUID], 'unique-registration')
    for p in (BASE.parent, BASE, FILE):
        require(not p.lstat().st_file_attributes & 1024, 'reparse')
    require(FILE.resolve() == FILE and FILE.stat().st_nlink == 1, 'source')


class FileInfo(c.Structure):
    _fields_ = [('attr', w.DWORD), ('created', w.FILETIME), ('access', w.FILETIME),
                ('written', w.FILETIME), ('volume', w.DWORD), ('high', w.DWORD),
                ('low', w.DWORD), ('links', w.DWORD), ('indexHigh', w.DWORD), ('indexLow', w.DWORD)]


def bind(k, handle):
    info = FileInfo()
    require(k.GetFileInformationByHandle(handle, c.byref(info)), 'file-info')
    ticks = (info.written.dwHighDateTime << 32) + info.written.dwLowDateTime + 504911232000000000
    require(not info.attr & (1024 | 16) and info.links == 1 and (info.high << 32)+info.low == SIZE
            and ticks == STAMP, 'handle-metadata')
    final = c.create_unicode_buffer(512)
    require(0 < k.GetFinalPathNameByHandleW(handle, final, len(final), 0) < len(final)
            and final.value == '\\\\?\\' + str(FILE), 'handle-path')
    return info.volume, info.indexHigh, info.indexLow


def inspect():
    require(sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode, 'flags')
    registration()
    k = c.WinDLL('kernel32', use_last_error=True)
    k.CreateFileW.restype = w.HANDLE
    # GENERIC_READ, share NONE, OPEN_EXISTING, OPEN_REPARSE_POINT.
    h = w.HANDLE(k.CreateFileW(str(FILE), 0x80000000, 0, None, 3, 0x00200000, None))
    require(h.value not in (None, w.HANDLE(-1).value), 'exclusive-open')
    try:
        ident = bind(k, h)
        registration()

        def read(at, n):
            require(0 <= at and 0 < n <= 16*M and at+n <= SIZE, 'physical-bounds')
            data = c.create_string_buffer(n)
            got = w.DWORD()
            require(k.SetFilePointerEx(h, c.c_longlong(at), None, 0)
                    and k.ReadFile(h, data, n, c.byref(got), None) and got.value == n, 'physical-read')
            return data.raw

        result = examine(read)
        require(bind(k, h) == ident, 'identity-drift')
        return result
    finally:
        k.CloseHandle(h)


def u(b, pos, n=4):
    require(pos >= 0 and pos+n <= len(b), 'field-bounds')
    return int.from_bytes(b[pos:pos+n], 'little')


def crc_step(i):
    for _ in range(8):
        i = (i >> 1) ^ (0x82F63B78 if i & 1 else 0)
    return i


TABLE = tuple(map(crc_step, range(256)))


def crc(b, val=0xffffffff):
    for x in b:
        val = TABLE[(val ^ x) & 255] ^ (val >> 8)
    return val


def guid(b):
    return str(uuid.UUID(bytes_le=b))


def vhdx(read):
    require(read(0, 8) == b'vhdxfile', 'signature')

    def checked(offset, n, sig):
        b = read(offset, n)
        require(b[:4] == sig and (crc(b[:4]+bytes(4)+b[8:]) ^ 0xffffffff) == u(b, 4), 'vhdx-crc')
        return b

    headers = [checked(at, 4096, b'head') for at in (65536, 131072)]
    require(u(headers[0], 8, 8) != u(headers[1], 8, 8), 'sequence')
    h = max(headers, key=lambda x: u(x, 8, 8))
    require(h[48:64] == bytes(16) and u(h, 64) == 65536, 'vhdx-replay-or-version')
    table = checked(196608, 65536, b'regi')
    require(table == checked(262144, 65536, b'regi') and u(table, 8) == 2, 'regions')
    reserved = {0}

    def protect(at, n):
        require(at % M == n % M == 0 and n > 0 and at+n <= SIZE, 'region-range')
        blocks = set(range(at//M, (at+n)//M))
        require(not blocks & reserved, 'region-overlap')
        reserved.update(blocks)

    protect(u(h, 72, 8), u(h, 68))
    regions = {}
    for p in (16, 48):
        at, n = u(table, p+16, 8), u(table, p+24)
        protect(at, n)
        regions[guid(table[p:p+16])] = at, n
    bat, length = regions['2dc27766-f623-4200-9d64-115e9bfd4a08']
    offset, size = regions['8b7ca206-4790-4b9a-b8fe-575f050f886e']
    meta = read(offset, 65536)
    require(meta[:8] == b'metadata' and u(meta, 10, 2) == 5, 'metadata')
    items = {}
    for p in range(32, 192, 32):
        at, n = u(meta, p+16), u(meta, p+20)
        require(at >= 65536 and n in (4, 8, 16) and at+n <= size, 'metadata-range')
        items[guid(meta[p:p+16])] = read(offset+at, n)
    params = items['caa16737-fa36-4d43-b3b6-33f0aa44e76b']
    block = u(params, 0)
    sector = u(items['8141bf1d-a96f-4709-ba47-f233a8faab5f'], 0)
    limit = u(items['2fa54224-cd1b-4876-b211-5dbed83bf4b8'], 0, 8)
    require(len(items) == 5 and u(params, 4) == 0 and sector in (512, 4096) and
            M <= block <= 256*M and not block & (block-1) and 0 < limit <= 4*1024**4, 'dynamic-only')
    ratio = (1 << 23)*sector//block
    entries = (limit+block-1)//block
    total = entries+(entries-1)//ratio
    require(total*8 <= length, 'bat-size')
    data = read(bat, total*8)
    pages = {}
    for idx in range(total):
        x = u(data, idx*8, 8)
        if idx % (ratio+1) == ratio:
            require(x == 0, 'bitmap')
        elif x % M == 3 and x > 3:
            # Trimmed storage is reserved only. Never resolve a read to it.
            protect(x-3, block)
        elif x & 7 == 6:
            require(x % M == 6, 'bat-flags')
            protect(x-6, block)
            pages[idx] = x-6
        else:
            require(x in (0, 1, 2, 3), 'bat-state-%d-offset-%d-reserved-%d' % (x & 7, bool(x >> 20), bool(x & 0xffff8)))

    def disk(at, n):
        require(0 <= at and 0 < n <= 65536 and at+n <= limit, 'virtual-bounds')
        page, delta = divmod(at, block)
        idx = page+page//ratio
        require(idx in pages and delta+n <= block, 'unmapped-read')
        return read(pages[idx]+delta, n)

    return disk, limit


def examine(read):
    disk, limit = vhdx(read)
    sb = disk(1024, 1024)
    require(u(sb, 56, 2) == 0xef53 and u(sb, 100) & 0x400 and crc(sb[:1020]) == u(sb, 1020),
            'ext4-superblock')
    require(u(sb, 58, 2) == 1 and not u(sb, 96) & 4 and u(sb, 232) == 0, 'ext4-replay-or-orphans')
    require((u(sb, 92), u(sb, 96), u(sb, 100), u(sb, 24), u(sb, 88, 2), u(sb, 254, 2),
             u(sb, 224), u(sb, 228), u(sb, 20), u(sb, 404)) ==
            (0x103c, 0x22c2, 0x46b, 2, 256, 64, 8, 0, 0, 0), 'ext4-profile')
    total = u(sb, 4)+(u(sb, 336) << 32)
    per, group = u(sb, 40), u(sb, 32)
    require(group == 32768 and 0 < per <= group and total*4096 <= limit, 'geometry')
    seed = u(sb, 624)

    def block(n):
        require(0 < n < total, 'block')
        return disk(4096*n, 4096)

    def inode(ino):
        require(0 < ino <= u(sb, 0), 'ino')
        g, idx = divmod(ino-1, per)
        d = disk(4096+64*g, 64)
        digest = crc(d[:30]+bytes(2)+d[32:], crc(struct.pack('<I', g), seed))
        require(digest & 65535 == u(d, 30, 2), 'group-crc')
        table = u(d, 8)+(u(d, 40) << 32)
        require(0 < table < total and table+idx//16 < total, 'itable')
        raw = disk(table*4096+idx*256, 256)
        base = crc(struct.pack('<I', ino)+raw[100:104], seed)
        check = crc(raw[:124]+bytes(2)+raw[126:130]+bytes(2)+raw[132:], base)
        require(u(raw, 128, 2) >= 4 and check == u(raw, 124, 2)+(u(raw, 130, 2) << 16), 'inode-crc')
        require(u(raw, 20) == 0 and u(raw, 26, 2) > 0, 'deleted')
        return raw, base

    def chunks(ref, count):
        raw, base = ref
        require(u(raw, 32) & 0x80000 and not u(raw, 32) & 0x10000800, 'extent-only')
        cursor = 0

        def walk(node, depth):
            nonlocal cursor
            require(0 <= depth <= 3 and u(node, 0, 2) == 0xf30a and u(node, 6, 2) == depth
                    and 0 < u(node, 2, 2) <= u(node, 4, 2) == (len(node)-12)//12, 'extent-header')
            for pos in range(12, 12+12*u(node, 2, 2), 12):
                require(u(node, pos) == cursor, 'extent-hole')
                if depth:
                    child = block(u(node, pos+4)+(u(node, pos+8, 2) << 32))
                    require(crc(child[:-4], base) == u(child, 4092), 'extent-crc')
                    yield from walk(child, depth-1)
                else:
                    n = u(node, pos+4, 2)
                    at = u(node, pos+8)+(u(node, pos+6, 2) << 32)
                    require(0 < n <= 32768 and at+n <= total, 'extent-state')
                    for i in range(n):
                        cursor += 1
                        yield block(at+i)
                        if cursor == count:
                            return
                if cursor == count:
                    return

        yield from walk(raw[40:100], u(raw, 46, 2))
        require(cursor == count, 'short-file')

    # JBD2 v2 superblock. Never read transaction records.
    journal = next(chunks(inode(8), 1))
    require(struct.unpack_from('>6I', journal)[:4] == (0xc03b3998, 4, 0, 4096)
            and journal[48:64] == sb[104:120], 'jbd2-profile')
    require(journal[28:36] == bytes(8), 'jbd2-pending-or-error')
    jflags = int.from_bytes(journal[40:44], 'big')
    require(jflags & ~0x1f == 0, 'jbd2-unsupported')
    if jflags & 0x18:
        require(journal[80] == 4 and crc(journal[:252]+bytes(4)+journal[256:1024])
                == int.from_bytes(journal[252:256], 'big'), 'jbd2-crc')
    def size(raw):
        return u(raw, 4)+(u(raw, 108) << 32)

    def entries(ref):
        raw, base = ref
        require(u(raw, 0, 2) >> 12 == 4 and 0 < size(raw) <= 2*M and size(raw) % 4096 == 0, 'dir')
        found = {}
        for idx, buf in enumerate(chunks(ref, size(raw)//4096)):
            if idx == 0 and u(raw, 32) & 4096:
                require(buf[30] == 0 and u(buf, 32, 2) == 507 and 0 < u(buf, 34, 2) <= 507, 'dx-depth')
                used = 32+8*u(buf, 34, 2)
                require(crc(buf[:used]+buf[4088:4092]+bytes(4), base) == u(buf, 4092), 'dx-crc')
                continue
            require(buf[4084:4092] == bytes.fromhex('000000000c0000de')
                    and crc(buf[:4084], base) == u(buf, 4092), 'dir-crc')
            pos = 0
            while pos < 4084:
                n, length, chars = u(buf, pos), u(buf, pos+4, 2), buf[pos+6]
                require(length >= 8+chars and length % 4 == 0 and pos+length <= 4084, 'dir-entry')
                name = buf[pos+8:pos+8+chars]
                if n and name not in (b'.', b'..'):
                    require(name not in found, 'duplicate')
                    found[name] = (n, buf[pos+7])
                pos += length
        return found

    def lookup(path):
        ref = inode(2)
        for name in path.split('/'):
            item = entries(ref).get(name.encode())
            if not item:
                return None
            ref = inode(item[0])
        return ref

    def content(ref):
        raw, _ = ref
        require(u(raw, 0, 2) >> 12 == 8 and size(raw) <= 65536, 'regular')
        if not size(raw):
            return b''
        return b''.join(chunks(ref, (size(raw)+4095)//4096))[:size(raw)]

    def sha(b):
        return hashlib.sha256(b).hexdigest()

    out = dict(header='clean', journal='empty', journalFlags=jflags, releaseAdmission=False,
               startAuthorized=False, autostartVerified=False)
    receipts = {
        'ui-9a9bac9b5b2740488a7a0c3dcd03832f/failed-closure-review/filesystem-identity.json':
            'dd32d30b79ee7a73da92874296295617aa05674b62492724435396b555aa1d38',
        'ui-64cb7491bd874964ab705bfaed0c321c/synthetic/vault-review/allocation-v2.json':
            '709b3c339cee7b952d27af7756ff7d3e8bc3c73fdf2967444e7b530e4306c8c0',
    }
    for path, expected in receipts.items():
        ref = lookup('srv/sabalanerp-qa/'+path)
        key = path.split('/')[-1]
        if ref is None:
            out[key] = 'absent'
            continue
        data = content(ref)
        require(sha(data) == expected, 'receipt-pin')
        out[key] = dict(sha256=expected, bytes=len(data), links=u(ref[0], 26, 2),
                        mode=oct(u(ref[0], 0, 2) & 4095), ownerRoot=u(ref[0], 2, 2) == u(ref[0], 120, 2) == 0)
    for path in ('etc/wsl.conf', 'etc/fstab', 'etc/rc.local', 'etc/ld.so.preload'):
        ref = lookup(path)
        if ref is None:
            out[path] = 'absent'
            continue
        data = content(ref)
        info = out[path] = dict(sha256=sha(data), executable=bool(u(ref[0], 0, 2) & 73))
        lines = [x.strip() for x in data.splitlines() if x.strip() and not x.lstrip().startswith((b'#', b';'))]
        info['activeLines'] = len(lines)
        if path == 'etc/wsl.conf':
            section = None
            info['systemd'] = []
            info['bootCommand'] = False
            info['otherDirectives'] = 0
            for line in lines:
                if line.startswith(b'['):
                    section = line.lower()
                    continue
                key, _, val = line.lower().partition(b'=')
                if section == b'[boot]' and key.strip() == b'systemd':
                    info['systemd'].append(val.strip() == b'true' if val.strip() in (b'true', b'false') else None)
                elif section == b'[boot]' and key.strip() == b'command':
                    info['bootCommand'] = True
                else:
                    info['otherDirectives'] += 1
    for path in ('etc/systemd/system', 'usr/lib/systemd/system', 'etc/systemd/system-generators',
                 'usr/lib/systemd/system-generators', 'etc/systemd/user', 'usr/lib/systemd/user'):
        ref = lookup(path)
        if ref is None:
            out[path] = 'absent'
            continue
        items = entries(ref)
        rows = []
        service_flags = []
        known = (b'docker.service', b'docker.socket', b'containerd.service', b'postgresql.service')

        def classify(parent, name, ino, kind):
            families = [x.decode() for x in (b'sabalan', b'docker', b'containerd', b'postgres', b'sshfs', b'recovery')
                        if x in name.lower()]
            if not families and kind == 7 and 'generators' not in path:
                link = inode(ino)[0]
                if size(link) <= 60 and not u(link, 32) & 0x80000:
                    target = link[40:40+size(link)]
                    if target.split(b'/')[-1] in (*known, b'sabalan-postgres.service', b'sabalan-postgres-check.service'):
                        families = ['alias-to-sensitive-unit']
            if not families:
                return
            item = dict(unit=name.decode() if name in known or re.fullmatch(
                rb'(?:snapd[.]recovery-chooser-trigger|sabalan-postgres(?:-check)?)[.]service', name) else 'other', family=families,
                        origin='direct' if not parent else ('multi-user' if parent == b'multi-user.target.wants' else 'dependency'),
                        type=kind)
            if kind == 7:
                link = inode(ino)[0]
                if size(link) <= 60 and not u(link, 32) & 0x80000:
                    target = link[40:40+size(link)]
                    item.update(mask=target == b'/dev/null', vendor=target in
                                (b'/usr/lib/systemd/system/'+name, b'/lib/systemd/system/'+name))
            if kind == 1 and 'sabalan' in families:
                body = content(inode(ino))
                item['sha256'] = sha(body)
                item['install'] = b'[Install]' in body
                item['wantedMultiUser'] = bool(re.search(rb'(?m)^WantedBy=multi-user[.]target$', body))
                item['dependencyOnMain'] = bool(re.search(rb'(?m)^(?:Wants|Requires)=.*sabalan-postgres[.]service', body))
                item['exec'] = b'ExecStart=' in body
                item['dropIn'] = name+b'.d' in items
            service_flags.append(item)

        for name, (ino, kind) in items.items():
            if kind == 2 and name.endswith((b'.wants', b'.requires', b'.upholds')):
                for sub, (child, typ) in entries(inode(ino)).items():
                    rows.append(name+b'/'+sub)
                    classify(name, sub, child, typ)
            elif kind == 7 or path.endswith('generators'):
                rows.append(name)
            classify(b'', name, ino, kind)
        out[path] = dict(related=service_flags, count=len(rows), nameIndex=sha(b'\0'.join(sorted(rows))),
                         sensitiveNames=sum(any(x in row.lower() for x in
                            (b'sabalan', b'docker', b'containerd', b'postgres', b'sshfs', b'recovery')) for row in rows))
    def static_units(scope):
        # Union across priorities. Include shadowed definitions to avoid losing
        # possible starts. Never follow a link outside the fixed census.
        from collections import Counter, defaultdict
        counts = Counter()
        edges = defaultdict(set)
        details = set()
        names = set()
        masks = set()
        generators = {}
        expressions = []
        generatorLinks = {}

        public_templates = {
            b'systemd-journald@.service', b'systemd-journald@%i.socket', b'systemd-journald-varlink@%i.socket',
            b'systemd-journald@.socket', b'systemd-journald-varlink@.socket', b'systemd-journald@%i.service',
            b'systemd-fsck@.service', b'%i.device', b'systemd-pcrfs@.service', b'%i.mount',
            b'serial-getty@.service', b'dev-%i.device', b'e2scrub@.service', b'e2scrub_fail@%i.service',
            b'systemd-growfs@.service', b'user@.service', b'user-runtime-dir@%i.service',
            b'systemd-coredump@.service', b'apport-coredump-hook@%i.service',
        }

        def public_unit(value):
            return value.decode() if value in public_templates else 'other'

        evidence = []
        unit_suffix = (b'.service', b'.timer', b'.socket', b'.path', b'.target', b'.mount',
                       b'.automount', b'.slice', b'.swap', b'.device', b'.scope')
        permitted = {b'sabalan-postgres.service', b'sabalan-postgres-check.service',
                     b'postgresql.service', b'postgresql@.service', b'docker.socket', b'docker.service',
                     b'containerd.service', b'podman.socket', b'podman.service', b'sshfs.service',
                     b'snapd.recovery-chooser-trigger.service'}
        sensitive = re.compile(rb'sabalan|postgres|dockerd?|containerd|podman|sshfs|/srv/sabalanerp-qa', re.I)

        def label(name):
            return name.decode() if name in permitted else 'other'

        def link(ref):
            raw = ref[0]
            require(u(raw, 0, 2) >> 12 == 10 and 0 < size(raw) < 4096, 'link-profile')
            if not u(raw, 32) & 0x80000:
                require(size(raw) <= 60, 'inline-link')
                return raw[40:40+size(raw)]
            return next(chunks(ref, 1))[:size(raw)]

        def edge(src, dst, kind):
            edges[src].add(dst)
            if sensitive.search(dst) or sensitive.search(src):
                details.add((label(src), kind, label(dst)))

        def unit(name, body, drop=False):
            counts['dropIns' if drop else 'definitions'] += 1
            if not drop:
                names.add(name)
                for suffix in (b'.socket', b'.timer', b'.path'):
                    if name.endswith(suffix):
                        counts[suffix[1:].decode()] += 1
                        edge(name, name[:-len(suffix)]+b'.service', 'implicit')
            for raw in body.replace(b'\\\n', b' ').splitlines():
                line = raw.strip()
                if not line or line.startswith((b'#', b';')):
                    continue
                key, sep, values = line.partition(b'=')
                if not sep:
                    continue
                key = key.strip()
                if key in (b'Wants', b'Requires', b'BindsTo', b'Upholds', b'OnFailure', b'OnSuccess',
                           b'Service', b'Unit', b'Sockets', b'Requisite', b'PropagatesStopTo', b'Conflicts'):
                    for dep in values.split():
                        if b'%' in dep:
                            counts['specifierDeps'] += 1
                            expressions.append((name, key, dep))
                        edge(name, dep, key.decode())
                elif key in (b'After', b'Before', b'PartOf') and sensitive.search(values):
                    for dep in values.split():
                        if sensitive.search(dep):
                            details.add((label(name), key.decode(), label(dep)))
                elif key.startswith(b'Exec') and sensitive.search(values):
                    counts['relatedExecLines'] += 1
                    details.add((label(name), 'exec-reference', 'related'))
                elif key in (b'WantedBy', b'RequiredBy', b'Also', b'Alias') and (
                        sensitive.search(values) or sensitive.search(name)):
                    details.add((label(name), 'install-only', 'related'))

        def collect(prefix, name, info, parent=None, dependency=False, generator=False):
            ino, kind = info
            full = prefix+b'/'+name
            if kind not in (1, 7):
                counts['unsupportedEntries'] += 1
                return
            ref = inode(ino)
            if kind == 7:
                dest = link(ref)
                counts['links'] += 1
                evidence.append(full+b'='+dest)
                if dest == b'/dev/null':
                    masks.add(name)
                    if generator:
                        generators.setdefault(name, 'masked')
                    return
                target = dest.split(b'/')[-1]
                if generator:
                    generators.setdefault(name, 'linked')
                    generatorLinks[name] = target
                    return
                if dependency:
                    edge(parent, name, 'directory')
                    if name != target:
                        edge(name, target, 'alias')
                elif parent is not None:
                    counts['linkedDropIns'] += 1
                    if sensitive.search(dest):
                        details.add((label(parent), 'linked-dropin', 'related'))
                else:
                    edge(name, target, 'alias')
                    if name == target:
                        counts['sameNameLinks'] += 1
                return
            if generator:
                generators.setdefault(name, 'executable' if u(ref[0], 0, 2) & 73 else 'inert')
                return
            if dependency:
                counts['nonLinkDependency'] += 1
                edge(parent, name, 'directory')
            body = content(ref)
            evidence.append(full+b'='+sha(body).encode())
            unit(parent if parent is not None and not dependency else name, body,
                 parent is not None and not dependency)

        for base in ('etc/systemd/', 'usr/local/lib/systemd/', 'usr/lib/systemd/'):
            for suffix in ('', '-generators', '-environment-generators'):
                path = base+scope+suffix
                folder = lookup(path)
                if folder is None:
                    continue
                prefix = path.encode()
                for name, info in entries(folder).items():
                    if suffix:
                        collect(prefix, name, info, generator=True)
                    elif name.endswith((b'.wants', b'.requires', b'.upholds', b'.d')):
                        if info[1] != 2:
                            counts['unresolvedDirectories'] += 1
                            continue
                        parent = name.rsplit(b'.', 1)[0]
                        dependency = not name.endswith(b'.d')
                        for sub, value in entries(inode(info[0])).items():
                            if dependency or sub.endswith(b'.conf'):
                                collect(prefix+b'/'+name, sub, value, parent, dependency)
                    elif name.endswith(unit_suffix):
                        collect(prefix, name, info)
        reachable = {b'default.target', b'basic.target', b'sockets.target', b'timers.target', b'paths.target'}
        if scope == 'system':
            reachable.update((b'multi-user.target', b'graphical.target', b'sysinit.target'))
        pending = list(reachable)
        while pending:
            source = pending.pop()
            candidates = edges[source].copy()
            if b'@' in source and b'@.' not in source and b'.' in source:
                template = source.split(b'@', 1)[0]+b'@.'+source.rsplit(b'.', 1)[1]
                if template in names:
                    candidates.add(template)
            for dest in candidates - reachable:
                pending.append(dest)
                reachable.add(dest)
        inputs = {}
        if scope == 'system':
            for folder in ('etc/init.d', *(f'etc/rc{x}.d' for x in '0123456S')):
                directory = lookup(folder)
                if directory is None:
                    continue
                matches = 0
                for name, (ino, kind) in entries(directory).items():
                    target = link(inode(ino)) if kind == 7 else b''
                    if sensitive.search(name) or sensitive.search(target):
                        matches += 1
                inputs[folder] = matches
        gen = sorted(k+b'='+v.encode() for k, v in generators.items())

        known_generators = {
            b'cloud-init-generator', b'netplan', b'generate', b'snapd-env-generator', b'snapd-generator',
            b'systemd-cryptsetup-generator', b'systemd-debug-generator', b'systemd-fstab-generator',
            b'systemd-getty-generator', b'systemd-gpt-auto-generator', b'systemd-hibernate-resume-generator',
            b'systemd-integritysetup-generator', b'systemd-rc-local-generator', b'systemd-run-generator',
            b'systemd-system-update-generator', b'systemd-sysv-generator', b'systemd-veritysetup-generator',
            b'30-systemd-environment-d-generator', b'systemd-xdg-autostart-generator',
        }

        def standard_gen(name):
            return name.decode() if name in known_generators else 'other'

        observed = sorted((standard_gen(name), status, standard_gen(generatorLinks.get(name, b'')))
                          for name, status in generators.items())
        tokens = [dict(unit=public_unit(name), directive=key.decode(), dependency=public_unit(dep),
                       escapes=sorted(set(x.decode() for x in re.findall(rb'%[a-zA-Z%]', dep))),
                       template=b'@.' in name, literalSourceInGraph=name in reachable,
                       sensitiveLiteral=bool(sensitive.search(name) or sensitive.search(dep)))
                  for name, key, dep in expressions]

        def related(group):
            return sorted(label(x) for x in group if sensitive.search(x))

        return dict(counts=counts, tokens=tokens, generatorInputs=inputs, generatorKinds=observed,
                    relatedDefinitions=related(names), relatedMasks=related(masks),
                    relatedReachable=related(reachable), relatedEdges=sorted(details),
                    generators=Counter(generators.values()), generatorIndex=sha(b'\0'.join(gen)),
                    generatorRelated=related(generators), index=sha(b'\0'.join(sorted(evidence))))
    out['static'] = {scope: static_units(scope) for scope in ('system', 'user')}
    def activation_inputs():
        from collections import Counter
        pattern = re.compile(rb'sabalan|postgres|dockerd?|containerd|podman|sshfs|/srv/sabalanerp-qa', re.I)
        report = {}

        def scan(kind, ref, filename=b''):
            stats = report.setdefault(kind, Counter())
            raw = ref[0]
            if u(raw, 0, 2) >> 12 != 8 or size(raw) > 65536:
                stats['notRead'] += 1
                return
            body = content(ref)
            stats['files'] += 1
            if pattern.search(filename):
                stats['named'] += 1
            for line in body.splitlines():
                line = line.strip()
                if not line or line.startswith((b'#', b';')):
                    continue
                stats['lines'] += 1
                if kind == 'cron' and line.lower().startswith(b'@reboot'):
                    stats['reboot'] += 1
                if pattern.search(line):
                    stats['related'] += 1
                    if kind.startswith('dbus') and line.startswith((b'Exec=', b'SystemdService=')):
                        stats['activation'] += 1

        def directory(kind, path, suffix=b''):
            ref = lookup(path)
            if ref is None:
                return
            if u(ref[0], 0, 2) >> 12 != 4:
                report.setdefault(kind, Counter())['unresolvedDir'] += 1
                return
            for name, (ino, typ) in entries(ref).items():
                if name.startswith(b'.') or not name.endswith(suffix):
                    continue
                if typ == 1:
                    scan(kind, inode(ino), name)
                elif typ == 7 and kind.startswith('dbus'):
                    link_ref = inode(ino)
                    raw = link_ref[0]
                    require(0 < size(raw) < 4096, 'dbus-link')
                    target = (next(chunks(link_ref, 1))[:size(raw)]
                              if u(raw, 32) & 0x80000 else raw[40:40+min(size(raw), 60)])
                    stats = report.setdefault(kind, Counter())
                    if target == b'/dev/null':
                        stats['masked'] += 1
                    elif target and target.split(b'/')[-1] in entries(ref) and (
                            b'/' not in target or target.rsplit(b'/', 1)[0] == b'/'+path.encode()):
                        stats['sameDirAlias'] += 1
                    elif target.startswith((b'/usr/', b'/etc/', b'../')):
                        stats['otherLink'] += 1
                    else:
                        stats['notRead'] += 1
                    if pattern.search(name) or pattern.search(target):
                        stats['relatedLink'] += 1
                else:
                    report.setdefault(kind, Counter())['notRead'] += 1

        for path, kind in (('etc/crontab', 'cron'), ('etc/anacrontab', 'cron'),
                           ('etc/crypttab', 'crypttab'), ('etc/veritytab', 'veritytab'),
                           ('etc/integritytab', 'integritytab')):
            ref = lookup(path)
            if ref:
                scan(kind, ref)
            else:
                report.setdefault(kind, Counter())['absent'] += 1
        for path in ('etc/cron.d', 'var/spool/cron/crontabs'):
            directory('cron', path)
        for period in ('hourly', 'daily', 'weekly', 'monthly'):
            directory('periodic', 'etc/cron.'+period)
        for base in ('etc/dbus-1/', 'usr/local/share/dbus-1/', 'usr/share/dbus-1/'):
            for sub in ('system-services', 'services'):
                directory('dbus-'+sub, base+sub, b'.service')
        directory('xdg', 'etc/xdg/autostart', b'.desktop')
        for path in ('system-update', 'etc/system-update', 'etc/cloud/cloud-init.disabled',
                     'var/lib/cloud/instance', 'var/lib/snapd/state.json'):
            report[path] = lookup(path) is not None
        for path in ('etc/netplan', 'etc/environment.d', 'usr/lib/environment.d', 'etc/cloud/cloud.cfg.d'):
            ref = lookup(path)
            if ref and u(ref[0], 0, 2) >> 12 == 4:
                names = entries(ref)
                report[path] = dict(count=len(names), named=sum(bool(pattern.search(x)) for x in names))
            else:
                report[path] = 'unresolved' if ref else 'absent'
        return report

    out['activationInputs'] = activation_inputs()
    return out

if __name__ == '__main__':
    try:
        print(json.dumps(inspect(), sort_keys=True))
    except Exception as exc:
        print('COLD_HOLD', exc if type(exc) is ValueError and str(exc).replace('-', '').isalnum()
              else type(exc).__name__)
        sys.exit(1)
