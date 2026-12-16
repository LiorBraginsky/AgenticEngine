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
 * In a terminal the key is read with echo off. The write goes through
 * `security -i` (command on stdin), so security never prompts on the terminal,
 * and the item is read back to confirm it (src/secrets/secret-store.ts).
 *
 * ─── Usage ───────────────────────────────────────────────────────────────
 *   bun run --cwd apps/daemon keychain-set [anthropic|openai|google|compat:<name>]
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

import { KEYCHAIN_SERVICE } from "../domains/secrets/cloud-secrets.js";
import { createSecretStore, secretNameForProvider } from "../domains/secrets/secret-store.js";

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
  `Paste the API key and press Enter (input is hidden; never in shell history or argv):\n`,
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

/**
 * In a terminal: read with echo off (raw mode), so a pasted key never shows on screen.
 * Enter finishes, Backspace deletes, Ctrl-C / Ctrl-D abort.
 */
function readHiddenLine(): Promise<string> {
  const stdin = process.stdin;
  return new Promise((resolve) => {
    let buf = "";
    const finish = (value: string | null): void => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stderr.write("\n");
      if (value === null) {
        process.stderr.write("[keychain-set] aborted — nothing written.\n");
        process.exit(130);
      }
      resolve(value);
    };
    const onData = (chunk: Buffer): void => {
      for (const ch of chunk.toString("utf8")) {
        if (ch === "\r" || ch === "\n") return finish(buf);
        if (ch === "\u0003" || ch === "\u0004") return finish(null);
        if (ch === "\u007f" || ch === "\b") buf = buf.slice(0, -1);
        else buf += ch;
      }
    };
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}

// The secret never enters argv (SecretStore pipes it to security via stdin).
const rawValue = (process.stdin.isTTY ? await readHiddenLine() : await readFirstLine()).trim();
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
