/** One secret registry per process: the app's log-guard re-exports the kernel's, never a second copy. */
import { afterEach, expect, test } from "bun:test";
import * as kernel from "@agentic/kernel";
import * as guard from "./log-guard.js";

afterEach(() => kernel._clearRegisteredSecrets());

/** Built at run time, so no secret-shaped literal sits in the repository. */
const value = (tag: string): string => `${tag}-${"z".repeat(12)}-${"4".repeat(6)}`;

test("the app re-exports the kernel's functions themselves", () => {
  expect(guard.redact).toBe(kernel.redact);
  expect(guard.registerSecret).toBe(kernel.registerSecret);
  expect(guard._clearRegisteredSecrets).toBe(kernel._clearRegisteredSecrets);
});

test("registered through the app, redacted by the kernel, and the other way round", () => {
  const viaApp = value("via-app");
  const viaKernel = value("via-kernel");
  guard.registerSecret(viaApp);
  kernel.registerSecret(viaKernel);
  expect(kernel.redact(`a ${viaApp} b`)).toBe(`a ${kernel.REDACTED} b`);
  expect(guard.redact(`a ${viaKernel} b`)).toBe(`a ${guard.REDACTED} b`);
});

test("a connector value registered through the app's disk check reaches the kernel registry", () => {
  const v = value("connector");
  guard.registerConnectorValue(v, () => false);
  expect(kernel.redact(`x ${v}`)).toBe(`x ${kernel.REDACTED}`);
});
