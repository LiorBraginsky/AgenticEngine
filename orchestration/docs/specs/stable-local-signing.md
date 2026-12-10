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

The designated requirement becomes `identifier "com.agentic.overlay"` plus a pin on this
certificate's hash (codesign may print it as `certificate leaf` or `certificate root`; for a
self-signed certificate both are the same certificate), so it is the same for every build.

Today's "ad hoc" means: with no identity Tauri signs nothing; the main binary carries only the
linker's ad-hoc signature and the sidecar build-sidecar's. Either way TCC sees a per-build hash.

## Demo (Lior, on the Mac)

`scripts/mac-signing-setup.sh` → `bun run build:app` → open the app, grant the Microphone →
`bun run build:app` again → open: no Microphone prompt. `codesign -dr - <app>` shows a
`certificate leaf` (or `root`) `= H"…"` requirement, not a `cdhash`.

## Risks

- **Trade-off, accepted knowingly (security review).** With ad-hoc signing a TCC grant is pinned
  to one binary hash, which other code cannot reproduce. With this change the grant follows the
  certificate, and `/usr/bin/codesign` may use its key without a prompt ("Always Allow"). So
  any process already running as this user could re-sign a modified `overlay.app` (or another
  bundle with id `com.agentic.overlay`) and inherit the Microphone and **Accessibility**
  grants. This is the same posture as any Mac developer with an Apple Development certificate in
  the login keychain; acceptable for Lior's dev Mac, not something to ship to users. Stricter
  option: do not click "Always Allow" and approve the key use on every build.
- Trust scope: user domain, code-signing policy only, no sudo. It does not make anything pass
  Gatekeeper. `--remove` undoes it.
- `hardenedRuntime: false` applies to any identity, so a future Developer ID + notarization
  build must turn it back on and add JIT (`allow-jit`) and `device.audio-input` entitlements.
- If Tauri or macOS changes how a self-signed identity is accepted, the build fails loudly at
  signing; `AGENTIC_SIGNING=adhoc` is the fallback.
