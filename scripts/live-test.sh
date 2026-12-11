#!/usr/bin/env bash
# LIVE suite on this Mac: real voice models, the real brain (your Keychain key), the real overlay
# in Chromium; only the microphone device is replaced by phrases a macOS voice speaks.
# What it checks and why: packages/e2e/LIVE.md.
#
#   scripts/live-test.sh                      # your settings (a copy), uk + en + ru, ~3-6 min
#   scripts/live-test.sh --profile=both       # also a fresh install (no settings)
#   scripts/live-test.sh --langs=uk           # one language
#   scripts/live-test.sh --allow-downloads    # let voice fetch a chosen model that is not on disk
#   scripts/live-test.sh --no-roundtrip       # skip re-hearing the replies (saves ~1 min)
#   E2E_HEADED=1 scripts/live-test.sh         # Chrome in a visible window (if headless Chrome hangs)
#
# Safe to run next to a running Engine: own data dir (temp), own port, ~/.agentic-engine is only
# read. It makes a few real model calls (cost: a few cents at most). Exit 0 = all PASS.
# Report: packages/e2e/artifacts/live/<time>/report.md (git-ignored, stays on this Mac).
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
