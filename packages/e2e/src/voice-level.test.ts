import { afterAll, afterEach, expect, test } from "bun:test";
import { resolve } from "node:path";
import { CLEANUP_LIMIT_MS, Engine, REPO_ROOT, closeBrowser, waitFor } from "./harness.js";
import { micShim, pcmToBase64, toneBurst } from "./mic-shim.js";

const T = 90_000;
const FAKE_WORKER = resolve(REPO_ROOT, "packages/voice-worker/voice_worker.py");

const model = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch() {
    const chunk = (delta: object, finish: string | null): string =>
      `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    return new Response(`${chunk({ role: "assistant", content: "Fine." }, null)}${chunk({}, "stop")}data: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
  },
});

let engine: Engine | undefined;
afterEach(async () => {
  const e = engine;
  engine = undefined;
  await e?.stop();
}, CLEANUP_LIMIT_MS);
afterAll(async () => {
  await closeBrowser();
  await model.stop(true);
});

interface Page {
  __e2eDeliver(e: string, p: unknown): void;
  __e2eMic: { play(b: string, r: number): Promise<void> };
  __levels: { state: string; level: number; at: number }[];
  performance: { now(): number };
  document: { querySelector(s: string): { dataset: Record<string, string>; style: { getPropertyValue(n: string): string } } };
  requestAnimationFrame(cb: () => void): void;
}

for (const round of [1, 2, 3, 4, 5]) test(`the orb moves with the voice in the mic ${round}`, async () => {
  engine = await Engine.start({
    llmProvider: "llm",
    initScripts: [micShim()],
    env: {
      AGENTIC_VOICE: "1",
      AGENTIC_VOICE_PREWARM: "0",
      AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["python3", FAKE_WORKER, "--fake"]),
      AGENTIC_MODEL_BRAIN: "openai-compat:m@fake",
      AGENTIC_PROVIDER_FAKE_BASE_URL: `http://127.0.0.1:${model.port}/v1`,
      EMBEDDING_PROVIDER: "none",
      MEMORY_PROVIDER: "dumb-tail",
    },
  });
  const e = engine;
  await e.open("widget", "widget.html");
  const main = await e.open("main", "index.html");
  await main.locator("#voice-toggle").waitFor({ state: "attached" });
  await main.evaluate(() => (globalThis as unknown as Page).__e2eDeliver("voice-hotkey", null));
  const orb = main.locator("#companion .presence");
  const resting = () => waitFor("the orb listening at rest", async () =>
    ((await orb.getAttribute("data-state")) === "listening" && (await orb.getAttribute("class"))?.includes("has-level") === false) || undefined, 30_000);
  const speak = async (amp: number): Promise<Page["__levels"]> => {
    await resting();
    await main.evaluate(() => {
      const page = globalThis as unknown as Page;
      const seen: Page["__levels"] = [];
      page.__levels = seen;
      const look = (): void => {
        if (page.__levels !== seen) return;
        const el = page.document.querySelector("#companion .presence");
        seen.push({ state: el.dataset["state"] ?? "", level: Number(el.style.getPropertyValue("--p-level")), at: page.performance.now() });
        page.requestAnimationFrame(look);
      };
      look();
    });
    const clip = pcmToBase64(toneBurst(16_000, 900, 1_400, amp));
    await main.evaluate(([b64]) => (globalThis as unknown as Page).__e2eMic.play(b64!, 16_000), [clip] as const);
    await resting();
    return main.evaluate(() => {
      const page = globalThis as unknown as Page;
      return [...page.__levels, { state: "", level: 0, at: page.performance.now() }];
    });
  };
  const peak = (seen: Page["__levels"]): number => Math.max(...seen.filter((s) => s.state === "listening").map((s) => s.level));

  const drawnAllAlong = (seen: Page["__levels"]): boolean => seen.every((s, i) => i === 0 || s.at - seen[i - 1]!.at < 200);
  const frames = `new Promise((r) => { const t0 = performance.now(); let last = t0, n = 0, gap = 0; const f = () => { const t = performance.now(); n++; gap = Math.max(gap, t - last); last = t; t - t0 > 2000 ? r(Math.round(n / 2) + "fps gap " + Math.round(gap)) : requestAnimationFrame(f); }; requestAnimationFrame(f); })`;
  const lag = `new Promise((r) => { const t0 = performance.now(); let last = t0, gap = 0; const h = setInterval(() => { const t = performance.now(); gap = Math.max(gap, t - last); last = t; if (t - t0 > 2000) { clearInterval(h); r("timer gap " + Math.round(gap)); } }, 10); })`;
  await resting();
  console.log("DIAG", round, e.context.browser()!.version(), "main", await main.evaluate(frames), await main.evaluate(lag), "widget", await e.context.pages()[0]!.evaluate(frames));
  const said: string[] = [];
  const drawnPeak = async (amp: number): Promise<number> => {
    let seen = await speak(amp);
    for (let again = 0; again < 3 && !drawnAllAlong(seen); again++) seen = await speak(amp);
    said.push(`${amp}: ${seen.length} frames, gaps ${seen.slice(1).map((x, i) => Math.round(x.at - seen[i]!.at)).sort((a, b) => b - a).slice(0, 4).join("/")}, states ${[...new Set(seen.map((x) => x.state))].join()}, levels ${seen.filter((x) => x.level > 0).slice(0, 5).map((x) => x.level).join("/")}`);
    return peak(seen);
  };

  const quiet = await drawnPeak(1_500);
  const loud = await drawnPeak(9_000);
  console.log("DIAG", round, "peaks", quiet, loud, said.join(" | "));
  await main.bringToFront();
  console.log("DIAG", round, "after front: main", await main.evaluate(frames));
  expect(quiet).toBeGreaterThan(0.2);
  expect(loud).toBeGreaterThan(quiet + 0.2);
}, T);

test("a level sent to the orb window cannot come back to the window that sent it", async () => {
  const record = `(() => {
    const shell = window.__TAURI_INTERNALS__;
    const invoke = shell.invoke;
    window.__levelTargets = [];
    shell.invoke = (cmd, args) => {
      if (cmd === "plugin:event|listen" && args.event === "presence-level") window.__levelTargets.push(args.target);
      return invoke(cmd, args);
    };
  })();`;
  engine = await Engine.start({ initScripts: [record] });
  for (const [label, file] of [["main", "index.html"], ["widget", "widget.html"]] as const) {
    const page = await engine.open(label, file);
    const targets = await waitFor(`${label} listening for a level`, async () => {
      const seen = await page.evaluate(() => (globalThis as unknown as { __levelTargets: unknown[] }).__levelTargets);
      return seen.length > 0 ? seen : undefined;
    });
    expect(targets).toEqual([{ kind: "AnyLabel", label }]);
  }
}, T);
