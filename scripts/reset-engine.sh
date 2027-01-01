#!/usr/bin/env bash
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

del() {
  local what="$1"; shift
  if [ "$DRY" = 1 ]; then echo "would remove: $what"; return; fi
  if "$@" >/dev/null 2>&1; then echo "removed: $what"; else echo "FAILED to remove: $what" >&2; FAILED=1; fi
}
FAILED=0

refuse() { echo "refusing: $1" >&2; exit 2; }
if [ -d "$DATA_DIR" ]; then
  DATA_DIR=$(CDPATH='' cd -P -- "$DATA_DIR" 2>/dev/null && pwd -P) || refuse "the data folder cannot be opened"
fi
[ "$(basename -- "$DATA_DIR")" = ".agentic-engine" ] || refuse "$DATA_DIR is not Engine's data folder; its name must be .agentic-engine"
case "$(CDPATH='' cd -P -- "$HOME" && pwd -P)/" in
  "$DATA_DIR"/*) refuse "$DATA_DIR holds the home folder" ;;
esac
if [ -d "$DATA_DIR" ] && [ ! -e "$DATA_DIR/settings.json" ] && [ ! -e "$DATA_DIR/auth-token" ] && [ ! -e "$DATA_DIR/memory.sqlite" ]; then
  echo "refusing: $DATA_DIR has no settings.json, auth-token or memory.sqlite; is it really Engine's data folder?" >&2
  exit 2
fi

if ! dump=$(security dump-keychain 2>/dev/null); then
  echo "The Keychain list cannot be read. Unlock the Keychain and try again. Nothing deleted." >&2
  exit 1
fi
accounts=$(printf '%s\n' "$dump" | awk -v svc="\"$SERVICE\"" '
  /^keychain:/ { acct=""; s="" }
  /"acct"<blob>=/ { sub(/.*"acct"<blob>=/, ""); acct=$0 }
  /"svce"<blob>=/ { sub(/.*"svce"<blob>=/, ""); s=$0; if (s==svc && acct!="") print acct }
' | tr -d '"' | sort -u)

wipe() {
  while IFS= read -r acct; do
    [ -n "$acct" ] || continue
    case "$acct" in
      connector.*) del "keychain $acct" security delete-generic-password -s "$SERVICE" -a "$acct" ;;
      *) if [ "$WITH_KEYS" = 1 ]; then del "keychain $acct" security delete-generic-password -s "$SERVICE" -a "$acct"; else echo "kept: keychain $acct"; fi ;;
    esac
  done <<< "$accounts"

  if [ -d "$DATA_DIR" ]; then
    for entry in "$DATA_DIR"/* "$DATA_DIR"/.[!.]*; do
      [ -e "$entry" ] || continue
      [ "$(basename "$entry")" = "models" ] && { echo "kept: $entry"; continue; }
      del "$entry" rm -rf "$entry"
    done
  fi

  for p in "$HOME/Library/WebKit/$BUNDLE_ID" "$HOME/Library/Caches/$BUNDLE_ID" \
           "$HOME/Library/Application Support/$BUNDLE_ID" "$HOME/Library/Saved Application State/$BUNDLE_ID.savedState" \
           "$HOME/Library/HTTPStorages/$BUNDLE_ID" "$HOME/Library/Preferences/$BUNDLE_ID.plist" \
           "$HOME/Library/LaunchAgents/$BUNDLE_ID.login.plist"; do
    [ -e "$p" ] || continue
    del "$p" rm -rf "$p"
  done
}

echo "Engine reset. Data folder: $DATA_DIR"
[ "$WITH_KEYS" = 1 ] && echo "API keys in the Keychain WILL be deleted too." || echo "API keys in the Keychain are kept."
if [ "$YES" != 1 ] && [ "$DRY" != 1 ]; then
  DRY=1; wipe; DRY=0
  read -r -p "Delete everything listed above? Type 'reset' to go on: " answer
  [ "$answer" = "reset" ] || { echo "Nothing deleted."; exit 1; }
fi

if [ "$DRY" != 1 ]; then
  osascript -e "tell application id \"$BUNDLE_ID\" to quit" >/dev/null 2>&1 || true
  for _ in $(seq 1 20); do
    pgrep -f "agentic-daemon|MacOS/Engine Core" >/dev/null 2>&1 || break
    sleep 0.5
  done
  pkill -f "agentic-daemon|MacOS/Engine Core" >/dev/null 2>&1 || true
fi

wipe

if [ "$FAILED" = 1 ]; then echo "Some items could not be removed (see FAILED above)." >&2; exit 1; fi
echo "Done. Open Engine: it starts fresh with onboarding."
