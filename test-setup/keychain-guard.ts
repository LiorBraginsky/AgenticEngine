import { join } from "node:path";

export const TEST_KEYCHAIN_SERVICE = "agentic-engine-test";
const SECURITY = "/usr/bin/security";

const FIX =
  "Tests never touch the real macOS Keychain. Fix: use the default store (under bun test every " +
  "secrets store is the in-memory fake from test-setup/fake-keychain.ts) or inject keychainGet / " +
  "keychainSet / keychainDelete. A test that must reach the real Keychain calls " +
  `allowTestKeychainService("${TEST_KEYCHAIN_SERVICE}") from test-setup/keychain-guard.ts and passes ` +
  `-s ${TEST_KEYCHAIN_SERVICE} on argv; service "agentic-engine" is never allowed.`;

const ALLOWED: Record<string, { value: readonly string[]; bare: readonly string[] }> = {
  "find-generic-password": { value: ["-s", "-a"], bare: ["-w"] },
  "add-generic-password": { value: ["-s", "-a", "-w"], bare: ["-U"] },
  "delete-generic-password": { value: ["-s", "-a"], bare: [] },
};

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh"]);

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
const SKIP_POSITIONAL: Record<string, number> = { timeout: 1 };

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SHELL_COMMAND_BREAK = /\$\(|[;&|\n(){}`]/;

const allowedFiles = new Set<string>();

export function allowTestKeychainService(service: typeof TEST_KEYCHAIN_SERVICE): void {
  if (service !== TEST_KEYCHAIN_SERVICE) {
    throw new Error(`[test-guard] only service "${TEST_KEYCHAIN_SERVICE}" can be opted in, not "${String(service)}"`);
  }
  allowedFiles.add(Bun.main);
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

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

function shellRunsSecurity(text: string, depth: number): boolean {
  return text.split(SHELL_COMMAND_BREAK).some((command) => {
    const words = command.replace(/["'\\]/g, "").split(/\s+/).filter((w) => w !== "");
    return runsSecurity(words, depth + 1);
  });
}

function runsSecurity(words: readonly string[], depth = 0): boolean {
  if (depth > 16) return true;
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

export function securitySpawnRefusal(argv: readonly unknown[], file: string = Bun.main): string | null {
  const words = argv.map((a) => String(a));
  if (!runsSecurity(words)) return null;
  const why = allowedFiles.has(file) ? optInRefusal(words) : "this test file has not opted in";
  if (why === null) return null;
  return `[test-guard] Refused to spawn security under bun test (${why}): ${JSON.stringify(words.slice(0, 3))}. ${FIX}`;
}

export const CHILD_PRELOAD = join(import.meta.dir, "child-isolation.ts");
const PRELOAD_OPTION = `"--preload=${CHILD_PRELOAD}"`;

type Env = Record<string, string | undefined>;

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

export function setKeychainHome(home: string): void {
  keychainHome = home;
}

export function childEnvFor(argv: readonly unknown[], env?: Env): Env {
  const isolated = isolatedChildEnv(env);
  const allowed = runsSecurity(argv.map((a) => String(a))) && securitySpawnRefusal(argv) === null;
  if (keychainHome === undefined || !allowed) return isolated;
  return { ...isolated, HOME: keychainHome };
}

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

function shellValue(value: unknown): string {
  if (Array.isArray(value)) return value.map(shellValue).join(" ");
  if (typeof value === "object" && value !== null && "raw" in value) return String(value.raw);
  return String(value);
}

function shellText(args: readonly unknown[]): string {
  const [strings, ...values] = args;
  const parts = Array.isArray(strings) ? strings.map((s) => String(s)) : [String(strings)];
  return parts.map((s, i) => (i < values.length ? s + shellValue(values[i]) : s)).join("");
}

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
  bun.$ = guardShell(bun.$ as Callable);
}

export function keychainGuardInstalled(): boolean {
  return installed;
}

export function spawnSyncBunWithoutChildIsolation(script: string, cwd: string): Bun.SyncSubprocess<"pipe", "pipe"> {
  if (/security|spawn|exec|child_process|\$`|Bun\.\$|Shell/.test(script)) {
    throw new Error("[test-guard] a script run without the child preload may not start processes");
  }
  if (!unguardedSpawnSync) throw new Error("[test-guard] the guard is not installed");
  const env = { ...process.env, BUN_OPTIONS: (process.env.BUN_OPTIONS ?? "").replace(PRELOAD_OPTION, "").trim() };
  return unguardedSpawnSync([process.execPath, "-e", script], { cwd, env, stdout: "pipe", stderr: "pipe" });
}
