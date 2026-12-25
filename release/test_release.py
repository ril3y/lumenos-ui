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
                             str(target) + '.sig'], stdin=target.open('rb'), capture_output=True)
        self.assertEqual(ok.returncode, 0, ok.stderr)
        target.write_text(json.dumps({'x': 2}))
        bad = subprocess.run(['ssh-keygen', '-Y', 'verify', '-f', str(signers), '-I',
                              'lumenos-release', '-n', 'lumenos-update', '-s',
                              str(target) + '.sig'], stdin=target.open('rb'), capture_output=True)
        self.assertNotEqual(bad.returncode, 0)


if __name__ == '__main__':
    unittest.main()
