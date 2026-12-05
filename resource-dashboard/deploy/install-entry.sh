#!/usr/bin/env bash
set -euo pipefail

usage() {
    echo "Usage: $0 <host|sidecar>" >&2
    exit 2
}

[ $# -eq 1 ] || usage
mode="$1"
case "$mode" in
    host)
        entry="resdash-host-entry"
        ;;
    sidecar)
        entry="resdash-sidecar-entry"
        ;;
    *)
        usage
        ;;
esac

if [[ ! "$HOME" =~ ^/[A-Za-z0-9._/-]+$ ]]; then
    echo "Error: HOME contains unsafe characters" >&2
    exit 2
fi

# Read and validate public key from stdin before acquiring lock or installing files
pubkey_raw="$(cat)"
if [ -z "$pubkey_raw" ]; then
    echo "Error: empty public key" >&2
    exit 2
fi
line_count="$(printf '%s\n' "$pubkey_raw" | wc -l | tr -d ' ')"
if [ "$line_count" -ne 1 ]; then
    echo "Error: public key must be a single line" >&2
    exit 2
fi

if [[ ! "$pubkey_raw" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ [A-Za-z0-9_.@+:=/-]+)?$ ]]; then
    echo "Error: only ssh-ed25519 public keys with safe comments are accepted" >&2
    exit 2
fi

key_b64="$(printf '%s' "$pubkey_raw" | awk '{print $2}')"
python3 - "$key_b64" <<'PYEOF'
import base64
import sys

try:
    blob = base64.b64decode(sys.argv[1], validate=True)
except Exception:
    sys.exit(2)

expected_prefix = b'\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20'
if len(blob) != 51 or not blob.startswith(expected_prefix):
    sys.exit(2)
PYEOF

calc_sha256() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$1" | awk '{print $1}'
    elif command -v shasum >/dev/null 2>&1; then
        shasum -a 256 "$1" | awk '{print $1}'
    else
        echo "Error: sha256sum or shasum not found" >&2
        exit 1
    fi
}

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LIB_DIR="$HOME/.local/lib/resdash"
ssh_dir="$HOME/.ssh"
auth_keys="$ssh_dir/authorized_keys"

mkdir -p -m 700 "$ssh_dir"
chmod 700 "$ssh_dir"

# Resolve symlink to actual target file
target="$auth_keys"
while [ -L "$target" ]; do
    link_dest="$(readlink "$target")"
    case "$link_dest" in
        /*) target="$link_dest" ;;
        *) target="$(cd "$(dirname "$target")" && pwd)/$link_dest" ;;
    esac
done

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

# Check authorized_keys state inside the lock before modifying anything
if [ -f "$target" ]; then
    if [ -s "$target" ] && [ "$(tail -c 1 "$target" | wc -l | tr -d ' ')" -eq 0 ]; then
        echo "Error: $target is non-empty and missing a trailing newline; please add one manually" >&2
        exit 2
    fi

    exact_line="restrict,command=\"${LIB_DIR}/${entry}\" ${pubkey_raw} resdash-collector"
    key_status="$(python3 - "$target" "$key_b64" "$exact_line" <<'PYEOF'
import sys

target_path, key_b64, exact_line = sys.argv[1], sys.argv[2], sys.argv[3]
has_exact = False
has_other = False
with open(target_path, 'r', encoding='utf-8', errors='replace') as f:
    for raw in f:
        line = raw.rstrip('\r\n')
        if not line or line.lstrip().startswith('#'):
            continue
        if key_b64 in line.split():
            if line == exact_line:
                has_exact = True
            else:
                has_other = True
if has_other:
    print('conflict')
elif has_exact:
    print('exact')
else:
    print('none')
PYEOF
)"
    if [ "$key_status" = "conflict" ]; then
        echo "Error: public key already exists in $target without the exact restricted entry" >&2
        exit 2
    fi
fi

mkdir -p -m 755 "$LIB_DIR"

install_and_verify() {
    local src="$1"
    local dst="$2"
    local src_hash dst_hash tmp_dst
    [ -r "$src" ] || { echo "Missing source file: $src" >&2; exit 1; }
    src_hash="$(calc_sha256 "$src")"
    tmp_dst="$(mktemp "$LIB_DIR/.tmp.XXXXXX")"
    cp "$src" "$tmp_dst"
    chmod 755 "$tmp_dst"
    dst_hash="$(calc_sha256 "$tmp_dst")"
    if [ "$src_hash" != "$dst_hash" ]; then
        rm -f "$tmp_dst"
        echo "sha256 mismatch for $dst" >&2
        exit 1
    fi
    mv -f "$tmp_dst" "$dst"
}

install_and_verify "$SCRIPT_DIR/$entry" "$LIB_DIR/$entry"

if [ "$mode" = "host" ]; then
    if [ -r "$SCRIPT_DIR/host_sampler.sh" ]; then
        sampler_src="$SCRIPT_DIR/host_sampler.sh"
    else
        sampler_src="$SCRIPT_DIR/../collectors/host_sampler.sh"
    fi
    install_and_verify "$sampler_src" "$LIB_DIR/host_sampler.sh"
fi

if [ "${key_status:-none}" = "exact" ]; then
    chmod 600 "$target"
    exit 0
fi

tmp_file="$(mktemp "$(dirname "$target")/.authorized_keys.tmp.XXXXXX")"
if [ -f "$target" ]; then
    cp -p "$target" "$tmp_file"
else
    : > "$tmp_file"
fi
chmod 600 "$tmp_file"

printf 'restrict,command="%s/%s" %s resdash-collector\n' "$LIB_DIR" "$entry" "$pubkey_raw" >> "$tmp_file"
mv -f "$tmp_file" "$target"
