#!/usr/bin/env bash
set -euo pipefail

auth_keys="$HOME/.ssh/authorized_keys"
if [ -e "$auth_keys" ] || [ -L "$auth_keys" ]; then
    target="$auth_keys"
    while [ -L "$target" ]; do
        link_dest="$(readlink "$target")"
        case "$link_dest" in
            /*) target="$link_dest" ;;
            *) target="$(cd "$(dirname "$target")" && pwd)/$link_dest" ;;
        esac
    done

    if [ -f "$target" ]; then
        lock_dir="${target}.resdash.lock"
        attempts=0
        while ! mkdir "$lock_dir" 2>/dev/null; do
            attempts=$((attempts + 1))
            if [ "$attempts" -ge 100 ]; then
                echo "Error: could not acquire lock $lock_dir" >&2
                exit 1
            fi
            sleep 0.05
        done
        trap 'rmdir "$lock_dir" 2>/dev/null || true' EXIT

        tmp_file="$(mktemp "$(dirname "$target")/.authorized_keys.tmp.XXXXXX")"
        cp -p "$target" "$tmp_file"
        python3 - "$target" "$tmp_file" <<'PYEOF'
import re
import sys

src, dst = sys.argv[1], sys.argv[2]
pattern = re.compile(rb'^restrict,command="[^"]*resdash-[a-z]+-entry" .* resdash-collector\r?\n?$')

with open(src, 'rb') as f:
    lines = f.read().splitlines(True)

kept = [line for line in lines if not pattern.match(line)]
with open(dst, 'wb') as f:
    f.writelines(kept)
PYEOF
        mv -f "$tmp_file" "$target"
    fi
fi

rm -rf "$HOME/.local/lib/resdash"
