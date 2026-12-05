#!/usr/bin/env bash
set -euo pipefail

cfg_dir="$HOME/.config/resdash"
token_file="$cfg_dir/gh_token"

mkdir -p "$cfg_dir"
chmod 700 "$cfg_dir"

if [ -t 0 ]; then
    printf 'Enter GitHub token: ' >&2
fi
IFS= read -rs token
if [ -t 0 ]; then
    printf '\n' >&2
fi

if [ -z "$token" ]; then
    echo "Error: empty token" >&2
    exit 2
fi

umask 077
printf '%s\n' "$token" > "$token_file"
chmod 600 "$token_file"
