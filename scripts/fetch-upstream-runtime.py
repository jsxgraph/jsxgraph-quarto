#!/usr/bin/env python3
"""Restore the pinned JSXGraph files from npm, verify them, or pin a new release."""
import argparse
import base64
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import tarfile
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
EXTENSION = ROOT / '_extensions/jsxgraph'
MANIFEST = EXTENSION / 'upstream-runtime.json'


def release_commit(repository, version):
    # npm's gitHead can differ from the release tag. Peel annotated tags.
    tag = 'refs/tags/v' + version
    refs = subprocess.check_output([
        'git', 'ls-remote', '--tags', 'https://github.com/' + repository + '.git', tag, tag + '^{}'
    ], text=True, timeout=120)
    targets = {ref: sha for sha, ref in (line.split() for line in refs.splitlines())}
    if tag not in targets:
        raise SystemExit('Missing JSXGraph release tag ' + tag)
    return targets.get(tag + '^{}', targets[tag])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', action='store_true', help='compare instead of writing')
    mode.add_argument('--update', metavar='VERSION', help='pin a new x.y.z release and refresh the files')
    args = parser.parse_args()
    record = json.loads(MANIFEST.read_text())
    version = args.update if args.update is not None else record['runtimeVersion']
    if not isinstance(version, str) or not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', version):
        raise SystemExit('Expected an exact JSXGraph release (x.y.z)')
    npm = record['npm']
    name = npm['package']
    registry = 'https://registry.npmjs.org/' + name
    if args.update:
        record['runtimeVersion'] = version
        record['commit'] = release_commit(record['repository'], version)
        with urllib.request.urlopen(f'{registry}/{version}', timeout=120) as response:
            npm['integrity'] = json.load(response)['dist']['integrity']

    with urllib.request.urlopen(f'{registry}/-/{name}-{version}.tgz', timeout=120) as response:
        data = response.read()
    integrity = 'sha512-' + base64.b64encode(hashlib.sha512(data).digest()).decode()
    if integrity != npm['integrity']:
        raise SystemExit('npm tarball integrity mismatch')
    with tarfile.open(fileobj=io.BytesIO(data)) as package:
        metadata = json.load(package.extractfile('package/package.json'))
        if (metadata['name'], metadata['version']) != (name, version):
            raise SystemExit('Unexpected npm package name or version')
        files = {dest: package.extractfile(src).read() for dest, src in record['sources'].items()}

    # Verify the entire download before replacing any bundled file.
    if set(files) != set(record['files']):
        raise SystemExit('Unexpected runtime inventory')
    hashes = {path: hashlib.sha256(content).hexdigest() for path, content in files.items()}
    if args.update:
        record['files'] = hashes
    elif hashes != record['files']:
        raise SystemExit('Released files differ from the recorded hashes')

    for path, content in files.items():
        target = EXTENSION / path
        if args.check:
            if target.read_bytes() != content:
                raise SystemExit('Bundled file differs from the npm release: ' + path)
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
    if args.update:
        MANIFEST.write_text(json.dumps(record, indent=2) + '\n')
    print(f'JSXGraph {version}: npm integrity, recorded hashes and bundled files agree.')


if __name__ == '__main__':
    main()
