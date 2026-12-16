/** The redactor on its own: the registry, the injected path check and the cut. No disk, no daemon. */
import { afterEach, describe, expect, test } from "bun:test";
import { _clearRegisteredSecrets, CUT_MARK, readAhead, redact, REDACTED, registerConnectorValue, registerSecret } from "./redact.js";

afterEach(() => _clearRegisteredSecrets());

/** Built at run time, so no secret-shaped literal sits in the repository. */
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

  test("a long text is cut with the marker, and the read-ahead follows the longest value", () => {
    expect(readAhead()).toBe(4096);
    const long = "w".repeat(5000);
    registerSecret(long);
    expect(readAhead()).toBe(5001);
    expect(redact("a".repeat(20), 10)).toBe("a".repeat(10) + CUT_MARK);
  });
});
