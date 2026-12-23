const MARK = Symbol.for("agentic.test-isolation");
const TEST_FILE = /[._](test|spec)\.[cm]?[jt]sx?$/;

export function missingIsolation(main: string, marked: boolean): string | undefined {
  if (marked || !TEST_FILE.test(main)) return undefined;
  return (
    "[test-guard] The test isolation is not loaded, so this test could reach the real Keychain, home folder and paid models. " +
    "Fix: run bun test from the repo root, where bunfig.toml loads test-setup/test-isolation.ts, and pass the test file as a path."
  );
}

const refusal = missingIsolation(Bun.main, MARK in globalThis);
if (refusal !== undefined) throw new Error(refusal);
