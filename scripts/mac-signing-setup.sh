#!/usr/bin/env bash
# One-time setup: a stable, self-signed code-signing identity for local AgenticEngine builds.
#
#   scripts/mac-signing-setup.sh            # create it (safe to re-run: does nothing if it exists)
#   scripts/mac-signing-setup.sh --check    # only report whether it is there and usable
#   scripts/mac-signing-setup.sh --remove   # delete it from the login keychain again
#
# Why: `bun run build:app` used to sign ad hoc. An ad-hoc signature is a hash of the binary, so
# every build is a "new app" to macOS and it forgets the Microphone and Accessibility grants.
# With one certificate that never changes, the app's designated requirement (bundle id + this
# certificate) stays the same across builds and macOS keeps the grants.
#
# What it does, all local: makes a 10-year self-signed certificate with the codeSigning usage
# (/usr/bin/openssl), imports it with its private key into the LOGIN keychain, and marks it
# trusted for code signing for this user only. No Apple account, no sudo, no TCC database edits,
# nothing leaves this Mac. macOS asks for your login password once (trust settings), and the
# first build asks "codesign wants to use key …": click "Always Allow".
# build:app then finds the identity by name and signs with it; without it, it signs ad hoc.
set -euo pipefail

NAME="AgenticEngine Local Signing"
KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"
OPENSSL=/usr/bin/openssl   # LibreSSL: its PKCS#12 defaults are the ones `security import` reads

if [ "$(uname -s)" != "Darwin" ]; then
  echo "macOS only." >&2
  exit 2
fi

usable() {
  local ids
  ids="$(security find-identity -v -p codesigning "$KEYCHAIN" 2>/dev/null || true)"
  grep -qF "\"$NAME\"" <<<"$ids"
}

# `security -c` matches a substring, so keep only certificates whose subject CN is exactly ours.
# Writes them as <sha1>.pem into the directory $1 and prints their SHA-1s.
our_certs() {
  local dir="$1" all f cn sha
  all="$(security find-certificate -a -c "$NAME" -p "$KEYCHAIN" 2>/dev/null || true)"
  [ -n "$all" ] || return 0
  awk -v d="$dir" '/BEGIN CERTIFICATE/{n++} n{print > (d "/raw" n ".pem")}' <<<"$all"
  for f in "$dir"/raw*.pem; do
    [ -e "$f" ] || continue
    cn="$("$OPENSSL" x509 -in "$f" -noout -subject -nameopt multiline 2>/dev/null | sed -n 's/^ *commonName *= *//p')"
    if [ "$cn" = "$NAME" ]; then
      sha="$("$OPENSSL" x509 -in "$f" -noout -fingerprint -sha1 | sed 's/.*=//; s/://g')"
      mv "$f" "$dir/$sha.pem"
      echo "$sha"
    else
      rm -f "$f"
    fi
  done
}

WORK="$(mktemp -d "${TMPDIR:-/tmp}/ae-signing.XXXXXX")"
chmod 700 "$WORK"
trap 'rm -rf "$WORK"' EXIT
mkdir "$WORK/found"
FOUND="$(our_certs "$WORK/found")"

case "${1:-}" in
  --check)
    if usable; then echo "OK: \"$NAME\" is a valid code-signing identity."; exit 0; fi
    if [ -n "$FOUND" ]; then echo "Found \"$NAME\" but it is not usable for code signing. Re-run without --check."; exit 1; fi
    echo "Not set up. Run: scripts/mac-signing-setup.sh"; exit 1 ;;
  --remove)
    # Removes the certificate, its private key and its trust setting. Builds go back to ad hoc.
    if [ -z "$FOUND" ]; then echo "Nothing to remove."; exit 0; fi
    for sha in $FOUND; do
      security remove-trusted-cert "$WORK/found/$sha.pem" 2>/dev/null \
        || echo "Note: could not remove the trust setting of $sha (prompt cancelled?)."
      security delete-identity -Z "$sha" "$KEYCHAIN" >/dev/null 2>&1 \
        || security delete-certificate -Z "$sha" "$KEYCHAIN" >/dev/null
    done
    echo "Removed \"$NAME\". Builds sign ad hoc again."; exit 0 ;;
  "") ;;
  -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
  *) echo "unknown option: $1" >&2; exit 2 ;;
esac

if usable; then
  echo "Already set up: \"$NAME\". Nothing to do."
  exit 0
fi

if [ -n "$FOUND" ]; then
  echo "Found \"$NAME\" without code-signing trust; adding the trust setting."
  cp "$WORK/found/$(head -n1 <<<"$FOUND").pem" "$WORK/cert.pem"
else
  cat > "$WORK/cert.cnf" <<CNF
[ req ]
distinguished_name = dn
prompt = no
x509_extensions = ext
[ dn ]
CN = $NAME
[ ext ]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
subjectKeyIdentifier = hash
CNF
  "$OPENSSL" req -x509 -newkey rsa:2048 -nodes -days 3650 -sha256 \
    -config "$WORK/cert.cnf" -keyout "$WORK/key.pem" -out "$WORK/cert.pem"
  # Throwaway passphrase for the transfer file only; the .p12 is deleted on exit.
  PASS="$("$OPENSSL" rand -hex 16)"
  "$OPENSSL" pkcs12 -export -inkey "$WORK/key.pem" -in "$WORK/cert.pem" -name "$NAME" \
    -out "$WORK/id.p12" -passout "pass:$PASS"
  rm -f "$WORK/key.pem"
  security import "$WORK/id.p12" -k "$KEYCHAIN" -f pkcs12 -P "$PASS" -T /usr/bin/codesign
fi

echo "macOS will ask for your login password to trust the certificate for code signing."
security add-trusted-cert -r trustRoot -p codeSign -k "$KEYCHAIN" "$WORK/cert.pem"

if usable; then
  echo "Done: \"$NAME\" is ready. Next: bun run build:app (first build: click \"Always Allow\")."
else
  echo "Created \"$NAME\" but macOS does not list it as a valid code-signing identity." >&2
  echo "If its private key is missing, start over: scripts/mac-signing-setup.sh --remove, then re-run." >&2
  exit 1
fi
