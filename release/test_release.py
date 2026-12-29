import hashlib
import io
import json
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build  # noqa: E402
import channel  # noqa: E402


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def test_build_is_reproducible_and_manifest_matches_archive(self):
        a = build.build('1.0.0', self.tmp / 'a')
        b = build.build('1.0.0', self.tmp / 'b')
        archive_a = (self.tmp / 'a' / a['archive']['name']).read_bytes()
        self.assertEqual(archive_a, (self.tmp / 'b' / b['archive']['name']).read_bytes())
        self.assertRegex(a['source_commit'],r'^[0-9a-f]{40}$')
        self.assertEqual(a['source_commit'],subprocess.check_output(['git','-C',str(build.REPO),'rev-parse','HEAD'],text=True).strip())
        self.assertEqual(a['archive']['sha256'], hashlib.sha256(archive_a).hexdigest())
        with tarfile.open(fileobj=io.BytesIO(archive_a)) as tar:
            members = {m.name: m for m in tar.getmembers()}
            for entry in a['files']:
                member = members.pop(entry['path'])
                self.assertTrue(member.isfile())
                data = tar.extractfile(member).read()
                self.assertEqual(hashlib.sha256(data).hexdigest(), entry['sha256'])
            self.assertEqual(members, {})

    def test_allowlist_has_runtime_files_only(self):
        paths = [p for p, _, _ in build.collect()]
        self.assertIn('www/index.html', paths)
        self.assertIn('www/logos/LumenOS-daybreak.svg', paths)
        self.assertIn('www/fonts/weather-emoji.ttf', paths)
        self.assertIn('lib/lumenos-conditions.py', paths)
        for path in paths:
            self.assertTrue(path.startswith(('www/', 'lib/')), path)
            self.assertNotIn('/tests/', '/' + path)
            self.assertFalse(path.endswith(('.json', '.sh', '.mjs')), path)

    def test_ui_does_not_reference_files_outside_its_release(self):
        root = build.REPO
        for name in ('index.html', 'app.js'):
            self.assertNotIn('../', (root / name).read_text(), name)

    def test_rejects_bad_versions(self):
        for bad in ('1.0', 'v1.0.0', '1.0.0/../x', ''):
            with self.assertRaises(ValueError):
                build.build(bad, self.tmp / 'x')

    def test_channel_pins_manifest_and_archive(self):
        m = build.build('2.3.4', self.tmp)
        path = self.tmp / 'lumenos-ui-2.3.4.manifest.json'
        c = channel.channel(path, 'ril3y/lumenos-ui', 'stable')
        self.assertEqual(c['manifest']['sha256'], hashlib.sha256(path.read_bytes()).hexdigest())
        self.assertEqual(c['archive']['sha256'], m['archive']['sha256'])
        self.assertEqual(c['archive']['url'], 'https://github.com/ril3y/lumenos-ui/releases/'
                         'download/v2.3.4/lumenos-ui-2.3.4.tar.gz')

    @unittest.skipIf(shutil.which('ssh-keygen') is None, 'ssh-keygen missing')
    def test_channel_carries_validated_signed_notes(self):
        manifest = build.build('2.3.4', self.tmp)
        path = self.tmp / f"lumenos-ui-{manifest['version']}.manifest.json"
        notes = {'title': 'Faces', 'items': ['One', 'Two']}
        value = channel.channel(path, 'o/r', 'stable', notes=notes)
        self.assertEqual(value['notes'], notes)
        self.assertNotIn('notes', channel.channel(path, 'o/r', 'stable'))
        for bad in ({'title': 'x'}, {'title': 'x', 'items': []}, {'title': 'x', 'items': ['a\nb']},
                    {'title': ' x', 'items': ['a']}, {'title': 'x' * 81, 'items': ['a']},
                    {'title': 'x', 'items': ['a' * 161]}, {'title': 'x', 'items': ['a'] * 21},
                    {'title': 'x', 'items': ['a'], 'extra': 1}):
            with self.assertRaises(ValueError):
                channel.channel(path, 'o/r', 'stable', notes=bad)

    def test_every_release_notes_file_is_valid(self):
        notes_dir = Path(__file__).resolve().parent / 'notes'
        files = sorted(notes_dir.glob('*.json'))
        self.assertTrue(files)
        for f in files:
            channel.release_notes(json.loads(f.read_text()))

    def test_sign_and_verify_round_trip(self):
        key = self.tmp / 'key'
        subprocess.run(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', str(key)], check=True)
        target = self.tmp / 'ui-stable.json'
        target.write_text(json.dumps({'x': 1}))
        subprocess.run(['sh', str(build.REPO / 'release/sign.sh'), str(key), str(target)],
                       check=True, capture_output=True)
        signers = self.tmp / 'allowed_signers'
        signers.write_text('lumenos-release namespaces="lumenos-update" '
                           + (self.tmp / 'key.pub').read_text())
        ok = subprocess.run(['ssh-keygen', '-Y', 'verify', '-f', str(signers), '-I',
                             'lumenos-release', '-n', 'lumenos-update', '-s',
                             str(target) + '.sig'], input=target.read_bytes(), capture_output=True)
        self.assertEqual(ok.returncode, 0, ok.stderr)
        target.write_text(json.dumps({'x': 2}))
        bad = subprocess.run(['ssh-keygen', '-Y', 'verify', '-f', str(signers), '-I',
                              'lumenos-release', '-n', 'lumenos-update', '-s',
                              str(target) + '.sig'], input=target.read_bytes(), capture_output=True)
        self.assertNotEqual(bad.returncode, 0)


class DevReleaseTests(unittest.TestCase):
    """Developer channel (developer-channels-v1): versions, marker, URLs and signing role."""
    VERSION = '0.7.0-dev.20261228.1'
    BASE = 'https://build.local:8443/ui/builds/0.7.0-dev.20261228.1/'

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def manifest(self, version=None):
        version = version or self.VERSION
        build.build(version, self.tmp, source_commit='a' * 40)
        return self.tmp / f'lumenos-ui-{version}.manifest.json'

    def test_dev_versions_are_strict(self):
        for ok in ('0.7.0-dev.20261228.1', '1.2.3-dev.20240229.42', '0.0.0-dev.20261231.9',
                   '2147483647.2147483647.2147483647-dev.20261228.9007199254740991'):
            self.assertEqual(channel.dev_version(ok), ok)
        for bad in ('0.7.0-dev.20261228.0', '0.7.0-dev.20261228.01', '0.7.0-dev.20261328.1',
                    '0.7.0-dev.20230229.1', '0.7.0-dev.2026122.1', '00.7.0-dev.20261228.1',
                    '0.7.0-dev.20261228', '0.7.0-dev', '0.7.0-DEV.20261228.1', '0.7.0-dev.20261228.1.2',
                    '0.7.0-devel.1', 7, None,
                    # the Mirror's bounds: 64 characters, core < 2^31, sequence <= 2^53-1
                    '2147483648.0.0-dev.20261228.1', '0.7.0-dev.20261228.9007199254740992'):
            with self.assertRaises(ValueError, msg=repr(bad)):
                channel.dev_version(bad)
        for bad in ('0.7.0-dev.20261328.1', '0.7.0-devel.1', '0.7.0-rc.1.dev'):
            with self.assertRaises(ValueError, msg=bad):
                build.build(bad, self.tmp / 'x', source_commit='a' * 40)
        build.build('0.7.0-rc.1', self.tmp / 'rc', source_commit='a' * 40)  # stable prerelease still fine

    def test_dev_channel_shape_pins_and_marker(self):
        path = self.manifest()
        value = channel.dev_channel(path, self.BASE, 3, notes={'title': 'Dev', 'items': ['x']})
        manifest = json.loads(path.read_text())
        self.assertEqual(value['channel'], 'dev')
        self.assertEqual(value['version'], self.VERSION)
        self.assertEqual(value['development'], {'schema': 1, 'revision': 3})
        self.assertEqual(value['manifest']['url'], self.BASE + path.name)
        self.assertEqual(value['manifest']['sha256'], hashlib.sha256(path.read_bytes()).hexdigest())
        self.assertEqual(value['archive'], {'url': self.BASE + manifest['archive']['name'],
                                            'bytes': manifest['archive']['bytes'],
                                            'sha256': manifest['archive']['sha256']})
        self.assertEqual(set(value), {'schema', 'channel', 'component', 'version', 'platform_api',
                                      'manifest', 'archive', 'min_interval_hours', 'development', 'notes'})

    def test_dev_base_url_accepts_canonical_mirror_urls(self):
        for ok in ('https://build.local/ui/', 'https://192.168.1.50:8443/ui/builds/0.7.0-dev.20261228.1/',
                   'https://[::1]:8443/ui/', 'https://a-b.c0.lan/x_y~z.1/'):
            self.assertEqual(channel.dev_base_url(ok), ok)

    def test_dev_channel_refuses_bad_revision_and_base(self):
        path = self.manifest()
        for bad in (0, -1, True, 1.0, '1', 9007199254740992, None):
            with self.assertRaises(ValueError, msg=repr(bad)):
                channel.dev_channel(path, self.BASE, bad)
        for bad in ('http://build.local/ui/', 'https://build.local/ui', 'https://u@build.local/ui/',
                    'https://build.local/ui/?x=1', 'https://build.local/ui/#f', 'https://build.local/%2e%2e/',
                    'https://build.local/ui/../x/', 'https://build.local/a b/', 'https:///ui/', 'ftp://x/',
                    # vectors from the Mirror's developer_policy.https_url
                    'https://Build.local/ui/', 'https://build.local:0/ui/', 'https://build.local:65536/ui/',
                    'https://build.local:443/ui/', 'https://build.local:08443/ui/', 'https://build.local:/ui/',
                    'https://-build.local/ui/', 'https://build_local/ui/', 'https://[::1/ui/',
                    'https://[0:0::1]/ui/', 'https://build.local/u\x01i/', 'https://build.local/ui\x7f/',
                    'https://build.local/' + 'a' * 1020 + '/', 'https://build.local//ui/'):
            with self.assertRaises(ValueError, msg=bad):
                channel.dev_channel(path, bad, 1)

    def test_stable_and_beta_refuse_developer_builds(self):
        path = self.manifest()
        for name in ('stable', 'beta'):
            with self.assertRaises(ValueError):
                channel.channel(path, 'o/r', name)
        with self.assertRaises(ValueError):
            channel.channel(self.manifest('1.0.0'), 'o/r', 'dev')
        with self.assertRaises(ValueError):
            channel.dev_channel(self.manifest('1.0.0'), self.BASE, 1)

    def test_cli_keeps_the_two_paths_apart(self):
        path = self.manifest()
        out = self.tmp / 'c.json'
        script = str(build.REPO / 'release/channel.py')
        def run(*args):
            return subprocess.run([sys.executable, '-I', script, '--manifest', str(path), '--out', str(out), *args],
                                  capture_output=True, text=True)
        self.assertNotEqual(run('--channel', 'dev', '--base-url', self.BASE).returncode, 0)
        self.assertNotEqual(run('--channel', 'dev', '--dev-revision', '1', '--base-url', self.BASE,
                                '--repo', 'o/r').returncode, 0)
        self.assertNotEqual(run('--repo', 'o/r', '--dev-revision', '1').returncode, 0)
        ok = run('--channel', 'dev', '--base-url', self.BASE, '--dev-revision', '2')
        self.assertEqual(ok.returncode, 0, ok.stderr)
        self.assertEqual(json.loads(out.read_text())['development']['revision'], 2)
        built = subprocess.run([sys.executable, '-I', str(build.REPO / 'release/build.py'), '--version',
                                '0.7.0-dev.20261228.2', '--out', str(self.tmp / 'iso'),
                                '--source-commit', 'b' * 40], capture_output=True, text=True)
        self.assertEqual(built.returncode, 0, built.stderr)

    @unittest.skipIf(shutil.which('ssh-keygen') is None, 'ssh-keygen missing')
    def test_dev_signature_verifies_only_as_developer_role(self):
        def keygen(name):
            key = self.tmp / name
            subprocess.run(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', str(key)], check=True)
            return key
        dev, stable, foreign = keygen('dev'), keygen('stable'), keygen('foreign')
        target = self.tmp / 'channel.json'
        target.write_bytes(json.dumps(channel.dev_channel(self.manifest(), self.BASE, 1)).encode())
        sign = str(build.REPO / 'release/sign.sh')
        subprocess.run(['sh', sign, '--dev', str(dev), str(target)], check=True, capture_output=True)

        def verify(key, principal, namespace, listed_ns=None):
            signers = self.tmp / 'signers'
            signers.write_text(f'{principal} namespaces="{listed_ns or namespace}" '
                               + (key.parent / (key.name + '.pub')).read_text())
            with target.open('rb') as body:
                return subprocess.run(['ssh-keygen', '-Y', 'verify', '-f', str(signers), '-I', principal,
                                       '-n', namespace, '-s', str(target) + '.sig'],
                                      stdin=body, capture_output=True).returncode

        self.assertEqual(verify(dev, 'lumenos-development', 'lumenos-update-dev'), 0)
        self.assertNotEqual(verify(dev, 'lumenos-release', 'lumenos-update'), 0, 'not valid as stable')
        self.assertNotEqual(verify(dev, 'lumenos-development', 'lumenos-os-update-dev'), 0, 'not cross-component')
        self.assertNotEqual(verify(foreign, 'lumenos-development', 'lumenos-update-dev'), 0, 'foreign key')
        self.assertNotEqual(verify(stable, 'lumenos-development', 'lumenos-update-dev'), 0)
        subprocess.run(['sh', sign, str(stable), str(target)], check=True, capture_output=True)
        self.assertNotEqual(verify(stable, 'lumenos-development', 'lumenos-update-dev'), 0,
                            'a stable signature is not a developer one')
        self.assertEqual(subprocess.run(['sh', sign, '--dev', str(dev)], capture_output=True).returncode, 2)


if __name__ == '__main__':
    unittest.main()
