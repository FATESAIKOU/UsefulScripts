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
mkdir -p "$LIB_DIR"

install_and_verify() {
    local src="$1"
    local dst="$2"
    local src_hash dst_hash
    [ -r "$src" ] || { echo "Missing source file: $src" >&2; exit 1; }
    src_hash="$(calc_sha256 "$src")"
    cp "$src" "$dst"
    chmod 755 "$dst"
    dst_hash="$(calc_sha256 "$dst")"
    if [ "$src_hash" != "$dst_hash" ]; then
        echo "sha256 mismatch for $dst" >&2
        exit 1
    fi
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

# Read exactly one line of ssh-ed25519 public key from stdin
pubkey_raw="$(cat)"
# Reject empty or multi-line input
if [ -z "$pubkey_raw" ]; then
    echo "Error: empty public key" >&2
    exit 2
fi
line_count="$(printf '%s\n' "$pubkey_raw" | wc -l | tr -d ' ')"
if [ "$line_count" -ne 1 ]; then
    echo "Error: public key must be a single line" >&2
    exit 2
fi

if [[ ! "$pubkey_raw" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ .*)?$ ]]; then
    echo "Error: only ssh-ed25519 public keys are accepted" >&2
    exit 2
fi

ssh_dir="$HOME/.ssh"
auth_keys="$ssh_dir/authorized_keys"
mkdir -p "$ssh_dir"
chmod 700 "$ssh_dir"
if [ ! -f "$auth_keys" ]; then
    : > "$auth_keys"
fi
chmod 600 "$auth_keys"

key_body="$(printf '%s' "$pubkey_raw" | awk '{print $1 " " $2}')"
if grep -F "$key_body" "$auth_keys" | grep -q ' resdash-collector$'; then
    exit 0
fi

printf 'restrict,command="%s/%s" %s resdash-collector\n' "$LIB_DIR" "$entry" "$pubkey_raw" >> "$auth_keys"
