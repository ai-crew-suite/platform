#!/usr/bin/env bash
set -euo pipefail

PLATFORM_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORKBENCH_ROOT="${1:-$(cd "$PLATFORM_ROOT/.." && pwd)/workbench}"

if [[ ! -d "$WORKBENCH_ROOT" ]]; then
  echo "Workbench repository not found at $WORKBENCH_ROOT" >&2
  exit 1
fi

echo "Platform root: $PLATFORM_ROOT"
echo "Workbench root: $WORKBENCH_ROOT"
echo "Register @ai-crew-suite/plugin-platform-backend and @ai-crew-suite/plugin-platform"
echo "in workbench backend/frontend plugin composition roots."
echo "Apply packages/storage-postgres migrations through workbench PostgreSQL."
echo "Start apps/token-broker and apps/execution-worker separately."
