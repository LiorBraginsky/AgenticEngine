/**
 * Real-I/O Keychain round-trip test.
 *
 * NO mocks. Writes a key to the real macOS Keychain, reads it back via
 * resolveAnthropicKey(), asserts round-trip, and cleans up.
 *
 * ─── Namespace isolation ──────────────────────────────────────────────────
 * Uses a DISTINCT service ("agentic-engine-test") and a random UUID account
 * per run. This avoids polluting the real login Keychain item that the
 * production daemon reads (service="agentic-engine", account="ANTHROPIC_API_KEY").
 *
 * ─── Cleanup guarantee ───────────────────────────────────────────────────
 * afterEach deletes the test item via /usr/bin/security delete-generic-password.
 * If the test crashes, the finally-block inside each test also attempts cleanup.
 *
 * ─── Opt-in only ─────────────────────────────────────────────────────────
 * It writes to the user's real login Keychain, so it runs only with
 * AGENTIC_TEST_REAL_KEYCHAIN=1 and is reported as skipped otherwise. Once opted
 * in, a Keychain that cannot be written fails the test instead of passing it.
 *
 * ─── Production classifier is under test ─────────────────────────────────
 * resolveAnthropicKey is handed the PRODUCTION keychainGetMacOS (under bun test the
 * default is the in-memory fake) — it runs the production classifier against real
 * /usr/bin/security output. The file opts in to the bun test Keychain guard for
 * "agentic-engine-test" only (test-setup/keychain-guard.ts).
 * The service/account override seam (ResolveOpts.service/account) lets us target
 * the test namespace without touching the production pair.
 */
import { describe, test, expect, afterEach } from "bun:test";
import { _resetMemo } from "./cloud-secrets.js";
import { keychainGetMacOS, resolveAnthropicKey } from "./cloud-secrets.js";
import { allowTestKeychainService } from "../../../../test-setup/keychain-guard.js";

// ── Test constants ─────────────────────────────────────────────────────────

const TEST_SERVICE = "agentic-engine-test";
const REAL_KEYCHAIN = process.env.AGENTIC_TEST_REAL_KEYCHAIN === "1";
if (REAL_KEYCHAIN) allowTestKeychainService(TEST_SERVICE);
const TEST_VALUE = "sk-ant-round-trip-test-value";

// ── Helpers ────────────────────────────────────────────────────────────────

/** An error thrown by the bun test Keychain guard (test-setup/keychain-guard.ts). */
function isGuardRefusal(err: unknown): boolean {
  return err instanceof Error && err.message.startsWith("[test-guard]");
}

/**
 * Write a password to the Keychain using /usr/bin/security.
 * Returns the exit code and stderr text so the skip-guard can inspect them.
 */
function keychainWrite(service: string, account: string, value: string): { exitCode: number | null; stderr: string } {
  try {
    const proc = Bun.spawnSync(
      [
        "/usr/bin/security",
        "add-generic-password",
        "-U",
        "-s", service,
        "-a", account,
        "-w", value,
      ],
      { stderr: "pipe" },
    );
    const stderr = new TextDecoder().decode(proc.stderr).trim();
    return { exitCode: proc.exitCode, stderr };
  } catch (err: unknown) {
    // The bun test Keychain guard refusing this spawn is a broken test, never a skip.
    if (isGuardRefusal(err)) throw err;
    return { exitCode: null, stderr: "spawn failed — /usr/bin/security not found" };
  }
}

/**
 * Delete a Keychain item. Called in cleanup — errors are silently swallowed
 * (item may not exist if write was skipped or the test failed before writing),
 * except a guard refusal, which fails the test.
 */
function keychainDelete(service: string, account: string): void {
  try {
    Bun.spawnSync(
      [
        "/usr/bin/security",
        "delete-generic-password",
        "-s", service,
        "-a", account,
      ],
      { stderr: "pipe" },
    );
  } catch (err: unknown) {
    if (isGuardRefusal(err)) throw err;
    // Otherwise ignore — cleanup best-effort
  }
}

/** Writes the test item, or fails the test with the CLI's own stderr. */
function writeTestItem(account: string): void {
  const { exitCode, stderr } = keychainWrite(TEST_SERVICE, account, TEST_VALUE);
  if (exitCode !== 0) throw new Error(`Keychain write failed (exit ${String(exitCode)}): ${stderr}`);
}

// ── Lifecycle ─────────────────────────────────────────────────────────────

// Track per-test account so afterEach can clean up
let currentTestAccount = "";

afterEach(() => {
  _resetMemo();
  if (currentTestAccount) {
    keychainDelete(TEST_SERVICE, currentTestAccount);
    currentTestAccount = "";
  }
});

// ── Tests ──────────────────────────────────────────────────────────────────

describe.skipIf(!REAL_KEYCHAIN)("Keychain real-I/O round-trip via production classifier (agentic-engine-test)", () => {
  test("write → resolveAnthropicKey (production keychainGetMacOS) → value round-trips; source='keychain'", () => {
    // Use a unique account per run to avoid test-pollution between parallel runs
    const testAccount = crypto.randomUUID();
    currentTestAccount = testAccount;

    writeTestItem(testAccount);

    // ── Write succeeded — resolve via the PRODUCTION classifier ──────────────
    // Production keychainGetMacOS runs against real /usr/bin/security output.
    // service/account override targets the test namespace.
    const result = resolveAnthropicKey({
      keychainGet: keychainGetMacOS,
      service: TEST_SERVICE,
      account: testAccount,
    });

    // ── Assertions ────────────────────────────────────────────────────────────
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.source).toBe("keychain");
      expect(result.key).toBe(TEST_VALUE);
      // Verify the value round-tripped exactly (no truncation, no padding)
      expect(result.key.length).toBe(TEST_VALUE.length);
    }
  });

  test("deleted item → production keychainGetMacOS classifies real errSecItemNotFound as reason='missing'", () => {
    const testAccount = crypto.randomUUID();
    currentTestAccount = testAccount;

    writeTestItem(testAccount);

    // Delete the item immediately
    keychainDelete(TEST_SERVICE, testAccount);
    currentTestAccount = ""; // afterEach needn't re-delete

    // Resolve should report missing — exercises the production classifier against
    // a real "SecKeychainSearchCopyNext: The specified item could not be found" stderr.
    const result = resolveAnthropicKey({
      keychainGet: keychainGetMacOS,
      service: TEST_SERVICE,
      account: testAccount,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("missing");
    }
  });
});
