#!/usr/bin/env bash
set -euo pipefail

cfg_dir="$HOME/.config/resdash"
key_path="$cfg_dir/id_resdash"

mkdir -p "$cfg_dir"
chmod 700 "$cfg_dir"

if [ ! -f "$key_path" ]; then
    ssh-keygen -t ed25519 -N '' -C resdash-collector -f "$key_path" >/dev/null
    chmod 600 "$key_path"
    chmod 644 "${key_path}.pub"
fi

cat "${key_path}.pub"
