"""Exercise the release updater without changing the checkout or contacting npm."""
import base64
import hashlib
import io
import json
from pathlib import Path
import runpy
import shutil
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]


class RuntimeTest(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        root = Path(work.name)
        self.script = root / 'scripts/fetch-upstream-runtime.py'
        self.script.parent.mkdir()
        shutil.copyfile(ROOT / 'scripts/fetch-upstream-runtime.py', self.script)
        self.path = root / '_extensions/jsxgraph/upstream-runtime.json'
        self.path.parent.mkdir(parents=True)
        self.path.write_bytes((ROOT / '_extensions/jsxgraph/upstream-runtime.json').read_bytes())
        self.release = '99.8.7'
        self.tag = 'refs/tags/v' + self.release
        self.commit = 'b' * 40
        archive = io.BytesIO()
        with tarfile.open(fileobj=archive, mode='w:gz') as package:
            files = {source: source.encode() for source in self.record()['sources'].values()}
            files['package/package.json'] = json.dumps({'name': 'jsxgraph', 'version': self.release}).encode()
            for name, data in files.items():
                info = tarfile.TarInfo(name)
                info.size = len(data)
                package.addfile(info, io.BytesIO(data))
        self.data = archive.getvalue()
        self.integrity = 'sha512-' + base64.b64encode(hashlib.sha512(self.data).digest()).decode()

    def record(self):
        return json.loads(self.path.read_text())

    def run_script(self, *args):
        def download(url, timeout):
            if url == 'https://registry.npmjs.org/jsxgraph/' + self.release:
                return io.BytesIO(json.dumps({'dist': {'integrity': self.integrity}}).encode())
            self.assertEqual(url, 'https://registry.npmjs.org/jsxgraph/-/jsxgraph-' + self.release + '.tgz')
            return io.BytesIO(self.data)

        refs = f'{"a" * 40}\t{self.tag}\n{self.commit}\t{self.tag}^{{}}\n'
        with patch.object(sys, 'argv', [str(self.script), *args]), \
             patch('subprocess.check_output', return_value=refs), \
             patch('urllib.request.urlopen', side_effect=download):
            runpy.run_path(str(self.script), run_name='__main__')

    def test_update_and_verify(self):
        self.run_script('--update', self.release)
        record = self.record()
        self.assertEqual(record['runtimeVersion'], self.release)
        self.assertEqual(record['commit'], self.commit)
        self.assertEqual(record['npm']['integrity'], self.integrity)
        self.assertEqual(self.path.read_text().count(self.release), 1)
        for name, source in record['sources'].items():
            self.assertEqual(record['files'][name], hashlib.sha256(source.encode()).hexdigest())
            self.assertEqual((self.path.parent / name).read_bytes(), source.encode())
        self.run_script('--check')
        asset = self.path.parent / 'resources/js/jsxgraphcore.js'
        asset.write_bytes(b'stale')
        with self.assertRaisesRegex(SystemExit, 'Bundled file differs'):
            self.run_script('--check')
        self.assertEqual(asset.read_bytes(), b'stale')

    def test_package_version_must_match_the_pin_even_if_integrity_matches(self):
        self.run_script('--update', self.release)
        record = self.record()
        self.release = '99.8.8'
        record['runtimeVersion'] = self.release
        self.path.write_text(json.dumps(record))
        with self.assertRaisesRegex(SystemExit, 'Unexpected npm package name or version'):
            self.run_script('--check')

    def test_bad_download_leaves_the_old_pin_and_files_alone(self):
        before = self.path.read_bytes()
        self.data += b'changed'
        with self.assertRaisesRegex(SystemExit, 'integrity mismatch'):
            self.run_script('--update', self.release)
        self.assertEqual(self.path.read_bytes(), before)
        self.assertFalse((self.path.parent / 'resources').exists())


if __name__ == '__main__':
    unittest.main()
