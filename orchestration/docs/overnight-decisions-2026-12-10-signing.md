# Agent decisions, 2026-12-10: stable local signing (Lior away)

- **Stable self-signed identity for `build:app` (heavy lane, agent-chosen; spec
  `specs/stable-local-signing.md`, accepted-by-agent).** Why: ad-hoc signing changes the app's
  identity every build, so macOS drops the Microphone/Accessibility grants after each rebuild.
  A one-time `scripts/mac-signing-setup.sh` creates a self-signed code-signing certificate in
  the login keychain; `build:app` signs with it when present, else stays ad hoc (CI unchanged).
  Hardened runtime turned off in the bundle config (needed for notarization only; it would break
  the Bun daemon's JIT and the mic without entitlements). No TCC database edits, no Apple account.
  Security trade-off (review): the grants then follow the certificate, so code already running
  as Lior could re-sign a modified app and inherit Microphone + Accessibility. Same as any dev
  Mac with an Apple Development certificate; fine for a dev machine, not for shipping.
  **Unproven on macOS (gate 1): nothing here ran on a Mac.** **Lior should check:** run
  `scripts/mac-signing-setup.sh` (login password once), `bun run build:app` (click "Always
  Allow" for codesign), grant the Microphone, rebuild, reopen: no prompt again.
