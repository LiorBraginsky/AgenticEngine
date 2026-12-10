---
status: accepted-by-agent
date: 2026-12-10
lane: heavy (Keychain, macOS permissions)
---

# Stable local signing: keep Microphone/Accessibility grants across builds

## Problem

`bun run build:app` signed ad hoc. An ad-hoc signature is the binary's hash, so each build is a
new app to TCC: after every rebuild macOS asks for the Microphone and Accessibility again.

## Non-goals

Developer ID signing, notarization, distribution to other Macs, any edit of the TCC database,
any CI change (the macOS CI build stays ad hoc).

## Design

1. `scripts/mac-signing-setup.sh` (run once per Mac, by hand): `/usr/bin/openssl` makes a
   10-year self-signed certificate, CN "AgenticEngine Local Signing", `extendedKeyUsage =
   codeSigning`, `CA:false`; imports it with its key into the **login** keychain (key usable by
   `/usr/bin/codesign`); `security add-trusted-cert -r trustRoot -p codeSign` trusts it for code
   signing, for this user only (no sudo, policy limited to code signing). Idempotent; `--check`,
   `--remove`. The private key never leaves the keychain; the temp .p12 and PEM live in a 0700
   temp dir removed on exit.
2. Root `build:app` now runs `packages/daemon/scripts/build-app.ts`: on macOS it reads `security
   find-identity -v -p codesigning`, and if the identity exists sets `APPLE_SIGNING_IDENTITY` (its
   SHA-1) for `tauri build`. Tauri then signs the sidecar and the app inside-out. Order:
   caller's `APPLE_SIGNING_IDENTITY` → local certificate → ad hoc. `AGENTIC_SIGNING=adhoc`
   forces ad hoc.
3. `tauri.bundle.conf.json`: `bundle.macOS.hardenedRuntime = false`. With an identity Tauri
   would otherwise add the hardened runtime, which kills the Bun-compiled daemon (JIT) and blocks
   the microphone without entitlements. The hardened runtime only matters for notarization.

The designated requirement becomes `identifier "com.agentic.overlay" and certificate leaf =
H"<cert sha1>"`, which is the same for every build signed with this certificate.

## Demo (Lior, on the Mac)

`scripts/mac-signing-setup.sh` → `bun run build:app` → open the app, grant the Microphone →
`bun run build:app` again → open: no Microphone prompt. `codesign -dr - <app>` shows the
certificate leaf requirement.

## Risks

- A user-trusted self-signed code-signing root in the login keychain. Scope: code signing only,
  this user only, our own key. Anyone who can already run code as this user could use it, but
  could equally run code directly. `--remove` undoes it.
- If Tauri or macOS changes how a self-signed identity is accepted, the build fails loudly at
  signing; `AGENTIC_SIGNING=adhoc` is the fallback.
