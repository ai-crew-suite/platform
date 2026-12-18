#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 <function_name>" >&2
  exit 1
fi

FUNC_NAME="$1"
DIRS=("apps" "packages" "plugins")
DIR_COUNT="${#DIRS[@]}"

TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

for d in "${DIRS[@]}"; do
  [[ -d "$d" ]] || continue
  prefix="${d%/}/"

  grep -rl \
    --exclude-dir={node_modules,dist,.git,.turbo,coverage} \
    "\b${FUNC_NAME}\b" "$d" 2>/dev/null | while IFS= read -r filepath; do
      rel_path="${filepath#"$prefix"}"
      printf "%s\t%s\n" "$rel_path" "$d"
    done || true
done | sort -u > "$TMP_DIR/matches.tsv"

if [[ ! -s "$TMP_DIR/matches.tsv" ]]; then
  echo "No occurrences of '$FUNC_NAME' found in apps/, packages/, or plugins/."
  exit 0
fi

cut -f1 "$TMP_DIR/matches.tsv" | sort | uniq -c | while read -r count rel_file; do
  if [[ "$count" -ne "$DIR_COUNT" ]]; then
    present_in=$(awk -F'\t' -v f="$rel_file" '$1 == f {printf "%s ", $2}' "$TMP_DIR/matches.tsv")
    echo "$rel_file"
  fi
done
