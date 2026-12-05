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

if [[ "$HOME" == *[[:space:]\"]* ]]; then
    echo "Error: HOME must not contain whitespace or double quotes" >&2
    exit 2
fi

# Read and validate public key from stdin before installing any files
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
decoded_len=0
if command -v base64 >/dev/null 2>&1; then
    decoded_len="$(printf '%s' "$key_b64" | (base64 -d 2>/dev/null || base64 -D 2>/dev/null) | wc -c | tr -d ' ')"
    if [ "$decoded_len" -ne 51 ]; then
        echo "Error: invalid ssh-ed25519 key blob length" >&2
        exit 2
    fi
fi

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

ssh_dir="$HOME/.ssh"
auth_keys="$ssh_dir/authorized_keys"
if [ ! -d "$ssh_dir" ]; then
    mkdir -p -m 700 "$ssh_dir"
fi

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

key_body="$(printf '%s' "$pubkey_raw" | awk '{print $1 " " $2}')"
if [ -f "$target" ] && grep -F "$key_body" "$target" | grep -q ' resdash-collector$'; then
    exit 0
fi

tmp_file="$(mktemp "$(dirname "$target")/.authorized_keys.tmp.XXXXXX")"
if [ -f "$target" ]; then
    cp -p "$target" "$tmp_file"
    if [ -s "$tmp_file" ] && [ "$(tail -c 1 "$tmp_file" | wc -l | tr -d ' ')" -eq 0 ]; then
        printf '\n' >> "$tmp_file"
    fi
else
    : > "$tmp_file"
    chmod 600 "$tmp_file"
fi

printf 'restrict,command="%s/%s" %s resdash-collector\n' "$LIB_DIR" "$entry" "$pubkey_raw" >> "$tmp_file"
mv -f "$tmp_file" "$target"
