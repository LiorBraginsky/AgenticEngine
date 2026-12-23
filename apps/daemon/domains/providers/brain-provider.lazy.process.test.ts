import "../../../../test-setup/require-isolation.js";
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";

const procs: Bun.Subprocess[] = [];
afterEach(() => {
  for (const p of procs.splice(0)) p.kill();
});

const BRAIN = JSON.stringify(join(import.meta.dir, "brain-provider.ts"));
const INJECTOR = JSON.stringify(join(import.meta.dir, "injector.ts"));

const brainAt = (name: string): string => `openai-compat:lazy-model@${name}`;

test("importing the providers modules builds no brain; the first turn builds it from the env then, once", async () => {
  const script = `
    const { brainProvider } = await import(${BRAIN});
    const { buildInjector } = await import(${INJECTOR});
    const id = brainProvider.id;
    const sameInstance = buildInjector({ LLM_PROVIDER: "llm" }) === brainProvider;
    console.error("--- imported ---");
    const turn = async () => {
      const r = await brainProvider.advance(undefined, { type: "session_start", trigger: "user", text: "hi", client_session_id: "lazy" });
      return r.ok ? "ok" : r.error.detail;
    };
    Bun.env.AGENTIC_MODEL_BRAIN = ${JSON.stringify(brainAt("lazyb"))};
    const first = await turn();
    Bun.env.AGENTIC_MODEL_BRAIN = ${JSON.stringify(brainAt("lazyc"))};
    const second = await turn();
    const supports = brainProvider.supportsMemoryActions;
    console.log(JSON.stringify({ id, sameInstance, first, second, supports }));
  `;
  const proc = Bun.spawn(["bun", "-e", script], {
    env: { ...process.env, LLM_PROVIDER: undefined, AGENTIC_MODEL_BRAIN: brainAt("lazya") },
    stdout: "pipe",
    stderr: "pipe",
  });
  procs.push(proc);
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  expect(await proc.exited).toBe(0);

  const [atImport] = err.split("--- imported ---");
  expect(atImport).not.toContain("AGENTIC_MODEL_BRAIN");
  expect(err).not.toContain("LAZYA");

  const r = JSON.parse(out.trim().split("\n").at(-1) ?? "{}") as Record<string, unknown>;
  expect(r["id"]).toBe("llm");
  expect(r["sameInstance"]).toBe(true);
  expect(r["first"]).toContain("AGENTIC_PROVIDER_LAZYB_BASE_URL is not set");
  expect(r["second"]).toContain("AGENTIC_PROVIDER_LAZYB_BASE_URL is not set");
  expect(r["supports"]).toBe(false);
}, 30_000);
