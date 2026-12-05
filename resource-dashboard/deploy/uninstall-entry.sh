#!/usr/bin/env bash
set -euo pipefail

auth_keys="$HOME/.ssh/authorized_keys"
if [ -f "$auth_keys" ]; then
    tmp_file="$(mktemp "${auth_keys}.tmp.XXXXXX")"
    awk '!/ resdash-collector$/' "$auth_keys" > "$tmp_file"
    chmod 600 "$tmp_file"
    mv "$tmp_file" "$auth_keys"
fi

rm -rf "$HOME/.local/lib/resdash"
