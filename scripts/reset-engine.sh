#!/usr/bin/env bash
# Reset Engine to a clean slate on this Mac: as if it had never run.
#
# Deletes: settings, memory, conversations, connectors (their config AND their Keychain tokens),
# onboarding state and everything the app windows keep (localStorage, WebKit caches), logs, the
# per-install auth token, the Claude Code bridge file, and the "Open at Login" item.
#
# Keeps: API keys in the Keychain (ANTHROPIC_API_KEY, OPENAI_API_KEY, GOOGLE_API_KEY, compat
# endpoint keys) and a ChatGPT sign-in, unless --with-keys; downloaded models (the memory embedding
# model in <dataDir>/models and the voice models in the Hugging Face cache), so nothing is
# downloaded again.
#
# Usage: scripts/reset-engine.sh [--yes] [--with-keys] [--dry-run]
# Engine must not be running: the script quits it first.
set -euo pipefail

DATA_DIR="${AGENTIC_DATA_DIR:-$HOME/.agentic-engine}"
BUNDLE_ID="com.agentic.overlay"
SERVICE="agentic-engine"
YES=0; WITH_KEYS=0; DRY=0
for a in "$@"; do
  case "$a" in
    --yes) YES=1 ;;
    --with-keys) WITH_KEYS=1 ;;
    --dry-run) DRY=1 ;;
    *) echo "unknown option: $a" >&2; exit 2 ;;
  esac
done

# Runs a deletion (or, with --dry-run, only says it would) and reports it.
del() {
  local what="$1"; shift
  if [ "$DRY" = 1 ]; then echo "would remove: $what"; return; fi
  if "$@" >/dev/null 2>&1; then echo "removed: $what"; else echo "FAILED to remove: $what" >&2; FAILED=1; fi
}
FAILED=0

# Refuse anything that is not clearly an Engine data folder: step 3 empties it.
case "$DATA_DIR" in
  ""|"/"|"$HOME"|"$HOME/") echo "refusing: data folder is $DATA_DIR" >&2; exit 2 ;;
esac
if [ -d "$DATA_DIR" ] && [ ! -e "$DATA_DIR/settings.json" ] && [ ! -e "$DATA_DIR/auth-token" ] && [ ! -e "$DATA_DIR/memory.sqlite" ]; then
  echo "refusing: $DATA_DIR has no settings.json, auth-token or memory.sqlite; is it really Engine's data folder?" >&2
  exit 2
fi

echo "Engine reset. Data folder: $DATA_DIR"
[ "$WITH_KEYS" = 1 ] && echo "API keys in the Keychain WILL be deleted too." || echo "API keys in the Keychain are kept."
if [ "$YES" != 1 ] && [ "$DRY" != 1 ]; then
  read -r -p "Delete everything listed above? Type 'reset' to go on: " answer
  [ "$answer" = "reset" ] || { echo "Nothing deleted."; exit 1; }
fi

# 1. Quit the app and its daemon (the daemon would rewrite files on its way out otherwise).
if [ "$DRY" != 1 ]; then
  osascript -e "tell application id \"$BUNDLE_ID\" to quit" >/dev/null 2>&1 || true
  for _ in $(seq 1 20); do
    pgrep -f "agentic-daemon" >/dev/null 2>&1 || break
    sleep 0.5
  done
  pkill -f "agentic-daemon" >/dev/null 2>&1 || true
fi

# 2. Keychain: connector tokens always; API keys only with --with-keys. Account names come from
#    the keychain's attribute dump (no secret values are printed: no -d).
accounts=$( { security dump-keychain 2>/dev/null || true; } | awk -v svc="\"$SERVICE\"" '
  /^keychain:/ { acct=""; s="" }
  /"acct"<blob>=/ { sub(/.*"acct"<blob>=/, ""); acct=$0 }
  /"svce"<blob>=/ { sub(/.*"svce"<blob>=/, ""); s=$0; if (s==svc && acct!="") print acct }
' | tr -d '"' | sort -u)
while IFS= read -r acct; do
  [ -n "$acct" ] || continue
  case "$acct" in
    connector.*) del "keychain $acct" security delete-generic-password -s "$SERVICE" -a "$acct" ;;
    *) if [ "$WITH_KEYS" = 1 ]; then del "keychain $acct" security delete-generic-password -s "$SERVICE" -a "$acct"; else echo "kept: keychain $acct"; fi ;;
  esac
done <<< "$accounts"

# 3. Engine data, except downloaded models.
if [ -d "$DATA_DIR" ]; then
  for entry in "$DATA_DIR"/* "$DATA_DIR"/.[!.]*; do
    [ -e "$entry" ] || continue
    [ "$(basename "$entry")" = "models" ] && { echo "kept: $entry"; continue; }
    del "$entry" rm -rf "$entry"
  done
fi

# 4. What the app windows keep: localStorage (onboarding done, presence, appearance), caches.
for p in "$HOME/Library/WebKit/$BUNDLE_ID" "$HOME/Library/Caches/$BUNDLE_ID" \
         "$HOME/Library/Application Support/$BUNDLE_ID" "$HOME/Library/Saved Application State/$BUNDLE_ID.savedState" \
         "$HOME/Library/HTTPStorages/$BUNDLE_ID" "$HOME/Library/Preferences/$BUNDLE_ID.plist" \
         "$HOME/Library/LaunchAgents/$BUNDLE_ID.login.plist"; do
  [ -e "$p" ] || continue
  del "$p" rm -rf "$p"
done

if [ "$FAILED" = 1 ]; then echo "Some items could not be removed (see FAILED above)." >&2; exit 1; fi
echo "Done. Open Engine: it starts fresh with onboarding."
