/**
 * Test-run guard: under `bun test`, spawning `security` (the macOS Keychain CLI) throws.
 *
 * Installed by test-setup/child-isolation.ts over Bun.spawn, Bun.spawnSync and Bun.$; every
 * node:child_process call goes through Bun.spawn / Bun.spawnSync, so it is covered too.
 * A command runs `security` when `security` is its program: argv[0], the program after a
 * wrapper such as `env` or `nice`, or a command word in a shell `-c` string. Not when the word
 * is only an argument (`grep -c security file` runs).
 *
 * Every child process inherits the guard: the same wrapper puts child-isolation.ts in the
 * child's BUN_OPTIONS (bun reads it at startup, so any bun child, and its children, preload it)
 * and a temporary HOME when the env the test passes has none. See isolatedChildEnv.
 *
 * The one way through: a test file calls allowTestKeychainService("agentic-engine-test"). From
 * then on, in that file only, `/usr/bin/security` may run a find/add/delete-generic-password
 * command whose only service (`-s`) is `agentic-engine-test`. Never `agentic-engine`, never a
 * command without `-s` (it would match any service), never `security -i` (its command, service
 * included, arrives on stdin, where the guard cannot read it). The allowed commands run with the
 * user's real HOME: macOS finds the login Keychain through HOME, and under the temporary one
 * `security` finds none and never returns.
 *
 * Known limit: a program name only known at run time (a shell variable, a command substitution,
 * a renamed or symlinked copy of `security`) is not recognised.
 */
import { join } from "node:path";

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

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh"]);

/**
 * Programs (and shell keywords) that run the command after them, with their options that take a
 * separate value. The program is the first word after the wrapper's options and NAME=value words.
 */
const WRAPPERS: Record<string, readonly string[]> = {
  env: ["-u", "--unset", "-C", "--chdir"],
  nice: ["-n", "--adjustment"],
  nohup: [],
  time: ["-f", "-o"],
  timeout: ["-s", "--signal", "-k", "--kill-after"],
  sudo: ["-u", "-g", "-C", "-D", "-h", "-p", "-U", "-r", "-t"],
  doas: ["-u", "-C"],
  stdbuf: ["-i", "-o", "-e"],
  xargs: ["-n", "-I", "-d", "-L", "-P", "-s", "-E", "-a"],
  caffeinate: ["-t", "-w"],
  arch: [],
  command: [],
  builtin: [],
  exec: ["-a"],
  "!": [],
  if: [],
  then: [],
  else: [],
  elif: [],
  do: [],
  while: [],
  until: [],
};
/** Wrappers whose first positional word is not the program (timeout's duration). */
const SKIP_POSITIONAL: Record<string, number> = { timeout: 1 };

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
/** Where a shell command ends and the next one starts. */
const SHELL_COMMAND_BREAK = /\$\(|[;&|\n(){}`]/;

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

/** The script of `sh [options] -c script …`, or null when the shell runs a file or stdin. */
function shellScript(args: readonly string[]): string | null {
  let dashC = false;
  for (const arg of args) {
    if (/^[-+][A-Za-z]+$/.test(arg)) {
      if (arg.startsWith("-") && arg.includes("c")) dashC = true;
      continue;
    }
    if (arg.startsWith("--")) continue;
    return dashC ? arg : null;
  }
  return null;
}

/** True when some command in this shell string has `security` as its program. */
function shellRunsSecurity(text: string, depth: number): boolean {
  return text.split(SHELL_COMMAND_BREAK).some((command) => {
    // Quotes and escapes only group or hide characters; dropping them keeps every word visible.
    const words = command.replace(/["'\\]/g, "").split(/\s+/).filter((w) => w !== "");
    return runsSecurity(words, depth + 1);
  });
}

/** True when this argv runs `security`: as its program, after wrappers, or inside a shell string. */
function runsSecurity(words: readonly string[], depth = 0): boolean {
  if (depth > 16) return true; // nested past any real command: refuse rather than guess
  let i = 0;
  while (i < words.length && ASSIGNMENT.test(words[i]!)) i++;
  const program = words[i];
  if (program === undefined) return false;
  const name = basename(program);
  const rest = words.slice(i + 1);
  if (name === "security") return true;
  if (SHELLS.has(name)) {
    const script = shellScript(rest);
    return script !== null && shellRunsSecurity(script, depth);
  }
  if (name === "eval") return shellRunsSecurity(rest.join(" "), depth);
  const valueOptions = WRAPPERS[name];
  if (valueOptions === undefined) return false;
  let skip = SKIP_POSITIONAL[name] ?? 0;
  let j = 0;
  for (; j < rest.length; j++) {
    const word = rest[j]!;
    if (name === "env" && /^(-S|--split-string)/.test(word)) {
      // env -S "cmd args": the string is split into the command.
      const inline = word.replace(/^(-S|--split-string=?)/, "");
      return shellRunsSecurity([inline, ...rest.slice(j + 1)].join(" "), depth);
    }
    if (word === "--") {
      j++;
      break;
    }
    if (word.startsWith("-")) {
      if (valueOptions.includes(word)) j++;
      continue;
    }
    if (ASSIGNMENT.test(word)) continue;
    if (skip > 0) {
      skip--;
      continue;
    }
    break;
  }
  return runsSecurity(rest.slice(j), depth + 1);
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
  if (!runsSecurity(words)) return null;
  const why = allowedFiles.has(file) ? optInRefusal(words) : "this test file has not opted in";
  if (why === null) return null;
  return `[test-guard] Refused to spawn security under bun test (${why}): ${JSON.stringify(words.slice(0, 3))}. ${FIX}`;
}

// ── Child processes ─────────────────────────────────────────────────────────

/** The preload every child process gets (guard + fake Keychain, no bun:test). */
export const CHILD_PRELOAD = join(import.meta.dir, "child-isolation.ts");
/** One BUN_OPTIONS word; the quotes keep a path with spaces whole. */
const PRELOAD_OPTION = `"--preload=${CHILD_PRELOAD}"`;

type Env = Record<string, string | undefined>;

/**
 * The env a child process gets: the test's own env (or this process's), plus
 *   - BUN_OPTIONS with the child preload in front of whatever the test put there, so a bun child
 *     (`bun file.ts`, `bun run`, `bun -e`, `bun test`, a compiled binary) and every process it
 *     starts in turn has the guard and the fake Keychain;
 *   - this process's temporary HOME (and AGENTIC_DATA_DIR) when the test's env names no HOME:
 *     without HOME, homedir() in the child falls back to the real home folder.
 */
export function isolatedChildEnv(env: Env = process.env): Env {
  const bunOptions = env.BUN_OPTIONS ?? "";
  const out: Env = {
    ...env,
    BUN_OPTIONS: bunOptions.includes(PRELOAD_OPTION) ? bunOptions : `${PRELOAD_OPTION} ${bunOptions}`.trim(),
  };
  if (!env.HOME) {
    out.HOME = process.env.HOME;
    if (!env.AGENTIC_DATA_DIR) out.AGENTIC_DATA_DIR = process.env.AGENTIC_DATA_DIR;
  }
  return out;
}

let keychainHome: string | undefined;

/** The user's real home folder, for opted-in `security` commands only (test-isolation.ts sets it). */
export function setKeychainHome(home: string): void {
  keychainHome = home;
}

/**
 * The env for one argv the guard let through: isolated, except that an opted-in `security`
 * command gets the user's real HOME.
 */
export function childEnvFor(argv: readonly unknown[], env?: Env): Env {
  const isolated = isolatedChildEnv(env);
  const allowed = runsSecurity(argv.map((a) => String(a))) && securitySpawnRefusal(argv) === null;
  if (keychainHome === undefined || !allowed) return isolated;
  return { ...isolated, HOME: keychainHome };
}

/** The spawn arguments with the child's env isolated: spawn(cmd[], opts?) or spawn({ cmd, … }). */
function withIsolatedEnv(args: readonly unknown[]): unknown[] {
  const argv = argvOf(args);
  const [first, second] = args;
  if (Array.isArray(first)) {
    const opts = (typeof second === "object" && second !== null ? second : {}) as { env?: Env };
    return [first, { ...opts, env: childEnvFor(argv, opts.env) }, ...args.slice(2)];
  }
  if (typeof first === "object" && first !== null) {
    const opts = first as { env?: Env };
    return [{ ...opts, env: childEnvFor(argv, opts.env) }, ...args.slice(1)];
  }
  return [...args];
}

// ── Installing ──────────────────────────────────────────────────────────────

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
type Constructor = new (...args: unknown[]) => unknown;

/** One interpolated Bun.$ value as the shell sees it: `{ raw }` goes in as written. */
function shellValue(value: unknown): string {
  if (Array.isArray(value)) return value.map(shellValue).join(" ");
  if (typeof value === "object" && value !== null && "raw" in value) return String(value.raw);
  return String(value);
}

/** The command text of a Bun.$ call: the template strings with their values. */
function shellText(args: readonly unknown[]): string {
  const [strings, ...values] = args;
  const parts = Array.isArray(strings) ? strings.map((s) => String(s)) : [String(strings)];
  return parts.map((s, i) => (i < values.length ? s + shellValue(values[i]) : s)).join("");
}

/**
 * A Bun.$ (or a `new Bun.$.Shell()`) that checks every command and isolates every env it is given.
 * The proxy's target is a stand-in function: Bun.$.Shell is a read-only property, and a proxy
 * of Bun.$ itself could not hand out a wrapped one. Everything else is read from the real shell.
 */
function guardShell(shell: Callable): Callable {
  const guarded: Callable = new Proxy((() => undefined) as Callable, {
    apply(_target, thisArg, args: unknown[]) {
      refuse(["sh", "-c", shellText(args)]);
      const command = Reflect.apply(shell, thisArg, args) as { env?: unknown } | null;
      const setEnv = command?.env;
      if (command && typeof setEnv === "function") {
        command.env = (env: unknown) => Reflect.apply(setEnv, command, [isolatedChildEnv(env as Env | undefined)]);
      }
      return command;
    },
    get(_target, prop) {
      const value: unknown = Reflect.get(shell, prop, shell);
      if (typeof value !== "function" || prop === "ShellPromise" || prop === "ShellError") return value;
      if (prop === "Shell") {
        return new Proxy(value as Constructor, {
          construct: (Shell, args: unknown[]) => guardShell(Reflect.construct(Shell, args) as Callable),
        });
      }
      // Methods such as cwd(), env(), nothrow() run on the real shell and return the guarded one.
      return (...args: unknown[]) => {
        const result = Reflect.apply(value, shell, prop === "env" ? [isolatedChildEnv(args[0] as Env | undefined)] : args);
        return result === shell ? guarded : result;
      };
    },
  });
  return guarded;
}

let installed = false;
let unguardedSpawnSync: typeof Bun.spawnSync | undefined;

/**
 * Wrap Bun.spawn, Bun.spawnSync and Bun.$ (once per process, from child-isolation.ts), and put
 * the child preload in this process's BUN_OPTIONS for anything that inherits process.env.
 */
export function installKeychainGuard(): void {
  if (installed) return;
  installed = true;
  process.env.BUN_OPTIONS = isolatedChildEnv().BUN_OPTIONS;
  const bun = Bun as unknown as Record<string, unknown>;
  unguardedSpawnSync = Bun.spawnSync;
  for (const name of ["spawn", "spawnSync"] as const) {
    const real = bun[name] as Callable;
    bun[name] = (...args: unknown[]) => {
      refuse(argvOf(args));
      return real.apply(Bun, withIsolatedEnv(args));
    };
  }
  // Bun.$`...`: the command is the template text with its values; checked as a shell string.
  bun.$ = guardShell(bun.$ as Callable);
}

/** True once the guard wraps the spawn functions (a test checks this before probing it). */
export function keychainGuardInstalled(): boolean {
  return installed;
}

/**
 * Runs `bun -e script` as production does, WITHOUT the child preload: only for the test that
 * proves nothing outside bun test installs the fake. The script may not start any process.
 */
export function spawnSyncBunWithoutChildIsolation(script: string, cwd: string): Bun.SyncSubprocess<"pipe", "pipe"> {
  if (/security|spawn|exec|child_process|\$`|Bun\.\$|Shell/.test(script)) {
    throw new Error("[test-guard] a script run without the child preload may not start processes");
  }
  if (!unguardedSpawnSync) throw new Error("[test-guard] the guard is not installed");
  const env = { ...process.env, BUN_OPTIONS: (process.env.BUN_OPTIONS ?? "").replace(PRELOAD_OPTION, "").trim() };
  return unguardedSpawnSync([process.execPath, "-e", script], { cwd, env, stdout: "pipe", stderr: "pipe" });
}
