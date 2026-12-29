#!/usr/bin/env python3
"""Write the signed-channel pointer for one UI release.

The channel file is the only thing the device trusts directly: it is signed
(see sign.sh) and pins the release manifest by sha256, which in turn pins the
archive and every file. Devices fetch it from a stable URL:
  https://github.com/<repo>/releases/latest/download/ui-<channel>.json (+ .sig)

--channel dev writes a developer channel instead (developer-channels-v1): version
X.Y.Z-dev.YYYYMMDD.N, payload URLs under an explicit https:// base on the owner's
build server, and a signed {"development": {"schema": 1, "revision": N}} marker.
It is signed with `sign.sh --dev` (namespace lumenos-update-dev), never the release
key. Stable and beta channels refuse developer versions and markers.
"""
import argparse
import datetime
import hashlib
import ipaddress
import json
import re
import sys
import unicodedata
from pathlib import Path
from urllib.parse import urlsplit

# The device updater (lumenos-update release_notes) refuses anything outside these bounds,
# so a release whose notes it would reject fails here, before it is signed.
NOTES_TITLE_MAX = 80
NOTES_ITEM_MAX = 160
NOTES_ITEMS_MAX = 20
NOTES_BYTES_MAX = 8192


MAX_REVISION = 9007199254740991
DEV_VERSION_RE = re.compile(
    r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)-dev\.([0-9]{8})\.([1-9][0-9]*)')
BASE_PIECE_RE = re.compile(r'[A-Za-z0-9._~-]+')


def dev_version(value):
    """X.Y.Z-dev.YYYYMMDD.N with a canonical core, a real calendar date and N >= 1."""
    m = DEV_VERSION_RE.fullmatch(value) if isinstance(value, str) else None
    if not m:
        raise ValueError('developer version must be X.Y.Z-dev.YYYYMMDD.N, like 0.6.0-dev.20261228.1')
    date = m.group(4)
    try:
        datetime.date(int(date[:4]), int(date[4:6]), int(date[6:]))
    except ValueError:
        raise ValueError('developer version date is not a real date: ' + date) from None
    # The Mirror's own bounds (developer_policy.version): 64 characters, core < 2^31, sequence <= 2^53-1.
    if len(value) > 64 or any(int(n) > (1 << 31) - 1 for n in m.group(1, 2, 3)) or int(m.group(5)) > MAX_REVISION:
        raise ValueError('developer version exceeds the Mirror bounds (64 characters, core < 2^31, sequence <= 2^53-1)')
    return value


def is_dev_version(value):
    return isinstance(value, str) and re.search(r'-[^+]*dev', value, re.IGNORECASE) is not None


def dev_revision(value):
    if type(value) is not int or not 1 <= value <= MAX_REVISION:
        raise ValueError('developer metadata revision must be an integer from 1 to %d' % MAX_REVISION)
    return value


HOST_RE = re.compile(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*')


def dev_base_url(value):
    """A canonical https:// directory URL ending in '/', by the Mirror's developer URL rules
    (developer_policy.https_url): lower-case host or normalized IP, port 1-65535 (443 omitted),
    no userinfo, %, controls, query or fragment, plain path segments, at most 1024 characters."""
    bad = ValueError('base URL must be canonical https://host[:port]/path/ ending in /')
    if (not isinstance(value, str) or not 0 < len(value) <= 1024 or not value.isascii()
            or any(c.isspace() or ord(c) < 32 or ord(c) == 127 or c in '%\\?#@' for c in value)):
        raise bad
    try:
        parts = urlsplit(value)
        host, port = parts.hostname, parts.port
    except ValueError:
        raise bad from None
    if not value.startswith('https://') or parts.scheme != 'https' or not host or not parts.path.endswith('/'):
        raise bad
    try:
        address = ipaddress.ip_address(host)
        normal = '[%s]' % address.compressed if address.version == 6 else str(address)
    except ValueError:
        if len(host) > 253 or not HOST_RE.fullmatch(host):
            raise bad from None
        normal = host
    if port is not None and (not 1 <= port <= 65535 or port == 443):
        raise bad
    if parts.netloc != normal + ('' if port is None else ':%d' % port):
        raise bad
    pieces = parts.path.split('/')[1:-1]
    if any(p in ('.', '..') or not BASE_PIECE_RE.fullmatch(p) for p in pieces):
        raise ValueError('base URL path must use plain segments')
    return value


def _plain(value, limit, what):
    if not isinstance(value, str) or not value or len(value) > limit or value != value.strip():
        raise ValueError('%s must be 1-%d characters of trimmed text' % (what, limit))
    for ch in value:
        if unicodedata.category(ch)[0] == 'C' or unicodedata.category(ch) in ('Zl', 'Zp'):
            raise ValueError('%s contains a control or format character' % what)
    return value


def release_notes(value):
    """The signed changelog shown on the owner page: {"title": str, "items": [str]}."""
    if not isinstance(value, dict) or set(value) != {'title', 'items'}:
        raise ValueError('notes must be {"title": str, "items": [str]} with no other keys')
    items = value['items']
    if not isinstance(items, list) or not 1 <= len(items) <= NOTES_ITEMS_MAX:
        raise ValueError('notes.items must list 1-%d entries' % NOTES_ITEMS_MAX)
    notes = {'title': _plain(value['title'], NOTES_TITLE_MAX, 'notes.title'),
             'items': [_plain(item, NOTES_ITEM_MAX, 'notes.items[%d]' % i) for i, item in enumerate(items)]}
    if len(json.dumps(notes, sort_keys=True)) > NOTES_BYTES_MAX:
        raise ValueError('notes exceed %d bytes' % NOTES_BYTES_MAX)
    return notes


def channel(manifest_path, repo, channel_name, min_interval_hours=0, notes=None):
    manifest_bytes = manifest_path.read_bytes()
    manifest = json.loads(manifest_bytes)
    if channel_name not in ('stable', 'beta'):
        raise ValueError('official channels are stable or beta; use dev_channel for developer builds')
    if is_dev_version(manifest['version']):
        raise ValueError('a developer version cannot be published on the %s channel' % channel_name)
    tag = 'v' + manifest['version']
    base = f'https://github.com/{repo}/releases/download/{tag}/'
    value = {
        'schema': 1,
        'channel': channel_name,
        'component': manifest['component'],
        'version': manifest['version'],
        'platform_api': manifest['platform_api'],
        'manifest': {'url': base + manifest_path.name, 'bytes': len(manifest_bytes),
                     'sha256': hashlib.sha256(manifest_bytes).hexdigest()},
        'archive': {'url': base + manifest['archive']['name'],
                    'bytes': manifest['archive']['bytes'],
                    'sha256': manifest['archive']['sha256']},
        'min_interval_hours': min_interval_hours,
    }
    if notes is not None:
        value['notes'] = release_notes(notes)
    return value


def dev_channel(manifest_path, base_url, revision, notes=None):
    """Developer channel for one build: payloads under base_url, signed development marker."""
    manifest_bytes = manifest_path.read_bytes()
    manifest = json.loads(manifest_bytes)
    version = dev_version(manifest['version'])
    base = dev_base_url(base_url)
    stem = 'lumenos-ui-' + version
    if manifest_path.name != stem + '.manifest.json' or manifest['archive']['name'] != stem + '.tar.gz':
        raise ValueError('developer artifact names must carry the developer version')
    value = {
        'schema': 1,
        'channel': 'dev',
        'component': manifest['component'],
        'version': version,
        'platform_api': manifest['platform_api'],
        'manifest': {'url': base + manifest_path.name, 'bytes': len(manifest_bytes),
                     'sha256': hashlib.sha256(manifest_bytes).hexdigest()},
        'archive': {'url': base + manifest['archive']['name'],
                    'bytes': manifest['archive']['bytes'],
                    'sha256': manifest['archive']['sha256']},
        'min_interval_hours': 0,
        'development': {'schema': 1, 'revision': dev_revision(revision)},
    }
    if notes is not None:
        value['notes'] = release_notes(notes)
    return value


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--manifest', required=True, type=Path)
    parser.add_argument('--repo', help='owner/name on GitHub (stable and beta)')
    parser.add_argument('--channel', default='stable', choices=('stable', 'beta', 'dev'))
    parser.add_argument('--base-url', help='dev: https:// directory the build is served from')
    parser.add_argument('--dev-revision', type=int, help='dev: signed metadata revision (1, 2, …)')
    parser.add_argument('--out', required=True, type=Path)
    parser.add_argument('--notes', type=Path, help='release/notes/<version>.json: the signed changelog')
    args = parser.parse_args(argv)
    notes = json.loads(args.notes.read_text()) if args.notes else None
    if args.channel == 'dev':
        if args.repo or args.base_url is None or args.dev_revision is None:
            parser.error('--channel dev needs --base-url and --dev-revision, and no --repo')
        value = dev_channel(args.manifest, args.base_url, args.dev_revision, notes=notes)
    else:
        if not args.repo or args.base_url is not None or args.dev_revision is not None:
            parser.error('stable and beta need --repo, and no --base-url or --dev-revision')
        value = channel(args.manifest, args.repo, args.channel, notes=notes)
    args.out.write_text(json.dumps(value, indent=1, sort_keys=True) + '\n')
    print(args.out)


if __name__ == '__main__':
    sys.exit(main())
