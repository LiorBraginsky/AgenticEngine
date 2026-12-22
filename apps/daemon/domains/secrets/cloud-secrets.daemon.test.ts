import { describe, test, expect, afterEach } from "bun:test";
import { _resetMemo } from "./cloud-secrets.js";
import { keychainGetMacOS, resolveAnthropicKey } from "./cloud-secrets.js";
import { allowTestKeychainService } from "../../../../test-setup/keychain-guard.js";

const TEST_SERVICE = "agentic-engine-test";
const REAL_KEYCHAIN = process.env.AGENTIC_TEST_REAL_KEYCHAIN === "1";
if (REAL_KEYCHAIN) allowTestKeychainService(TEST_SERVICE);
const TEST_VALUE = "sk-ant-round-trip-test-value";

function isGuardRefusal(err: unknown): boolean {
  return err instanceof Error && err.message.startsWith("[test-guard]");
}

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
    if (isGuardRefusal(err)) throw err;
    return { exitCode: null, stderr: "spawn failed — /usr/bin/security not found" };
  }
}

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
  }
}

function writeTestItem(account: string): void {
  const { exitCode, stderr } = keychainWrite(TEST_SERVICE, account, TEST_VALUE);
  if (exitCode !== 0) throw new Error(`Keychain write failed (exit ${String(exitCode)}): ${stderr}`);
}

let currentTestAccount = "";

afterEach(() => {
  _resetMemo();
  if (currentTestAccount) {
    keychainDelete(TEST_SERVICE, currentTestAccount);
    currentTestAccount = "";
  }
});

describe.skipIf(!REAL_KEYCHAIN)("Keychain real-I/O round-trip via production classifier (agentic-engine-test)", () => {
  test("write → resolveAnthropicKey (production keychainGetMacOS) → value round-trips; source='keychain'", () => {
    const testAccount = crypto.randomUUID();
    currentTestAccount = testAccount;

    writeTestItem(testAccount);

    const result = resolveAnthropicKey({
      keychainGet: keychainGetMacOS,
      service: TEST_SERVICE,
      account: testAccount,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.source).toBe("keychain");
      expect(result.key).toBe(TEST_VALUE);
      expect(result.key.length).toBe(TEST_VALUE.length);
    }
  });

  test("deleted item → production keychainGetMacOS classifies real errSecItemNotFound as reason='missing'", () => {
    const testAccount = crypto.randomUUID();
    currentTestAccount = testAccount;

    writeTestItem(testAccount);

    keychainDelete(TEST_SERVICE, testAccount);
    currentTestAccount = "";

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
