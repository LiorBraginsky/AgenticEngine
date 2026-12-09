---
title: Overnight decisions 2026-12-09
status: log
---

# Overnight decisions, 2026-12-09

Lior (23:23 Kyiv): "decide yourselves while I sleep, write down what is critical, and if
something goes wrong we reflect together". Each entry: the decision, why, how to undo it.

## Settings screen

- **Key entry from the settings screen (amends spec S2a).** The daemon may now write provider
  API keys to the Keychain through token-gated `POST /settings/key`. Why: "install and use"
  needs keys without a terminal, and the write goes through the same reviewed
  `SecretStore.set` (stdin, read-back) the CLI uses. Undo: drop `setKey` from the daemon deps,
  so the route answers 404 and the screen shows the `keychain-set` command again.
- **Settings are a layer under the environment.** `settings.json` fills env names only where
  the environment leaves them unset (architecture §5). Why: no change to the model layer's
  readers, and a developer's env keeps winning. Undo: stop calling `applySettingsUnderEnv` at
  boot.
- **No input-language setting.** Only the reply language and voices are settings (Lior,
  2026-12-09: never lock the input language).
