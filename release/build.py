#!/usr/bin/env python3
"""Build a reproducible LumenOS UI release artifact.

Produces, in --out:
  lumenos-ui-<version>.tar.gz           deterministic archive of the runtime files
  lumenos-ui-<version>.manifest.json    per-file sha256/bytes/mode + archive hash

Only the explicit runtime allowlist below is packaged: never tests, previews,
node_modules, generated feed JSON or operator files. The archive layout is:
  www/...   static files served by lumenos-web at /ui/lumenos-ui/
  lib/...   Python feeders run by the image's systemd units

The release declares the platform contract it needs (PLATFORM_API). The device
updater refuses a release whose platform_api it does not support.
"""
import argparse
import gzip
import hashlib
import io
import json
import re
import sys
import subprocess
import tarfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
COMPONENT = 'ui'
# Bump when the UI needs something new from the image (feed paths, server
# behaviour, unit names, Cog features). The image declares what it supports.
# 3: face renderer (face_tag on /api/display, GET /api/face); tolerates an image without them.
# 4: face pages, schedules and motion (face-pages spec 8.1): the renderer asks for ?schema=2 on /api/display and
#    /api/face and runs the page rules itself (apps/face-rules.js). Against an API3 platform it still works: the
#    query is ignored, schema 1 arrives and renders as one Home page with no rules.
PLATFORM_API = 4
WWW_FILES = ('index.html', 'app.js', 'theme.css', 'widgets.css', 'settings.html',
             'settings.js', 'gestures.js', 'debug.js')
WWW_DIRS = {'apps': ('.js', '.css'), 'logos': ('.svg',), 'fonts': ('.ttf', '.woff2', '.txt')}
LIB_FILES = ('lumenos-ui-state.py', 'lumenos-conditions.py', 'lumenos-brief.py',
             'lumenos-push.py', 'lumenos-sources.py')
LIB_DIRS = {'sources': ('.py',)}
VERSION_RE = re.compile(r'^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$')
# A developer build is exactly X.Y.Z-dev.YYYYMMDD.N (channel.dev_version checks the date).
DEV_LIKE_RE = re.compile(r'-[^+]*\bdev', re.IGNORECASE)
MAX_FILE = 16 * 1024 * 1024


def _channel_module():
    """release/channel.py by path, so `python3 -I release/build.py` works too."""
    import importlib.util
    spec = importlib.util.spec_from_file_location('lumenos_ui_release_channel', Path(__file__).with_name('channel.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def collect(repo=REPO):
    """Return sorted [(archive_path, source_path, mode)]."""
    out = []
    for name in WWW_FILES:
        out.append(('www/' + name, repo / name, 0o644))
    for directory, suffixes in WWW_DIRS.items():
        for path in sorted((repo / directory).rglob('*')):
            if path.is_file() and path.suffix in suffixes:
                out.append(('www/' + path.relative_to(repo).as_posix(), path, 0o644))
    for name in LIB_FILES:
        out.append(('lib/' + name, repo / name, 0o644))
    for directory, suffixes in LIB_DIRS.items():
        for path in sorted((repo / directory).rglob('*')):
            if path.is_file() and path.suffix in suffixes and '__pycache__' not in path.parts:
                out.append(('lib/' + path.relative_to(repo).as_posix(), path, 0o644))
    seen = set()
    for archive_path, source, _ in out:
        if archive_path in seen:
            raise ValueError('duplicate release path: ' + archive_path)
        seen.add(archive_path)
        if source.is_symlink() or not source.is_file():
            raise ValueError('release input must be a regular file: ' + str(source))
        if source.stat().st_size > MAX_FILE:
            raise ValueError('release input too large: ' + str(source))
    return sorted(out)


def build(version, out_dir, repo=REPO, source_commit=None):
    if not VERSION_RE.match(version):
        raise ValueError('version must be semver like 1.2.3 or 1.2.3-beta.1')
    if DEV_LIKE_RE.search(version):
        _channel_module().dev_version(version)       # one shared developer version rule
    if source_commit is None:
        try:source_commit=subprocess.check_output(['git','-C',str(repo),'rev-parse','HEAD'],text=True,timeout=5).strip()
        except (OSError,subprocess.SubprocessError):raise ValueError('source_commit is required outside a Git checkout')from None
    if not re.fullmatch(r'[0-9a-f]{40}',source_commit):raise ValueError('source_commit must be a full Git commit')
    files = collect(repo)
    raw = io.BytesIO()
    entries = []
    with tarfile.open(fileobj=raw, mode='w', format=tarfile.PAX_FORMAT) as tar:
        for archive_path, source, mode in files:
            data = source.read_bytes()
            info = tarfile.TarInfo(archive_path)
            info.size = len(data)
            info.mode = mode
            info.mtime = 0
            info.uid = info.gid = 0
            info.uname = info.gname = ''
            tar.addfile(info, io.BytesIO(data))
            entries.append({'path': archive_path, 'bytes': len(data), 'mode': oct(mode),
                            'sha256': hashlib.sha256(data).hexdigest()})
    compressed = io.BytesIO()
    with gzip.GzipFile(fileobj=compressed, mode='wb', mtime=0, compresslevel=9) as gz:
        gz.write(raw.getvalue())
    archive = compressed.getvalue()
    name = f'lumenos-ui-{version}.tar.gz'
    manifest = {
        'schema': 1,
        'component': COMPONENT,
        'version': version,
        'platform_api': PLATFORM_API,
        'source_commit': source_commit,
        'archive': {'name': name, 'bytes': len(archive),
                    'sha256': hashlib.sha256(archive).hexdigest()},
        'files': entries,
    }
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / name).write_bytes(archive)
    manifest_path = out_dir / f'lumenos-ui-{version}.manifest.json'
    manifest_path.write_text(json.dumps(manifest, indent=1, sort_keys=True) + '\n')
    return manifest


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--version', required=True)
    parser.add_argument('--out', required=True, type=Path)
    parser.add_argument('--source-commit')
    args = parser.parse_args(argv)
    manifest = build(args.version, args.out, source_commit=args.source_commit)
    print(json.dumps({'version': manifest['version'], 'files': len(manifest['files']),
                      'archive': manifest['archive']}))


if __name__ == '__main__':
    sys.exit(main())
