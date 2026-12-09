/**
 * keychain-set — store a provider API key in the macOS Keychain (Phase 2 S2a).
 *
 * Writes service="agentic-engine", account=<secret name> (ANTHROPIC_API_KEY by
 * default; OPENAI_API_KEY, GOOGLE_API_KEY, COMPAT_<NAME>_API_KEY by argument),
 * the pairs the daemon reads. The write itself lives in src/secrets/secret-store.ts.
 *
 * ─── Security discipline ─────────────────────────────────────────────────
 * The key is read from STDIN — not stored in shell history and NOT visible in
 * the process argument list (ps output). User-supplied secrets must NEVER
 * appear in the argv array; they are piped to the child process via stdin.
 *
 * /usr/bin/security add-generic-password expects the password AND a re-type
 * confirmation from stdin when -w is the last argument with no value. Both are
 * sent via the child's stdin pipe so the secret never enters argv.
 *
 * Note: /usr/bin/security writes its "password data:" prompts to stderr —
 * the operator sees them but the value is never echoed and never in argv.
 *
 * ─── Usage ───────────────────────────────────────────────────────────────
 *   bun run --cwd packages/daemon keychain-set [anthropic|openai|google|compat:<name>]
 *
 * Or add to daemon package.json scripts:
 *   "keychain-set": "bun run scripts/keychain-set.ts"
 *
 * ─── Verify after writing ────────────────────────────────────────────────
 * On success this script prints the verify one-liner. Run it to confirm:
 *   /usr/bin/security find-generic-password -s agentic-engine -a ANTHROPIC_API_KEY -w
 *
 * ─── -U flag (update if exists) ─────────────────────────────────────────
 * Uses /usr/bin/security add-generic-password -U so re-running updates the
 * existing item rather than failing on a duplicate.
 */

import { KEYCHAIN_SERVICE } from "../src/secrets/cloud-secrets.js";
import { createSecretStore, secretNameForProvider } from "../src/secrets/secret-store.js";

// Usage: bun run keychain-set [anthropic | openai | google | compat:<name>]   (default: anthropic)
const target = secretNameForProvider(process.argv[2]);
if (!target.ok) {
  process.stderr.write(`[keychain-set] ERROR: ${target.detail}\n`);
  process.exit(2);
}
const account = target.name;

process.stderr.write(
  `\n[keychain-set] Writing ${account} to macOS Keychain\n` +
  `  service : ${KEYCHAIN_SERVICE}\n` +
  `  account : ${account}\n\n` +
  `Paste the API key and press Enter (not stored in shell history / not visible in argv):\n`,
);

/** Read up to the first newline (or EOF), so Enter finishes the input. */
async function readFirstLine(): Promise<string> {
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of Bun.stdin.stream()) {
    buf += decoder.decode(chunk, { stream: true });
    const nl = buf.indexOf("\n");
    if (nl !== -1) return buf.slice(0, nl);
  }
  return buf + decoder.decode();
}

// The secret never enters argv (SecretStore pipes it to security via stdin).
const rawValue = (await readFirstLine()).trim();
if (!rawValue) {
  process.stderr.write("[keychain-set] ERROR: empty value — nothing written.\n");
  process.exit(1);
}

const result = await createSecretStore().set(account, rawValue);
if (!result.ok) {
  process.stderr.write(
    `[keychain-set] ERROR: ${result.detail}\n` +
    `  If Keychain asked for permission, open Keychain Access.app, grant it, then retry.\n`,
  );
  process.exit(1);
}

// NEVER echo the key value — spec §3.8
process.stdout.write(
  `\n[keychain-set] SUCCESS — key written to macOS Keychain.\n` +
  `  service : ${KEYCHAIN_SERVICE}\n` +
  `  account : ${account}\n\n` +
  `To verify the item was stored correctly, run:\n` +
  `  /usr/bin/security find-generic-password -s ${KEYCHAIN_SERVICE} -a ${account} -w\n\n` +
  `The daemon reads this item on first use. If it is already running, restart it to use a replaced key.\n`,
);

process.exit(0);
