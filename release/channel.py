#!/usr/bin/env python3
"""Write the signed-channel pointer for one UI release.

The channel file is the only thing the device trusts directly: it is signed
(see sign.sh) and pins the release manifest by sha256, which in turn pins the
archive and every file. Devices fetch it from a stable URL:
  https://github.com/<repo>/releases/latest/download/ui-<channel>.json (+ .sig)
"""
import argparse
import hashlib
import json
import sys
import unicodedata
from pathlib import Path

# The device updater (lumenos-update release_notes) refuses anything outside these bounds,
# so a release whose notes it would reject fails here, before it is signed.
NOTES_TITLE_MAX = 80
NOTES_ITEM_MAX = 160
NOTES_ITEMS_MAX = 20
NOTES_BYTES_MAX = 8192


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


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--manifest', required=True, type=Path)
    parser.add_argument('--repo', required=True, help='owner/name on GitHub')
    parser.add_argument('--channel', default='stable', choices=('stable', 'beta'))
    parser.add_argument('--out', required=True, type=Path)
    parser.add_argument('--notes', type=Path, help='release/notes/<version>.json: the signed changelog')
    args = parser.parse_args(argv)
    notes = json.loads(args.notes.read_text()) if args.notes else None
    value = channel(args.manifest, args.repo, args.channel, notes=notes)
    args.out.write_text(json.dumps(value, indent=1, sort_keys=True) + '\n')
    print(args.out)


if __name__ == '__main__':
    sys.exit(main())
