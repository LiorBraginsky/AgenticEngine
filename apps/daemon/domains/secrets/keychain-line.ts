/**
 * What a Keychain write accepts and answers: the value check, the one `security -i` command
 * line and the write result.
 * secret-store.ts re-exports all of it under the same names, so the real writer and the test
 * fake (test-setup/fake-keychain.ts) refuse exactly the same values.
 *
 * This file imports nothing: test-setup/child-isolation.ts reaches it from disk in every child,
 * including the `bun build --compile` daemon, and a compiled binary cannot resolve a workspace
 * package (`@agentic/*`) for a file loaded from disk. Pinned by test-preload.imports.test.ts.
 */

export type SetResult = { ok: true } | { ok: false; detail: string };

/**
 * Characters a provider key may hold. Keys are token-like (sk-ant-…, sk-proj-…, AIza…);
 * no whitespace, quotes or backslashes, so the value is one plain word for `security -i`.
 */
const KEY_VALUE = /^[A-Za-z0-9._~+/=:@-]+$/;

export function isAcceptableKeyValue(value: string): boolean {
  return KEY_VALUE.test(value);
}

/**
 * `security -i` reads each command with a fixed-size line buffer (4096 bytes in Apple's
 * security tool); a longer line would be cut and could store a truncated value. Refuse it.
 */
export const SECURITY_LINE_MAX = 4_000;

/** The `security -i` command line, or null when it is too long to send safely. */
export function securityAddLine(service: string, account: string, value: string): string | null {
  const line = `add-generic-password -U -s ${service} -a ${account} -w ${value}\n`;
  return Buffer.byteLength(line) > SECURITY_LINE_MAX ? null : line;
}
