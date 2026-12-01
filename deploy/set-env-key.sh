#!/bin/sh
# Sets one NAME=value line in an env file, reading the value from standard input so it is never
# an argument (never in a process list). Refuses an empty value or one containing a newline.
# The file is rewritten to a temporary file in the same directory (umask 077) and renamed over
# the original, so it is replaced whole and stays mode 600. Every other line is kept.
# Usage: printf '%s' "$VALUE" | sh set-env-key.sh /opt/context-engine/.env AI_KEY_ENCRYPTION_KEYS
# (U4 cicd-pipeline.md, Deploy job change.)
set -eu

if [ "$#" -ne 2 ]; then
  echo "usage: set-env-key.sh <env-file> <NAME>  (value on standard input)" >&2
  exit 2
fi
file=$1
name=$2
case "$name" in
  '' | [0-9]* | *[!A-Za-z0-9_]*)
    echo "set-env-key: $name is not a variable name" >&2
    exit 2
    ;;
esac

# Keep every byte of the input, trailing newlines included, so they can be refused.
value=$(cat; printf x)
value=${value%x}
newline='
'
if [ -z "$value" ]; then
  echo "set-env-key: the value for $name is empty" >&2
  exit 1
fi
case "$value" in
  *"$newline"* | *"$(printf '\r')"*)
    echo "set-env-key: the value for $name contains a line break" >&2
    exit 1
    ;;
esac

umask 077
dir=$(dirname "$file")
tmp=$(mktemp "$dir/.set-env-key.XXXXXX")
trap 'rm -f "$tmp"' EXIT
if [ -f "$file" ]; then
  # grep exits 1 when no line is left: fine. Any other failure stops before the file is replaced.
  if grep -v "^$name=" "$file" >"$tmp"; then :; else
    status=$?
    [ "$status" -eq 1 ] || exit "$status"
  fi
fi
printf '%s=%s\n' "$name" "$value" >>"$tmp"
chmod 600 "$tmp"
mv "$tmp" "$file"
trap - EXIT
