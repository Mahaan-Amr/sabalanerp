from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

from docker_engine_controller import Blocked
import native_engine_fence as fence


class BootFence(unittest.TestCase):
    def setUp(self):
        self.enrollment = dict(nginxBinarySha256=fence.BIN, nginxUnitSha256=fence.UNIT)
        self.files = {}
        for name in ('nginx.conf', 'edge.conf'):
            data = (Path(__file__).resolve().parents[1] / 'host-ingress' / name).read_bytes()
            self.files[name] = data.replace(b'\r\n', b'\n')
        self.files['policy.inc'] = (b'add_header X-Sabalan-Fence op always;\n'
                                    b'add_header X-Sabalan-Instance ' + b'a'*32 + b' always;\n'
                                    b'add_header Cache-Control no-store always;\nreturn 503;\n'
                                    b'error_log /etc/sabalan-ingress/fence-a44_b.log emerg;\n')
        self.enterContext(patch.object(fence, '_read', side_effect=lambda path: self.files[path.name]))
        self.mounts = ['23 1 8:1 / / rw - ext4 /dev/sda1 rw',
                       '24 23 0:4 / /run rw - tmpfs tmpfs rw']
        self.enterContext(patch('native_cert_mounts._mountinfo', side_effect=lambda: self.mounts))
        self.enterContext(patch('native_cert_mounts._installed'))
        self.enterContext(patch('native_cert_mounts._mounts'))
        self.enterContext(patch('native_cert_mounts._link_target',
                                return_value='/usr/lib/systemd/system/nginx.service'))
        self.enterContext(patch('native_certificates.directories'))
        self.units = ('Id=nginx.service\nRequires=sysinit.target etc-letsencrypt.mount var-www-certbot.mount\n'
                      'After=etc-letsencrypt.mount var-www-certbot.mount network.target\n'
                      'PartOf=\nBindsTo=\nConflicts=shutdown.target\nRequisite=\nStopPropagatedFrom=\n'
                      'DropInPaths=\nNeedDaemonReload=no\nActiveState=active\nFragmentPath=/usr/lib/systemd/system/nginx.service\n')
        for unit in ('etc-letsencrypt.mount', 'var-www-certbot.mount'):
            self.units += (f'\nId={unit}\nRequires=-.mount\nAfter=-.mount\nPartOf=\nBindsTo=\n'
                           'Conflicts=umount.target\nRequisite=\nStopPropagatedFrom=\nDropInPaths=\n'
                           f'NeedDaemonReload=no\nActiveState=active\nFragmentPath=/etc/systemd/system/{unit}\n')
        self.enterContext(patch('subprocess.run', side_effect=lambda argv, **kw:
                                subprocess.CompletedProcess(argv, 0, self.units.encode())))

    def verify(self):
        return fence.durable_fence('op', self.enrollment, 'a'*32)

    def test_persistent_policy_and_effective_boot_graph_are_both_required(self):
        self.assertRegex(self.verify(), '^[a-f0-9]{64}$')
        original = self.units
        for change in ('Requires=docker.service ', 'PartOf=containerd.service ', 'BindsTo=docker.socket ',
                       'StopPropagatedFrom=docker.service ', 'DropInPaths=/run/nginx.conf '):
            prop = change.split('=')[0] + '='
            self.units = original.replace(prop, change)
            with self.subTest(change=change), self.assertRaises(Blocked):
                self.verify()
        self.units = original.replace('etc-letsencrypt.mount ', '')
        with self.assertRaises(Blocked):
            self.verify()
        self.units = original
        for path in ('/etc', '/etc/sabalan-ingress/policy.inc', '/usr', '/var/lib/docker'):
            self.mounts.append(f'26 23 0:6 / {path} rw - tmpfs tmpfs rw')
            with self.subTest(path=path), self.assertRaises(Blocked):
                self.verify()
            self.mounts.pop()
        for name in self.files:
            self.files[name] += b'include /run/override;\n'
            with self.subTest(name=name), self.assertRaises(Blocked):
                self.verify()
            self.files[name] = self.files[name].split(b'include /run/override;')[0]
