#!/bin/sh
# Sign a channel file with an OpenSSH key (ed25519). Devices verify with
#   ssh-keygen -Y verify -f /etc/lumenos/update/allowed_signers \
#     -I lumenos-release -n lumenos-update -s FILE.sig < FILE
# openssh-client is already in the LumenOS image, so no extra crypto library.
#
# Usage: release/sign.sh PRIVATE_KEY FILE         -> writes FILE.sig (official channel)
#        release/sign.sh --dev DEV_KEY FILE       -> developer channel, namespace
#                                                   lumenos-update-dev, principal
#                                                   lumenos-development on the Mirror
# Keep the private key OFF the device and out of git (CI uses a repo secret).
# Never sign a developer channel with the official release key.
set -eu
namespace=lumenos-update
if [ "${1:-}" = "--dev" ]; then
  namespace=lumenos-update-dev
  shift
fi
[ "$#" -eq 2 ] || { echo "usage: sign.sh [--dev] PRIVATE_KEY FILE" >&2; exit 2; }
key=$1
file=$2
[ -f "$key" ] || { echo "missing signing key: $key" >&2; exit 1; }
[ -f "$file" ] || { echo "missing file: $file" >&2; exit 1; }
rm -f "$file.sig"
ssh-keygen -Y sign -q -f "$key" -n "$namespace" "$file"
echo "$file.sig"
