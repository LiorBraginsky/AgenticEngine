#!/usr/bin/env bash
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

if [ "$(uname)" != "Darwin" ]; then echo "The live suite needs macOS. On Linux: bun test (L1)."; exit 2; fi
missing=0
for tool in bun uv; do command -v "$tool" >/dev/null || { echo "missing: $tool"; missing=1; }; done
[ -x /usr/bin/say ] || { echo "missing: /usr/bin/say"; missing=1; }
if [ ! -d "/Applications/Google Chrome.app" ] && [ -z "${E2E_CHROMIUM_PATH:-}" ]; then
  echo "missing: Google Chrome (or set E2E_CHROMIUM_PATH to a Chromium binary)"; missing=1
fi
[ "$missing" = 0 ] || exit 2

bun install --frozen-lockfile >/dev/null || { echo "bun install failed"; exit 1; }
exec bun run packages/e2e/src/live/run.ts "$@"
