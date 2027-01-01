import { afterEach, describe, expect, test } from "bun:test";
import { _clearRegisteredSecrets, CUT_MARK, readAhead, redact, REDACTED, registerConnectorValue, registerSecret } from "./redact.js";

afterEach(() => _clearRegisteredSecrets());

const value = (tag: string): string => `${tag}-${"q".repeat(12)}-${"7".repeat(6)}`;

describe("kernel redact", () => {
  test("a registered value is replaced wherever it appears; an unregistered one stays", () => {
    const v = value("kernel");
    expect(redact(`x ${v} y`)).toBe(`x ${v} y`);
    registerSecret(v);
    expect(redact(`x ${v} y`)).toBe(`x ${REDACTED} y`);
  });

  test("registerConnectorValue asks the injected check about the value as written", () => {
    const asked: string[] = [];
    registerConnectorValue("  ~/notes/folder  ", (p) => {
      asked.push(p);
      return true;
    });
    expect(asked).toEqual(["~/notes/folder"]);
    expect(redact("x ~/notes/folder")).toBe("x ~/notes/folder");
    registerConnectorValue("./not/there/0123", () => false);
    expect(redact("x ./not/there/0123")).toBe(`x ${REDACTED}`);
    registerConnectorValue("/throws/when/checked", () => {
      throw new Error("unreadable");
    });
    expect(redact("x /throws/when/checked")).toBe(`x ${REDACTED}`);
  });

  test("a failed JSON parse does not carry the word it stopped at", () => {
    const failure = (text: string): string => {
      try {
        JSON.parse(text);
      } catch (err: unknown) {
        return String(err);
      }
      throw new Error("the text parsed");
    };
    const line = `[distiller] failed: ${failure("Margaret lives in Lviv")}`;
    expect(line).toContain("Margaret");
    expect(redact(line)).toBe(`[distiller] failed: SyntaxError: JSON Parse error: Unexpected identifier "${REDACTED}"`);
    expect(redact(JSON.stringify({ line }))).not.toContain("Margaret");
    for (const [text, word] of [['"\\uAnna"', "Anna"], ['"\\uЛьвів"', "Льві"], ['"\\uMaя"', "Maя"]] as const) {
      const escape = failure(text);
      expect(escape).toContain(word);
      expect(redact(escape)).not.toContain(word);
      expect(redact(JSON.stringify({ escape }))).not.toContain(word);
    }
  });

  test("a long text is cut with the marker, and the read-ahead follows the longest value", () => {
    expect(readAhead()).toBe(4096);
    const long = "w".repeat(5000);
    registerSecret(long);
    expect(readAhead()).toBe(5001);
    expect(redact("a".repeat(20), 10)).toBe("a".repeat(10) + CUT_MARK);
  });
});
