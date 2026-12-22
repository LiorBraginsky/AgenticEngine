import { runProcess } from "@agentic/kernel";
import { LIVE_ENGINE_PORT, type StartedPid } from "./run.js";

export async function listeners(port: number): Promise<number[]> {
  if (port === LIVE_ENGINE_PORT) throw new Error(`refusing to look at port ${LIVE_ENGINE_PORT}: the owner's live Engine may be there`);
  const r = await runProcess(["lsof", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { stdout: "pipe", timeoutMs: 10_000 });
  return (r.stdout ?? "").split(/\s+/).filter((s) => /^\d+$/.test(s)).map(Number);
}

export async function commandOf(pid: number): Promise<string | null> {
  const r = await runProcess(["ps", "-o", "command=", "-p", String(pid)], { stdout: "pipe", timeoutMs: 10_000 });
  const out = (r.stdout ?? "").trim();
  return r.code === 0 && out !== "" ? out : null;
}

export async function envOf(pid: number, names: readonly string[]): Promise<Record<string, string>> {
  const r = await runProcess(["ps", "eww", "-o", "command=", "-p", String(pid)], { stdout: "pipe", timeoutMs: 10_000 });
  const text = r.stdout ?? "";
  const out: Record<string, string> = {};
  for (const name of names) {
    const m = new RegExp(`(?:^|\\s)${name}=(\\S*)`).exec(text);
    if (m) out[name] = m[1] ?? "";
  }
  return out;
}

export interface Proc {
  pid: number;
  ppid: number;
  command: string;
}

export async function processTable(): Promise<Proc[]> {
  const r = await runProcess(["ps", "-axww", "-o", "pid=,ppid=,command="], { stdout: "pipe", timeoutMs: 10_000 });
  const rows: Proc[] = [];
  for (const line of (r.stdout ?? "").split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] ?? "" });
  }
  return rows;
}

export function descendants(table: readonly Proc[], roots: readonly number[]): Proc[] {
  const out: Proc[] = [];
  const seen = new Set<number>(roots);
  let frontier = [...roots];
  while (frontier.length > 0) {
    const next: number[] = [];
    for (const p of table) {
      if (frontier.includes(p.ppid) && !seen.has(p.pid)) {
        seen.add(p.pid);
        out.push(p);
        next.push(p.pid);
      }
    }
    frontier = next;
  }
  return out;
}

export function isRealVoiceWorkerOrUv(command: string): boolean {
  const realWorker = command.includes("voice_worker.py") && !/(^|\s)--fake(\s|$)/.test(command);
  return realWorker || /(^|[\s/])uv\s+run(\s|$)/.test(command);
}

export async function forbiddenDescendants(roots: readonly number[]): Promise<Proc[]> {
  return descendants(await processTable(), roots).filter((p) => isRealVoiceWorkerOrUv(p.command));
}

export async function stillOurs(p: StartedPid): Promise<boolean> {
  const cmd = await commandOf(p.pid);
  return cmd !== null && cmd.includes(p.marker);
}

export async function stopPid(p: StartedPid, graceMs = 10_000): Promise<"gone" | "stopped" | "killed"> {
  if (!(await stillOurs(p))) return "gone";
  await runProcess(["kill", "-TERM", String(p.pid)], { stdout: "ignore", timeoutMs: 5_000 });
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    if ((await commandOf(p.pid)) === null) return "stopped";
    await pause(100);
  }
  if (await stillOurs(p)) await runProcess(["kill", "-KILL", String(p.pid)], { stdout: "ignore", timeoutMs: 5_000 });
  return "killed";
}

export function pause(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function until<T>(what: string, probe: () => T | undefined | false | Promise<T | undefined | false>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await probe();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await pause(25);
  }
}
