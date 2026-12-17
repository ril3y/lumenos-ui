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
from pathlib import Path


def channel(manifest_path, repo, channel_name, min_interval_hours=0):
    manifest_bytes = manifest_path.read_bytes()
    manifest = json.loads(manifest_bytes)
    tag = 'v' + manifest['version']
    base = f'https://github.com/{repo}/releases/download/{tag}/'
    return {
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


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--manifest', required=True, type=Path)
    parser.add_argument('--repo', required=True, help='owner/name on GitHub')
    parser.add_argument('--channel', default='stable', choices=('stable', 'beta'))
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args(argv)
    value = channel(args.manifest, args.repo, args.channel)
    args.out.write_text(json.dumps(value, indent=1, sort_keys=True) + '\n')
    print(args.out)


if __name__ == '__main__':
    sys.exit(main())
