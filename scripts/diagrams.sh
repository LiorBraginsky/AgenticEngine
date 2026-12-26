#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

bunx playwright@1.65.1 install chromium-headless-shell
bunx likec4@1.62.0 export jpg --light --quality 90 --sequence --flat \
  --filter voice --filter remember --filter action --filter background --filter reminder \
  --output docs/images/how-it-works docs/diagrams
