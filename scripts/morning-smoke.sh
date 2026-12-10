#!/usr/bin/env bash
# Morning smoke: is main healthy on this Mac? Builds the real .app and runs the real daemon.
#
#   scripts/morning-smoke.sh            # full: checks, tests, build:app, daemon smoke
#   scripts/morning-smoke.sh --quick    # skip lint and the full test suite
#   scripts/morning-smoke.sh --no-app   # skip `bun run build:app` (smoke the daemon from source)
#
# Never touches ~/.agentic-engine: the daemon smoke runs on a temp data dir and a random port.
# Never launches the app GUI. Prints one PASS/FAIL line per step and a summary; exit 0 = all PASS.
set -uo pipefail

cd "$(dirname "$0")/.." || exit 1
REPO="$(pwd)"
QUICK=0
APP=1
for a in "$@"; do
  case "$a" in
    --quick) QUICK=1 ;;
    --no-app) APP=0 ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    *) echo "unknown option: $a"; exit 2 ;;
  esac
done

LOGDIR="$(mktemp -d "${TMPDIR:-/tmp}/morning-smoke.XXXXXX")"
RESULTS=()
FAILED=0

if [ -t 1 ]; then G=$'\e[32m'; R=$'\e[31m'; Y=$'\e[33m'; B=$'\e[1m'; N=$'\e[0m'; else G=""; R=""; Y=""; B=""; N=""; fi

pass() { RESULTS+=("${G}PASS${N}  $1"); echo "${G}PASS${N}  $1"; }
fail() { RESULTS+=("${R}FAIL${N}  $1"); echo "${R}FAIL${N}  $1"; FAILED=$((FAILED + 1)); }
warn() { RESULTS+=("${Y}WARN${N}  $1"); echo "${Y}WARN${N}  $1"; }

# step "<name>" <command...>: run it, log to a file, PASS/FAIL, show the log tail on failure.
step() {
  local name="$1"; shift
  local log="$LOGDIR/$(echo "$name" | tr -c 'A-Za-z0-9' '_').log"
  echo "${B}▶ $name${N}"
  local start=$SECONDS
  if "$@" >"$log" 2>&1; then
    pass "$name ($((SECONDS - start))s)"
  else
    fail "$name ($((SECONDS - start))s) — log: $log"
    tail -n 25 "$log" | sed 's/^/    /'
  fi
}

echo "${B}AgenticEngine morning smoke${N}  ($(git rev-parse --short HEAD 2>/dev/null) on $(git rev-parse --abbrev-ref HEAD 2>/dev/null))"
echo "logs: $LOGDIR"
echo

# ── 1. Prerequisites ───────────────────────────────────────────────────────
echo "${B}Prerequisites${N}"
# CI runs Bun 1.4.x; on 1.3.x six happy-dom card tests fail (Promise is undefined inside the cards).
if command -v bun >/dev/null; then
  BUN_V="$(bun --version)"
  case "$BUN_V" in
    0.*|1.[0-3].*) fail "bun $BUN_V is older than CI's 1.4 (run: bun upgrade)" ;;
    *) pass "bun $BUN_V" ;;
  esac
else
  fail "bun not found (curl -fsSL https://bun.sh/install | bash)"
fi
if [ "$APP" = 1 ]; then
  if command -v cargo >/dev/null; then pass "rust $(rustc --version 2>/dev/null | cut -d' ' -f2)"; else fail "cargo not found (install rustup) — or run with --no-app"; fi
  if [ "$(uname)" = "Darwin" ]; then
    if xcode-select -p >/dev/null 2>&1; then pass "Xcode command line tools"; else fail "Xcode command line tools missing (xcode-select --install)"; fi
  fi
fi
if command -v ollama >/dev/null; then
  if curl -fsS --max-time 2 http://127.0.0.1:11434/api/tags >"$LOGDIR/ollama-tags.json" 2>/dev/null; then
    OLLAMA_MODEL="$(bun -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const m=(j.models||[]).map(x=>x.name);console.log(m.find(n=>/^qwen3/.test(n))||m[0]||"")' "$LOGDIR/ollama-tags.json" 2>/dev/null)"
    if [ -n "$OLLAMA_MODEL" ]; then pass "ollama running (will try one real turn on $OLLAMA_MODEL)"; else warn "ollama running but no model pulled (ollama pull qwen3:8b)"; fi
  else
    warn "ollama installed but not running (open the Ollama app) — real local turn skipped"
  fi
else
  warn "ollama not installed (brew install ollama) — only needed for a local model"
fi
if command -v uv >/dev/null; then pass "uv $(uv --version | cut -d' ' -f2)";
elif [ -x "$HOME/.local/bin/uv" ]; then warn "uv is in ~/.local/bin but not on PATH: the app may not find it for voice downloads (brew install uv)";
else warn "uv not installed (brew install uv) — only needed for voice model downloads"; fi
if lsof -nP -iTCP:7777 -sTCP:LISTEN >/dev/null 2>&1; then
  warn "something already listens on :7777 ($(lsof -nP -iTCP:7777 -sTCP:LISTEN | awk 'NR==2{print $1" pid "$2}')): the app will use it instead of its own daemon"
fi
echo

# ── 2. Install, checks, tests ──────────────────────────────────────────────
echo "${B}Build and tests${N}"
step "bun install --frozen-lockfile" bun install --frozen-lockfile
if [ "$QUICK" = 0 ]; then step "lint" bun run lint:strict; fi
step "typecheck" bun run typecheck
step "overlay typecheck" bun run --cwd apps/overlay typecheck
if [ "$QUICK" = 0 ]; then step "bun test" bun test; fi
step "overlay build" bun run --cwd apps/overlay build

SIDECAR=""
if [ "$APP" = 1 ]; then
  if [ "$(uname)" = "Darwin" ]; then
    step "build:app (daemon sidecar + .app)" bun run build:app
    APP_PATH="$(ls -d apps/overlay/src-tauri/target/release/bundle/macos/*.app 2>/dev/null | head -1)"
    if [ -n "$APP_PATH" ] && [ -x "$APP_PATH/Contents/MacOS/agentic-daemon" ]; then
      pass "app bundle has the daemon: $APP_PATH ($(du -sh "$APP_PATH" | cut -f1))"
      SIDECAR="$REPO/$APP_PATH/Contents/MacOS/agentic-daemon"
      if codesign -v "$SIDECAR" >/dev/null 2>&1; then pass "bundled daemon is signed (ad hoc is fine)"; else fail "bundled daemon signature invalid (codesign -v)"; fi
    else
      fail "no .app with Contents/MacOS/agentic-daemon under apps/overlay/src-tauri/target/release/bundle/macos"
    fi
  else
    step "build:sidecar (compiled daemon)" bun run --cwd packages/daemon build:sidecar
    SIDECAR="$(ls "$REPO"/apps/overlay/src-tauri/target/sidecar/agentic-daemon-* 2>/dev/null | head -1)"
  fi
fi
echo

# ── 3. The real daemon, end to end ─────────────────────────────────────────
echo "${B}Daemon smoke${N} (temp data dir, fake model; settings, chat, memory, connectors, approval)"
SMOKE_ARGS=()
[ -n "$SIDECAR" ] && SMOKE_ARGS+=(--daemon "$SIDECAR")
[ -n "${OLLAMA_MODEL:-}" ] && SMOKE_ARGS+=(--ollama "$OLLAMA_MODEL")
bun scripts/smoke/daemon-smoke.ts ${SMOKE_ARGS[@]+"${SMOKE_ARGS[@]}"} 2>&1 | tee "$LOGDIR/daemon-smoke.log" | sed 's/^/    /'
if [ "${PIPESTATUS[0]}" = 0 ]; then pass "daemon smoke${SIDECAR:+ (the bundled binary)}"; else fail "daemon smoke — log: $LOGDIR/daemon-smoke.log"; fi
echo

# ── Summary ────────────────────────────────────────────────────────────────
echo "${B}Summary${N}"
for r in "${RESULTS[@]}"; do echo "  $r"; done
echo
if [ "$FAILED" = 0 ]; then
  if [ -n "${APP_PATH:-}" ]; then echo "${G}${B}MORNING SMOKE PASS${N}  — now open the app: open \"$APP_PATH\""; else echo "${G}${B}MORNING SMOKE PASS${N}"; fi
  exit 0
fi
echo "${R}${B}MORNING SMOKE FAIL${N} ($FAILED step(s)). Logs: $LOGDIR"
exit 1
