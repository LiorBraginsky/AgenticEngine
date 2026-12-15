/**
 * Test-run guard: under `bun test`, spawning `security` (the macOS Keychain CLI) throws.
 *
 * Installed by test-setup/test-isolation.ts over Bun.spawn, Bun.spawnSync and Bun.$; every
 * node:child_process call goes through Bun.spawn / Bun.spawnSync, so it is covered too.
 *
 * The one way through: a test file calls allowTestKeychainService("agentic-engine-test"). From
 * then on, in that file only, `/usr/bin/security` may run a find/add/delete-generic-password
 * command whose only service (`-s`) is `agentic-engine-test`. Never `agentic-engine`, never a
 * command without `-s` (it would match any service), never `security -i` (its command, service
 * included, arrives on stdin, where the guard cannot read it).
 */

export const TEST_KEYCHAIN_SERVICE = "agentic-engine-test";
const SECURITY = "/usr/bin/security";

const FIX =
  "Tests never touch the real macOS Keychain. Fix: use the default store (under bun test every " +
  "secrets store is the in-memory fake from test-setup/fake-keychain.ts) or inject keychainGet / " +
  "keychainSet / keychainDelete. A test that must reach the real Keychain calls " +
  `allowTestKeychainService("${TEST_KEYCHAIN_SERVICE}") from test-setup/keychain-guard.ts and passes ` +
  `-s ${TEST_KEYCHAIN_SERVICE} on argv; service "agentic-engine" is never allowed.`;

/** Flags each allowed subcommand takes: the ones followed by a value, and the bare ones. */
const ALLOWED: Record<string, { value: readonly string[]; bare: readonly string[] }> = {
  "find-generic-password": { value: ["-s", "-a"], bare: ["-w"] },
  "add-generic-password": { value: ["-s", "-a", "-w"], bare: ["-U"] },
  "delete-generic-password": { value: ["-s", "-a"], bare: [] },
};

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);
/** `security` as a command word in a shell string. */
const SECURITY_IN_SHELL = /(?:^|[\s;&|`(])(?:\S*\/)?security(?=[\s;&|`)]|$)/m;

const allowedFiles = new Set<string>();

/** Opt the calling test file in to the real Keychain, for `agentic-engine-test` only. */
export function allowTestKeychainService(service: typeof TEST_KEYCHAIN_SERVICE): void {
  if (service !== TEST_KEYCHAIN_SERVICE) {
    throw new Error(`[test-guard] only service "${TEST_KEYCHAIN_SERVICE}" can be opted in, not "${String(service)}"`);
  }
  allowedFiles.add(Bun.main);
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** Why the opted-in file may still not run this `/usr/bin/security` argv, or null when it may. */
function optInRefusal(argv: readonly string[]): string | null {
  if (argv[0] !== SECURITY) return `opt-in covers ${SECURITY} only`;
  const sub = argv[1] ?? "";
  const flags = ALLOWED[sub];
  if (!flags) return `opt-in covers ${Object.keys(ALLOWED).join(", ")} only, not "${sub}"`;
  const services: string[] = [];
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i]!;
    if (flags.value.includes(arg)) {
      const value = argv[++i];
      if (value === undefined) return `${arg} without a value`;
      if (arg === "-s") services.push(value);
    } else if (!flags.bare.includes(arg)) {
      return `unexpected argument "${arg}"`;
    }
  }
  if (services.length !== 1 || services[0] !== TEST_KEYCHAIN_SERVICE) {
    return `the only service (-s) must be "${TEST_KEYCHAIN_SERVICE}"`;
  }
  return null;
}

/**
 * The guard's decision for one argv: an error message when the spawn is refused, else null.
 * `file` is the test file asking (bun test sets Bun.main to it).
 */
export function securitySpawnRefusal(argv: readonly unknown[], file: string = Bun.main): string | null {
  const words = argv.map((a) => String(a));
  const program = basename(words[0] ?? "");
  const direct = words.some((w) => basename(w) === "security");
  const viaShell = SHELLS.has(program) && words.slice(1).some((w) => SECURITY_IN_SHELL.test(w));
  if (!direct && !viaShell) return null;
  const why = allowedFiles.has(file) ? optInRefusal(words) : "this test file has not opted in";
  if (why === null) return null;
  return `[test-guard] Refused to spawn security under bun test (${why}): ${JSON.stringify(words.slice(0, 3))}. ${FIX}`;
}

/** argv from either spawn form: spawn(cmd[], opts?) or spawn({ cmd }). */
function argvOf(args: readonly unknown[]): readonly unknown[] {
  const first = args[0];
  if (Array.isArray(first)) return first;
  if (typeof first === "object" && first !== null && "cmd" in first && Array.isArray(first.cmd)) return first.cmd;
  return [];
}

function refuse(argv: readonly unknown[]): void {
  const why = securitySpawnRefusal(argv);
  if (why !== null) throw new Error(why);
}

type Callable = (...args: unknown[]) => unknown;

let installed = false;

/** Wrap Bun.spawn, Bun.spawnSync and Bun.$ (called once, from the preload). */
export function installKeychainGuard(): void {
  if (installed) return;
  installed = true;
  const bun = Bun as unknown as Record<string, unknown>;
  for (const name of ["spawn", "spawnSync"] as const) {
    const real = bun[name] as Callable;
    bun[name] = (...args: unknown[]) => {
      refuse(argvOf(args));
      return real.apply(Bun, args);
    };
  }
  // Bun.$`...`: the command is the template text with its values; checked as a shell string.
  const shell = bun.$ as Callable;
  bun.$ = new Proxy(shell, {
    apply(target, thisArg, args: unknown[]) {
      const [strings, ...values] = args;
      const parts = Array.isArray(strings) ? strings.map((s) => String(s)) : [String(strings)];
      const text = parts
        .map((s, i) => {
          const v = values[i];
          return i < values.length ? s + (Array.isArray(v) ? v.join(" ") : String(v)) : s;
        })
        .join("");
      refuse(["sh", "-c", text]);
      return Reflect.apply(target, thisArg, args);
    },
  });
}

/** True once the guard wraps the spawn functions (a test checks this before probing it). */
export function keychainGuardInstalled(): boolean {
  return installed;
}
